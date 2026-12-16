import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ApproveChangeRequestFilesInput,
  ChangeRequestDetail,
  ChangeRequestUpdateResult,
  FileApprovalState,
} from '@bevel-software/platform-shared';
import {
  createCoreServices,
  createCoreServer,
  stopCore,
  defaultKbTemplateDir,
  defaultStarterPacksDir,
  type TenantConfig,
} from '../../../index.js';
import { prFileApprovals } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, scratchDatabaseUrl, dropScratchDatabases } from '../../../__tests__/pg-scratch.js';

/**
 * An approval survives a commit the SERVER puts on the draft, when that
 * commit left the approved file alone (hx-approval-survives-the-update-apply-makes).
 *
 * The whole server over HTTP, a real git repository and a scratch Postgres.
 * The server moves a draft's head itself in two places, and both are here:
 * the roles.yaml restore Apply makes, and an update from the target.
 *
 * The first test is the failure production showed four times on 2026-11-24:
 * a draft cut before the target's roles.yaml last changed was approved, and
 * Apply answered "need to re-approve" seconds later.
 */
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
}, PG_TEST_TIMEOUT);
afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

const run = promisify(execFile);
const SHARED = 'KnowledgeBase/Shared.md';
const SHARED_TEXT = ['# Shared', '', 'first line', '', 'middle', '', 'last line', ''].join('\n');

