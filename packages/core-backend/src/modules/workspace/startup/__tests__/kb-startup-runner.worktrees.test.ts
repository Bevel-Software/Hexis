import { gitBranchOf } from '../../../../shared/workspace-id.js';
import { primaryBranch, primaryWorkspaceId } from '../../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workingCopyShape } from '../../kb-repository.js';
import { NodeGitRunner } from '../../../version-control/index.js';
import { gitCredentials, type IGitRunner } from '../../../../shared/git.contract.js';
import type { OnServerStart, ServerStartContext, StepResult } from '../on-server-start.js';
import { newKbStartupRunner } from '../../../../__tests__/workspace-service.js';
import { WorkspaceIdMutex, checkoutUnderRoot, leftoverIndexLockRemover } from '../../../kb-fs/index.js';
import { StartupFs } from '../startup-fs.js';
import { GitStoreObjects } from '../store-tree.js';
import { realDisk } from '../../../../__tests__/real-disk.js';

/**
 * The startup phase on a knowledge base of WORKTREES: it opens every branch as
 * a worktree of one repository, converts the full clones an earlier release
 * left behind — one at a time, without losing a commit — and sets the
 * repository aside with every worktree of it when the address changes.
 * Real git throughout.
 */

const execFileAsync = promisify(execFile);
const credentials = gitCredentials('x-access-token', () => null);

const DEFAULT_BRANCH = 'current-company-state';
const PROTECTED = [DEFAULT_BRANCH, 'target-company-state'];
const DRAFTS = ['alice/a', 'bob/b', 'carol/c'];

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com',
    },
  });
  return stdout.toString();
}

let root: string;
let upstream: string;
let workspacesRoot: string;
let seed: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'kb-startup-worktrees-'));
  workspacesRoot = path.join(root, 'workspaces');
  await fs.mkdir(workspacesRoot, { recursive: true });
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '--bare', '-b', DEFAULT_BRANCH, upstream]);
  seed = path.join(root, '.seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-b', DEFAULT_BRANCH]);
  await fs.writeFile(path.join(seed, 'marker.txt'), 'seeded', 'utf8');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-m', 'init']);
  await git(seed, ['branch', PROTECTED[1]!]);
  for (const draft of DRAFTS) {
    await git(seed, ['checkout', '-q', '-b', draft, DEFAULT_BRANCH]);
    await fs.writeFile(path.join(seed, 'draft.md'), draft, 'utf8');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-m', `on ${draft}`]);
  }
  await git(seed, ['checkout', '-q', DEFAULT_BRANCH]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', ...PROTECTED, ...DRAFTS]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

function step(name: string, run: (ctx: ServerStartContext) => Promise<StepResult>): OnServerStart {
  return { name, run };
}

/** Opens every remote branch, as the boot phase of a deployment does. */
const touchAll = step('touch-all', async (ctx) => {
  for (const h of await ctx.allBranches()) await h.repoDir();
  return { outcome: 'ok' };
});
const touchDefault = step('touch', async (ctx) => {
  await (await ctx.defaultBranch()).repoDir();
  return { outcome: 'ok' };
});

function makeRunner(steps: OnServerStart[], overrides: Record<string, unknown> = {}) {
  return newKbStartupRunner({
    gitRunner: new NodeGitRunner(undefined, credentials),
    kbRepoUrl: () => upstream,
    workspacesRoot,
    setAsideRoot: path.join(root, 'set-aside'),
    kbDirName: 'knowledge-base',
    templateDir: path.join(root, 'template'),
    defaultBranch: () => primaryBranch(DEFAULT_BRANCH),
    protectedBranches: () => PROTECTED.map(primaryBranch),
    unfinishedCloneQuietMs: 0,
    steps,
    buildSeedTree: async () => [],
    ...overrides,
  });
}

/** As a deployment runs it: every draft served from the repository, never checked out. */
const storeServed = () => ({
  startupFs: new StartupFs(realDisk()),
  storeObjects: (dir: string) => new GitStoreObjects(new NodeGitRunner(undefined, credentials), dir),
});

const checkoutOf = (branch: string) => path.join(workspacesRoot, primaryWorkspaceId(branch), 'knowledge-base');
const repositoryDir = () => path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'primary', 'knowledge-base.git');
const upstreamTip = async (branch: string) => (await git(upstream, ['rev-parse', branch])).trim();

