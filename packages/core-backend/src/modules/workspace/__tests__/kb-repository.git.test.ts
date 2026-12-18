import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { KbRepository, repositoryDirFor } from '../kb-repository.js';
import { fetchInstant } from '../fetch-instant.js';
import { NodeGitRunner } from '../../version-control/index.js';
import type { IGitRunner } from '../../../shared/git.contract.js';
import { MemorySharedState } from '../../../state-memory/index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../../shared/in-process-keyed-lock.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';

/**
 * The repository's own contracts, over real git: a fetch from before a
 * caller's instant is not taken for one after it, and what the worktree list
 * and the shared config are written by runs as the administrator.
 */

const execFileAsync = promisify(execFile);
const TARGET = 'current-company-state';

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

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-kb-repository-'));
  workspacesRoot = path.join(root, 'workspaces');
  await fs.mkdir(workspacesRoot, { recursive: true });
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '--bare', '-b', TARGET, upstream]);
  const seed = path.join(root, '.seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-b', TARGET]);
  await fs.writeFile(path.join(seed, 'base.md'), 'base\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-m', 'init']);
  await git(seed, ['branch', 'alice/a']);
  await git(seed, ['branch', 'bob/b']);
  await git(seed, ['push', '-q', upstream, TARGET, 'alice/a', 'bob/b']);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** The repository, noting whether its administrator's section is held while git runs. */
class RecordingRepository extends KbRepository {
  depth = 0;
  override exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return super.exclusive(async () => {
      this.depth += 1;
      try { return await fn(); } finally { this.depth -= 1; }
    });
  }
}

const isOriginFetch = (args: string[]) => args.includes('fetch') && args.at(-1) === 'origin';

describe('KbRepository.fetch', () => {
  it('does not join a fetch that started before the caller\'s instant: it waits, and fetches again', async () => {
    const inner = new NodeGitRunner();
    let hold: Promise<void> | null = null;
    let fetched: (() => void) | null = null;
    let fetches = 0;
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: async (cwd: string, args: string[], opts?: object) => {
        const out = await inner.run(cwd, args, opts as never);
        if (isOriginFetch(args)) {
          fetches += 1;
          // The fetch has read the remote; it is held before it answers.
          fetched?.();
          if (hold) await hold;
        }
        return out;
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });
    await repository.ensure();
    fetches = 0;

    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    const readRemote = new Promise<void>((r) => { fetched = r; });
    const older = repository.fetch({ maxAgeMs: 0, force: true });
    await readRemote;
    hold = null;
    fetched = null;
    // Deleted on the remote after the older fetch read it.
    await git(upstream, ['update-ref', '-d', 'refs/heads/bob/b']);
    await new Promise((r) => setTimeout(r, 5));
    const since = Date.now();

    const newer = repository.fetch({ maxAgeMs: 60_000, fetchedSince: since });
    release();

    expect(await older).toBe(true);
    expect(await newer).toBe(true);
    expect(fetches).toBe(2);
    await expect(
      git(repository.dir, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/bob/b']),
    ).rejects.toThrow();
  });

  it('joins a fetch in flight that started after the caller\'s instant', async () => {
    const inner = new NodeGitRunner();
    let fetches = 0;
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: async (cwd: string, args: string[], opts?: object) => {
        if (isOriginFetch(args)) fetches += 1;
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });
    await repository.ensure();
    fetches = 0;

    const since = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    const [a, b] = await Promise.all([
      repository.fetch({ maxAgeMs: 0, force: true }),
      repository.fetch({ maxAgeMs: 60_000, fetchedSince: since }),
    ]);
    expect([a, b]).toEqual([true, true]);
    expect(fetches).toBe(1);
  });
});

/**
 * Two server-workers over one repository on one disk. A fetch one of them
 * made writes the refs the other would, so it answers the other too: that is
 * the shared record. A record is only ever about the repository it was
 * fetched into.
 */
