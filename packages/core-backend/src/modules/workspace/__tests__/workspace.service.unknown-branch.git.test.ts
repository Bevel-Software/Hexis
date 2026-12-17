import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { WorkspaceService } from '../workspace.service.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { FloatingReads, GitStoreObjects } from '../index.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', gitArgsWithBranchNames('primary', args), {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com',
    },
  });
}

/**
 * Origin answering "I have no such ref" is ONE git failure with two stories,
 * and which one the platform tells depends on whether it has ever heard of
 * the name. A branch it cloned or listed is a branch that was DELETED (410).
 * A name nothing has ever shown it is not a branch at all (404) — telling
 * that caller their typo "no longer exists on the remote" states, falsely,
 * that it once did.
 */
describe('WorkspaceService — a branch origin does not have', () => {
  let root: string;
  let workspacesRoot: string;
  let upstream: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-unknown-branch-'));
    workspacesRoot = path.join(root, 'workspaces');
    await fs.mkdir(workspacesRoot, { recursive: true });

    upstream = path.join(root, 'upstream.git');
    await runGit(root, ['init', '--bare', '-b', primaryBranch('target-company-state'), upstream]);

    const seed = path.join(root, '.seed');
    await fs.mkdir(seed);
    await runGit(seed, ['init', '-b', primaryBranch('target-company-state')]);
    await runGit(seed, ['remote', 'add', 'origin', upstream]);
    await fs.writeFile(path.join(seed, 'marker.txt'), 'on-target', 'utf-8');
    await runGit(seed, ['add', '.']);
    await runGit(seed, ['commit', '-m', 'init target']);
    await runGit(seed, ['checkout', '-b', primaryBranch('alice/draft')]);
    await fs.writeFile(path.join(seed, 'marker.txt'), 'on-draft', 'utf-8');
    await runGit(seed, ['commit', '-am', 'draft change']);
    await runGit(seed, ['push', 'origin', primaryBranch('target-company-state'), primaryBranch('alice/draft')]);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  /** Delete a branch on the git host, as a teammate or a merge would. */
  const deleteOnHost = (branch: string): Promise<void> => runGit(upstream, ['branch', '-D', branch]);

  /** As the composition root builds it: a draft is read from the repository, never from a working copy. */
  const service = (repoUrl = upstream): WorkspaceService => {
    const svc = newWorkspaceService(workspacesRoot, repoUrl, testKbContext(), new NodeFs());
    const repositoryDir = path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'primary', 'knowledge-base.git');
    svc.readCheckoutlessFromStore(new NodeFs(), new GitStoreObjects(new NodeGitRunner(), repositoryDir));
    svc.readDraftsOverDefaultBranch(new FloatingReads(new NodeGitRunner(), repositoryDir));
    return svc;
  };

  it('a name nothing has ever cloned or listed is a 404 that names only the branch', async () => {
    const svc = service();

    await expect(svc.getOrCreateForBranch('nobody/never-made-this')).rejects.toMatchObject({
      name: 'BranchNotFoundError',
      status: 404,
      message: `There is no branch named nobody/never-made-this. A branch belongs to the repository of a space: when several spaces could hold it, name the space (\`space\`) or a file in it.`,
      payload: { kind: 'branch-not-found', branch: 'nobody/never-made-this' },
    });
  });

  /**
   * The second defect on this ticket. A bootstrap that fails to clone used to
   * leave its workspace directory behind, and a directory named after a branch
   * is one of the ways the platform remembers having KNOWN a branch. So the
   * first attempt at a typo answered 404 and then quietly created the evidence
   * that turned every later attempt into 410 — the reader was told a branch
   * they had invented "no longer exists on the remote".
   */
  it('leaves nothing on disk when the clone fails, so a second attempt is still a 404', async () => {
    const svc = service();

    await expect(svc.getOrCreateForBranch('nobody/never-made-this')).rejects.toMatchObject({
      name: 'BranchNotFoundError',
      status: 404,
    });
    // The failed bootstrap rolled back completely — not the clone directory,
    // not the workspace shell around it.
    expect(await fs.readdir(workspacesRoot)).toEqual([]);

    // The same name again, on the same instance that has now already failed on
    // it once. Nothing about the first failure may change this answer.
    await expect(svc.getOrCreateForBranch('nobody/never-made-this')).rejects.toMatchObject({
      name: 'BranchNotFoundError',
      status: 404,
      message: `There is no branch named nobody/never-made-this. A branch belongs to the repository of a space: when several spaces could hold it, name the space (\`space\`) or a file in it.`,
      payload: { kind: 'branch-not-found', branch: 'nobody/never-made-this' },
    });
    expect(await fs.readdir(workspacesRoot)).toEqual([]);
  });

  it('does not count a bare directory with no clone in it as a branch it knew', async () => {
    // A shell left by an older process (one that crashed mid-bootstrap, or that
    // predates the rollback above). The "have I heard of this branch" probe asks
    // for a COMPLETED clone, so a directory with no `.git` under it is absence:
    // the honest 404 survives whatever is lying around the workspaces root.
    await fs.mkdir(path.join(workspacesRoot, workspaceIdForBranch('nobody/never-made-this')), { recursive: true });

    await expect(service().getOrCreateForBranch('nobody/never-made-this')).rejects.toMatchObject({
      name: 'BranchNotFoundError',
      status: 404,
    });
  });

  // A draft is read from the repository (4fa0b2562). A draft the host no longer has is no branch: 404
  // `BranchNotFoundError`, whether a listing showed it, it was opened before, or the process restarted since.
  // The 410 `RemoteBranchGoneError` was a working copy's answer, and the clone that remembered a branch is gone.
  it('a draft a listing showed us, and origin no longer has, is a 404 that names only the branch', async () => {
    const svc = service();
    svc.noteBranchesListed([primaryBranch('target-company-state'), primaryBranch('alice/draft')]);
    await deleteOnHost(primaryBranch('alice/draft'));

    await expect(svc.getOrCreateForBranch(primaryBranch('alice/draft'))).rejects.toMatchObject({
      name: 'BranchNotFoundError',
      status: 404,
      payload: { kind: 'branch-not-found', branch: primaryBranch('alice/draft') },
    });
    expect(await fs.readdir(workspacesRoot)).toEqual([]);
  });

  it('a draft opened before, then deleted on the host, is a 404, on the same instance and after a restart', async () => {
    const svc = service();
    svc.noteBranchesListed([primaryBranch('target-company-state'), primaryBranch('alice/draft')]);
    await svc.getOrCreateForBranch(primaryBranch('alice/draft'));
    await deleteOnHost(primaryBranch('alice/draft'));
    // The repository learns it at its next fetch, which prunes (the sync's); until then it reads its last copy.
    await runGit(path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'primary', 'knowledge-base.git'), ['fetch', '--prune', '--quiet', 'origin']);

    for (const asked of [svc, service()]) {
      await expect(asked.getOrCreateForBranch(primaryBranch('alice/draft'))).rejects.toMatchObject({
        name: 'BranchNotFoundError',
        status: 404,
        message: 'There is no branch named alice/draft.',
      });
    }
    expect(await fs.readdir(workspacesRoot)).toEqual([]);
  });

  it('a draft that exists opens with no working copy and reads its own commit', async () => {
    const svc = service();
    const info = await svc.getOrCreateForBranch(primaryBranch('alice/draft'));
    expect(info.id).toBe(workspaceIdForBranch(primaryBranch('alice/draft')));
    expect(await svc.readFile(info.id, 'marker.txt')).toBe('on-draft');
    expect(await fs.readdir(workspacesRoot)).toEqual([]);
  });

  it('an unreachable remote is no 404 — it is our failure, not the branch’s', async () => {
    const svc = service(path.join(root, 'no-such-repo.git'));

    const err = await svc.getOrCreateForBranch(primaryBranch('alice/draft')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    // No domain status at all: the routes answer 500 and the operator reads the log.
    expect((err as { status?: number }).status).toBeUndefined();
  });
});
