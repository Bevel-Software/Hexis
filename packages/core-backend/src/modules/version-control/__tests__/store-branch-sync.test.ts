import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../git/node-git-runner.js';
import { DraftMirror } from '../draft-mirror.js';
import { StoreBranchSync } from '../store-branch-sync.js';

/**
 * What the remote's webhook does for the branches held with no checkout: on
 * real git, a real remote on disk, with someone pushing to it past the
 * shared repository.
 */

const execFileAsync = promisify(execFile);
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env: ENV })).stdout.toString().trim();

let root: string;
let upstream: string;
let seed: string;
let repo: string;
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

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'store-branch-sync-'));
  upstream = path.join(root, 'upstream.git');
  seed = path.join(root, 'seed');
  repo = path.join(root, 'repo.git');
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await fs.writeFile(path.join(seed, 'a.md'), 'one\ntwo\nthree\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'base']);
  await git(seed, ['push', '-q', 'origin', primaryBranch('main')]);
  for (const draft of [primaryBranch('ann/one'), primaryBranch('ann/two')]) {
    await git(seed, ['branch', draft]);
    await git(seed, ['push', '-q', 'origin', draft]);
  }
  await git(root, ['init', '-q', '--bare', repo]);
  await git(repo, ['remote', 'add', 'origin', upstream]);
  await git(repo, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
  await git(repo, ['fetch', '-q', 'origin']);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const tracking = (branch: string) => git(repo, ['rev-parse', `refs/remotes/origin/${branch}`]);

/** Someone pushes a commit to `branch` on the remote, past the shared repository. */
async function pushedElsewhere(branch: string, file: string, content: string): Promise<string> {
  await git(seed, ['fetch', '-q', 'origin']);
  await git(seed, ['checkout', '-q', '-B', branch.replace('/', '-'), `origin/${branch}`]);
  await fs.writeFile(path.join(seed, file), content);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', `elsewhere: ${file}`]);
  await git(seed, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
  return git(seed, ['rev-parse', 'HEAD']);
}

/** A commit made in the shared repository on `parent`, changing `file`. */
async function commitHere(parent: string, file: string, content: string): Promise<string> {
  const blob = await new Promise<string>((resolve, reject) => {
    const child = execFile('git', ['hash-object', '-w', '--stdin'], { cwd: repo }, (err, stdout) => (err ? reject(err) : resolve(stdout.toString().trim())));
    child.stdin!.end(content);
  });
  const env = { ...ENV, GIT_INDEX_FILE: path.join(root, `index-${Math.random().toString(36).slice(2)}`) };
  await execFileAsync('git', ['read-tree', parent], { cwd: repo, env });
  await execFileAsync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { cwd: repo, env });
  const tree = (await execFileAsync('git', ['write-tree'], { cwd: repo, env })).stdout.toString().trim();
  return (await execFileAsync('git', ['commit-tree', tree, '-p', parent, '-m', `change ${file}`], { cwd: repo, env })).stdout.toString().trim();
}

function mirrorHere(): DraftMirror {
  return new DraftMirror({ runner: new NodeGitRunner(), repoDir: repo, bot: { name: 'Bot', email: 'bot@x.io' } });
}

/** The sync over the repository's own fetch, leaving alone what the mirror says is ahead. */
function syncWith(mirror: DraftMirror | null, moved = vi.fn()) {
  const sync = new StoreBranchSync({
    runner: new NodeGitRunner(),
    repoDir: repo,
    mirror,
    moved,
    fetch: async () => {
      const exclusions = mirror ? await mirror.exclusions() : [];
      await git(repo, ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*', ...exclusions]);
      await mirror?.heal();
      return true;
    },
  });
  return { sync, moved };
}

describe('the remote sync, for branches with no checkout', () => {
  it('brings a draft someone pushed to on the remote to their commit, and tells its open pages', async () => {
    const { sync, moved } = syncWith(null);
    const before = await tracking(primaryBranch('ann/one'));
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'elsewhere.md', 'pushed on the remote\n');

    const outcomes = await sync.sync([primaryBranch('ann/one'), primaryBranch('ann/two'), 'nobody/here']);
    expect(outcomes).toEqual([
      { branch: primaryBranch('ann/one'), outcome: 'updated', from: before, to: theirs },
      { branch: primaryBranch('ann/two'), outcome: 'up-to-date', to: await tracking(primaryBranch('ann/two')) },
    ]);
    expect(await tracking(primaryBranch('ann/one'))).toBe(theirs);
    expect(moved.mock.calls).toEqual([[primaryBranch('ann/one')]]);
  });

  it('says a draft the remote no longer has is gone', async () => {
    const { sync } = syncWith(null);
    await git(seed, ['push', '-q', 'origin', '--delete', primaryBranch('ann/two')]);
    expect(await sync.sync([primaryBranch('ann/two')])).toEqual([{ branch: primaryBranch('ann/two'), outcome: 'remote-gone' }]);
  });

  it('merges what was pushed on the remote into a draft that is ahead here, and pushes the merge', async () => {
    const mirror = mirrorHere();
    const { sync, moved } = syncWith(mirror);
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\ntwo\nTHREE, here\n');
    await mirror.advance(primaryBranch('ann/one'), base, ours);
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'elsewhere.md', 'pushed on the remote\n');

    const outcomes = await sync.sync([primaryBranch('ann/one')]);
    const merge = await tracking(primaryBranch('ann/one'));
    expect(outcomes).toEqual([{ branch: primaryBranch('ann/one'), outcome: 'updated', from: ours, to: merge }]);
    expect(await git(repo, ['show', '-s', '--format=%P', merge])).toBe(`${ours} ${theirs}`);
    // Nothing of either side is lost, and the remote holds both.
    expect(await git(upstream, ['rev-parse', primaryBranch('ann/one')])).toBe(merge);
    expect(await git(upstream, ['show', 'ann/one:a.md'])).toBe('one\ntwo\nTHREE, here');
    expect(await git(upstream, ['show', 'ann/one:elsewhere.md'])).toBe('pushed on the remote');
    expect(moved.mock.calls).toEqual([[primaryBranch('ann/one')]]);
  });

  it('answers a conflict, with the files, for a draft whose two sides cannot be merged, and writes over neither', async () => {
    const mirror = mirrorHere();
    const { sync } = syncWith(mirror);
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO, here\nthree\n');
    await mirror.advance(primaryBranch('ann/one'), base, ours);
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\nTWO, on the remote\nthree\n');

    const [named] = await sync.sync([primaryBranch('ann/one')]);
    expect(named).toMatchObject({ branch: primaryBranch('ann/one'), outcome: 'conflict', conflictedPaths: ['a.md'] });
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
    expect(await git(upstream, ['rev-parse', primaryBranch('ann/one')])).toBe(theirs);
    // A sync of everything names only the drafts that need a person.
    expect(await sync.sync('all')).toEqual([expect.objectContaining({ branch: primaryBranch('ann/one'), outcome: 'conflict' })]);
  });

  it('answers an error for the branches it holds when the fetch fails, and nothing on a deployment with no shared repository', async () => {
    const unreachable = new StoreBranchSync({ runner: new NodeGitRunner(), repoDir: repo, mirror: null, fetch: async () => false });
    expect(await unreachable.sync([primaryBranch('ann/one'), 'nobody/here'])).toEqual([
      { branch: primaryBranch('ann/one'), outcome: 'error', error: expect.stringContaining('could not be fetched') },
    ]);
    const missing = new StoreBranchSync({ runner: new NodeGitRunner(), repoDir: path.join(root, 'no-such-repo'), mirror: null, fetch: async () => true });
    expect(await missing.sync([primaryBranch('ann/one')])).toEqual([]);
  });

  it('answers an error, never "not here", when the repository is there and cannot be read', async () => {
    const notARepo = path.join(root, 'not-a-repo');
    await fs.mkdir(notARepo);
    const broken = new StoreBranchSync({ runner: new NodeGitRunner(), repoDir: notARepo, mirror: null, fetch: async () => true });
    expect(await broken.sync([primaryBranch('ann/one')])).toEqual([{ branch: primaryBranch('ann/one'), outcome: 'error', error: expect.stringContaining('could not be synced') }]);
  });

  it('answers an error for a draft whose commits could not be pushed yet, not "up to date"', async () => {
    const mirror = mirrorHere();
    const { sync } = syncWith(mirror);
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\ntwo\nTHREE, here\n');
    await mirror.advance(primaryBranch('ann/one'), base, ours);
    // The remote goes away between the fetch and the push.
    const real = mirror.meetRemote.bind(mirror);
    mirror.meetRemote = async (only) => {
      await git(repo, ['remote', 'set-url', 'origin', path.join(root, 'gone.git')]);
      return real(only);
    };
    expect(await sync.sync([primaryBranch('ann/one')])).toEqual([{ branch: primaryBranch('ann/one'), outcome: 'error', error: expect.stringContaining('could not be pushed') }]);
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
  });
});
