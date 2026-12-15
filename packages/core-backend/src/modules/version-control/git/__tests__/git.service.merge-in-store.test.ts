import { primaryBranch } from '../../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../../shared/git-branch-args.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../node-git-runner.js';
import { oneDefaultBranch, newWorkspaceService } from '../../../../__tests__/workspace-service.js';
import { realGitService, realVersionControlHooks } from '../../../../__tests__/real-version-control.js';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { GitStoreObjects, type WorkspaceService } from '../../../workspace/index.js';
import { VersionControlDomainError, VersionControlValidationError } from '../../../../shared/domain-errors.js';
import type { MergeIntoBranchOutcome } from '@bevel-software/platform-shared';

/**
 * A merge into a draft with no checkout: made in the repository, it answers
 * as the same merge answers in the draft's checkout (the same conflicts,
 * described the same; the same merged tree), is published by the merge
 * itself, and makes no checkout. Real git, and each case is also run on a
 * checkout of the same history, to compare.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);
const ANN = { id: 'u1', email: 'ann@x.io', name: 'Ann' };
const allow = async (): Promise<void> => {};

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

const savedEnv: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

let base: string;
beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'git-merge-in-store-'));
});
afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

type Files = Record<string, string | Buffer | null>;

/** One knowledge base: a remote with `main` and a draft forked from it, and the services over it. */
async function world(name: string, draft: Files, main: Files) {
  const root = path.join(base, name);
  const upstream = path.join(root, 'upstream.git');
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed, { recursive: true });
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  const commit = async (branch: string, files: Files) => {
    await git(seed, ['checkout', '-q', branch]);
    for (const [rel, content] of Object.entries(files)) {
      const at = path.join(seed, rel);
      if (content === null) await fs.rm(at);
      else {
        await fs.mkdir(path.dirname(at), { recursive: true });
        await fs.writeFile(at, content);
      }
    }
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', `on ${branch}`]);
    await git(seed, ['push', '-q', 'origin', branch]);
    return (await git(seed, ['rev-parse', 'HEAD'])).trim();
  };
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n');
  await fs.writeFile(path.join(seed, 'shared.md'), 'line 1\nline 2\nline 3\n');
  await fs.writeFile(path.join(seed, 'gone.md'), 'here at first\n');
  await fs.writeFile(path.join(seed, 'other.md'), 'other\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'base']);
  await git(seed, ['push', '-q', 'origin', primaryBranch('main')]);
  await git(seed, ['branch', DRAFT]);
  const ours = await commit(DRAFT, draft);
  const theirs = Object.keys(main).length > 0 ? await commit(primaryBranch('main'), main) : (await git(seed, ['rev-parse', primaryBranch('main')])).trim();

  const workspacesRoot = path.join(root, 'workspaces');
  const repository = path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'primary', 'knowledge-base.git');
  const ws: WorkspaceService = newWorkspaceService(workspacesRoot, upstream, { kbDirName: KB_DIR, ...oneDefaultBranch(primaryBranch('main')) }, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), repository));
  const hooks = realVersionControlHooks();
  const landed: string[][] = [];
  hooks.onCommitLanded((change) => void landed.push(change.paths));
  const gitService = realGitService(ws, hooks, testKbContext({ kbDirName: KB_DIR }));
  gitService.readCheckoutlessFromStore();
  const checkout = path.join(workspacesRoot, WS, KB_DIR);
  return {
    ws, gitService, upstream, repository, seed, commit, ours, theirs, landed, checkout,
    hasCheckout: () => fs.access(checkout).then(() => true, () => false),
    /** A file of the published draft, as text; null when it is not there. */
    published: async (rel: string): Promise<string | null> => {
      // Absent is asked, not inferred from a failure: a broken ref or remote fails the test.
      const listed = (await git(upstream, ['ls-tree', '--name-only', DRAFT, '--', rel])).trim();
      return listed === '' ? null : git(upstream, ['show', `${DRAFT}:${rel}`]);
    },
    remoteTip: async () => (await git(upstream, ['rev-parse', DRAFT])).trim(),
  };
}

