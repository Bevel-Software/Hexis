import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallTemplate } from '@utcp/sdk';
import { McpService } from '../mcp.service.js';
import { fakeParkedResults } from '../../../__tests__/parked-results.js';
import { createManualRoutes, ToolRegistry, GUIDE_FIRST_SENTENCE } from '../../tool-registry/index.js';
import { toolDef } from '../../tool-helpers/index.js';
import type { AgentEventInput, IAgentEventRecorder } from '../../audit/index.js';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { TOOL_PREFIX_LINE, platformInstructions } from '../../agent-instructions/index.js';
import { splitCallLine } from '@bevel-software/platform-mcp-core';
import { setLogger } from '../../../shared/logging.js';
import { oneLineError, type ILogger, type LogFields } from '../../../shared/logger.contract.js';

/** The platform-owned part of the handshake text: the header plus the shared file rules. */
const PLATFORM = platformInstructions(DEFAULT_KB_LAYOUT, '');

/**
 * End-to-end proxy test: a real express app serving the registry-driven tool
 * surface over loopback, a real per-request `UtcpClient` discovering it, and a
 * real MCP `Client` driving the proxy over an in-memory transport. Exercises
 * discovery, prefix stripping, schema/args passthrough, dispatch, result
 * mapping, and error translation — without any UTCP/MCP fakes.
 */

let httpServer: HttpServer | undefined;
const cleanups: Array<() => Promise<void>> = [];
/** Every loopback call the skill routes saw this test, in order — with its body. */
let skillRequests: { tool: string; body: Record<string, unknown> }[] = [];
/** How each call of the `slow` route this test ended: answered, or cut off by its caller first. */
let slowCalls: Promise<'answered' | 'cut off'>[] = [];
/** How often the harness read the workspace's own `onboard` skill this test. */
let onboardReads = 0;

