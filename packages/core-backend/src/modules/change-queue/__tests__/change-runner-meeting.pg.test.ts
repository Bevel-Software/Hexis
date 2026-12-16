import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { gitBlobIdOf } from '../../../shared/git-blob-id.js';
import { NodeGitRunner } from '../../version-control/git/node-git-runner.js';
import { ChangeRunner, DbChangeQueue, mergeTexts, type ChangeQueueEntry, type EnqueueChangeInput } from '../index.js';

/**
 * A save that meets a change which reached git while its entry waited
 * (b21ca365b): the runner with `meeting`, over the real `DbChangeQueue` and
 * real git. `headBlob`, `bytes` and `merge` are real git (as the wiring in
 * `create-core-services.ts` does them); `conflict`, `remember`, `differs`
 * are spies. Each test has a repository and a workspace of its own.
 */
const ANN = { name: 'Ann', email: 'ann@x.io' };
const GIT = { name: 'Gina', email: 'gina@x.io' };
const gitRunner = new NodeGitRunner(60_000);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', HOME: os.tmpdir() },
  }).trim();

describe.skipIf(!PG_ADMIN_URL)('ChangeRunner meeting a change that reached git', () => {
  let close: () => Promise<void>;
  let queue: DbChangeQueue;
  let root: string;

  beforeAll(async () => {
    const opened = await openMigratedScratchDb('change_runner_meeting');
    close = opened.close;
    queue = new DbChangeQueue(opened.db);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'change-runner-meeting-'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
    fs.rmSync(root, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  const newRepo = () => {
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
    const workspaceId = `~repo-${name}~main`;
    let breakNext = false;
    /** What happens, once, after the runner looked at the branch and before it writes: a pull, a merge. */
    const beforeWrite: Array<() => void> = [];
    const commitCalls: Array<{ id: number; paths: string[] }> = [];
    const order: string[] = [];
    const headAsked: string[] = [];
    const conflict = vi.fn(async () => {
      order.push('conflict');
    });
    const remember = vi.fn(async (_entry: ChangeQueueEntry, text: string) => {
      // Kept in the objects, as the wiring keeps it in the draft store.
      const file = path.join(root, `${name}-remember`);
      fs.writeFileSync(file, text);
      git(work, 'hash-object', '-w', file);
    });
    const differs = vi.fn(async (entry: ChangeQueueEntry) => {
      order.push('differs');
      // The nodes do not read the branch while an entry waits, and nobody asks them a second time.
      expect(await queue.byId(entry.id)).toMatchObject({ status: 'applied' });
    });
    const runner = new ChangeRunner({
      queue,
      checkoutDir: async () => work,
      bytes: async (_entry, blobId) => execFileSync('git', ['cat-file', 'blob', blobId], { cwd: work, stdio: ['ignore', 'pipe', 'ignore'] }),
      commit: async (entry, paths, put) => {
        beforeWrite.splice(0).forEach((happen) => happen());
        await put(git(work, 'rev-parse', 'HEAD'));
        commitCalls.push({ id: entry.id, paths: [...paths] });
        if (breakNext) {
          breakNext = false;
          throw new Error('the commit broke');
        }
        for (const p of paths) git(work, 'add', '-A', '--', p);
        if (git(work, 'status', '--porcelain', '--untracked-files=no') === '') return null;
        git(work, '-c', `user.name=${entry.author.name}`, '-c', `user.email=${entry.author.email}`, 'commit', '-q', '-m', entry.message ?? 'Update');
        git(work, 'push', '-q', 'origin', 'HEAD:main');
        order.push('commit');
        return git(work, 'rev-parse', 'HEAD');
      },
      meeting: {
        head: async () => git(work, 'rev-parse', 'HEAD'),
        // As the wiring: `git rev-parse <commit>:<path>` in the working copy, null on exit 1.
        headBlob: async (_entry, repoPath, head) => {
          headAsked.push(repoPath);
          try {
            return (await gitRunner.run(work, ['rev-parse', '--verify', '--quiet', `${head}:${repoPath}`])).stdout.trim() || null;
          } catch (err) {
            if ((err as { exitCode?: number }).exitCode === 1) return null;
            throw err;
          }
        },
        merge: (base, ours, theirs) => mergeTexts(gitRunner, base, ours, theirs),
        conflict,
        remember,
        differs,
      },
    });
    /** A commit made in git directly (a merge, a pull): the files given, as Gina. */
    const commitInGit = (files: Record<string, string | Buffer | null>, message = 'In git'): string => {
      for (const [p, text] of Object.entries(files)) {
        const at = path.join(work, p);
        if (text === null) fs.rmSync(at, { force: true });
        else {
          fs.mkdirSync(path.dirname(at), { recursive: true });
          fs.writeFileSync(at, text);
        }
        git(work, 'add', '-A', '--', p);
      }
      git(work, '-c', `user.name=${GIT.name}`, '-c', `user.email=${GIT.email}`, 'commit', '-q', '-m', message);
      git(work, 'push', '-q', 'origin', 'HEAD:main');
      return git(work, 'rev-parse', 'HEAD');
    };
    const save = (items: EnqueueChangeInput['items'], message = 'Save', author = ANN): Promise<number> =>
      queue.enqueue({ workspaceId, branch: workspaceId, kind: 'save', author, message, items });
    const shown = (p: string, at = 'main'): string => execFileSync('git', ['show', `${at}:${p}`], { cwd: remote, encoding: 'utf-8' });
    const log = (): Array<{ author: string; message: string }> =>
      git(remote, 'log', '--reverse', '--format=%an%x09%s', 'main')
        .split('\n')
        .slice(1)
        .map((l) => ({ author: l.split('\t')[0]!, message: l.split('\t')[1]! }));
    const filesOf = (commit = 'main'): string[] => git(remote, 'ls-tree', '-r', '--name-only', commit).split('\n');
    const storeBlob = (bytes: string | Buffer): string => {
      const file = path.join(root, `${name}-blob`);
      fs.writeFileSync(file, bytes);
      return git(work, 'hash-object', '-w', file);
    };
    return {
      workspaceId,
      work,
      runner,
      conflict,
      remember,
      differs,
      commitCalls,
      order,
      headAsked,
      beforeWrite,
      breakCommitOnce: () => {
        breakNext = true;
      },
      commitInGit,
      save,
      shown,
      log,
      filesOf,
      storeBlob,
      drain: () => runner.drain(workspaceId),
    };
  };

  const BASE = 'one\ntwo\nthree\nfour\n';
  const OURS = 'one\ntwo\nthree\nFOUR (hexis)\n';
  const THEIRS = 'ONE (git)\ntwo\nthree\nfour\n';
  const BOTH = 'ONE (git)\ntwo\nthree\nFOUR (hexis)\n';
  const CLASH = 'one (hexis)\ntwo\nthree\nfour\n';

  it('writes the text as it is when the head is still the base: no merge, nothing told', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    const id = await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) }]);
    await r.drain();
    expect(r.headAsked).toEqual(['p.md']);
    expect(r.shown('p.md')).toBe(OURS);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied' });
    expect(r.remember).not.toHaveBeenCalled();
    expect(r.differs).not.toHaveBeenCalled();
    expect(r.conflict).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('writes the text as it is when the head has no such file (git removed it)', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': null });
    await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) }]);
    await r.drain();
    expect(r.headAsked).toEqual(['p.md']);
    expect(r.shown('p.md')).toBe(OURS);
    expect(r.remember).not.toHaveBeenCalled();
    expect(r.differs).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('writes the text as it is when the head already holds this very text: no commit, applied', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': OURS });
    const id = await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) }]);
    await r.drain();
    expect(r.shown('p.md')).toBe(OURS);
    expect(r.log().map((c) => c.author)).toEqual(['Gina', 'Gina']);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: null });
    expect(r.remember).not.toHaveBeenCalled();
    expect(r.differs).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('merges a text whose file changed elsewhere in git: one commit by the author holding both, remember with the text', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': THEIRS });
    const id = await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) }], 'Update p.md');
    await r.drain();
    expect(r.shown('p.md')).toBe(BOTH);
    expect(r.log()).toEqual([
      { author: 'Gina', message: 'In git' },
      { author: 'Gina', message: 'In git' },
      { author: 'Ann', message: 'Update p.md' },
    ]);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: git(r.work, 'rev-parse', 'HEAD') });
    expect(r.remember).toHaveBeenCalledTimes(1);
    expect(r.remember.mock.calls[0]![1]).toBe(OURS);
    expect(r.conflict).not.toHaveBeenCalled();
    // The commit itself makes the nodes read the branch.
    expect(r.order).toEqual(['commit']);
  }, PG_TEST_TIMEOUT);

  it('leaves git\'s text and calls conflict when both changed the same line: applied with no commit, and the next entry is applied', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': THEIRS });
    const id = await r.save([{ operation: 'write', path: 'p.md', content: CLASH, baseBlobId: gitBlobIdOf(BASE) }]);
    const next = await r.save([{ operation: 'write', path: 'q.md', content: 'q\n', baseBlobId: null }], 'Add q.md');
    await r.drain();
    expect(r.shown('p.md')).toBe(THEIRS);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: null });
    expect(r.commitCalls.map((c) => c.id)).toEqual([next]);
    expect(r.conflict).toHaveBeenCalledTimes(1);
    const [entry, item, theirs] = r.conflict.mock.calls[0] as unknown as [ChangeQueueEntry, { path: string; content: string }, string];
    expect(entry).toMatchObject({ id, author: ANN });
    expect(item).toMatchObject({ path: 'p.md', content: CLASH });
    expect(theirs).toBe(THEIRS);
    expect(r.remember).toHaveBeenCalledWith(expect.objectContaining({ id }), CLASH);
    expect(r.differs).toHaveBeenCalledTimes(1);
    expect(await queue.byId(next)).toMatchObject({ status: 'applied' });
    expect(r.shown('q.md')).toBe('q\n');
    expect(await queue.pendingCount(r.workspaceId)).toBe(0);
  }, PG_TEST_TIMEOUT);

  it('two items in one entry, one merged and one in conflict: one commit with the first only, conflict once', async () => {
    const r = newRepo();
    r.commitInGit({ 'a.md': BASE, 'b.md': BASE });
    r.commitInGit({ 'a.md': THEIRS, 'b.md': THEIRS });
    const id = await r.save(
      [
        { operation: 'write', path: 'a.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) },
        { operation: 'write', path: 'b.md', content: CLASH, baseBlobId: gitBlobIdOf(BASE) },
      ],
      'Update 2 files',
    );
    await r.drain();
    expect(r.commitCalls).toEqual([{ id, paths: ['a.md'] }]);
    expect(r.shown('a.md')).toBe(BOTH);
    expect(r.shown('b.md')).toBe(THEIRS);
    expect(r.log().at(-1)).toEqual({ author: 'Ann', message: 'Update 2 files' });
    expect(r.log()).toHaveLength(3);
    expect(r.conflict).toHaveBeenCalledTimes(1);
    expect((r.conflict.mock.calls[0] as unknown[])[1]).toMatchObject({ path: 'b.md' });
    expect(r.order).toEqual(['conflict', 'commit']);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: git(r.work, 'rev-parse', 'HEAD') });
  }, PG_TEST_TIMEOUT);

  it('writes the text as it is when git\'s file holds a NUL', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': Buffer.from('bin\0ary\n') });
    await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) }]);
    await r.drain();
    expect(r.shown('p.md')).toBe(OURS);
    expect(r.remember).not.toHaveBeenCalled();
    expect(r.conflict).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('writes the text as it is when the base holds a NUL', async () => {
    const r = newRepo();
    const base = r.storeBlob(Buffer.from('bin\0ary\n'));
    r.commitInGit({ 'p.md': THEIRS });
    await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: base }]);
    await r.drain();
    expect(r.shown('p.md')).toBe(OURS);
    expect(r.remember).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('writes the text as it is, and does not fail, when the base cannot be read', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': THEIRS });
    const id = await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf('never stored\n') }]);
    await r.drain();
    expect(r.shown('p.md')).toBe(OURS);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', attempts: 0, lastError: null });
    expect(r.remember).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('a change that reaches the branch after the runner looked at it and before it writes is merged with, not written over', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': 'one\ntwo\nthree\nfour\nfive\n' });
    r.beforeWrite.push(() => void r.commitInGit({ 'p.md': 'one\ntwo\nthree\nfour\nFIVE\n' }, 'Pulled meanwhile'));
    await r.save([{ operation: 'write', path: 'p.md', content: 'ONE\ntwo\nthree\nfour\nfive\n', baseBlobId: gitBlobIdOf('one\ntwo\nthree\nfour\nfive\n') }]);
    await r.drain();
    expect(r.shown('p.md')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n');
    expect(r.log().map((c) => c.message)).toEqual(['In git', 'Pulled meanwhile', 'Save']);
    expect(r.conflict).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('leaves a conflicting item to its author once, though the branch moves again before the rest is written', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': THEIRS });
    r.beforeWrite.push(() => void r.commitInGit({ 'other.md': 'x' }, 'Pulled meanwhile'));
    await r.save([
      { operation: 'write', path: 'p.md', content: CLASH, baseBlobId: gitBlobIdOf(BASE) },
      { operation: 'write', path: 'q.md', content: 'q' },
    ]);
    await r.drain();
    expect(r.conflict).toHaveBeenCalledTimes(1);
    expect(r.shown('p.md')).toBe(THEIRS);
    expect(r.shown('q.md')).toBe('q');
  }, PG_TEST_TIMEOUT);

  // Windows makes no links without a privilege; CI runs this on Linux.
  it.skipIf(process.platform === 'win32')('writes a file over a link and never through one', async () => {
    const r = newRepo();
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'untouched');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(r.work, 'note.md'));
    fs.symlinkSync(outside, path.join(r.work, 'folder'));
    git(r.work, 'add', '-A');
    git(r.work, 'commit', '-q', '-m', 'Links');
    await r.save([{ operation: 'write', path: 'note.md', content: 'a note' }]);
    await r.save([{ operation: 'delete', path: 'folder/secret.txt' }]);
    await r.save([{ operation: 'write', path: 'folder/new.md', content: 'x' }]);
    await r.drain();
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf-8')).toBe('untouched');
    expect(fs.readdirSync(outside)).toEqual(['secret.txt']);
    expect(r.shown('note.md')).toBe('a note');
    expect(r.shown('folder/new.md')).toBe('x');
  }, PG_TEST_TIMEOUT);

  it('never asks headBlob for an item with no base, a blob-only write, a delete or a move', async () => {
    const r = newRepo();
    r.commitInGit({ 'n.md': BASE, 'u.md': BASE, 'd.md': BASE, 'm.md': BASE });
    r.commitInGit({ 'n.md': THEIRS, 'u.md': THEIRS, 'd.md': THEIRS, 'm.md': THEIRS });
    const blob = r.storeBlob(Buffer.from('img\0bytes'));
    const id = await r.save([
      { operation: 'write', path: 'n.md', content: OURS, baseBlobId: null },
      { operation: 'write', path: 'u.md', content: OURS },
      { operation: 'write', path: 'img.bin', blobId: blob, baseBlobId: gitBlobIdOf(BASE) },
      { operation: 'delete', path: 'd.md', baseBlobId: gitBlobIdOf(BASE) },
      { operation: 'move', path: 'm.md', newPath: 'moved.md', baseBlobId: gitBlobIdOf(BASE) },
    ]);
    await r.drain();
    expect(r.headAsked).toEqual([]);
    expect(r.shown('n.md')).toBe(OURS);
    expect(r.shown('u.md')).toBe(OURS);
    expect(r.shown('moved.md')).toBe(THEIRS);
    expect(r.filesOf()).not.toContain('d.md');
    expect(await queue.byId(id)).toMatchObject({ status: 'applied' });
    expect(r.differs).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);

  it('a break between writing a merged text and committing it: tried again, applied once, with the same merged text', async () => {
    const r = newRepo();
    r.commitInGit({ 'p.md': BASE });
    r.commitInGit({ 'p.md': THEIRS });
    const id = await r.save([{ operation: 'write', path: 'p.md', content: OURS, baseBlobId: gitBlobIdOf(BASE) }], 'Update p.md');
    r.breakCommitOnce();
    await r.drain();
    expect(r.commitCalls.map((c) => c.id)).toEqual([id, id]);
    expect(r.shown('p.md')).toBe(BOTH);
    expect(r.log().filter((c) => c.author === 'Ann')).toEqual([{ author: 'Ann', message: 'Update p.md' }]);
    expect(await queue.byId(id)).toMatchObject({ status: 'applied', commitSha: git(r.work, 'rev-parse', 'HEAD') });
    expect(git(r.work, 'status', '--porcelain')).toBe('');
    expect(r.conflict).not.toHaveBeenCalled();
  }, PG_TEST_TIMEOUT);
});
