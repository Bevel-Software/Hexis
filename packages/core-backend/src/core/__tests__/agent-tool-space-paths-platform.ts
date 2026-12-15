import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { sql } from 'drizzle-orm';
import { createCoreServices, createCoreServer, stopCore, defaultStarterPacksDir, type TenantConfig } from '../../index.js';
import { scratchDatabaseUrl } from '../../__tests__/pg-scratch.js';
import { seedExistingDeployment } from '../../__tests__/existing-deployment.js';

/**
 * The whole server (HTTP, the agent tool routes, real git, a scratch
 * Postgres) for the tests of space paths at the agent tools: a deployment
 * with its first repository, whose folder `KnowledgeBase` is a space of the
 * shared repository, and a space `Sales` made through the app, kept in a
 * repository of its own.
 */
const run = promisify(execFile);
export const KB = 'knowledge-base';

/** `check` until it answers something, for up to `ms`. */
export async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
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

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

export async function startSpacePathsPlatform() {
  const stops: Array<() => Promise<void>> = [];
  const root = await mkdtemp(join(tmpdir(), 'tool-space-paths-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '---\nid: guide\n---\n# Guide\n');
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  const repository = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const backupsRoot = join(root, 'backups');
  const config: TenantConfig = {
    port, databaseUrl: await scratchDatabaseUrl('hexis_tool_space_paths'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot,
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'tool-space-paths-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'tool-space-paths-internal',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  const app = await createCoreServer(core, {});
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'tool-space-paths');

  const call = async (method: string, url: string, body?: unknown): Promise<Answer> => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  /** A tool call as the admin, or as the holder of the key `as` (one `person` made). */
  const tool = async (name: string, body: unknown, as: string = key): Promise<Answer> => {
    const res = await fetch(`${baseUrl}/api/agent/tools/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${as}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { raw: text };
    }
    return { status: res.status, body: parsed };
  };
  /** A tool call that must succeed; its body. */
  const ok = async (name: string, body: unknown): Promise<Record<string, unknown>> => {
    const res = await tool(name, body);
    if (res.status >= 300) throw new Error(`${name} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 500)}`);
    return res.body;
  };
  const settled = () =>
    eventually('every queued change applied', async () =>
      ((await core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows[0] as { n: number }).n === 0,
    );
  /** A new account, and a connection key of its own for the tool routes. */
  const person = async (email: string, name: string): Promise<string> => {
    const made = await core.authService.createAccount(email, name, 'person-password-1');
    return (await core.externalApiKeyService.mint(made.id, 'tool-space-paths-person')).plaintext;
  };
  const stop = async () => {
    for (const s of stops.splice(0).reverse()) await s();
  };
  return { call, tool, ok, person, core, repository, backupsRoot, settled, stop };
}

export type SpacePathsPlatform = Awaited<ReturnType<typeof startSpacePathsPlatform>>;