async function startPlatform() {
  const root = await mkdtemp(join(tmpdir(), 'approval-head-move-'));
  stops.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const seed = join(root, 'seed');
  await cp(defaultKbTemplateDir(), seed, { recursive: true });
  await writeFile(join(seed, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
  await writeFile(join(seed, SHARED), SHARED_TEXT);
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];
  await run('git', ['init', '-q', '-b', 'main'], { cwd: seed });
  await run('git', ['add', '.'], { cwd: seed });
  await run('git', [...identity, 'commit', '-qm', 'Seed test knowledge base'], { cwd: seed });
  // Bare, so a commit can be pushed to `main` from outside the server: the
  // target moving under a waiting draft.
  const repository = join(root, 'repository.git');
  await run('git', ['clone', '-q', '--bare', seed, repository]);

  let edits = 0;
  const editBranch = async (branch: string, edit: (clone: string) => Promise<void>) => {
    const clone = join(root, `edit-${edits++}`);
    await run('git', ['clone', '-q', '--branch', branch, repository, clone]);
    await edit(clone);
    await run('git', ['push', '-q', 'origin', branch], { cwd: clone });
  };
  /** Change one file on `main` behind the server's back, as another writer would. */
  const changeOnMain = (path: string, change: (file: string) => Promise<void>) =>
    editBranch('main', async (clone) => {
      await change(join(clone, path));
      await run('git', [...identity, 'commit', '-qam', `Change ${path} on main`], { cwd: clone });
    });
  const onBranch = async (branch: string, args: string[]) =>
    (await run('git', [...args.slice(0, 1), ...args.slice(1).map((a) => a.replace('<branch>', branch))], { cwd: repository })).stdout;

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config: TenantConfig = {
    port, databaseUrl: await scratchDatabaseUrl('hexis_approval_move'), dbSchema: 'public', nodeEnv: 'test',
    tenantId: 'bevel', externalApiKeyPrefix: 'bevel_', internalTokenPrefix: 'bevel-internal_',
    uploadTokenPrefix: 'bevel-upload_', mcpOAuthTokenPrefix: 'bevel-mcp_',
    workspacesRoot: join(root, 'workspaces'), backupsRoot: join(root, 'backups'),
    agentUploadsRoot: join(root, 'uploads'), docExtractCacheRoot: join(root, 'extracts'),
    jwtSecret: 'approval-move-test-secret', adminEmail: 'admin@example.com', adminPassword: 'test-password',
    oidcIssuerUrl: '', oidcClientId: '', oidcClientSecret: '', oidcScopes: 'openid', oidcProviderLabel: 'SSO',
    kbRepoUrl: repository, kbDirName: 'knowledge-base', gitUsername: '', gitToken: '',
    kbTemplateDir: defaultKbTemplateDir(), starterPacksDir: defaultStarterPacksDir(),
    updateCheckEnabled: false, loginPasswordEnabled: true, allowedEmailDomains: [],
    secretsEncKey: randomBytes(32).toString('base64'), internalTokenSecret: 'approval-move-internal-secret',
    embedSharedSecret: '', trustProxy: '', gitTimeoutMs: 30_000,
    publicBackendUrl: baseUrl, publicFrontendUrl: baseUrl, configuredPublicFrontendUrl: baseUrl,
    settingsEnv: { KB_REPO_URL: repository, DEFAULT_BRANCH: 'main', PROTECTED_BRANCHES: 'main' },
  };
  const core = await createCoreServices(config, { mirrorSharedBindings: false });
  stops.push(() => stopCore(core));
  const app = await createCoreServer(core, {}, { boot: false });
  server.on('request', app);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  expect(login.status).toBe(200);
  const { token, user } = (await login.json()) as { token: string; user: { id: string } };
  const { plaintext: key } = await core.externalApiKeyService.mint(user.id, 'approval-move-test');

  const send = async <T>(bearer: string, method: string, url: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${url} answered ${res.status}: ${text.slice(0, 400)}`);
    return (text ? JSON.parse(text) : {}) as T;
  };
  /** A platform tool, called the way an agent calls it. */
  const tool = (name: string, body: unknown) => send<unknown>(key, 'POST', `/agent/tools/${name}`, body);

  /** A draft cut from `main` now, holding `files`, with a change request open on it. */
  const openRequest = async (draft: string, files: Record<string, string>) => {
    await tool('create_branch', { branch: 'main', name: draft });
    for (const [path, content] of Object.entries(files)) {
      await tool('write_file', { branch: draft, path, content, mode: path === SHARED ? 'overwrite' : 'create' });
    }
    // A new draft has no checkout: a write is a save held in the database,
    // made a commit and published by the bundler, and at once when a request
    // is opened on the draft. Every file must then be on the published draft,
    // or the request would be read and approved against a draft that does not
    // hold them yet.
    const opened = await send<{ number: number }>(token, 'POST', '/workflow/change-requests', {
      sourceBranch: draft, targetBranch: 'main', title: `Request on ${draft}`,
    });
    const published = async (path: string) =>
      run('git', ['show', `${draft}:${path}`], { cwd: repository }).then((r) => r.stdout, () => null);
    for (const [path, content] of Object.entries(files)) {
      expect(await published(path), `${path} published on ${draft} once the request was opened`).toBe(content);
    }
    return opened.number;
  };
  const detail = (number: number) =>
    send<ChangeRequestDetail>(token, 'GET', `/workflow/change-requests/${number}/detail?fresh=1`);
  /** Approve every file the gate binds, as the person pressing Approve on each. */
  const approveAll = async (number: number) => {
    for (const a of (await detail(number)).approvals) {
      if (a.inMergeGate && !a.isApproved) {
        await send(token, 'POST', `/workflow/change-requests/${number}/files/approve`, { path: a.path });
      }
    }
  };
  /** Press Apply and wait for its outcome: the request applied, or the refusal recorded on it. */
  const apply = async (number: number): Promise<ChangeRequestDetail> => {
    const pressed = Date.now();
    await send(token, 'POST', `/workflow/change-requests/${number}/merge`, {});
    for (;;) {
      const now = await detail(number);
      const refusedAt = now.lastApplyFailure ? Date.parse(now.lastApplyFailure.at) : 0;
      if (now.state !== 'open' || refusedAt >= pressed) return now;
      if (Date.now() - pressed > 60_000) throw new Error('Apply reported no outcome in 60 seconds');
      await new Promise((r) => setTimeout(r, 250));
    }
  };
  const approvalOf = (d: ChangeRequestDetail, path: string) => {
    const a = d.approvals.find((x) => x.path === path);
    if (!a) throw new Error(`${path} is not a file of the request: ${d.approvals.map((x) => x.path).join(', ')}`);
    return { approved: a.isApproved, entries: a.approvedBy.map((e) => (e.isStale ? 'out of date' : 'current')) };
  };
  return { core, token, send, openRequest, detail, approveAll, apply, approvalOf, changeOnMain, onBranch, editBranch, seed, identity, repository };
}

const addRole = (file: string) => appendFile(file, '  Sales:\n    - sam@example.com\n');

describe.skipIf(!PG_ADMIN_URL)('an approval survives a commit the server puts on the draft', () => {
  it('Apply goes through in one go on a draft cut before roles.yaml changed on the target', async () => {
    const p = await startPlatform();
    const number = await p.openRequest('ada/note', { 'KnowledgeBase/Note.md': '# Note\n\nA new page.\n' });
    await p.changeOnMain('roles.yaml', addRole);

    await p.approveAll(number);
    const approved = await p.detail(number);
    expect(p.approvalOf(approved, 'KnowledgeBase/Note.md')).toEqual({ approved: true, entries: ['current'] });

    const applied = await p.apply(number);
    expect(applied.lastApplyFailure ?? null).toBeNull();
    expect(applied.state).toBe('merged');

    // The case is the one meant: Apply did put its restore commit on the
    // draft, so the approval was given on a head that then moved. The draft
    // is retired once applied; its commits are on the target.
    const landed = await p.onBranch('main', ['log', '--format=%s', '-6', '<branch>']);
    expect(landed).toContain('Preserve official roles.yaml');
    // And the target has the page, with the roles.yaml it had: the restore
    // still does its job.
    const onMain = await p.onBranch('main', ['show', '<branch>:roles.yaml']);
    expect(onMain).toContain('sam@example.com');
    expect(await p.onBranch('main', ['show', '<branch>:KnowledgeBase/Note.md'])).toContain('A new page.');
  }, PG_TEST_TIMEOUT);

  it('an update from the target keeps the approval of the file it left alone and not of the file it changed', async () => {
    const p = await startPlatform();
    const number = await p.openRequest('ada/two-files', {
      [SHARED]: SHARED_TEXT.replace('first line', 'first line, as the draft has it'),
      'KnowledgeBase/Alone.md': '# Alone\n\nOnly the draft has this page.\n',
    });
    // The target changes the far end of the file the draft also changes: the
    // merge is clean and it rewrites that file on the draft.
    await p.changeOnMain(SHARED, async (file) =>
      writeFile(file, (await readFile(file, 'utf-8')).replace('last line', 'last line, as the target has it')),
    );
    await p.approveAll(number);
    const before = await p.detail(number);
    expect(p.approvalOf(before, SHARED).approved).toBe(true);
    expect(p.approvalOf(before, 'KnowledgeBase/Alone.md').approved).toBe(true);

    const updated = await p.send<ChangeRequestUpdateResult>(
      p.token, 'POST', `/workflow/change-requests/${number}/update-from-target`,
    );

    expect(updated.headSha).not.toBe(before.headSha);
    expect(updated.updatedPaths).toEqual([SHARED]);
    expect(updated).not.toHaveProperty('approvalCarryNotice');
    expect(p.approvalOf(updated, 'KnowledgeBase/Alone.md')).toEqual({ approved: true, entries: ['out of date', 'current'] });
    expect(p.approvalOf(updated, SHARED)).toEqual({ approved: false, entries: ['out of date'] });

    // So Apply still waits on the file that changed, in the gate's own words.
    const refused = await p.apply(number);
    expect(refused.state).toBe('open');
    expect(refused.lastApplyFailure?.reason).toMatch(/need to re-approve KnowledgeBase\/Shared\.md/);
    expect(refused.lastApplyFailure?.reason).not.toMatch(/Alone\.md/);
  }, PG_TEST_TIMEOUT);

  it('a carry that fails is said in words, and the next Apply carries and applies with no second approval', async () => {
    const p = await startPlatform();
    const number = await p.openRequest('ada/slow-day', { 'KnowledgeBase/Note.md': '# Note\n\nA new page.\n' });
    await p.changeOnMain('roles.yaml', addRole);
    await p.approveAll(number);

    // The copy of the approvals fails once, as it does when the approval lock
    // cannot be had in time on a slow server.
    const review = p.core.changeRequestReviewService;
    const carry = review.carryApprovalsForward.bind(review);
    let failures = 0;
    review.carryApprovalsForward = async (...args) => {
      if (failures++ === 0) throw new Error('could not take the approval lock in time');
      return carry(...args);
    };

    const refused = await p.apply(number);
    expect(refused.state).toBe('open');
    expect(refused.lastApplyFailure?.reason).toMatch(/could not yet carry the approvals/);
    expect(refused.lastApplyFailure?.reason).toMatch(/Applying again tries once more to carry over/);
    expect(refused.lastApplyFailure?.reason).not.toMatch(/no file needs approving/i);
    // The file the gate waits on is named, by path alone: no approver's name or address.
    expect(refused.lastApplyFailure?.reason).toMatch(/Approval is still awaited on KnowledgeBase\/Note\.md;/);
    expect(refused.lastApplyFailure?.reason).not.toMatch(/@|re-approve/);
    // The read above already tried the carry again, and it worked.
    expect(p.approvalOf(refused, 'KnowledgeBase/Note.md')).toEqual({ approved: true, entries: ['out of date', 'current'] });

    // Nobody approves anything. Apply again.
    const applied = await p.apply(number);
    expect(applied.state).toBe('merged');
  }, PG_TEST_TIMEOUT);
});


describe.skipIf(!PG_ADMIN_URL)('POST /workflow/change-requests/:number/files/approve batch', () => {
  const draft = 'ada/batch';
  const paths = ['KnowledgeBase/One.md', 'KnowledgeBase/Two.md'];
  type Platform = Awaited<ReturnType<typeof startPlatform>>;

  function approve(p: Platform, number: number, body: unknown) {
    return p.send<{ approvals: FileApprovalState[] }>(p.token, 'POST', `/workflow/change-requests/${number}/files/approve`, body);
  }

  function batch(seen: ChangeRequestDetail): ApproveChangeRequestFilesInput {
    return { paths, headSha: seen.headSha, baseSha: seen.baseSha };
  }

  async function makeBatch() {
    const p = await startPlatform();
    const number = await p.openRequest(draft, Object.fromEntries(paths.map((path) => [path, '# New page\n'])));
    return { p, number, seen: await p.detail(number) };
  }

  it('approves every path, emits an event per path, and treats repeats as one approval per path', async () => {
    const { p, number, seen } = await makeBatch();
    const detail = vi.spyOn(p.core.versionControlService, 'getChangeRequestDetail');
    const refs = vi.spyOn(p.core.gitService, 'resolvePrShas');
    const emit = vi.spyOn(p.core.eventBus, 'emit');
    const writes = vi.spyOn(p.core.db, 'transaction');
    const states = vi.spyOn(p.core.changeRequestReviewService, 'getApprovalStates');

    const result = await approve(p, number, { ...batch(seen), paths: [...paths, paths[0]] });
    expect(result.approvals.map((a) => [a.path, a.isApproved])).toEqual(paths.map((path) => [path, true]));
    expect(detail).toHaveBeenCalledTimes(1);
    expect(refs.mock.calls.map((args) => args[3])).toEqual([undefined, { strict: true }]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(states).toHaveBeenCalledTimes(2);
    expect(states.mock.invocationCallOrder[0]).toBeLessThan(writes.mock.invocationCallOrder[0]);
    expect(states.mock.invocationCallOrder[1]).toBeGreaterThan(writes.mock.invocationCallOrder[0]);
    expect(emit.mock.calls.map(([event]) => event).filter((event) => event.kind === 'approval-changed'))
      .toEqual(paths.map((path) => expect.objectContaining({ path, change: 'added' })));

    await approve(p, number, batch(seen));
    const rows = await p.core.db.select().from(prFileApprovals);
    expect(rows.map((row) => [row.path, row.headSha]).sort()).toEqual(paths.map((path) => [path, seen.headSha]));
  }, PG_TEST_TIMEOUT);

  it('requires both seen SHAs and rejects paths outside the diff or approval rules', async () => {
    const { p, number, seen } = await makeBatch();
    const invalid = [
      { paths }, { ...batch(seen), headSha: undefined }, { ...batch(seen), baseSha: undefined },
      { ...batch(seen), paths: [] }, { ...batch(seen), paths: Array(501).fill(paths[0]) },
    ];
    for (const body of invalid) await expect(approve(p, number, body)).rejects.toThrow('answered 400');
    await expect(approve(p, number, { ...batch(seen), paths: [paths[0], SHARED] })).rejects.toThrow('answered 404');

    const canWrite = p.core.accessControl.canWriteAtRef.bind(p.core.accessControl);
    const check = vi.spyOn(p.core.accessControl, 'canWriteAtRef').mockImplementation((...args) =>
      args[1] === seen.baseSha ? Promise.resolve(args[3] === paths[0]) : canWrite(...args),
    );
    await expect(approve(p, number, batch(seen))).rejects.toThrow('answered 403');
    expect(check.mock.calls.filter((args) => args[1] === seen.baseSha).map((args) => args[3])).toEqual(paths);
    expect(await p.core.db.select().from(prFileApprovals)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it.each(['before the request', 'during the checks'])('returns 409 without rows when the source moves %s', async (when) => {
    const { p, number, seen } = await makeBatch();
    const move = () => p.editBranch(draft, async (clone) => {
      await appendFile(join(clone, paths[0]), '\nRevised page.\n');
      await run('git', [...p.identity, 'commit', '-qam', 'Revise the first file'], { cwd: clone });
    });
    if (when === 'before the request') {
      await move();
    } else {
      const canWrite = p.core.accessControl.canWriteAtRef.bind(p.core.accessControl);
      vi.spyOn(p.core.accessControl, 'canWriteAtRef').mockImplementation(async (...args) => {
        if (args[1] === seen.baseSha && args[3] === paths[0]) await move();
        return canWrite(...args);
      });
    }

    await expect(approve(p, number, batch(seen))).rejects.toThrow('answered 409');
    expect((await p.detail(number)).headSha).not.toBe(seen.headSha);
    expect(await p.core.db.select().from(prFileApprovals)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it.each(['before', 'after'])('handles a target merge that adds a file to the diff %s the final check', async (when) => {
    const p = await startPlatform();
    const removed = 'KnowledgeBase/Removed.md';
    await writeFile(join(p.seed, removed), '# File on the shared commit\n');
    await run('git', ['add', '--', removed], { cwd: p.seed });
    await run('git', [...p.identity, 'commit', '-qm', 'Add a file on a shared commit'], { cwd: p.seed });
    await run('git', ['push', '-q', p.repository, 'HEAD:refs/heads/shared'], { cwd: p.seed });
    await run('git', ['rm', '--', removed], { cwd: p.seed });
    await Promise.all(paths.map((path) => writeFile(join(p.seed, path), '# New page\n')));
    await run('git', ['add', '--', ...paths], { cwd: p.seed });
    await run('git', [...p.identity, 'commit', '-qm', 'Replace the file'], { cwd: p.seed });
    await run('git', ['push', '-q', p.repository, `HEAD:refs/heads/${draft}`], { cwd: p.seed });
    const { number } = await p.send<{ number: number }>(p.token, 'POST', '/workflow/change-requests', {
      sourceBranch: draft, targetBranch: 'main', title: 'Replace the file',
    });
    const seen = await p.detail(number);
    expect(seen.files.map((file) => file.path)).toEqual(paths);

    const moveTarget = () => p.editBranch('main', async (clone) => {
      await run('git', ['fetch', '-q', 'origin', 'shared'], { cwd: clone });
      await run('git', [...p.identity, 'merge', '-q', '--no-ff', 'FETCH_HEAD'], { cwd: clone });
    });
    const refusal = when === 'after' ? (await p.apply(number)).lastApplyFailure : null;
    if (when === 'before') {
      const canWrite = p.core.accessControl.canWriteAtRef.bind(p.core.accessControl);
      vi.spyOn(p.core.accessControl, 'canWriteAtRef').mockImplementation(async (...args) => {
        if (args[1] === seen.baseSha && args[3] === paths[0]) await moveTarget();
        return canWrite(...args);
      });
      await expect(approve(p, number, batch(seen))).rejects.toThrow('answered 409');
      expect(await p.core.db.select().from(prFileApprovals)).toEqual([]);
    } else {
      expect(refusal?.reason).toMatch(/Waiting on approval/);
      const transaction = p.core.db.transaction.bind(p.core.db);
      vi.spyOn(p.core.db, 'transaction').mockImplementationOnce(async (...args) => {
        await moveTarget();
        return transaction(...args);
      });
      const result = await approve(p, number, batch(seen));
      expect(result.approvals.map((a) => [a.path, a.isApproved])).toEqual(paths.map((path) => [path, true]));
    }

    const current = await p.detail(number);
    expect(current.headSha).toBe(seen.headSha);
    expect(current.baseSha).not.toBe(seen.baseSha);
    expect(current.files).toContainEqual(expect.objectContaining({ path: removed, status: 'removed' }));
    expect(current.lastApplyFailure).toEqual(refusal);
    await expect(approve(p, number, batch(seen))).rejects.toThrow('answered 409');
    const rows = await p.core.db.select().from(prFileApprovals);
    expect(rows.map((row) => [row.path, row.headSha]).sort()).toEqual(
      when === 'before' ? [] : paths.map((path) => [path, seen.headSha]),
    );
  }, PG_TEST_TIMEOUT);

  it('does not use a branch named after the seen target commit to approve', async () => {
    const { p, number } = await makeBatch();
    await p.editBranch('main', async (clone) => {
      await run('git', ['rm', '--', 'roles.yaml'], { cwd: clone });
      await run('git', [...p.identity, 'commit', '-qm', 'Remove roles from the target'], { cwd: clone });
      const { stdout } = await run('git', ['rev-parse', 'HEAD'], { cwd: clone });
      await run('git', ['push', '-q', 'origin', `HEAD^:refs/heads/${stdout.trim()}`], { cwd: clone });
    });
    const workspaceId = 'main';
    await p.core.workspaceService.ensureRemotesFetched(workspaceId, { force: true, strict: true });
    const seen = await p.detail(number);
    expect(await p.core.accessControl.canWriteAtRef(workspaceId, seen.baseSha, 'admin@example.com', paths[0])).toBe(true);

    await expect(approve(p, number, batch(seen))).rejects.toThrow('answered 422');
    expect(await p.core.db.select().from(prFileApprovals)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('writes no rows when the final fetch fails even with matching cached refs', async () => {
    const { p, number, seen } = await makeBatch();
    const git = p.core.gitRunner.run.bind(p.core.gitRunner);
    let prFetches = 0;
    vi.spyOn(p.core.gitRunner, 'run').mockImplementation(async (dir, args, opts) => {
      if (args.includes('fetch') && args.includes(`+refs/heads/${draft}:refs/remotes/origin/${draft}`) && ++prFetches === 2) {
        throw new Error('test: refresh failed');
      }
      return git(dir, args, opts);
    });

    await expect(approve(p, number, batch(seen))).rejects.toThrow('answered 500');
    expect(prFetches).toBe(2);
    expect(await p.core.db.select().from(prFileApprovals)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('checks two text files whose combined blobs exceed the Git output limit', async () => {
    const p = await startPlatform();
    const body = 'a'.repeat(33 * 1024 * 1024);
    await Promise.all(paths.map((path) => writeFile(join(p.seed, path), `# ${path}\n\n${body}\n`)));
    await run('git', ['add', '--', ...paths], { cwd: p.seed });
    await run('git', [...p.identity, 'commit', '-qm', 'Add two large text files'], { cwd: p.seed });
    await run('git', ['push', '-q', p.repository, `HEAD:refs/heads/${draft}`], { cwd: p.seed });
    const seen = await p.send<ChangeRequestDetail>(p.token, 'POST', '/workflow/change-requests', {
      sourceBranch: draft, targetBranch: 'main', title: 'Large files',
    });

    const { approvals } = await approve(p, seen.number, batch(seen));
    expect(approvals.map((a) => [a.path, a.isApproved, a.approvedBy.length])).toEqual(paths.map((path) => [path, true, 1]));
  }, PG_TEST_TIMEOUT);
});
