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
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';
import { DbChangeQueue } from '../../modules/change-queue/index.js';
import { gitBlobIdOf } from '../../shared/git-blob-id.js';
import { seedExistingDeployment } from '../../__tests__/existing-deployment.js';
import type { IBotDirectory } from '../../modules/bots/index.js';

/**
 * A save left waiting while git moves (b21ca365b), through the whole server.
 * The runner is held from the test, with no change to production: the
 * working copy it asks for (`checkoutDir`, through the public
 * `workspaceService.getOrCreateForBranch`) is answered only once the test
 * lets it go. While it is held, a commit is made directly in the server's
 * working copy, as a merge or a pull would make it. The harness is that of
 * `write-path-whole-server.server.test.ts`.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const KB = 'knowledge-base';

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

async function startPlatform(seeded: Record<string, string> = {}, ports: { bots?: IBotDirectory } = {}) {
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
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'spaces-whole-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false, ...(ports.bots ? { bots: () => ports.bots! } : {}) });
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
  return { call, tool, core, repository, backupsRoot, committed, baseUrl, token, userId: user.id };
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

/** A file of `branch` as the host holds it, or null. */
const onHost = (repositoryDir: string, branch: string, path: string) =>
  run('git', ['show', `${branch}:${path}`], { cwd: repositoryDir }).then((r) => r.stdout, () => null);

const ID = '---\nid: smg-page\n---\n';
const BASE = `${ID}line one\nline two\nline three\nline four\n`;
const OURS = `${ID}line one\nline two\nline three\nline four, saved in Hexis\n`;
const THEIRS = `${ID}line one, changed in git\nline two\nline three\nline four\n`;
const BOTH = `${ID}line one, changed in git\nline two\nline three\nline four, saved in Hexis\n`;
const CLASH = `${ID}line one, saved in Hexis\nline two\nline three\nline four\n`;
const REPO_PATH = 'KnowledgeBase/SMG/page.md';
const TOOL_PATH = `${KB}/${REPO_PATH}`;

