import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import {
  CHANGE_RUNNER_EVERY_MS,
  ChangeRunner,
  DbChangeQueue,
  type ChangeQueueEntry,
  type EnqueueChangeInput,
  type IChangeQueue,
} from '../index.js';

/**
 * The runner that brings git in step with the nodes (build note 22), over
 * the real `DbChangeQueue` and real git: a bare repository as the remote and
 * a checkout of it as the working tree, with `commit` adding, committing as
 * the entry's author and pushing, as `commitQueuedChange` does. Runs where
 * `TEST_DATABASE_URL` names a server. Each test has a workspace and a
 * repository of its own.
 */
const ANN = { name: 'Ann', email: 'ann@x.io' };
const BOB = { name: 'Bob', email: 'bob@x.io' };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', HOME: os.tmpdir() },
  }).trim();

/** `git add -A` each path; a path that matches nothing (a move whose source never was) is passed, as `commitQueuedChange` passes it. */
const addAll = (cwd: string, paths: string[]): void => {
  for (const p of paths) {
    try {
      git(cwd, 'add', '-A', '--', p);
    } catch (err) {
      if (!/did not match any files/.test(String((err as { stderr?: string }).stderr ?? err))) throw err;
    }
  }
};

/** Add the paths, commit as the entry's author, push; the commit, or null when nothing changed. */
const commitAs = async (repo: { work: string }, entry: ChangeQueueEntry, paths: string[], put: (head: string | null) => Promise<void>): Promise<string | null> => {
  await put(null);
  addAll(repo.work, paths);
  if (git(repo.work, 'status', '--porcelain', '--untracked-files=no') === '') return null;
  git(repo.work, '-c', `user.name=${entry.author.name}`, '-c', `user.email=${entry.author.email}`, 'commit', '-q', '-m', entry.message ?? 'Update');
  git(repo.work, 'push', '-q', 'origin', 'HEAD:main');
  return git(repo.work, 'rev-parse', 'HEAD');
};

/** For a runner given no file that is not text (3cbd4729c): its bytes are never asked for. */
const noBytes = async (): Promise<Buffer> => {
  throw new Error('this test queues no file that is not text');
};