describe('KbRepository.fetch, with another server-worker', () => {
  function twoWorkers() {
    const inner = new NodeGitRunner();
    const hub = new MemorySignalHub();
    const locks = new MemoryKeyedLock();
    const shared = new MemorySharedState();
    const worker = (name: string) => {
      const counted = { fetches: 0, hold: null as Promise<void> | null, reached: null as (() => void) | null };
      const gitRunner = {
        defaultTimeoutMs: inner.defaultTimeoutMs,
        credentials: inner.credentials,
        run: async (cwd: string, args: string[], opts?: object) => {
          const out = await inner.run(cwd, args, opts as never);
          if (isOriginFetch(args)) {
            counted.fetches += 1;
            counted.reached?.();
            if (counted.hold) await counted.hold;
          }
          return out;
        },
      } as unknown as IGitRunner;
      const repository = new KbRepository({
        dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
        kbRepoUrl: () => upstream,
        gitRunner,
        locks,
        shared,
        signal: hub.join(name),
      });
      return { repository, counted };
    };
    return { a: worker('a'), b: worker('b'), hub, shared };
  }

  /** Every record in the shared state the two workers were handed, whichever store it is in: `[store, key, value]`. */
  const STORES = ['repository-fetch-stamps'];
  async function recordsIn(shared: MemorySharedState): Promise<Array<[string, string, unknown]>> {
    const out: Array<[string, string, unknown]> = [];
    for (const name of STORES) {
      for (const [key, value] of await shared.store<unknown>({ name }).entries()) out.push([name, key, value]);
    }
    return out;
  }

  it('a fetch one worker made within the window answers the other, which does not fetch', async () => {
    const { a, b } = twoWorkers();
    await a.repository.ensure();
    await a.repository.fetch({ maxAgeMs: 0, force: true });
    b.counted.fetches = 0;
    expect(await b.repository.fetch({ maxAgeMs: 60_000 })).toBe(true);
    expect(b.counted.fetches).toBe(0);
  });

  /**
   * The repository is set aside (the deployment was moved to another one) and
   * made again. What was fetched into the old one says nothing about the new
   * one, whichever worker reads the record and whether or not the record has
   * been removed by then.
   */
  it('a record from before the repository was set aside answers nobody, on either worker', async () => {
    const { a, b, hub, shared } = twoWorkers();
    await a.repository.ensure();
    await a.repository.fetch({ maxAgeMs: 0, force: true });
    // What that fetch left in the state the workers share: read there, where
    // the repository was handed it, and not out of the repository.
    const left = await recordsIn(shared);
    expect(left).toHaveLength(1);
    const [store, key, oldRecord] = left[0]!;

    a.repository.forget();
    await hub.settled();

    for (const worker of [b, a]) {
      // As if the removal of the shared record had not finished, or lost a
      // race: the old record is put back, exactly as it was. Before each
      // worker: the first one's fetch below leaves a record of its own,
      // which rightly answers the second.
      await shared.store<unknown>({ name: store }).set(key, oldRecord);
      worker.counted.fetches = 0;
      expect(await worker.repository.fetch({ maxAgeMs: 60_000 })).toBe(true);
      expect(worker.counted.fetches, 'fetched again rather than believing the old record').toBeGreaterThan(0);
    }
  });

  it('a fetch still in flight when the repository is set aside leaves no record behind', async () => {
    const { a, b, hub } = twoWorkers();
    await a.repository.ensure();
    let release!: () => void;
    a.counted.hold = new Promise((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      a.counted.reached = resolve;
    });
    const inFlight = a.repository.fetch({ maxAgeMs: 0, force: true });
    await reached;
    a.repository.forget();
    await hub.settled();
    release();
    await inFlight.catch(() => undefined);
    a.counted.hold = null;
    a.counted.reached = null;

    b.counted.fetches = 0;
    await b.repository.fetch({ maxAgeMs: 60_000 });
    expect(b.counted.fetches).toBeGreaterThan(0);
  });
});

