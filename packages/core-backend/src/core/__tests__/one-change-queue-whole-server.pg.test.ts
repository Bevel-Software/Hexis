import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultKbTemplateDir,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';
import { seedExistingDeployment } from '../../__tests__/existing-deployment.js';

/**
 * The one queue of changes (dc0ef05c8), through the whole server: a real
 * Postgres, a real bare repository, the agent tools and the app's routes.
 * A change to a default branch is written to the nodes and is an entry of
 * the change queue, committed by the runner; a draft's write is a save,
 * committed by its bundle. There is no other queue.
 *
 * The runner is held or made to fail from the test, with no change to
 * production: the working copy it asks for (`checkoutDir`, through the
 * public `workspaceService.getOrCreateForBranch`) is answered only once the
 * test lets it go, or not at all. The harness is that of
 * `save-meets-git-whole-server.pg.test.ts`.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const KB = 'knowledge-base';
const ADMIN = 'admin@example.com';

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

/**
 * A scratch database where the one-time copy of the agent description is
 * already done: the race that copy has with the startup phase is reported
 * by `save-meets-git-whole-server.pg.test.ts` and kept out of the way here.
 */
async function bootableDatabase(): Promise<string> {
  const { db, url, close } = await openMigratedScratchDb('hexis_ocq_whole');
  await db.execute(sql`insert into deployment_settings (key, value, encrypted) values ('agentDescriptionImported', 'true', false) on conflict do nothing`);
  await close();
  return url;
}

/** What a platform is started over: kept across a restart. */
interface Ground {
  root: string;
  repository: string;
  databaseUrl: string;
  secretsEncKey: string;
}

async function newGround(seeded: Record<string, string> = {}): Promise<Ground> {
  const root = await mkdtemp(join(tmpdir(), 'one-change-queue-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), `roles:\n  Admin:\n    - ${ADMIN}\n`);
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '---\nid: guide\n---\n# Guide\n');
  for (const [file, text] of Object.entries(seeded)) {
    await mkdir(dirname(join(seed, file)), { recursive: true });
    await writeFile(join(seed, file), text);
  }
  const identity = ['-c', 'user.name=Test', '-c', `user.email=${ADMIN}`];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  const repository = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);
  return { root, repository, databaseUrl: await bootableDatabase(), secretsEncKey: randomBytes(32).toString('base64') };
}

async function startPlatform(ground: Ground) {
  const { root, repository, databaseUrl } = ground;
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const closeServer = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  };
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config: TenantConfig = {
    port, databaseUrl, dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'one-change-queue-secret', adminEmail: ADMIN, adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: ground.secretsEncKey, internalTokenSecret: 'one-change-queue-internal',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopCore(core);
    await closeServer();
  };
  stops.push(stop);
  const app = await createCoreServer(core, {});
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'one-change-queue-test');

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
  const ready = async () => (await (await fetch(`${baseUrl}/api/ready`)).json()) as {
    status: string;
    checks: { commitQueue: { ok: boolean; oldestPendingSeconds: number | null } };
  };
  const git = (...args: string[]) => run('git', args, { cwd: repository }).then((r) => r.stdout.trim());
  /** A file of `branch` as the shared repository holds it, or null. */
  const committed = (path: string, branch = 'main') => run('git', ['show', `${branch}:${path}`], { cwd: repository }).then((r) => r.stdout, () => null);
  /** The authors and subjects of the commits of `branch` that touch `path`, oldest first. */
  const commitsOf = async (path: string, branch = 'main') =>
    (await git('log', '--reverse', '--format=%ae|%s', branch, '--', path)).split('\n').filter(Boolean);
  const nodes = new DbNodeStore(core.db);
  return { call, tool, core, ready, git, committed, commitsOf, nodes, stop, user };
}

type Platform = Awaited<ReturnType<typeof startPlatform>>;
type Space = { id: string; name: string };

const ok = (res: { status: number; body: Record<string, unknown> }) => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

/**
 * Holds, or fails, the change runner of the platform: only calls made from
 * `ChangeRunner.apply` are affected; every other caller of the working copy
 * goes on.
 */