/** What is the same about a merge wherever it is made: not the commit ids of the merge itself. */
function shape(outcome: MergeIntoBranchOutcome) {
  if (outcome.kind !== 'conflicts') return { kind: outcome.kind };
  // The merged-in commit is named in a conflicted file's markers, and is another commit in each world.
  const files = outcome.files.map((f) => ({ ...f, merged: f.merged?.replace(/^>>>>>>> [0-9a-f]{40}$/gm, '>>>>>>> theirs') ?? null }));
  return { kind: outcome.kind, unresolved: [...outcome.unresolved].sort(), files: files.sort((a, b) => (a.path < b.path ? -1 : 1)) };
}

const DRAFT_SIDE: Files = {
  'shared.md': 'line 1\nline 2, by the draft\nline 3\n',
  'gone.md': null,
  'fresh.md': 'added by the draft\n',
  'bin.dat': Buffer.from([0, 1, 2, 111]),
  'mine.md': 'only the draft\n',
};
const MAIN_SIDE: Files = {
  'shared.md': 'line 1\nline 2, by main\nline 3\n',
  'gone.md': 'changed on main\n',
  'fresh.md': 'added by main\n',
  'bin.dat': Buffer.from([0, 1, 2, 222]),
  'other.md': 'other, changed on main\n',
};
const RESOLUTIONS = [
  { path: 'shared.md', content: 'line 1\nline 2, settled\nline 3\n' },
  { path: 'gone.md', choose: 'delete' as const },
  { path: 'fresh.md', choose: 'theirs' as const },
  { path: 'bin.dat', choose: 'ours' as const },
];