// Module-hosted tool endpoints + their registered defs: a stand-in echo `ask`
// (mirrors the real `{text, sessionId}` contract) and an erroring `boom`.
async function setup(deps?: {
  secretsVault?: unknown;
  toolManuals?: unknown;
  /**
   * Manuals the loopback catalog (`GET /api/agent/all-tools`) lists beside the
   * KB manual. Without this the harness serves no catalog at all and every
   * request sees the KB manual alone — which is what most cases want.
   */
  extraManuals?: CallTemplate[] | ((loopbackBase: string) => CallTemplate[]);
  /** Caller auth kind: a connection-key id (default), or null for an OAuth/JWT caller. */
  tokenId?: string | null;
  /** Spy for the session-grant reset fired on broken sign-ins. */
  revokeOAuthAccess?: (bearer: string) => Promise<void>;
  /** The preamble reader wired into the proxy options; absent = header alone. */
  readAgentPreamble?: () => Promise<string | null>;
  /** Extra echo tools to register under these names (the four KB tools, in the prefix tests). */
  extraTools?: string[];
  /** The Audit log's recorder, when a test watches what gets recorded. */
  auditRecorder?: IAgentEventRecorder;
  /** The agent connection an OAuth caller arrived through (with `tokenId: null`). */
  connectionId?: string | null;
  /** The bot the credential connects as; absent = Myself. */
  botUserId?: string | null;
  /** Released skills listed beside `rfi` — listed only: `get_skill` answers not-found for them. */
  listedOnly?: { name: string; description: string; path: string }[];
  /** The workspace's `onboard` skill exists but fails the Agent Skills validation: `get_skill` answers `skill_invalid` for it. `'once'` answers so for the FIRST read of it only, `not_found` after. */
  invalidOnboard?: boolean | 'once';
  /** `list_skills` accepts the request and never answers: a hung loopback. */
  skillsHang?: boolean;
  /** `list_skills` waits this many milliseconds before answering. */
  listDelayMs?: number;
}) {
  skillRequests = [];
  slowCalls = [];
  onboardReads = 0;
  const registry = new ToolRegistry();
  registry.registerExternalTool(
    toolDef({
      name: 'ask',
      description: 'echo the prompt',
      path: '/api/agent/tools/ask',
      inputs: {
        type: 'object',
        properties: { prompt: { type: 'string' }, sessionId: { type: 'string' } },
        required: ['prompt'],
      },
    }),
  );
  registry.registerExternalTool(
    toolDef({ name: 'boom', description: 'always errors', path: '/api/agent/tools/boom', inputs: { type: 'object', properties: {} } }),
  );
  // A tool whose input schema uses $defs/$ref — the shape Google's gmail/calendar
  // MCP servers emit. It must survive the whole pipe (discover → flatten → list)
  // and be accepted by a real MCP client, with the refs inlined out.
  registry.registerExternalTool(
    toolDef({
      name: 'refy',
      description: 'has $defs/$ref in its schema',
      path: '/api/agent/tools/refy',
      inputs: {
        type: 'object',
        $defs: { Recipient: { type: 'object', properties: { email: { type: 'string' } }, required: ['email'] } },
        properties: { to: { type: 'array', items: { $ref: '#/$defs/Recipient' } } },
        required: ['to'],
      } as never,
    }),
  );

  for (const name of deps?.extraTools ?? []) {
    registry.registerExternalTool(
      toolDef({ name, description: `original ${name} description`, path: `/api/agent/tools/${name}`, inputs: { type: 'object', properties: {} } }),
    );
  }

  const app = express();
  app.use(express.json());
  const noAuth: express.RequestHandler = (_req, _res, next) => next();
  app.post('/api/agent/tools/ask', (req, res) => {
    const b = (req.body ?? {}) as { prompt?: string; sessionId?: string };
    res.json({ text: `echo: ${b.prompt}`, sessionId: typeof b.sessionId === 'string' ? b.sessionId : 'new-sess' });
  });
  app.post('/api/agent/tools/boom', (_req, res) => res.status(500).json({ error: 'kaboom' }));
  // A tool that answers after `ms` milliseconds (registered as a tool only by
  // the tests that need it, via `extraTools`).
  app.post('/api/agent/tools/slow', (req, res) => {
    const ms = Number((req.body as { ms?: unknown } | undefined)?.ms ?? 0);
    const timer = setTimeout(() => res.json({ waited: ms }), ms);
    slowCalls.push(
      new Promise((resolve) =>
        res.on('close', () => {
          clearTimeout(timer);
          resolve(res.writableEnded ? 'answered' : 'cut off');
        }),
      ),
    );
  });
  // The two the Audit log's skill classification reads through: a catalog of
  // one skill, and a file read that answers for any path (registered as
  // tools only by the tests that need them, via `extraTools`).
  //
  // Both skill routes answer like the real ones: a `branch` in the body reads
  // that draft (an extra, unmerged skill), no `branch` reads the released
  // catalog. Every call is recorded, so a test can assert which of the two the
  // prompt surface asked for.
  const RFI_BODY = '# RFI\n\nAnswer the RFI.';
  app.post('/api/agent/tools/list_skills', async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    skillRequests.push({ tool: 'list_skills', body: b });
    if (deps?.listDelayMs) await new Promise((r) => setTimeout(r, deps.listDelayMs));
    if (deps?.skillsHang) {
      // Never answered; the socket is let go after the test, whatever the caller did.
      cleanups.push(async () => void req.socket.destroy());
      return;
    }
    const released = [{ name: 'rfi', description: 'RFI answers', path: 'Plugins/Sales/rfi' }, ...(deps?.listedOnly ?? [])];
    res.json({
      skills:
        typeof b.branch === 'string'
          ? [
              ...released,
              { name: 'make-deck', description: 'Decks.', path: 'Plugins/make-deck', unmerged: true, branch: b.branch },
            ]
          : released,
    });
  });
  app.post('/api/agent/tools/get_skill', (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    skillRequests.push({ tool: 'get_skill', body: b });
    // What the real route answers for a skill that fails the Agent Skills
    // standard: the skill exists and is readable, but nothing is served.
    if (
      b.name === 'broken' ||
      (b.name === 'onboard' && (deps?.invalidOnboard === true || (deps?.invalidOnboard === 'once' && onboardReads++ === 0)))
    ) {
      res.json({
        ok: false,
        error: 'skill_invalid',
        skillValidation: [
          {
            field: 'description',
            code: 'description.length',
            message: 'The description must be at most 1,024 characters. It has 1,087.',
            correction: 'Remove at least 63 characters, or move detailed instructions into the body.',
            actual: '1087',
            maximum: 1024,
          },
        ],
      });
      return;
    }
    if (b.name !== 'rfi' && typeof b.branch !== 'string') {
      res.json({ ok: false, error: 'not_found' });
      return;
    }
    const unmergedLine =
      typeof b.branch === 'string' ? `This skill is read from the unmerged branch "${b.branch}" and is not approved.\n\n` : '';
    res.json({
      ok: true,
      kind: 'skill',
      skill: {
        name: b.name,
        description: 'RFI answers',
        path: 'Plugins/Sales/rfi',
        body: `${unmergedLine}${RFI_BODY}`,
        files: [],
      },
    });
  });
  app.post('/api/agent/tools/read_file', (req, res) => {
    const b = (req.body ?? {}) as { path?: string };
    res.json({ content: `contents of ${b.path}` });
  });
  // A live UTCP manual a catalog entry can point at — one tool, dispatched back
  // to the echo above. Mounted always (it costs one route) so a test can add a
  // MANUAL to the served catalog, not merely a tool to the registry: what a
  // `.tool` commit produces is a new entry in `/api/agent/all-tools`, and only
  // registering one end to end proves the request discovered it.
  app.get('/api/test/late-manual', (_req, res) =>
    res.json({
      utcp_version: '1.1.0',
      manual_version: '1.0.0',
      tools: [
        {
          name: 'late_arrival',
          description: 'released after the first request',
          inputs: { type: 'object', properties: { body: { type: 'object', properties: {} } } },
          outputs: { type: 'object', properties: {} },
          tags: [],
          tool_call_template: {
            call_template_type: 'http',
            http_method: 'POST',
            // Literal, not `${API_URL}`: only Bevel-hosted manuals are seeded
            // that variable, and this one stands in for a third-party server.
            url: `${loopbackBase}/api/agent/tools/ask`,
            content_type: 'application/json',
          },
        },
      ],
    }),
  );
  // Resolved after listen; the catalog handler runs later and reads it then,
  // so a manual can point back at this loopback (a live manual endpoint).
  let loopbackBase = '';
  if (deps?.extraManuals) {
    const extra = deps.extraManuals;
    app.get('/api/agent/all-tools', (_req, res) =>
      res.json({ manuals: typeof extra === 'function' ? extra(loopbackBase) : extra }),
    );
  }
  app.use('/api', createManualRoutes(registry, noAuth));
  httpServer = await new Promise<HttpServer>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  // Every server a test opens is closed after it, not only the last: a test
  // that sets up twice would otherwise leave the first one listening.
  const opened = httpServer;
  cleanups.push(() => new Promise<void>((r) => opened.close(() => r())));
  const port = (httpServer.address() as { port: number }).port;
  loopbackBase = `http://127.0.0.1:${port}`;

  const mcp = new McpService(
    {
      loopbackBaseUrl: `http://127.0.0.1:${port}`,
      manualName: 'KNOWLEDGE_BASE',
      parkedResults: fakeParkedResults,
      publicFrontendUrl: 'http://localhost:5173',
      readAgentPreamble: deps?.readAgentPreamble,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    deps?.secretsVault as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    deps?.toolManuals as any,
    undefined, // internalTokens — the fake loopback here accepts any bearer
    deps?.revokeOAuthAccess,
    deps?.auditRecorder,
  );
  lastService = mcp;
  const tokenId = deps?.tokenId === undefined ? 'tok-1' : deps.tokenId;
  return connectClient(mcp, tokenId, deps?.connectionId ?? null, deps?.botUserId ?? null);
}

/** The service `setup` built last — for a test that needs a SECOND request against the same service. */
let lastService: McpService | undefined;

/**
 * One request's server, driven over an in-memory pair. The route builds one
 * server per HTTP request; a test that needs to observe state the service
 * keeps ACROSS requests (the failure memo, the pool) opens a second one here.
 * The initialize message is passed so the server carries instructions,
 * exactly as the route's initialize request would.
 */
async function connectClient(
  mcp: McpService,
  tokenId: string | null,
  connectionId: string | null = null,
  botUserId: string | null = null,
): Promise<Client> {
  const server = await mcp.createRequestServer(
    {
      userId: 'user-A',
      tokenId,
      connectionId,
      ...(botUserId ? { connectionChoice: { botUserId, agentPath: null } } : {}),
      bearer: 'bevel_testkey',
    },
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-client', version: '0.0.0' } } },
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

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c().catch(() => {});
  if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
  httpServer = undefined;
  // A console spy left in place would silently swallow the next test's output.
  vi.restoreAllMocks();
});

