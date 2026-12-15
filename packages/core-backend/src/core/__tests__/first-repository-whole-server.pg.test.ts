import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { inArray } from 'drizzle-orm';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  setLogger,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../__tests__/pg-scratch.js';
import { seedExistingDeployment } from '../../__tests__/existing-deployment.js';
import { capturingLogger, type CapturedLine } from '../../__tests__/capturing-logger.js';
import { deploymentSettings, type Database } from '../../modules/database/index.js';
import { DbRepositoryStore, RepositoryRegistry } from '../../modules/repositories/index.js';
import { testKbContext } from '../../__tests__/kb-context.js';
import { TokenCrypto } from '../../shared/token-crypto.js';
import { DeploymentSettingsService } from '../../modules/settings/deployment-settings.service.js';

/**
 * The repository a deployment from before rows was set up with, through the
 * whole server: its former settings (stored, or the environment's) name a
 * repository on a host by an address and a token. The first start copies
 * them into the first repository's row, the token sealed, and clears what is
 * stored; git then reaches the repository with the row's credential.
 *
 * The host is a local git server over HTTP that refuses every request
 * without the right username and token: the start can only clone, and a
 * write can only be pushed, with the credential from the row.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const KB = 'knowledge-base';
/** Made up for this suite: never a real token. */
const TOKEN = 'test-token-first-repository-1';
const USERNAME = 'deploy-bot';
const FORMER = ['gitMode', 'kbRepoUrl', 'gitToken', 'gitUsername', 'defaultBranch'];

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const closeServer = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });

/**
 * A git host over HTTP for the bare repositories under `root`, through
 * `git http-backend`. Every request without Basic credentials for
 * `username`/`token` is answered 401, which is what makes git ask its
 * credential helper. `attempts` keeps the usernames that came with a
 * credential and whether it was the right one.
 */
async function gitHost(root: string, username: string, token: string) {
  const attempts: Array<{ username: string; accepted: boolean }> = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    const given = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString() : '';
    if (given) attempts.push({ username: given.split(':')[0], accepted: given === `${username}:${token}` });
    if (given !== `${username}:${token}`) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test git host"' });
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://host');
    const child = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH ?? '',
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method ?? 'GET',
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
        REMOTE_USER: username,
        REMOTE_ADDR: '127.0.0.1',
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let headersSent = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (headersSent) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString().split('\r\n')) {
        const colon = line.indexOf(':');
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === 'status') status = Number(value.split(' ')[0]);
        else headers[name] = value;
      }
      res.writeHead(status, headers);
      headersSent = true;
      res.write(head.subarray(end + 4));
    });
    child.on('close', () => res.end());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(() => closeServer(server));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, attempts };
}