describe('KbRepository.fetch, an instant in the same millisecond', () => {
  /** A repository whose fetches of origin are counted and held while `gate` is set; with `failFirst`, the first after it is made fails. */
  async function gatedRepository(failFirst = false) {
    const inner = new NodeGitRunner();
    const state = { fetches: 0, gate: null as Promise<void> | null, failFirst: false };
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: async (cwd: string, args: string[], opts?: object) => {
        if (!isOriginFetch(args)) return inner.run(cwd, args, opts as never);
        state.fetches += 1;
        const first = state.fetches === 1;
        if (state.gate) await state.gate;
        if (state.failFirst && first) throw new Error('fatal: unable to access the remote');
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });
    await repository.ensure();
    state.fetches = 0;
    state.failFirst = failFirst;
    return { repository, state };
  }

  it('reads instants that never compare equal, however close together', () => {
    const readings = Array.from({ length: 1000 }, () => fetchInstant());
    for (let i = 1; i < readings.length; i++) expect(readings[i]).toBeGreaterThan(readings[i - 1]!);
  });

  it('does not join a fetch that started just before the caller\'s instant, in the same millisecond', async () => {
    const { repository, state } = await gatedRepository();
    let release!: () => void;
    state.gate = new Promise((r) => { release = r; });
    const older = repository.fetch({ maxAgeMs: 0, force: true });
    // Read right after the older fetch started: the same millisecond, as a rule.
    const since = fetchInstant();
    const newer = repository.fetch({ maxAgeMs: 60_000, fetchedSince: since });
    state.gate = null;
    release();

    expect(await older).toBe(true);
    expect(await newer).toBe(true);
    expect(state.fetches).toBe(2);
  });

  it('fetches after the instant even when the older fetch it waited for failed within the backoff', async () => {
    const { repository, state } = await gatedRepository(true);
    let release!: () => void;
    state.gate = new Promise((r) => { release = r; });
    const older = repository.fetch({ maxAgeMs: 0, force: true });
    const since = fetchInstant();
    const newer = repository.fetch({ maxAgeMs: 60_000, fetchedSince: since, failureBackoffMs: 60_000 });
    state.gate = null;
    release();

    expect(await older).toBe(false);
    expect(await newer).toBe(true);
    expect(state.fetches).toBe(2);
  });
});

describe('KbRepository.exists', () => {
  it('is false only for an absent marker: a repository that was never made, or a making cut short', async () => {
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner: new NodeGitRunner(),
    });
    expect(await repository.exists()).toBe(false);
    await repository.ensure();
    expect(await repository.exists()).toBe(true);
    await fs.rm(path.join(repository.dir, 'hexis-repository-ready'));
    expect(await repository.exists()).toBe(false);
  });

  // A marker that cannot be read is not an absent one. Not on Windows (no
  // POSIX modes) or as root (who reads it anyway).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'throws when the marker cannot be read, and ensure() then leaves the repository and its worktrees alone',
    async () => {
      const repository = new KbRepository({
        dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
        kbRepoUrl: () => upstream,
        gitRunner: new NodeGitRunner(),
      });
      const checkoutDir = path.join(workspacesRoot, encodeURIComponent('alice/a'), 'knowledge-base');
      await repository.addWorktree('alice/a', checkoutDir);
      const tip = (await git(repository.dir, ['rev-parse', 'refs/heads/alice/a'])).trim();
      await fs.chmod(repository.dir, 0o000);
      try {
        await expect(repository.exists()).rejects.toThrow(/EACCES/);
        await expect(repository.ensure()).rejects.toThrow(/EACCES/);
        await expect(repository.fetch({ maxAgeMs: 0, force: true })).resolves.toBe(false);
      } finally {
        await fs.chmod(repository.dir, 0o755);
      }
      // Whole: nothing was cleared and made again.
      expect(await repository.exists()).toBe(true);
      expect((await git(repository.dir, ['rev-parse', 'refs/heads/alice/a'])).trim()).toBe(tip);
      expect((await git(checkoutDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('alice/a');
    },
  );
});