describe('McpService (UTCP→MCP proxy)', () => {
  it('lists the discovered tools with clean (prefix-stripped) schemas, envelope intact', async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

    // The direct tools, plus the always-present code-mode meta-tools.
    expect(Object.keys(byName).sort()).toEqual(['ask', 'boom', 'call_tool_chain', 'list_tools', 'refy', 'tools_info']);
    // The manual's schema passes through verbatim: KB tools advertise the same
    // {body} envelope UTCP dispatches on (and that call_tool_chain documents).
    const askSchema = byName.ask.inputSchema as { properties: { body?: { properties?: Record<string, unknown> } } };
    expect(askSchema.properties.body?.properties?.prompt).toBeDefined();
  });

  it('opens every served meta-tool with the guide-first sentence, and states the chain rules nowhere on the chain', async () => {
    // What a chained read does to an IMAGE, a failure or a large result is one
    // of the rules the file tools share, so it is stated once — in the
    // handshake instructions and in the guide — and each meta-tool, like every
    // tool of the platform's own, opens with the one sentence saying where.
    // The clients that drop `instructions` have only descriptions to go on, so
    // that sentence is their way to the rules.
    const client = await setup();
    const { tools } = await client.listTools();
    for (const name of ['call_tool_chain', 'list_tools', 'tools_info']) {
      const served = tools.find((t) => t.name === name)!;
      // Behind its `Call:` line, the first line of every description.
      expect(served.description!.startsWith(`Call: ${name}(`), name).toBe(true);
      expect(splitCallLine(served.description!).rest.startsWith(`${GUIDE_FIRST_SENTENCE} `), name).toBe(true);
      expect(served.description!.split(GUIDE_FIRST_SENTENCE), name).toHaveLength(2);
    }
    const chain = tools.find((t) => t.name === 'call_tool_chain')!;
    expect(chain.description).not.toContain('image_omitted');
    expect(chain.description).not.toContain('Shared rules for all file tools');
  });

  it('a $defs/$ref tool schema survives tools/list and a real MCP client accepts it', async () => {
    // No tokenId filter for this assertion — an OAuth-style session lists all.
    const client = await setup({ tokenId: null });
    const { tools } = await client.listTools(); // throws if the SDK client rejects the payload
    const refy = tools.find((t) => t.name === 'refy')!;
    expect(refy).toBeDefined();
    // Whatever became of the refs, none may leak to the client — an Anthropic-
    // backed client rejects the ENTIRE tools/list over one $ref/$defs.
    const schema = JSON.stringify(refy.inputSchema);
    expect(schema).not.toContain('$ref');
    expect(schema).not.toContain('$defs');
  });

  it('list_tools returns the discovered tools in TS-accessible form', async () => {
    const client = await setup();
    const res = await client.callTool({ name: 'list_tools', arguments: {} });
    const parsed = JSON.parse((res.content as Array<{ text: string }>)[0].text);
    expect(parsed.tools).toContain('KNOWLEDGE_BASE.ask');
    expect(parsed.tools).toContain('KNOWLEDGE_BASE.boom');
  });

  it('call_tool_chain runs TS that invokes a real tool over loopback', async () => {
    const client = await setup();
    const res = await client.callTool({
      name: 'call_tool_chain',
      arguments: { code: "return KNOWLEDGE_BASE.ask({ body: { prompt: 'hi' } });" },
    });
    const parsed = JSON.parse((res.content as Array<{ text: string }>)[0].text);
    expect(parsed.success).toBe(true);
    // The chain executed in the isolated-vm, called the ask endpoint over
    // loopback with the caller's key, and returned its echo result.
    expect(parsed.result).toMatchObject({ text: 'echo: hi' });
  });

  it('dispatches a tool call back through the REST endpoint and returns its result text', async () => {
    const client = await setup();
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hello' } } });
    // The whole structured result is stringified, so both the answer text and the
    // sessionId a client must echo back to poll survive (no collapsing to `text`).
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0].text);
    expect(payload.text).toBe('echo: hello');
    expect(payload.sessionId).toBe('new-sess');
    expect(res.isError).toBeFalsy();
  });

  it('translates a downstream tool failure into an MCP isError result', async () => {
    const client = await setup();
    const res = await client.callTool({ name: 'boom', arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toMatch(/boom/i);
  });

  it('returns an isError result for an unknown tool', async () => {
    const client = await setup();
    const res = await client.callTool({ name: 'ghost', arguments: {} });
    expect(res.isError).toBe(true);
  });
});

describe('McpService — a call inside a chain runs as long as the chain allows', () => {
  /** The chain's answer: its parsed JSON when it succeeded, its text when it failed. */
  async function chain(client: Client, code: string, timeout: number) {
    const res = await client.callTool({ name: 'call_tool_chain', arguments: { code, timeout } }, undefined, { timeout: 90_000 });
    const text = (res.content as Array<{ text: string }>)[0].text;
    return res.isError ? { isError: true as const, text } : { isError: false as const, parsed: JSON.parse(text) };
  }

  it('completes a call over 30 seconds when the chain\'s timeout allows it', { timeout: 90_000 }, async () => {
    // Over the http protocol's own fixed limit of 30 seconds, once, with a
    // real request: what the limit was before this change.
    const client = await setup({ extraTools: ['slow'] });
    const answer = await chain(client, 'return KNOWLEDGE_BASE.slow({ body: { ms: 31000 } });', 45_000);
    expect(answer).toMatchObject({ isError: false, parsed: { success: true, result: { waited: 31000 } } });
  });

  it('stops a call that runs out of the chain\'s time, names it as the chain wrote it, and lets the server go', async () => {
    const client = await setup({ extraTools: ['slow'] });
    const answer = await chain(client, 'return KNOWLEDGE_BASE.slow({ body: { ms: 10000 } });', 2_000);
    expect(answer.isError).toBe(true);
    expect((answer as { text: string }).text).toMatch(
      /`KNOWLEDGE_BASE\.slow` did not answer within about 1\.\d s, the time left in this chain \(timeout 2000 ms\), and was stopped\. Ask it for less in one call/,
    );
    expect(slowCalls).toHaveLength(1);
    await expect(slowCalls[0]).resolves.toBe('cut off');
  });
});

