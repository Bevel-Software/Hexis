import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { McpCaller } from '../mcp.service.js';
import { closeMountedRoutes, mountMcpRoutes } from './mcp-routes-harness.js';

/**
 * The harness (MCP client) a request names: the `X-Bevel-Client` header the
 * local proxy sends, else a User-Agent with a known harness prefix.
 *
 * Locked down here, at the route:
 *   - a valid header rides the caller into `createRequestServer`, from the
 *     credential kinds that have a principal of their own (key, oauth,
 *     internal) — never from a session, whose calls belong to a page or to
 *     nobody;
 *   - a header that does not parse is IGNORED, not refused: the value is
 *     usage data, and a refusal would break a call for a cosmetic reason.
 *
 * What the server then does with the value (the order header → initialize →
 * last reported, and what is recorded) is the service's, proven in
 * `mcp.service.test.ts`.
 */

afterEach(async () => {
  await closeMountedRoutes();
  vi.restoreAllMocks();
});

function makeMcpService() {
  const callers: McpCaller[] = [];
  return {
    callers,
    createRequestServer: vi.fn(async (caller: McpCaller) => {
      callers.push(caller);
      const server = new Server({ name: 'stub', version: '0' }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [{ name: 'for-stub', inputSchema: { type: 'object' as const } }],
      }));
      return server;
    }),
  };
}

const TOOLS_LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'utcp-mcp-client', version: '1.0.1' } },
};