describe('KbRepository.ensure', () => {
  it('does not record the credential helper as stamped when its write failed, so refreshCredentials() writes it', async () => {
    const inner = new NodeGitRunner();
    let failHelper = true;
    const helperWrites: string[][] = [];
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: { username: () => 'bevel', token: () => 'a-token' },
      run: async (cwd: string, args: string[], opts?: object) => {
        if (args[0] === 'config' && args.includes('credential.helper')) {
          helperWrites.push(args);
          if (failHelper) throw new Error('could not lock config file config: File exists');
        }
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });

    await repository.ensure();
    expect(helperWrites).toHaveLength(1);
    expect(await repository.exists()).toBe(true);

    failHelper = false;
    await repository.refreshCredentials();
    expect(helperWrites).toHaveLength(2);
    // Stamped now: the next refresh costs no git.
    await repository.refreshCredentials();
    expect(helperWrites).toHaveLength(2);
    expect((await git(repository.dir, ['config', '--get-all', 'credential.helper'])).trim()).toContain('GITHUB_TOKEN');
  });
});

describe('KbRepository.forgetWorktrees', () => {
  it('prunes and deletes the branches as the administrator, and keeps the objects', async () => {
    const inner = new NodeGitRunner();
    const calls: { args: string[]; held: boolean }[] = [];
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: (cwd: string, args: string[], opts?: object) => {
        // `repository` is read at call time, once it exists below.
        calls.push({ args, held: repository.depth > 0 });
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository: RecordingRepository = new RecordingRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });
    const checkout = (branch: string) => path.join(workspacesRoot, encodeURIComponent(branch), 'knowledge-base');
    await repository.addWorktree('alice/a', checkout('alice/a'));
    await repository.addWorktree('bob/b', checkout('bob/b'));
    const aliceTip = (await git(repository.dir, ['rev-parse', 'refs/heads/alice/a'])).trim();
    // Deleted by hand, as the orphan sweep deletes it.
    await fs.rm(path.dirname(checkout('alice/a')), { recursive: true, force: true });
    calls.length = 0;

    await repository.forgetWorktrees(['alice/a']);

    const written = calls.filter(({ args }) =>
      (args.includes('worktree') && args.includes('prune')) || (args.includes('branch') && args.includes('-D')));
    expect(written.map(({ args }) => args.filter((a) => a === 'prune' || a === '-D'))).toEqual([['prune'], ['-D']]);
    for (const c of written) expect(c.held, c.args.join(' ')).toBe(true);
    await expect(git(repository.dir, ['rev-parse', '--verify', '--quiet', 'refs/heads/alice/a'])).rejects.toThrow();
    expect((await git(repository.dir, ['cat-file', '-t', aliceTip])).trim()).toBe('commit');
    expect((await git(checkout('bob/b'), ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('bob/b');
  });
});

describe('KbRepository.addWorktree', () => {
  it('reads the local ref inside its section: a removal queued before it does not take the ref it uses', async () => {
    const inner = new NodeGitRunner();
    /** How many `exclusive` sections have been queued. */
    let queued = 0;
    let onQueued = (): void => undefined;
    class QueueWatchingRepository extends KbRepository {
      override exclusive<T>(fn: () => Promise<T>): Promise<T> {
        const section = super.exclusive(fn);
        queued += 1;
        onQueued();
        return section;
      }
    }
    const queuedCount = (n: number) =>
      new Promise<void>((resolve) => {
        onQueued = () => { if (queued >= n) resolve(); };
        onQueued();
      });
    let releaseGate = (): void => undefined;
    let removing: Promise<void> | null = null;
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: async (cwd: string, args: string[], opts?: object) => {
        const result = await inner.run(cwd, args, opts as never);
        if (removing === null && args.includes('fetch') && args.includes('+refs/heads/alice/a:refs/remotes/origin/alice/a')) {
          // The add has asked the remote and has not reached its section:
          // the administrator is busy, and the workspace's removal queues
          // first. The add's section comes after it.
          const base = queued;
          void repository.exclusive(() => new Promise<void>((resolve) => { releaseGate = resolve; }));
          removing = repository.removeWorktree(path.join(workspacesRoot, 'gone', 'knowledge-base'), 'alice/a');
          await queuedCount(base + 2);
          void queuedCount(base + 3).then(() => releaseGate());
        }
        return result;
      },
    } as unknown as IGitRunner;
    const repository: QueueWatchingRepository = new QueueWatchingRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });
    await repository.ensure();
    // A local ref with no worktree of it (a workspace deleted with its ref
    // still to go), behind the remote, which has moved on since: the removal
    // deletes it, and the add would otherwise move a ref that is gone.
    await git(repository.dir, ['update-ref', 'refs/heads/alice/a', 'refs/remotes/origin/alice/a']);
    const seed = path.join(root, '.seed');
    await git(seed, ['checkout', '-q', 'alice/a']);
    await fs.writeFile(path.join(seed, 'later.md'), 'later\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-m', 'later']);
    await git(seed, ['push', '-q', upstream, 'alice/a']);
    const remoteTip = (await git(seed, ['rev-parse', 'HEAD'])).trim();
    const checkoutDir = path.join(workspacesRoot, encodeURIComponent('alice/a'), 'knowledge-base');

    await repository.addWorktree('alice/a', checkoutDir);
    await removing;

    expect((await git(checkoutDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('alice/a');
    expect((await git(checkoutDir, ['rev-parse', 'HEAD'])).trim()).toBe(remoteTip);
    expect((await git(repository.dir, ['config', '--get', 'branch.alice/a.merge'])).trim()).toBe('refs/heads/alice/a');
  });
});

describe('KbRepository.importLocalRefs', () => {
  it('throws when the stash log cannot be read, rather than keep only its latest entry', async () => {
    const inner = new NodeGitRunner();
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: async (cwd: string, args: string[], opts?: object) => {
        if (args[0] === 'reflog') throw new Error('git reflog timed out');
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner,
    });
    const clone = path.join(root, 'clone');
    await git(root, ['clone', '-q', '-b', 'alice/a', upstream, clone]);
    for (const text of ['first', 'second']) {
      await fs.writeFile(path.join(clone, 'draft.md'), text);
      await git(clone, ['stash', 'push', '-q', '-u', '-m', text]);
    }

    await expect(repository.importLocalRefs(clone, 'alice/a', 'alice%2Fa')).rejects.toThrow(/reflog timed out/);
    // Nothing was taken for the whole stash.
    await expect(git(repository.dir, ['rev-parse', '--verify', '--quiet', 'refs/kb-converted/alice%2Fa/stash/0']))
      .rejects.toThrow();
    expect((await git(clone, ['stash', 'list'])).trim().split('\n')).toHaveLength(2);
  });

  /** A clone of alice/a with two stash entries, and the repository to import it into. */
  async function cloneWithTwoStashes(): Promise<{ repository: KbRepository; clone: string; stashes: string[] }> {
    const repository = new KbRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner: new NodeGitRunner(),
    });
    const clone = path.join(root, 'clone');
    await git(root, ['clone', '-q', '-b', 'alice/a', upstream, clone]);
    for (const text of ['first', 'second']) {
      await fs.writeFile(path.join(clone, 'draft.md'), text);
      await git(clone, ['stash', 'push', '-q', '-u', '-m', text]);
    }
    const stashes = (await git(clone, ['reflog', 'show', '--format=%H', 'refs/stash'])).trim().split('\n');
    return { repository, clone, stashes };
  }

  // Git reads a log it cannot open as an empty one and exits 0. Not on
  // Windows (no POSIX modes) or as root (who reads it anyway).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'throws when the stash log is unreadable, which git itself reads as empty',
    async () => {
      const { repository, clone } = await cloneWithTwoStashes();
      const logFile = path.join(clone, '.git', 'logs', 'refs', 'stash');
      await fs.chmod(logFile, 0o000);
      try {
        expect((await git(clone, ['reflog', 'show', '--format=%H', 'refs/stash'])).trim()).toBe('');
        await expect(repository.importLocalRefs(clone, 'alice/a', 'alice%2Fa')).rejects.toThrow(/EACCES/);
      } finally {
        await fs.chmod(logFile, 0o644);
      }
      await expect(git(repository.dir, ['rev-parse', '--verify', '--quiet', 'refs/kb-converted/alice%2Fa/stash/0']))
        .rejects.toThrow();
      expect((await git(clone, ['stash', 'list'])).trim().split('\n')).toHaveLength(2);
    },
  );

  it('keeps every stash entry, and only the tip of a stash with no log', async () => {
    const { repository, clone, stashes } = await cloneWithTwoStashes();
    const held = (ref: string) => git(repository.dir, ['rev-parse', ref]).then((o) => o.trim());

    await repository.importLocalRefs(clone, 'alice/a', 'alice%2Fa');
    expect(await held('refs/kb-converted/alice%2Fa/stash/0')).toBe(stashes[0]);
    expect(await held('refs/kb-converted/alice%2Fa/stash/1')).toBe(stashes[1]);

    await fs.rm(path.join(clone, '.git', 'logs', 'refs', 'stash'));
    await repository.importLocalRefs(clone, 'alice/a', 'bob%2Fb');
    expect(await held('refs/kb-converted/bob%2Fb/stash/0')).toBe(stashes[0]);
    await expect(held('refs/kb-converted/bob%2Fb/stash/1')).rejects.toThrow();
  });
});