function runnerControl(p: Platform) {
  const ws = p.core.workspaceService;
  const original = ws.getOrCreateForBranch.bind(ws);
  let release: (() => void) | null = null;
  let gate: Promise<void> | null = null;
  let failing: string | null = null;
  let waiting = 0;
  vi.spyOn(ws, 'getOrCreateForBranch').mockImplementation(async (branch: string) => {
    if ((new Error().stack ?? '').includes('ChangeRunner.apply')) {
      if (gate) {
        waiting++;
        await gate;
      }
      // Asked after the gate: a call held before the failure was set fails too.
      if (failing) throw new Error(failing);
    }
    return original(branch);
  });
  return {
    hold: () => {
      gate = new Promise<void>((resolve) => (release = resolve));
    },
    waiting: () => waiting,
    go: () => {
      gate = null;
      release?.();
    },
    fail: (message: string) => {
      failing = message;
    },
    heal: () => {
      failing = null;
    },
  };
}

/** The entries of the default branch's change queue not yet applied. */
const unsettled = async (p: Platform): Promise<Array<{ id: number; status: string; last_error: string | null }>> =>
  (await p.core.db.execute(sql`select id, status, last_error from change_queue where workspace_id = '~primary~main' and status <> 'applied' order by id`))
    .rows as Array<{ id: number; status: string; last_error: string | null }>;

/** A platform whose seeded page is a node, with an empty queue. */
async function started(seeded: Record<string, string> = {}) {
  const ground = await newGround(seeded);
  const p = await startPlatform(ground);
  const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
  const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
  await eventually('the seeded page as a node', () => p.nodes.byPath(knowledge.id, 'Guide.md'));
  await eventually('an empty queue', async () => (await unsettled(p)).length === 0);
  return { ground, p, knowledge };
}

/** A tool path of the KnowledgeBase space, and the same file in the repository. */
const page = (name: string) => ({ tool: `${KB}/KnowledgeBase/OCQ/${name}`, repo: `KnowledgeBase/OCQ/${name}` });

/** The kinds `merge_branch` and `update_branch` may answer: never `pending-commits`. */
const MERGE_KINDS = ['merged', 'nothing-to-merge', 'conflicts-need-resolution'];
const UPDATE_KINDS = ['merged', 'nothing-to-merge', 'conflicts'];

