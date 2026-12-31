import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../../index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../../__tests__/pg-scratch.js';
import { repositoryDirFor } from '../kb-repository.js';
import { seedExistingDeployment } from '../../../__tests__/existing-deployment.js';

/**
 * A person's saves through the app (the editor, the file explorer, an upload)
 * to a draft with no checkout are saves held in the database, as an agent's
 * are: no checkout is made for them, each is the person's, the draft is read
 * with them at once, and the bundler makes them commits authored by that
 * person.
 *
 * The whole server over HTTP, a real git repository and a scratch Postgres.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);

/** The commit `ref` names in the remote, or null when the remote has no such ref. Only git's own "no such ref" (exit 1) is null: any other failure fails the test. */
async function remoteRef(repository: string, ref: string): Promise<string | null> {
  try {
    return (await run('git', gitArgsWithBranchNames('primary', ['rev-parse', '--verify', '--quiet', ref]), { cwd: repository })).stdout.trim();
  } catch (err) {
    if ((err as { code?: unknown }).code === 1) return null;
    throw err;
  }
}
const KB = 'knowledge-base';

/**
 * `spaces`: the first spaces are made and read, as a start makes them (the
 * startup phase itself is not run). Every file is in a space, so an agent's
 * file tool needs them; the app's own file routes do not.
 */
async function startPlatform(opts: { mirror?: boolean; spaces?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'app-saves-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  // The draft mirror is on by its setting. An hour between its own passes: the test makes each pass itself.
  const mirrorBefore = process.env.KB_DRAFT_MIRROR_INTERVAL_MS;
  if (opts.mirror) process.env.KB_DRAFT_MIRROR_INTERVAL_MS = '3600000';
  else delete process.env.KB_DRAFT_MIRROR_INTERVAL_MS;
  stops.push(async () => {
    if (mirrorBefore === undefined) delete process.env.KB_DRAFT_MIRROR_INTERVAL_MS;
    else process.env.KB_DRAFT_MIRROR_INTERVAL_MS = mirrorBefore;
  });
  const seed = join(root, 'seed');
  await seedExistingDeployment(seed);
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await writeFile(join(seed, 'KnowledgeBase/Guide.md'), '# Guide\n\nAs committed.\n');
  await writeFile(join(seed, 'KnowledgeBase/Old.md'), '# Old\n');
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', gitArgsWithBranchNames('primary', ['init', '-q', '-b', 'main']), { cwd: seed });
  await run('git', gitArgsWithBranchNames('primary', ['add', '.']), { cwd: seed });
  await run('git', gitArgsWithBranchNames('primary', [...identity, 'commit', '-qm', 'Seed test knowledge base']), { cwd: seed });
  const repository = join(root, 'repository.git');
  await run('git', gitArgsWithBranchNames('primary', ['clone', '-q', '--bare', seed, repository]));

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const workspacesRoot = join(root, 'workspaces');
  const config: TenantConfig = {
    port, databaseUrl: await scratchDatabaseUrl('hexis_app_saves'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot, backupsRoot: join(root, 'backups'),
     agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'app-saves-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: KB, gitUsername: '', gitToken: '',
    starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'app-saves-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  const app = await createCoreServer(core, {}, { boot: false });
  // What the boot (skipped here) does first: the first repository is cloned,
  // so a plain branch name finds its repository.
  await core.workspaceService.getOrCreateForBranch(core.kb.landingBranch);
  if (opts.spaces) await core.spaces.start();
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'app-saves-test');

  /** The app's request, as the signed-in person; answers the status and the body. */
  const call = async (method: string, url: string, body?: unknown, raw?: Buffer) => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(raw ? {} : { 'Content-Type': 'application/json' }) },
      ...(raw ? { body: new Uint8Array(raw) } : body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  };
  const ok = async (method: string, url: string, body?: unknown, raw?: Buffer) => {
    const res = await call(method, url, body, raw);
    if (res.status >= 300) throw new Error(`${method} ${url} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 400)}`);
    return res.body;
  };
  const tool = async (name: string, body: unknown) => {
    const res = await fetch(`${baseUrl}/api/agent/tools/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${name} answered ${res.status}: ${(await res.text()).slice(0, 400)}`);
    return res.json();
  };
  /** Whether any checkout of `draft` is on disk. */
  const checkedOut = async (draft: string) => {
    const names = await readdir(workspacesRoot).catch(() => [] as string[]);
    return names.some((name) => decodeURIComponent(name) === primaryBranch(draft) || name === primaryWorkspaceId(draft));
  };
  /** `path` on the published draft, or null when it is not there. */
  const published = (draft: string, path: string) =>
    run('git', gitArgsWithBranchNames('primary', ['show', `${draft}:${path}`]), { cwd: repository }).then((r) => r.stdout, () => null);
  /**
   * Someone else's commit on the default branch: pushed to the remote, then
   * taken in by the default branch's checkout. `bySync`: taken in by a sync,
   * as a deployment takes in a push made past it; the nodes then follow the
   * default branch (a plain pull does not move them), and a new page is given its id.
   */
  const mainMovesOn = async (files: Record<string, string>, takeIn: { bySync?: boolean } = {}) => {
    // What the server committed to main itself (the access.md of a space, a page's id) is taken in first.
    if (opts.spaces) await run('git', gitArgsWithBranchNames('primary', [...identity, 'pull', '-q', '--rebase', repository, 'main']), { cwd: seed });
    for (const [path, content] of Object.entries(files)) await writeFile(join(seed, path), content);
    await run('git', gitArgsWithBranchNames('primary', ['add', '.']), { cwd: seed });
    await run('git', gitArgsWithBranchNames('primary', [...identity, 'commit', '-qm', 'News on main']), { cwd: seed });
    // The server pushes commits of its own to main at any moment (a new page's
    // id, a moment after it lands): a push that raced one is taken in and made again.
    for (let attempt = 1; ; attempt++) {
      try {
        await run('git', gitArgsWithBranchNames('primary', ['push', '-q', repository, 'HEAD:main']), { cwd: seed });
        break;
      } catch (err) {
        const stderr = String((err as { stderr?: unknown }).stderr ?? '');
        if (attempt >= 10 || !/fetch first|non-fast-forward|cannot lock ref|failed to update ref/.test(stderr)) throw err;
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
        await run('git', gitArgsWithBranchNames('primary', [...identity, 'pull', '-q', '--rebase', repository, 'main']), { cwd: seed });
      }
    }
    if (takeIn.bySync) await core.kbSyncService.sync({ branches: [primaryBranch('main')], by: 'test' });
    else await core.gitService.pull(primaryWorkspaceId('main'));
    return (await run('git', gitArgsWithBranchNames('primary', ['rev-parse', 'HEAD']), { cwd: seed })).stdout.trim();
  };
  /** Someone pushes a commit to `branch` on the remote, past the server. */
  const pushedElsewhere = async (branch: string, files: Record<string, string>) => {
    const clone = join(root, `elsewhere-${Math.random().toString(36).slice(2)}`);
    await run('git', gitArgsWithBranchNames('primary', ['clone', '-q', '--branch', branch, repository, clone]));
    for (const [path, content] of Object.entries(files)) await writeFile(join(clone, path), content);
    await run('git', gitArgsWithBranchNames('primary', ['add', '.']), { cwd: clone });
    await run('git', gitArgsWithBranchNames('primary', [...identity, 'commit', '-qm', 'Pushed elsewhere']), { cwd: clone });
    await run('git', gitArgsWithBranchNames('primary', ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]), { cwd: clone });
    return (await run('git', gitArgsWithBranchNames('primary', ['rev-parse', 'HEAD']), { cwd: clone })).stdout.trim();
  };
  /** The server's own repository, which every branch is read from. */
  const shared = repositoryDirFor(workspacesRoot, KB, config.backupsRoot);
  /** Upload as the app does, a `.zip` kept as a file: `request_file_upload`, every part, `apply_file_upload`. */
  const upload = async (branch: string, path: string, bytes: Buffer) => {
    const issued = (await tool('request_file_upload', { branch, path, size: bytes.byteLength, mode: 'overwrite', unzip: false })) as { token: string; partBytes: number; uploadUrl: string };
    const page = (await (await fetch(`${issued.uploadUrl}?from=1&count=1000`)).json()) as { parts: Array<{ part: number; bytes: number; url: string }> };
    for (const part of page.parts) {
      const at = (part.part - 1) * issued.partBytes;
      const sent = await fetch(part.url, { method: 'PUT', body: new Uint8Array(bytes.subarray(at, at + part.bytes)) });
      if (!sent.ok) throw new Error(`part ${part.part} answered ${sent.status}`);
    }
    return tool('apply_file_upload', { token: issued.token });
  };
  return { call, ok, tool, upload, checkedOut, published, repository, core, mainMovesOn, pushedElsewhere, shared };
}