/** Start, write the page as BASE and wait until git has it and the queue is empty. */
async function pageCommitted(ports: { bots?: IBotDirectory } = {}, seeded: Record<string, string> = {}) {
  const p = await startPlatform(seeded, ports);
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
      expect(added).toEqual(['gina@example.com', 'admin@example.com']);
      expect(await node()).toBe(BOTH);
      expect(ok(await p.tool('read_file', { branch: 'main', path: TOOL_PATH })).content).toBe(BOTH);
      await eventually('the save marked applied', async () => (await unsettled(p)) === 0, 10_000);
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
      // Since 701ce7d38 a change request is opened from the draft, and the
      // open makes the draft's saves its commits first: the draft on the
      // host holds the save's text, by its author, and no save of it waits.
      const queue = new DbChangeQueue(p.core.db);
      const draftSaves = [];
      for (const row of (await queueRows(p)) as Array<{ id: string; workspace_id: string; status: string }>) {
        if (!row.workspace_id.endsWith(encodeURIComponent(draft)) || row.status === 'applied') continue;
        const entry = (await queue.byId(Number(row.id)))!;
        for (const item of await queue.itemsOf(entry.id)) draftSaves.push({ author: entry.author.email, path: item.path, blobId: item.blobId });
      }
      expect(draftSaves).toEqual([]);
      expect(await onHost(p.repository, draft, REPO_PATH)).toBe(CLASH);
      expect(await run('git', ['rev-parse', `${draft}:${REPO_PATH}`], { cwd: p.repository }).then((r) => r.stdout.trim())).toBe(gitBlobIdOf(CLASH));
      expect(await run('git', ['log', '-1', '--format=%ae', draft, '--', REPO_PATH], { cwd: p.repository }).then((r) => r.stdout.trim())).toBe('admin@example.com');
      // The node reads the branch again: git's text.
      await eventually('the node holding git\'s text', async () => (await node()) === THEIRS);

      // A later save of another file commits.
      ok(await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/SMG/later.md`, content: '---\nid: smg-later\n---\nlater\n' }));
      await eventually('the later save in git', async () => (await p.committed(p.repository, 'KnowledgeBase/SMG/later.md')) === '---\nid: smg-later\n---\nlater\n');
      // The runner pushes the commit, then marks its entry applied (change-runner drainNow): a moment apart.
      await eventually('the later save marked applied', async () => (await unsettled(p)) === 0, 10_000);
    },
    PG_TEST_TIMEOUT,
  );

  // becfa1dfb: the runner makes the conflict draft itself, from inside its own
  // drain, and making a branch waits for that queue (9f0435cc9). A drain asked
  // for from inside the same drain returns at once, so the conflicting save
  // ends and the saves queued behind it are applied in the same drain.
  it(
    'a conflicting save whose draft is made while the queue drains ends, and the saves queued behind it are applied',
    async () => {
      const { p, runner, git, commitInGit } = await pageCommitted();
      const behind = [1, 2].map((n) => ({ path: `KnowledgeBase/SMG/behind-${n}.md`, text: `---\nid: smg-behind-${n}\n---\nbehind ${n}\n` }));

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      // Two saves of other files wait behind the one that will conflict.
      for (const b of behind) ok(await p.tool('write_file', { branch: 'main', path: `${KB}/${b.path}`, content: b.text }));
      expect(await unsettled(p)).toBeGreaterThanOrEqual(3);
      await commitInGit(THEIRS);
      const gitHead = await git('rev-parse', 'HEAD');
      runner.go();

      const draft = await eventually('the conflict draft on the remote', async () => {
        const refs = (await run('git', ['for-each-ref', '--format=%(refname)'], { cwd: p.repository })).stdout.split('\n');
        return refs.find((r) => /^refs\/heads\/.*conflict-page-\d{14}$/.test(r))?.slice('refs/heads/'.length);
      }, 10_000);
      await eventually('an empty queue', async () => (await unsettled(p)) === 0, 10_000).catch(async (err) => {
        console.log('[queue]', JSON.stringify(await queueRows(p)));
        throw err;
      });
      // The conflicting save is on its draft; git's text stays on the branch.
      expect(ok(await p.tool('read_file', { branch: draft, path: TOOL_PATH })).content).toBe(CLASH);
      expect(await p.committed(p.repository, REPO_PATH)).toBe(THEIRS);
      // The saves behind it are in git, after git's own commit.
      for (const b of behind) expect(await p.committed(p.repository, b.path), b.path).toBe(b.text);
      const since = (await run('git', ['log', '--format=%H', `${gitHead}..main`], { cwd: p.repository })).stdout.trim().split('\n').filter(Boolean);
      expect(since.length).toBeGreaterThan(0);
      expect(await unsettled(p)).toBe(0);
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * Part F (2982f5ee9): a merge into a default branch answers once the nodes
 * hold it. Every read below is the very next call after the merge answered:
 * no waiting loop.
 */
describe.skipIf(!PG_ADMIN_URL)('a merge into a default branch answers once the nodes hold it', () => {
  /** A branch by its plain name, as an agent names it (D112). */
  const plain = (branch: string): string => branch.replace(/^~[^~]+~/, '');
  const page = (name: string) => `---\nid: f-${name.toLowerCase()}\n---\n# ${name}\n`;

  /** Read on a branch by the three doors: read_file, list_files, and the app's file route. */
  const readAll = async (p: Platform, workspace: string, folder: string, file: string, toolFolder = folder) => {
    const viaTool = await p.tool('read_file', { branch: 'main', path: `${KB}/${toolFolder}/${file}` });
    const listed = await p.tool('list_files', { branch: 'main', path: `${KB}/${toolFolder}` });
    const viaRoute = await p.call('GET', `/workspace/${encodeURIComponent(workspace)}/file?path=${encodeURIComponent(`${KB}/${folder ? `${folder}/` : ''}${file}`)}`);
    return {
      tool: viaTool.status === 200 ? viaTool.body.content : `${viaTool.status} ${JSON.stringify(viaTool.body).slice(0, 200)}`,
      listed: JSON.stringify(listed.body).includes(file),
      route: viaRoute.status === 200 ? (viaRoute.body.content as string).replace(/\r\n/g, '\n') : `${viaRoute.status}`,
    };
  };
  const merged = (res: { status: number; body: Record<string, unknown> }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).toMatch(/merged/i);
    return res.body;
  };
  /** A draft of the default branch with one page on it. */
  const draftWith = async (p: Platform, name: string, folder: string, file: string, text: string, base = '~primary~main') => {
    const created = await p.call('POST', `/workspace/${encodeURIComponent(base)}/workflow/branches`, { name });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const draft = created.body.name as string;
    const put = await p.call('PUT', `/workspace/${encodeURIComponent(draft)}/file?path=${encodeURIComponent(`${KB}/${folder ? `${folder}/` : ''}${file}`)}`, { content: text });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    return draft;
  };

  it(
    'merge_branch and merge_change_request, in the first repository and in a space kept by Hexis: read at once on the default branch',
    async () => {
      const p = await startPlatform();
      const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
      const nodes = new DbNodeStore(p.core.db);
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      await eventually('the seeded page as a node', () => nodes.byPath(knowledge.id, 'Guide.md'));

      // merge_branch
      const a = await draftWith(p, 'admin/f-branch', 'KnowledgeBase/F', 'ByBranch.md', page('ByBranch'));
      merged(await p.tool('merge_branch', { source: plain(a), target: 'main' }));
      expect(await readAll(p, '~primary~main', 'KnowledgeBase/F', 'ByBranch.md')).toEqual({ tool: page('ByBranch'), listed: true, route: page('ByBranch') });

      // merge_change_request
      const b = await draftWith(p, 'admin/f-cr', 'KnowledgeBase/F', 'ByRequest.md', page('ByRequest'));
      const cr = ok(await p.tool('open_change_request', { sourceBranch: plain(b), targetBranch: 'main', title: 'By request' }));
      const number = (cr.number ?? (cr.changeRequest as { number?: number } | undefined)?.number) as number;
      merged(await p.tool('merge_change_request', { number }));
      expect(await readAll(p, '~primary~main', 'KnowledgeBase/F', 'ByRequest.md')).toEqual({ tool: page('ByRequest'), listed: true, route: page('ByRequest') });

      // A second repository: a space kept by Hexis.
      const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Docs' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const DOCS_MAIN = '~docs~main';
      await eventually('the second repository open on this server', async () =>
        (await p.call('GET', `/workspace/${encodeURIComponent(DOCS_MAIN)}/file?path=${encodeURIComponent(`${KB}/Nothing.md`)}`)).status === 404 ? true : null,
      );
      const created = await p.call('POST', `/workspace/${encodeURIComponent(DOCS_MAIN)}/workflow/branches`, { name: 'admin/f-docs' });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const c = created.body.name as string;
      const put = await p.call('PUT', `/workspace/${encodeURIComponent(c)}/file?path=${encodeURIComponent(`${KB}/Docs.md`)}`, { content: page('Docs') });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      merged(await p.tool('merge_branch', { source: 'admin/f-docs', target: 'main', space: 'Docs' }));
      const docs = await readAll(p, DOCS_MAIN, '', 'Docs.md', 'Docs');
      expect(docs.route).toBe(page('Docs'));
      expect(docs).toEqual({ tool: page('Docs'), listed: true, route: page('Docs') });

      // merge_change_request in the second repository.
      const d = await draftWith(p, 'admin/f-docs-cr', '', 'DocsByRequest.md', page('DocsByRequest'), DOCS_MAIN);
      const opened = await p.call('POST', '/workflow/change-requests', { sourceBranch: d, targetBranch: 'main', title: 'Docs by request' });
      expect(opened.status, JSON.stringify(opened.body)).toBe(200);
      expect(opened.body).toMatchObject({ base: DOCS_MAIN });
      merged(await p.tool('merge_change_request', { number: opened.body.number as number }));
      expect(await readAll(p, DOCS_MAIN, '', 'DocsByRequest.md', 'Docs')).toEqual({ tool: page('DocsByRequest'), listed: true, route: page('DocsByRequest') });
    },
    PG_TEST_TIMEOUT * 2,
  );

  it(
    'a merge while a save of another file waits: once the merge answers, the save is committed and both are in git and in the nodes',
    async () => {
      const p = await startPlatform();
      const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
      const nodes = new DbNodeStore(p.core.db);
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      await eventually('the seeded page as a node', () => nodes.byPath(knowledge.id, 'Guide.md'));
      await eventually('an empty queue', async () => (await unsettled(p)) === 0);
      const draft = await draftWith(p, 'admin/f-held', 'KnowledgeBase/F', 'Merged.md', page('Merged'));
      const runner = holdRunner(p);

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/F/Waiting.md`, content: page('Waiting') }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      let answered = false;
      const merging = p.tool('merge_branch', { source: plain(draft), target: 'main' }).then((res) => {
        answered = true;
        return res;
      });
      // Part F finding: does the merge answer while the save is held?
      await new Promise((r) => setTimeout(r, 1_500));
      console.log(`[part F3] merge answered while the runner was held: ${answered}`);
      runner.go();
      merged(await merging);

      expect(await p.committed(p.repository, 'KnowledgeBase/F/Waiting.md')).toBe(page('Waiting'));
      expect(await p.committed(p.repository, 'KnowledgeBase/F/Merged.md')).toBe(page('Merged'));
      expect((await nodes.byPath(knowledge.id, 'F/Waiting.md'))?.content).toBe(page('Waiting'));
      expect((await nodes.byPath(knowledge.id, 'F/Merged.md'))?.content).toBe(page('Merged'));
      expect(await unsettled(p)).toBe(0);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a merge while a save of the target is committed and not pushed yet: it waits for the push, and is not refused',
    async () => {
      const p = await startPlatform();
      await eventually('an empty queue', async () => (await unsettled(p)) === 0);
      const draft = await draftWith(p, 'admin/f-pushing', 'KnowledgeBase/F', 'Merged.md', page('Merged'));
      // The push of the queue's commits stands still until it is let go.
      const vcs = p.core.versionControlService as unknown as { pushWithRecovery: (...args: unknown[]) => Promise<unknown> };
      const push = vcs.pushWithRecovery.bind(vcs);
      let go = () => undefined as void;
      const held = new Promise<void>((resolve) => (go = resolve));
      let pushing = false;
      vi.spyOn(vcs, 'pushWithRecovery').mockImplementation(async (...args) => {
        if (args[2] === '(queued change)') {
          pushing = true;
          await held;
        }
        return push(...args);
      });

      ok(await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/F/Pushing.md`, content: page('Pushing') }));
      await eventually('the push held', async () => pushing);
      const merging = p.tool('merge_branch', { source: plain(draft), target: 'main' });
      // Long enough for a merge that does not wait to come to its refusal.
      const first = await Promise.race([merging.then(() => 'answered'), new Promise((r) => setTimeout(() => r('still waiting'), 8_000))]);
      go();
      merged(await merging);
      expect(first).toBe('still waiting');
      expect(await p.committed(p.repository, 'KnowledgeBase/F/Pushing.md')).toBe(page('Pushing'));
      expect(await p.committed(p.repository, 'KnowledgeBase/F/Merged.md')).toBe(page('Merged'));
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'the nodes failing to take the merge does not fail the merge',
    async () => {
      const p = await startPlatform();
      const spaces = (await p.call('GET', '/spaces')).body.spaces as Space[];
      const nodes = new DbNodeStore(p.core.db);
      const knowledge = spaces.find((s) => s.name === 'KnowledgeBase')!;
      await eventually('the seeded page as a node', () => nodes.byPath(knowledge.id, 'Guide.md'));
      const draft = await draftWith(p, 'admin/f-throw', 'KnowledgeBase/F', 'Thrown.md', page('Thrown'));
      const take = vi.fn(async () => {
        throw new Error('the nodes could not take it');
      });
      p.core.versionControlService.setNodesTake(take);
      merged(await p.tool('merge_branch', { source: plain(draft), target: 'main' }));
      expect(take).toHaveBeenCalledTimes(1);
      expect(await p.committed(p.repository, 'KnowledgeBase/F/Thrown.md')).toBe(page('Thrown'));
      // The nodes follow as before.
      expect(await eventually('the merge in the nodes', async () => (await nodes.byPath(knowledge.id, 'F/Thrown.md'))?.content)).toBe(page('Thrown'));
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * 701ce7d38, case 1: a save that meets a different change from the git host
 * and cannot be merged with it. Its draft gets a change request into the
 * default branch, opened as the person, titled and described for the file.
 */
describe.skipIf(!PG_ADMIN_URL)('a save that cannot be merged with git becomes a change request', () => {
  type Request = { number: number; title: string; branch: string; base: string; state: string; author: unknown; authorId?: string };
  const OTHER_PATH = 'KnowledgeBase/SMG/other.md';
  const OTHER_ID = '---\nid: smg-other\n---\n';
  const OTHER_BASE = `${OTHER_ID}alpha\nbeta\n`;
  const OTHER_THEIRS = `${OTHER_ID}alpha, changed in git\nbeta\n`;
  const OTHER_CLASH = `${OTHER_ID}alpha, saved in Hexis\nbeta\n`;

  /** Every change request, fresh. */
  const requests = async (p: Platform): Promise<Request[]> => {
    const res = await p.call('GET', '/workflow/change-requests?fresh=1');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as unknown;
    return (Array.isArray(body) ? body : ((body as { changeRequests?: Request[]; items?: Request[] }).changeRequests ?? (body as { items?: Request[] }).items ?? [])) as Request[];
  };
  /** The numbers of the requests the admin authored, by the app's own "mine" list. */
  const mine = async (p: Platform): Promise<number[]> => {
    const res = await p.call('GET', '/workflow/change-requests/mine?fresh=1');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as unknown;
    return ((Array.isArray(body) ? body : []) as Request[]).map((r) => r.number);
  };
  /** The conflict drafts on the host, by their git name. */
  const conflictDrafts = async (p: Platform): Promise<string[]> =>
    (await run('git', ['for-each-ref', '--format=%(refname)', 'refs/heads'], { cwd: p.repository })).stdout
      .split('\n')
      .filter((r) => /conflict/.test(r))
      .map((r) => r.slice('refs/heads/'.length));
  /** Whatever was logged by the platform while `fn` ran and after, as one text. */
  const logged = () => {
    const lines: string[] = [];
    for (const level of ['warn', 'log', 'error'] as const) {
      const original = console[level];
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a, (_k, v: unknown) => (v instanceof Error ? v.message : v)))).join(' '));
        original(...args);
      });
    }
    return () => lines.join('\n');
  };
  /** Write `files` in the server's working copy as one commit, pushed: a change from the git host. */
  const hostCommit = async (s: Awaited<ReturnType<typeof pageCommitted>>, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      await writeFile(join(s.work, file), text);
      await s.git('add', '--', file);
    }
    await s.git('-c', 'user.name=Gina', '-c', 'user.email=gina@example.com', 'commit', '-qm', 'Changed in git');
    await s.git('push', '-q', 'origin', 'HEAD:main');
  };
  const queueEmpty = (p: Platform) =>
    eventually('an empty queue', async () => (await unsettled(p)) === 0, 20_000).catch(async (err) => {
      console.log('[queue]', JSON.stringify(await queueRows(p)));
      throw err;
    });

  it(
    'opens a change request from the conflict draft into main, as the person; merged, it lands the person\'s version',
    async () => {
      const s = await pageCommitted();
      const { p, runner } = s;
      const before = await requests(p);

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await hostCommit(s, { [REPO_PATH]: THEIRS });
      runner.go();

      const [draft] = await eventually('the conflict draft on the host', async () => {
        const found = await conflictDrafts(p);
        return found.length > 0 ? found : null;
      }, 20_000);
      await queueEmpty(p);
      const opened = await eventually('the change request', async () => (await requests(p)).find((r) => r.branch.endsWith(draft!)));
      console.log('[case 1] request', JSON.stringify(opened));
      expect(before).toEqual([]);
      expect(opened.state).toBe('open');
      expect(opened.branch).toBe(`~primary~${draft}`);
      expect(opened.base).toBe('~primary~main');
      expect(opened.title).toBe('Changes that could not be merged into main');
      expect(await mine(p)).toContain(opened.number);
      expect(opened.author).toMatchObject({ name: 'admin' });

      const detail = await p.call('GET', `/workflow/change-requests/${opened.number}/detail?fresh=1`);
      expect(detail.status, JSON.stringify(detail.body)).toBe(200);
      const d = detail.body as { body: string; files: Array<{ filename?: string; path?: string }>; mergeableInBevel: boolean; mergeBlockedReasons: string[]; behind?: boolean };
      console.log('[case 1] detail', JSON.stringify({ files: d.files.map((f) => f.filename ?? f.path), mergeable: d.mergeableInBevel, blocked: d.mergeBlockedReasons, behind: d.behind, body: d.body }));
      expect(d.body).toContain(`- ${REPO_PATH}`);
      expect(d.files.map((f) => f.filename ?? f.path)).toEqual([REPO_PATH]);
      // The branch keeps the host's version; the draft holds the person's.
      expect(await onHost(p.repository, 'main', REPO_PATH)).toBe(THEIRS);
      expect(await onHost(p.repository, draft!, REPO_PATH)).toBe(CLASH);

      // The request waits on an Admin's approval of the file, as any request into main.
      const approved = await p.call('POST', `/workflow/change-requests/${opened.number}/files/approve`, { path: REPO_PATH });
      console.log('[case 1] approve', approved.status, JSON.stringify(approved.body).slice(0, 300));
      const after = (await p.call('GET', `/workflow/change-requests/${opened.number}/detail?fresh=1`)).body as { mergeableInBevel: boolean; mergeBlockedReasons: string[] };
      console.log('[case 1] after approval', JSON.stringify({ mergeable: after.mergeableInBevel, blocked: after.mergeBlockedReasons }));

      // Merged: main holds the person's version, in git and in the nodes.
      const merged = await p.tool('merge_change_request', { number: opened.number });
      console.log('[case 1] merge', merged.status, JSON.stringify(merged.body).slice(0, 400));
      expect(merged.status, JSON.stringify(merged.body)).toBe(200);
      expect(await onHost(p.repository, 'main', REPO_PATH)).toBe(CLASH);
      await eventually('the node holding the person\'s version', async () => (await s.node()) === CLASH, 20_000);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a bot\'s save: the request is opened as the person behind the bot',
    async () => {
      const bots: IBotDirectory = {
        definitions: async () => [
          { id: 'writer', name: 'writer', description: 'Writes.', source: 'Agents/writer.agent', problem: null, platformTools: ['write_file', 'read_file'] },
        ],
        mayActAs: async (email) => email === 'admin@example.com',
      };
      const s = await pageCommitted({ bots }, { 'KnowledgeBase/SMG/access.md': '---\n---\nwrite:\n  - role/Admin\n  - Writer <writer@agent.hexis>\n' });
      const { p, runner } = s;
      const bot = await p.core.botService.actAs('admin@example.com', 'writer');
      expect(bot).not.toBeNull();
      const { plaintext: botKey } = await p.core.externalApiKeyService.mint(p.userId, 'as-the-writer', { botUserId: bot!.id });
      const asBot = async (name: string, body: unknown) => {
        const res = await fetch(`${p.baseUrl}/api/agent/tools/${name}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${botKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
      };

      runner.hold();
      ok(await asBot('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await hostCommit(s, { [REPO_PATH]: THEIRS });
      runner.go();

      const [draft] = await eventually('the conflict draft on the host', async () => {
        const found = await conflictDrafts(p);
        return found.length > 0 ? found : null;
      }, 20_000);
      await queueEmpty(p);
      // The person's own draft prefix.
      expect(draft).toMatch(/^admin\/conflict-page-\d{14}$/);
      const opened = await eventually('the change request', async () => (await requests(p)).find((r) => r.branch.endsWith(draft!)));
      console.log('[bot] request', JSON.stringify(opened));
      expect(opened.state).toBe('open');
      expect(opened.base).toBe('~primary~main');
      expect(await mine(p)).toContain(opened.number);
      expect(await onHost(p.repository, 'main', REPO_PATH)).toBe(THEIRS);
      expect(await onHost(p.repository, draft!, REPO_PATH)).toBe(CLASH);
      // The draft's commit is the bot's, with the person behind it named.
      const commit = await run('git', ['log', '-1', '--format=%ae%n%B', draft!, '--', REPO_PATH], { cwd: p.repository }).then((r) => r.stdout);
      console.log('[bot] draft commit', JSON.stringify(commit));
      expect(commit).toMatch(/Made-by: .*<admin@example\.com>/);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'an author with no account: no draft, no request, a log line, and the host\'s version stays',
    async () => {
      const s = await pageCommitted({}, { 'roles.yaml': 'roles:\n  Admin:\n    - admin@example.com\n    - leaver@example.com\n' });
      const { p, runner } = s;
      const made = await p.call('POST', '/admin/accounts', { email: 'leaver@example.com', name: 'Leaver', password: 'leaver-password-123' });
      expect([200, 201], JSON.stringify(made.body)).toContain(made.status);
      const leaverId = ((made.body.user as { id?: string } | undefined)?.id ?? made.body.id) as string;
      const login = await fetch(`${p.baseUrl}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'leaver@example.com', password: 'leaver-password-123' }),
      });
      expect(login.status).toBe(200);
      const { token: leaver } = (await login.json()) as { token: string };
      const text = logged();

      runner.hold();
      const put = await fetch(`${p.baseUrl}/api/workspace/${encodeURIComponent('~primary~main')}/file?path=${encodeURIComponent(TOOL_PATH)}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${leaver}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: CLASH }),
      });
      expect(put.status, await put.text()).toBe(200);
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      // The account goes while the save waits.
      const erased = await p.call('DELETE', `/admin/accounts/${leaverId}`);
      expect([200, 204], JSON.stringify(erased.body)).toContain(erased.status);
      expect(await p.core.authService.getUserByEmail('leaver@example.com')).toBeNull();
      await hostCommit(s, { [REPO_PATH]: THEIRS });
      runner.go();

      await queueEmpty(p);
      await eventually('the log line', async () => /could not be merged and its author .* is no account; git's version stays/.test(text()), 20_000);
      expect(await conflictDrafts(p)).toEqual([]);
      expect(await requests(p)).toEqual([]);
      expect(await onHost(p.repository, 'main', REPO_PATH)).toBe(THEIRS);
      await eventually('the node holding git\'s text', async () => (await s.node()) === THEIRS, 20_000);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'two conflicting files in one save',
    async () => {
      const s = await pageCommitted();
      const { p, runner } = s;
      ok(await p.tool('write_file', { branch: 'main', path: `${KB}/${OTHER_PATH}`, content: OTHER_BASE }));
      await eventually('the other page in git', async () => (await p.committed(p.repository, OTHER_PATH)) === OTHER_BASE);
      await queueEmpty(p);
      // The working copy is where the host's change is made: it must have the other page.
      await eventually('the other page in the working copy', async () => (await s.git('log', '-1', '--format=%H', '--', OTHER_PATH)) !== '');

      runner.hold();
      const wrote = ok(await p.tool('write_files', {
        branch: 'main',
        mode: 'overwrite',
        files: [
          { path: TOOL_PATH, content: CLASH },
          { path: `${KB}/${OTHER_PATH}`, content: OTHER_CLASH },
        ],
      }));
      expect(wrote.count, JSON.stringify(wrote)).toBe(2);
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await hostCommit(s, { [REPO_PATH]: THEIRS, [OTHER_PATH]: OTHER_THEIRS });
      runner.go();

      await queueEmpty(p);
      const drafts = await eventually('the conflict drafts on the host', async () => {
        const found = await conflictDrafts(p);
        return found.length >= 2 ? found : null;
      }, 20_000).catch(async () => conflictDrafts(p));
      const opened = (await requests(p)).filter((r) => r.state === 'open');
      console.log('[two files] drafts', JSON.stringify(drafts), 'requests', JSON.stringify(opened.map((r) => ({ n: r.number, branch: r.branch, title: r.title }))));
      // Both files are on a draft each, each with its change request (the hook is per file).
      expect(drafts).toHaveLength(2);
      expect(opened).toHaveLength(2);
      const files = new Set<string>();
      for (const r of opened) {
        const detail = (await p.call('GET', `/workflow/change-requests/${r.number}/detail?fresh=1`)).body as { files: Array<{ filename?: string; path?: string }> };
        for (const f of detail.files) files.add(f.filename ?? f.path ?? '');
      }
      expect([...files].sort()).toEqual([OTHER_PATH, REPO_PATH]);
      expect(await onHost(p.repository, 'main', REPO_PATH)).toBe(THEIRS);
      expect(await onHost(p.repository, 'main', OTHER_PATH)).toBe(OTHER_THEIRS);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a request by the same person into main is already open: a second one is opened for the conflict',
    async () => {
      const s = await pageCommitted();
      const { p, runner } = s;
      const created = await p.call('POST', `/workspace/${encodeURIComponent('~primary~main')}/workflow/branches`, { name: 'admin/earlier' });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const earlier = created.body.name as string;
      const put = await p.call('PUT', `/workspace/${encodeURIComponent(earlier)}/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/SMG/earlier.md`)}`, { content: '---\nid: smg-earlier\n---\nearlier\n' });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const first = await p.call('POST', '/workflow/change-requests', { sourceBranch: earlier, targetBranch: 'main', title: 'Earlier' });
      expect(first.status, JSON.stringify(first.body)).toBe(200);

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await hostCommit(s, { [REPO_PATH]: THEIRS });
      runner.go();

      const [draft] = await eventually('the conflict draft on the host', async () => {
        const found = await conflictDrafts(p);
        return found.length > 0 ? found : null;
      }, 20_000);
      await queueEmpty(p);
      const opened = await eventually('the conflict\'s change request', async () => (await requests(p)).find((r) => r.branch.endsWith(draft!)));
      expect(opened.state).toBe('open');
      expect(opened.number).not.toBe(first.body.number);
      const open = (await requests(p)).filter((r) => r.state === 'open').map((r) => r.number).sort();
      expect(open).toEqual([first.body.number as number, opened.number].sort());
    },
    PG_TEST_TIMEOUT,
  );
});

