import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { GitService } from '../../version-control/git/git.service.js';
import { VersionControlHooks } from '../../version-control/version-control-hooks.js';
import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { ChangeRunner, DbChangeQueue, type EnqueueChangeInput } from '../index.js';

/**
 * The runner as the composition root wires it: its commit is
 * `GitService.commitQueuedChange`, with the repository paths under the
 * checkout's knowledge-base folder (`create-core-services.ts`, `changeRunner`).
 * Over the real `DbChangeQueue` and a real git working tree. What every
 * `SpaceFiles` change queues must end in git as one commit: a folder removed
 * or moved is one item naming the folder. Runs where `TEST_DATABASE_URL`
 * names a server.
 */
const KB = 'knowledge-base';
const ANN = { name: 'Ann', email: 'ann@x.io' };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: os.tmpdir(), GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.io', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.io' },
  }).trim();

describe.skipIf(!PG_ADMIN_URL)('ChangeRunner with GitService.commitQueuedChange', () => {
  let db: Database;
  let close: () => Promise<void>;
  let queue: DbChangeQueue;
  let root: string;
  const dirs = new Map<string, string>();
  let gitService: GitService;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('change_runner_git'));
    queue = new DbChangeQueue(db);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'change-runner-git-'));
    const workspaces = {
      getWorkspacePath: async (id: string) => {
        const dir = dirs.get(id);
        if (!dir) throw new Error(`unexpected workspace ${id}`);
        return dir;
      },
    } as unknown as WorkspaceService;
    const hooks = new VersionControlHooks();
    hooks.onCommitValidation(vi.fn(async () => ({ ok: true, mustFix: [], warnings: [], rawOutput: '' })));
    gitService = new GitService(workspaces, hooks, testKbContext({ kbDirName: KB }));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
    fs.rmSync(root, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  /** A workspace whose checkout holds `files`, committed; its id, its repository folder, and a runner as production wires it. */
  const newWorkspace = (files: Record<string, string>) => {
    const name = randomBytes(4).toString('hex');
    const workspaceId = `~repo-${name}~main`;
    const workspaceDir = path.join(root, name);
    const repo = path.join(workspaceDir, KB);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Hexis');
    git(repo, 'config', 'user.email', 'hexis@x.io');
    for (const [file, text] of Object.entries({ 'README.md': 'seed', ...files })) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
    }
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Seed');
    dirs.set(workspaceId, workspaceDir);
    const runner = new ChangeRunner({
      queue,
      checkoutDir: async () => repo,
      // A file that is not text: its bytes, by blob id, from the objects of the checkout (3cbd4729c).
      bytes: async (_entry, blobId) => execFileSync('git', ['cat-file', 'blob', blobId], { cwd: repo }),
      commit: async (entry, paths, put) =>
        (
          await gitService.commitQueuedChange(
            entry.workspaceId,
            { id: '', name: entry.author.name, email: entry.author.email },
            ((entry.message ?? '').split('\n')[0] ?? '').trim().slice(0, 200) || 'Update',
            paths.map((p) => `${KB}/${p}`),
            put,
          )
        )?.sha ?? null,
    });
    const save = (message: string, items: EnqueueChangeInput['items']): Promise<number> =>
      queue.enqueue({ workspaceId, branch: workspaceId, kind: 'save', author: ANN, message, items });
    const head = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const file of git(repo, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').filter(Boolean)) out[file] = git(repo, 'show', `HEAD:${file}`);
      return out;
    };
    const subjects = (): string[] => git(repo, 'log', '--reverse', '--format=%s').split('\n').slice(1);
    const dirty = (): string => git(repo, 'status', '--porcelain', '--untracked-files=all');
    return { workspaceId, repo, runner, save, head, subjects, dirty };
  };

  it('commits a write, an update, a file delete and a file move, each as its own commit by its author', async () => {
    const ws = newWorkspace({});
    await ws.save('Add f/a.md', [{ operation: 'write', path: 'f/a.md', content: 'one' }]);
    await ws.save('Update f/a.md', [{ operation: 'write', path: 'f/a.md', content: 'two' }]);
    await ws.save('Move f/a.md to f/sub/b.md', [{ operation: 'move', path: 'f/a.md', newPath: 'f/sub/b.md' }]);
    await ws.save('Add f/c.md', [{ operation: 'write', path: 'f/c.md', content: 'c' }]);
    await ws.save('Delete f/c.md', [{ operation: 'delete', path: 'f/c.md' }]);
    await ws.runner.drain(ws.workspaceId);
    expect(ws.subjects()).toEqual(['Add f/a.md', 'Update f/a.md', 'Move f/a.md to f/sub/b.md', 'Add f/c.md', 'Delete f/c.md']);
    expect(ws.head()).toEqual({ 'README.md': 'seed', 'f/sub/b.md': 'two' });
    expect(git(ws.repo, 'log', '-1', '--format=%an <%ae>')).toBe('Ann <ann@x.io>');
    expect(ws.dirty()).toBe('');
  });

  // Windows makes no links without a privilege; CI runs this on Linux.
  it.skipIf(process.platform === 'win32')('puts files in the place of links and never reaches through one', async () => {
    const ws = newWorkspace({});
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'untouched');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(ws.repo, 'note.md'));
    fs.symlinkSync(outside, path.join(ws.repo, 'folder'));
    git(ws.repo, 'add', '-A');
    git(ws.repo, 'commit', '-q', '-m', 'Links');
    const ids = [
      await ws.save('Write note.md', [{ operation: 'write', path: 'note.md', content: 'a note' }]),
      await ws.save('Delete folder/secret.txt', [{ operation: 'delete', path: 'folder/secret.txt' }]),
      await ws.save('Add folder/new.md', [{ operation: 'write', path: 'folder/new.md', content: 'x' }]),
    ];
    await ws.runner.drain(ws.workspaceId);
    for (const id of ids) expect((await queue.byId(id))!.status).toBe('applied');
    expect(fs.readdirSync(outside)).toEqual(['secret.txt']);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf-8')).toBe('untouched');
    expect(ws.head()).toEqual({ 'README.md': 'seed', 'note.md': 'a note', 'folder/new.md': 'x' });
    expect(ws.dirty()).toBe('');
  });

  it('commits the removal of a folder, queued as one item naming the folder', async () => {
    const ws = newWorkspace({ 'f/box/x.md': 'x', 'f/box/y.md': 'y', 'f/box/deep/z.md': 'z', 'f/keep.md': 'k' });
    const id = await ws.save('Delete f/box', [{ operation: 'delete', path: 'f/box' }]);
    await ws.runner.drain(ws.workspaceId);
    expect(ws.head()).toEqual({ 'README.md': 'seed', 'f/keep.md': 'k' });
    expect(ws.subjects()).toEqual(['Delete f/box']);
    expect((await queue.byId(id))!.commitSha).toBe(git(ws.repo, 'rev-parse', 'HEAD'));
    expect(ws.dirty()).toBe('');
  });

  it('commits the move of a folder, queued as one item naming both folders', async () => {
    const ws = newWorkspace({ 'f/old/a.md': 'a', 'f/old/in/b.md': 'b' });
    const id = await ws.save('Move f/old to f/new', [{ operation: 'move', path: 'f/old', newPath: 'f/new' }]);
    await ws.runner.drain(ws.workspaceId);
    expect(ws.head()).toEqual({ 'README.md': 'seed', 'f/new/a.md': 'a', 'f/new/in/b.md': 'b' });
    expect(ws.subjects()).toEqual(['Move f/old to f/new']);
    expect((await queue.byId(id))!.commitSha).toBe(git(ws.repo, 'rev-parse', 'HEAD'));
    expect(ws.dirty()).toBe('');
  });

  it('passes a move whose source is already gone, and commits a move whose earlier attempt broke after the rename', async () => {
    const ws = newWorkspace({ 'f/a.md': 'a' });
    const never = await ws.save('Move f/never.md to f/x.md', [{ operation: 'move', path: 'f/never.md', newPath: 'f/x.md' }]);
    // As an attempt that broke after the rename leaves the tree.
    fs.mkdirSync(path.join(ws.repo, 'f/sub'), { recursive: true });
    fs.renameSync(path.join(ws.repo, 'f/a.md'), path.join(ws.repo, 'f/sub/a.md'));
    const moved = await ws.save('Move f/a.md to f/sub/a.md', [{ operation: 'move', path: 'f/a.md', newPath: 'f/sub/a.md' }]);
    await ws.runner.drain(ws.workspaceId);
    expect(await queue.byId(never)).toMatchObject({ status: 'applied', commitSha: null });
    expect(await queue.byId(moved)).toMatchObject({ status: 'applied' });
    expect(ws.subjects()).toEqual(['Move f/a.md to f/sub/a.md']);
    expect(ws.head()).toEqual({ 'README.md': 'seed', 'f/sub/a.md': 'a' });
    expect(ws.dirty()).toBe('');
  });
});
