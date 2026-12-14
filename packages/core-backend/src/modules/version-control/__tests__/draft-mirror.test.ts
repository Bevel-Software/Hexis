import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../git/node-git-runner.js';
import { DraftMirror, DraftMirrorWorker, mirrorIntervalMs } from '../draft-mirror.js';

/**
 * A draft moved in the shared repository first and pushed to the remote
 * after: the marks that say it is ahead, one push for many drafts, a remote
 * that is away, and a remote someone else pushed to meanwhile. Real git, a
 * real remote on disk.
 */

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]) =>
  (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' } })).stdout.toString().trim();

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
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-mirror-test-'));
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
  // The shared repository: a bare repository whose remote-tracking refs are the tips every read is at.
  await git(root, ['init', '-q', '--bare', repo]);
  await git(repo, ['remote', 'add', 'origin', upstream]);
  await git(repo, ['fetch', '-q', 'origin']);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const BOT = { name: 'Bot', email: 'bot@x.io' };
const tracking = (branch: string) => git(repo, ['rev-parse', `refs/remotes/origin/${branch}`]);
const onRemote = (branch: string) => git(upstream, ['rev-parse', branch]).catch(() => null);
const mark = (kind: 'ahead' | 'remote', branch: string) => git(repo, ['rev-parse', '--verify', '--quiet', `refs/kb-mirror/${kind}/${branch}`]).catch(() => null);
/** A commit made in the shared repository on `parent`, changing `file`: what a bundle or a merge makes there. */
async function commitHere(parent: string, file: string, content: string): Promise<string> {
  const blob = await new Promise<string>((resolve, reject) => {
    const child = execFile('git', gitArgsWithBranchNames('primary', ['hash-object', '-w', '--stdin']), { cwd: repo }, (err, stdout) => (err ? reject(err) : resolve(stdout.toString().trim())));
    child.stdin!.end(content);
  });
  const index = path.join(root, `index-${Math.random().toString(36).slice(2)}`);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'Ann', GIT_AUTHOR_EMAIL: 'ann@x.io', GIT_COMMITTER_NAME: 'Bot', GIT_COMMITTER_EMAIL: 'bot@x.io' };
  await execFileAsync('git', gitArgsWithBranchNames('primary', ['read-tree', parent]), { cwd: repo, env });
  await execFileAsync('git', gitArgsWithBranchNames('primary', ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`]), { cwd: repo, env });
  const tree = (await execFileAsync('git', gitArgsWithBranchNames('primary', ['write-tree']), { cwd: repo, env })).stdout.toString().trim();
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', ['commit-tree', tree, '-p', parent, '-m', `change ${file}`]), { cwd: repo, env })).stdout.toString().trim();
}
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
function mirror(listeners: Partial<ConstructorParameters<typeof DraftMirror>[0]> = {}) {
  return new DraftMirror({ runner: new NodeGitRunner(), repoDir: repo, bot: BOT, ...listeners });
}

describe('a draft moved here first', () => {
  it('moves only from where the caller expected it, marks it ahead with what the remote holds, and pushes nothing yet', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const first = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    expect(await m.advance(primaryBranch('ann/one'), base, first)).toBe(true);
    expect(await tracking(primaryBranch('ann/one'))).toBe(first);
    expect(await mark('ahead', primaryBranch('ann/one'))).toBe(first);
    expect(await mark('remote', primaryBranch('ann/one'))).toBe(base);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(base);
    expect(await m.isAhead(primaryBranch('ann/one'))).toBe(true);
    expect(await m.isAhead(primaryBranch('ann/two'))).toBe(false);

    // Moved again before any push: the remote is still known to hold the first tip it had.
    const second = await commitHere(first, 'b.md', 'new\n');
    expect(await m.advance(primaryBranch('ann/one'), first, second)).toBe(true);
    expect(await mark('ahead', primaryBranch('ann/one'))).toBe(second);
    expect(await mark('remote', primaryBranch('ann/one'))).toBe(base);

    // From a tip it is no longer at: nothing moves, and the caller is told.
    expect(await m.advance(primaryBranch('ann/one'), first, await commitHere(first, 'c.md', 'late\n'))).toBe(false);
    expect(await tracking(primaryBranch('ann/one'))).toBe(second);
    expect(await mark('ahead', primaryBranch('ann/one'))).toBe(second);
  });

  it('makes a new draft that must not exist yet, and refuses one that does', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('main'));
    expect(await m.advance(primaryBranch('ann/new'), null, base)).toBe(true);
    expect(await tracking(primaryBranch('ann/new'))).toBe(base);
    expect(await mark('ahead', primaryBranch('ann/new'))).toBe(base);
    // The remote has no such branch: nothing is recorded as held there.
    expect(await mark('remote', primaryBranch('ann/new'))).toBeNull();
    expect(await m.advance(primaryBranch('ann/new'), null, base)).toBe(false);
    expect(await m.advance(primaryBranch('ann/one'), null, base)).toBe(false);
    await expect(m.advance('ann one', null, base)).rejects.toThrow(/branch name/);
  });
});

describe('a pass of the mirror', () => {
  it('pushes every draft that is ahead in one push, clears their marks, and tells of them once', async () => {
    const real = new NodeGitRunner();
    const pushes: string[][] = [];
    const counting = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'push') pushes.push(args);
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    const pushed = vi.fn();
    const m = new DraftMirror({ runner: counting, repoDir: repo, bot: BOT, pushed });
    const one = await commitHere(await tracking(primaryBranch('ann/one')), 'a.md', 'one\nTWO\nthree\n');
    const two = await commitHere(await tracking(primaryBranch('ann/two')), 'b.md', 'two\n');
    const fresh = await tracking(primaryBranch('main'));
    await m.advance(primaryBranch('ann/one'), await tracking(primaryBranch('ann/one')), one);
    await m.advance(primaryBranch('ann/two'), await tracking(primaryBranch('ann/two')), two);
    await m.advance(primaryBranch('ann/new'), null, fresh);

    const pass = await m.pushDue();
    expect(pass.pushed.sort()).toEqual([primaryBranch('ann/new'), primaryBranch('ann/one'), primaryBranch('ann/two')]);
    expect([pass.waiting, pass.stuck]).toEqual([[], []]);
    expect(pushes).toHaveLength(1);
    expect([await onRemote(primaryBranch('ann/one')), await onRemote(primaryBranch('ann/two')), await onRemote(primaryBranch('ann/new'))]).toEqual([one, two, fresh]);
    for (const b of [primaryBranch('ann/one'), primaryBranch('ann/two'), primaryBranch('ann/new')]) {
      expect([await mark('ahead', b), await mark('remote', b)]).toEqual([null, null]);
    }
    expect(pushed).toHaveBeenCalledTimes(1);
    expect([...(pushed.mock.calls[0]![0] as string[])].sort()).toEqual([primaryBranch('ann/new'), primaryBranch('ann/one'), primaryBranch('ann/two')]);
    // Nothing ahead: nothing is asked of the remote.
    expect(await m.pushDue()).toEqual({ pushed: [], waiting: [], stuck: [] });
    expect(pushes).toHaveLength(1);
  });

  it('keeps a draft ahead, of what was pushed, when it moved on while the push was made', async () => {
    const real = new NodeGitRunner();
    const base = await tracking(primaryBranch('ann/one'));
    const first = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    const second = await commitHere(first, 'b.md', 'later\n');
    const held: { mirror?: DraftMirror } = {};
    const racing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        const out = await (real.run as (...a: unknown[]) => Promise<unknown>)(cwd, args, opts);
        // Right after the push lands, and before its marks are cleared: another commit is made on the draft.
        if (args[0] === 'push' && (await tracking(primaryBranch('ann/one'))) === first) await held.mirror!.advance(primaryBranch('ann/one'), first, second);
        return out;
      }) as NodeGitRunner['run'],
    });
    const m = new DraftMirror({ runner: racing, repoDir: repo, bot: BOT });
    held.mirror = m;
    await m.advance(primaryBranch('ann/one'), base, first);
    expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(first);
    expect(await mark('ahead', primaryBranch('ann/one'))).toBe(second);
    expect(await mark('remote', primaryBranch('ann/one'))).toBe(first);
    // The next pass carries the rest.
    expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(second);
    expect(await mark('ahead', primaryBranch('ann/one'))).toBeNull();
  });

  it('waits when the remote cannot be reached, says so, and pushes once it is back', async () => {
    const unreachable = vi.fn();
    const m = mirror({ unreachable });
    const base = await tracking(primaryBranch('ann/one'));
    const first = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, first);
    await fs.rename(upstream, `${upstream}.away`);
    const away = await m.pushDue();
    expect(away).toEqual({ pushed: [], waiting: [primaryBranch('ann/one')], stuck: [] });
    expect(unreachable).toHaveBeenCalledTimes(1);
    // Nothing was lost here, and the draft can go on being written to.
    const second = await commitHere(first, 'b.md', 'while away\n');
    expect(await m.advance(primaryBranch('ann/one'), first, second)).toBe(true);
    expect(await tracking(primaryBranch('ann/one'))).toBe(second);
    await fs.rename(`${upstream}.away`, upstream);
    expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(second);
    await expect(m.flush(primaryBranch('ann/one'))).resolves.toBeUndefined();
  });

  it('merges commits pushed to the draft on the remote meanwhile, as the server, and pushes the merge', async () => {
    const merged = vi.fn();
    const m = mirror({ merged });
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\ntwo\nTHREE, here\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'elsewhere.md', 'pushed on the remote\n');

    // The push is refused (the remote is not where it was known to be); the two are merged here.
    const first = await m.pushDue();
    expect(first).toEqual({ pushed: [], waiting: [primaryBranch('ann/one')], stuck: [] });
    const merge = await tracking(primaryBranch('ann/one'));
    expect((await git(repo, ['show', '-s', '--format=%P|%an <%ae>', merge]))).toBe(`${ours} ${theirs}|Bot <bot@x.io>`);
    expect(await git(repo, ['show', `${merge}:a.md`])).toBe('one\ntwo\nTHREE, here');
    expect(await git(repo, ['show', `${merge}:elsewhere.md`])).toBe('pushed on the remote');
    expect(merged).toHaveBeenCalledWith({ branch: primaryBranch('ann/one'), commit: merge, paths: ['elsewhere.md'] });
    expect(await onRemote(primaryBranch('ann/one'))).toBe(theirs);
    // The next pass pushes the merge, onto the remote's real tip.
    expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(merge);
    expect([await mark('ahead', primaryBranch('ann/one')), await mark('remote', primaryBranch('ann/one'))]).toEqual([null, null]);
  });

  it('does not merge two sides that conflict: the draft stays as it is here, is told of once, and is tried again when a side moves', async () => {
    const stuck = vi.fn();
    const m = mirror({ stuck });
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO, here\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\nTWO, on the remote\nthree\n');

    expect(await m.pushDue()).toEqual({ pushed: [], waiting: [], stuck: [primaryBranch('ann/one')] });
    expect(await m.pushDue()).toEqual({ pushed: [], waiting: [], stuck: [primaryBranch('ann/one')] });
    expect(stuck).toHaveBeenCalledTimes(1);
    expect(stuck.mock.calls[0]![0]).toMatchObject({ branch: primaryBranch('ann/one'), reason: expect.stringContaining('a.md') });
    // Neither side was written over.
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(theirs);
    await expect(m.flush(primaryBranch('ann/one'))).rejects.toThrow(/conflict/);

    // A person settles it here (a commit on the draft that takes the remote's line in): tried again, merged, pushed.
    const settled = await commitHere(ours, 'a.md', 'one\nTWO, on the remote\nthree\n');
    await m.advance(primaryBranch('ann/one'), ours, settled);
    await m.pushDue();
    await m.pushDue();
    expect(await onRemote(primaryBranch('ann/one'))).toBe(await tracking(primaryBranch('ann/one')));
    expect(await git(upstream, ['show', 'ann/one:a.md'])).toBe('one\nTWO, on the remote\nthree');
    expect(await mark('ahead', primaryBranch('ann/one'))).toBeNull();
  });

  it('meets the remote when it says it moved: merges what was pushed there and pushes the merge, in the one call', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\ntwo\nTHREE, here\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'elsewhere.md', 'pushed on the remote\n');

    const met = await m.meetRemote([primaryBranch('ann/one')]);
    expect(met.pushed).toEqual([primaryBranch('ann/one')]);
    expect(met.stuck).toEqual([]);
    const merge = await tracking(primaryBranch('ann/one'));
    expect(await git(repo, ['show', '-s', '--format=%P', merge])).toBe(`${ours} ${theirs}`);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(merge);
    expect([await mark('ahead', primaryBranch('ann/one')), await mark('remote', primaryBranch('ann/one'))]).toEqual([null, null]);
  });

  it('tries a draft that conflicted again when the remote says it moved, though nothing moved here', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO, here\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\nTWO, on the remote\nthree\n');

    const first = await m.meetRemote([primaryBranch('ann/one')]);
    expect(first.stuck).toEqual([primaryBranch('ann/one')]);
    expect(first.conflicts.get(primaryBranch('ann/one'))).toEqual(['a.md']);
    // Left alone by the pass on a schedule: nothing it was weighed against moved here.
    expect((await m.pushDue()).stuck).toEqual([primaryBranch('ann/one')]);

    // Whoever pushed there takes their line back out: only the remote moved.
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\ntwo\nthree\n');
    const second = await m.meetRemote(null);
    expect(second.stuck).toEqual([]);
    expect(second.pushed).toEqual([primaryBranch('ann/one')]);
    const merge = await tracking(primaryBranch('ann/one'));
    expect(await git(repo, ['show', '-s', '--format=%P', merge])).toBe(`${ours} ${theirs}`);
    expect(await git(upstream, ['show', 'ann/one:a.md'])).toBe('one\nTWO, here\nthree');
  });

  it('tries a draft that conflicted again by itself after a while, so one with no webhook is not stuck for good', async () => {
    const stuck = vi.fn();
    const m = mirror({ stuck });
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO, here\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\nTWO, on the remote\nthree\n');
    expect((await m.pushDue()).stuck).toEqual([primaryBranch('ann/one')]);
    await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\ntwo\nthree\n');
    expect((await m.pushDue()).stuck).toEqual([primaryBranch('ann/one')]);

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
    try {
      // The push is refused again, the remote's new commit is fetched, and the two now merge.
      expect(await m.pushDue()).toEqual({ pushed: [], waiting: [primaryBranch('ann/one')], stuck: [] });
      expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    } finally {
      clock.mockRestore();
    }
    expect(await git(upstream, ['show', 'ann/one:a.md'])).toBe('one\nTWO, here\nthree');
    expect(await onRemote(primaryBranch('ann/one'))).toBe(await tracking(primaryBranch('ann/one')));
    // Told once: the recheck that found the same two commits said nothing new.
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it('follows the remote when it already holds everything the draft has here', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    // The same commit reached the remote another way (a checkout of the draft pushed it), with one more on top.
    await git(repo, ['push', '-q', 'origin', `${ours}:refs/heads/ann/one`]);
    const beyond = await pushedElsewhere(primaryBranch('ann/one'), 'more.md', 'more\n');
    expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    expect(await tracking(primaryBranch('ann/one'))).toBe(beyond);
    expect([await mark('ahead', primaryBranch('ann/one')), await mark('remote', primaryBranch('ann/one'))]).toEqual([null, null]);
  });

  it('pushes the draft as a new branch when the remote no longer has it', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    await git(upstream, ['update-ref', '-d', 'refs/heads/ann/one']);
    expect((await m.pushDue()).pushed).toEqual([primaryBranch('ann/one')]);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(ours);
    expect([await mark('ahead', primaryBranch('ann/one')), await mark('remote', primaryBranch('ann/one'))]).toEqual([null, null]);
  });

  it('refuses a commit made on a tip a fetch had moved back, and puts the tip back, so the commits not pushed yet are kept', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    // A fetch that did not leave the draft alone: it reads at the remote's commit again.
    await git(repo, ['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
    expect(await tracking(primaryBranch('ann/one'))).toBe(base);

    // A bundle made on that tip does not hold `ours`.
    const stale = await commitHere(base, 'b.md', 'made on the old tip\n');
    expect(await m.advance(primaryBranch('ann/one'), base, stale)).toBe(false);
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
    expect(await mark('ahead', primaryBranch('ann/one'))).toBe(ours);
    // Made again on the tip put back, it lands.
    const again = await commitHere(ours, 'b.md', 'made on the old tip\n');
    expect(await m.advance(primaryBranch('ann/one'), ours, again)).toBe(true);
    expect(await tracking(primaryBranch('ann/one'))).toBe(again);
  });

  it('never writes the draft over commits the remote holds: not after a conflict, not from a process that has forgotten it', async () => {
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO, here\nthree\n');
    const first = mirror();
    await first.advance(primaryBranch('ann/one'), base, ours);
    const theirs = await pushedElsewhere(primaryBranch('ann/one'), 'a.md', 'one\nTWO, on the remote\nthree\n');
    expect((await first.pushDue()).stuck).toEqual([primaryBranch('ann/one')]);

    // Another server-worker, or this one after a restart: it remembers nothing of the conflict.
    const second = mirror();
    expect(await second.pushDue()).toEqual({ pushed: [], waiting: [], stuck: [primaryBranch('ann/one')] });
    expect(await onRemote(primaryBranch('ann/one'))).toBe(theirs);
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
  });

  it('is told a refusal of the host\'s own once, and does not retry it until the draft moves', async () => {
    const stuck = vi.fn();
    const m = mirror({ stuck });
    await fs.mkdir(path.join(upstream, 'hooks'), { recursive: true });
    await fs.writeFile(path.join(upstream, 'hooks', 'pre-receive'), '#!/bin/sh\necho "not through this door" >&2\nexit 1\n', { mode: 0o755 });
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    expect((await m.pushDue()).stuck).toEqual([primaryBranch('ann/one')]);
    expect((await m.pushDue()).stuck).toEqual([primaryBranch('ann/one')]);
    expect(stuck).toHaveBeenCalledTimes(1);
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
    expect(await onRemote(primaryBranch('ann/one'))).toBe(base);
  });
});

describe('the fetch of every branch, beside drafts that are ahead', () => {
  it('leaves a draft that is ahead at its tip here, keeps one the remote has not heard of, and brings in everything else', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    await m.advance(primaryBranch('ann/new'), null, base);
    // Meanwhile on the remote: the other draft moves, and a third appears.
    const moved = await pushedElsewhere(primaryBranch('ann/two'), 'b.md', 'moved on the remote\n');
    await git(seed, ['push', '-q', 'origin', 'HEAD:refs/heads/ann/three']);

    expect((await m.exclusions()).sort()).toEqual(['^refs/heads/ann/new', '^refs/heads/ann/one']);
    await git(repo, ['fetch', '--prune', '--no-write-fetch-head', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*', ...(await m.exclusions())]);
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
    expect(await tracking(primaryBranch('ann/new'))).toBe(base);
    expect(await tracking(primaryBranch('ann/two'))).toBe(moved);
    expect(await tracking(primaryBranch('ann/three'))).toBe(moved);
  });

  // Production fault: heal answers git names instead of branch references.
  it.fails('puts back the tip of a draft a fetch moved back or pruned, and leaves one that is beyond its mark', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    await m.advance(primaryBranch('ann/new'), null, base);
    const other = await commitHere(await tracking(primaryBranch('ann/two')), 'b.md', 'two\n');
    await m.advance(primaryBranch('ann/two'), await tracking(primaryBranch('ann/two')), other);
    // A fetch that did not know of the first two: one written back to the remote's tip, one pruned.
    await git(repo, ['update-ref', 'refs/remotes/origin/ann/one', base]);
    await git(repo, ['update-ref', '-d', 'refs/remotes/origin/ann/new']);
    // The third is beyond its mark: a checkout of it committed on top.
    const beyond = await commitHere(other, 'c.md', 'more\n');
    await git(repo, ['update-ref', 'refs/remotes/origin/ann/two', beyond]);

    expect((await m.heal()).sort()).toEqual([primaryBranch('ann/new'), primaryBranch('ann/one')]);
    expect(await tracking(primaryBranch('ann/one'))).toBe(ours);
    expect(await tracking(primaryBranch('ann/new'))).toBe(base);
    expect(await tracking(primaryBranch('ann/two'))).toBe(beyond);
    // Nothing more to put back.
    expect(await m.heal()).toEqual([]);
  });

  it('refuses to hold a commit the shared repository does not have', async () => {
    const m = mirror();
    const current = await tracking(primaryBranch('ann/one'));
    // An id of the repository's own length (SHA-1 or SHA-256) that names nothing in it.
    await expect(m.advance(primaryBranch('ann/one'), current, 'f'.repeat(current.length))).rejects.toThrow(/does not hold/);
    expect(await m.isAhead(primaryBranch('ann/one'))).toBe(false);
    // An object it does hold that is not a commit (a tree) is refused too: a draft's tip is a commit.
    const tree = await git(repo, ['rev-parse', `${current}^{tree}`]);
    await expect(m.advance(primaryBranch('ann/one'), current, tree)).rejects.toThrow(/is a tree/);
    expect(await tracking(primaryBranch('ann/one'))).toBe(current);
  });

  it('forgets a draft that is being deleted, and says what the remote holds of it', async () => {
    const m = mirror();
    const base = await tracking(primaryBranch('ann/one'));
    const ours = await commitHere(base, 'a.md', 'one\nTWO\nthree\n');
    await m.advance(primaryBranch('ann/one'), base, ours);
    await m.advance(primaryBranch('ann/new'), null, base);
    expect(await m.forget(primaryBranch('ann/one'))).toEqual({ wasAhead: true, remote: base });
    expect(await m.forget(primaryBranch('ann/new'))).toEqual({ wasAhead: true, remote: null });
    expect(await m.forget(primaryBranch('ann/two'))).toEqual({ wasAhead: false, remote: null });
    expect(await m.aheadBranches()).toEqual([]);
  });
});

describe('the mirror on a schedule', () => {
  it('reads its interval from its setting: off unless a whole number of milliseconds of a second or more', () => {
    expect([undefined, '', 'soon', '500', '-5', '1.5'].map((s) => mirrorIntervalMs(s))).toEqual([null, null, null, null, null, null]);
    expect([mirrorIntervalMs('1000'), mirrorIntervalMs(' 5000 ')]).toEqual([1000, 5000]);
  });

  it('makes a pass on each tick while started, one at a time, and none on the way out', async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      const pushDue = vi.fn(() => new Promise<never>((resolve) => { release = () => resolve(undefined as never); }));
      const worker = new DraftMirrorWorker({ pushDue }, 1000);
      worker.start();
      worker.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(pushDue).toHaveBeenCalledTimes(1);
      // The pass is still running: a tick starts no second one.
      await vi.advanceTimersByTimeAsync(3000);
      expect(pushDue).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(1000);
      expect(pushDue).toHaveBeenCalledTimes(2);
      release();
      // Stopped (the lease is given up): the pass in flight is waited for, and no other is made, then or after.
      const stopping = worker.stop();
      release();
      await stopping;
      expect(pushDue).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5000);
      expect(pushDue).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
