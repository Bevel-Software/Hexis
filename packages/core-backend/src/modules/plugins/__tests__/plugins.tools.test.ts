import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry, createManualRoutes } from '../../tool-registry/index.js';
import { InternalTokenService } from '../../../__tests__/tool-wiring.js';
import { createToolAuthMiddleware } from '../../../__tests__/tool-wiring.js';
import { keyOrSessionAuth } from '../../../__tests__/tool-wiring.js';
import { createAuthMiddleware } from '../../../__tests__/tool-wiring.js';
import { DEFAULT_KB_LAYOUT, validateKbLayout } from '@bevel-software/platform-shared';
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
async function listedMyPlugin(layout: Partial<typeof DEFAULT_KB_LAYOUT> = DEFAULT_KB_LAYOUT): Promise<{ description: string }> {
  const registry = new ToolRegistry();
  registerPluginsTools(registry, testKbContext({ layout: { ...DEFAULT_KB_LAYOUT, ...layout } }));
  const listed = (await registry.listExternal({ userEmail: ALICE.email })).find((t) => t.name === 'my_plugin');
  expect(listed, 'my_plugin is not in the external catalog').toBeDefined();
  return listed as { description: string };
}

/** The rule, in the words a client must be handed before any cut. */
const RULE = [
  'personal plugin',
  'their own skills and tools',
  'It holds only skills and tools.',
  'Notes, knowledge and other documents do NOT go here',
  'what the person calls private goes in their personal knowledge folder (`my_knowledge_folder`), without asking where',
  'anything else goes where it belongs under the knowledge root',
];