describe('KbRepository.maintain, with content no branch names yet', () => {
  /** Put `text` in the repository as a save does: an object nothing names. */
  const put = async (dir: string, text: string) => {
    const file = path.join(root, 'content.txt');
    await fs.writeFile(file, text);
    return (await git(dir, ['hash-object', '-w', file])).trim();
  };
  /** Whether the object is there: git says "not there" by exit 1, and any other failure is a failure of the test. */
  const has = (dir: string, id: string) =>
    git(dir, ['cat-file', '-e', id]).then(
      () => true,
      (err: { code?: unknown }) => {
        if (err.code === 1) return false;
        throw err;
      },
    );

  it('keeps what it is told to keep through a collection, however old, and lets the rest go', async () => {
    const inner = new NodeGitRunner();
    const ran: string[][] = [];
    const recording = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: (cwd: string, args: string[], opts?: object) => {
        ran.push(args);
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({ dir: repositoryDirFor(workspacesRoot, 'knowledge-base'), kbRepoUrl: () => upstream, gitRunner: recording });
    await repository.ensure();
    const kept = await put(repository.dir, 'a save not in a commit yet\n');
    const loose = await put(repository.dir, 'nothing names this\n');
    let asked = 0;
    repository.keepThroughCollection(async () => {
      asked += 1;
      // The same id twice, an id whose object is gone, and one that is no id: none stops the rest from being kept.
      return [kept, kept, 'f'.repeat(40), 'not an id'];
    });

    ran.length = 0;
    await repository.maintain();
    expect(asked).toBe(1);
    // The content is named first, and then the collection itself runs.
    const named = ran.findIndex((args) => args.includes('update-ref'));
    const collected = ran.findIndex((args) => args.includes('gc') && args.includes('--auto'));
    expect(named).toBeGreaterThanOrEqual(0);
    expect(collected).toBeGreaterThan(named);
    // What a collection does to an object old enough: it goes unless a ref names it.
    await git(repository.dir, ['prune', '--expire=now']);
    expect(await has(repository.dir, kept)).toBe(true);
    expect(await has(repository.dir, loose)).toBe(false);

    // Nothing to keep any more: the ref goes, and the next collection takes the content.
    repository.keepThroughCollection(async () => []);
    await repository.maintain();
    await git(repository.dir, ['prune', '--expire=now']);
    expect(await has(repository.dir, kept)).toBe(false);
  });

  it('does not collect when what must be kept cannot be read', async () => {
    const inner = new NodeGitRunner();
    const ran: string[][] = [];
    const gitRunner = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: (cwd: string, args: string[], opts?: object) => {
        ran.push(args);
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const repository = new KbRepository({ dir: repositoryDirFor(workspacesRoot, 'knowledge-base'), kbRepoUrl: () => upstream, gitRunner });
    await repository.ensure();
    repository.keepThroughCollection(async () => {
      throw new Error('the database is not there');
    });
    ran.length = 0;
    await repository.maintain();
    expect(ran.some((args) => args.includes('gc'))).toBe(false);
  });
});