describe('McpService — per-user credential pre-check', () => {
  // The discovered `ask`/`boom` tools live under the `KNOWLEDGE_BASE` manual, so
  // these stubs answer as if that manual declared a per-user variable.
  const vault = (userConfigured: boolean, userAuthorized?: boolean, grantedScopes?: string) => ({
    statusFor: async (_userId: string, keys: string[]) =>
      keys.map((key) => ({ key, adminConfigured: false, userConfigured, userAuthorized, grantedScopes })),
  });
  const manualsWithUserVar = {
    sharedSignInKeysForManual: async () => [],
    userScopedKeysForManual: async (manual: string) =>
      manual === 'KNOWLEDGE_BASE'
        ? [{ key: 'KNOWLEDGE_BASE_API_KEY', name: 'API_KEY', label: 'Your API key', oauth: false }]
        : [],
  };
  const manualsWithOAuthVar = {
    sharedSignInKeysForManual: async () => [],
    userScopedKeysForManual: async (manual: string) =>
      manual === 'KNOWLEDGE_BASE'
        ? [{ key: 'KNOWLEDGE_BASE_GOOGLE', name: 'GOOGLE', label: 'Google', oauth: true }]
        : [],
  };
  // An OAuth var that requires two scopes — for the scope-coverage cases.
  const manualsWithScopedOAuthVar = {
    sharedSignInKeysForManual: async () => [],
    userScopedKeysForManual: async (manual: string) =>
      manual === 'KNOWLEDGE_BASE'
        ? [
            {
              key: 'KNOWLEDGE_BASE_GOOGLE',
              name: 'GOOGLE',
              label: 'Google',
              oauth: true,
              oauthScopes: ['openid', 'https://www.googleapis.com/auth/calendar.readonly'],
            },
          ]
        : [],
  };
  const manualsNoUserVar = {
    sharedSignInKeysForManual: async () => [],
    userScopedKeysForManual: async () =>
      [] as { key: string; name: string; label: string | null; oauth: boolean }[],
  };
  // A WORKSPACE connection (a managed connector an owner connects once for
  // everyone): no personal variable, one shared sign-in.
  const manualsWithSharedSignIn = {
    sharedSignInKeysForManual: async (manual: string) =>
      manual === 'KNOWLEDGE_BASE'
        ? [{ key: 'KNOWLEDGE_BASE_ACCESS_TOKEN', name: 'ACCESS_TOKEN', label: 'HubSpot sign-in', oauthScopes: ['crm.objects.contacts.read'] }]
        : [],
    userScopedKeysForManual: async () => [] as { key: string; name: string; label: string | null; oauth: boolean }[],
  };
  const sharedVault = (adminAuthorized: boolean, adminGrantedScopes?: string) => ({
    statusFor: async (_userId: string, keys: string[]) =>
      keys.map((key) => ({ key, adminConfigured: adminAuthorized, userConfigured: false, adminAuthorized, adminGrantedScopes })),
  });

  describe('a workspace connection nobody has made', () => {
    it('refuses the call with words that say an owner connects it, without resetting the caller’s own grant', async () => {
      const revokeOAuthAccess = vi.fn(async () => undefined);
      const client = await setup({ secretsVault: sharedVault(false), toolManuals: manualsWithSharedSignIn, tokenId: null, revokeOAuthAccess });
      const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hello' } } });
      expect(res.isError).toBe(true);
      const text = (res.content as Array<{ text: string }>)[0].text;
      expect(text).toMatch(/HubSpot sign-in \(a tool owner connects this for the workspace\)/);
      expect(text).toMatch(/\/connect/);
      expect(revokeOAuthAccess).not.toHaveBeenCalled();
    });

    it('is hidden from a connection-key listing until an owner connects it with a covering token', async () => {
      const names = async (c: Awaited<ReturnType<typeof setup>>) => (await c.listTools()).tools.map((t) => t.name).sort();
      const unconnected = await setup({ secretsVault: sharedVault(false), toolManuals: manualsWithSharedSignIn });
      expect(await names(unconnected)).toEqual(['call_tool_chain', 'list_tools', 'tools_info']);
      const underScoped = await setup({ secretsVault: sharedVault(true, 'oauth'), toolManuals: manualsWithSharedSignIn });
      expect(await names(underScoped)).toEqual(['call_tool_chain', 'list_tools', 'tools_info']);
      const connected = await setup({ secretsVault: sharedVault(true, 'oauth crm.objects.contacts.read'), toolManuals: manualsWithSharedSignIn });
      expect(await names(connected)).toEqual(['ask', 'boom', 'call_tool_chain', 'list_tools', 'refy', 'tools_info']);
    });
  });

  it('gates a tool whose personal credential is unset — returns the setup link, not the tool', async () => {
    const client = await setup({ secretsVault: vault(false), toolManuals: manualsWithUserVar });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hello' } } });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/ask/); // names the tool
    expect(text).toMatch(/Your API key/); // names the missing item by label
    expect(text).toContain('http://localhost:5173/connect'); // the setup link
    // Crucially, it did NOT run the tool (no echo payload).
    expect(text).not.toMatch(/echo:/);
  });

  it('lets the tool run once every personal credential is set', async () => {
    const client = await setup({ secretsVault: vault(true), toolManuals: manualsWithUserVar });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hello' } } });
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0].text);
    expect(payload.text).toBe('echo: hello');
  });

  it('never gates a tool whose manual declares no personal credential', async () => {
    const client = await setup({ secretsVault: vault(false), toolManuals: manualsNoUserVar });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse((res.content as Array<{ text: string }>)[0].text).text).toBe('echo: hi');
  });

  it('skips the check entirely when the vault/manual services are not wired', async () => {
    const client = await setup(); // no deps → check is a no-op
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBeFalsy();
  });

  it('gates an OAuth var whose row exists but is NOT yet authorized', async () => {
    // Row present (userConfigured) but no token yet (userAuthorized:false) → needs auth.
    const client = await setup({
      secretsVault: vault(true, false),
      toolManuals: manualsWithOAuthVar,
    });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/Google/);
    expect(text).toContain('/connect');
    expect(text).not.toMatch(/echo:/);
  });

  it('lets the tool run once the OAuth var is authorized', async () => {
    const client = await setup({
      secretsVault: vault(true, true),
      toolManuals: manualsWithOAuthVar,
    });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse((res.content as Array<{ text: string }>)[0].text).text).toBe('echo: hi');
  });

  it('gates an authorized OAuth var whose token is missing a now-required scope', async () => {
    // Authorized, but the token was granted only `openid` while the tool now
    // requires `calendar.readonly` too → route to re-auth instead of a provider 400.
    const client = await setup({
      secretsVault: vault(true, true, 'openid'),
      toolManuals: manualsWithScopedOAuthVar,
    });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/Google/);
    expect(text).toContain('/connect');
    expect(text).not.toMatch(/echo:/);
  });

  it('lets the tool run when the token covers every now-required scope', async () => {
    const client = await setup({
      secretsVault: vault(true, true, 'openid https://www.googleapis.com/auth/calendar.readonly'),
      toolManuals: manualsWithScopedOAuthVar,
    });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse((res.content as Array<{ text: string }>)[0].text).text).toBe('echo: hi');
  });

  it('gates an authorized OAuth var whose token has no recorded granted scopes', async () => {
    // A token minted before granted scopes were captured (grantedScopes undefined)
    // cannot prove it covers the required scopes → fail safe to re-auth.
    const client = await setup({
      secretsVault: vault(true, true, undefined),
      toolManuals: manualsWithScopedOAuthVar,
    });
    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toContain('/connect');
  });

  // A sign-in that EXISTS but is broken resets an interactive session's own
  // grant, so the MCP client re-runs the browser authorization and lands the
  // user on /connect. Never-configured tools and connection-key sessions must
  // NOT trigger it.
  describe('session-grant reset (re-auth trigger)', () => {
    const revokeSpy = () => {
      const calls: string[] = [];
      return { calls, fn: async (bearer: string) => void calls.push(bearer) };
    };

    it('revokes the session grant when an EXISTING sign-in is broken (OAuth session)', async () => {
      const revoke = revokeSpy();
      // Row exists (userConfigured) but sign-in never completed / grant dead.
      const client = await setup({
        secretsVault: vault(true, false),
        toolManuals: manualsWithOAuthVar,
        tokenId: null,
        revokeOAuthAccess: revoke.fn,
      });
      const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
      expect(res.isError).toBe(true);
      expect(revoke.calls).toEqual(['bevel_testkey']); // the session's bearer
    });

    it('also triggers for an authorized-but-under-scoped sign-in', async () => {
      const revoke = revokeSpy();
      const client = await setup({
        secretsVault: vault(true, true, 'openid'),
        toolManuals: manualsWithScopedOAuthVar,
        tokenId: null,
        revokeOAuthAccess: revoke.fn,
      });
      await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
      expect(revoke.calls.length).toBe(1);
    });

    it('does NOT trigger for a never-configured sign-in (no row) — just the /connect link', async () => {
      const revoke = revokeSpy();
      const client = await setup({
        secretsVault: vault(false),
        toolManuals: manualsWithOAuthVar,
        tokenId: null,
        revokeOAuthAccess: revoke.fn,
      });
      const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
      expect(res.isError).toBe(true);
      expect(revoke.calls).toEqual([]);
    });

    it('does NOT trigger on a connection-key session (no grant to reset)', async () => {
      const revoke = revokeSpy();
      const client = await setup({
        secretsVault: vault(true, false),
        toolManuals: manualsWithOAuthVar,
        tokenId: 'tok-1',
        revokeOAuthAccess: revoke.fn,
      });
      await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
      expect(revoke.calls).toEqual([]);
    });
  });

  // Connection-key sessions are autonomous pipelines: a tool whose personal
  // credentials aren't satisfied is not REGISTERED at all (absent from
  // tools/list), instead of failing mid-run at call time.
  describe('listing-time filter (connection-key sessions only)', () => {
    const toolNames = async (client: Awaited<ReturnType<typeof setup>>) =>
      (await client.listTools()).tools.map((t) => t.name).sort();

    it('hides a tool with an unset personal credential from a connection-key session', async () => {
      const client = await setup({ secretsVault: vault(false), toolManuals: manualsWithUserVar });
      // The KNOWLEDGE_BASE tools are gone; the meta-tools always remain.
      expect(await toolNames(client)).toEqual(['call_tool_chain', 'list_tools', 'tools_info']);
    });

    it('lists the tool once the personal credential is set', async () => {
      const client = await setup({ secretsVault: vault(true), toolManuals: manualsWithUserVar });
      expect(await toolNames(client)).toEqual(['ask', 'boom', 'call_tool_chain', 'list_tools', 'refy', 'tools_info']);
    });

    /**
     * The worked example in `call_tool_chain`'s description has to be derived
     * from the tools THIS caller is actually served. Derived from the unfiltered
     * catalog it could name a credential-gated tool the filter just removed —
     * an example a connection-key caller copies and cannot call at all.
     */
    it('never writes the worked example against a tool it just hid', async () => {
      const hidden = await setup({ secretsVault: vault(false), toolManuals: manualsWithUserVar });
      const chain = (await hidden.listTools()).tools.find((t) => t.name === 'call_tool_chain')!;
      expect(chain.description).not.toMatch(/return KNOWLEDGE_BASE\.\w+\(/);
      // The same catalog, with the credential set, does print one — so the
      // assertion above is the filter at work, not an example that never exists.
      const served = await setup({ secretsVault: vault(true), toolManuals: manualsWithUserVar });
      const shown = (await served.listTools()).tools.find((t) => t.name === 'call_tool_chain')!;
      expect(shown.description).toMatch(/return KNOWLEDGE_BASE\.\w+\(/);
    });

    it('keeps the full listing for an OAuth/JWT session (tokenId null) — the caller configures interactively', async () => {
      const client = await setup({
        secretsVault: vault(false),
        toolManuals: manualsWithUserVar,
        tokenId: null,
      });
      expect(await toolNames(client)).toEqual(['ask', 'boom', 'call_tool_chain', 'list_tools', 'refy', 'tools_info']);
    });
  });
});

