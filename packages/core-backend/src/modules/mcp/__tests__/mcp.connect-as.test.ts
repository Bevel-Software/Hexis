import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CONNECTION_META_KEY, McpService, type McpCaller } from '../mcp.service.js';
import { fakeParkedResults } from '../../../__tests__/parked-results.js';
import { ToolRegistry, createManualRoutes } from '../../tool-registry/index.js';
import { toolDef } from '../../tool-helpers/index.js';
import type { ConnectionScopeWire } from '../../agent-scope/index.js';
import { INSTRUCTIONS_CAP, PREAMBLE_CAP } from '../../agent-instructions/index.js';

/**
 * The MCP proxy's half of connecting as a bot. The surfaces behind the
 * loopback do the narrowing (pinned in the agent-scope suites); what the proxy
 * owns is the WORDING and the CACHE: a tool off a narrowed surface is refused
 * by name and bot rather than as unknown, a connection whose bot cannot be
 * used is served an empty listing with the reason, the handshake says what
 * the connection is connected as, and two connections of one person made as
 * different bots never share a built surface.
 *
 * The loopback here answers each bearer as the agent surfaces would answer
 * that credential: `bevel_all` is Myself, `bevel_narrow` a bot that loads
 * `read_file` alone, `bevel_gone` one whose bot is gone for its maker.
 */

const NARROW: ConnectionScopeWire = { agent: { path: 'narrow@agent.hexis', name: 'narrow' } };
/**
 * A bot gone for its maker, on the wire as the deployment puts it: the
 * connection's own choice as `path` (nothing read from the bot), a fixed
 * label as its name, and the one sentence the bots mechanism says for it
 * (`GONE_SENTENCE`).
 */
const GONE: ConnectionScopeWire = {
  agent: { path: 'u-gone', name: 'a bot' },
  unavailable:
    'This connection was made as a bot that no longer exists or that you may no longer act as, ' +
    'so it loads nothing. Make a new connection as yourself or as a bot you may act as.',
};
// A name and an address of the length a team gives its bots.
const TYPICAL: ConnectionScopeWire = {
  agent: { path: 'release-notes-writer@agent.hexis', name: 'Release notes writer' },
};
const CONNECTIONS: Record<string, ConnectionScopeWire | undefined> = {
  bevel_all: undefined,
  bevel_narrow: NARROW,
  bevel_typical: TYPICAL,
  bevel_gone: GONE,
};

let httpServer: HttpServer | undefined;
const cleanups: Array<() => Promise<void>> = [];
// The one owner of the test server: harness() closes the previous one before it
// opens another, and afterEach closes the last.
async function closeHttpServer(): Promise<void> {
  const open = httpServer;
  httpServer = undefined;
  if (open) await new Promise<void>((r) => open.close(() => r()));
}

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c().catch(() => {});
  await closeHttpServer();
  vi.restoreAllMocks();
});

