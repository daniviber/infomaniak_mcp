/**
 * Check the DNS tools against the real Infomaniak API.
 *
 *   npm run test:live -- example.com
 *
 * Creates, updates and deletes one TXT record named _mcp-test, through the MCP
 * tools, then checks that every other record of the zone is unchanged. The
 * token is read from INFOMANIAK_API_TOKEN or asked for without being displayed.
 */

import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { InfomaniakClient } from "../build/infomaniak-client.js";
import { loadAccessPolicy } from "../build/access-policy.js";
import { createMcpServer, tools } from "../build/server.js";

const NAME = "_mcp-test";
const zone = process.argv[2];
if (!zone) {
  console.error("Usage: npm run test:live -- <zone>");
  process.exit(1);
}

function askHidden(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error("Set INFOMANIAK_API_TOKEN or run this in a terminal");
  stdout.write(question);
  stdin.setRawMode(true).setEncoding("utf8").resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (settle) => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(false).pause();
      stdout.write("\n");
      settle();
    };
    const onData = (chunk) => {
      for (const char of chunk.replace(/\x1b\[20[01]~/g, "")) {
        if (char === "\r" || char === "\n") return finish(() => resolve(value.trim()));
        if (char === "\u0003") return finish(() => reject(new Error("Cancelled")));
        value = char === "\b" || char === "\x7f" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on("data", onData);
  });
}

const token = process.env.INFOMANIAK_API_TOKEN || (await askHidden("Infomaniak API token (hidden): "));
const policy = loadAccessPolicy({ INFOMANIAK_ALLOWED_ZONES: zone }, tools.map((tool) => tool.name));
const server = createMcpServer(new InfomaniakClient({ token }), policy);
const client = new Client({ name: "live-dns-test", version: "1.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

async function call(tool, args = {}) {
  const result = await client.callTool({ name: `infomaniak_${tool}`, arguments: { domain: zone, ...args } });
  if (result.isError) throw new Error(`${tool}: ${result.content[0].text}`);
  return JSON.parse(result.content[0].text);
}

const list = async () => (await call("list_dns_records")).data;
const isTest = (record) => record.source === NAME || record.source.startsWith(`${NAME}.`);
const snapshot = (records) =>
  JSON.stringify(
    records
      .filter((r) => !isTest(r))
      .sort((a, b) => a.id - b.id)
      .map((r) => [r.id, r.source, r.type, r.ttl, r.target]),
  );

function check(label, condition, detail = "") {
  if (!condition) throw new Error(`FAILED: ${label} ${detail}`);
  console.log(`ok - ${label} ${detail}`);
}

async function main() {
  const before = await list();
  check("list", before.length > 0, `(${before.length} records)`);
  // Public data that shows how the API writes the zone apex and priorities.
  for (const type of ["SOA", "NS", "MX", "SRV"]) {
    const sample = before.find((record) => record.type === type);
    if (sample) console.log(`   ${type} sample: ${JSON.stringify(sample)}`);
  }
  check(`no existing ${NAME} record`, !before.some(isTest));

  const value = `mcp-${randomUUID()}`;
  const find = async () => (await list()).filter(isTest);
  let failure;
  try {
    const created = await call("create_dns_record", { source: NAME, type: "TXT", target: value, ttl: 300 });
    console.log(`   create response: ${JSON.stringify(created)}`);
    let [record, ...others] = await find();
    check(
      "create",
      record?.type === "TXT" && record.target.includes(value) && record.ttl === 300 && others.length === 0,
      JSON.stringify(record),
    );

    await call("update_dns_record", { record_id: record.id, ttl: 600 });
    [record] = await find();
    check("update ttl only", record.ttl === 600 && record.target.includes(value), JSON.stringify(record));

    await call("update_dns_record", { record_id: record.id, target: `${value}-v2` });
    [record] = await find();
    check("update target only", record.ttl === 600 && record.target.includes(`${value}-v2`), JSON.stringify(record));
  } catch (error) {
    failure = error;
  }

  // Only delete records that hold the random value written by this run.
  for (const record of (await find()).filter((r) => r.target.includes(value))) {
    await call("delete_dns_record", { record_id: record.id });
  }
  const after = await list();
  check("delete", !after.some(isTest));
  check("other records unchanged", snapshot(after) === snapshot(before), `(${after.length} records)`);
  if (failure) throw failure;
  console.log("\nAll live DNS checks passed.");
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
});