describe('McpService — agent instructions', () => {
  const KB_TOOLS = ['start_session', 'grep', 'list_files', 'read_file'];

  it("sends the platform text and the preamble as the session's instructions", async () => {
    const client = await setup({ readAgentPreamble: async () => 'Acme builds solar farms.\n\nProjects live in Projects/.' });
    expect(client.getInstructions()).toBe(`${PLATFORM}\n\nAcme builds solar farms.\n\nProjects live in Projects/.`);
  });

  it('sends the platform text alone when no reader is wired', async () => {
    const client = await setup();
    expect(client.getInstructions()).toBe(PLATFORM);
  });

  it('a throwing reader still yields a session, with the platform text as its instructions and a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = await setup({
      readAgentPreamble: async () => {
        throw Object.assign(new Error('disk'), { code: 'EIO' });
      },
      extraTools: KB_TOOLS,
    });
    expect(client.getInstructions()).toBe(PLATFORM);
    // The error itself rides along, so a terminal shows its stack.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcp-description.md'),
      expect.objectContaining({ message: 'disk' }),
    );
    // And the four tools carry the fixed line alone — behind the call line,
    // which stays first whatever is prepended, and ahead of the guide-first
    // opening every listed tool has.
    const { tools } = await client.listTools();
    for (const name of KB_TOOLS) {
      expect(tools.find((t) => t.name === name)?.description).toBe(
        `Call: KNOWLEDGE_BASE.${name}({})\n\n${TOOL_PREFIX_LINE}\n\n${GUIDE_FIRST_SENTENCE} original ${name} description`,
      );
    }
  });

  it('prefixes exactly the four knowledge-base tools; every other description gains only its call line and the guide-first opening', async () => {
    const client = await setup({ readAgentPreamble: async () => 'Acme builds solar farms.', extraTools: KB_TOOLS });
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.description]));
    const prefix = `${TOOL_PREFIX_LINE} Acme builds solar farms.`;
    for (const name of KB_TOOLS) {
      expect(byName[name], name).toBe(
        `Call: KNOWLEDGE_BASE.${name}({})\n\n${prefix}\n\n${GUIDE_FIRST_SENTENCE} original ${name} description`,
      );
    }
    // Regression: the rest carries only what the catalog gives every tool —
    // its own call line, then the guide-first opening — and never the purpose
    // prefix; the meta-tools open the same way.
    expect(byName.ask).toBe(`Call: KNOWLEDGE_BASE.ask({ body: { prompt: "..." } })\n\n${GUIDE_FIRST_SENTENCE} echo the prompt`);
    expect(byName.boom).toBe(`Call: KNOWLEDGE_BASE.boom({})\n\n${GUIDE_FIRST_SENTENCE} always errors`);
    // Its `to` is an array of a `$ref`'d shape: the example takes the type at
    // the top and says nothing about what is inside — the interface does that.
    expect(byName.refy).toBe(
      `Call: KNOWLEDGE_BASE.refy({ body: { to: [] } })\n\n${GUIDE_FIRST_SENTENCE} has $defs/$ref in its schema`,
    );
    for (const meta of ['call_tool_chain', 'list_tools', 'tools_info']) {
      expect(byName[meta], meta).not.toContain(TOOL_PREFIX_LINE);
      expect(splitCallLine(byName[meta]!).rest.startsWith(`${GUIDE_FIRST_SENTENCE} `), meta).toBe(true);
    }
  });

  it('a connection-key session with filtered tools still prefixes the four', async () => {
    // The listing filter registers only ready tools; the fake manual catalog
    // says every tool is ready, so the four survive it and carry the prefix.
    const vault = { statusFor: async (_u: string, keys: string[]) => keys.map((key) => ({ key, userConfigured: true })) };
    const manuals = { sharedSignInKeysForManual: async () => [], userScopedKeysForManual: async () => [{ key: 'KNOWLEDGE_BASE_X', name: 'X', oauth: false }] };
    const client = await setup({
      readAgentPreamble: async () => 'Acme.',
      extraTools: KB_TOOLS,
      secretsVault: vault,
      toolManuals: manuals,
      tokenId: 'tok-1',
    });
    const { tools } = await client.listTools();
    for (const name of KB_TOOLS) {
      expect(tools.find((t) => t.name === name)?.description).toContain(`\n\n${TOOL_PREFIX_LINE} Acme.`);
      expect(tools.find((t) => t.name === name)?.description.startsWith('Call: ')).toBe(true);
    }
  });
});

