import { primaryBranch } from '../../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../../shared/git-branch-args.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { AuthUser } from '@bevel-software/platform-shared';
import { NodeFs } from '../../../kb-fs/node-fs.js';
import { WorkspaceMutex } from '../../../kb-fs/mutex.js';
import { WorkspaceService } from '../../../workspace/workspace.service.js';
import { KbRepository, repositoryDirFor } from '../../../workspace/kb-repository.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';
import { NodeGitRunner } from '../node-git-runner.js';
import { workspaceIdForBranch } from '../../../../shared/workspace-id.js';
import { newWorkspaceService } from '../../../../__tests__/workspace-service.js';

/**
 * The git layer over a WORKTREE of one repository. Only a default branch has
 * one (a draft has no working copy, 4fa0b2562), so the cases of two drafts
 * committing in their worktrees, or a draft deleted while its worktree is
 * open, went with it. What stays: branches listed from one fetch, and the
 * shared config written only by the repository administrator. Real git.
 */

const execFileAsync = promisify(execFile);
const TARGET = primaryBranch('current-company-state');
/** The suite's default branch is `current-company-state`: a draft has no working copy, so the context must say which branch is the default. */
const kbOf = () => testKbContext({ branchModel: { defaultBranch: 'current-company-state', protectedBranches: ['current-company-state'] } });
const ALICE: AuthUser = { id: 'u-alice', email: 'alice@example.com', name: 'Alice' };

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', gitArgsWithBranchNames('primary', args), {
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
let workspaces: WorkspaceService;
let gitService: GitService;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-git-worktrees-'));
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
  for (const draft of [primaryBranch('alice/a'), primaryBranch('bob/b')]) {
    await git(seed, ['checkout', '-q', '-b', draft, TARGET]);
    await fs.writeFile(path.join(seed, `${draft.replace(/^~primary~/, '').split('/')[0]}.md`), `${draft.replace(/^~primary~/, '')}\n`);
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-m', `on ${draft}`]);
  }
  await git(seed, ['push', '-q', upstream, TARGET, primaryBranch('alice/a'), primaryBranch('bob/b')]);

  const mutex = new WorkspaceMutex();
  const runner = new NodeGitRunner();
  const repository = new KbRepository({
    dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
    kbRepoUrl: () => upstream,
    gitRunner: runner,
  });
  workspaces = newWorkspaceService(
    workspacesRoot, upstream, kbOf(), new NodeFs(), runner, undefined, undefined, repository,
  );
  gitService = new GitService(workspaces, new VersionControlHooks(), kbOf(), mutex, null, runner);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const id = (branch: string) => workspaceIdForBranch(branch);
const checkoutOf = (branch: string) => path.join(workspacesRoot, id(branch), 'knowledge-base');

describe('GitService over worktrees', () => {

  it('lists branches from one fetch of the repository, strictly', async () => {
    await workspaces.getOrCreateForBranch(TARGET);
    const branches = await gitService.listBranches(id(TARGET), { freshFetch: true, strictFetch: true });
    expect(branches.map((b) => b.name).sort()).toEqual([primaryBranch('alice/a'), primaryBranch('bob/b'), TARGET].sort());
    expect(gitService.lastRemoteContact()?.ok).toBe(true);
  });

});

describe('GitService and the repository administrator', () => {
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

  it('writes the shared config as the administrator, and runs everything else as itself', async () => {
    const mutex = new WorkspaceMutex();
    const runner = new NodeGitRunner();
    const repository = new RecordingRepository({
      dir: repositoryDirFor(workspacesRoot, 'knowledge-base'),
      kbRepoUrl: () => upstream,
      gitRunner: runner,
    });
    const recorded = newWorkspaceService(
      workspacesRoot, upstream, kbOf(), new NodeFs(), runner, undefined, undefined, repository,
    );
    const calls: { args: string[]; held: boolean }[] = [];
    const recordingRunner = {
      defaultTimeoutMs: runner.defaultTimeoutMs,
      credentials: runner.credentials,
      run: ((cwd: string, args: string[], opts?: never) => {
        calls.push({ args, held: repository.depth > 0 });
        return runner.run(cwd, args, opts);
      }) as NodeGitRunner['run'],
    };
    const service = new GitService(recorded, new VersionControlHooks(), kbOf(), mutex, null, recordingRunner);
    // Only the default branch has a working copy (a draft has none), so this
    // is the worktree git runs in: a fetch, a commit, a push and a status.
    await recorded.getOrCreateForBranch(TARGET);
    await service.fetch(id(TARGET));
    await fs.writeFile(path.join(checkoutOf(TARGET), 'alice.md'), 'alice edits\n');
    await service.commitFile(id(TARGET), ALICE, 'knowledge-base/alice.md', 'alice edits');
    await service.push(id(TARGET), ALICE);
    await service.status(id(TARGET));

    // The subcommand, past leading `-c key=value` / `-C dir` options.
    const sub = (args: string[]) => {
      let i = 0;
      while (args[i] === '-c' || args[i] === '-C') i += 2;
      return { name: args[i], rest: args.slice(i + 1) };
    };
    const of = (pred: (s: { name: string; rest: string[] }) => boolean) => calls.filter((c) => pred(sub(c.args)));

    // The config is the one file git refuses a second writer of: every write
    // to it (the upstream stamp, the committer's name and email, a branch
    // delete that drops the branch's section) is the administrator's. The
    // refs, packed-refs and the objects git locks itself, so a fetch, a
    // commit, a push, a merge and a read run as any worktree's git would.
    const configRead = (rest: string[]) => rest.some((a) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a));
    const shared = [
      ...of((s) => s.name === 'config' && !configRead(s.rest)),
      ...of((s) => s.name === 'branch' && s.rest.some((a) => a === '-D' || a === '-d')),
    ];
    const own = [
      ...of((s) => s.name === 'fetch'),
      ...of((s) => s.name === 'commit'),
      ...of((s) => s.name === 'merge'),
      ...of((s) => s.name === 'push' && !s.rest.includes('-u')),
      ...of((s) => s.name === 'status'),
      ...of((s) => s.name === 'config' && configRead(s.rest)),
    ];
    for (const name of ['fetch', 'config', 'commit', 'push', 'status']) {
      expect(calls.some((c) => sub(c.args).name === name), name).toBe(true);
    }
    expect(of((s) => s.name === 'config' && s.rest.includes('--replace-all')).length).toBeGreaterThan(0);
    expect(shared.length).toBeGreaterThan(0);
    for (const c of shared) expect(c.held, c.args.join(' ')).toBe(true);
    for (const c of own) expect(c.held, c.args.join(' ')).toBe(false);
  });
});