describe('the tool definitions', () => {
  it('describe the creation endpoints, and reach every surface', async () => {
    expect((CREATE_PLUGIN.tool_call_template as unknown as { url: string }).url).toBe('${API_URL}/api/plugins');
    expect((myPluginDef(DEFAULT_KB_LAYOUT).tool_call_template as unknown as { url: string }).url).toBe(
      '${API_URL}/api/plugins/personal',
    );
    const registry = new ToolRegistry();
    registerPluginsTools(registry, testKbContext());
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
  async function listed(layout: Partial<typeof DEFAULT_KB_LAYOUT> = DEFAULT_KB_LAYOUT): Promise<string> {
    const registry = new ToolRegistry();
    registerPluginsTools(registry, testKbContext({ layout: { ...DEFAULT_KB_LAYOUT, ...layout } }));
    return (await registry.listExternal({ userEmail: ALICE.email })).find((t) => t.name === 'my_knowledge_folder')!.description!;
  }

  it('states the rule within the cut, says what a personal space is, and points skills at my_plugin', async () => {
    for (const layout of [DEFAULT_KB_LAYOUT, { ...DEFAULT_KB_LAYOUT, knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' }]) {
      const description = await listed(layout);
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
    registerPluginsTools(registry, kb);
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
    registerPluginsTools(registry, testKbContext());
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
 * What `my_plugin` TELLS an agent. A personal plugin holds its owner's skills
 * and tools; nothing under the plugins root is in the knowledge graph and a
 * personal plugin is readable only by its owner, so a note filed there is
 * never found as knowledge again. The old description opened by calling the
 * folder "their personal space in the knowledge base", which read as an
 * invitation to file one. Pinned here because the text IS the change: nothing
 * refuses such a write, before or after (see the last test in this block).
 */
describe('what my_plugin tells an agent about the personal plugin', () => {
  it('states the rule, naming this deployment\'s knowledge root', async () => {
    const { description } = await listedMyPlugin();
    expect(description).toContain("The caller's personal plugin: their own skills and tools");
    expect(description).toContain('It holds only skills and tools.');
    expect(description).toContain('The knowledge root here is `KnowledgeBase/`.');
    // A private request goes to the personal knowledge folder, without a
    // question — never to the personal plugin.
    expect(description).toContain(
      'what the person calls private goes in their personal knowledge folder (`my_knowledge_folder`), without asking where',
    );
    // The September rule (ask where under the knowledge root) is gone.
    expect(description).not.toContain('ask where');
    // The name the app shows, and none of the three phrases that sent agents here.
    for (const retired of ['personal space', 'private space', 'own space']) {
      expect(description, retired).not.toContain(retired);
    }
  });

  it('names a RENAMED knowledge root, and never the default one', async () => {
    const renamed = { knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' };
    const { description } = await listedMyPlugin(renamed);
    expect(description).toContain('The knowledge root here is `Docs/`.');
    expect(description).not.toContain('KnowledgeBase');
  });

  /**
   * The save that completes first-run setup applies the names the admin just
   * chose IN THAT REQUEST, with no restart, so a description built once at
   * registration would go on naming a folder the deployment no longer has.
   * Rewritten in place, which is why both surfaces see it: they hold the same
   * object.
   */
  it('follows a layout applied after registration, on both surfaces', async () => {
    const registry = new ToolRegistry();
    const kb = testKbContext();
    registerPluginsTools(registry, kb);
    kb.applyLayout({ knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' });
    for (const tools of [await registry.listExternal(), await registry.listInternal()]) {
      const description = tools.find((t) => t.name === 'my_plugin')!.description!;
      expect(description).toContain('The knowledge root here is `Docs/`.');
      expect(description).not.toContain('KnowledgeBase');
    }
  });

  /**
   * claude.ai cuts a tool description near `CLIENT_SHORT_CUT` characters, and
   * it counts from the guide-first sentence the registry puts in front of every
   * listed tool. So the rule has to be inside that window of the text A CLIENT
   * IS HANDED, with the `skillsDir` mechanics — which the guide states in full
   * anyway — as what a short client loses instead.
   */
  it(`states the whole rule within the first ${CLIENT_SHORT_CUT} characters a client is handed`, async () => {
    for (const layout of [DEFAULT_KB_LAYOUT, { knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' }]) {
      const { description } = await listedMyPlugin(layout);
      expect(description.startsWith(`${GUIDE_FIRST_SENTENCE} `), 'the opener is counted too').toBe(true);
      const cut = description.slice(0, CLIENT_SHORT_CUT);
      const root = layout.knowledgeBaseDir;
      for (const phrase of [...RULE, `The knowledge root here is \`${root}/\`.`]) {
        expect(cut, `"${phrase}" falls past the ${CLIENT_SHORT_CUT}-character cut`).toContain(phrase);
      }
    }
  });

  /**
   * A folder name may run to 255 bytes. The root is named once, after the rule,
   * so even the longest name a deployment can choose leaves the whole rule
   * inside the cut and the whole text inside the cap.
   */
  it('keeps the rule inside the cut, and the text inside the cap, for the longest root name', async () => {
    const longest = { knowledgeBaseDir: 'K'.repeat(255), skillsDir: 'Skills', pluginsDir: 'Plugins' };
    expect(validateKbLayout(longest), 'the name is one a deployment may choose').toBeNull();
    const listed = await listedMyPlugin(longest);
    const cut = listed.description.slice(0, CLIENT_SHORT_CUT);
    for (const phrase of RULE) {
      expect(cut, `"${phrase}" falls past the ${CLIENT_SHORT_CUT}-character cut`).toContain(phrase);
    }
    expect(listed.description).toContain(`The knowledge root here is \`${longest.knowledgeBaseDir}/\`.`);
    expect(clientVisibleLength({ name: 'my_plugin', description: listed.description })).toBeLessThanOrEqual(
      TOOL_DESCRIPTION_CAP,
    );
  });

  /** Only the description changed: the call an agent makes is the call it made. */
  it('keeps its endpoint, inputs, outputs and tags exactly as they were', () => {
    const def = myPluginDef(DEFAULT_KB_LAYOUT);
    expect((def.tool_call_template as unknown as { url: string; http_method: string }).url).toBe('${API_URL}/api/plugins/personal');
    expect((def.tool_call_template as unknown as { http_method: string }).http_method).toBe('POST');
    // The flat inputs are wrapped under `body` by `toolDef`; `my_plugin` takes
    // none, so the envelope is optional too and `my_plugin({})` is a call
    // that matches (see `bodyEnvelope`).
    expect(def.inputs).toEqual({
      type: 'object',
      properties: { body: { type: 'object', properties: {}, additionalProperties: false } },
      additionalProperties: false,
    });
    expect(Object.keys((def.outputs as { properties: Record<string, unknown> }).properties)).toEqual([
      'path',
      'skillsDir',
      'folder',
      'name',
      'displayName',
      'created',
    ]);
    expect(def.tags).toEqual(['plugins', 'skills', 'write']);
    // Byte-identical on every layout but the description.
    const renamed = myPluginDef({ knowledgeBaseDir: 'Docs', skillsDir: 'Abilities', pluginsDir: 'Extensions' });
    expect({ ...renamed, description: '' }).toEqual({ ...def, description: '' });
    expect(renamed.description).not.toBe(def.description);
  });

  /** A layout given with untrimmed names is read the way every other reader reads it. */
  it('reads the layout through the same resolver the rest of the platform uses', () => {
    expect(myPluginDescription({ knowledgeBaseDir: '  Docs  ', skillsDir: 'Skills', pluginsDir: 'Plugins' })).toContain(
      '`Docs/`',
    );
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
    personalKnowledgeSpace?: (user: { id: string }) => Promise<{ name: string; created: boolean }>,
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
      personalKnowledgeSpace,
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
    const personalKnowledgeSpace = vi.fn(async (user: { id: string }) => {
      const created = !made.has(user.id);
      made.add(user.id);
      return { name: "Alice's Knowledge", created };
    });
    const base = await start(undefined, personalKnowledgeSpace);
    const first = await post(base, '/api/knowledge/personal-space', {}, 'bevel_alice');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ path: "Alice's Knowledge", created: true });
    const again = await post(base, '/api/knowledge/personal-space', {}, 'session-alice');
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ path: "Alice's Knowledge", created: false });
    expect(personalKnowledgeSpace).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALICE.id }));
    // The folder in the repository is not touched by the tool.
    expect(ensurePersonalKnowledgeFolder).not.toHaveBeenCalled();
    expect((await post(base, '/api/knowledge/personal-space', {}, 'bevel_nobody')).status).toBe(401);
    // The tool takes no arguments: a stray one is refused before anything is made.
    personalKnowledgeSpace.mockClear();
    expect((await post(base, '/api/knowledge/personal-space', { path: 'x' }, 'bevel_alice')).status).toBe(400);
    expect(personalKnowledgeSpace).not.toHaveBeenCalled();
  });

  it("my_knowledge_folder's endpoint is not mounted when the server gives no personal space", async () => {
    const base = await start();
    expect((await post(base, '/api/knowledge/personal-space', {}, 'bevel_alice')).status).toBe(404);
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
    myPluginDef(DEFAULT_KB_LAYOUT);
    const base = await start();
    const stray = await post(base, '/api/plugins/personal', { unexpected: 1 }, 'bevel_alice');
    expect(stray.status).toBe(400);
    const strayBody = (await stray.json()) as { kind: string; error: string };
    expect(strayBody.kind).toBe('arguments-do-not-match');
    expect(strayBody.error).toContain('"unexpected" is not an argument of this tool.');
    expect(strayBody.error.split('\n').pop()).toBe('Call: KNOWLEDGE_BASE.my_plugin({})');
    expect(ensurePersonalPlugin).not.toHaveBeenCalled();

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