/** A deployment from before rows: its repository on the host, its database migrated, nothing started yet. */
async function existingDeployment() {
  const root = await mkdtemp(join(tmpdir(), 'first-repository-whole-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '---\nid: guide\n---\n# Guide\n');
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  const hosted = join(root, 'hosted');
  const repository = join(hosted, 'kb.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);
  const host = await gitHost(hosted, USERNAME, TOKEN);
  const { db, url: databaseUrl, close } = await openMigratedScratchDb('hexis_first_repo');
  stops.push(close);
  return { root, repository, repositoryUrl: `${host.url}/kb.git`, host, db, databaseUrl, secretsEncKey: randomBytes(32).toString('base64') };
}
type Deployment = Awaited<ReturnType<typeof existingDeployment>>;

/** Start the whole server on the deployment, with what the environment says. Answers a stop that may be called once before the suite's. */
async function start(
  d: Deployment,
  env: { settingsEnv?: Record<string, string>; gitToken?: string; gitUsername?: string; servicesOnly?: boolean } = {},
) {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config: TenantConfig = {
    port, databaseUrl: d.databaseUrl, dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(d.root, 'workspaces'), backupsRoot: join(d.root, 'backups'),
    agentUploadsRoot: join(d.root, 'uploads'), docExtractCacheRoot: join(d.root, 'extracts'),
    jwtSecret: 'first-repository-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: '', kbDirName: KB, gitUsername: env.gitUsername ?? '', gitToken: env.gitToken ?? '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: d.secretsEncKey, internalTokenSecret: 'first-repository-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: env.settingsEnv ?? {},
  };
  const logs = capturingLogger();
  const previous = setLogger(logs.logger);
  let core: Awaited<ReturnType<typeof createCoreServices>> | null = null;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await closeServer(server);
    if (core) await stopCore(core);
    setLogger(previous);
  };
  stops.push(stop);
  core = await createCoreServices(config, { mirrorSharedBindings: false });
  // The services alone make the first repository's row; the server's boot then reaches its repository.
  if (env.servicesOnly) return { core, call: null as never, tool: null as never, stop, lines: logs.lines };
  const app = await createCoreServer(core, {});
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'first-repository-test');
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  const tool = async (name: string, body: unknown) => {
    const res = await fetch(`${baseUrl}/api/agent/tools/${name}`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  return { core, call, tool, stop, lines: logs.lines };
}

const firstRow = (db: Database) => new DbRepositoryStore(db).byKey('primary');
const storedFormer = async (db: Database) =>
  (await db.select({ key: deploymentSettings.key }).from(deploymentSettings).where(inArray(deploymentSettings.key, FORMER))).map((r) => r.key).sort();
/** The registry the server reads, built over the same table and key: what git is given for `primary`. */
async function registryOver(d: Deployment) {
  const crypto = new TokenCrypto(d.secretsEncKey);
  const registry = new RepositoryRegistry({
    store: new DbRepositoryStore(d.db),
    kb: testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } }),
    managedUrl: (key) => join(d.root, 'backups', 'managed-repository', key, 'knowledge-base.git'),
    unseal: (sealed) => crypto.decrypt(sealed),
  });
  await registry.load();
  return registry;
}
const warnings = (lines: CapturedLine[]) => lines.filter((l) => l.level === 'warn').map((l) => l.message);
const committed = (repository: string, path: string) =>
  run('git', ['show', `main:${path}`], { cwd: repository }).then((r) => r.stdout, () => null);