describe.skipIf(!PG_ADMIN_URL)('one queue of changes, through the whole server', () => {
  it(
    "a write to the default branch, then merge_branch out of it at once: the merge holds the write (the runner was drained first)",
    async () => {
      const { p } = await started();
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-into' }));
      const runner = runnerControl(p);
      const a = page('merged-at-once.md');

      // The runner is held: the write is in the nodes and waits in the queue.
      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: a.tool, content: '# Merged at once\n' }));
      await eventually('the runner held at the write', async () => runner.waiting() > 0);
      expect(await p.committed(a.repo)).toBeNull();

      // The merge starts while the write is not in git; it waits for the runner.
      let answered = false;
      const merging = p.tool('merge_branch', { source: 'main', target: 'admin/ocq-into' }).finally(() => (answered = true));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(answered).toBe(false);
      runner.go();

      const outcome = ok(await merging).outcome as { kind: string };
      expect(MERGE_KINDS).toContain(outcome.kind);
      expect(outcome.kind).toBe('merged');
      expect(await p.committed(a.repo, 'admin/ocq-into')).toContain('# Merged at once');
      expect(await p.commitsOf(a.repo)).toEqual([`${ADMIN}|Add OCQ/merged-at-once.md`]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a write to the default branch, then update_branch from it at once: the update holds the write',
    async () => {
      const { p } = await started();
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-updated' }));
      const runner = runnerControl(p);
      const b = page('updated-at-once.md');

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: b.tool, content: '# Updated at once\n' }));
      await eventually('the runner held at the write', async () => runner.waiting() > 0);
      const updating = p.tool('update_branch', { branch: 'admin/ocq-updated', from: 'main' });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      runner.go();

      const outcome = ok(await updating) as { kind: string };
      expect(UPDATE_KINDS).toContain(outcome.kind);
      expect(outcome.kind).toBe('merged');
      expect(await p.committed(b.repo, 'admin/ocq-updated')).toContain('# Updated at once');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a write to the default branch, then merge_branch and update_branch out of it concurrently: both hold the write, committed once',
    async () => {
      const { p } = await started();
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-both-merged' }));
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-both-updated' }));
      const runner = runnerControl(p);
      const w = page('both.md');
      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: w.tool, content: '# Both\n' }));
      await eventually('the runner held at the write', async () => runner.waiting() > 0);
      const merging = p.tool('merge_branch', { source: 'main', target: 'admin/ocq-both-merged' });
      const updating = p.tool('update_branch', { branch: 'admin/ocq-both-updated', from: 'main' });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      runner.go();
      const [merged, updated] = await Promise.all([merging, updating]);
      expect((ok(merged).outcome as { kind: string }).kind).toBe('merged');
      expect((ok(updated) as { kind: string }).kind).toBe('merged');
      expect(await p.committed(w.repo, 'admin/ocq-both-merged')).toContain('# Both');
      expect(await p.committed(w.repo, 'admin/ocq-both-updated')).toContain('# Both');
      expect(await p.commitsOf(w.repo)).toEqual([`${ADMIN}|Add OCQ/both.md`]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "a draft's write, then merge_branch and update_branch out of it at once: its saves were bundled first",
    async () => {
      const { p } = await started();
      for (const name of ['admin/ocq-source', 'admin/ocq-target', 'admin/ocq-follower']) {
        ok(await p.tool('create_branch', { branch: 'main', name }));
      }
      const c = page('drafted.md');
      ok(await p.tool('write_file', { branch: 'admin/ocq-source', path: c.tool, content: '# Drafted\n' }));
      // A save: in the change queue, not in the draft's commits yet.
      expect(await p.committed(c.repo, 'admin/ocq-source')).toBeNull();

      const merged = ok(await p.tool('merge_branch', { source: 'admin/ocq-source', target: 'admin/ocq-target' })).outcome as { kind: string };
      expect(merged.kind).toBe('merged');
      expect(await p.committed(c.repo, 'admin/ocq-source')).toContain('# Drafted');
      expect(await p.committed(c.repo, 'admin/ocq-target')).toBe('# Drafted\n');
      // The save is a commit of its writer.
      expect(await p.commitsOf(c.repo, 'admin/ocq-source')).toEqual([expect.stringMatching(new RegExp(`^${ADMIN}\\|`))]);

      const d = page('drafted-again.md');
      ok(await p.tool('write_file', { branch: 'admin/ocq-source', path: d.tool, content: '# Drafted again\n' }));
      const updated = ok(await p.tool('update_branch', { branch: 'admin/ocq-follower', from: 'admin/ocq-source' })) as { kind: string };
      expect(updated.kind).toBe('merged');
      expect(await p.committed(d.repo, 'admin/ocq-follower')).toBe('# Drafted again\n');
    },
    PG_TEST_TIMEOUT,
  );

  /**
   * The runner fails on the write's entry. `settleWrites` says "a failure is
   * said, never acted past", and UPGRADING says "what waits on a branch is
   * committed before the merge". `ChangeRunner.drain` never rejects: it
   * marks the entry failed (three attempts) and resolves, so the merge goes
   * on without the write. Pinned: the merge answers as if nothing waited.
   */
  it.fails(
    'a merge out of the default branch whose waiting write cannot be committed refuses, or says so, instead of answering without it',
    async () => {
      const { p } = await started();
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-failing' }));
      const runner = runnerControl(p);
      const e = page('cannot-commit.md');
      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: e.tool, content: '# Cannot commit\n' }));
      await eventually('the runner held at the write', async () => runner.waiting() > 0);
      runner.fail('the working copy is away');
      runner.go();

      const res = await p.tool('merge_branch', { source: 'main', target: 'admin/ocq-failing' });
      // What the merge should do: not answer a merge that lacks the write.
      const answeredWithoutTheWrite =
        res.status === 200 && (await p.committed(e.repo, 'admin/ocq-failing')) === null;
      expect(answeredWithoutTheWrite).toBe(false);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'what the merge answers when the runner fails on the waiting write, and that nothing is lost',
    async () => {
      const { p, knowledge } = await started();
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-failing' }));
      const runner = runnerControl(p);
      const e = page('cannot-commit.md');
      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: e.tool, content: '# Cannot commit\n' }));
      await eventually('the runner held at the write', async () => runner.waiting() > 0);
      runner.fail('the working copy is away');
      runner.go();

      const res = await p.tool('merge_branch', { source: 'main', target: 'admin/ocq-failing' });
      // Observed: answered 200, `nothing-to-merge`, and the draft lacks the write.
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((res.body.outcome as { kind: string }).kind).toBe('nothing-to-merge');
      expect(await p.committed(e.repo, 'admin/ocq-failing')).toBeNull();
      // Nothing is lost: the nodes have the write, the entry stays failed with its reason.
      expect((await p.nodes.byPath(knowledge.id, 'OCQ/cannot-commit.md'))?.content).toContain('# Cannot commit');
      const waiting = await unsettled(p);
      expect(waiting).toEqual([expect.objectContaining({ status: 'failed' })]);
      expect(waiting[0]!.last_error).toContain('the working copy is away');

      // Once the cause passes, the next pass of the runner commits it, and the next merge holds it.
      runner.heal();
      const requeued = await p.core.changeQueue.requeueFailed();
      expect(requeued).toBe(1);
      const again = ok(await p.tool('merge_branch', { source: 'main', target: 'admin/ocq-failing' })).outcome as { kind: string };
      expect(again.kind).toBe('merged');
      expect(await p.committed(e.repo, 'admin/ocq-failing')).toContain('# Cannot commit');
      expect(await p.commitsOf(e.repo)).toEqual([`${ADMIN}|Add OCQ/cannot-commit.md`]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a lock taken, a write under it, the lock released: one commit for the write, by the writer, on the default branch and on a draft; a lock with no write commits nothing',
    async () => {
      const { p } = await started();
      const draft = 'admin/ocq-locks';
      ok(await p.tool('create_branch', { branch: 'main', name: draft }));
      for (const [branch, ws] of [
        ['~primary~main', '~primary~main'],
        [`~primary~${draft}`, `~primary~${encodeURIComponent(draft)}`],
      ] as const) {
        const written = page(`locked-${branch === '~primary~main' ? 'main' : 'draft'}.md`);
        const untouched = page(`untouched-${branch === '~primary~main' ? 'main' : 'draft'}.md`);
        const gitBranch = branch === '~primary~main' ? 'main' : draft;
        const fileRoute = (path: string) => `/workspace/${encodeURIComponent(ws)}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
        const lock = { branch, path: `${KB}/${written.repo}` };
        expect((ok(await p.call('POST', `/workspace/${encodeURIComponent(ws)}/workflow/locks`, lock)) as { acquired: boolean }).acquired).toBe(true);
        ok(await p.call('PUT', fileRoute(written.repo), { content: '# Under the lock\n' }));
        ok(await p.call('DELETE', `/workspace/${encodeURIComponent(ws)}/workflow/locks`, lock));
        // A lock taken and let go with nothing written under it.
        const idle = { branch, path: `${KB}/${untouched.repo}` };
        ok(await p.call('POST', `/workspace/${encodeURIComponent(ws)}/workflow/locks`, idle));
        ok(await p.call('DELETE', `/workspace/${encodeURIComponent(ws)}/workflow/locks`, idle));

        if (gitBranch !== 'main') {
          // A draft's save is committed by its bundle: a merge out of it bundles it.
          ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-locks-into' }));
          ok(await p.tool('merge_branch', { source: draft, target: 'admin/ocq-locks-into' }));
        }
        await eventually(`the write in git on ${gitBranch}`, async () => ((await p.committed(written.repo, gitBranch)) ?? '').includes('# Under the lock'), 20_000).catch(async (err: unknown) => {
          console.log('DIAG queue', JSON.stringify((await p.core.db.execute(sql`select q.id, q.workspace_id, q.kind, q.status, q.last_error, i.path from change_queue q left join change_queue_items i on i.queue_id = q.id order by q.id`)).rows));
          console.log('DIAG git', await p.git('log', '--all', '--name-only', '--format=%h %ae %s', '-5'));
          throw err;
        });
        await eventually('an empty queue', async () => (await unsettled(p)).length === 0);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const commits = await p.commitsOf(written.repo, gitBranch);
        expect(commits, gitBranch).toHaveLength(1);
        expect(commits[0]!.startsWith(`${ADMIN}|`), gitBranch).toBe(true);
        expect(await p.commitsOf(untouched.repo, gitBranch), gitBranch).toEqual([]);
      }
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "/api/ready: commitQueue is ok with only a draft's save waiting, and reports the age of a default branch's waiting entry",
    async () => {
      const { p } = await started();
      ok(await p.tool('create_branch', { branch: 'main', name: 'admin/ocq-ready' }));
      expect((await p.ready()).checks.commitQueue).toMatchObject({ ok: true, oldestPendingSeconds: null });

      // A draft's save waits for its bundle by design: not counted.
      ok(await p.tool('write_file', { branch: 'admin/ocq-ready', path: page('ready-draft.md').tool, content: '# Draft\n' }));
      expect(await p.core.changeQueue.pendingCount('~primary~admin%2Focq-ready')).toBeGreaterThan(0);
      expect((await p.ready()).checks.commitQueue).toMatchObject({ ok: true, oldestPendingSeconds: null });

      // A default branch's entry held by the runner: its age is reported.
      const runner = runnerControl(p);
      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: page('ready-main.md').tool, content: '# Main\n' }));
      await eventually('the runner held at the write', async () => runner.waiting() > 0);
      await new Promise((resolve) => setTimeout(resolve, 2200));
      const queue = (await p.ready()).checks.commitQueue;
      expect(queue.ok).toBe(true);
      expect(queue.oldestPendingSeconds).toBeGreaterThanOrEqual(2);
      // Backdated past the ten minutes: degraded, with the age.
      await p.core.db.execute(sql`update change_queue set created_at = now() - interval '11 minutes' where workspace_id = '~primary~main' and status <> 'applied'`);
      const late = await p.ready();
      expect(late.status).toBe('degraded');
      expect(late.checks.commitQueue.ok).toBe(false);
      expect(late.checks.commitQueue.oldestPendingSeconds).toBeGreaterThanOrEqual(660);
      runner.go();
      await eventually('an empty queue', async () => (await unsettled(p)).length === 0);
      expect((await p.ready()).checks.commitQueue).toMatchObject({ ok: true, oldestPendingSeconds: null });
    },
    PG_TEST_TIMEOUT,
  );

  describe('start-up carry-over of a default branch working copy', () => {
    /** The default branch's working copy of the stopped platform. */
    const workingCopy = (ground: Ground) => join(ground.root, 'workspaces', '~primary~main', KB);

    it(
      'an uncommitted file and no queue entry: one bot commit, pushed, and the nodes hold the file after the start',
      async () => {
        const { ground, p } = await started();
        await p.stop();
        await mkdir(join(workingCopy(ground), 'KnowledgeBase/Carried'), { recursive: true });
        await writeFile(join(workingCopy(ground), 'KnowledgeBase/Carried/left.md'), '# Saved before the upgrade\n');

        const again = await startPlatform(ground);
        expect(await again.committed('KnowledgeBase/Carried/left.md')).toBe('# Saved before the upgrade\n');
        const commits = await again.commitsOf('KnowledgeBase/Carried/left.md');
        expect(commits).toHaveLength(1);
        expect(commits[0]).toMatch(/\|Keep the changes saved before the upgrade$/);
        expect(commits[0]!.startsWith(`${ADMIN}|`)).toBe(false);
        const spaces = (await again.call('GET', '/spaces')).body.spaces as Space[];
        const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
        await eventually('the carried file as a node', async () =>
          ((await again.nodes.byPath(knowledge.id, 'Carried/left.md'))?.content ?? '').includes('# Saved before the upgrade'), 20_000).catch(async (err: unknown) => {
          console.log('DIAG nodes', JSON.stringify((await again.core.db.execute(sql`select path, kind from nodes order by path`)).rows.slice(0, 40)));
          console.log('DIAG read_file', JSON.stringify((await again.tool('read_file', { branch: 'main', path: `${KB}/KnowledgeBase/Carried/left.md` })).body).slice(0, 300));
          throw err;
        });
        // Clean now: a further start carries nothing more over. (The page's id,
        // which the platform gives it after the start, is a commit of its own.)
        await again.stop();
        const third = await startPlatform(ground);
        const carried = (await third.commitsOf('KnowledgeBase/Carried/left.md')).filter((c) => c.endsWith('|Keep the changes saved before the upgrade'));
        expect(carried).toHaveLength(1);
        expect(await third.git('log', '--format=%s', 'main')).not.toMatch(/Keep the changes saved before the upgrade\n[\s\S]*Keep the changes saved before the upgrade/);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'with an entry of the change queue waiting for that workspace, the working copy is left alone',
      async () => {
        const { ground, p } = await started();
        await p.stop();
        await mkdir(join(workingCopy(ground), 'KnowledgeBase/Carried'), { recursive: true });
        await writeFile(join(workingCopy(ground), 'KnowledgeBase/Carried/half.md'), '# Half written by the runner\n');
        // An entry queued before the stop, not applied yet.
        const { db, close } = await openScratch(ground.databaseUrl);
        await db.execute(sql`insert into change_queue (workspace_id, branch, kind, author_email, author_email_bidx, author_name, status)
          values ('~primary~main', '~primary~main', 'save', 'x', 'x', 'x', 'failed')`);
        await close();

        const again = await startPlatform(ground);
        expect(await again.committed('KnowledgeBase/Carried/half.md')).toBeNull();
        expect(await again.commitsOf('KnowledgeBase/Carried/half.md')).toEqual([]);
      },
      PG_TEST_TIMEOUT,
    );
  });

  it(
    'migration 0043 on a database that holds pending_commits rows: the start after it runs clean',
    async () => {
      const ground = await newGround();
      // A database as the last release left it: rows waiting, and one given up on.
      const { db, close } = await openScratch(ground.databaseUrl);
      await db.execute(sql`delete from drizzle.__drizzle_migrations_core where created_at = (select max(created_at) from drizzle.__drizzle_migrations_core)`);
      await db.execute(sql.raw(PENDING_COMMITS_0042));
      await db.execute(sql`insert into pending_commits (workspace_id, branch, path, author_email, author_email_bidx, author_name) values ('~primary~main', 'main', 'knowledge-base/a.md', 'a@example.com', 'a@example.com', 'A')`);
      await db.execute(sql`insert into pending_commits (workspace_id, branch, path, author_email, author_email_bidx, author_name, status, last_error) values ('~primary~main', 'main', 'knowledge-base/b.md', 'b@example.com', 'b@example.com', 'B', 'needs_attention', 'push rejected')`);
      await close();

      const p = await startPlatform(ground);
      const table = await p.core.db.execute(sql`select to_regclass('pending_commits') as t`);
      expect((table.rows[0] as { t: string | null }).t).toBeNull();
      const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      await eventually('the seeded page as a node', () => p.nodes.byPath(knowledge.id, 'Guide.md'));
      ok(await p.tool('write_file', { branch: 'main', path: page('after-0043.md').tool, content: '# After\n' }));
      await eventually('the write in git', async () => ((await p.committed(page('after-0043.md').repo)) ?? '').includes('# After'));
      // And a start after that one.
      await p.stop();
      const again = await startPlatform(ground);
      expect((await again.ready()).status).toBe('ok');
    },
    PG_TEST_TIMEOUT,
  );
});

/** A plain connection to a scratch database, at the schema it already has. */
async function openScratch(url: string) {
  const { createDb, closeDb } = await import('../../modules/database/connection.js');
  const db = createDb(url, {});
  return { db, close: () => closeDb(db) };
}

/**
 * `pending_commits` as the 0042 snapshot has it (columns, nullability, the
 * status check), so 0043 drops the table a release before it left.
 */
const PENDING_COMMITS_0042 = `
create table if not exists pending_commits (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null,
  branch text not null,
  path text not null,
  author_email text not null,
  author_email_bidx text not null,
  author_name text not null,
  made_by_email text,
  made_by_email_bidx text,
  made_by_name text,
  queued_at timestamp not null default now(),
  status text not null default 'pending' constraint pending_commits_status check (status in ('pending', 'running', 'needs_attention')),
  attempts integer not null default 0,
  recovery_agent_runs integer not null default 0,
  last_attempted_at timestamp,
  last_error text
);
`;