describe('a merge into a draft with no checkout', () => {
  it('describes a conflict as the checkout describes it, and moves nothing', async () => {
    const store = await world('store', DRAFT_SIDE, MAIN_SIDE);
    const onDisk = await world('disk', DRAFT_SIDE, MAIN_SIDE);
    await onDisk.ws.getOrCreateForBranch(DRAFT);

    const inStore = await store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, { subject: 's', body: 'b' });
    const inCheckout = await onDisk.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, { subject: 's', body: 'b' });

    expect(inStore.kind).toBe('conflicts');
    expect(shape(inStore)).toEqual(shape(inCheckout));
    if (inStore.kind !== 'conflicts') return;
    expect(inStore).toMatchObject({ from: primaryBranch('main'), ours: store.ours, theirs: store.theirs });
    expect(inStore.mergeBase).toBe((await git(store.seed, ['merge-base', DRAFT, primaryBranch('main')])).trim());
    const shared = inStore.files.find((f) => f.path === 'shared.md')!;
    expect(shared).toMatchObject({ base: 'line 1\nline 2\nline 3\n', ours: 'line 1\nline 2, by the draft\nline 3\n', theirs: 'line 1\nline 2, by main\nline 3\n' });
    expect(shared.merged).toBe(`line 1\n<<<<<<< HEAD\nline 2, by the draft\n=======\nline 2, by main\n>>>>>>> ${store.theirs}\nline 3\n`);
    expect(inStore.files.find((f) => f.path === 'bin.dat')!.truncated).toEqual(expect.arrayContaining(['ours', 'theirs']));

    expect(await store.remoteTip()).toBe(store.ours);
    expect(await store.hasCheckout()).toBe(false);
    expect(store.landed).toEqual([]);
  }, 180_000);

  it('lands the merge once every conflict has a resolution: the checkout\'s tree, both parents, the person, published', async () => {
    const store = await world('store', DRAFT_SIDE, MAIN_SIDE);
    const onDisk = await world('disk', DRAFT_SIDE, MAIN_SIDE);
    await onDisk.ws.getOrCreateForBranch(DRAFT);
    const merge = { subject: 'Merge main into ann/draft', body: 'Brings the latest main.', resolutions: RESOLUTIONS, authorizeResolutions: allow };

    const inStore = await store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, merge);
    const inCheckout = await onDisk.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, merge);

    expect(inStore.kind).toBe('merged');
    if (inStore.kind !== 'merged' || inCheckout.kind !== 'merged') throw new Error('not merged');
    expect([...inStore.resolvedPaths].sort()).toEqual([...inCheckout.resolvedPaths].sort());
    // The same tree, whichever place made it.
    const treeOf = (dir: string, sha: string) => git(dir, ['rev-parse', `${sha}^{tree}`]).then((t) => t.trim());
    expect(await treeOf(store.repository, inStore.sha)).toBe(await treeOf(onDisk.checkout, inCheckout.sha));
    // The commit: both parents, the person as author, the platform as committer, the words asked for.
    const said = (dir: string, sha: string) => git(dir, ['show', '-s', '--format=%an <%ae>|%cn|%s|%b', sha]).then((t) => t.trim());
    expect(await said(store.repository, inStore.sha)).toBe(await said(onDisk.checkout, inCheckout.sha));
    expect((await git(store.repository, ['show', '-s', '--format=%P', inStore.sha])).trim()).toBe(`${store.ours} ${store.theirs}`);
    // Published by the merge itself, and read at once.
    expect(await store.remoteTip()).toBe(inStore.sha);
    expect(await store.published('shared.md')).toBe('line 1\nline 2, settled\nline 3\n');
    expect(await store.published('gone.md')).toBeNull();
    expect(await store.published('fresh.md')).toBe('added by main\n');
    expect(await store.ws.readFile(WS, 'other.md')).toBe('other, changed on main\n');
    // Told once, with what the merge brought onto the draft.
    expect(store.landed.map((p) => [...p].sort())).toEqual([[`${KB_DIR}/fresh.md`, `${KB_DIR}/other.md`, `${KB_DIR}/shared.md`]]);
    expect(await store.hasCheckout()).toBe(false);
  }, 180_000);

  it('merges two sides that do not meet, answers nothing-to-merge after it, and refuses a resolution with nothing to settle', async () => {
    const store = await world('store', { 'mine.md': 'only the draft\n' }, { 'other.md': 'other, changed on main\n' });
    await expect(
      store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, { subject: 's', body: 'b', resolutions: [{ path: 'mine.md', choose: 'ours' }], authorizeResolutions: allow }),
    ).rejects.toBeInstanceOf(VersionControlValidationError);
    expect(await store.remoteTip()).toBe(store.ours);

    const merged = await store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, { subject: 's', body: 'b' });
    expect(merged).toMatchObject({ kind: 'merged', from: primaryBranch('main'), resolvedPaths: [] });
    expect(await store.published('other.md')).toBe('other, changed on main\n');
    expect(await store.published('mine.md')).toBe('only the draft\n');

    const again = await store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, { subject: 's', body: 'b' });
    expect(again).toEqual({ kind: 'nothing-to-merge', sha: await store.remoteTip(), from: primaryBranch('main') });
    expect(await store.hasCheckout()).toBe(false);
  }, 180_000);

  it('refuses a resolution for a path that is not conflicted, and asks the authorizer with the two commits before anything is made', async () => {
    const store = await world('store', DRAFT_SIDE, MAIN_SIDE);
    const asked: unknown[] = [];
    await expect(
      store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, {
        subject: 's',
        body: 'b',
        resolutions: [...RESOLUTIONS, { path: 'mine.md', choose: 'ours' }],
        authorizeResolutions: async (merge) => void asked.push(merge),
      }),
    ).rejects.toMatchObject({ payload: { kind: 'not-conflicted', paths: ['mine.md'] } });
    expect(asked).toEqual([{ ours: store.ours, theirs: store.theirs }]);
    // An authorizer that refuses, refuses the merge.
    await expect(
      store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, { subject: 's', body: 'b', resolutions: RESOLUTIONS, authorizeResolutions: async () => { throw new Error('not yours to settle'); } }),
    ).rejects.toThrow('not yours to settle');
    expect(await store.remoteTip()).toBe(store.ours);
  }, 180_000);

  it('merges nothing when the draft moved while the merge was made, and says the draft is busy', async () => {
    const store = await world('store', DRAFT_SIDE, MAIN_SIDE);
    let moved = '';
    const merge = store.gitService.mergeIntoBranch(WS, DRAFT, primaryBranch('main'), ANN, {
      subject: 's',
      body: 'b',
      resolutions: RESOLUTIONS,
      // Inside the merge, after its two commits are fixed: someone else publishes a commit on the draft.
      authorizeResolutions: async () => {
        moved = await store.commit(DRAFT, { 'late.md': 'landed meanwhile\n' });
      },
    });
    await expect(merge).rejects.toBeInstanceOf(VersionControlDomainError);
    await expect(merge).rejects.toMatchObject({ status: 409, payload: { kind: 'branch-busy', branch: DRAFT } });
    expect(await store.remoteTip()).toBe(moved);
    expect(store.landed).toEqual([]);
  }, 180_000);

  it('has files put back as another commit holds them, by one commit of the person, published; and says when the draft moved', async () => {
    const store = await world('store', { 'shared.md': 'line 1\nline 2, by the draft\nline 3\n', 'fresh.md': 'added by the draft\n', 'mine.md': 'only the draft\n' }, {});
    const base = (await git(store.seed, ['merge-base', DRAFT, primaryBranch('main')])).trim();
    expect(await store.gitService.hasNoCheckout(WS)).toBe(true);

    // One changed file back to what the target holds, and one the target does not hold removed: one commit.
    const sha = await store.gitService.restorePathsInStore(WS, base, ['shared.md', 'fresh.md'], ANN, 'Revert two files');
    expect(sha).toBe(await store.remoteTip());
    expect((await git(store.upstream, ['show', '-s', '--format=%P|%an <%ae>|%cn|%s', sha!])).trim()).toBe(`${store.ours}|Ann <ann@x.io>|Bevel Workflow|Revert two files`);
    expect(await store.published('shared.md')).toBe('line 1\nline 2\nline 3\n');
    expect(await store.published('fresh.md')).toBeNull();
    expect(await store.published('mine.md')).toBe('only the draft\n');
    expect(await store.ws.readFile(WS, 'shared.md')).toBe('line 1\nline 2\nline 3\n');
    expect(store.landed).toEqual([[`${KB_DIR}/shared.md`, `${KB_DIR}/fresh.md`]]);

    // Files that go back to DIFFERENT commits still go in one commit.
    const split = await world('split', { 'shared.md': 'line 1\nline 2, by the draft\nline 3\n', 'other.md': 'other, by the draft\n' }, { 'other.md': 'other, changed on main\n' });
    const splitBase = (await git(split.seed, ['merge-base', DRAFT, primaryBranch('main')])).trim();
    // Made as a bot here: the commit names the person behind the bot in its trailer, as a checkout's commit does.
    const asBot = { ...ANN, madeBy: { name: 'Dana', email: 'dana@x.io' } };
    const one = await split.gitService.restorePathsInStore(WS, (p) => (p === 'other.md' ? split.theirs : splitBase), ['shared.md', 'other.md'], asBot, 'Revert two files');
    expect((await git(split.upstream, ['show', '-s', '--format=%P', one!])).trim()).toBe(split.ours);
    expect((await git(split.upstream, ['show', '-s', '--format=%(trailers:key=Made-by,valueonly)', one!])).trim()).toBe('Dana <dana@x.io>');
    // A person's own commit carries none.
    expect((await git(store.upstream, ['show', '-s', '--format=%(trailers:key=Made-by,valueonly)', sha!])).trim()).toBe('');
    expect(await split.published('shared.md')).toBe('line 1\nline 2\nline 3\n');
    expect(await split.published('other.md')).toBe('other, changed on main\n');

    // Already as that commit holds them: nothing to commit, nothing published.
    expect(await store.gitService.restorePathsInStore(WS, base, ['shared.md', 'fresh.md'], ANN, 'again')).toBeNull();
    expect(await store.remoteTip()).toBe(sha);
    // A published ref names the commit as well as its id does.
    expect(await store.gitService.restorePathsInStore(WS, 'refs/remotes/origin/main', ['mine.md'], ANN, 'Drop mine')).not.toBeNull();
    expect(await store.published('mine.md')).toBeNull();
    expect(await store.hasCheckout()).toBe(false);

    // A draft that moved since it was last read here: nothing is published over the commit that came, and the caller is told.
    const busy = await world('busy', { 'shared.md': 'line 1\nline 2, by the draft\nline 3\n' }, {});
    expect(await busy.gitService.hasNoCheckout(WS)).toBe(true);
    const moved = await busy.commit(DRAFT, { 'late.md': 'landed meanwhile\n' });
    const late = busy.gitService.restorePathsInStore(WS, busy.theirs, ['shared.md'], ANN, 'Revert shared.md');
    await expect(late).rejects.toMatchObject({ status: 409, payload: { kind: 'branch-busy', branch: DRAFT } });
    expect(await busy.remoteTip()).toBe(moved);
    expect(busy.landed).toEqual([]);

    // A refusal of the host's own (a hook that declines) is not "the draft moved": it is passed on as it is.
    const guarded = await world('guarded', { 'shared.md': 'line 1\nline 2, by the draft\nline 3\n' }, {});
    await fs.mkdir(path.join(guarded.upstream, 'hooks'), { recursive: true });
    await fs.writeFile(path.join(guarded.upstream, 'hooks', 'pre-receive'), '#!/bin/sh\necho "not through this door" >&2\nexit 1\n', { mode: 0o755 });
    const declined = guarded.gitService.restorePathsInStore(WS, guarded.theirs, ['shared.md'], ANN, 'Revert shared.md');
    await expect(declined).rejects.toThrow(/hook declined|not through this door/);
    await expect(declined).rejects.not.toMatchObject({ payload: { kind: 'branch-busy' } });
    expect(await guarded.remoteTip()).toBe(guarded.ours);

    // A draft that has a checkout is changed there, never behind it.
    const onDisk = await world('disk', { 'mine.md': 'only the draft\n' }, {});
    await onDisk.ws.getOrCreateForBranch(DRAFT);
    expect(await onDisk.gitService.hasNoCheckout(WS)).toBe(false);
    await expect(onDisk.gitService.restorePathsInStore(WS, onDisk.theirs, ['mine.md'], ANN, 'x')).rejects.toThrow('has a checkout');
  }, 180_000);

  it('is asked whether it would conflict with nothing merged, and makes the auto-merge of an update for real', async () => {
    const store = await world('store', DRAFT_SIDE, MAIN_SIDE);
    expect((await store.gitService.conflictsOfMergeInStore(WS, primaryBranch('main'))).sort()).toEqual(['bin.dat', 'fresh.md', 'gone.md', 'shared.md']);
    expect(await store.remoteTip()).toBe(store.ours);
    expect(await store.gitService.mergeFromOrigin(WS, DRAFT, primaryBranch('main'), ANN)).toEqual({ kind: 'conflicts', paths: ['shared.md', 'gone.md', 'fresh.md', 'bin.dat'].sort() });
    expect(await store.remoteTip()).toBe(store.ours);

    const clean = await world('clean', { 'mine.md': 'only the draft\n' }, { 'other.md': 'other, changed on main\n' });
    expect(await clean.gitService.conflictsOfMergeInStore(WS, primaryBranch('main'))).toEqual([]);
    expect(await clean.remoteTip()).toBe(clean.ours);
    expect(await clean.gitService.mergeFromOrigin(WS, DRAFT, primaryBranch('main'), ANN)).toEqual({ kind: 'clean', alreadyUpToDate: false });
    expect(await clean.published('other.md')).toBe('other, changed on main\n');
    expect((await git(clean.upstream, ['log', '-1', '--format=%s', DRAFT])).trim()).toBe(`Refresh ${DRAFT.replace(/^~primary~/, '')} from main`);
    // Merged already: nothing to ask, nothing to make.
    expect(await clean.gitService.conflictsOfMergeInStore(WS, primaryBranch('main'))).toEqual([]);
    expect(await clean.gitService.mergeFromOrigin(WS, DRAFT, primaryBranch('main'), ANN)).toEqual({ kind: 'clean', alreadyUpToDate: true });
    expect(await clean.hasCheckout()).toBe(false);
    expect(await store.hasCheckout()).toBe(false);
  }, 180_000);
});