describe('McpService — manual names that rewrite to one identifier', () => {
  // The shared layer rewrites `[^\w]` to `_`, so these two are one name to it.
  const colliding = (name: string): CallTemplate =>
    ({ name, call_template_type: 'http', url: 'http://127.0.0.1:9/never-dialed', http_method: 'GET' }) as CallTemplate;

  it('registers neither colliding manual, names both in the warning, and keeps the rest of the surface', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = await setup({ extraManuals: [colliding('notion-eu'), colliding('notion.eu')] });

    const names = (await client.listTools()).tools.map((t) => t.name);
    // The KB manual's tools are untouched by the collision.
    expect(names).toContain('ask');
    // Neither collider made it into the surface — no tool carries the shared prefix.
    expect(names.some((n) => n.startsWith('notion_eu'))).toBe(false);

    // Each warning names BOTH manuals, so pick each by the one it is about.
    const messages = warn.mock.calls.map((c) => String(c[0]));
    const forEu = messages.find((m) => m.includes('skipping manual "notion-eu"'));
    const forDotEu = messages.find((m) => m.includes('skipping manual "notion.eu"'));
    expect(forEu).toMatch(/rewrites to "notion_eu".*"notion\.eu"/);
    expect(forDotEu).toMatch(/rewrites to "notion_eu".*"notion-eu"/);
  });

  it('a manual whose name rewrites to the KB manual’s loses; the KB manual keeps its name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = await setup({ extraManuals: [colliding('KNOWLEDGE-BASE')] });

    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('ask');
    expect(warn.mock.calls.map((c) => String(c[0])).some((m) => m.includes('"KNOWLEDGE-BASE"') && m.includes('rewrites to'))).toBe(true);
  });
});

describe('McpService — the stateless endpoint reads the live catalog', () => {
  /**
   * The freshness the STATELESS hosted endpoint gets for free, against the
   * real service rather than a stand-in: because every request discovers the
   * live catalog for itself, a manual released between two requests is in the
   * second one's answer — no session to invalidate, no notification to honour,
   * no reconnect. This is the half of the guarantee `/api/mcp` owes; the
   * commit → catalog half is `catalog-cache-invalidation.ts`'s.
   *
   * Asserted through `McpService` itself, and through the CATALOG the loopback
   * serves (`GET /api/agent/all-tools`) rather than the registry behind the KB
   * manual — that catalog is what a committed `.tool` lands in, so a manual
   * appearing there and being discovered, registered and listed within one
   * request is the whole path the criterion names. A stub that re-reads a
   * mutable array proves only that the array was re-read; this fails if the
   * service caches its tool surface, its catalog fetch, or its registrations
   * across requests.
   */
  /** The catalog entry a committed `.tool` becomes: a manual to go and read. */
  const lateManual = (loopbackBase: string): CallTemplate =>
    ({
      name: 'late_manual',
      call_template_type: 'http',
      url: `${loopbackBase}/api/test/late-manual`,
      http_method: 'GET',
    }) as CallTemplate;

  it("a manual released between two requests is in the second request's answer", async () => {
    // The catalog the loopback serves, read afresh by each request.
    let released = false;
    const client = await setup({ extraManuals: (base) => (released ? [lateManual(base)] : []) });
    expect((await client.listTools()).tools.some((t) => t.name.includes('late_arrival'))).toBe(false);

    // The commit lands: a `.tool` is released and the catalog now lists it.
    // Nothing reconnects, nothing is told.
    released = true;

    const second = await connectClient(lastService!, 'tok-1');
    const after = (await second.listTools()).tools.map((t) => t.name);
    expect(after.some((n) => n.includes('late_arrival'))).toBe(true);
    // Still everything it had before: a new manual is added to the surface,
    // not swapped for it.
    expect(after).toContain('ask');

    // The first request's own server, meanwhile, keeps the surface it
    // discovered — one catalog per request, shared by that request's messages
    // and nothing beyond. That is not a staleness bug but the shape of the
    // endpoint: a client here makes a NEW request, and the new request sees
    // the new manual. The long-lived-connection case is what the local
    // bridge's catalog watch exists for.
    expect((await client.listTools()).tools.some((t) => t.name.includes('late_arrival'))).toBe(false);
  });
});