/**
 * 701ce7d38, case 2: commits the default branch's working copy holds that
 * conflict with the host's. They are pushed as the draft `conflict/<stamp>`,
 * the working copy goes back to the host's commit, and a change request is
 * opened as the newest commit's author. Real git: the host is the bare
 * repository; "elsewhere" is a second clone of it, as another person's push.
 */
describe.skipIf(!PG_ADMIN_URL)('commits the default branch holds that conflict with the host\'s', () => {
  type Request = { number: number; title: string; branch: string; base: string; state: string; author: unknown };
  const requests = async (p: Platform): Promise<Request[]> => {
    const res = await p.call('GET', '/workflow/change-requests?fresh=1');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (Array.isArray(res.body) ? res.body : []) as Request[];
  };
  const conflictDrafts = async (p: Platform): Promise<string[]> =>
    (await run('git', ['for-each-ref', '--format=%(refname)', 'refs/heads/conflict'], { cwd: p.repository })).stdout
      .split('\n')
      .filter(Boolean)
      .map((r) => r.slice('refs/heads/'.length));
  const hostHead = async (p: Platform) => (await run('git', ['rev-parse', 'main'], { cwd: p.repository })).stdout.trim();
  /** A commit pushed to the host from another clone of it. */
  const pushFromElsewhere = async (p: Platform, files: Record<string, string>) => {
    const dir = await mkdtemp(join(tmpdir(), 'elsewhere-'));
    stops.push(() => rm(dir, { recursive: true, force: true }));
    await run('git', ['clone', '-q', p.repository, dir]);
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), text);
      await run('git', ['add', '--', file], { cwd: dir });
    }
    await run('git', ['-c', 'user.name=Gina', '-c', 'user.email=gina@example.com', 'commit', '-qm', 'Changed elsewhere'], { cwd: dir });
    await run('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: dir });
  };
  /** A commit in the server's working copy that is not pushed: what a refused push leaves behind. */
  const commitUnpushed = async (s: Awaited<ReturnType<typeof pageCommitted>>, text: string, by = { name: 'admin', email: 'admin@example.com' }) => {
    await writeFile(join(s.work, REPO_PATH), text);
    await s.git('add', '--', REPO_PATH);
    await s.git('-c', `user.name=${by.name}`, '-c', `user.email=${by.email}`, 'commit', '-qm', 'Saved in Hexis');
  };
  /** The state of the working copy against the host. */
  const copyState = async (s: Awaited<ReturnType<typeof pageCommitted>>) => {
    await s.git('fetch', '-q', 'origin');
    return {
      head: await s.git('rev-parse', 'HEAD'),
      status: await s.git('status', '--porcelain'),
      ahead: Number(await s.git('rev-list', '--count', 'origin/main..HEAD')),
    };
  };
  const syncEvents = (p: Platform) => {
    const seen: string[] = [];
    p.core.eventBus.onEmit((e) => {
      if (e.kind === 'git-sync-failed' || e.kind === 'git-sync-ok') seen.push(e.kind);
    }, 'every-worker');
    return seen;
  };
  const logged = () => {
    const lines: string[] = [];
    for (const level of ['warn', 'log', 'error'] as const) {
      const original = console[level];
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a, (_k, v: unknown) => (v instanceof Error ? v.message : v)))).join(' '));
        original(...args);
      });
    }
    return () => lines.join('\n');
  };
  const sync = async (p: Platform) => {
    const res = await p.call('POST', '/sync/main');
    return res;
  };

  it(
    'a queued save the host refuses: the branch goes back to the host and the save is on a draft (its change request: see the pin below)',
    async () => {
      const s = await pageCommitted();
      const { p, runner } = s;
      const events = syncEvents(p);
      const text = logged();

      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });
      const host = await hostHead(p);
      runner.go();

      await eventually('an empty queue', async () => (await unsettled(p)) === 0, 30_000);
      const drafts = await eventually('the draft on the host', async () => {
        const found = await conflictDrafts(p);
        return found.length > 0 ? found : null;
      }, 20_000).catch(() => [] as string[]);
      const state = await copyState(s);
      const all = await requests(p);
      console.log('[case 2 runner]', JSON.stringify({ drafts, state, host, requests: all.map((r) => ({ n: r.number, branch: r.branch, base: r.base, state: r.state, author: r.author })), events }));
      console.log('[case 2 runner] log', text().split('\n').filter((l) => /conflict|change request|draft|set aside/i.test(l)).join('\n').slice(0, 3000));

      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatch(/^conflict\/\d{14}$/);
      expect(await onHost(p.repository, drafts[0]!, REPO_PATH)).toBe(CLASH);
      expect(state).toEqual({ head: host, status: '', ahead: 0 });
      expect(await onHost(p.repository, 'main', REPO_PATH)).toBe(THEIRS);
      expect(events).not.toContain('git-sync-failed');
      // A later save on main commits and pushes.
      ok(await p.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/SMG/later.md`, content: '---\nid: smg-later\n---\nlater\n' }));
      await eventually('the later save on the host', async () => (await p.committed(p.repository, 'KnowledgeBase/SMG/later.md')) === '---\nid: smg-later\n---\nlater\n', 20_000);
      // What the nodes hold of the file afterwards.
      const node = await eventually('the node', async () => ((await s.node()) === THEIRS ? 'THEIRS' : null), 20_000).catch(async () => {
        const got = await s.node();
        return got === CLASH ? 'CLASH (the save, not the host)' : JSON.stringify(got);
      });
      console.log('[case 2 runner] node holds', node);
      expect(node).toBe('THEIRS');
      // Its change request: the case below.
      expect(all.map((r) => r.branch)).toContain(`~primary~${drafts[0]}`);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a queued save the host refuses: a change request from the draft into main is opened as its author',
    async () => {
      const s = await pageCommitted();
      const { p, runner } = s;
      runner.hold();
      ok(await p.tool('write_file', { branch: 'main', path: TOOL_PATH, content: CLASH, mode: 'overwrite' }));
      await eventually('the runner held at the save', async () => runner.waiting() > 0);
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });
      runner.go();
      await eventually('an empty queue', async () => (await unsettled(p)) === 0, 30_000);
      const [draft] = await eventually('the draft on the host', async () => {
        const found = await conflictDrafts(p);
        return found.length > 0 ? found : null;
      }, 20_000);
      const opened = (await requests(p)).find((r) => r.branch === `~primary~${draft}`);
      expect(opened, 'a change request from the draft').toBeDefined();
      expect(opened).toMatchObject({ state: 'open', base: '~primary~main', title: 'Changes that could not be merged into main' });
      expect(opened!.author).toMatchObject({ name: 'admin' });
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'the remote sync meets such commits: it answers as a normal pull, with no conflict and no sync-failed event',
    async () => {
      const s = await pageCommitted();
      const { p } = s;
      const events = syncEvents(p);
      const text = logged();
      await commitUnpushed(s, CLASH);
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });
      const host = await hostHead(p);

      const synced = await sync(p);
      const drafts = await conflictDrafts(p);
      const state = await copyState(s);
      const all = await requests(p);
      console.log('[case 2 sync]', JSON.stringify({ status: synced.status, body: synced.body, drafts, state, host, requests: all.map((r) => ({ n: r.number, branch: r.branch, state: r.state, author: r.author })), events }));
      console.log('[case 2 sync] log', text().split('\n').filter((l) => /conflict|change request|draft/i.test(l)).join('\n').slice(0, 3000));

      expect(synced.status).toBe(200);
      const result = (synced.body.results as Array<{ branch: string; outcome: string }>).find((r) => r.branch === '~primary~main' || r.branch === 'main');
      expect(['updated', 'up-to-date']).toContain(result?.outcome);
      expect(events).not.toContain('git-sync-failed');
      expect(drafts).toHaveLength(1);
      expect(await onHost(p.repository, drafts[0]!, REPO_PATH)).toBe(CLASH);
      expect(state).toEqual({ head: host, status: '', ahead: 0 });
      // Its change request: the case below.
      expect(all.map((r) => r.branch)).toContain(`~primary~${drafts[0]}`);
    },
    PG_TEST_TIMEOUT,
  );

  /** As above, through the remote sync. */
  it(
    'the remote sync meets such commits: a change request from the draft into main is opened as their author',
    async () => {
      const s = await pageCommitted();
      const { p } = s;
      await commitUnpushed(s, CLASH);
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });
      await sync(p);
      const [draft] = await conflictDrafts(p);
      const opened = (await requests(p)).find((r) => r.branch === `~primary~${draft}`);
      expect(opened, 'a change request from the draft').toBeDefined();
      expect(opened).toMatchObject({ state: 'open', base: '~primary~main' });
      expect(opened!.author).toMatchObject({ name: 'admin' });
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'their author is no account: the draft is made, no change request, and the log names the draft',
    async () => {
      const s = await pageCommitted();
      const { p } = s;
      const text = logged();
      await commitUnpushed(s, CLASH, { name: 'Stranger', email: 'stranger@example.com' });
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });
      const host = await hostHead(p);

      const synced = await sync(p);
      expect(synced.status, JSON.stringify(synced.body)).toBe(200);
      const drafts = await conflictDrafts(p);
      expect(drafts).toHaveLength(1);
      expect(await onHost(p.repository, drafts[0]!, REPO_PATH)).toBe(CLASH);
      expect(await copyState(s)).toEqual({ head: host, status: '', ahead: 0 });
      expect(await requests(p)).toEqual([]);
      expect(text()).toContain(`They are on the draft "${drafts[0]}" (their author, Stranger, is no account, so no change request was opened)`);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'the host refuses the draft\'s push: nothing is reset, and the conflict is reported as before',
    async () => {
      const s = await pageCommitted();
      const { p } = s;
      const events = syncEvents(p);
      const hook = join(p.repository, 'hooks', 'pre-receive');
      await writeFile(hook, '#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/heads/conflict/*) echo "no conflict branches here" >&2; exit 1;; esac; done\nexit 0\n', { mode: 0o755 });
      await commitUnpushed(s, CLASH);
      const local = await s.git('rev-parse', 'HEAD');
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });

      const synced = await sync(p);
      expect(synced.status, JSON.stringify(synced.body)).toBe(409);
      const result = (synced.body.results as Array<{ branch: string; outcome: string; conflictedPaths?: string[] }>).find((r) => r.branch === '~primary~main' || r.branch === 'main');
      expect(result).toMatchObject({ outcome: 'conflict', conflictedPaths: [REPO_PATH] });
      expect(events).toContain('git-sync-failed');
      expect(await conflictDrafts(p)).toEqual([]);
      expect(await requests(p)).toEqual([]);
      const state = await copyState(s);
      expect(state).toEqual({ head: local, status: '', ahead: 1 });
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a conflict with nothing local (an edit in the working copy the pull cannot put back): nothing is made, and the conflict is reported as before',
    async () => {
      const s = await pageCommitted();
      const { p } = s;
      const events = syncEvents(p);
      // An edit that is not committed: the pull's autostash cannot put it back on the host's commit.
      await writeFile(join(s.work, REPO_PATH), CLASH);
      await pushFromElsewhere(p, { [REPO_PATH]: THEIRS });

      const synced = await sync(p);
      expect(synced.status, JSON.stringify(synced.body)).toBe(409);
      const result = (synced.body.results as Array<{ branch: string; outcome: string }>).find((r) => r.branch === '~primary~main' || r.branch === 'main');
      console.log('[case 2 nothing local]', JSON.stringify({ result, events, stash: await s.git('stash', 'list') }));
      expect(await conflictDrafts(p)).toEqual([]);
      expect(await requests(p)).toEqual([]);
      expect(result?.outcome).toBe('conflict');
      expect(events).toContain('git-sync-failed');
    },
    PG_TEST_TIMEOUT,
  );
});