describe.skipIf(!PG_ADMIN_URL)('the first repository of a deployment from before rows, the token way, through the whole server', () => {
  it(
    'copies stored settings into the row once, clears them, and git reaches the host with the row\'s token',
    async () => {
      const d = await existingDeployment();
      // The settings as such a deployment stored them. The address is written as a stored row: the setting
      // only ever took https, and this host is a local one over http.
      await new DeploymentSettingsService(d.db, d.secretsEncKey, undefined, { env: {} }).record(
        { gitMode: 'token', gitToken: TOKEN, gitUsername: USERNAME, defaultBranch: 'main' },
        null,
      );
      await d.db.insert(deploymentSettings).values({ key: 'kbRepoUrl', value: d.repositoryUrl, encrypted: false, updatedBy: null });
      expect(await storedFormer(d.db)).toEqual([...FORMER].sort());

      const first = await start(d);
      const row = await firstRow(d.db);
      expect(row).toMatchObject({ key: 'primary', source: 'external', url: d.repositoryUrl, defaultBranch: 'main', username: USERNAME });
      expect(row!.credentialSealed).toBeTruthy();
      expect(row!.credentialSealed).not.toContain(TOKEN);
      expect(new TokenCrypto(d.secretsEncKey).decrypt(row!.credentialSealed!)).toBe(TOKEN);
      expect(await storedFormer(d.db)).toEqual([]);
      expect(warnings(first.lines).join('\n')).not.toMatch(/still sets/);

      const registry = await registryOver(d);
      expect(registry.urlOf('primary')).toBe(d.repositoryUrl);
      expect(registry.credentialsOf('primary').token()).toBe(TOKEN);
      expect(registry.credentialsOf('primary').username()).toBe(USERNAME);

      // The start cloned from the host, which answers only the row's credential.
      expect(d.host.attempts.some((a) => a.accepted && a.username === USERNAME)).toBe(true);
      expect(d.host.attempts.filter((a) => !a.accepted)).toEqual([]);
      const status = await first.call('GET', '/setup/status');
      expect(status.body).toMatchObject({ complete: true, isAdmin: true });

      // A write is pushed to the host with it.
      const written = await first.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/Token.md`, content: '---\nid: token-page\n---\n# Pushed\n' });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
      // The repository's own path: the checkout folder (`knowledge-base/`) is not in it.
      await eventually('the page on the host', async () => (await committed(d.repository, 'KnowledgeBase/Token.md'))?.includes('# Pushed'));

      // A second start changes nothing.
      await first.stop();
      const before = await firstRow(d.db);
      const second = await start(d);
      expect(await firstRow(d.db)).toEqual(before);
      expect(await storedFormer(d.db)).toEqual([]);
      expect(warnings(second.lines).join('\n')).not.toMatch(/still sets|without an address|without a default branch/);
      expect((await second.call('GET', '/setup/status')).body).toMatchObject({ complete: true });
    },
    PG_TEST_TIMEOUT * 2,
  );

  it(
    'copies what the environment sets, and at a later start with the variables still set copies nothing again and names them',
    async () => {
      const d = await existingDeployment();
      const settingsEnv = { GIT_MODE: 'token', KB_REPO_URL: d.repositoryUrl, GIT_TOKEN: TOKEN, GIT_USERNAME: USERNAME, DEFAULT_BRANCH: 'main' };
      const first = await start(d, { settingsEnv, gitToken: TOKEN, gitUsername: USERNAME });
      const row = await firstRow(d.db);
      expect(row).toMatchObject({ source: 'external', url: d.repositoryUrl, defaultBranch: 'main', username: USERNAME });
      expect(new TokenCrypto(d.secretsEncKey).decrypt(row!.credentialSealed!)).toBe(TOKEN);
      expect(d.host.attempts.some((a) => a.accepted)).toBe(true);
      // The variables are still set: they are named, at this start already.
      const named = warnings(first.lines).find((m) => m.includes('still sets'));
      expect(named).toBeDefined();
      for (const key of FORMER) expect(named).toContain(key);
      expect(named).not.toContain(TOKEN);
      await first.stop();

      // A later start whose environment says something else: nothing is copied, the variables are named again.
      const other = 'test-token-first-repository-2';
      const second = await start(d, {
        settingsEnv: { ...settingsEnv, GIT_TOKEN: other, GIT_USERNAME: 'other-bot', KB_REPO_URL: 'https://git.example/other/kb.git', DEFAULT_BRANCH: 'trunk' },
        gitToken: other,
        gitUsername: 'other-bot',
      });
      expect(await firstRow(d.db)).toEqual(row);
      const again = warnings(second.lines).find((m) => m.includes('still sets'));
      expect(again).toBeDefined();
      expect(again).not.toContain(other);
      const registry = await registryOver(d);
      expect(registry.credentialsOf('primary').token()).toBe(TOKEN);
      expect(registry.credentialsOf('primary').username()).toBe(USERNAME);
      expect((await second.call('GET', '/setup/status')).body).toMatchObject({ complete: true });
    },
    PG_TEST_TIMEOUT * 2,
  );

  it(
    'an upgraded deployment whose row has no token takes the stored one once',
    async () => {
      const d = await existingDeployment();
      // A row made before tokens were kept in rows: the address, no token.
      await new DbRepositoryStore(d.db).ensureFirst({ source: 'external', url: d.repositoryUrl, defaultBranch: 'main' });
      await new DeploymentSettingsService(d.db, d.secretsEncKey, undefined, { env: {} }).record({ gitMode: 'token', gitToken: TOKEN, gitUsername: USERNAME, defaultBranch: 'main' }, null);
      await d.db.insert(deploymentSettings).values({ key: 'kbRepoUrl', value: d.repositoryUrl, encrypted: false, updatedBy: null });

      await start(d);
      const row = await firstRow(d.db);
      expect(row).toMatchObject({ source: 'external', url: d.repositoryUrl, username: USERNAME });
      expect(new TokenCrypto(d.secretsEncKey).decrypt(row!.credentialSealed!)).toBe(TOKEN);
      expect(await storedFormer(d.db)).toEqual([]);
      expect(d.host.attempts.some((a) => a.accepted)).toBe(true);
    },
    PG_TEST_TIMEOUT * 2,
  );
});

describe.skipIf(!PG_ADMIN_URL)('the first repository: the github-app way, a repository named by halves, and a new deployment', () => {
  it(
    'makes an external row with no token for the GitHub App\'s repository, and clears the stored settings',
    async () => {
      const d = await existingDeployment();
      await new DeploymentSettingsService(d.db, d.secretsEncKey, undefined, { env: {} }).record(
        { gitMode: 'github-app', defaultBranch: 'main', githubRepository: 'acme/kb', gitToken: TOKEN },
        null,
      );
      // Only the services: the server's boot would go to github.com.
      const s = await start(d, { servicesOnly: true });
      const row = await firstRow(d.db);
      expect(row).toMatchObject({ source: 'external', url: 'https://github.com/acme/kb.git', defaultBranch: 'main', credentialSealed: null, username: null });
      expect(await storedFormer(d.db)).toEqual([]);
      expect(warnings(s.lines).join('\n')).not.toMatch(/still sets|without an address|without a default branch/);
      // With no GitHub connection that reaches it, git is given no token.
      const registry = await registryOver(d);
      expect(registry.urlOf('primary')).toBe('https://github.com/acme/kb.git');
      expect(registry.credentialsOf('primary').token()).toBeNull();
    },
    PG_TEST_TIMEOUT,
  );

  // PINNED (since 2d63217bf, "A new deployment makes no repository"): settings that name a repository on a host
  // with no default branch make the deployment count as new (create-core-services.ts: `fromBeforeSpaces` needs a row,
  // an external source or the managed folder), so firstRow answers null and the "without a default branch" warning is
  // never logged; only "The environment still sets …" is. The commit says settings naming a repository on a host mark a
  // deployment from before spaces; whether that covers one ignored for its missing default branch is undecided.
  it.fails(
    'keeps its own repository on main when the settings name one on a host without a default branch, and says why',
    async () => {
      const d = await existingDeployment();
      const s = await start(d, { settingsEnv: { GIT_MODE: 'token', KB_REPO_URL: d.repositoryUrl, GIT_TOKEN: TOKEN } });
      const row = await firstRow(d.db);
      expect(row).toMatchObject({ source: 'managed', url: null, defaultBranch: 'main', credentialSealed: null });
      const said = warnings(s.lines).join('\n');
      expect(said).toContain('without a default branch');
      expect(said).not.toContain(TOKEN);
      expect((await s.call('GET', '/setup/status')).body).toMatchObject({ complete: true });
      const registry = await registryOver(d);
      expect(registry.urlOf('primary')).toBe(join(d.root, 'backups', 'managed-repository', 'primary', 'knowledge-base.git'));
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a new deployment makes no repository, and is complete with nothing asked',
    async () => {
      const d = await existingDeployment();
      const s = await start(d);
      // Its first space brings its own repository (D113, D114): no row, and no folder for one.
      expect(await firstRow(d.db)).toBeNull();
      expect(existsSync(join(d.root, 'backups', 'managed-repository'))).toBe(false);
      expect(warnings(s.lines)).toEqual([]);
      expect((await s.call('GET', '/setup/status')).body).toMatchObject({ complete: true, isAdmin: true });
      expect(d.host.attempts).toEqual([]);
    },
    PG_TEST_TIMEOUT,
  );
});
