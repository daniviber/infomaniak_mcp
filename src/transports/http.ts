/**
 * HTTP Transport Module
 *
 * Provides HTTP-based transport with SSE streaming for the MCP server.
 * Implements the MCP Streamable HTTP specification. Every /mcp request must
 * carry the bearer token; only /health is public.
 *
 * @see https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
 */

import express, { Express, Request, Response } from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { InfomaniakClient } from "../infomaniak-client.js";
import { KChatClient } from "../kchat-client.js";
import { AccessPolicy } from "../access-policy.js";
import { createMcpServer } from "../server.js";
import { requireBearerToken } from "./auth.js";

export interface HttpAppOptions {
  /** Secret expected in the Authorization header */
  authToken: string;
  /** Tools and zones this server may use */
  policy: AccessPolicy;
  /** Handle each request independently, without sessions */
  stateless?: boolean;
  /** Allowed CORS origins (default: '*' allows all) */
  corsOrigins?: string | string[];
}

export interface HttpServerOptions extends HttpAppOptions {
  /** Port to listen on (default: 3000) */
  port?: number;
  /** Host to bind to (default: '0.0.0.0' for cloud compatibility) */
  host?: string;
}

function sendError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

/** Let the MCP transport answer, and turn unexpected failures into a 500. */
async function handle(transport: StreamableHTTPServerTransport, req: Request, res: Response): Promise<void> {
  try {
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP request error:", error instanceof Error ? error.message : String(error));
    if (!res.headersSent) sendError(res, 500, -32603, "Internal server error");
  }
}

/**
 * Build the Express application (without listening), so tests run the real one.
 */
export function createHttpApp(
  client: InfomaniakClient,
  options: HttpAppOptions,
  kchatClient?: KChatClient | null,
): Express {
  const { authToken, policy, stateless = false, corsOrigins = "*" } = options;
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const app = express();
  app.disable("x-powered-by");

  // Enable CORS for browser-based MCP clients
  app.use(cors({
    origin: corsOrigins,
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Accept", "Authorization", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"],
    exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate"],
  }));

  // Public: used by container and proxy health checks
  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", transport: "http", stateless });
  });

  // Authenticate before parsing the body
  app.use(requireBearerToken(authToken));
  app.use(express.json());

  if (stateless) {
    app.post("/mcp", async (req: Request, res: Response) => {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const server = createMcpServer(client, policy, kchatClient);
      res.on("close", () => void server.close());
      await server.connect(transport);
      await handle(transport, req, res);
    });
    // Without sessions there is no stream to open and nothing to terminate.
    app.all("/mcp", (_req: Request, res: Response) => {
      res.set("Allow", "POST");
      sendError(res, 405, -32000, "Method not allowed");
    });
    return app;
  }

  app.all("/mcp", async (req: Request, res: Response) => {
    const sessionId = req.get("mcp-session-id");

    if (sessionId) {
      const transport = sessions.get(sessionId);
      // 404 tells the client to start a new session, for instance after a restart.
      if (!transport) return sendError(res, 404, -32001, "Session not found");
      return handle(transport, req, res);
    }

    if (req.method !== "POST" || !isInitializeRequest(req.body)) {
      return sendError(res, 400, -32600, "Invalid request: No session ID provided and not an initialization request");
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => void sessions.set(id, transport),
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await createMcpServer(client, policy, kchatClient).connect(transport);
    return handle(transport, req, res);
  });

  return app;
}

/**
 * Start the MCP server with HTTP transport
 */
export async function startHttpServer(
  client: InfomaniakClient,
  options: HttpServerOptions,
  kchatClient?: KChatClient | null,
): Promise<void> {
  const { port = 3000, host = "0.0.0.0", stateless = false } = options;
  const app = createHttpApp(client, options, kchatClient);

  await new Promise<void>((resolve, reject) => {
    const server = app.listen(port, host, (error?: Error) => {
      if (error) return reject(error);
      console.error(`Infomaniak MCP Server running on http://${host}:${port}/mcp`);
      console.error(`Mode: ${stateless ? "stateless" : "stateful"}`);
      resolve();
    });

    // As PID 1 in a container, Node ignores SIGTERM unless it is handled.
    const shutdown = () => {
      server.close(() => process.exit(0));
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 5_000).unref();
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  });
}
