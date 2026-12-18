/**
 * Bearer token authentication for the HTTP transport.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const MIN_TOKEN_LENGTH = 32;

/** Read and check MCP_AUTH_TOKEN. The HTTP transport never runs without it. */
export function readAuthToken(env: Record<string, string | undefined>): string {
  const token = env.MCP_AUTH_TOKEN ?? "";
  if (token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
    throw new Error(
      `MCP_AUTH_TOKEN is required with the HTTP transport (at least ${MIN_TOKEN_LENGTH} characters, no spaces). ` +
        "Generate one with: openssl rand -hex 32",
    );
  }
  return token;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Reject requests without `Authorization: Bearer <expectedToken>`. */
export function requireBearerToken(expectedToken: string): RequestHandler {
  const expected = sha256(expectedToken);

  return (req, res, next) => {
    const match = /^Bearer +(\S+) *$/i.exec(req.headers.authorization ?? "");
    // Hashing gives equal lengths, which timingSafeEqual needs, and hides the token length.
    if (match && timingSafeEqual(sha256(match[1]), expected)) {
      next();
      return;
    }
    res
      .status(401)
      .set("WWW-Authenticate", 'Bearer realm="infomaniak-mcp"')
      .json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
  };
}