function post(baseUrl: string, body: unknown, headers: Record<string, string>) {
  return fetch(`${baseUrl}/api/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
}

/** The JSON-RPC messages in a response body, whether it came back as SSE or JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw JSON-RPC bodies, read by shape
async function messagesOf(res: Response): Promise<Array<{ result?: any; error?: any }>> {
  const text = await res.text();
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    return text
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => JSON.parse(l.slice(5).trim()));
  }
  return [JSON.parse(text)];
}

describe('POST /mcp with a harness User-Agent and no header', () => {
  it('names the harness a Claude Code User-Agent carries (measured: claude-code/2.1.332)', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, {
      'x-test-kind': 'key',
      'user-agent': 'claude-code/2.1.332 (sdk-cli, agent-sdk/0.3.326)',
    });
    expect(mcpService.callers[0]).toMatchObject({
      headerClient: { name: 'claude-code', version: '2.1.332' },
      headerClientSource: 'user-agent',
    });
  });

  it('names a Claude connector by its User-Agent (measured: Claude-User, no version)', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, { 'x-test-kind': 'key', 'user-agent': 'Claude-User' });
    expect(mcpService.callers[0]).toMatchObject({
      headerClient: { name: 'claude-user', version: null },
      headerClientSource: 'user-agent',
    });
  });

  it('lets a valid header win over a User-Agent (measured: codex-mcp-client/0.171.0)', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, {
      'x-test-kind': 'key',
      'x-bevel-client': 'pi/0.52.0',
      'user-agent': 'codex-mcp-client/0.171.0',
    });
    expect(mcpService.callers[0]).toMatchObject({
      headerClient: { name: 'pi', version: '0.52.0' },
      headerClientSource: 'header',
    });
  });

  it('names nothing for a User-Agent without a known harness prefix (measured: undici)', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, { 'x-test-kind': 'key', 'user-agent': 'undici' });
    expect(mcpService.callers[0]).not.toHaveProperty('headerClient');
  });

  it('ignores a repeated header (Node joins it with a comma) and falls through to the User-Agent', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' });
    headers.set('x-test-kind', 'key');
    headers.append('x-bevel-client', 'claude-code/1');
    headers.append('x-bevel-client', 'pi/2');
    headers.set('user-agent', 'codex-mcp-client/0.171.0');
    await fetch(`${baseUrl}/api/mcp`, { method: 'POST', headers, body: JSON.stringify(TOOLS_LIST) });
    expect(mcpService.callers[0]).toMatchObject({
      headerClient: { name: 'codex-mcp-client', version: '0.171.0' },
      headerClientSource: 'user-agent',
    });
  });

  it("reads no harness from a session caller's User-Agent, like its header", async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, {
      'x-test-kind': 'session',
      'x-bevel-page': encodeURIComponent('Dashboards/Roadmap.html'),
      'user-agent': 'claude-code/2.1.332 (sdk-cli, agent-sdk/0.3.326)',
    });
    expect(mcpService.callers[0]).not.toHaveProperty('headerClient');
  });
});

describe('POST /mcp with X-Bevel-Client', () => {
  it("hands a key caller's header to the service, decoded (a call through the local proxy names the harness)", async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    const res = await post(baseUrl, TOOLS_LIST, { 'x-test-kind': 'key', 'x-bevel-client': 'claude-code/2.1.3' });
    expect(res.status).toBe(200);
    expect(mcpService.callers[0]).toMatchObject({
      tokenId: null,
      headerClient: { name: 'claude-code', version: '2.1.3' },
      headerClientSource: 'header',
    });
  });

  it("names the harness, not the proxy's own client, when the same request carries initialize", async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    const res = await post(baseUrl, INITIALIZE, {
      'x-test-kind': 'key',
      'x-bevel-client': 'pi/0.52.0',
    });
    expect(res.status).toBe(200);
    expect(mcpService.callers[0]).toMatchObject({ headerClient: { name: 'pi', version: '0.52.0' } });
  });

  it.each(['oauth', 'internal'])('accepts the header from a %s caller too', async (kind) => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, { 'x-test-kind': kind, 'x-bevel-client': 'cursor/1.4' });
    expect(mcpService.callers[0]).toMatchObject({ headerClient: { name: 'cursor', version: '1.4' } });
  });

  it('ignores the header from a session caller, whose calls belong to a page or to nobody', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    const res = await post(baseUrl, TOOLS_LIST, {
      'x-test-kind': 'session',
      'x-bevel-page': encodeURIComponent('Dashboards/Roadmap.html'),
      'x-bevel-client': 'claude-code/2.1.3',
    });
    expect(res.status).toBe(200);
    expect(mcpService.callers[0]).toMatchObject({ page: 'Dashboards/Roadmap.html' });
    expect(mcpService.callers[0]).not.toHaveProperty('headerClient');
  });

  it.each([
    ['a control character', 'claude%0Acode/1'],
    ['a part past the limit', `${'a'.repeat(300)}/1`],
    ['a value that does not decode', 'claude%ZZ/1'],
  ])('ignores an invalid header (%s) and answers the call as if it were absent', async (_why, header) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    const res = await post(baseUrl, TOOLS_LIST, { 'x-test-kind': 'key', 'x-bevel-client': header });
    // The call ran, with the normal result — the header is usage data, never worth refusing a call over.
    expect(res.status).toBe(200);
    const [message] = await messagesOf(res);
    expect(message.result?.tools).toEqual([{ name: 'for-stub', inputSchema: { type: 'object' } }]);
    expect(mcpService.callers[0]).not.toHaveProperty('headerClient');
  });

  it('warns about an invalid header at most once per principal per hour', async () => {
    // Fake the clock only: the requests still cross a real socket, and only
    // the throttle's age checks need a movable Date.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    try {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mcpService = makeMcpService();
      const baseUrl = await mountMcpRoutes({ mcpService });
      // A principal of its own, so the file's other tests' throttle state
      // (the instance is module-level) cannot leak into this one.
      const headers = { 'x-test-kind': 'key', 'x-test-user': 'user-throttle' };
      await post(baseUrl, TOOLS_LIST, { ...headers, 'x-bevel-client': 'claude%0Acode/1' });
      vi.setSystemTime(new Date('2026-01-01T00:05:00Z'));
      await post(baseUrl, TOOLS_LIST, { ...headers, 'x-bevel-client': 'claude%0Acode/2' });
      const warned = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes('X-Bevel-Client'));
      // Five minutes in, the line is still held back: the throttle is the
      // hourly cadence, not the surface line's one-minute default.
      expect(warned).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names no client when the header is absent, as before', async () => {
    const mcpService = makeMcpService();
    const baseUrl = await mountMcpRoutes({ mcpService });
    await post(baseUrl, TOOLS_LIST, { 'x-test-kind': 'key' });
    expect(mcpService.callers[0]).not.toHaveProperty('headerClient');
  });
});