async function harness(opts: { revisionInProcess?: boolean; preamble?: string; defaultBranch?: string } = {}) {
  await closeHttpServer();
  const state = { builds: 0, base: '', revisionRouteHits: 0 };
  const connectionOf = (req: express.Request) => CONNECTIONS[(req.headers.authorization ?? '').replace(/^Bearer /, '')];
  const registry = new ToolRegistry();
  for (const name of ['read_file', 'edit_file']) {
    registry.registerExternalTool(
      toolDef({ name, description: name, path: `/api/agent/tools/${name}`, inputs: { type: 'object', properties: {} } }),
    );
  }
  const app = express();
  app.use(express.json());
  app.get('/api/agent/catalog-revision', (req, res) => {
    state.revisionRouteHits += 1;
    const connection = connectionOf(req);
    res.json({ revision: 'rev-1', tools: 0, skills: 0, ...(connection ? { connection } : {}) });
  });
  app.get('/api/agent/all-tools', (req, res) => {
    state.builds += 1;
    const connection = connectionOf(req);
    res.json({ manuals: [], ...(connection ? { connection } : {}) });
  });
  // The platform manual, as the agent surfaces narrow it per credential.
  app.get('/api/agent/utcp', (req, res, next) => {
    const connection = connectionOf(req);
    if (!connection) return next();
    res.json({
      utcp_version: '1.1.0',
      manual_version: '1.0.0',
      tools: connection.unavailable
        ? []
        : [
            {
              name: 'read_file',
              description: 'read_file',
              inputs: { type: 'object', properties: {} },
              outputs: { type: 'object', properties: {} },
              tags: [],
              tool_call_template: {
                call_template_type: 'http',
                http_method: 'POST',
                url: `${state.base}/api/agent/tools/read_file`,
                content_type: 'application/json',
              },
            },
          ],
    });
  });
  app.use('/api', createManualRoutes(registry, (_req, _res, next) => next()));
  httpServer = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  state.base = `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
  const mcp = new McpService({
    loopbackBaseUrl: state.base,
    manualName: 'KNOWLEDGE_BASE',
    parkedResults: fakeParkedResults,
    publicFrontendUrl: 'http://localhost:5173',
    ...(opts.preamble !== undefined ? { readAgentPreamble: async () => opts.preamble! } : {}),
    ...(opts.defaultBranch !== undefined ? { defaultBranch: () => opts.defaultBranch! } : {}),
    // As the composition root wires it: the revision, and the agent the
    // connection is narrowed to, answered by a function for the caller the
    // request's bearer resolves to (each key here names its connection).
    ...(opts.revisionInProcess
      ? {
          readCatalogRevision: async (bearer: string) => {
            const connection = CONNECTIONS[bearer];
            return { revision: 'rev-1', ...(connection ? { connection } : {}) };
          },
        }
      : {}),
  });
  return { state, mcp };
}

async function connect(mcp: McpService, caller: Partial<McpCaller>, initialize = false): Promise<Client> {
  const message = initialize
    ? { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }
    : { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
  const server = await mcp.createRequestServer(
    { userId: 'user-A', tokenId: 'key-1', connectionId: null, bearer: 'bevel_all', ...caller },
    message,
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

const textOf = (res: Awaited<ReturnType<Client['callTool']>>) =>
  (res.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text;

describe('a narrowed connection', () => {
  it('lists what its agent loads, and refuses another tool by name and agent — not as unknown', async () => {
    const { mcp } = await harness();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const client = await connect(mcp, { bearer: 'bevel_narrow', connectionChoice: { botUserId: 'bot-narrow', agentPath: null } });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('read_file');
    expect(names).not.toContain('edit_file');
    const refused = await client.callTool({ name: 'edit_file', arguments: {} });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toBe(
      'The tool "edit_file" is not available to this connection: it acts as the bot "narrow" ' +
        '(narrow@agent.hexis), which is not offered it.',
    );
  });

  it('Myself still answers an unknown tool as unknown', async () => {
    const { mcp } = await harness();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const client = await connect(mcp, {});
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['read_file', 'edit_file']),
    );
    expect(textOf(await client.callTool({ name: 'nope', arguments: {} }))).toBe('Unknown tool "nope".');
  });

  it('tells the agent at the handshake what it is connected as; Myself is told what it always was', async () => {
    const { mcp } = await harness();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const narrowed = (await connect(mcp, { bearer: 'bevel_narrow', connectionChoice: { botUserId: 'bot-narrow', agentPath: null } }, true)).getInstructions();
    const everything = (await connect(mcp, {}, true)).getInstructions();
    expect(narrowed).toBe(
      `${everything}\n\nThis connection acts as the bot "narrow" (narrow@agent.hexis), not as the person who made it: ` +
        "every read, write, skill and tool is judged for the bot's own access, with the bot's secrets and tool sign-ins.",
    );
    expect(everything).not.toContain('acts as the bot');
    // Both open with the line that sends the agent to the guide, which names
    // the connection whole; the connection line stays last.
    for (const text of [narrowed, everything]) {
      expect(text!.split('\n')[0]).toBe(
        'Before anything else, call `get_agent_guide` and read the guide: it says what this deployment is and what this connection loads.',
      );
    }
  });

  it('is told the same at the handshake when the revision is read in process, and the server is asked nothing for it', async () => {
    const { state, mcp } = await harness({ revisionInProcess: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const narrowed = (await connect(mcp, { bearer: 'bevel_narrow', connectionChoice: { botUserId: 'bot-narrow', agentPath: null } }, true)).getInstructions();
    const gone = (await connect(mcp, { bearer: 'bevel_gone', connectionChoice: { botUserId: 'u-gone', agentPath: null } }, true)).getInstructions();
    const myself = (await connect(mcp, {}, true)).getInstructions();

    expect(narrowed).toBe(
      `${myself}\n\nThis connection acts as the bot "narrow" (narrow@agent.hexis), not as the person who made it: ` +
        "every read, write, skill and tool is judged for the bot's own access, with the bot's secrets and tool sign-ins.",
    );
    expect(gone?.endsWith(GONE.unavailable!)).toBe(true);
    expect(myself).not.toContain('acts as the bot');
    expect(state.revisionRouteHits).toBe(0);
  });

  it('keeps the whole handshake of a typical bot connection within the length Claude Code keeps', async () => {
    // The connection line comes after the capped instructions and is not
    // counted in INSTRUCTIONS_CAP (see its doc): this pins that a preamble
    // past its cap and a typical bot name and address still fit, line included.
    const { mcp } = await harness({ preamble: 'x'.repeat(PREAMBLE_CAP * 2), defaultBranch: 'main' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const typical = (await connect(mcp, { bearer: 'bevel_typical', connectionChoice: { botUserId: 'bot-typical', agentPath: null } }, true)).getInstructions();
    expect(typical).toContain('[preamble truncated at');
    expect(typical!.endsWith("with the bot's secrets and tool sign-ins.")).toBe(true);
    expect(typical!.length).toBeLessThanOrEqual(INSTRUCTIONS_CAP);
  });

  it('two connections of one person made as different bots never share a built surface', async () => {
    const { state, mcp } = await harness();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await (await connect(mcp, { bearer: 'bevel_narrow', connectionChoice: { botUserId: 'bot-narrow', agentPath: null } })).listTools();
    await (await connect(mcp, { bearer: 'bevel_narrow', connectionChoice: { botUserId: 'bot-other', agentPath: null } })).listTools();
    await (await connect(mcp, { bearer: 'bevel_narrow', connectionChoice: { botUserId: 'bot-narrow', agentPath: null } })).listTools();
    expect(state.builds).toBe(2);
  });
});

describe('a connection whose bot is gone', () => {
  it('is served an empty listing carrying the reason, and every call — meta-tools too — answers it', async () => {
    const { mcp } = await harness();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const client = await connect(mcp, { bearer: 'bevel_gone', connectionChoice: { botUserId: 'bot-gone', agentPath: null } });
    const listed = await client.listTools();
    expect(listed.tools).toEqual([]);
    expect(listed._meta).toEqual({ [CONNECTION_META_KEY]: GONE.unavailable });
    for (const name of ['read_file', 'call_tool_chain']) {
      const res = await client.callTool({ name, arguments: {} });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toBe(GONE.unavailable);
    }
    const instructions = (await connect(mcp, { bearer: 'bevel_gone', connectionChoice: { botUserId: 'bot-gone', agentPath: null } }, true)).getInstructions();
    expect(instructions?.endsWith(GONE.unavailable!)).toBe(true);
    expect(instructions).toContain('made as a bot that no longer exists');
  });
});