const git = (repository: string, ...args: string[]) =>
  run('git', gitArgsWithBranchNames('primary', args), { cwd: repository }).then((r) => r.stdout.trim());

/** Waits until the default branch has given each of `paths` an id (its commit as the platform). */
const givenIds = async (repository: string, paths: string[]) => {
  for (const path of paths) {
    await vi.waitFor(async () => expect(await git(repository, 'show', `main:${path}`)).toMatch(/^---\nid: /), { timeout: 20_000, interval: 100 });
  }
};

describe.skipIf(!PG_ADMIN_URL)("a person's saves through the app to a draft with no checkout", () => {
  it(
    'are saves of that person, read at once, made with no checkout, and committed as theirs by the bundle',
    async () => {
      const p = await startPlatform();
      const draft = 'admin/app-saves';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const read = async (path: string) => {
        const res = await p.call('GET', file(path));
        return res.status === 200 ? (res.body.content as string) : null;
      };
      expect(await p.checkedOut(draft)).toBe(false);

      // The editor's save: a new file, then an edit of a committed one.
      await p.ok('PUT', file('KnowledgeBase/New.md'), { content: '# New\n' });
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nEdited.\n', ifMatch: '# Guide\n\nAs committed.\n' });
      expect(await read('KnowledgeBase/New.md')).toBe('# New\n');
      expect(await read('KnowledgeBase/Guide.md')).toBe('# Guide\n\nEdited.\n');
      // A stale save is refused, and changes nothing.
      const stale = await p.call('PUT', file('KnowledgeBase/Guide.md'), { content: 'lost', ifMatch: '# Guide\n\nAs committed.\n' });
      expect(stale.status).toBe(409);
      expect(await read('KnowledgeBase/Guide.md')).toBe('# Guide\n\nEdited.\n');
      // An exclusive create over a file there is refused.
      expect((await p.call('PUT', file('KnowledgeBase/New.md'), { content: 'again', ifAbsent: true })).status).toBe(409);

      // A folder, a file in it, a rename, a delete. (An upload takes the agent's three steps: `agent-uploads.test.ts`.)
      await p.ok('POST', `/workspace/${ws}/directory`, { path: `${KB}/KnowledgeBase/Folder` });
      await p.ok('PUT', file('KnowledgeBase/Folder/pic.bin'), { content: 'pic' });
      await p.ok('PATCH', `/workspace/${ws}/file`, { oldPath: `${KB}/KnowledgeBase/Old.md`, newPath: `${KB}/KnowledgeBase/Renamed.md` });
      expect(await read('KnowledgeBase/Old.md')).toBeNull();
      expect(await read('KnowledgeBase/Renamed.md')).toBe('# Old\n');
      // Deleting the last file of a folder keeps the folder.
      await p.ok('DELETE', `${file('KnowledgeBase/Folder/pic.bin')}`);
      const listing = await p.ok('GET', `/workspace/${ws}/files?path=${encodeURIComponent(`${KB}/KnowledgeBase`)}`);
      expect(JSON.stringify(listing)).toContain('Folder');

      // The editor's lock: taken on Edit, saves under it, the minute's
      // checkpoint (nothing to commit: the bundler commits), released on Save.
      const locked = { branch: draft, path: `${KB}/KnowledgeBase/Edited.md` };
      expect((await p.ok('POST', `/workspace/${ws}/workflow/locks`, locked)).acquired).toBe(true);
      await p.ok('PUT', file('KnowledgeBase/Edited.md'), { content: '# Edited in the editor\n' });
      expect((await p.ok('POST', `/workspace/${ws}/workflow/locks/checkpoint`, locked)).change).toBeNull();
      await p.ok('DELETE', `/workspace/${ws}/workflow/locks`, locked);
      expect(await read('KnowledgeBase/Edited.md')).toBe('# Edited in the editor\n');

      // None of it made a checkout and none of it is a commit yet: the saves
      // wait in the change queue, and the bundler commits them.
      expect(await p.checkedOut(draft)).toBe(false);
      expect(await p.core.changeQueue.pendingCount(primaryWorkspaceId(draft))).toBeGreaterThan(0);
      expect(await p.published(draft, 'KnowledgeBase/New.md')).toBeNull();
      expect(await p.published(draft, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nAs committed.\n');

      // Opening a request bundles the saves: commits on the draft, authored by the person.
      await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'App saves' });
      expect(await p.published(draft, 'KnowledgeBase/New.md')).toBe('# New\n');
      expect(await p.published(draft, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nEdited.\n');
      expect(await p.published(draft, 'KnowledgeBase/Edited.md')).toBe('# Edited in the editor\n');
      expect(await p.published(draft, 'KnowledgeBase/Renamed.md')).toBe('# Old\n');
      expect(await p.published(draft, 'KnowledgeBase/Old.md')).toBeNull();
      expect(await p.published(draft, 'KnowledgeBase/Folder/.gitkeep')).toBe('');
      expect(await p.published(draft, 'KnowledgeBase/Folder/pic.bin')).toBeNull();
      const authors = (await run('git', gitArgsWithBranchNames('primary', ['log', '--format=%ae', `main..${draft}`]), { cwd: p.repository })).stdout.trim().split('\n');
      expect(authors.length).toBeGreaterThan(0);
      expect(new Set(authors)).toEqual(new Set(['admin@example.com']));
      // Being proposed made no checkout of the draft, and put no commit on it but the person's own saves.
      expect(await p.checkedOut(draft)).toBe(false);
      expect((await run('git', gitArgsWithBranchNames('primary', ['log', '--format=%s', `main..${draft}`]), { cwd: p.repository })).stdout).not.toContain('Refresh');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "is read over the default branch as it stands now, and a save that removes the default branch's new file is kept by the bundle",
    async () => {
      const p = await startPlatform();
      const draft = 'admin/floating';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const read = async (path: string) => {
        const res = await p.call('GET', file(path));
        return res.status === 200 ? (res.body.content as string) : null;
      };
      // The draft's own work: one file changed, one added.
      await p.ok('PUT', file('KnowledgeBase/Old.md'), { content: '# Old, by the draft\n' });
      await p.ok('PUT', file('KnowledgeBase/Mine.md'), { content: '# Mine\n' });

      // The agent is told which writes are not in a commit yet.
      const status = (branch: string) => p.tool('branch_status', { branch }) as Promise<{ uncommittedPaths: string[] }>;
      expect((await status(draft)).uncommittedPaths.sort()).toEqual(['KnowledgeBase/Mine.md', 'KnowledgeBase/Old.md']);

      // The default branch moves on after the draft left it.
      const news = await p.mainMovesOn({
        'KnowledgeBase/Guide.md': '# Guide\n\nAs main has it today.\n',
        'KnowledgeBase/News.md': '# News\n',
      });

      // The draft reads the default branch's news in the files it did not change, and its own in those it did.
      expect(await read('KnowledgeBase/Guide.md')).toBe('# Guide\n\nAs main has it today.\n');
      expect(await read('KnowledgeBase/News.md')).toBe('# News\n');
      expect(await read('KnowledgeBase/Old.md')).toBe('# Old, by the draft\n');
      expect(await read('KnowledgeBase/Mine.md')).toBe('# Mine\n');
      // (An agent's read of the same is in the test after this one: this
      // deployment never started its spaces, and every agent path is in a space.)

      // An edit of the default branch's version of today, checked against it, and the removal of its new file.
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nEdited in the draft.\n', ifMatch: '# Guide\n\nAs main has it today.\n' });
      await p.ok('DELETE', file('KnowledgeBase/News.md'));
      expect(await read('KnowledgeBase/News.md')).toBeNull();

      // A bundle (a new draft branched from this one bundles it first): the
      // removal is kept, because the default branch was merged in before it.
      const child = (await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/floating-child' })) as { name: string };
      // Bundled: nothing of the draft waits in the change queue any more.
      expect(await p.core.changeQueue.pendingCount(primaryWorkspaceId(draft))).toBe(0);
      expect((await status(draft)).uncommittedPaths).toEqual([]);
      expect(await read('KnowledgeBase/News.md')).toBeNull();
      expect(await read('KnowledgeBase/Guide.md')).toBe('# Guide\n\nEdited in the draft.\n');
      expect(await read('KnowledgeBase/Old.md')).toBe('# Old, by the draft\n');
      expect(await p.published(draft, 'KnowledgeBase/News.md')).toBeNull();
      expect(await p.published(draft, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nEdited in the draft.\n');
      expect(await p.published(child.name, 'KnowledgeBase/News.md')).toBeNull();
      // The draft now holds the default branch's commit: it was merged in, not copied.
      await run('git', gitArgsWithBranchNames('primary', ['merge-base', '--is-ancestor', news, draft]), { cwd: p.repository });
      // The default branch itself is untouched, and neither draft has a checkout.
      expect((await run('git', gitArgsWithBranchNames('primary', ['show', 'main:KnowledgeBase/News.md']), { cwd: p.repository })).stdout).toBe('# News\n');
      expect(await p.checkedOut(draft)).toBe(false);
      expect(await p.checkedOut(child.name)).toBe(false);
    },
    PG_TEST_TIMEOUT,
  );

  // PINNED: with the first spaces started, the draft's removal of the
  // default branch's new file is lost by the bundle: the draft reads the file
  // again (`'# News\n'`) where the same steps with no spaces read nothing.
  it(
    'with the spaces started: an agent reads the default branch\'s news on the draft, and the removal of it is kept by the bundle',
    async () => {
      const p = await startPlatform({ spaces: true });
      const draft = 'admin/floating-spaces';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const read = async (path: string) => {
        const res = await p.call('GET', file(path));
        return res.status === 200 ? (res.body.content as string) : null;
      };
      await p.ok('PUT', file('KnowledgeBase/Old.md'), { content: '# Old, by the draft\n' });
      await p.mainMovesOn({ 'KnowledgeBase/Guide.md': '# Guide\n\nAs main has it today.\n', 'KnowledgeBase/News.md': '# News\n' });
      expect(await read('KnowledgeBase/News.md')).toBe('# News\n');
      // The agent reads it too, by its path in the space `KnowledgeBase`.
      expect(((await p.tool('read_file', { branch: draft, path: 'KnowledgeBase/News.md' })) as { content: string }).content).toBe('# News\n');
      await p.ok('DELETE', file('KnowledgeBase/News.md'));
      expect(await read('KnowledgeBase/News.md')).toBeNull();
      await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/floating-spaces-child' });
      expect(await read('KnowledgeBase/News.md')).toBeNull();
    },
    PG_TEST_TIMEOUT,
  );

  /**
   * The routes a removal of the default branch's new file takes, with the
   * spaces started (the server gives each new page an id on the default
   * branch, a moment after it lands). Each is told apart by what the draft's
   * history holds after the bundle.
   */
  describe('with the spaces started, the removal of a file only the default branch has', () => {
    /** Someone else's commit on the default branch, taken in by a sync: its new pages are then given their ids. */
    const mainMovesOn = (p: Awaited<ReturnType<typeof startPlatform>>, files: Record<string, string>) => p.mainMovesOn(files, { bySync: true });
    /** The commits of the draft (not of the default branch) whose change removes `path`. */
    const removals = async (repository: string, draft: string, path: string) =>
      (await git(repository, 'log', '--format=%H', '--diff-filter=D', `main..${draft}`, '--', path)).split('\n').filter(Boolean);
    const setUp = async (draft: string) => {
      const p = await startPlatform({ spaces: true });
      // The ids the start gave the seeded pages are on the remote before anyone else pushes to main.
      await givenIds(p.repository, ['KnowledgeBase/Guide.md', 'KnowledgeBase/Old.md']);
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const read = async (path: string) => {
        const res = await p.call('GET', file(path));
        return res.status === 200 ? (res.body.content as string) : null;
      };
      const uncommitted = async () => ((await p.tool('branch_status', { branch: draft })) as { uncommittedPaths: string[] }).uncommittedPaths.sort();
      return { p, ws, file, read, uncommitted };
    };

    it(
      '(a) the default branch changed the file after the draft read it: the removal lands over a merge of the default branch',
      async () => {
        const draft = 'admin/removal-merged';
        const { p, ws, file, read, uncommitted } = await setUp(draft);
        // The draft's own work, in a file the default branch never touches.
        await p.ok('PUT', file('KnowledgeBase/Mine.md'), { content: '# Mine\n' });
        await mainMovesOn(p, { 'KnowledgeBase/News.md': '# News\n' });
        // The draft reads the new page before the server gives it an id, and removes it.
        const seen = await read('KnowledgeBase/News.md');
        expect(seen).toBe('# News\n');
        await p.ok('DELETE', file('KnowledgeBase/News.md'));
        expect(await read('KnowledgeBase/News.md')).toBeNull();
        // Then the default branch changes it: the id the server gives it (which
        // can land before the removal reads the file), and an edit after the
        // removal, so the version the removal was made over is surely not main's.
        await givenIds(p.repository, ['KnowledgeBase/News.md']);
        const stamped = await git(p.repository, 'show', 'main:KnowledgeBase/News.md');
        await p.mainMovesOn({ 'KnowledgeBase/News.md': `${stamped}\n\nMore by main.\n` });
        expect(await read('KnowledgeBase/News.md')).toBeNull();

        await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/removal-merged-child' });
        expect(await uncommitted()).toEqual([]);
        expect(await read('KnowledgeBase/News.md')).toBeNull();
        expect(await read('KnowledgeBase/Mine.md')).toBe('# Mine\n');
        expect(await p.published(draft, 'KnowledgeBase/News.md')).toBeNull();
        // Over a merge: the draft holds the default branch's commits, and one of its own removes the file.
        await git(p.repository, 'merge-base', '--is-ancestor', 'main', draft);
        expect(Number(await git(p.repository, 'rev-list', '--merges', '--count', `main..${draft}`))).toBeGreaterThan(0);
        expect(await removals(p.repository, draft, 'KnowledgeBase/News.md')).toHaveLength(1);
        // The default branch itself keeps the file.
        expect(await git(p.repository, 'show', 'main:KnowledgeBase/News.md')).toContain('# News');
      },
      PG_TEST_TIMEOUT,
    );

    it(
      '(b) the merge conflicts and a branch is made from the draft: the removal stays a save, and the bundle after the conflict is settled lands it',
      async () => {
        const draft = 'admin/removal-held';
        const { p, ws, file, read, uncommitted } = await setUp(draft);
        // The draft edits a file the default branch also changes: the two cannot be merged.
        await p.ok('PUT', file('KnowledgeBase/Old.md'), { content: '# Old, by the draft\n' });
        await mainMovesOn(p, { 'KnowledgeBase/Old.md': '# Old, by main\n', 'KnowledgeBase/News.md': '# News\n' });
        await givenIds(p.repository, ['KnowledgeBase/Old.md', 'KnowledgeBase/News.md']);
        expect(await read('KnowledgeBase/News.md')).toMatch(/^---\nid: .*\n---\n# News\n$/);
        await p.ok('DELETE', file('KnowledgeBase/News.md'));

        // Every save is to become a commit (a branch is made from the draft): the merge conflicts.
        await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/removal-held-child' });
        await expect(git(p.repository, 'merge-tree', '--write-tree', 'main', draft)).rejects.toThrow();
        // The edit is a commit; the removal is still a save, and the draft reads nothing there.
        expect(await p.published(draft, 'KnowledgeBase/Old.md')).toBe('# Old, by the draft\n');
        expect(await uncommitted()).toEqual(['KnowledgeBase/News.md']);
        expect(await read('KnowledgeBase/News.md')).toBeNull();
        expect(await removals(p.repository, draft, 'KnowledgeBase/News.md')).toEqual([]);

        // The person settles the conflict: the draft takes the default branch's text of the file.
        const mains = `${await git(p.repository, 'show', 'main:KnowledgeBase/Old.md')}\n`;
        await p.ok('PUT', file('KnowledgeBase/Old.md'), { content: mains });
        await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/removal-held-child-2' });
        expect(await uncommitted()).toEqual([]);
        expect(await read('KnowledgeBase/News.md')).toBeNull();
        expect(await p.published(draft, 'KnowledgeBase/News.md')).toBeNull();
        await git(p.repository, 'merge-base', '--is-ancestor', 'main', draft);
        expect(await removals(p.repository, draft, 'KnowledgeBase/News.md')).toHaveLength(1);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      '(c) an edit under the same conflict follows the old rule: committed as it is, and the file follows the default branch',
      async () => {
        const draft = 'admin/edit-follows-main';
        const { p, ws, file, read, uncommitted } = await setUp(draft);
        await p.ok('PUT', file('KnowledgeBase/Old.md'), { content: '# Old, by the draft\n' });
        const before = await read('KnowledgeBase/Guide.md');
        await mainMovesOn(p, { 'KnowledgeBase/Old.md': '# Old, by main\n', 'KnowledgeBase/Guide.md': '# Guide\n\nBy main.\n' });
        await givenIds(p.repository, ['KnowledgeBase/Old.md', 'KnowledgeBase/Guide.md']);
        // The person puts the guide back to what it was before the default branch changed it, checked against main's version.
        const mains = await read('KnowledgeBase/Guide.md');
        expect(mains).toMatch(/By main\.\n$/);
        await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: before, ifMatch: mains });
        expect(await read('KnowledgeBase/Guide.md')).toBe(before);

        await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/edit-follows-main-child' });
        await expect(git(p.repository, 'merge-tree', '--write-tree', 'main', draft)).rejects.toThrow();
        // Committed as it is (nothing changes on the draft's own commits): no save is left, and the file follows the default branch.
        expect(await uncommitted()).toEqual([]);
        expect(await read('KnowledgeBase/Guide.md')).toBe(mains);
      },
      PG_TEST_TIMEOUT,
    );
  });

  it(
    "shows an agent's changes to review and not the default branch's, accepts and reverts them with no checkout, and keeps what is left to review once a checkout is made",
    async () => {
      // The agent writes `KnowledgeBase/…`: a path in the space of that name.
      const p = await startPlatform({ spaces: true });
      // The pages have their ids before anything is compared: written later, one is a change of the default branch's.
      await givenIds(p.repository, ['KnowledgeBase/Guide.md', 'KnowledgeBase/Old.md']);
      const draft = 'admin/review';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const guide = (await p.call('GET', file('KnowledgeBase/Guide.md'))).body.content;
      expect(guide).toContain('# Guide\n\nAs committed.\n');
      const pending = async () => {
        const { session } = (await p.ok('GET', `/workspace/${ws}/review`)) as { session: { changes: Array<{ path: string; kind: string }> } | null };
        return (session?.changes ?? []).map((c) => `${c.kind} ${c.path}`);
      };
      expect(await pending()).toEqual([]);

      // The agent changes a file and adds two; the person saves one of their own.
      await p.tool('write_file', { branch: draft, path: 'KnowledgeBase/Guide.md', content: '# Guide\n\nBy the agent.\n', mode: 'overwrite' });
      await p.tool('write_file', { branch: draft, path: 'KnowledgeBase/Agent.md', content: '# Agent\n' });
      await p.tool('write_file', { branch: draft, path: 'KnowledgeBase/Kept.md', content: '# Kept\n' });
      await p.ok('PUT', file('KnowledgeBase/Mine.md'), { content: '# Mine\n' });
      // The default branch moves on under the draft.
      await p.mainMovesOn({ 'KnowledgeBase/Old.md': '# Old, by main\n', 'KnowledgeBase/News.md': '# News\n' });

      // To review: what the agent did. Not the person's own save, not the default branch's news.
      expect(await pending()).toEqual([
        `added ${KB}/KnowledgeBase/Agent.md`,
        `modified ${KB}/KnowledgeBase/Guide.md`,
        `added ${KB}/KnowledgeBase/Kept.md`,
      ]);
      const diff = await p.ok('GET', `/workspace/${ws}/review/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/Guide.md`)}`);
      expect(diff).toMatchObject({ kind: 'modified', baseline: guide, current: '# Guide\n\nBy the agent.\n' });

      // Accept one: it stays as the agent wrote it, and is no longer to review.
      await p.ok('POST', `/workspace/${ws}/review/accept`, { path: `${KB}/KnowledgeBase/Agent.md` });
      expect(await pending()).toEqual([`modified ${KB}/KnowledgeBase/Guide.md`, `added ${KB}/KnowledgeBase/Kept.md`]);
      // Revert one: it is as it was before the agent, by the person's own save.
      await p.ok('POST', `/workspace/${ws}/review/reject`, { path: `${KB}/KnowledgeBase/Guide.md` });
      expect(await pending()).toEqual([`added ${KB}/KnowledgeBase/Kept.md`]);
      expect((await p.call('GET', file('KnowledgeBase/Guide.md'))).body.content).toBe(guide);
      expect((await p.call('GET', file('KnowledgeBase/Agent.md'))).body.content).toBe('# Agent\n');
      expect(await p.checkedOut(draft)).toBe(false);

      // Opening a request makes no checkout, and what was left to review still is.
      await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Review' });
      expect(await p.checkedOut(draft)).toBe(false);
      expect(await pending()).toEqual([`added ${KB}/KnowledgeBase/Kept.md`]);
      // Opening the draft outright makes no checkout (a draft has none): what was left to review still is, and nothing else became so.
      await p.core.workspaceService.getOrCreateForBranch(primaryBranch(draft));
      expect(await p.checkedOut(draft)).toBe(false);
      expect(await pending()).toEqual([`added ${KB}/KnowledgeBase/Kept.md`]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'is proposed, read as a request and applied with no checkout of it made, and refuses to be proposed while it conflicts with its target',
    async () => {
      const p = await startPlatform();
      const draft = 'admin/proposed';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy the draft.\n' });
      await p.ok('PUT', file('KnowledgeBase/Mine.md'), { content: '# Mine\n' });

      // The target changes the same line of the guide: the two cannot be merged without a person.
      await p.mainMovesOn({ 'KnowledgeBase/Guide.md': '# Guide\n\nBy main.\n', 'KnowledgeBase/News.md': '# News\n' });
      const refused = await p.call('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Conflicts' });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain('KnowledgeBase/Guide.md');
      // Asked, not merged: the draft holds its own commits and nothing of the target's, and has no checkout.
      const tipAsked = (await run('git', gitArgsWithBranchNames('primary', ['rev-parse', draft]), { cwd: p.repository })).stdout.trim();
      expect((await run('git', gitArgsWithBranchNames('primary', ['rev-list', '--merges', '--count', draft]), { cwd: p.repository })).stdout.trim()).toBe('0');
      expect(await p.checkedOut(draft)).toBe(false);

      // The author takes the target's line (a save of theirs), and proposes again.
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy main.\n' });
      const opened = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Mine' })) as { number: number };
      expect(await p.checkedOut(draft)).toBe(false);
      expect((await run('git', gitArgsWithBranchNames('primary', ['rev-parse', draft]), { cwd: p.repository })).stdout.trim()).not.toBe(tipAsked);

      // Read as a request (its files, their diffs) with no checkout of the draft.
      const detail = (await p.ok('GET', `/workflow/change-requests/${opened.number}`)) as { touchedNodePaths: string[] };
      // What the draft changed since it left its target. The guide is among them though it now reads as the
      // target has it: nothing was merged into the draft when it was proposed, so it is still compared with
      // the commit it left. Applying the request changes nothing in that file.
      expect(detail.touchedNodePaths.map((path) => path.replace(`${KB}/`, "")).sort()).toEqual(["KnowledgeBase/Guide.md", "KnowledgeBase/Mine.md"]);
      expect(await p.checkedOut(draft)).toBe(false);

      // Applied: the target has the draft's file, and the draft never had a checkout. Asked of the
      // service itself: the draft is deleted once merged, so the disk alone would not show one made and removed.
      const made = vi.spyOn(p.core.workspaceService, 'getOrCreateForBranch');
      await p.tool('merge_change_request', { number: opened.number });
      expect(made.mock.calls.map(([branch]) => branch)).not.toContain(draft);
      made.mockRestore();
      expect((await run('git', gitArgsWithBranchNames('primary', ['show', 'main:KnowledgeBase/Mine.md']), { cwd: p.repository })).stdout).toBe('# Mine\n');
      expect((await run('git', gitArgsWithBranchNames('primary', ['show', 'main:KnowledgeBase/News.md']), { cwd: p.repository })).stdout).toBe('# News\n');
      expect(await p.checkedOut(draft)).toBe(false);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'keeps both when a save was made before the default branch changed the same file: neither replaces the other',
    async () => {
      const p = await startPlatform();
      const draft = 'admin/before-main-moved';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      // The person saves the guide as the draft has it. Only then does the default branch change the same line.
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy the draft.\n' });
      await p.mainMovesOn({ 'KnowledgeBase/Guide.md': '# Guide\n\nBy main.\n' });
      // The draft reads its own save; the bundle commits it on the draft as it is.
      expect((await p.call('GET', file('KnowledgeBase/Guide.md'))).body.content).toBe('# Guide\n\nBy the draft.\n');
      await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/before-main-moved-child' });
      expect(await p.published(draft, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nBy the draft.\n');
      // The default branch's change was not merged in and written over: the two meet as a conflict.
      expect((await run('git', gitArgsWithBranchNames('primary', ['rev-list', '--merges', '--count', draft]), { cwd: p.repository })).stdout.trim()).toBe('0');
      expect((await run('git', gitArgsWithBranchNames('primary', ['show', 'main:KnowledgeBase/Guide.md']), { cwd: p.repository })).stdout).toBe('# Guide\n\nBy main.\n');
      await expect(run('git', gitArgsWithBranchNames('primary', ['merge-tree', '--write-tree', 'main', draft]), { cwd: p.repository })).rejects.toThrow();
      expect(await p.checkedOut(draft)).toBe(false);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    "is updated from its target with no checkout made: by the app's button on its request, and by the agent with a conflict it settles",
    async () => {
      const p = await startPlatform();
      const draft = 'admin/updated';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const log = async (format: string, range: string) => (await run('git', gitArgsWithBranchNames('primary', ['log', `--format=${format}`, range]), { cwd: p.repository })).stdout.trim().split('\n');
      await p.ok('PUT', file('KnowledgeBase/Mine.md'), { content: '# Mine\n' });
      const opened = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Mine' })) as { number: number };

      // The target moves on, with nothing the draft touches.
      await p.mainMovesOn({ 'KnowledgeBase/News.md': '# News\n' });
      const updated = (await p.ok('POST', `/workflow/change-requests/${opened.number}/update-from-target`)) as { headSha: string };
      // A merge of the target, as the person, published; the request is at it.
      expect(await p.published(draft, 'KnowledgeBase/News.md')).toBe('# News\n');
      expect((await log('%s|%ae', draft))[0]).toBe(`Refresh ${draft} from main|admin@example.com`);
      expect(updated.headSha).toBe((await run('git', gitArgsWithBranchNames('primary', ['rev-parse', draft]), { cwd: p.repository })).stdout.trim());
      expect(await p.checkedOut(draft)).toBe(false);
      // Nothing more to bring in: asked again, the draft stays where it is.
      const tip = updated.headSha;
      await p.ok('POST', `/workflow/change-requests/${opened.number}/update-from-target`);
      expect((await run('git', gitArgsWithBranchNames('primary', ['rev-parse', draft]), { cwd: p.repository })).stdout.trim()).toBe(tip);

      // Now the two change the same line: the app's button refuses, naming the file, and merges nothing.
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy the draft.\n' });
      await p.mainMovesOn({ 'KnowledgeBase/Guide.md': '# Guide\n\nBy main.\n' });
      const refused = await p.call('POST', `/workflow/change-requests/${opened.number}/update-from-target`);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain('KnowledgeBase/Guide.md');

      // The agent is shown both sides, and settles it.
      const conflict = (await p.tool('update_branch', { branch: draft, from: 'main' })) as {
        kind: string;
        files: Array<{ path: string; base: string | null; ours: string | null; theirs: string | null; merged: string | null }>;
      };
      expect(conflict.kind).toBe('conflicts');
      expect(conflict.files).toEqual([
        expect.objectContaining({
          path: 'KnowledgeBase/Guide.md',
          base: '# Guide\n\nAs committed.\n',
          ours: '# Guide\n\nBy the draft.\n',
          theirs: '# Guide\n\nBy main.\n',
        }),
      ]);
      expect(conflict.files[0]!.merged).toContain('<<<<<<< HEAD');
      expect(await p.checkedOut(draft)).toBe(false);
      const merged = (await p.tool('update_branch', {
        branch: draft,
        from: 'main',
        resolutions: [{ path: 'KnowledgeBase/Guide.md', content: '# Guide\n\nBy main, and by the draft.\n' }],
      })) as { kind: string; sha: string };
      expect(merged.kind).toBe('merged');
      expect(await p.published(draft, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nBy main, and by the draft.\n');
      expect((await run('git', gitArgsWithBranchNames('primary', ['rev-parse', draft]), { cwd: p.repository })).stdout.trim()).toBe(merged.sha);
      // The draft now holds the target, so it merges into it cleanly; and it never had a checkout.
      await run('git', gitArgsWithBranchNames('primary', ['merge-tree', '--write-tree', 'main', draft]), { cwd: p.repository });
      expect((await p.call('GET', file('KnowledgeBase/Guide.md'))).body.content).toBe('# Guide\n\nBy main, and by the draft.\n');
      expect(await p.checkedOut(draft)).toBe(false);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'has a file taken out of its request by a commit made with no checkout, and is applied with no checkout and no commit put on it first',
    async () => {
      const p = await startPlatform();
      const draft = 'admin/declined';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const git = async (...args: string[]) => (await run('git', gitArgsWithBranchNames('primary', args), { cwd: p.repository })).stdout.trim();
      await p.ok('PUT', file('KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy the draft.\n' });
      await p.ok('PUT', file('KnowledgeBase/Keep.md'), { content: '# Keep\n' });
      const opened = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Two files' })) as { number: number };
      const made = vi.spyOn(p.core.workspaceService, 'getOrCreateForBranch');

      // An approver declines one file: it is put back as the target has it, by a commit of theirs on the draft.
      const reverted = (await p.ok('POST', `/workflow/change-requests/${opened.number}/files/revert`, { path: 'KnowledgeBase/Guide.md' })) as {
        closed: boolean;
        remainingPaths: string[];
      };
      expect(reverted).toEqual({ closed: false, remainingPaths: ['KnowledgeBase/Keep.md'] });
      expect(await p.published(draft, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nAs committed.\n');
      expect(await git('log', '-1', '--format=%s|%ae', draft)).toBe(`Revert KnowledgeBase/Guide.md (declined in change request #${opened.number})|admin@example.com`);
      expect((await p.call('GET', file('KnowledgeBase/Guide.md'))).body.content).toBe('# Guide\n\nAs committed.\n');

      // The draft changes a file of the name the roles once had. It is a file like any other: applying
      // the request lands it, and puts no commit of its own on the draft first.
      const roles = await git('show', 'main:roles.yaml');
      await p.core.workspaceService.writeFile(ws, 'roles.yaml', `${roles}\n# changed on the draft\n`, { author: { email: 'admin@example.com', name: 'Admin' } });
      await p.tool('merge_change_request', { number: opened.number });
      expect(await git('show', 'main:roles.yaml')).toBe(`${roles}\n# changed on the draft`);
      expect(await git('show', 'main:KnowledgeBase/Keep.md')).toBe('# Keep');
      expect(await git('log', '--format=%s', 'main')).not.toContain('Preserve official roles.yaml (not editable via change request)');

      // None of it asked for a checkout of the draft.
      expect(made.mock.calls.map(([branch]) => branch)).not.toContain(draft);
      made.mockRestore();
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'has its request closed once every file of it is declined, with no checkout made to find that out',
    async () => {
      const p = await startPlatform();
      const draft = 'admin/emptied';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      await p.ok('PUT', `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/Guide.md`)}`, { content: '# Guide\n\nBy the draft.\n' });
      const opened = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'One file' })) as { number: number };
      const made = vi.spyOn(p.core.workspaceService, 'getOrCreateForBranch');

      // The only file is declined: the request proposes nothing any more, which is asked of the published tips, and it closes.
      const reverted = await p.ok('POST', `/workflow/change-requests/${opened.number}/files/revert`, { path: 'KnowledgeBase/Guide.md' });
      expect(reverted).toEqual({ closed: true, remainingPaths: [] });
      const after = (await p.ok('GET', `/workflow/change-requests/${opened.number}`)) as { state: string };
      expect(after.state).toBe('closed');
      expect(made.mock.calls.map(([branch]) => branch)).not.toContain(draft);
      made.mockRestore();
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'takes another draft in by merge_branch, in the repository: its own saves first, a conflict named, no checkout of either',
    async () => {
      const p = await startPlatform();
      const mine = 'admin/mine';
      const theirs = 'admin/theirs';
      await p.tool('create_branch', { branch: 'main', name: mine });
      await p.tool('create_branch', { branch: 'main', name: theirs });
      const file = (draft: string, path: string) => `/workspace/${primaryWorkspaceId(draft)}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const git = async (...args: string[]) => (await run('git', gitArgsWithBranchNames('primary', args), { cwd: p.repository })).stdout.trim();
      const made = vi.spyOn(p.core.workspaceService, 'getOrCreateForBranch');

      // The target holds a save of its own, not committed yet; the source brings a new file.
      await p.ok('PUT', file(mine, 'KnowledgeBase/Mine.md'), { content: '# Mine\n' });
      await p.ok('PUT', file(theirs, 'KnowledgeBase/Theirs.md'), { content: '# Theirs\n' });
      const mergeBranch = async () => ((await p.tool('merge_branch', { source: theirs, target: mine })) as { outcome: { kind: string; sha: string; conflictedPaths?: string[] } }).outcome;
      const merged = await mergeBranch();
      expect(merged.kind).toBe('merged');
      expect(await git('rev-parse', mine)).toBe(merged.sha);
      expect((await git('log', '-1', '--format=%P', mine)).split(' ')).toHaveLength(2);
      // Both are on the published draft: the target's own save was made its commit before the merge.
      expect(await p.published(mine, 'KnowledgeBase/Mine.md')).toBe('# Mine\n');
      expect(await p.published(mine, 'KnowledgeBase/Theirs.md')).toBe('# Theirs\n');
      expect((await p.call('GET', file(mine, 'KnowledgeBase/Theirs.md'))).body.content).toBe('# Theirs\n');
      // Asked again, there is nothing to merge.
      expect(await mergeBranch()).toMatchObject({ kind: 'nothing-to-merge', sha: merged.sha });

      // Both now change the same line: the conflict is named, and nothing is merged.
      await p.ok('PUT', file(mine, 'KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy mine.\n' });
      await p.ok('PUT', file(theirs, 'KnowledgeBase/Guide.md'), { content: '# Guide\n\nBy theirs.\n' });
      const conflict = await mergeBranch();
      expect(conflict).toMatchObject({ kind: 'conflicts-need-resolution', conflictedPaths: ['KnowledgeBase/Guide.md'] });
      expect(await p.published(mine, 'KnowledgeBase/Guide.md')).toBe('# Guide\n\nBy mine.\n');

      expect(made.mock.calls.map(([branch]) => branch).filter((b) => b === mine || b === theirs)).toEqual([]);
      expect(await p.checkedOut(mine)).toBe(false);
      expect(await p.checkedOut(theirs)).toBe(false);
      made.mockRestore();
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'has a deleted folder taken out of its requests by one commit on each draft, and a request left empty withdrawn, with no checkout',
    async () => {
      const p = await startPlatform();
      const some = 'admin/some';
      const all = 'admin/all';
      await p.tool('create_branch', { branch: 'main', name: some });
      await p.tool('create_branch', { branch: 'main', name: all });
      const file = (draft: string, path: string) => `/workspace/${primaryWorkspaceId(draft)}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const git = async (...args: string[]) => (await run('git', gitArgsWithBranchNames('primary', args), { cwd: p.repository })).stdout.trim();
      // One request proposes two files under the folder and one beside it; the other, one file under it and nothing else.
      await p.ok('PUT', file(some, 'KnowledgeBase/Sub/One.md'), { content: '# One\n' });
      await p.ok('PUT', file(some, 'KnowledgeBase/Sub/Two.md'), { content: '# Two\n' });
      await p.ok('PUT', file(some, 'KnowledgeBase/Beside.md'), { content: '# Beside\n' });
      await p.ok('PUT', file(all, 'KnowledgeBase/Sub/Three.md'), { content: '# Three\n' });
      const first = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(some), targetBranch: primaryBranch('main'), title: 'Some under the folder' })) as { number: number };
      const second = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(all), targetBranch: primaryBranch('main'), title: 'All under the folder' })) as { number: number };
      const made = vi.spyOn(p.core.workspaceService, 'getOrCreateForBranch');

      // Asked first, as the folder delete asks.
      const under = (await p.ok('GET', `/workflow/change-requests/under-folder?path=${encodeURIComponent('KnowledgeBase/Sub')}`)) as {
        requests: Array<{ number: number; paths: string[]; mayRemove: boolean }>;
      };
      expect(under.requests.map((r) => [r.number, [...r.paths].sort(), r.mayRemove]).sort()).toEqual([
        [first.number, ['KnowledgeBase/Sub/One.md', 'KnowledgeBase/Sub/Two.md'], true],
        [second.number, ['KnowledgeBase/Sub/Three.md'], true],
      ]);

      const removed = (await p.ok('POST', '/workflow/change-requests/under-folder/remove', { path: 'KnowledgeBase/Sub' })) as {
        results: Array<{ number: number; removedPaths: string[]; withdrawn: boolean }>;
      };
      expect(removed.results.map((r) => [r.number, [...r.removedPaths].sort(), r.withdrawn]).sort()).toEqual([
        [first.number, ['KnowledgeBase/Sub/One.md', 'KnowledgeBase/Sub/Two.md'], false],
        [second.number, ['KnowledgeBase/Sub/Three.md'], true],
      ]);
      // The first draft: both files gone by ONE commit of the person, the file beside them kept, the request open on it.
      expect(await p.published(some, 'KnowledgeBase/Sub/One.md')).toBeNull();
      expect(await p.published(some, 'KnowledgeBase/Sub/Two.md')).toBeNull();
      expect(await p.published(some, 'KnowledgeBase/Beside.md')).toBe('# Beside\n');
      expect(await git('log', '-1', '--format=%ae|%s', some)).toBe(`admin@example.com|Revert 2 files (folder deleted; removed from change request #${first.number})`);
      const still = (await p.ok('GET', `/workflow/change-requests/${first.number}`)) as { state: string; touchedNodePaths: string[] };
      expect([still.state, still.touchedNodePaths.map((x) => x.replace(`${KB}/`, ''))]).toEqual(['open', ['KnowledgeBase/Beside.md']]);
      // The second request proposed nothing else: it is withdrawn.
      expect(((await p.ok('GET', `/workflow/change-requests/${second.number}`)) as { state: string }).state).toBe('closed');

      expect(made.mock.calls.map(([branch]) => branch).filter((b) => b === some || b === all)).toEqual([]);
      expect(await p.checkedOut(some)).toBe(false);
      expect(await p.checkedOut(all)).toBe(false);
      made.mockRestore();
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'deletes a whole folder of a draft with no checkout, and keeps the folder that held it',
    async () => {
      const p = await startPlatform();
      const draft = 'admin/folder-delete';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      await p.ok('PUT', file('KnowledgeBase/Team/Notes/a.md'), { content: 'a' });
      await p.ok('PUT', file('KnowledgeBase/Team/Notes/b.md'), { content: 'b' });
      await p.ok('DELETE', file('KnowledgeBase/Team/Notes'));
      expect((await p.call('GET', file('KnowledgeBase/Team/Notes/a.md'))).status).toBe(404);
      expect(await p.checkedOut(draft)).toBe(false);
      await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Folder delete' });
      expect(await p.checkedOut(draft)).toBe(false);
      expect(await p.published(draft, 'KnowledgeBase/Team/Notes/a.md')).toBeNull();
      // The folder that held the deleted one was not asked to go.
      expect(await p.published(draft, 'KnowledgeBase/Team/.gitkeep')).toBe('');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'branches a new draft from one with no checkout and unzips into it, all with no checkout made',
    async () => {
      const p = await startPlatform({ spaces: true });
      const draft = 'admin/more-writers';
      await p.tool('create_branch', { branch: 'main', name: draft });
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      await p.ok('PUT', file('KnowledgeBase/Team/Page.md'), { content: '# Page\n' });

      // An archive uploaded and extracted: its files and its empty folder land as saves.
      const zip = new AdmZip();
      zip.addFile('inner/a.md', Buffer.from('# A\n'));
      zip.addFile('inner/deeper/b.md', Buffer.from('# B\n'));
      zip.addFile('empty/', Buffer.alloc(0));
      const zipPath = `${KB}/KnowledgeBase/Team/bundle.zip`;
      await p.upload(draft, zipPath, zip.toBuffer());
      const unzipped = await p.ok('POST', `/workspace/${ws}/unzip`, { path: zipPath });
      expect(unzipped.extracted).toEqual(expect.arrayContaining([`${KB}/KnowledgeBase/Team/inner/a.md`, `${KB}/KnowledgeBase/Team/inner/deeper/b.md`]));
      expect((await p.call('GET', file('KnowledgeBase/Team/inner/deeper/b.md'))).body.content).toBe('# B\n');

      // A new draft branched from this one, from the app: it starts from the
      // saves too (bundled first), and neither draft gets a checkout.
      const child = (await p.ok('POST', `/workspace/${ws}/workflow/branches`, { name: 'admin/child' })) as { name: string };
      expect(await p.published(child.name, 'KnowledgeBase/Team/Page.md')).toBe('# Page\n');
      expect(await p.published(child.name, 'KnowledgeBase/Team/inner/a.md')).toBe('# A\n');
      expect(await p.published(child.name, 'KnowledgeBase/Team/empty/.gitkeep')).toBe('');
      const authors = (await run('git', gitArgsWithBranchNames('primary', ['log', '--format=%ae', `main..${draft}`]), { cwd: p.repository })).stdout.trim().split('\n');
      expect(new Set(authors)).toEqual(new Set(['admin@example.com']));
      expect(await p.checkedOut(draft)).toBe(false);
      expect(await p.checkedOut(child.name)).toBe(false);
      expect(await p.core.changeQueue.pendingCount(primaryWorkspaceId(draft))).toBe(0);
    },
    PG_TEST_TIMEOUT,
  );
});

describe.skipIf(!PG_ADMIN_URL)('a draft with no checkout, mirrored to the remote after', () => {
  it(
    'is made, saved to, proposed, updated and applied with the remote told afterwards, in one push per pass',
    async () => {
      const p = await startPlatform({ mirror: true });
      const mirror = p.core.draftMirror!;
      expect(mirror).not.toBeNull();
      const draft = 'admin/mirrored';
      const ws = primaryWorkspaceId(draft);
      const file = (path: string) => `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;
      const onRemote = (ref: string) => remoteRef(p.repository, ref);
      /** The draft's tip as the server reads it. */
      const here = async () => (await run('git', gitArgsWithBranchNames('primary', ['rev-parse', `refs/remotes/origin/${draft}`]), { cwd: p.shared })).stdout.trim();

      // As a started server has it: the default branch's checkout is there (a request's files are read in whichever checkout exists).
      await p.core.workspaceService.getOrCreateForBranch(primaryBranch('main'));

      // Made here: the remote has not heard of it, and the server reads and lists it all the same.
      await p.tool('create_branch', { branch: 'main', name: draft });
      expect(await onRemote(draft)).toBeNull();
      expect(await mirror.aheadBranches()).toEqual([draft]);
      expect(((await p.tool('list_branches', {})) as { branches: Array<{ name: string }> }).branches.map((b) => b.name)).toContain(draft);

      // Saved to and proposed: the bundle lands here; nothing is pushed for it.
      await p.ok('PUT', file('KnowledgeBase/Mine.md'), { content: '# Mine\n' });
      const opened = (await p.ok('POST', '/workflow/change-requests', { sourceBranch: primaryBranch(draft), targetBranch: primaryBranch('main'), title: 'Mirrored' })) as { number: number };
      expect(await onRemote(draft)).toBeNull();
      const detail = (await p.ok('GET', `/workflow/change-requests/${opened.number}`)) as { touchedNodePaths: string[] };
      expect(detail.touchedNodePaths.map((x) => x.replace(`${KB}/`, ''))).toEqual(['KnowledgeBase/Mine.md']);
      // Reading the request fetched its two branches: the draft, ahead here, was left at its tip.
      expect((await p.call('GET', file('KnowledgeBase/Mine.md'))).body.content).toBe('# Mine\n');

      // One pass: the remote holds the draft, and nothing is ahead.
      expect((await mirror.pushDue()).pushed).toEqual([primaryBranch(draft)]);
      expect(await onRemote(draft)).toBe(await here());
      expect(await mirror.aheadBranches()).toEqual([]);

      // Someone pushes to the draft on the remote while a new save is bundled here: both are kept.
      await p.pushedElsewhere(draft, { 'KnowledgeBase/Elsewhere.md': '# Elsewhere\n' });
      await p.ok('PUT', file('KnowledgeBase/Second.md'), { content: '# Second\n' });
      await p.core.versionControlService.bundleDraft(primaryBranch(draft));
      // Read as a request while ahead: its two branches are fetched for it, and the draft is left at its tip here.
      await p.ok('GET', `/workflow/change-requests/${opened.number}`);
      expect((await p.call('GET', file('KnowledgeBase/Second.md'))).body.content).toBe('# Second\n');
      expect(await here()).not.toBe(await onRemote(draft));
      await mirror.pushDue();
      expect((await mirror.pushDue()).pushed).toEqual([primaryBranch(draft)]);
      expect(await onRemote(draft)).toBe(await here());
      expect((await p.call('GET', file('KnowledgeBase/Elsewhere.md'))).body.content).toBe('# Elsewhere\n');
      expect((await p.call('GET', file('KnowledgeBase/Second.md'))).body.content).toBe('# Second\n');
      expect(await p.published(draft, 'KnowledgeBase/Second.md')).toBe('# Second\n');

      // Updated from the target while ahead, then applied: the merge into the default branch is of the draft's newest commit.
      await p.mainMovesOn({ 'KnowledgeBase/News.md': '# News\n' });
      await p.ok('POST', `/workflow/change-requests/${opened.number}/update-from-target`);
      await p.ok('PUT', file('KnowledgeBase/Last.md'), { content: '# Last, saved just before the apply\n' });
      expect(await mirror.aheadBranches()).toEqual([draft]);
      await p.tool('merge_change_request', { number: opened.number });
      // What only the target held is still there: the update merged it in, and the apply did not drop it.
      for (const [path, content] of Object.entries({ 'KnowledgeBase/Mine.md': '# Mine', 'KnowledgeBase/Second.md': '# Second', 'KnowledgeBase/Elsewhere.md': '# Elsewhere', 'KnowledgeBase/Last.md': '# Last, saved just before the apply', 'KnowledgeBase/News.md': '# News' })) {
        expect((await run('git', gitArgsWithBranchNames('primary', ['show', `main:${path}`]), { cwd: p.repository })).stdout.trim()).toBe(content);
      }
      // The draft is retired once merged, on the remote too, and nothing is left marked.
      expect(await onRemote(draft)).toBeNull();
      expect(await mirror.aheadBranches()).toEqual([]);
      expect(await p.checkedOut(draft)).toBe(false);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'deletes a draft the remote never heard of without asking the remote to, and one it holds an older tip of',
    async () => {
      const p = await startPlatform({ mirror: true });
      const mirror = p.core.draftMirror!;
      const onRemote = (ref: string) => remoteRef(p.repository, ref);
      const file = (draft: string, path: string) => `/workspace/${primaryWorkspaceId(draft)}/file?path=${encodeURIComponent(`${KB}/${path}`)}`;

      await p.tool('create_branch', { branch: 'main', name: 'admin/never-pushed' });
      await p.tool('delete_branch', { name: 'admin/never-pushed' });
      expect(await mirror.aheadBranches()).toEqual([]);
      expect(((await p.tool('list_branches', {})) as { branches: Array<{ name: string }> }).branches.map((b) => b.name)).not.toContain('admin/never-pushed');

      await p.tool('create_branch', { branch: 'main', name: 'admin/pushed-once' });
      await mirror.pushDue();
      const first = await onRemote('admin/pushed-once');
      expect(first).not.toBeNull();
      await p.ok('PUT', file('admin/pushed-once', 'KnowledgeBase/More.md'), { content: '# More\n' });
      await p.core.versionControlService.bundleDraft(primaryBranch('admin/pushed-once'));
      expect(await onRemote('admin/pushed-once')).toBe(first);
      // The delete throws its unmerged commit away on purpose: the remote's older tip goes too.
      await p.tool('delete_branch', { name: 'admin/pushed-once', discardUnmerged: true });
      expect(await onRemote('admin/pushed-once')).toBeNull();
      expect(await mirror.aheadBranches()).toEqual([]);
    },
    PG_TEST_TIMEOUT,
  );
});