describe('McpService — a collision ends when its sibling is renamed away', () => {
  const collider = (name: string): CallTemplate =>
    ({ name, call_template_type: 'http', url: 'http://127.0.0.1:9/never-dialed', http_method: 'GET' }) as CallTemplate;

  it('does not carry the collision in the memo: the survivor is retried the next request, not skipped for the TTL', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The catalog the loopback serves; the second request reads it after the edit.
    const catalog: CallTemplate[] = [collider('notion-eu'), collider('notion.eu')];
    const client = await setup({ extraManuals: () => catalog });

    // Request 1: the pair collides and each is refused with the collision reason.
    await client.listTools();
    const collisionWarned = (name: string) =>
      warn.mock.calls.map((c) => String(c[0])).some((m) => m.includes(`skipping manual "${name}"`) && m.includes('rewrites to'));
    expect(collisionWarned('notion-eu')).toBe(true);
    warn.mockClear();

    // The admin renames one away; the survivor no longer collides. Request 2,
    // same service and same failure memo.
    catalog.splice(1, 1);
    await (await connectClient(lastService!, 'tok-1')).listTools();

    // Positive proof of a fresh attempt: the survivor now reaches real
    // registration and fails on its unreachable URL, logging the plain
    // registration-failure warning `skipping manual "notion-eu": <net error>`.
    // That message is distinct from BOTH the collision warning (`rewrites to`)
    // and the memo short-circuit (`recent failure, not retried`) — so its
    // presence, with those two absent, is exactly "retried this request".
    const messagesFor = (name: string) => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes(`"${name}"`));
    const survivor = messagesFor('notion-eu');
    expect(survivor.some((m) => m.includes('recent failure, not retried'))).toBe(false);
    expect(survivor.some((m) => m.includes('rewrites to'))).toBe(false);
    expect(survivor.some((m) => m.startsWith('[mcp] skipping manual "notion-eu": ') && !m.includes('rewrites to'))).toBe(true);
  });
});

