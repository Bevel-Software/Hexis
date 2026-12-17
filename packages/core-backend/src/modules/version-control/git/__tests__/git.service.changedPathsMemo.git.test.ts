import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { WorkspaceService } from '../../../workspace/index.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';
import { WorkspaceMutex } from '../../../kb-fs/index.js';

/**
 * Every git process the service starts, by argv, so a test can say what a
 * change-request read is allowed to cost. The fixture's own git runs through
 * `execFile` and is not logged.
 */
const { spawnLog } = vi.hoisted(() => ({ spawnLog: [] as string[][] }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = ((file: string, args: string[], options: unknown) => {
    // In a checkout git is started under the checkout's flock: `flock -s <git dir>/. git …`.
    if (file === 'git') spawnLog.push(args ?? []);
    else if (file === 'flock') spawnLog.push(args.slice(args.indexOf('git') + 1));
    return (actual.spawn as unknown as (...a: unknown[]) => unknown)(file, args, options);
  }) as unknown as typeof actual.spawn;
  return { ...actual, spawn };
});

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 't@x.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 't@x.com',
    },
  });
}

const spawnsOf = (subcommand: string) => spawnLog.filter((argv) => argv.includes(subcommand)).length;

/**
 * What a change request's changed paths cost: the tips come from the ref
 * files and the diff is read from git ONCE per pair of commits. A listing
 * that nothing has moved under asks git for nothing; a push moves a tip,
 * and that request alone is diffed again.
 */
