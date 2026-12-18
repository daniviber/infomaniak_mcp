/**
 * Tests for the HTTP transport, run against the real Express application.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import type { Express } from 'express';
import request from 'supertest';
import { InfomaniakClient } from '../infomaniak-client.js';
import { loadAccessPolicy } from '../access-policy.js';
import { tools } from '../server.js';
import { readAuthToken } from './auth.js';
import { createHttpApp } from './http.js';

const TOKEN = 'test-token-0123456789-0123456789-abcdef';
const ACCEPT = 'application/json, text/event-stream';
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
};
const LIST_TOOLS = { jsonrpc: '2.0', id: 2, method: 'tools/list' };

const createApp = (stateless: boolean) =>
  createHttpApp(new InfomaniakClient({ token: 'unused' }), {
    authToken: TOKEN,
    policy: loadAccessPolicy({}, tools.map((tool) => tool.name)),
    stateless,
  });

const post = (app: Express, body: object) =>
  request(app).post('/mcp').set('Accept', ACCEPT).set('Authorization', `Bearer ${TOKEN}`).send(body);

describe.each([true, false])('authentication (stateless: %s)', (stateless) => {
  const app = createApp(stateless);

  it('keeps /health public', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', transport: 'http', stateless });
  });

  it.each([
    ['no header', undefined],
    ['empty bearer', 'Bearer '],
    ['wrong token', 'Bearer wrong'],
    ['truncated token', `Bearer ${TOKEN.slice(0, -1)}`],
    ['token with a suffix', `Bearer ${TOKEN}x`],
    ['other scheme', `Basic ${TOKEN}`],
    ['bare token', TOKEN],
  ])('answers 401 with %s', async (_label, authorization) => {
    for (const method of ['post', 'get', 'delete'] as const) {
      const pending = request(app)[method]('/mcp').set('Accept', ACCEPT);
      if (authorization !== undefined) pending.set('Authorization', authorization);
      const response = await (method === 'post' ? pending.send(INITIALIZE) : pending);
      expect(response.status).toBe(401);
      expect(response.headers['www-authenticate']).toMatch(/^Bearer/);
      expect(response.headers['mcp-session-id']).toBeUndefined();
    }
  });

  it('does not accept the token in the URL', async () => {
    const response = await request(app).post(`/mcp?token=${TOKEN}&access_token=${TOKEN}`).send(INITIALIZE);
    expect(response.status).toBe(401);
  });

  it('no longer lists sessions', async () => {
    expect((await request(app).get('/mcp/sessions')).status).toBe(401);
    const authorized = await request(app).get('/mcp/sessions').set('Authorization', `Bearer ${TOKEN}`);
    expect(authorized.status).toBe(404);
  });

  it('accepts the right token', async () => {
    const response = await post(app, INITIALIZE);
    expect(response.status).toBe(200);
    expect(response.text).toContain('infomaniak-mcp-server');
  });
});

describe('stateless mode', () => {
  it('answers without a session', async () => {
    const response = await post(createApp(true), LIST_TOOLS);
    expect(response.status).toBe(200);
    expect(response.text).toContain('infomaniak_list_dns_records');
    expect(response.text).not.toContain('infomaniak_reboot_vps');
    expect(response.headers['mcp-session-id']).toBeUndefined();
  });

  it('refuses GET and DELETE', async () => {
    const app = createApp(true);
    for (const method of ['get', 'delete'] as const) {
      const response = await request(app)[method]('/mcp').set('Authorization', `Bearer ${TOKEN}`);
      expect(response.status).toBe(405);
    }
  });
});

describe('stateful mode', () => {
  let app: Express;
  beforeEach(() => {
    app = createApp(false);
  });

  it('opens, uses and terminates a session', async () => {
    const sessionId = (await post(app, INITIALIZE)).headers['mcp-session-id'];
    expect(sessionId).toBeDefined();

    const listed = await post(app, LIST_TOOLS).set('Mcp-Session-Id', sessionId);
    expect(listed.status).toBe(200);

    const terminated = await request(app)
      .delete('/mcp')
      .set('Authorization', `Bearer ${TOKEN}`)
      .set('Mcp-Session-Id', sessionId);
    expect(terminated.status).toBe(200);
    expect((await post(app, LIST_TOOLS).set('Mcp-Session-Id', sessionId)).status).toBe(404);
  });

  it('refuses a request without a session', async () => {
    expect((await post(app, LIST_TOOLS)).status).toBe(400);
  });

  it('answers 404 to an unknown session, so that clients reconnect', async () => {
    expect((await post(app, LIST_TOOLS).set('Mcp-Session-Id', 'gone')).status).toBe(404);
  });
});

describe('readAuthToken', () => {
  it('refuses a missing, short or malformed token', () => {
    for (const MCP_AUTH_TOKEN of [undefined, '', 'short', `${TOKEN} ${TOKEN}`]) {
      expect(() => readAuthToken({ MCP_AUTH_TOKEN })).toThrow('MCP_AUTH_TOKEN is required');
    }
    expect(readAuthToken({ MCP_AUTH_TOKEN: TOKEN })).toBe(TOKEN);
  });
});
