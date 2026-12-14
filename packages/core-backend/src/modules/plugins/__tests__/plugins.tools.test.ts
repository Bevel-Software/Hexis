import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry, createManualRoutes } from '../../tool-registry/index.js';
import { InternalTokenService } from '../../../__tests__/tool-wiring.js';
import { createToolAuthMiddleware } from '../../../__tests__/tool-wiring.js';
import { keyOrSessionAuth } from '../../../__tests__/tool-wiring.js';
import { createAuthMiddleware } from '../../../__tests__/tool-wiring.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { TOOL_DESCRIPTION_CAP } from '../../tool-registry/index.js';
import { CLIENT_SHORT_CUT, clientVisibleLength } from '../../../__tests__/tool-description.js';
import { GUIDE_FIRST_SENTENCE } from '../../tool-registry/index.js';
import { registerPluginsTools, CREATE_PLUGIN, myKnowledgeFolderDef, myKnowledgeFolderDescription, myPluginDef, myPluginDescription } from '../plugins.tools.js';
import { createPluginCreationRoutes } from '../plugins.routes.js';
import { VersionControlDomainError } from '../../../shared/domain-errors.js';
import { PluginProvisionError } from '../plugin-provision.service.js';
import type { ConnectionIdentities } from '../../tool-auth/index.js';

/**
 * The plugin tools are DESCRIPTIONS of the app's own creation endpoints.
 * Two things to hold: the definitions point at those endpoints and are in
 * every surface's catalog; and the endpoints admit an agent's connection
 * key through the key-or-session gate exactly as they admit a session —
 * one implementation, whoever knocks.
 */

const ALICE = { id: 'user-alice', email: 'alice@x.com', name: 'Alice' };
/** A bot Alice may act as: its own users row and address. */
const PLUGIN_MAKER = { id: 'user-plugin-maker', email: 'plugin-maker@agent.hexis', name: 'Plugin maker' };

/** `my_plugin` as the catalog lists it for `layout`, on the external surface. */
async function listedMyPlugin(): Promise<{ description: string }> {
  const registry = new ToolRegistry();
  registerPluginsTools(registry);
  const listed = (await registry.listExternal({ userEmail: ALICE.email })).find((t) => t.name === 'my_plugin');
  expect(listed, 'my_plugin is not in the external catalog').toBeDefined();
  return listed as { description: string };
}

/** The rule, in the words a client must be handed before any cut. */
const RULE = [
  "The caller's personal space for skills and tools, created on first use.",
  'It holds only skills and tools.',
  'Notes, knowledge and other documents do NOT go here',
  'what the person calls private goes in their personal space for knowledge (`my_knowledge_folder`), without asking where',
  'anything else goes where it belongs in a Knowledge space.',
];

describe('the tool definitions', () => {
  it('describe the creation endpoints, and reach every surface', async () => {
    expect((CREATE_PLUGIN.tool_call_template as unknown as { url: string }).url).toBe('${API_URL}/api/plugins');
    expect((myPluginDef().tool_call_template as unknown as { url: string }).url).toBe('${API_URL}/api/plugins/personal-space');
    const registry = new ToolRegistry();
    registerPluginsTools(registry);
    for (const tools of [await registry.listExternal({ userEmail: ALICE.email }), await registry.listInternal({ userEmail: ALICE.email })]) {
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['my_plugin', 'create_plugin', 'my_knowledge_folder']));
    }
  });
});

/**
 * `my_knowledge_folder`: the person's private knowledge folder. It says the
 * rule first (what the person calls private goes here, without a question),
 * names the path in the deployment's own root name, and is a WRITE tool, so a
 * read-only connection's catalog leaves it out (`declaresWrite`, which the
 * manual routes filter on).
 */