describe.skipIf(!PG_ADMIN_URL)('ChangeRunner over real git', () => {
  let db: Database;
  let close: () => Promise<void>;
  let queue: DbChangeQueue;
  let root: string;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('change_runner'));
    queue = new DbChangeQueue(db);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'change-runner-'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
    fs.rmSync(root, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  interface Repo {
    readonly workspaceId: string;
    readonly remote: string;
    readonly work: string;
    /** Every call to `commit`, in order: the entry's id and the paths. */
    readonly commits: Array<{ id: number; paths: string[] }>;
    /** Every call to `committed`, in order. */
    readonly told: Array<{ id: number; commit: string }>;
    /** Made to throw by a test: called before each commit. */
    breakCommit: (entry: ChangeQueueEntry) => void;
    readonly runner: ChangeRunner;
    /** A second runner on the same queue and working tree: another server-worker. */
    readonly other: ChangeRunner;
  }

  /** A remote with one first commit, a checkout of it, and a runner on it. */
  const newRepo = (): Repo => {
    const name = randomBytes(4).toString('hex');
    const remote = path.join(root, `${name}.git`);
    const work = path.join(root, name);
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(root, 'clone', '-q', remote, work);
    git(work, 'config', 'user.name', 'Seed');
    git(work, 'config', 'user.email', 'seed@x.io');
    fs.writeFileSync(path.join(work, 'README.md'), 'seed\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'Seed');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    const repo: Repo = {
      workspaceId: `~repo-${name}~main`,
      remote,
      work,
      commits: [],
      told: [],
      breakCommit: () => {},
      runner: undefined as unknown as ChangeRunner,
      other: undefined as unknown as ChangeRunner,
    };
    const deps = {
      queue,
      checkoutDir: async () => work,
      // A file that is not text: its bytes, by blob id, from the objects of the checkout (3cbd4729c).
      bytes: async (_entry: ChangeQueueEntry, blobId: string) => execFileSync('git', ['cat-file', 'blob', blobId], { cwd: work }),
      commit: async (entry: ChangeQueueEntry, paths: string[], put: (head: string | null) => Promise<void>): Promise<string | null> => {
        await put(null);
        repo.commits.push({ id: entry.id, paths: [...paths] });
        repo.breakCommit(entry);
        addAll(work, paths);
        if (git(work, 'status', '--porcelain', '--untracked-files=no') === '') return null;
        git(
          work,
          '-c',
          `user.name=${entry.author.name}`,
          '-c',
          `user.email=${entry.author.email}`,
          'commit',
          '-q',
          '-m',
          entry.message ?? 'Update',
        );
        git(work, 'push', '-q', 'origin', 'HEAD:main');
        return git(work, 'rev-parse', 'HEAD');
      },
      committed: async (entry: ChangeQueueEntry, commit: string) => {
        repo.told.push({ id: entry.id, commit });
      },
    };
    Object.assign(repo, { runner: new ChangeRunner(deps), other: new ChangeRunner(deps) });
    return repo;
  };

  const save = (repo: Repo, message: string, items: EnqueueChangeInput['items'], author = ANN): Promise<number> =>
    queue.enqueue({ workspaceId: repo.workspaceId, branch: repo.workspaceId, kind: 'save', author, message, items });
  const write = (p: string, content: string) => ({ operation: 'write' as const, path: p, content });

  /** The files of a commit of the remote, with their text. */
  const tree = (repo: Repo, commit: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const file of git(repo.remote, 'ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean)) {
      out[file] = git(repo.remote, 'show', `${commit}:${file}`);
    }
    return out;
  };
  /** The remote's commits after the seed, oldest first: sha, author, message. */
  const history = (repo: Repo): Array<{ sha: string; author: string; message: string }> =>
    git(repo.remote, 'log', '--reverse', '--format=%H%x09%an <%ae>%x09%s', 'main')
      .split('\n')
      .slice(1)
      .filter(Boolean)
      .map((line) => {
        const [sha, author, message] = line.split('\t');
        return { sha: sha!, author: author!, message: message! };
      });

  it('commits three entries in order, as three commits, each by its author with its message, and pushes them', async () => {
    const repo = newRepo();
    const ids = [
      await save(repo, 'Add f/a.md', [write('f/a.md', 'one\n')]),
      await save(repo, 'Update f/a.md', [write('f/a.md', 'two\n')], BOB),
      await save(repo, 'Add f/b.md', [write('f/b.md', 'b\n')]),
    ];
    await repo.runner.drain(repo.workspaceId);

    const log = history(repo);
    expect(log.map((c) => [c.author, c.message])).toEqual([
      ['Ann <ann@x.io>', 'Add f/a.md'],
      ['Bob <bob@x.io>', 'Update f/a.md'],
      ['Ann <ann@x.io>', 'Add f/b.md'],
    ]);
    expect(tree(repo, log[0]!.sha)).toEqual({ 'README.md': 'seed', 'f/a.md': 'one' });
    expect(tree(repo, log[1]!.sha)).toEqual({ 'README.md': 'seed', 'f/a.md': 'two' });
    expect(tree(repo, log[2]!.sha)).toEqual({ 'README.md': 'seed', 'f/a.md': 'two', 'f/b.md': 'b' });
    for (const [i, id] of ids.entries()) {
      expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: log[i]!.sha, attempts: 0, lastError: null });
    }
    expect(repo.commits).toEqual(ids.map((id, i) => ({ id, paths: [['f/a.md'], ['f/a.md'], ['f/b.md']][i] })));
    expect(repo.told).toEqual(ids.map((id, i) => ({ id, commit: log[i]!.sha })));
    expect(await queue.pendingCount(repo.workspaceId)).toBe(0);
  });

  it('deletes a folder with what is in it, moves a file and a folder, and passes a move whose source is already gone', async () => {
    const repo = newRepo();
    await save(repo, 'Seed files', [write('f/box/x.md', 'x'), write('f/box/deep/y.md', 'y'), write('f/m.md', 'm'), write('f/dir/z.md', 'z')]);
    const del = await save(repo, 'Delete f/box', [{ operation: 'delete', path: 'f/box' }]);
    const mv = await save(repo, 'Move f/m.md to f/sub/n.md', [{ operation: 'move', path: 'f/m.md', newPath: 'f/sub/n.md' }]);
    const mvDir = await save(repo, 'Move f/dir to f/moved', [{ operation: 'move', path: 'f/dir', newPath: 'f/moved' }]);
    const gone = await save(repo, 'Move f/never.md to f/nowhere.md', [{ operation: 'move', path: 'f/never.md', newPath: 'f/nowhere.md' }]);
    await repo.runner.drain(repo.workspaceId);

    const log = history(repo);
    expect(log.map((c) => c.message)).toEqual(['Seed files', 'Delete f/box', 'Move f/m.md to f/sub/n.md', 'Move f/dir to f/moved']);
    expect(Object.keys(tree(repo, log[1]!.sha)).sort()).toEqual(['README.md', 'f/dir/z.md', 'f/m.md']);
    expect(tree(repo, log[2]!.sha)).toEqual({ 'README.md': 'seed', 'f/dir/z.md': 'z', 'f/sub/n.md': 'm' });
    expect(tree(repo, log[3]!.sha)).toEqual({ 'README.md': 'seed', 'f/moved/z.md': 'z', 'f/sub/n.md': 'm' });
    for (const id of [del, mv, mvDir]) expect((await queue.byId(id))!.status).toBe('applied');
    // Nothing to move and nothing new: applied with no commit.
    expect(await queue.byId(gone)).toMatchObject({ status: 'applied', commitSha: null });
    expect(fs.existsSync(path.join(repo.work, 'f/nowhere.md'))).toBe(false);
  });

  it('a move whose attempt broke after the file was moved is committed on the next attempt, once', async () => {
    const repo = newRepo();
    await save(repo, 'Add f/a.md', [write('f/a.md', 'a')]);
    const mv = await save(repo, 'Move f/a.md to f/b.md', [{ operation: 'move', path: 'f/a.md', newPath: 'f/b.md' }]);
    let broken = 0;
    repo.breakCommit = (entry) => {
      if (entry.id === mv && broken++ === 0) throw new Error('the disk hiccuped');
    };
    await repo.runner.drain(repo.workspaceId);
    const log = history(repo);
    expect(log.map((c) => c.message)).toEqual(['Add f/a.md', 'Move f/a.md to f/b.md']);
    expect(tree(repo, log[1]!.sha)).toEqual({ 'README.md': 'seed', 'f/b.md': 'a' });
    expect(await queue.byId(mv)).toMatchObject({ status: 'applied', attempts: 1, commitSha: log[1]!.sha });
  });

  describe('a commit that breaks', () => {
    it('twice, then works: applied on the third attempt, once', async () => {
      const repo = newRepo();
      const id = await save(repo, 'Add f/a.md', [write('f/a.md', 'a')]);
      const later = await save(repo, 'Add f/b.md', [write('f/b.md', 'b')]);
      let calls = 0;
      repo.breakCommit = (entry) => {
        if (entry.id === id && ++calls <= 2) throw new Error(`push refused ${calls}`);
      };
      await repo.runner.drain(repo.workspaceId);
      const log = history(repo);
      expect(log.map((c) => c.message)).toEqual(['Add f/a.md', 'Add f/b.md']);
      expect(await queue.byId(id)).toMatchObject({ status: 'applied', attempts: 2, commitSha: log[0]!.sha, lastError: null });
      expect(await queue.byId(later)).toMatchObject({ status: 'applied', attempts: 0, commitSha: log[1]!.sha });
      expect(repo.commits.map((c) => c.id)).toEqual([id, id, id, later]);
      expect(repo.told.map((t) => t.id)).toEqual([id, later]);
    });

    it('three times: the entry stays failed and a later one waits; the slow look tries it again until it goes (8f6178d1f)', async () => {
      const repo = newRepo();
      const id = await save(repo, 'Add f/a.md', [write('f/a.md', 'a')]);
      const later = await save(repo, 'Add f/b.md', [write('f/b.md', 'b')]);
      repo.breakCommit = (entry) => {
        if (entry.id === id) throw new Error('push refused');
      };
      await repo.runner.drain(repo.workspaceId);
      expect(await queue.byId(id)).toMatchObject({ status: 'failed', attempts: 3, lastError: 'push refused' });
      expect(await queue.byId(later)).toMatchObject({ status: 'waiting', attempts: 0 });
      expect(repo.commits.map((c) => c.id)).toEqual([id, id, id]);
      expect(history(repo)).toEqual([]);

      // A drain does not take the failed entry again, nor the later entry over it.
      await repo.runner.drain(repo.workspaceId);
      repo.runner.wake(repo.workspaceId);
      await repo.runner.drain(repo.workspaceId);
      expect((await queue.byId(later))!.status).toBe('waiting');
      expect(repo.commits.map((c) => c.id)).toEqual([id, id, id]);

      // The slow look puts the failed entry back and tries it again, and still not the later one over it.
      await repo.runner.drainAll();
      const tried = repo.commits.map((c) => c.id);
      expect(tried.length).toBeGreaterThan(3);
      expect(tried.every((t) => t === id)).toBe(true);
      expect((await queue.byId(later))!.status).toBe('waiting');
      expect(history(repo)).toEqual([]);
      expect(await queue.pendingCount(repo.workspaceId)).toBe(2);

      // Once the cause is gone, the next slow look commits both, in order, with no one putting it back.
      repo.breakCommit = () => {};
      await repo.runner.drainAll();
      expect(history(repo).map((c) => c.message)).toEqual(['Add f/a.md', 'Add f/b.md']);
      expect(await queue.byId(id)).toMatchObject({ status: 'applied' });
      expect((await queue.byId(later))!.status).toBe('applied');
    });
  });

  it('two drains at once, on one runner and on two, apply each entry once and in order', async () => {
    const repo = newRepo();
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push(await save(repo, `Write ${i}`, [write('f/n.md', `${i}`)]));
    await Promise.all([repo.runner.drain(repo.workspaceId), repo.runner.drain(repo.workspaceId), repo.other.drain(repo.workspaceId)]);
    // Another server-worker may have found the first claimed and gone: drain once more, as its slow look would.
    await Promise.all([repo.runner.drain(repo.workspaceId), repo.other.drain(repo.workspaceId)]);
    expect(history(repo).map((c) => c.message)).toEqual(ids.map((_, i) => `Write ${i}`));
    expect(repo.commits.map((c) => c.id)).toEqual(ids);
    for (const id of ids) expect((await queue.byId(id))!.status).toBe('applied');
  });

  it('the same drain is answered to a second caller while one runs', () => {
    const repo = newRepo();
    expect(repo.runner.drain(repo.workspaceId)).toBe(repo.runner.drain(repo.workspaceId));
  });

  it('an entry with no files is applied with no commit', async () => {
    const repo = newRepo();
    const id = await save(repo, 'Nothing', []);
    await repo.runner.drain(repo.workspaceId);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: null });
    expect(repo.commits).toEqual([]);
    expect(repo.told).toEqual([]);
    expect(history(repo)).toEqual([]);
  });

  it('a committed listener that throws leaves the entry applied, and commits nothing twice', async () => {
    const repo = newRepo();
    const ids = [await save(repo, 'One', [write('f/1.md', '1')]), await save(repo, 'Two', [write('f/2.md', '2')])];
    const runner = new ChangeRunner({
      queue,
      checkoutDir: async () => repo.work,
      bytes: noBytes,
      commit: async (entry, paths, put) => {
        await put(null);
        repo.commits.push({ id: entry.id, paths });
        addAll(repo.work, paths);
        git(repo.work, '-c', 'user.name=Ann', '-c', 'user.email=ann@x.io', 'commit', '-q', '-m', entry.message ?? '');
        git(repo.work, 'push', '-q', 'origin', 'HEAD:main');
        return git(repo.work, 'rev-parse', 'HEAD');
      },
      committed: async () => {
        throw new Error('the read failed');
      },
    });
    await runner.drain(repo.workspaceId);
    expect(history(repo).map((c) => c.message)).toEqual(['One', 'Two']);
    for (const id of ids) expect(await queue.byId(id)).toMatchObject({ status: 'applied', attempts: 0 });
    expect(repo.commits.map((c) => c.id)).toEqual(ids);
  });

  it('wake never throws, even when the queue cannot be read', async () => {
    const broken: IChangeQueue = Object.assign(Object.create(queue) as IChangeQueue, {
      claimNext: async () => {
        throw new Error('the database is gone');
      },
    });
    const runner = new ChangeRunner({ queue: broken, bytes: noBytes, checkoutDir: async () => root, commit: async () => null });
    expect(() => runner.wake('~repo-x~main')).not.toThrow();
    await expect(runner.drain('~repo-x~main')).resolves.toBeUndefined();
  });

  it('declares one job, every 60 s, that drains every workspace with a change waiting', async () => {
    const a = newRepo();
    const b = newRepo();
    await save(a, 'A', [write('a.md', 'a')]);
    await save(b, 'B', [write('b.md', 'b')]);
    const jobs = a.runner.jobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ name: 'change-queue-runner', runs: 'once', everyMs: 60_000 });
    expect(CHANGE_RUNNER_EVERY_MS).toBe(60_000);
    // `a`'s runner commits into `a`'s tree whatever the workspace: look only at `a`.
    await jobs[0]!.run(new AbortController().signal);
    expect(history(a).map((c) => c.message)).toContain('A');
  });

  describe('drainAll takes back what a stopped process left applying', () => {
    /** Make an entry's claim as old as `ms`: a claim is a moment in time (`40bf61b0b`). */
    const claimedAgo = async (id: number, ms: number): Promise<void> => {
      await db.execute(sql`update change_queue set claimed_at = now() - make_interval(secs => ${ms / 1000}) where id = ${id}`);
    };

    it('at its first call: the entry goes back to waiting and is applied, in order with the ones behind it', async () => {
      const repo = newRepo();
      const left = await save(repo, 'Left half-taken', [write('f/a.md', 'a')]);
      const behind = await save(repo, 'Behind it', [write('f/b.md', 'b')]);
      // A process claimed it and stopped, longer ago than a live runner's claim can be (2 minutes).
      expect((await queue.claimNext(repo.workspaceId))!.id).toBe(left);
      await claimedAgo(left, 3 * 60_000);
      // Nothing passes it while it is applying.
      await repo.runner.drain(repo.workspaceId);
      expect(history(repo)).toEqual([]);
      // A new process: its first slow look.
      const fresh = new ChangeRunner({ queue, bytes: noBytes, checkoutDir: async () => repo.work, commit: (entry, paths, put) => commitAs(repo, entry, paths, put) });
      await fresh.drainAll();
      expect(history(repo).map((c) => c.message)).toEqual(['Left half-taken', 'Behind it']);
      expect((await queue.byId(left))!.status).toBe('applied');
      expect((await queue.byId(behind))!.status).toBe('applied');
    });

    it('not at a later call of the same runner', async () => {
      const repo = newRepo();
      const runner = new ChangeRunner({ queue, bytes: noBytes, checkoutDir: async () => repo.work, commit: (entry, paths, put) => commitAs(repo, entry, paths, put) });
      await runner.drainAll();
      const id = await save(repo, 'Taken', [write('f/a.md', 'a')]);
      expect((await queue.claimNext(repo.workspaceId))!.id).toBe(id);
      await runner.drainAll();
      expect((await queue.byId(id))!.status).toBe('applying');
      expect(history(repo)).toEqual([]);
      // Put back for the other tests: the entry is the one this test claimed.
      expect(await queue.markFailed(id, 'test')).toBe(true);
      expect(await queue.requeue(id)).toBe(true);
      await runner.drain(repo.workspaceId);
      expect((await queue.byId(id))!.status).toBe('applied');
    });

    // A server-worker that starts while another is applying an entry leaves
    // that entry alone: its claim is fresh, so it is a live runner's (`40bf61b0b`).
    it('while a live runner is applying an entry: the fresh claim is left alone, and each entry ends in git once, in order', async () => {
      const repo = newRepo();
      const first = await save(repo, 'One', [write('f/n.md', '1')]);
      const second = await save(repo, 'Two', [write('f/n.md', '2')]);
      const calls: number[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let inside!: () => void;
      const reached = new Promise<void>((resolve) => (inside = resolve));
      const live = new ChangeRunner({
        queue,
        checkoutDir: async () => repo.work,
        bytes: noBytes,
        commit: async (entry, paths, put) => {
          calls.push(entry.id);
          if (entry.id === first && calls.filter((id) => id === first).length === 1) {
            inside();
            await gate;
          }
          return commitAs(repo, entry, paths, put);
        },
      });
      const running = live.drain(repo.workspaceId);
      await reached;
      const started = new ChangeRunner({
        queue,
        checkoutDir: async () => repo.work,
        bytes: noBytes,
        commit: async (entry, paths, put) => {
          calls.push(entry.id);
          return commitAs(repo, entry, paths, put);
        },
      });
      await started.drainAll();
      expect((await queue.byId(first))!.status).toBe('applying');
      release();
      await running;
      await live.drain(repo.workspaceId);
      expect(history(repo).map((c) => c.message)).toEqual(['One', 'Two']);
      expect(git(repo.work, 'show', 'HEAD:f/n.md')).toBe('2');
      expect(git(repo.work, 'status', '--porcelain')).toBe('');
      for (const id of [first, second]) expect((await queue.byId(id))!.status).toBe('applied');
      // Only the live runner attempted it.
      expect(calls.filter((id) => id === first)).toHaveLength(1);
    });

    it('an entry claimed 3 minutes ago is taken back and committed once', async () => {
      const repo = newRepo();
      const id = await save(repo, 'Three minutes', [write('f/t.md', 't')]);
      expect((await queue.claimNext(repo.workspaceId))!.id).toBe(id);
      await claimedAgo(id, 3 * 60_000);
      const commits: number[] = [];
      const fresh = new ChangeRunner({
        queue,
        bytes: noBytes,
        checkoutDir: async () => repo.work,
        commit: (entry, paths, put) => {
          commits.push(entry.id);
          return commitAs(repo, entry, paths, put);
        },
      });
      await fresh.drainAll();
      await fresh.drainAll();
      expect(commits).toEqual([id]);
      expect(history(repo).map((c) => c.message)).toEqual(['Three minutes']);
      expect((await queue.byId(id))!.status).toBe('applied');
    });

    it('an entry claimed 30 seconds ago is left alone', async () => {
      const repo = newRepo();
      const id = await save(repo, 'Thirty seconds', [write('f/s.md', 's')]);
      expect((await queue.claimNext(repo.workspaceId))!.id).toBe(id);
      await claimedAgo(id, 30_000);
      const commits: number[] = [];
      const fresh = new ChangeRunner({
        queue,
        bytes: noBytes,
        checkoutDir: async () => repo.work,
        commit: (entry, paths, put) => {
          commits.push(entry.id);
          return commitAs(repo, entry, paths, put);
        },
      });
      await fresh.drainAll();
      expect(commits).toEqual([]);
      expect((await queue.byId(id))!.status).toBe('applying');
      expect(history(repo)).toEqual([]);
      // Put back for the other tests.
      expect(await queue.markFailed(id, 'test')).toBe(true);
      expect(await queue.requeue(id)).toBe(true);
      await fresh.drain(repo.workspaceId);
      expect((await queue.byId(id))!.status).toBe('applied');
    });

    it('a runner whose claim was taken back while it worked commits nothing and settles nothing', async () => {
      const repo = newRepo();
      const id = await save(repo, 'Taken back', [write('f/b.md', 'b')]);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let inside!: () => void;
      const reached = new Promise<void>((resolve) => (inside = resolve));
      const slowCommits: number[] = [];
      const slowTold: number[] = [];
      // Held before it writes the files: its claim is checked after that, before the commit.
      const slow = new ChangeRunner({
        queue,
        bytes: noBytes,
        checkoutDir: async () => {
          inside();
          await gate;
          return repo.work;
        },
        commit: (entry, paths, put) => {
          slowCommits.push(entry.id);
          return commitAs(repo, entry, paths, put);
        },
        committed: async (entry) => {
          slowTold.push(entry.id);
        },
      });
      const running = slow.drain(repo.workspaceId);
      await reached;
      // Its claim grows old: another runner takes the entry back and commits it.
      await claimedAgo(id, 3 * 60_000);
      const other = new ChangeRunner({ queue, bytes: noBytes, checkoutDir: async () => repo.work, commit: (entry, paths, put) => commitAs(repo, entry, paths, put) });
      await other.drainAll();
      const settled = (await queue.byId(id))!;
      expect(settled.status).toBe('applied');
      release();
      await running;
      expect(slowCommits).toEqual([]);
      expect(slowTold).toEqual([]);
      // What the other runner settled stands.
      expect(await queue.byId(id)).toEqual(settled);
      expect(history(repo).map((c) => c.message)).toEqual(['Taken back']);
      expect(git(repo.work, 'status', '--porcelain')).toBe('');
    });
  });

  describe('a runner that starts while another is applying', () => {
    // Was pinned: reviveApplying put back every applying entry, also one a
    // live runner held, and the live runner then committed the first entry's
    // older text over the second. Since 40bf61b0b a claim is timed
    // (`claimedAt`): only one older than STALE_CLAIM_MS is put back, and a
    // runner asks `holds` before it commits. The live runner is paused before
    // it puts the entry's files into the tree (checkoutDir); the runner that
    // starts meanwhile leaves its young claim alone, and so the second entry
    // too, which waits behind it.
    it('commits nothing twice and leaves git with the last text', async () => {
      const repo = newRepo();
      const first = await save(repo, 'One', [write('f/n.md', '1')]);
      await save(repo, 'Two', [write('f/n.md', '2')]);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let inside!: () => void;
      const reached = new Promise<void>((resolve) => (inside = resolve));
      let paused = false;
      const live = new ChangeRunner({
        queue,
        bytes: noBytes,
        checkoutDir: async (entry) => {
          if (entry.id === first && !paused) {
            paused = true;
            inside();
            await gate;
          }
          return repo.work;
        },
        commit: (entry, paths, put) => commitAs(repo, entry, paths, put),
      });
      const running = live.drain(repo.workspaceId);
      await reached;
      const started = new ChangeRunner({ queue, bytes: noBytes, checkoutDir: async () => repo.work, commit: (entry, paths, put) => commitAs(repo, entry, paths, put) });
      await started.drainAll();
      // Nothing: the first entry is the live runner's, and the second waits behind it.
      expect(history(repo).map((c) => c.message)).toEqual([]);
      release();
      await running;
      expect(history(repo).map((c) => c.message)).toEqual(['One', 'Two']);
      expect(git(repo.work, 'show', 'HEAD:f/n.md')).toBe('2');
    });
  });

  describe('a change queued while a drain is ending', () => {
    let repo: Repo;
    beforeEach(() => {
      repo = newRepo();
    });

    // A writer queues and wakes the runner (`SpaceFiles.queued`) just after
    // the running drain found its queue empty and before it let go. The wake
    // is answered with the drain that is ending, and the new entry waits for
    // the slow look, up to CHANGE_RUNNER_EVERY_MS, while the nodes are not
    // read back from git (`hasWaitingChanges`).
    it('is taken by the drain the wake asked for, not left for the slow look', async () => {
      let late: number | null = null;
      const racing: IChangeQueue = Object.assign(Object.create(queue) as IChangeQueue, {
        claimNext: async (workspaceId: string) => {
          const next = await queue.claimNext(workspaceId);
          if (next === null && late === null) {
            late = await save(repo, 'Late', [write('f/late.md', 'late')]);
            runner.wake(repo.workspaceId);
          }
          return next;
        },
      });
      const runner = new ChangeRunner({
        queue: racing,
        checkoutDir: async () => repo.work,
        bytes: noBytes,
        commit: async (entry, paths, put) => {
          await put(null);
          addAll(repo.work, paths);
          git(repo.work, '-c', 'user.name=Ann', '-c', 'user.email=ann@x.io', 'commit', '-q', '-m', entry.message ?? '');
          git(repo.work, 'push', '-q', 'origin', 'HEAD:main');
          return git(repo.work, 'rev-parse', 'HEAD');
        },
      });
      await save(repo, 'First', [write('f/first.md', 'first')]);
      await runner.drain(repo.workspaceId);
      // Give a drain the wake started time to finish; no drain is asked for here.
      for (let i = 0; i < 30 && late !== null && (await queue.byId(late))!.status !== 'applied'; i++) await new Promise((r) => setTimeout(r, 100));
      expect(late).not.toBeNull();
      expect((await queue.byId(late!))!.status).toBe('applied');
      expect(history(repo).map((c) => c.message)).toEqual(['First', 'Late']);
    });
  });
});