describe('McpService — the Audit log records what an agent calls', () => {
  /** A recorder that keeps every event, and the same thing as the proxy's collaborator type. */
  function spyRecorder(): IAgentEventRecorder & { events: AgentEventInput[] } {
    const events: AgentEventInput[] = [];
    return { events, record: (e) => void events.push(e) };
  }
  const text = (res: Awaited<ReturnType<Client['callTool']>>) => (res.content as Array<{ text: string }>)[0].text;
  // Recording is fire-and-forget behind the call; give the microtasks a turn.
  const settle = () => new Promise((r) => setTimeout(r, 10));

  it('records a direct platform tool call as a hexis capability under the connection key, with its outcome', async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder });

    await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hello' } } });
    await client.callTool({ name: 'boom', arguments: {} });
    await settle();

    expect(recorder.events).toHaveLength(2);
    expect(recorder.events[0]).toMatchObject({
      userId: 'user-A',
      principal: { kind: 'key', id: 'tok-1' },
      kind: 'capability',
      manual: null,
      name: 'ask',
      outcome: 'ok',
    });
    expect(typeof recorder.events[0].durationMs).toBe('number');
    // The tool answered with an error result — recorded as such, not as ok.
    expect(recorder.events[1]).toMatchObject({ kind: 'capability', name: 'boom', outcome: 'error' });
  });

  it('records a chain as a capability AND each call made inside it', async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder });

    await client.callTool({
      name: 'call_tool_chain',
      arguments: { code: "KNOWLEDGE_BASE.ask({ body: { prompt: 'one' } }); return KNOWLEDGE_BASE.ask({ body: { prompt: 'two' } });" },
    });
    await settle();

    const names = recorder.events.map((e) => `${e.kind}:${e.name}:${e.outcome}`);
    // The two inner calls finish (and are recorded) before the chain itself.
    expect(names).toEqual(['capability:ask:ok', 'capability:ask:ok', 'capability:call_tool_chain:ok']);
  });

  it('attributes an OAuth caller to its agent connection, and records nothing for a caller with neither', async () => {
    const asAgent = spyRecorder();
    const agent = await setup({ auditRecorder: asAgent, tokenId: null, connectionId: 'conn-1' });
    await agent.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    await settle();
    expect(asAgent.events[0]).toMatchObject({ principal: { kind: 'agent', id: 'conn-1' }, name: 'ask' });

    const nobody = spyRecorder();
    const jwt = await setup({ auditRecorder: nobody, tokenId: null, connectionId: null });
    await jwt.callTool({ name: 'ask', arguments: { body: { prompt: 'hi' } } });
    await settle();
    expect(nobody.events).toEqual([]);
  });

  it('records a read inside a skill folder as that skill, and a read elsewhere as the read', async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder, extraTools: ['read_file', 'list_skills'] });

    await client.callTool({ name: 'read_file', arguments: { body: { path: 'Plugins/Sales/rfi/SKILL.md' } } });
    await client.callTool({ name: 'read_file', arguments: { body: { path: 'KnowledgeBase/Product/roadmap.md' } } });
    await settle();

    expect(recorder.events[0]).toMatchObject({ kind: 'skill', manual: 'Plugins/Sales/rfi', name: 'rfi', outcome: 'ok' });
    expect(recorder.events[1]).toMatchObject({ kind: 'capability', manual: null, name: 'read_file', outcome: 'ok' });
  });

  it('records a prompt read as a skill, with an error outcome when the skill is unknown', async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder });
    // A name the harness's catalog does not have: get_skill answers not_found.
    await expect(client.getPrompt({ name: 'nope' })).rejects.toThrow(/Unknown skill/);
    await settle();
    expect(recorder.events[0]).toMatchObject({ kind: 'skill', name: 'nope', outcome: 'error' });
  });

  /** A prompt IS a skill load, so an invalid skill is not silently served and
   * not silently unknown: the failed rules name what to correct. */
  it('a prompt for an invalid skill names the failed rules instead of serving it', async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder });
    await expect(client.getPrompt({ name: 'broken' })).rejects.toThrow(
      /fails the Agent Skills validation: description: The description must be at most 1,024 characters/,
    );
    await settle();
    // The refusal is a read all the same: it is recorded as an error, like the
    // unknown-name case, and not lost to the error the read answers with.
    expect(recorder.events[0]).toMatchObject({ kind: 'skill', name: 'broken', outcome: 'error' });
  });

  /**
   * Prompts ARE skills, and a skill offered as a prompt is one the
   * organisation released: the two prompt handlers name no branch, so a draft's
   * skills never reach a client's slash-command menu.
   */
  /**
   * The loopback's real 15-second deadline fires (`AbortSignal.timeout`), and
   * the `DOMException` it rejects with is logged by the `catch` that degrades.
   * The installed sink reads the record the way pino's error serializer does:
   * the escaped copy every sink logs, every key listed and read. On 2026-11-23
   * that read threw out of the `catch`, and the call answered
   * `Value of "this" must be of DOMException` instead of its degraded result.
   */
  it('a loopback that times out degrades the call as written, and the log holds the timeout with its label', async () => {
    const lines: Array<{ message: string; record?: Record<string, unknown> }> = [];
    const serializing = (): ILogger => {
      const write = (message: string, fields?: LogFields) => {
        const err = fields?.err;
        if (!(err instanceof Error)) return void lines.push({ message });
        const copy = oneLineError(err) as unknown as Record<string, unknown>;
        const record: Record<string, unknown> = { type: copy.constructor && (copy.constructor as { name: string }).name };
        for (const key in copy) record[key] = copy[key];
        record.message = copy.message;
        record.stack = copy.stack;
        lines.push({ message, record });
      };
      return { debug: write, info: write, warn: write, error: write, child: () => serializing() };
    };
    const restore = setLogger(serializing());
    try {
      const client = await setup({ skillsHang: true });
      const { prompts } = await client.listPrompts();
      // `fetchSkillList` degrades to no skills: the platform prompt alone.
      expect(prompts.map((p) => p.name)).toEqual(['onboard']);
      const logged = lines.find((l) => l.message === 'skill list_skills loopback threw:');
      expect(logged?.record).toMatchObject({ type: 'DOMException', name: 'TimeoutError', code: 23 });
      expect(String(logged?.record?.stack)).toContain('TimeoutError');
      expect(lines.some((l) => l.message.includes('Value of "this"'))).toBe(false);
    } finally {
      setLogger(restore);
    }
  }, 30_000);

  it('serves prompts from the default branch only, never a draft', async () => {
    const client = await setup();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['onboard', 'rfi']);

    const got = await client.getPrompt({ name: 'rfi' });
    const text = got.messages[0].content.text as string;
    expect(text).toContain('Answer the RFI.');
    expect(text).not.toContain('unmerged');

    // The loopback bodies prove it: had either handler passed a branch, the
    // harness would have answered with the draft's skill and its notice.
    expect(skillRequests.map((r) => r.tool)).toEqual(['list_skills', 'get_skill']);
    expect(skillRequests.every((r) => r.body.branch === undefined)).toBe(true);
  });

  it('offers the platform onboard prompt, pointing at the guide section, while no skill takes its name', async () => {
    const client = await setup();
    const got = await client.getPrompt({ name: 'onboard' });
    expect(got.messages[0].content.text).toContain('get_agent_guide({ body: { section: "onboarding" } })');
  });

  it("an invalid workspace onboard skill keeps the name, and its prompt answers the failed rules, never the platform text", async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder, invalidOnboard: true });
    // The deliverable list cannot see the broken skill, and still the name is
    // the workspace's: the platform's onboarding text must not quietly stand
    // in for an organisation's own while that one needs repair.
    await expect(client.getPrompt({ name: 'onboard' })).rejects.toThrow(
      /fails the Agent Skills validation: description: The description must be at most 1,024 characters/,
    );
    await settle();
    expect(recorder.events[0]).toMatchObject({ kind: 'skill', name: 'onboard', outcome: 'error' });
  });

  it('reuses the probe read for a hidden invalid onboard skill: one read, its refusal even when a second read would not find it', async () => {
    const recorder = spyRecorder();
    const client = await setup({ auditRecorder: recorder, invalidOnboard: 'once' });
    // The probe that found the invalid skill IS the read that answers it.
    // Reading the same skill again would double the reads, and could replace
    // the diagnosed refusal with "Unknown skill" if the skill is gone by then.
    await expect(client.getPrompt({ name: 'onboard' })).rejects.toThrow(
      /fails the Agent Skills validation: description: The description must be at most 1,024 characters/,
    );
    expect(skillRequests.filter((r) => r.tool === 'get_skill')).toHaveLength(1);
    await settle();
    expect(recorder.events[0]).toMatchObject({ kind: 'skill', name: 'onboard', outcome: 'error' });
  });

  it('records the duration of the read that answers the prompt, without the onboard probe before it', async () => {
    const recorder = spyRecorder();
    // The probe's list read is slow; the read that answers is not. The
    // recorded duration must cover the answer only.
    const client = await setup({ auditRecorder: recorder, invalidOnboard: true, listDelayMs: 300 });
    await expect(client.getPrompt({ name: 'onboard' })).rejects.toThrow(/fails the Agent Skills validation/);
    await settle();
    expect(recorder.events[0]).toMatchObject({ kind: 'skill', name: 'onboard', outcome: 'error' });
    expect(recorder.events[0].durationMs).toBeLessThan(200);
  });

  it("serves a workspace's own onboard skill in the platform prompt's place, and never the platform text when reading it fails", async () => {
    const client = await setup({ listedOnly: [{ name: 'onboard', description: 'Our own onboarding', path: 'Plugins/People/onboard' }] });
    const { prompts } = await client.listPrompts();
    // The workspace's skill, in the catalog's own order; the platform's prompt is not added beside it.
    expect(prompts.map((p) => [p.name, p.description])).toEqual([
      ['rfi', 'RFI answers'],
      ['onboard', 'Our own onboarding'],
    ]);
    // The skill is listed but its read answers not-found (the harness knows
    // only `rfi`): the same failed read any prompt gets, never the platform's
    // onboarding text under the workspace's name.
    await expect(client.getPrompt({ name: 'onboard' })).rejects.toThrow(/Unknown skill "onboard"/);
  });

  it('serves a connection made as a bot its skills, and not the onboarding meant for the person', async () => {
    const client = await setup({ botUserId: 'bot-support' });
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual(['rfi']);
    await expect(client.getPrompt({ name: 'onboard' })).rejects.toThrow(/Unknown skill "onboard"/);
  });

  it('records a call refused for a missing sign-in as denied, without running the tool', async () => {
    const recorder = spyRecorder();
    const vault = { statusFor: async (_u: string, keys: string[]) => keys.map((key) => ({ key, adminConfigured: false, userConfigured: false })) };
    const manuals = {
      sharedSignInKeysForManual: async () => [],
      userScopedKeysForManual: async (manual: string) =>
        manual === 'KNOWLEDGE_BASE' ? [{ key: 'KNOWLEDGE_BASE_API_KEY', name: 'API_KEY', label: 'Your API key', oauth: false }] : [],
    };
    const client = await setup({ auditRecorder: recorder, secretsVault: vault, toolManuals: manuals });

    const res = await client.callTool({ name: 'ask', arguments: { body: { prompt: 'hello' } } });
    await settle();

    expect(text(res)).not.toMatch(/echo:/);
    expect(recorder.events).toEqual([
      expect.objectContaining({ kind: 'capability', name: 'ask', outcome: 'denied', durationMs: null }),
    ]);
  });
});
