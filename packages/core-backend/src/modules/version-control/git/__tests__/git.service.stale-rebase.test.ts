import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { GitService } from '../git.service.js';
import { startCore, type BootableCore } from '../../../../core/lifecycle.js';
import { runGit, gitOut, stubVersionControlHooks, stubWorkspaceService } from './git-test-helpers.js';

/**
 * A rebase a container restart cut off. It leaves `.git/rebase-merge/` behind
 * (often holding only `autostash`), and from then on every rebase of that
 * clone fails with "already a rebase-merge directory", so the clone stops
 * syncing for good.
 */
const BRANCH = 'main';

describe('a stale rebase folder', () => {
  let root: string;
  let workspaceDir: string;
  let repo: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-stale-rebase-'));
    ({ workspaceDir, repo } = await seedWorkspace(root));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** The layout the other GitService suites use, with one pushed commit. */
  async function seedWorkspace(root: string): Promise<{ workspaceDir: string; repo: string }> {
    const upstream = path.join(root, 'upstream.git');
    await runGit(root, ['init', '--bare', '-b', BRANCH, upstream]);
    const workspaceDir = path.join(root, 'ws');
    const repo = path.join(workspaceDir, 'knowledge-base');
    await fs.mkdir(workspaceDir, { recursive: true });
    await runGit(root, ['clone', upstream, repo]);
    await runGit(repo, ['config', 'user.email', 'workspace@bevel.test']);
    await runGit(repo, ['config', 'user.name', 'bevel Workspace']);
    await fs.writeFile(path.join(repo, 'a.md'), 'a\n');
    await runGit(repo, ['add', '.']);
    await runGit(repo, ['commit', '-m', 'init']);
    await runGit(repo, ['push', 'origin', BRANCH]);
    return { workspaceDir, repo };
  }

  /** A `rebase-merge/` with only an autostash of an edit to a.md, last touched `ageMs` ago. */
  async function leaveRebaseMerge(ageMs: number): Promise<{ dir: string; autostash: string }> {
    await fs.writeFile(path.join(repo, 'a.md'), 'edited before the restart\n');
    const autostash = await gitOut(repo, ['stash', 'create']);
    await runGit(repo, ['checkout', '--', 'a.md']);
    const dir = path.join(repo, '.git', 'rebase-merge');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'autostash'), `${autostash}\n`);
    const then = new Date(Date.now() - ageMs);
    await fs.utimes(path.join(dir, 'autostash'), then, then);
    await fs.utimes(dir, then, then);
    return { dir, autostash };
  }

  const service = () => new GitService(stubWorkspaceService({ ws: workspaceDir }), stubVersionControlHooks(), testKbContext());

  it('is removed before a sync, and its autostash is kept as a named stash', async () => {
    const { dir, autostash } = await leaveRebaseMerge(24 * 60 * 60_000);

    await service().syncFromRemote('ws');

    await expect(fs.stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await gitOut(repo, ['stash', 'list', '--format=%H %gs'])).toBe(
      `${autostash} hexis: autostash of an interrupted rebase (rebase-merge)`,
    );
    expect(await gitOut(repo, ['symbolic-ref', '--short', 'HEAD'])).toBe(BRANCH);
  });

  it('is left alone while it is younger than the git deadline, as another container may still run it', async () => {
    const { dir } = await leaveRebaseMerge(0);

    await expect(service().syncFromRemote('ws')).rejects.toThrow(/rebase-merge/);

    expect((await fs.readdir(dir)).sort()).toEqual(['autostash']);
    expect(await gitOut(repo, ['stash', 'list'])).toBe('');
  });

  it('is removed once at boot, before the startup phase runs', async () => {
    const { dir } = await leaveRebaseMerge(24 * 60 * 60_000);
    let folderAtStartupPhase: boolean | undefined;
    const core: BootableCore = {
      config: { workspacesRoot: root },
      kbDirName: 'knowledge-base',
      gitService: service(),
      kbStartupRunner: {
        runAll: async () => {
          folderAtStartupPhase = await fs.stat(dir).then(() => true, () => false);
        },
        retryUntilMaintained: () => ({ stop() {} }),
      } as BootableCore['kbStartupRunner'],
      pluginJoinRequestJobs: { startSweeping() {} } as BootableCore['pluginJoinRequestJobs'],
      state: { jobs: { start() {} } },
      startupRetry: null,
    };

    await startCore(core);

    expect(folderAtStartupPhase).toBe(false);
  });
});
