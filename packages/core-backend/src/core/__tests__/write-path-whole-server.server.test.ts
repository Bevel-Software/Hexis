import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';
import { seedExistingDeployment } from '../../__tests__/existing-deployment.js';

/**
 * The write path through the whole server (build note 22): an agent's file
 * tools change a space of a repository on its default branch through
 * `SpaceFiles`. The nodes have the change at once; the change queue and its
 * runner commit it to git, one commit per change, in order, as the caller.
 * At the end the nodes and git hold the same files. HTTP, the agent tools,
 * real git and a scratch Postgres. The harness is that of
 * `spaces-whole-server.server.test.ts`.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const KB = 'knowledge-base';
/** The message of the access mirror's changes: each space's root access.md, written once when its job gets to it. */
const MIRRORED = 'Update access.md from the access settings';
/** How many of the changes read are not the mirror's. Counted here and not in SQL: a message is encrypted. */
const notMirrored = (read: { rows: unknown[] }): number =>
  (read.rows as Array<{ message: string | null }>).filter(({ message }) => message !== null && message !== MIRRORED).length;

/** `check` until it answers something, for up to `ms`. */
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

async function startPlatform(seeded: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'spaces-whole-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '---\nid: guide\n---\n# Guide\n');
  for (const [file, text] of Object.entries(seeded)) {
    await mkdir(dirname(join(seed, file)), { recursive: true });
    await writeFile(join(seed, file), text);
  }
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
    port, databaseUrl: await scratchDatabaseUrl('hexis_spaces_whole'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot,
     agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'spaces-whole-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'spaces-whole-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  // With the boot: the startup phase, then the first spaces.
  const app = await createCoreServer(core, {});
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'spaces-whole-test');

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  const tool = async (name: string, body: unknown) => {
    const res = await fetch(`${baseUrl}/api/agent/tools/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  /** A file of a repository's default branch as git holds it, or null. */
  const committed = (repositoryDir: string, path: string) =>
    run('git', ['show', `main:${path}`], { cwd: repositoryDir }).then((r) => r.stdout, () => null);
  return { call, tool, core, repository, backupsRoot, committed };
}

type Space = { id: string; name: string; repositoryKey: string; folder: string };

describe.skipIf(!PG_ADMIN_URL)('the write path through the whole server', () => {
  it(
    'each change an agent makes to a repository space is in the nodes at once and one commit in git, in order, and they end the same',
    async () => {
      const p = await startPlatform();
      const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      expect(knowledge).toMatchObject({ repositoryKey: 'primary', folder: 'KnowledgeBase' });
      const nodes = new DbNodeStore(p.core.db);
      await eventually('the seeded page as a node', () => nodes.byPath(knowledge.id, 'Guide.md'));
      const at = (path: string): string => `${KB}/KnowledgeBase/WP/${path}`;
      const ok = (res: { status: number; body: Record<string, unknown> }) => {
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body;
      };

      // A write: readable at once, from the nodes.
      const A = '---\nid: wp-a\n---\n# A\n\nfirst\n';
      ok(await p.tool('write_file', { branch: 'main', path: at('a.md'), content: A }));
      expect(ok(await p.tool('read_file', { branch: 'main', path: at('a.md') })).content).toBe(A);
      // An edit, a batch of three, a move, a folder removed.
      ok(await p.tool('edit_file', { branch: 'main', path: at('a.md'), old_string: 'first', new_string: 'second' }));
      const batch = ok(
        await p.tool('write_files', {
          branch: 'main',
          files: [
            { path: at('b.md'), content: '---\nid: wp-b\n---\nB\n' },
            { path: at('box/x.md'), content: '---\nid: wp-x\n---\nX\n' },
            { path: at('box/y.md'), content: '---\nid: wp-y\n---\nY\n' },
          ],
        }),
      );
      expect(batch.count).toBe(3);
      ok(await p.tool('move_file', { branch: 'main', src: at('a.md'), dest: at('moved/a.md') }));
      expect(ok(await p.tool('delete_folder', { branch: 'main', path: at('box'), confirm: true })).deleted).toBe(true);
      // Ten saves of one file one after another: git ends with the last.
      for (let i = 0; i < 10; i++) ok(await p.tool('write_file', { branch: 'main', path: at('b.md'), content: `---\nid: wp-b\n---\nB ${i}\n`, mode: 'overwrite' }));

      // The nodes, at once.
      expect(await nodes.byPath(knowledge.id, 'WP/a.md')).toBeNull();
      expect(await nodes.byPath(knowledge.id, 'WP/box/x.md')).toBeNull();
      expect((await nodes.byPath(knowledge.id, 'WP/moved/a.md'))!.content).toBe(A.replace('first', 'second'));
      expect((await nodes.byPath(knowledge.id, 'WP/b.md'))!.content).toBe('---\nid: wp-b\n---\nB 9\n');

      // Git follows: every entry settles, applied.
      const unsettled = async (): Promise<number> =>
        ((await p.core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows[0] as { n: number }).n;
      await eventually('every queued change applied', async () => (await unsettled()) === 0);
      // The access mirror writes each space's root access.md once, as a change of its own, whenever its job gets to it: not one of these.
      expect(notMirrored(await p.core.db.execute(sql`select message from change_queue where status = 'applied' and commit_sha is not null`))).toBe(15);

      const git = async (...args: string[]): Promise<string> => (await run('git', args, { cwd: p.repository })).stdout.trim();
      const log = (await git('log', '--reverse', '--format=%s%x09%an <%ae>', 'main', '--', 'KnowledgeBase/WP')).split('\n');
      expect(log.map((line) => line.split('\t')[0])).toEqual([
        'Add WP/a.md',
        'Update WP/a.md',
        'Update 3 files',
        'Move WP/a.md to WP/moved/a.md',
        'Delete WP/box',
        ...Array.from({ length: 10 }, () => 'Update WP/b.md'),
      ]);
      for (const line of log) expect(line.split('\t')[1]).toMatch(/<admin@example\.com>$/);
      // The batch is one commit with its three files.
      const batchSha = await git('log', '--reverse', '--format=%H', '--grep=^Update 3 files$', 'main');
      expect((await git('show', '--name-only', '--format=', batchSha)).split('\n').sort()).toEqual([
        'KnowledgeBase/WP/b.md',
        'KnowledgeBase/WP/box/x.md',
        'KnowledgeBase/WP/box/y.md',
      ]);

      // The nodes and git hold the same files.
      const inGit: Record<string, string> = {};
      for (const file of (await git('ls-tree', '-r', '--name-only', 'main', 'KnowledgeBase/WP')).split('\n').filter(Boolean)) {
        inGit[file.slice('KnowledgeBase/'.length)] = await git('show', `main:${file}`) + '\n';
      }
      const inNodes: Record<string, string> = {};
      for (const path of ['WP/b.md', 'WP/moved/a.md']) inNodes[path] = (await nodes.byPath(knowledge.id, path))!.content!;
      expect(inGit).toEqual(inNodes);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'writes at once from two spaces of one repository: every change applied, git and the nodes end the same',
    async () => {
      const p = await startPlatform();
      const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      const skills = spaces.find((s) => s.name === 'Skills')!;
      const nodes = new DbNodeStore(p.core.db);
      await eventually('the seeded page as a node', () => nodes.byPath(knowledge.id, 'Guide.md'));
      const writes = Array.from({ length: 12 }, (_, i) => {
        const folder = i % 2 === 0 ? 'KnowledgeBase' : 'Skills';
        const file = i % 4 < 2 ? 'one.txt' : 'two.txt';
        return { folder, file, content: `${folder} ${file} ${i}` };
      });
      const answers = await Promise.all(
        writes.map((w) => p.tool('write_file', { branch: 'main', path: `${KB}/${w.folder}/Race/${w.file}`, content: w.content, mode: 'overwrite' })),
      );
      for (const res of answers) expect(res.status, JSON.stringify(res.body)).toBe(200);
      await eventually('every queued change applied', async () =>
        ((await p.core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows[0] as { n: number }).n === 0,
      );
      const git = async (...args: string[]): Promise<string> => (await run('git', args, { cwd: p.repository })).stdout.trim();
      for (const [space, folder] of [[knowledge, 'KnowledgeBase'], [skills, 'Skills']] as const) {
        for (const file of ['one.txt', 'two.txt']) {
          const node = (await nodes.byPath(space.id, `Race/${file}`))!;
          expect(await git('show', `main:${folder}/Race/${file}`), `${folder}/${file}`).toBe(node.content);
        }
      }
      // One commit per change that changed something, nothing lost or doubled.
      const n = notMirrored(await p.core.db.execute(sql`select message from change_queue`));
      expect((await git('rev-list', '--count', 'main', '--', 'KnowledgeBase/Race', 'Skills/Race')).trim()).toBe(String(n));
    },
    PG_TEST_TIMEOUT,
  );
});