describe('what my_knowledge_folder tells an agent', () => {
  async function listed(): Promise<string> {
    const registry = new ToolRegistry();
    registerPluginsTools(registry);
    return (await registry.listExternal({ userEmail: ALICE.email })).find((t) => t.name === 'my_knowledge_folder')!.description!;
  }

  it('states the rule within the cut, says what a personal space is, and points skills at my_plugin', async () => {
    {
      const description = await listed();
      const cut = description.slice(0, CLIENT_SHORT_CUT);
      expect(cut).toContain("The caller's personal space for knowledge, created on first use");
      expect(cut).toContain('where anything the person calls private goes');
      expect(cut).toContain('without asking them where');
      expect(description).toContain('No drafts: a change applies at once, and the earlier text is kept as a version.');
      expect(description).toContain('Text files only.');
      expect(description).toContain('Readable only by its owner, not even admins.');
      expect(description).toContain("Returns `path` (the space's name: the first part of every path into it) and `created`.");
      expect(description).toContain('Skills and tools go in `my_plugin`, not here.');
      // The repository folder is no longer where it points.
      expect(description).not.toContain('/personal/<email part>-<id>');
      expect(clientVisibleLength({ name: 'my_knowledge_folder', description })).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
    }
  });

  it('says the same whatever layout is applied after registration', async () => {
    const registry = new ToolRegistry();
    const kb = testKbContext();
    registerPluginsTools(registry);
    const before = (await registry.listInternal()).find((t) => t.name === 'my_knowledge_folder')!.description!;
    kb.applyLayout({ knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' });
    const after = (await registry.listInternal()).find((t) => t.name === 'my_knowledge_folder')!.description!;
    expect(after).toBe(before);
    expect(after).toContain(myKnowledgeFolderDescription());
  });

  it('is hosted at POST /api/knowledge/personal-space and takes nothing', () => {
    const def = myKnowledgeFolderDef();
    expect((def.tool_call_template as unknown as { url: string }).url).toBe('${API_URL}/api/knowledge/personal-space');
    expect((def.tool_call_template as unknown as { http_method: string }).http_method).toBe('POST');
  });

  it('is left out of the manual a read-only connection is served, and offered to a read-write one', async () => {
    const registry = new ToolRegistry();
    registerPluginsTools(registry);
    let scope: 'read' | 'write' = 'read';
    const app = express();
    app.use(
      createManualRoutes(registry, (req, _res, next) => {
        req.toolAuth = { source: 'internal', scope, userId: ALICE.id };
        next();
      }),
    );
    const server = await new Promise<HttpServer>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address() as { port: number };
      const names = async () =>
        ((await (await fetch(`http://127.0.0.1:${port}/agent/internal/utcp`)).json()) as { tools: { name: string }[] }).tools.map((t) => t.name);
      expect(await names()).not.toContain('my_knowledge_folder');
      scope = 'write';
      expect(await names()).toContain('my_knowledge_folder');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

/**
 * What `my_plugin` TELLS an agent. It answers the person's personal space
 * for skills and tools: no plugin, no drafts, no MCP servers, readable only
 * by its owner. A note or any document goes elsewhere, and what the person
 * calls private goes in their personal space for knowledge.
 */
describe('what my_plugin tells an agent about the personal space', () => {
  it('states the rule and what the space is', async () => {
    const { description } = await listedMyPlugin();
    for (const phrase of RULE) expect(description, phrase).toContain(phrase);
    expect(description).toContain("Returns `path` (the space's name: the first part of every path into it) and `skillsDir` (the same)");
    expect(description).toContain('and a tool as a `.tool` file.');
    expect(description).toContain('No drafts: a change applies at once. No MCP servers: those need a plugin.');
    expect(description).toContain('Readable only by its owner, not even admins.');
    // It is no plugin folder in a repository any more.
    expect(description).not.toContain('personal plugin');
    expect(description).not.toContain('/personal/<email part>-<id>');
    expect(description).not.toContain('personal knowledge folder');
  });

  it('says the same whatever layout is applied after registration, on both surfaces', async () => {
    const registry = new ToolRegistry();
    const kb = testKbContext();
    registerPluginsTools(registry);
    kb.applyLayout({ knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' });
    for (const tools of [await registry.listExternal(), await registry.listInternal()]) {
      const description = tools.find((t) => t.name === 'my_plugin')!.description!;
      expect(description).toContain(myPluginDescription());
      expect(description).not.toContain('Docs');
    }
  });

  /**
   * claude.ai cuts a tool description near `CLIENT_SHORT_CUT` characters,
   * counted from the guide-first sentence the registry puts in front. The
   * rule has to be inside that window.
   */
  it(`states the whole rule within the first ${CLIENT_SHORT_CUT} characters a client is handed, and stays inside the cap`, async () => {
    const { description } = await listedMyPlugin();
    expect(description.startsWith(`${GUIDE_FIRST_SENTENCE} `), 'the opener is counted too').toBe(true);
    const cut = description.slice(0, CLIENT_SHORT_CUT);
    for (const phrase of RULE) expect(cut, `"${phrase}" falls past the ${CLIENT_SHORT_CUT}-character cut`).toContain(phrase);
    expect(clientVisibleLength({ name: 'my_plugin', description })).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
  });

  it('is hosted at POST /api/plugins/personal-space, takes nothing, and answers path, skillsDir and created', () => {
    const def = myPluginDef();
    expect((def.tool_call_template as unknown as { url: string }).url).toBe('${API_URL}/api/plugins/personal-space');
    expect((def.tool_call_template as unknown as { http_method: string }).http_method).toBe('POST');
    expect(def.inputs).toEqual({
      type: 'object',
      properties: { body: { type: 'object', properties: {}, additionalProperties: false } },
      additionalProperties: false,
    });
    expect(Object.keys((def.outputs as { properties: Record<string, unknown> }).properties)).toEqual(['path', 'skillsDir', 'created']);
    expect(def.tags).toEqual(['plugins', 'skills', 'write']);
  });
});

describe('the creation endpoints behind the key-or-session gate', () => {
  const ensurePersonalPlugin = vi.fn(async (user: { id: string }) => ({
    folder: `personal-${user.id}`,
    path: `Plugins/personal-${user.id}`,
    skillsDir: `Plugins/personal-${user.id}/skills`,
    name: `personal-${user.id}`,
    created: true,
  }));
  const ensurePersonalKnowledgeFolder = vi.fn(async (user: { id: string }) => ({
    path: `KnowledgeBase/personal/alice-${user.id}`,
    created: true,
  }));
  // `where` is a Skills & Tools space or a folder of one; what comes back is named as the catalogue names it.
  const createPlugin = vi.fn(async (_user: unknown, name: string, where: string) => {
    const folder = `${where}/${name}`;
    return { folder, path: folder, skillsDir: `${folder}/skills`, name: name.toLowerCase(), created: true };
  });

  let httpServer: HttpServer | undefined;

  const externalApiKeyService = {
    looksLikeExternalApiKey: (t: string) => typeof t === 'string' && t.startsWith('bevel_'),
    verifyAndLoadToken: async (t: string) =>
      t === 'bevel_alice'
        ? { user: ALICE, tokenId: 'tok-a' }
        : t === 'bevel_alice_agent'
          ? { user: ALICE, tokenId: 'tok-b', botUserId: PLUGIN_MAKER.id, agentPath: null }
          : null,
  } as never;
  const authService = {
    getUserById: async (id: string) => (id === ALICE.id ? ALICE : id === PLUGIN_MAKER.id ? PLUGIN_MAKER : null),
    // A session is accepted only for an account that is on; Alice's is.
    resolveSession: async (t: string) => {
      if (t !== 'session-alice') throw new Error('bad token');
      return { userId: ALICE.id, email: ALICE.email };
    },
  } as never;

  async function start(
    identities?: ConnectionIdentities,
    personalSpace?: (user: { id: string }, app: 'knowledge' | 'skills') => Promise<{ name: string; created: boolean }>,
  ): Promise<string> {
    const internalToken = new InternalTokenService({ secret: 'test-secret' });
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      keyOrSessionAuth({
        sessionAuth: createAuthMiddleware(authService),
        toolAuth: createToolAuthMiddleware(externalApiKeyService, internalToken, undefined, undefined, identities),
        isToolCredential: (t) => internalToken.looksLikeInternalToken(t) || (externalApiKeyService as { looksLikeExternalApiKey(t: string): boolean }).looksLikeExternalApiKey(t),
      }),
      createPluginCreationRoutes({ ensurePersonalPlugin, ensurePersonalKnowledgeFolder, createPlugin } as never, async (req) =>
        req.userId ? ((await (authService as { getUserById(id: string): Promise<unknown> }).getUserById(req.userId)) as never) : null,
      personalSpace,
      ),
    );
    httpServer = await new Promise<HttpServer>((r) => {
      const s = app.listen(0, () => r(s));
    });
    return `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
  }

  afterEach(async () => {
    if (httpServer) await new Promise<void>((r) => httpServer!.close(() => r()));
    httpServer = undefined;
    vi.clearAllMocks();
  });

  const post = (base: string, path: string, body: unknown, bearer: string) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    });

  it("a connection key reaches the same endpoint a session does, as the same person", async () => {
    const base = await start();
    const byKey = await post(base, '/api/plugins', { name: 'GTM', in: 'Plugins/Teams' }, 'bevel_alice');
    expect(byKey.status).toBe(201);
    expect(await byKey.json()).toEqual({
      folder: 'Plugins/Teams/GTM',
      path: 'Plugins/Teams/GTM',
      skillsDir: 'Plugins/Teams/GTM/skills',
      name: 'gtm',
      created: true,
    });
    expect(createPlugin).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALICE.id }), 'GTM', 'Plugins/Teams');

    const bySession = await post(base, '/api/plugins', { name: 'Ops', in: 'Plugins' }, 'session-alice');
    expect(bySession.status).toBe(201);
    expect(createPlugin).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALICE.id }), 'Ops', 'Plugins');
  });

  it("my_plugin's endpoint ensures the caller's own personal plugin for a key holder", async () => {
    const base = await start();
    const res = await post(base, '/api/plugins/personal', {}, 'bevel_alice');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ path: 'Plugins/personal-user-alice', skillsDir: 'Plugins/personal-user-alice/skills' });
    expect(ensurePersonalPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: ALICE.id }));
  });

  it("the app's personal folder route still ensures the caller's own folder for a key holder and a session", async () => {
    const base = await start();
    for (const bearer of ['bevel_alice', 'session-alice']) {
      const res = await post(base, '/api/knowledge/personal', {}, bearer);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ path: 'KnowledgeBase/personal/alice-user-alice', created: true });
      expect(ensurePersonalKnowledgeFolder).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALICE.id }));
    }
    expect((await post(base, '/api/knowledge/personal', {}, 'bevel_nobody')).status).toBe(401);
  });

  it("my_knowledge_folder's endpoint answers the caller's personal space, made on the first call only", async () => {
    myKnowledgeFolderDef(); // declares the tool's arguments, as registration does
    const made = new Set<string>();
    const personalKnowledgeSpace = vi.fn(async (user: { id: string }, app: 'knowledge' | 'skills') => {
      const created = !made.has(`${user.id}:${app}`);
      made.add(`${user.id}:${app}`);
      return { name: app === 'knowledge' ? "Alice's Knowledge" : "Alice's Skills and Tools", created };
    });
    const base = await start(undefined, personalKnowledgeSpace);
    const first = await post(base, '/api/knowledge/personal-space', {}, 'bevel_alice');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ path: "Alice's Knowledge", created: true });
    const again = await post(base, '/api/knowledge/personal-space', {}, 'session-alice');
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ path: "Alice's Knowledge", created: false });
    expect(personalKnowledgeSpace).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALICE.id }), 'knowledge');
    // The folder in the repository is not touched by the tool.
    expect(ensurePersonalKnowledgeFolder).not.toHaveBeenCalled();
    expect((await post(base, '/api/knowledge/personal-space', {}, 'bevel_nobody')).status).toBe(401);
    // The tool takes no arguments: a stray one is refused before anything is made.
    personalKnowledgeSpace.mockClear();
    expect((await post(base, '/api/knowledge/personal-space', { path: 'x' }, 'bevel_alice')).status).toBe(400);
    expect(personalKnowledgeSpace).not.toHaveBeenCalled();
  });

  it("my_plugin's endpoint answers the caller's personal Skills & Tools space, path and skillsDir both its name", async () => {
    myPluginDef(); // declares the tool's arguments, as registration does
    const made = new Set<string>();
    const personalSpace = vi.fn(async (user: { id: string }, app: 'knowledge' | 'skills') => {
      const created = !made.has(`${user.id}:${app}`);
      made.add(`${user.id}:${app}`);
      return { name: app === 'skills' ? "Alice's Skills and Tools" : "Alice's Knowledge", created };
    });
    const base = await start(undefined, personalSpace);
    const first = await post(base, '/api/plugins/personal-space', {}, 'bevel_alice');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ path: "Alice's Skills and Tools", skillsDir: "Alice's Skills and Tools", created: true });
    expect(personalSpace).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALICE.id }), 'skills');
    const again = await post(base, '/api/plugins/personal-space', {}, 'session-alice');
    expect(await again.json()).toEqual({ path: "Alice's Skills and Tools", skillsDir: "Alice's Skills and Tools", created: false });
    // The personal plugin in the repository is not touched by the tool.
    expect(ensurePersonalPlugin).not.toHaveBeenCalled();
    expect((await post(base, '/api/plugins/personal-space', {}, 'bevel_nobody')).status).toBe(401);
    personalSpace.mockClear();
    const stray = await post(base, '/api/plugins/personal-space', { unexpected: 1 }, 'bevel_alice');
    expect(stray.status).toBe(400);
    const strayBody = (await stray.json()) as { kind: string; error: string };
    expect(strayBody.kind).toBe('arguments-do-not-match');
    expect(strayBody.error.split('\n').pop()).toBe('Call: KNOWLEDGE_BASE.my_plugin({})');
    expect(personalSpace).not.toHaveBeenCalled();
  });

  it("the app's personal plugin route is unchanged and still ensures the plugin in the repository", async () => {
    const base = await start(undefined, vi.fn());
    const res = await post(base, '/api/plugins/personal', {}, 'session-alice');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ path: 'Plugins/personal-user-alice' });
    expect(ensurePersonalPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: ALICE.id }));
  });

  it('mounts neither personal-space endpoint when the server gives no personal space', async () => {
    const base = await start();
    expect((await post(base, '/api/knowledge/personal-space', {}, 'bevel_alice')).status).toBe(404);
    expect((await post(base, '/api/plugins/personal-space', {}, 'bevel_alice')).status).toBe(404);
  });

  it("my_knowledge_folder's endpoint passes a refusal through with its status", async () => {
    const base = await start(undefined, async () => {
      throw new VersionControlDomainError('Not now.', 409);
    });
    const res = await post(base, '/api/knowledge/personal-space', {}, 'bevel_alice');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Not now.' });
  });

  it("refuses a bad key and a bad session alike, and passes the service's refusal through with its status", async () => {
    const base = await start();
    expect((await post(base, '/api/plugins', { name: 'X' }, 'bevel_nobody')).status).toBe(401);
    expect((await post(base, '/api/plugins', { name: 'X' }, 'session-nobody')).status).toBe(401);
    createPlugin.mockRejectedValueOnce(new PluginProvisionError('There is no folder "Nope" under Plugins/.', 404));
    const refused = await post(base, '/api/plugins', { name: 'X', in: 'Plugins/Nope' }, 'bevel_alice');
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: 'There is no folder "Nope" under Plugins/.' });
  });

  it('refuses an agent call whose arguments do not match the tool, before anything is provisioned', async () => {
    // These two routes ARE the tools, so they check a call against what the
    // tools declare, as every route-hosted tool does. `my_plugin` takes no
    // arguments; `create_plugin` takes a non-empty `name` and `in`.
    myPluginDef();
    const base = await start(undefined, vi.fn(async () => ({ name: "Alice's Skills and Tools", created: true })));
    const stray = await post(base, '/api/plugins/personal-space', { unexpected: 1 }, 'bevel_alice');
    expect(stray.status).toBe(400);
    const strayBody = (await stray.json()) as { kind: string; error: string };
    expect(strayBody.kind).toBe('arguments-do-not-match');
    expect(strayBody.error).toContain('"unexpected" is not an argument of this tool.');
    expect(strayBody.error.split('\n').pop()).toBe('Call: KNOWLEDGE_BASE.my_plugin({})');

    const empty = await post(base, '/api/plugins', { name: '' }, 'bevel_alice');
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toContain(
      '"name" must be at least 1 character(s) long, but 0 was given.',
    );
    expect(createPlugin).not.toHaveBeenCalled();
  });

  it('a key made as a bot acts as the bot, is refused a tool the bot is not offered, and is never the person', async () => {
    // The bot is offered `my_plugin` only. These routes are not hosted by
    // `toolHandler`, so they make its connection-scope check themselves.
    const bots = {
      resolveConnection: vi.fn(async (maker: { id: string; email: string }) => ({
        kind: 'bot' as const,
        actor: { id: PLUGIN_MAKER.id, email: PLUGIN_MAKER.email },
        madeBy: maker,
        bot: { id: 'plugin-maker', name: 'Plugin maker' },
        platformTools: ['my_plugin'],
      })),
    };
    const base = await start({ bots, userOf: async () => null });
    const refused = await post(base, '/api/plugins', { name: 'GTM' }, 'bevel_alice_agent');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: expect.stringContaining('The tool "create_plugin" is not available to this connection'),
      code: 'not_available_to_connection',
    });
    expect(createPlugin).not.toHaveBeenCalled();

    // The tool it is offered is served — as the BOT: its personal plugin, not Alice's.
    expect((await post(base, '/api/plugins/personal', {}, 'bevel_alice_agent')).status).toBe(200);
    expect(ensurePersonalPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: PLUGIN_MAKER.id }));
    expect(bots.resolveConnection).toHaveBeenCalledWith({ id: ALICE.id, email: ALICE.email }, { botUserId: PLUGIN_MAKER.id, agentPath: null });
    // A key made as Myself and a session are untouched.
    expect((await post(base, '/api/plugins', { name: 'Ops', in: 'Plugins' }, 'bevel_alice')).status).toBe(201);
    expect((await post(base, '/api/plugins', { name: 'Fin', in: 'Plugins' }, 'session-alice')).status).toBe(201);
  });

  it('a key made as a bot with no bots mechanism wired loads nothing, never the person', async () => {
    const base = await start();
    expect((await post(base, '/api/plugins/personal', {}, 'bevel_alice_agent')).status).toBe(403);
    expect(ensurePersonalPlugin).not.toHaveBeenCalled();
  });
});