describe('a change request is diffed once per pair of commits', () => {
  let root: string;
  let upstream: string;
  let repo: string;
  let other: string;
  let svc: GitService;
  let fresh: () => GitService;
  let mutex: WorkspaceMutex;
  const workspaceId = 'ws-main';
  const secondWorkspaceId = 'ws-two';

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-changed-memo-'));
    upstream = path.join(root, 'upstream.git');
    await runGit(root, ['init', '--bare', '-b', 'main', upstream]);
    const seed = path.join(root, '.seed');
    await fs.mkdir(seed);
    await runGit(seed, ['init', '-b', 'main']);
    await runGit(seed, ['remote', 'add', 'origin', upstream]);
    await fs.writeFile(path.join(seed, 'base.md'), 'base\n');
    await runGit(seed, ['add', '-A']);
    await runGit(seed, ['commit', '-m', 'init']);
    await runGit(seed, ['checkout', '-b', 'feature']);
    await fs.writeFile(path.join(seed, 'one.md'), 'one\n');
    await runGit(seed, ['add', '-A']);
    await runGit(seed, ['commit', '-m', 'one']);
    await runGit(seed, ['push', 'origin', 'main', 'feature']);
    const workspaceDir = path.join(root, workspaceId);
    repo = path.join(workspaceDir, 'knowledge-base');
    await fs.mkdir(workspaceDir, { recursive: true });
    await runGit(root, ['clone', upstream, repo]);
    other = path.join(root, 'other');
    await runGit(root, ['clone', upstream, other]);
    // A second workspace of the same knowledge base, with its own reservation.
    const secondDir = path.join(root, secondWorkspaceId);
    await fs.mkdir(secondDir, { recursive: true });
    await runGit(root, ['clone', upstream, path.join(secondDir, 'knowledge-base')]);
    const workspace = {
      getWorkspacePath: async (id: string) => {
        if (id === workspaceId) return workspaceDir;
        if (id === secondWorkspaceId) return secondDir;
        throw new Error(`unexpected workspace ${id}`);
      },
    } as unknown as WorkspaceService;
    mutex = new WorkspaceMutex();
    fresh = () =>
      new GitService(
        workspace,
        new VersionControlHooks(),
        testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } }),
        mutex,
      );
    svc = fresh();
    spawnLog.length = 0;
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('reads the tips from the ref files, diffs once, and asks git nothing the second time', async () => {
    const first = await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false });
    expect(first.paths).toEqual(['one.md']);
    expect(first.pairs).toEqual([{ path: 'one.md' }]);
    expect(spawnsOf('diff')).toBe(1);
    expect(spawnsOf('rev-parse')).toBe(0);

    spawnLog.length = 0;
    const second = await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false });
    expect(second).toEqual(first);
    expect(spawnLog).toEqual([]);

    // The access-check flavour reads the same pair: the memo answers it too.
    spawnLog.length = 0;
    expect(await svc.changedPathsForPr(workspaceId, 'main', 'feature', { fetch: false, forAccessCheck: true })).toEqual(['one.md']);
    expect(spawnLog).toEqual([]);
  });

  it('diffs again, once, when a push moves a tip', async () => {
    await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false });
    // Someone else pushes to feature; the workspace fetches as a listing's
    // whole-clone refresh does, which rewrites the ref file.
    await runGit(other, ['checkout', 'feature']);
    await fs.writeFile(path.join(other, 'two.md'), 'two\n');
    await runGit(other, ['add', '-A']);
    await runGit(other, ['commit', '-m', 'two']);
    await runGit(other, ['push', 'origin', 'feature']);
    await runGit(repo, ['fetch', 'origin']);

    spawnLog.length = 0;
    const after = await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false });
    expect(after.paths.sort()).toEqual(['one.md', 'two.md']);
    expect(spawnsOf('diff')).toBe(1);
    expect(spawnsOf('rev-parse')).toBe(0);

    spawnLog.length = 0;
    expect(await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false })).toEqual(after);
    expect(spawnLog).toEqual([]);
  });

  it('shares one diff between concurrent reads of a pair nobody has seen, even from two workspaces', async () => {
    // Two workspaces take two reservations, so nothing serialises the two
    // reads but the in-flight diff itself: both answer, one `diff` runs.
    const [a, b] = await Promise.all([
      svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false }),
      svc.changedPathsAndPairsForPr(secondWorkspaceId, 'main', 'feature', { fetch: false }),
    ]);
    expect(a).toEqual(b);
    expect(a.paths).toEqual(['one.md']);
    expect(spawnsOf('diff')).toBe(1);
  });

  it('reads many requests with two processes after the target moves, each as it would be read on its own', async () => {
    const branch = async (name: string, change: () => Promise<void>) => {
      await runGit(other, ['checkout', '-B', name, 'origin/main']);
      await change();
      await runGit(other, ['add', '-A']);
      await runGit(other, ['commit', '--allow-empty', '-m', name]);
      await runGit(other, ['push', 'origin', name]);
    };
    await branch('renames', async () => fs.rename(path.join(other, 'base.md'), path.join(other, 'moved.md')));
    await branch('empty', async () => {});
    await branch('odd-names', async () => {
      await fs.writeFile(path.join(other, 'two words ü.md'), 'x\n');
      // Named like a commit, where a commit's id could stand.
      await fs.writeFile(path.join(other, 'a'.repeat(40)), 'y\n');
    });
    await runGit(other, ['checkout', '--orphan', 'unrelated']);
    await runGit(other, ['commit', '-m', 'unrelated']);
    await runGit(other, ['push', 'origin', 'unrelated']);
    await runGit(other, ['checkout', '-f', 'main']);
    await fs.writeFile(path.join(other, 'landed.md'), 'landed\n');
    await runGit(other, ['add', '-A']);
    await runGit(other, ['commit', '-m', 'main moves']);
    await runGit(other, ['push', 'origin', 'main']);
    await runGit(repo, ['fetch', 'origin']);

    const heads = ['feature', 'renames', 'empty', 'odd-names'];
    const request = (headBranch: string) => ({ baseBranch: 'main', headBranch });
    spawnLog.length = 0;
    // One with no shared history and one this clone does not hold are left out, not in the way.
    await svc.readChangedPathsTogether(workspaceId, [...heads.slice(0, 2), 'unrelated', 'nowhere', ...heads.slice(2)].map(request));
    expect(spawnsOf('diff')).toBe(0);
    // The fork points of all of them in one call; the branch not held here is looked up by name besides.
    expect(spawnLog.filter((argv) => argv.includes('rev-parse') && argv.some((arg) => arg.includes('...'))).length).toBe(1);
    expect(spawnsOf('merge-base')).toBe(0);
    expect(spawnsOf('diff-tree')).toBe(1);

    spawnLog.length = 0;
    const together = await Promise.all(heads.map((h) => svc.changedPathsAndPairsForPr(workspaceId, 'main', h, { fetch: false })));
    expect(spawnLog).toEqual([]);
    expect(together.map((t) => [...t.paths].sort())).toEqual([
      ['one.md'],
      ['moved.md'],
      [],
      ['a'.repeat(40), 'two words ü.md'],
    ]);
    expect(together[1]!.pairs).toEqual([{ path: 'moved.md', previousPath: 'base.md' }]);

    // A service that has read nothing yet reads each on its own: the same answers.
    const alone = await Promise.all(heads.map((h) => fresh().changedPathsAndPairsForPr(workspaceId, 'main', h, { fetch: false })));
    expect(alone).toEqual(together);

    // Read again with nothing moved, git is not asked.
    spawnLog.length = 0;
    await svc.readChangedPathsTogether(workspaceId, heads.map(request));
    expect(spawnLog).toEqual([]);
  });

  it('lists and opens a request, and an applied one, while a merge holds the workspace', async () => {
    await runGit(other, ['merge', '--no-ff', '-m', 'one (#7)', 'origin/feature']);
    await fs.writeFile(path.join(other, 'later.md'), 'later\n');
    await runGit(other, ['add', '-A']);
    await runGit(other, ['commit', '-m', 'later']);
    await runGit(other, ['push', 'origin', 'HEAD:refs/heads/next']);
    await runGit(repo, ['fetch', 'origin']);
    const sha = async (rev: string) => (await execFileAsync('git', ['rev-parse', rev], { cwd: repo })).stdout.trim();
    const baseSha = await sha('origin/main');
    const headSha = await sha('origin/feature');
    const applied = { mergeSha: await sha('origin/next~1'), number: 7 };

    let release!: () => void;
    const held = mutex.run(workspaceId, () => new Promise<void>((resolve) => (release = resolve)));
    try {
      // The list's reads.
      const got = await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'feature', { fetch: false });
      expect(got.paths).toEqual(['one.md']);
      expect(await svc.changedPathsForPr(workspaceId, 'main', 'feature', { fetch: false })).toEqual(['one.md']);
      // An open request's page.
      expect(await svc.resolvePrShas(workspaceId, 'main', 'feature', { fetch: false })).toEqual({ baseSha, headSha });
      const files = await svc.changedFilesForPr(workspaceId, 'main', 'feature', { at: { baseSha, headSha } });
      expect(files.map((f) => f.path)).toEqual(['one.md']);
      expect(files[0]!.patch).toContain('+one');
      expect(await svc.forkPointForPr(workspaceId, { baseSha, headSha })).toEqual({ mergeBaseSha: baseSha, behind: false });
      expect(await svc.pathsChangedBetween(workspaceId, baseSha, headSha)).toEqual(['one.md']);
      expect(await svc.readFileAtForkPoint(workspaceId, 'main', baseSha, 'knowledge-base/base.md')).toBe('base\n');
      // An applied one's.
      expect(await svc.appliedChangeShas(workspaceId, applied)).toEqual({ baseSha, headSha });
      expect((await svc.changedFilesOfAppliedChange(workspaceId, applied)).map((f) => f.path)).toEqual(['one.md']);
      expect((await svc.changedPathsAndPairsOfAppliedChange(workspaceId, applied)).paths).toEqual(['one.md']);
    } finally {
      release();
      await held;
    }
  });

  it('still asks git about a branch the ref files do not hold, and answers as before', async () => {
    // A branch this clone has never fetched: the files say missing for both
    // of its names, which is rev-parse's answer too — and `fetch: false`
    // then turns into the per-request fetch the caller was promised.
    await runGit(other, ['checkout', '-b', 'later']);
    await fs.writeFile(path.join(other, 'three.md'), 'three\n');
    await runGit(other, ['add', '-A']);
    await runGit(other, ['commit', '-m', 'three']);
    await runGit(other, ['push', 'origin', 'later']);

    spawnLog.length = 0;
    const got = await svc.changedPathsAndPairsForPr(workspaceId, 'main', 'later', { fetch: false });
    expect(got.paths).toEqual(['three.md']);
    expect(spawnsOf('fetch')).toBe(1);
    expect(spawnsOf('diff')).toBe(1);
  });
});
