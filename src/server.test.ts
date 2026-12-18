import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { InfomaniakClient } from './infomaniak-client.js';
import { loadAccessPolicy } from './access-policy.js';
import { createMcpServer, tools } from './server.js';

const RECORD = { id: 7, source: 'www', type: 'A', ttl: 3600, target: '1.2.3.4' };
const fetchMock = vi.fn();

async function connect(env: Record<string, string>) {
  const policy = loadAccessPolicy(env, tools.map((tool) => tool.name));
  const server = createMcpServer(new InfomaniakClient({ token: 'test', maxAttempts: 1 }), policy);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as { text: string }[];
    return { isError: result.isError === true, text };
  };
  return { client, call };
}

const requests = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`);

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (_url: string, init: RequestInit) =>
    Response.json({ result: 'success', data: init.method === 'GET' ? [RECORD] : RECORD }),
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('MCP server with an access policy', () => {
  it('lists only the enabled tools, with annotations', async () => {
    const { client } = await connect({ INFOMANIAK_ALLOWED_ZONES: 'example.com' });
    const listed = (await client.listTools()).tools;

    expect(listed.map((t) => [t.name, t.annotations?.readOnlyHint, t.annotations?.destructiveHint])).toEqual([
      ['infomaniak_list_dns_records', true, false],
      ['infomaniak_create_dns_record', false, false],
      ['infomaniak_update_dns_record', false, true],
      ['infomaniak_delete_dns_record', false, true],
    ]);
    expect(client.getInstructions()).toContain('example.com');
  });

  it('lists only read tools in read-only mode', async () => {
    const { client } = await connect({ INFOMANIAK_READ_ONLY: 'true' });
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['infomaniak_list_dns_records']);
  });

  it('never reaches the API for a refused call', async () => {
    const { call } = await connect({ INFOMANIAK_ALLOWED_ZONES: 'example.com' });
    const refused = [
      await call('infomaniak_list_invoices', { account_id: 1 }),
      await call('infomaniak_api_call', { method: 'GET', endpoint: '/1/account' }),
      await call('infomaniak_delete_dns_record', { domain: 'other.com', record_id: 7 }),
      await call('infomaniak_list_dns_records', { domain: '../../1/account' }),
    ];
    expect(refused.every((r) => r.isError)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a record with the API form of its name', async () => {
    const { call } = await connect({ INFOMANIAK_ALLOWED_ZONES: 'example.com' });
    for (const source of ['@', 'www', 'www.example.com.']) {
      await call('infomaniak_create_dns_record', { domain: 'example.com', source, type: 'A', target: '1.2.3.4' });
    }
    expect(requests()).toEqual(Array(3).fill('POST https://api.infomaniak.com/2/zones/example.com/records'));
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).source)).toEqual(['.', 'www', 'www']);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).ttl).toBe(3600);
  });

  it('returns the previous record when updating or deleting', async () => {
    const { call } = await connect({ INFOMANIAK_ALLOWED_ZONES: 'example.com' });
    const updated = await call('infomaniak_update_dns_record', { domain: 'example.com', record_id: 7, ttl: 60 });
    const deleted = await call('infomaniak_delete_dns_record', { domain: 'example.com', record_id: 7 });

    expect(JSON.parse(updated.text).previous).toEqual(RECORD);
    expect(JSON.parse(deleted.text).deleted).toEqual(RECORD);
    expect(requests().filter((r) => !r.startsWith('GET'))).toEqual([
      'PUT https://api.infomaniak.com/2/zones/example.com/records/7',
      'DELETE https://api.infomaniak.com/2/zones/example.com/records/7',
    ]);
    expect(fetchMock.mock.calls[1][1].body).toBe('{"ttl":60}');
  });

  it('refuses a record ID that is not in the zone', async () => {
    const { call } = await connect({ INFOMANIAK_ALLOWED_ZONES: 'example.com' });
    const result = await call('infomaniak_delete_dns_record', { domain: 'example.com', record_id: 99 });
    expect(result.isError).toBe(true);
    expect(requests()).toEqual(['GET https://api.infomaniak.com/2/zones/example.com/records']);
  });
});
