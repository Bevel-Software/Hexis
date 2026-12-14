import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import type { WorkspaceService } from '../../../workspace/workspace.service.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';

/**
 * `GitService.commitQueuedChange`: a path that names a folder stands for
 * every file below it, so a folder removed or moved in the working tree is
 * one commit. Other dirty files stay out of it.
 */
const run = promisify(execFile);
const KB = 'knowledge-base';
const WS = 'ws-queued-change';
const ANN = { id: '', name: 'Ann', email: 'ann@x.io' };

describe('GitService.commitQueuedChange with a folder path', () => {
  let root: string;
  let repo: string;
  let svc: GitService;
  const git = async (...args: string[]): Promise<string> => (await run('git', args, { cwd: repo })).stdout.trim();

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'git-queued-change-'));
    repo = path.join(root, WS, KB);
    await fs.mkdir(path.join(repo, 'f/box/deep'), { recursive: true });
    await fs.mkdir(path.join(repo, 'f/old'), { recursive: true });
    for (const [file, text] of Object.entries({ 'f/box/a.md': 'a', 'f/box/deep/b.md': 'b', 'f/old/c.md': 'c', 'f/other.md': 'o' })) {
      await fs.writeFile(path.join(repo, file), text);
    }
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Hexis');
    await git('config', 'user.email', 'hexis@x.io');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'Seed');
    const workspaces = { getWorkspacePath: async () => path.join(root, WS) } as unknown as WorkspaceService;
    const hooks = new VersionControlHooks();
    hooks.onCommitValidation(vi.fn(async () => ({ ok: true, mustFix: [], warnings: [], rawOutput: '' })));
    svc = new GitService(workspaces, hooks, testKbContext({ kbDirName: KB }));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('commits a removed folder as one commit, and leaves another dirty file out', async () => {
    await fs.rm(path.join(repo, 'f/box'), { recursive: true });
    await fs.writeFile(path.join(repo, 'f/other.md'), 'someone else, mid-save');
    const change = await svc.commitQueuedChange(WS, ANN, 'Delete f/box', [`${KB}/f/box`]);
    expect(change?.sha).toBeTruthy();
    expect((await git('show', '--name-status', '--format=', 'HEAD')).split('\n').sort()).toEqual(['D\tf/box/a.md', 'D\tf/box/deep/b.md']);
    expect(await git('status', '--porcelain')).toBe('M f/other.md');
  });

  it('commits a moved folder as one commit', async () => {
    await fs.rename(path.join(repo, 'f/old'), path.join(repo, 'f/new'));
    const change = await svc.commitQueuedChange(WS, ANN, 'Move f/old to f/new', [`${KB}/f/old`, `${KB}/f/new`]);
    expect(change?.sha).toBeTruthy();
    expect(await git('ls-tree', '-r', '--name-only', 'HEAD', 'f')).toBe(['f/box/a.md', 'f/box/deep/b.md', 'f/new/c.md', 'f/other.md'].join('\n'));
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('does not take a sibling whose name only begins like the folder', async () => {
    await fs.mkdir(path.join(repo, 'f/boxes'), { recursive: true });
    await fs.writeFile(path.join(repo, 'f/boxes/x.md'), 'x');
    await fs.rm(path.join(repo, 'f/box'), { recursive: true });
    await svc.commitQueuedChange(WS, ANN, 'Delete f/box', [`${KB}/f/box`]);
    expect(await git('status', '--porcelain', '--untracked-files=all')).toBe('?? f/boxes/x.md');
  });
});