/** A full clone of `branch` at its workspace path — what a release before worktrees left there. */
async function legacyClone(branch: string): Promise<string> {
  const dir = checkoutOf(branch);
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await git(root, ['clone', '-q', '-b', branch, upstream, dir]);
  return dir;
}

async function commitIn(dir: string, file: string, content: string): Promise<string> {
  await fs.writeFile(path.join(dir, file), content, 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-qm', `wrote ${file}`]);
  return (await git(dir, ['rev-parse', 'HEAD'])).trim();
}

async function objectStoresUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() && entry.name === 'objects') found.push(path.join(entry.parentPath, entry.name));
  }
  return found;
}

async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) total += (await fs.stat(path.join(entry.parentPath, entry.name))).size;
  }
  return total;
}

describe('a boot that opens every remote branch', () => {
  it('opens each as a worktree of one repository, holds the history once, and fetches the repository once', async () => {
    const inner = new NodeGitRunner(undefined, credentials);
    const calls: string[][] = [];
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: (cwd: string, args: string[], opts?: object) => {
        calls.push(args);
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;

    await makeRunner([touchAll], { gitRunner }).runAll();

    for (const branch of [...PROTECTED, ...DRAFTS]) {
      expect(await workingCopyShape(checkoutOf(branch))).toBe('worktree');
      expect((await git(checkoutOf(branch), ['rev-parse', 'HEAD'])).trim()).toBe(await upstreamTip(branch));
    }
    expect(calls.filter((args) => args.includes('clone'))).toEqual([]);
    // The whole-remote fetch ran once — when the repository was made; every
    // branch after that was within its window.
    expect(calls.filter((args) => args.includes('fetch') && args.at(-1) === 'origin')).toHaveLength(1);
    // And no branch asked the remote for itself on top of it.
    expect(calls.filter((args) => args.includes('fetch') && args.some((a) => a.startsWith('+refs/heads/')))).toEqual([]);
    // The history is in the repository, once; the workspaces root holds checkouts.
    expect(await objectStoresUnder(workspacesRoot)).toEqual([]);
    expect(await sizeOf(workspacesRoot)).toBeLessThan(await sizeOf(path.join(repositoryDir(), 'objects')));
  });

  it('does not fetch a branch again when the wait for the reservation outlasts the gap between the listing and the fetch', async () => {
    const inner = new NodeGitRunner(undefined, credentials);
    const calls: string[][] = [];
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: async (cwd: string, args: string[], opts?: object) => {
        calls.push(args);
        // Each add's prune runs before it reads the repository's fetch: a
        // slow one stands for a long wait under a loaded machine.
        if (args[0] === 'worktree' && args[1] === 'prune') await new Promise((r) => setTimeout(r, 50));
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;

    await makeRunner([touchAll], { gitRunner }).runAll();

    expect(calls.filter((args) => args.includes('fetch') && args.at(-1) === 'origin')).toHaveLength(1);
    expect(calls.filter((args) => args.includes('fetch') && args.some((a) => a.startsWith('+refs/heads/')))).toEqual([]);
  });

  it('starts again over its own worktrees without converting or re-adding anything', async () => {
    await makeRunner([touchAll]).runAll();
    const log = vi.spyOn(console, 'log');
    await makeRunner([touchAll]).runAll();
    expect(log.mock.calls.flat().join('\n')).not.toMatch(/converted|Added the/);
    for (const branch of [...PROTECTED, ...DRAFTS]) expect(await workingCopyShape(checkoutOf(branch))).toBe('worktree');
  });

  it('goes on when a branch is deleted on the remote after the boot listed it, and neither moves it nor brings it back', async () => {
    await makeRunner([touchAll], storeServed()).runAll();
    // Deleted on the host between the boot's branch listing and the
    // repository's fetch, which prunes its remote-tracking ref.
    const deleteBobThenTouchAll = step('delete-then-touch-all', async (ctx) => {
      await git(upstream, ['update-ref', '-d', 'refs/heads/bob/b']);
      for (const h of await ctx.allBranches()) {
        await h.repoDir();
        h.write('maintained.md', 'by the boot');
      }
      return { outcome: 'ok' };
    });

    await makeRunner([deleteBobThenTouchAll], storeServed()).runAll();

    // A draft has no working copy: none was made for it.
    expect(await workingCopyShape(checkoutOf('bob/b'))).toBe('none');
    // The phase pushed nothing to it: the branch stays deleted.
    expect((await git(upstream, ['branch', '--list', 'bob/b'])).trim()).toBe('');
    // Every other branch was maintained as usual.
    for (const branch of [...PROTECTED, 'alice/a', 'carol/c']) {
      expect(await git(upstream, ['show', `${branch}:maintained.md`])).toBe('by the boot');
    }
  });

  it('does not take a fetch from before its listing as current: a branch deleted since is not brought back', async () => {
    const steps: OnServerStart[] = [touchAll];
    const runner = makeRunner(steps, storeServed());
    // The same process ran the phase moments ago: its repository fetched
    // well within the window.
    await runner.runAll();
    const deleteBobThenWriteAll = step('delete-then-write-all', async (ctx) => {
      await git(upstream, ['update-ref', '-d', 'refs/heads/bob/b']);
      for (const h of await ctx.allBranches()) {
        await h.repoDir();
        h.write('maintained.md', 'by the boot');
      }
      return { outcome: 'ok' };
    });
    steps.splice(0, steps.length, deleteBobThenWriteAll);

    await runner.runAll();

    expect((await git(upstream, ['branch', '--list', 'bob/b'])).trim()).toBe('');
    expect(await git(upstream, ['show', 'alice/a:maintained.md'])).toBe('by the boot');
  });

  it('maintains a branch again at the next run once it is back on the remote', async () => {
    const steps: OnServerStart[] = [touchAll];
    const runner = makeRunner(steps, storeServed());
    await runner.runAll();
    const bobTip = (await git(upstream, ['rev-parse', 'bob/b'])).trim();
    steps.splice(
      0,
      steps.length,
      step('delete-then-write-all', async (ctx) => {
        await git(upstream, ['update-ref', '-d', 'refs/heads/bob/b']);
        for (const h of await ctx.allBranches()) await h.repoDir();
        return { outcome: 'ok' };
      }),
    );
    await runner.runAll();
    expect((await git(upstream, ['branch', '--list', 'bob/b'])).trim()).toBe('');

    // Pushed again by its owner; the next run of the same process writes to it.
    await git(upstream, ['update-ref', 'refs/heads/bob/b', bobTip]);
    steps.splice(0, steps.length, step('write-all', async (ctx) => {
      for (const h of await ctx.allBranches()) {
        await h.repoDir();
        h.write('maintained.md', 'by the boot');
      }
      return { outcome: 'ok' };
    }));
    await runner.runAll();

    expect(await git(upstream, ['show', 'bob/b:maintained.md'])).toBe('by the boot');
  });
});

describe('a deployment upgraded over full clones', () => {
  it('converts every clone to a worktree, keeps the commits the remote lacks, removes the clones, and folds the drafts\' into the repository', async () => {
    for (const branch of [...PROTECTED, ...DRAFTS]) await legacyClone(branch);
    // Two commits a failed push left on one branch.
    const alice = checkoutOf('alice/a');
    await commitIn(alice, 'one.md', 'first unpushed');
    const aliceTip = await commitIn(alice, 'two.md', 'second unpushed');
    // And a branch that moved on the remote after its clone was made.
    await git(seed, ['checkout', '-q', 'bob/b']);
    await commitIn(seed, 'later.md', 'pushed later');
    await git(seed, ['push', '-q', 'origin', 'bob/b']);

    await makeRunner([touchAll], storeServed()).runAll();

    for (const branch of [...PROTECTED, ...DRAFTS]) {
      expect(await workingCopyShape(checkoutOf(branch))).toBe(PROTECTED.includes(branch) ? 'worktree' : 'none');
      await expect(fs.access(path.join(path.dirname(checkoutOf(branch)), '.knowledge-base.converting'))).rejects.toThrow();
    }
    // The draft with local commits: both of them on the host now.
    expect(await upstreamTip('alice/a')).toBe(aliceTip);
    expect(await git(upstream, ['show', 'alice/a:one.md'])).toBe('first unpushed');
    // The protected branches are at the remote's tip; the drafts' tips did not move.
    for (const branch of PROTECTED) {
      expect((await git(checkoutOf(branch), ['rev-parse', 'HEAD'])).trim()).toBe(await upstreamTip(branch));
    }
    expect(await git(upstream, ['show', 'bob/b:later.md'])).toBe('pushed later');
    // The clones' own histories are gone from the workspaces root.
    expect(await objectStoresUnder(workspacesRoot)).toEqual([]);
  });

  // An operator log line names the branch by its reference: it must say which repository.
  it('keeps the stash and the other local refs of a clone it converts in the repository', async () => {
    const alice = await legacyClone('alice/a');
    // Two stash entries: recovery work set aside, in no branch.
    await fs.writeFile(path.join(alice, 'draft.md'), 'stashed first', 'utf8');
    await git(alice, ['stash', 'push', '-q', '-m', 'first']);
    await fs.writeFile(path.join(alice, 'draft.md'), 'stashed second', 'utf8');
    await git(alice, ['stash', 'push', '-q', '-m', 'second']);
    // A local branch with a commit the remote lacks, and a local tag.
    await git(alice, ['checkout', '-q', '-b', 'alice/side']);
    const sideTip = await commitIn(alice, 'side.md', 'on a side branch');
    await git(alice, ['tag', '-a', '-m', 'mark', 'alice-mark']);
    const tagObject = (await git(alice, ['rev-parse', 'refs/tags/alice-mark'])).trim();
    await git(alice, ['checkout', '-q', 'alice/a']);
    // A local branch the remote has at the same tip: nothing of its own.
    await git(alice, ['branch', '-q', 'bob/b', 'origin/bob/b']);
    const stashes = (await git(alice, ['reflog', 'show', '--format=%H', 'refs/stash'])).trim().split('\n');
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});

    await makeRunner([touchDefault]).runAll();

    // Converted, then folded into the repository: the draft has no working copy.
    expect(await workingCopyShape(alice)).toBe('none');
    // The namespace is the encoded git name, with no repository part.
    const ns = 'refs/kb-converted/alice%2Fa';
    const held = (ref: string) => git(repositoryDir(), ['rev-parse', ref]).then((o) => o.trim());
    expect(stashes).toHaveLength(2);
    expect(await held(`${ns}/stash/0`)).toBe(stashes[0]);
    expect(await held(`${ns}/stash/1`)).toBe(stashes[1]);
    expect(await git(repositoryDir(), ['show', `${ns}/stash/0:draft.md`])).toBe('stashed second');
    expect(await git(repositoryDir(), ['show', `${ns}/stash/1:draft.md`])).toBe('stashed first');
    expect(await held(`${ns}/heads/alice/side`)).toBe(sideTip);
    expect(await held(`${ns}/tags/alice-mark`)).toBe(tagObject);
    await expect(held(`${ns}/heads/bob/b`)).rejects.toThrow();
    // Read in the repository as any other ref of it.
    expect(await git(repositoryDir(), ['show', `${ns}/heads/alice/side:side.md`])).toBe('on a side branch');
    expect(info.mock.calls.flat().join('\n')).toMatch(/"~primary~alice\/a" clone's stash and other local refs are kept/);
    // The collection the startup phase runs keeps them.
    await git(repositoryDir(), ['gc', '--prune=now', '--quiet']);
    expect((await git(repositoryDir(), ['cat-file', '-t', stashes[1]!])).trim()).toBe('commit');
  });

  // An operator log line names the branch by its reference: it must say which repository.
  it('keeps a clone it cannot convert working as a clone, says which branch, converts the rest, and tries again at the next boot', async () => {
    for (const branch of [DEFAULT_BRANCH, 'alice/a', 'bob/b']) await legacyClone(branch);
    const alice = checkoutOf('alice/a');
    // Work in the working tree, not yet in a commit: not the conversion's to discard.
    await fs.writeFile(path.join(alice, 'draft.md'), 'being edited', 'utf8');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await makeRunner([touchDefault]).runAll();

    expect(await workingCopyShape(alice)).toBe('clone');
    expect(await fs.readFile(path.join(alice, 'draft.md'), 'utf8')).toBe('being edited');
    expect(warn.mock.calls.flat().join('\n')).toMatch(/"~primary~alice\/a" working copy is still a full clone/);
    // bob's converted, then folded into the repository.
    expect(await workingCopyShape(checkoutOf('bob/b'))).toBe('none');
    expect(await workingCopyShape(checkoutOf(DEFAULT_BRANCH))).toBe('worktree');

    // Committed since: the next boot converts it and folds it in, commit and all.
    const tip = await commitIn(alice, 'draft.md', 'being edited');
    await makeRunner([touchDefault]).runAll();
    expect(await workingCopyShape(alice)).toBe('none');
    expect(await upstreamTip('alice/a')).toBe(tip);
  });

  // An operator log line names the branch by its reference: it must say which repository.
  it('leaves a clone whose objects cannot be read in place, and the boot goes on', async () => {
    for (const branch of [DEFAULT_BRANCH, 'alice/a']) await legacyClone(branch);
    const alice = checkoutOf('alice/a');
    const tip = await commitIn(alice, 'lost.md', 'unreadable');
    // The commit's own object is gone: nothing can read the branch's tip.
    await fs.rm(path.join(alice, '.git', 'objects', tip.slice(0, 2), tip.slice(2)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await makeRunner([touchDefault]).runAll();

    expect(await workingCopyShape(alice)).toBe('clone');
    expect((await git(alice, ['rev-parse', 'refs/heads/alice/a'])).trim()).toBe(tip);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/"~primary~alice\/a" working copy is still a full clone/);
    expect(await workingCopyShape(checkoutOf(DEFAULT_BRANCH))).toBe('worktree');
  });

  it('finishes a conversion a crash cut short, with the clone moved aside and no worktree yet', async () => {
    const alice = await legacyClone('alice/a');
    const tip = await commitIn(alice, 'unpushed.md', 'kept');
    await fs.rename(alice, path.join(path.dirname(alice), '.knowledge-base.converting'));

    await makeRunner([touchDefault]).runAll();

    // Finished, then folded into the repository: the commit is on the host.
    expect(await workingCopyShape(alice)).toBe('none');
    expect(await upstreamTip('alice/a')).toBe(tip);
    await expect(fs.access(path.join(path.dirname(alice), '.knowledge-base.converting'))).rejects.toThrow();
  });

  // On the default branch: a draft's working copy is folded in after its conversion, and files git ignores go with it.
  it('keeps the files git ignores in a clone it converts', async () => {
    const alice = await legacyClone(DEFAULT_BRANCH);
    await commitIn(alice, '.gitignore', '*.local\ncache/\n');
    await fs.writeFile(path.join(alice, 'notes.local'), 'not in any commit', 'utf8');
    await fs.mkdir(path.join(alice, 'cache', 'deep'), { recursive: true });
    await fs.writeFile(path.join(alice, 'cache', 'deep', 'index.bin'), 'cached', 'utf8');

    await makeRunner([touchDefault]).runAll();

    expect(await workingCopyShape(alice)).toBe('worktree');
    expect(await fs.readFile(path.join(alice, 'notes.local'), 'utf8')).toBe('not in any commit');
    expect(await fs.readFile(path.join(alice, 'cache', 'deep', 'index.bin'), 'utf8')).toBe('cached');
    expect((await git(alice, ['status', '--porcelain=v1'])).trim()).toBe('');
    await expect(fs.access(path.join(path.dirname(alice), '.knowledge-base.converting'))).rejects.toThrow();
  });

  it('keeps the ignored files of a clone a crash left beside its worktree before it removes the clone', async () => {
    await makeRunner([touchAll]).runAll();
    const alice = checkoutOf(DEFAULT_BRANCH);
    // A crash after the worktree came up, before the clone's ignored files were copied.
    const aside = path.join(path.dirname(alice), '.knowledge-base.converting');
    await git(root, ['clone', '-q', '-b', DEFAULT_BRANCH, upstream, aside]);
    await fs.appendFile(path.join(aside, '.git', 'info', 'exclude'), '\nnotes.local\n', 'utf8');
    await fs.writeFile(path.join(aside, 'notes.local'), 'not in any commit', 'utf8');
    // And a copy of it the crash cut short.
    await fs.writeFile(path.join(alice, 'notes.local'), 'not in', 'utf8');

    await makeRunner([]).runAll();

    expect(await workingCopyShape(alice)).toBe('worktree');
    expect(await fs.readFile(path.join(alice, 'notes.local'), 'utf8')).toBe('not in any commit');
    await expect(fs.access(aside)).rejects.toThrow();
  });

  // An operator log line names the branch by its reference: it must say which repository.
  it('never copies from a converted clone it could not remove, so edits made since to ignored files stay', async () => {
    const alice = await legacyClone(DEFAULT_BRANCH);
    await commitIn(alice, '.gitignore', '*.local\n');
    await fs.writeFile(path.join(alice, 'notes.local'), 'from the clone', 'utf8');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The moved clone cannot be removed, whatever it is called by then.
    const rm = fs.rm.bind(fs);
    const refuse = vi.spyOn(fs, 'rm').mockImplementation(async (target, opts) => {
      if (/\.knowledge-base\.convert(ing|ed)$/.test(String(target))) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      return rm(target, opts);
    });
    try {
      await makeRunner([touchDefault]).runAll();
      expect(await workingCopyShape(alice)).toBe('worktree');
      expect(await fs.readFile(path.join(alice, 'notes.local'), 'utf8')).toBe('from the clone');
      expect(warn.mock.calls.flat().join('\n')).toMatch(/converted clone of "~primary~current-company-state" could not be removed/);

      // Used since: an ignored file is edited in the worktree.
      await fs.writeFile(path.join(alice, 'notes.local'), 'edited since', 'utf8');
      await makeRunner([touchDefault]).runAll();

      expect(await workingCopyShape(alice)).toBe('worktree');
      expect(await fs.readFile(path.join(alice, 'notes.local'), 'utf8')).toBe('edited since');
    } finally {
      refuse.mockRestore();
    }
    // Once it can be removed, the next start removes it.
    await makeRunner([touchDefault]).runAll();
    await expect(fs.access(path.join(path.dirname(alice), '.knowledge-base.converted'))).rejects.toThrow();
    expect(await fs.readFile(path.join(alice, 'notes.local'), 'utf8')).toBe('edited since');
  });

  // Production fault: the startup warning prints a reference instead of the git name.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).fails(
    'leaves both folders of a cut-short conversion alone when the worktree\'s link cannot be read (EACCES is not absence)',
    async () => {
      await makeRunner([touchAll]).runAll();
      const alice = checkoutOf('alice/a');
      await fs.writeFile(path.join(alice, 'unsaved.md'), 'kept');
      // A crash after the worktree came up, before the moved clone was removed.
      const aside = path.join(path.dirname(alice), '.knowledge-base.converting');
      await git(root, ['clone', '-q', '-b', 'alice/a', upstream, aside]);
      const gitdir = (await fs.readFile(path.join(alice, '.git'), 'utf-8')).replace(/^gitdir:\s*/, '').trim();
      const records = path.dirname(gitdir);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await fs.chmod(records, 0o000);
      try {
        // No step opens a branch: every worktree record is unreadable now.
        await makeRunner([]).runAll();
      } finally {
        await fs.chmod(records, 0o755);
      }

      expect(await fs.readFile(path.join(alice, 'unsaved.md'), 'utf-8')).toBe('kept');
      expect(await workingCopyShape(alice)).toBe('worktree');
      expect(await workingCopyShape(aside)).toBe('clone');
      expect(warn.mock.calls.flat().join('\n')).toMatch(/interrupted conversion of the "alice\/a" working copy/);
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).fails(
    'names a working copy whose link cannot be read, leaves it as it is, and looks again at the next boot',
    async () => {
      await makeRunner([touchAll]).runAll();
      const alice = checkoutOf('alice/a');
      await fs.writeFile(path.join(alice, 'unsaved.md'), 'kept');
      const gitdir = (await fs.readFile(path.join(alice, '.git'), 'utf-8')).replace(/^gitdir:\s*/, '').trim();
      const records = path.dirname(gitdir);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const log = vi.spyOn(console, 'log');
      await fs.chmod(records, 0o000);
      try {
        await makeRunner([]).runAll();
      } finally {
        await fs.chmod(records, 0o755);
      }

      expect(await fs.readFile(path.join(alice, 'unsaved.md'), 'utf-8')).toBe('kept');
      expect(await workingCopyShape(alice)).toBe('worktree');
      expect(warn.mock.calls.flat().join('\n')).toMatch(/"alice\/a" working copy could not be inspected for conversion/);
      // The summary does not call a worktree it could not read a clone.
      const summary = log.mock.calls.flat().join('\n');
      expect(summary).toMatch(/left as they are, to be tried again at the next start \([^)]*alice\/a/);
      expect(summary).not.toMatch(/kept as clones/);
    },
  );
});

describe('the repository address changes', () => {
  it('sets the repository and all its worktrees aside together, and the new address gets a fresh repository and worktrees', async () => {
    await makeRunner([touchAll]).runAll();
    const unpushed = await commitIn(checkoutOf(DEFAULT_BRANCH), 'unpushed.md', 'the only copy');

    // An unrelated repository with the same branch names.
    const replacement = path.join(root, 'replacement.git');
    await git(root, ['init', '--bare', '-b', DEFAULT_BRANCH, replacement]);
    const other = path.join(root, '.seed-replacement');
    await fs.mkdir(other);
    await git(other, ['init', '-b', DEFAULT_BRANCH]);
    await fs.writeFile(path.join(other, 'marker.txt'), 'replacement', 'utf8');
    await git(other, ['add', '-A']);
    await git(other, ['commit', '-m', 'init']);
    await git(other, ['branch', PROTECTED[1]!]);
    await git(other, ['push', '-q', replacement, ...PROTECTED]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const discarded: string[] = [];

    await makeRunner([touchDefault], {
      kbRepoUrl: () => replacement,
      onCloneDiscarded: (id: string) => void discarded.push(id),
    }).runAll();

    const [stamp] = await fs.readdir(path.join(root, 'set-aside'));
    const kept = path.join(root, 'set-aside', stamp!);
    expect((await fs.readdir(kept)).sort()).toEqual(
      ['knowledge-base.git', ...[...PROTECTED, ...DRAFTS].map((b) => primaryWorkspaceId(b))].sort(),
    );
    expect(discarded.sort()).toEqual([...PROTECTED, ...DRAFTS].map((b) => primaryWorkspaceId(b)).sort());
    // Nothing deleted: the set-aside worktree still reads its unpushed commit.
    const keptDefault = path.join(kept, primaryWorkspaceId(DEFAULT_BRANCH));
    expect((await git(keptDefault, ['rev-parse', 'HEAD'])).trim()).toBe(unpushed);
    // The configured address has a fresh repository and worktree.
    expect(await fs.readFile(path.join(checkoutOf(DEFAULT_BRANCH), 'marker.txt'), 'utf8')).toBe('replacement');
    expect((await git(repositoryDir(), ['config', '--get', 'remote.origin.url'])).trim()).toBe(replacement);
  });

  it('sets the repository aside even when the workspaces root is gone, so no later worktree fetches from the old address', async () => {
    await makeRunner([touchDefault]).runAll();
    await fs.rm(workspacesRoot, { recursive: true, force: true });
    const replacement = path.join(root, 'replacement.git');
    await git(root, ['init', '--bare', '-b', DEFAULT_BRANCH, replacement]);
    const other = path.join(root, '.seed-replacement');
    await fs.mkdir(other);
    await git(other, ['init', '-b', DEFAULT_BRANCH]);
    await fs.writeFile(path.join(other, 'marker.txt'), 'replacement', 'utf8');
    await git(other, ['add', '-A']);
    await git(other, ['commit', '-m', 'init']);
    await git(other, ['branch', PROTECTED[1]!]);
    await git(other, ['push', '-q', replacement, ...PROTECTED]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await makeRunner([], { kbRepoUrl: () => replacement }).runAll();

    const [stamp] = await fs.readdir(path.join(root, 'set-aside'));
    expect(await fs.readdir(path.join(root, 'set-aside', stamp!))).toEqual(['knowledge-base.git']);
    const origin = await git(repositoryDir(), ['config', '--get', 'remote.origin.url']).catch(() => null);
    expect(origin === null || origin.trim() === replacement).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'moves nothing when the workspaces root cannot be read, rather than the repository without its worktrees',
    async () => {
      await makeRunner([touchDefault]).runAll();
      const replacement = path.join(root, 'replacement.git');
      await git(root, ['init', '--bare', '-b', DEFAULT_BRANCH, replacement]);
      const other = path.join(root, '.seed-replacement');
      await fs.mkdir(other);
      await git(other, ['init', '-b', DEFAULT_BRANCH]);
      await fs.writeFile(path.join(other, 'marker.txt'), 'replacement', 'utf8');
      await git(other, ['add', '-A']);
      await git(other, ['commit', '-m', 'init']);
      await git(other, ['branch', PROTECTED[1]!]);
      await git(other, ['push', '-q', replacement, ...PROTECTED]);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await fs.chmod(workspacesRoot, 0o000);
      try {
        await makeRunner([], { kbRepoUrl: () => replacement })
          .runAll()
          .catch(() => {});
      } finally {
        await fs.chmod(workspacesRoot, 0o755);
      }

      expect(await fs.access(path.join(root, 'set-aside')).then(() => true, () => false)).toBe(false);
      expect((await git(repositoryDir(), ['config', '--get', 'remote.origin.url'])).trim()).toBe(upstream);
      expect((await git(checkoutOf(DEFAULT_BRANCH), ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe(gitBranchOf(DEFAULT_BRANCH));
    },
  );
});

describe('a checkout a stopped server left an index.lock in', () => {
  it("is brought up to its remote and committed to by the next start, under the checkout's lock, and the file is gone", async () => {
    await makeRunner([touchDefault]).runAll();
    const checkout = checkoutOf(DEFAULT_BRANCH);
    const lock = path.resolve(checkout, (await git(checkout, ['rev-parse', '--git-path', 'index.lock'])).trim());
    // The remote moved on while the server was down, and the kill left the lock behind.
    await commitIn(seed, 'moved.md', 'moved on');
    await git(seed, ['push', '-q', 'origin', DEFAULT_BRANCH]);
    await fs.writeFile(lock, '');

    const log = { info: vi.fn(), warn: vi.fn() };
    const checkouts = new WorkspaceIdMutex(undefined, leftoverIndexLockRemover({ checkoutOf: checkoutUnderRoot(workspacesRoot, 'knowledge-base'), log }));
    const held = vi.spyOn(checkouts, 'run');
    await makeRunner([step('write', async (ctx) => {
      const h = await ctx.defaultBranch();
      await h.repoDir();
      h.write('maintained.md', 'by the boot');
      return { outcome: 'ok' };
    })], { checkouts }).runAll();

    expect(await git(upstream, ['show', `${DEFAULT_BRANCH}:moved.md`])).toBe('moved on');
    expect(await git(upstream, ['show', `${DEFAULT_BRANCH}:maintained.md`])).toBe('by the boot');
    await expect(fs.access(lock)).rejects.toThrow();
    expect(held.mock.calls.map(([key]) => key)).toEqual([primaryBranch(DEFAULT_BRANCH), primaryBranch(DEFAULT_BRANCH)]);
    expect(log.info).toHaveBeenCalledTimes(1);
  });
});

describe("what the phase reads of a working copy, it reads holding the checkout's lock", () => {
  it('a working copy taken away while the phase waits for the lock is cloned again, not updated', async () => {
    await makeRunner([touchDefault]).runAll();
    const checkout = checkoutOf(DEFAULT_BRANCH);
    let first = true;
    // Whoever held the lock before the phase got it took the working copy away (set it aside).
    const checkouts = {
      run: async <T>(_key: string, fn: () => Promise<T>): Promise<T> => {
        if (first) {
          first = false;
          await fs.rm(checkout, { recursive: true, force: true });
        }
        return fn();
      },
    };

    await makeRunner([touchDefault], { checkouts }).runAll();

    expect(first).toBe(false);
    expect((await git(checkout, ['rev-parse', 'HEAD'])).trim()).toBe(await upstreamTip(DEFAULT_BRANCH));
  });
});
