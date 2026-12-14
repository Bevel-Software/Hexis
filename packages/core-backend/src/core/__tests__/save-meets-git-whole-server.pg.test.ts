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
import { DbChangeQueue } from '../../modules/change-queue/index.js';
import { gitBlobIdOf } from '../../shared/git-blob-id.js';
import { seedExistingDeployment } from '../../__tests__/existing-deployment.js';

/**
 * A save left waiting while git moves (b21ca365b), through the whole server.
 * The runner is held from the test, with no change to production: the
 * working copy it asks for (`checkoutDir`, through the public
 * `workspaceService.getOrCreateForBranch`) is answered only once the test
 * lets it go. While it is held, a commit is made directly in the server's
 * working copy, as a merge or a pull would make it. The harness is that of
 * `write-path-whole-server.pg.test.ts`.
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
 * A scratch database where the one-time copy of the agent description from
 * mcp-description.md is already done. In this environment that copy, started
 * without waiting at boot (create-core-services.ts, importOnce), makes the
 * default branch's checkout at the same moment as the startup phase, and
 * the boot fails ("already exists", then ENOENT in template-files). That race
 * is not this suite's subject: it is reported, and kept out of the way here.
 */
async function bootableDatabase(): Promise<string> {
  const { db, url, close } = await openMigratedScratchDb('hexis_smg_whole');
  await db.execute(sql`insert into deployment_settings (key, value, encrypted) values ('agentDescriptionImported', 'true', false) on conflict do nothing`);
  await close();
  return url;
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
    port, databaseUrl: await bootableDatabase(), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot,
     agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'spaces-whole-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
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
type Platform = Awaited<ReturnType<typeof startPlatform>>;

const ok = (res: { status: number; body: Record<string, unknown> }) => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

/**
 * Holds the change runner of the platform: while held, the working copy the
 * runner asks for before it applies an entry is not answered. Only calls
 * made from `ChangeRunner.apply` wait; every other caller goes on.
 */
function holdRunner(p: Platform) {
  const ws = p.core.workspaceService;
  const original = ws.getOrCreateForBranch.bind(ws);
  let release: (() => void) | null = null;
  let gate: Promise<void> | null = null;
  let waiting = 0;
  vi.spyOn(ws, 'getOrCreateForBranch').mockImplementation(async (branch: string) => {
    if (gate && (new Error().stack ?? '').includes('ChangeRunner.apply')) {
      waiting++;
      await gate;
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
  };
}

/** The entries of the default branch's change queue not yet applied. */
const unsettled = async (p: Platform): Promise<number> =>
  Number(((await p.core.db.execute(sql`select count(*)::int as n from change_queue where workspace_id = '~primary~main' and status <> 'applied'`)).rows[0] as { n: number }).n);
/** Every entry of the queue: for a failure's message. */
const queueRows = async (p: Platform) => (await p.core.db.execute(sql`select id, workspace_id, kind, status, last_error from change_queue order by id`)).rows;

/** The server's working copy of the primary repository's default branch: where the runner commits. */
const workingCopy = async (p: Platform): Promise<string> => {
  const ws = p.core.workspaceService;
  return join(await ws.getWorkspacePath((await ws.getOrCreateForBranch('~primary~main')).id), KB);
};

const ID = '---\nid: smg-page\n---\n';
const BASE = `${ID}line one\nline two\nline three\nline four\n`;
const OURS = `${ID}line one\nline two\nline three\nline four, saved in Hexis\n`;
const THEIRS = `${ID}line one, changed in git\nline two\nline three\nline four\n`;
const BOTH = `${ID}line one, changed in git\nline two\nline three\nline four, saved in Hexis\n`;
const CLASH = `${ID}line one, saved in Hexis\nline two\nline three\nline four\n`;
const REPO_PATH = 'KnowledgeBase/SMG/page.md';
const TOOL_PATH = `${KB}/${REPO_PATH}`;

/** Start, write the page as BASE and wait until git has it and the queue is empty. */
async function pageCommitted() {
  const p = await startPlatform();
  const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
  const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
  const nodes = new DbNodeStore(p.core.db);
  await eventually('the seeded page as a node', () => nodes.byPath(knowledge.id, 'Guide.md'));
  ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: BASE }));
  await eventually('the page in git', async () => (await p.committed(p.repository, REPO_PATH)) === BASE);
  await eventually('an empty queue', async () => (await unsettled(p)) === 0);
  const runner = holdRunner(p);
  const work = await workingCopy(p);
  const git = (...args: string[]) => run('git', args, { cwd: work }).then((r) => r.stdout.trim());
  /** A commit made in the working copy directly, as a merge or a pull makes one, and pushed. */
  const commitInGit = async (text: string) => {
    await writeFile(join(work, REPO_PATH), text);
    await git('add', '--', REPO_PATH);
    await git('-c', 'user.name=Gina', '-c', 'user.email=gina@example.com', 'commit', '-qm', 'Changed in git');
    await git('push', '-q', 'origin', 'HEAD:main');
  };
  const node = async () => (await nodes.byPath(knowledge.id, 'SMG/page.md'))?.content ?? null;
  return { p, knowledge, nodes, runner, work, git, commitInGit, node };
}

