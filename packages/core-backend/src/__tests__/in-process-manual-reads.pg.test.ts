import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CodeModeUtcpClient } from '@utcp/code-mode';
import { CallTemplateSerializer } from '@utcp/sdk';
import { HttpCallTemplateSerializer } from '@utcp/http';
import { eq } from 'drizzle-orm';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultKbTemplateDir,
  defaultStarterPacksDir,
  type CoreServices,
  type TenantConfig,
} from '../index.js';
import { declaresWrite } from '../modules/tool-registry/index.js';
import { AuthBackendError } from '../modules/auth/index.js';
import { BearerRefusedError } from '../modules/tool-auth/index.js';
import { externalApiKeys } from '../modules/database/index.js';
import type { IBotDirectory } from '../modules/bots/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from './pg-scratch.js';

/**
 * The reads core services offer a deployment that builds an agent's client in
 * this process, so that it never sends the server a request to itself: the
 * internal manual (`GET /api/agent/internal/utcp`) and the external manual
 * (`GET /api/agent/utcp`) for a bearer, and the hand-over to a tool client.
 * Each is held against what the route answers over real HTTP, on the
 * production composition and a scratch Postgres.
 */
const READER_BOT = 'reader';
const READER_TOOLS = ['list_skills', 'read_file'];
const bots: IBotDirectory = {
  definitions: async () => [
    { id: READER_BOT, name: 'reader', description: 'Reads.', source: 'Agents/reader.agent', problem: null, platformTools: READER_TOOLS },
  ],
  mayActAs: async (email) => email === 'admin@example.com',
};

interface Platform {
  core: CoreServices;
  baseUrl: string;
  server: Server;
  adminId: string;
  session: string;
  /** Run `fn` while the HTTP server does not listen; it listens again afterwards, on the same port. */
  withoutServer<T>(fn: () => Promise<T>): Promise<T>;
}

const stops: Array<() => Promise<void>> = [];

