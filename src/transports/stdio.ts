/**
 * Stdio Transport Module
 *
 * Provides stdio-based transport for the MCP server.
 * This is the default transport mode for CLI-based MCP clients like Claude Desktop.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { InfomaniakClient } from "../infomaniak-client.js";
import { KChatClient } from "../kchat-client.js";
import { AccessPolicy } from "../access-policy.js";
import { createMcpServer } from "../server.js";

/**
 * Start the MCP server with stdio transport
 *
 * @param client - The Infomaniak API client
 * @param policy - Tools and zones this server may use
 * @param kchatClient - Optional kChat API client
 */
export async function startStdioServer(
  client: InfomaniakClient,
  policy: AccessPolicy,
  kchatClient?: KChatClient | null,
): Promise<void> {
  const server = createMcpServer(client, policy, kchatClient);
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error("Infomaniak MCP Server running on stdio");
}