describe.skipIf(!PG_ADMIN_URL)('a save left waiting while git moves, through the whole server', () => {
  it(
    'merges: git holds both changes in one commit by the save\'s author, and the node follows',
    async () => {
      const { p, runner, git, commitInGit, node } = await pageCommitted();
      const before = await git('rev-parse', 'main');

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: OURS, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      // The nodes have the save at once.
      expect(ok(await p.tool('read_file', { branch: 'main', path: TOOL_PATH })).content).toBe(OURS);
      await commitInGit(THEIRS);
      runner.go();

      // Part E: what is read between git holding the merge and the node holding it.
      const seen = new Set<string>();
      const until = Date.now() + 60_000;
      let inGitAt = 0;
      let inNodeAt = 0;
      while (Date.now() < until && !inNodeAt) {
        if (!inGitAt && (await p.committed(p.repository, REPO_PATH)) === BOTH) inGitAt = Date.now();
        const read = (await p.tool('read_file', { branch: 'main', path: TOOL_PATH })).body.content as string;
        if (inGitAt) seen.add(read === OURS ? 'OURS' : read === BOTH ? 'BOTH' : read === THEIRS ? 'THEIRS' : JSON.stringify(read));
        if (inGitAt && (await node()) === BOTH) inNodeAt = Date.now();
        await new Promise((r) => setTimeout(r, 25));
      }
      console.log(`[part E] git held the merge; the node held it ${inNodeAt - inGitAt} ms later; read_file in between: ${[...seen].join(', ')}`);

      expect(await p.committed(p.repository, REPO_PATH)).toBe(BOTH);
      const added = (await git('log', '--reverse', '--format=%ae', `${before}..main`, '--', REPO_PATH)).split('\n');
      expect(added.filter((a) => a !== 'admin@example.com' || true)).toEqual(['gina@example.com', 'admin@example.com']);
      expect(await node()).toBe(BOTH);
      expect(ok(await p.tool('read_file', { branch: 'main', path: TOOL_PATH })).content).toBe(BOTH);
      expect(await unsettled(p)).toBe(0);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'conflicts: git keeps its commit, the save\'s text goes onto a conflict draft of its author in that repository, and the queue goes on',
    async () => {
      const { p, runner, git, commitInGit, node } = await pageCommitted();

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await commitInGit(THEIRS);
      const gitHead = await git('rev-parse', 'HEAD');
      runner.go();

      // The draft: `<own draft prefix>conflict-page-<yyyymmddhhmmss>`, holding the save's text.
      const refs = async (cwd: string) => (await run('git', ['for-each-ref', '--format=%(refname)'], { cwd })).stdout.split('\n');
      const draft = await eventually('the conflict draft on the remote', async () => {
        const found = (await refs(p.repository)).find((r) => /^refs\/heads\/.*conflict-page-\d{14}$/.test(r));
        return found?.slice('refs/heads/'.length);
      }, 10_000);
      await eventually('an empty queue', async () => (await unsettled(p)) === 0, 10_000).catch(async (err) => {
        console.log('[queue]', JSON.stringify(await queueRows(p)));
        throw err;
      });
      expect(await p.committed(p.repository, REPO_PATH)).toBe(THEIRS);
      // The branch's last commit is git's: nothing of the save was committed over it.
      expect(await run('git', ['rev-parse', 'main'], { cwd: p.repository }).then((r) => r.stdout.trim())).toBe(gitHead);
      const onDraft = await p.tool('read_file', { branch: draft, path: TOOL_PATH });
      expect(onDraft.status, JSON.stringify(onDraft.body)).toBe(200);
      expect(onDraft.body.content).toBe(CLASH);
      // On the draft the text is a save of its author, which the draft's
      // bundler commits later (on its own timer, as every draft save).
      const queue = new DbChangeQueue(p.core.db);
      const draftSaves = [];
      for (const row of (await queueRows(p)) as Array<{ id: string; workspace_id: string }>) {
        if (!row.workspace_id.endsWith(encodeURIComponent(draft))) continue;
        const entry = (await queue.byId(Number(row.id)))!;
        for (const item of await queue.itemsOf(entry.id)) draftSaves.push({ author: entry.author.email, path: item.path, blobId: item.blobId });
      }
      expect(draftSaves).toEqual([{ author: 'admin@example.com', path: REPO_PATH, blobId: gitBlobIdOf(CLASH) }]);
      // The node reads the branch again: git's text.
      await eventually('the node holding git\'s text', async () => (await node()) === THEIRS);

      // A later save of another file commits.
      ok(await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/SMG/later.md`, content: '---\nid: smg-later\n---\nlater\n' }));
      await eventually('the later save in git', async () => (await p.committed(p.repository, 'KnowledgeBase/SMG/later.md')) === '---\nid: smg-later\n---\nlater\n');
      expect(await unsettled(p)).toBe(0);
    },
    PG_TEST_TIMEOUT,
  );
});