async function startPlatform(): Promise<Platform> {
  const root = await mkdtemp(join(tmpdir(), 'in-process-manuals-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const repository = join(root, 'repository');
  await cp(defaultKbTemplateDir(), repository, { recursive: true });
  await writeFile(join(repository, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  const git = (args: string[]) => promisify(execFile)('git', args, { cwd: repository });
  await git(['init', '-q', '-b', 'main']);
  await git(['add', '.']);
  await git(['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Seed test knowledge base']);
  const server = createServer();
  const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const close = () => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  };
  await listen(0);
  stops.push(close);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config: TenantConfig = {
    port, databaseUrl: await scratchDatabaseUrl('hexis_in_process_manuals'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'in-process-manuals-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: 'knowledge-base', gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'in-process-manuals-internal',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main', PROTECTED_BRANCHES: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false, bots: () => bots });
  stops.push(() => stopCore(core));
  server.on('request', await createCoreServer(core, {}, { boot: false }));
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const withoutServer = async <T>(fn: () => Promise<T>): Promise<T> => {
    await close();
    try {
      return await fn();
    } finally {
      await listen(port);
    }
  };
  return { core, baseUrl, server, adminId: user.id, session: token, withoutServer };
}

/** What the route answers for `bearer`, as text, with its status. */
async function overHttp(baseUrl: string, path: string, bearer: string): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${bearer}` } });
  return { status: response.status, text: await response.text() };
}

/** How an in-process read refused, in the route's terms: its status and its words. */
async function refusalOf(read: Promise<unknown>): Promise<{ status: number; text: string }> {
  const err = (await read.then(
    () => {
      throw new Error('the read answered; it was expected to refuse');
    },
    (e: unknown) => e,
  )) as { status?: unknown; message?: unknown };
  expect(err).toBeInstanceOf(Error);
  return { status: err.status as number, text: JSON.stringify({ error: err.message }) };
}

/** Hold the event loop for `ms`, once, the next time the registry lists `which` tools. */
function holdLoopOnce(core: CoreServices, which: 'listInternal' | 'listExternal', ms: number): () => void {
  const registry = core.toolRegistry;
  const original = registry[which];
  registry[which] = (ctx) => {
    registry[which] = original;
    const until = performance.now() + ms;
    while (performance.now() < until) {
      /* busy */
    }
    return original.call(registry, ctx);
  };
  return () => {
    registry[which] = original;
  };
}

/** A key the admin mints as the reader bot. */
async function botKeyOf({ core, adminId }: Platform): Promise<string> {
  const bot = await core.botService.actAs('admin@example.com', READER_BOT);
  return (await core.externalApiKeyService.mint(adminId, 'as-the-reader', { botUserId: bot!.id })).plaintext;
}

const INTERNAL = '/api/agent/internal/utcp';
const EXTERNAL = '/api/agent/utcp';

describe.skipIf(!PG_ADMIN_URL)('in-process manual reads core services offer a deployment', () => {
  let platform: Platform;
  /** The admin's internal token, the in-app agent's credential. */
  let person: string;
  /** An internal token that names the reader bot (the verifier gives it no connection). */
  let botToken: string;

  beforeAll(async () => {
    platform = await startPlatform();
    const { core, adminId } = platform;
    const bot = await core.botService.actAs('admin@example.com', READER_BOT);
    person = core.internalTokenService.mint({ userId: adminId });
    botToken = core.internalTokenService.mint({ userId: adminId, botUserId: bot!.id });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    for (const stop of stops.splice(0).reverse()) await stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('the internal manual for a bearer', () => {
    it('answers what GET /api/agent/internal/utcp answers, as text, for a person and for an internal token that names a bot', async () => {
      const { core, baseUrl } = platform;
      for (const bearer of [person, botToken]) {
        const route = await overHttp(baseUrl, INTERNAL, bearer);
        expect(route.status).toBe(200);
        expect(JSON.stringify(await core.readInternalManualForBearer(bearer))).toBe(route.text);
      }
    });

    // An internal token never carries a connection (the verifier gives one
    // only to an external caller), so a caller acting as a bot reaches the
    // reader with the connection its key resolves to.
    it('offers a connection made as a bot only the platform tools the bot is offered', async () => {
      const { core, adminId } = platform;
      const { userId, connection } = await core.resolveToolCaller(await botKeyOf(platform));
      const asBot = await core.readInternalManual({ userId, connection });
      expect(asBot.tools.map((t) => t.name).sort()).toEqual([...READER_TOOLS].sort());
      const asPerson = await core.readInternalManual({ userId: adminId });
      expect(asPerson.tools.length).toBeGreaterThan(READER_TOOLS.length);
    });

    it('cuts the tools that declare a write for a caller with read scope, as the route does', async () => {
      const { core, adminId } = platform;
      const write = await core.readInternalManual({ userId: adminId });
      const read = await core.readInternalManual({ userId: adminId, scope: 'read' });
      const writers = write.tools.filter((t) => declaresWrite(t)).map((t) => t.name);
      expect(writers.length).toBeGreaterThan(0);
      expect(read.tools.map((t) => t.name)).toEqual(write.tools.filter((t) => !declaresWrite(t)).map((t) => t.name));
    });

    it('refuses what the route refuses, by throwing its status and words', async () => {
      const { core, baseUrl, adminId, session } = platform;
      const { plaintext: key } = await core.externalApiKeyService.mint(adminId, 'not-the-in-app-agent');
      const expired = core.internalTokenService.mint({ userId: adminId }, 1);
      await new Promise((r) => setTimeout(r, 20));
      for (const [bearer, status] of [[key, 403], [session, 403], [expired, 401], ['bevel-internal_forged.sig', 401]] as const) {
        const route = await overHttp(baseUrl, INTERNAL, bearer);
        expect(route.status).toBe(status);
        expect(await refusalOf(core.readInternalManualForBearer(bearer))).toEqual(route);
      }
    });

    it('hands each caller a copy of its own', async () => {
      const { core } = platform;
      const first = (await core.readInternalManualForBearer(person)) as { tools: Array<{ description: string }> };
      const pristine = JSON.stringify(first);
      first.tools[0]!.description = 'changed by the first caller';
      first.tools.pop();
      expect(JSON.stringify(await core.readInternalManualForBearer(person))).toBe(pristine);
      expect(JSON.stringify(await core.readInternalManual({ userId: platform.adminId }))).toBe(pristine);
    });
  });

  describe('the external manual for a bearer', () => {
    it('answers what GET /api/agent/utcp answers, as text, for a person, an agent-scoped key and a bot', async () => {
      const { core, baseUrl, adminId } = platform;
      const personKey = (await core.externalApiKeyService.mint(adminId, 'person')).plaintext;
      const scoped = await core.externalApiKeyService.mint(adminId, 'as-an-agent');
      await core.db.update(externalApiKeys).set({ agentPath: 'Agents/narrow.agent' }).where(eq(externalApiKeys.id, scoped.summary.id));
      const botKey = await botKeyOf(platform);
      const texts = new Set<string>();
      for (const bearer of [personKey, scoped.plaintext, botKey]) {
        const route = await overHttp(baseUrl, EXTERNAL, bearer);
        expect(route.status).toBe(200);
        expect(JSON.stringify(await core.readExternalManualForBearer(bearer))).toBe(route.text);
        texts.add(route.text);
      }
      // Three different offers, so the comparison above compared three answers.
      expect(texts.size).toBe(3);
    });

    it('hands each caller a copy of its own', async () => {
      const { core, adminId } = platform;
      const key = (await core.externalApiKeyService.mint(adminId, 'copy')).plaintext;
      const first = (await core.readExternalManualForBearer(key)) as { tools: Array<{ name: string }> };
      const pristine = JSON.stringify(first);
      first.tools.length = 0;
      expect(JSON.stringify(await core.readExternalManualForBearer(key))).toBe(pristine);
    });

    it('refuses a revoked key with the route status and words', async () => {
      const { core, baseUrl, adminId } = platform;
      const minted = await core.externalApiKeyService.mint(adminId, 'revoked');
      await core.externalApiKeyService.revoke(minted.summary.id, adminId);
      const route = await overHttp(baseUrl, EXTERNAL, minted.plaintext);
      expect(route.status).toBe(401);
      expect(await refusalOf(core.readExternalManualForBearer(minted.plaintext))).toEqual(route);
    });
  });

  it('refuses both reads for an account that is switched off, with the routes status and words', async () => {
    const { core, baseUrl } = platform;
    const ada = await core.authService.getOrCreateByEmail('ada@example.com');
    const token = core.internalTokenService.mint({ userId: ada!.id });
    const { plaintext: key } = await core.externalApiKeyService.mint(ada!.id, 'ada');
    // Answered before, so the refusal below is the switch's.
    expect((await overHttp(baseUrl, INTERNAL, token)).status).toBe(200);
    expect((await overHttp(baseUrl, EXTERNAL, key)).status).toBe(200);
    await core.authService.deactivate(ada!.id);
    for (const [path, bearer, read] of [
      [INTERNAL, token, core.readInternalManualForBearer],
      [EXTERNAL, key, core.readExternalManualForBearer],
    ] as const) {
      const route = await overHttp(baseUrl, path, bearer);
      expect(route.status).toBe(401);
      expect(await refusalOf(read(bearer))).toEqual(route);
    }
  });

  // The route's auth answers 500 whatever the check behind the bearer throws:
  // the account check behind an internal token, the key store behind a key,
  // the account lookup behind an app session.
  it('answers an outage behind the bearer check as the routes answer it, for both reads, with the failure as its cause', async () => {
    const { core, baseUrl, adminId, session } = platform;
    const key = (await core.externalApiKeyService.mint(adminId, 'outage')).plaintext;
    const down = new Error('the database is down');
    const fail = async (): Promise<never> => {
      throw down;
    };
    const { authService, externalApiKeyService } = core;
    const { isActive, resolveSession } = authService;
    const { verifyAndLoadToken } = externalApiKeyService;
    authService.isActive = fail;
    authService.resolveSession = async () => {
      throw new AuthBackendError(down);
    };
    externalApiKeyService.verifyAndLoadToken = fail;
    try {
      for (const [path, bearer, read] of [
        [INTERNAL, person, core.readInternalManualForBearer],
        [INTERNAL, session, core.readInternalManualForBearer],
        [EXTERNAL, key, core.readExternalManualForBearer],
        [EXTERNAL, session, core.readExternalManualForBearer],
      ] as const) {
        const route = await overHttp(baseUrl, path, bearer);
        expect(route).toEqual({ status: 500, text: JSON.stringify({ error: 'Authentication backend unavailable' }) });
        const thrown = read(bearer);
        expect(await refusalOf(thrown)).toEqual(route);
        await expect(thrown).rejects.toBeInstanceOf(BearerRefusedError);
        const cause = await thrown.catch((e: Error) => e.cause);
        // A session's account lookup wraps the failure; the check behind a
        // token or a key throws it as it is.
        if (bearer === session) {
          expect(cause).toBeInstanceOf(AuthBackendError);
          expect((cause as AuthBackendError).cause).toBe(down);
        } else {
          expect(cause).toBe(down);
        }
      }
    } finally {
      authService.isActive = isActive;
      authService.resolveSession = resolveSession;
      externalApiKeyService.verifyAndLoadToken = verifyAndLoadToken;
    }
    // The bearers were never the fault: each read answers again.
    expect((await core.readInternalManualForBearer(person)).tools.length).toBeGreaterThan(0);
    expect((await core.readExternalManualForBearer(key)).tools.length).toBeGreaterThan(0);
  });

  it('answers both reads once the thread is free, when it is held busy for 20 seconds while the lists are built', async () => {
    const { core } = platform;
    const key = (await core.externalApiKeyService.mint(platform.adminId, 'busy')).plaintext;
    const expected = [JSON.stringify(await core.readInternalManualForBearer(person)), JSON.stringify(await core.readExternalManualForBearer(key))];
    const releases = [holdLoopOnce(core, 'listInternal', 20_000), holdLoopOnce(core, 'listExternal', 20_000)];
    try {
      const answers = await Promise.all([core.readInternalManualForBearer(person), core.readExternalManualForBearer(key)]);
      expect(answers.map((a) => JSON.stringify(a))).toEqual(expected);
    } finally {
      for (const release of releases) release();
    }
  }, 120_000);

  it('gives up on a read that never settles once the 15 second limit is spent, by throwing', async () => {
    const { core } = platform;
    const key = (await core.externalApiKeyService.mint(platform.adminId, 'never')).plaintext;
    const registry = core.toolRegistry;
    const { listInternal, listExternal } = registry;
    registry.listInternal = () => new Promise(() => {});
    registry.listExternal = () => new Promise(() => {});
    const started = performance.now();
    try {
      const outcomes = await Promise.allSettled([core.readInternalManualForBearer(person), core.readExternalManualForBearer(key)]);
      const elapsed = performance.now() - started;
      for (const outcome of outcomes) {
        expect(outcome.status).toBe('rejected');
        expect((outcome as PromiseRejectedResult).reason).toMatchObject({ name: 'LoopTimeLimitError', limitMs: 15_000 });
      }
      expect(elapsed).toBeGreaterThanOrEqual(14_000);
      expect(elapsed).toBeLessThan(30_000);
    } finally {
      registry.listInternal = listInternal;
      registry.listExternal = listExternal;
    }
  }, 60_000);

  it('registers the internal manual on a tool client through the hand-over while no web server listens, with the tools HTTP discovery gives', async () => {
    const { core, baseUrl } = platform;
    const toolsOf = async (client: CodeModeUtcpClient) =>
      JSON.stringify(
        (await client.getTools())
          .map((t) => ({ name: t.name, description: t.description, inputs: t.inputs, tool_call_template: t.tool_call_template }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    const clients: CodeModeUtcpClient[] = [];
    try {
      // In process: two registrations at once, while nothing listens on the
      // server's port: the person's manual read for their bearer, and the
      // manual of a connection made as a bot, read for its caller.
      const botCaller = await core.resolveToolCaller(await botKeyOf(platform));
      const [inHand, botInHand] = await platform.withoutServer(async () => {
        const refused = await fetch(`${baseUrl}/api/health`).then(() => 'answered', () => 'refused');
        expect(refused).toBe('refused');
        const reads = [
          () => core.readInternalManualForBearer(person),
          () => core.readInternalManual({ userId: botCaller.userId, connection: botCaller.connection }),
        ];
        return Promise.all(
          reads.map(async (read) => {
            const client = await CodeModeUtcpClient.create(process.cwd(), {} as never);
            clients.push(client);
            const manual = await read();
            const template = new CallTemplateSerializer().validateDict({
              name: 'bevel',
              call_template_type: 'direct-call',
              callable_name: core.manualInHand.callableName,
              allowed_communication_protocols: ['http'],
            });
            const result = await core.manualInHand.carry(manual, () => client.registerManual(template));
            expect(result.errors).toEqual([]);
            return toolsOf(client);
          }),
        );
      });
      // Over HTTP: the route, discovered as the in-app agent's client does.
      const client = await CodeModeUtcpClient.create(process.cwd(), { variables: { bevel_TOKEN: person } } as never);
      clients.push(client);
      const result = await client.registerManual(
        new HttpCallTemplateSerializer().validateDict({
          name: 'bevel',
          call_template_type: 'http',
          http_method: 'GET',
          url: `${baseUrl}${INTERNAL}`,
          content_type: 'application/json',
          headers: { Authorization: 'Bearer ${TOKEN}' },
        }),
      );
      expect(result.errors).toEqual([]);
      expect(inHand).toBe(await toolsOf(client));
      // The registration under way beside it held its own caller's tools.
      expect(JSON.parse(botInHand!).map((t: { name: string }) => t.name)).toEqual(READER_TOOLS.map((n) => `bevel.${n}`).sort());
    } finally {
      for (const client of clients) await client.close();
    }
  }, 60_000);
});
