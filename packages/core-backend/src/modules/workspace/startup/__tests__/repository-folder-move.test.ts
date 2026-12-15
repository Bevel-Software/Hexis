import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../../../version-control/index.js';
import { KbRepository, formerRepositoryDirFor, repositoryDirFor } from '../../index.js';
import { newKbStartupRunner } from '../../../../__tests__/workspace-service.js';
import { primaryBranch, primaryWorkspaceId } from '../../../../__tests__/branch-refs.js';
import { repositoryDirOf } from '../../../../shared/repository-dirs.js';
import { branchRefFor, workspaceIdForBranch } from '../../../../shared/workspace-id.js';

/**
 * The first repository's folder follows the rule of every repository
 * (`.kb-repositories/primary/<kb>.git`): a folder a release before kept at
 * the former place is moved at the start of the start-up phase, and every
 * checkout that names the old place is repaired. Real git, real folders.
 */

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout.trim();
const KB = 'knowledge-base';
const there = (p: string) => fs.stat(p).then(() => true, () => false);

let root: string;
let workspacesRoot: string;
let upstream: string;

async function seedUpstream(dir: string, branches: string[]): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await git(dir, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(dir, 'page.md'), 'Kept');
  await git(dir, 'add', '.');
  await git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Seed');
  for (const branch of branches) await git(dir, 'branch', branch);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'repository-folder-move-'));
  workspacesRoot = path.join(root, 'workspaces');
  upstream = path.join(root, 'upstream');
  await seedUpstream(upstream, ['alice/a']);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const checkout = (name: string) => path.join(workspacesRoot, primaryWorkspaceId(name), KB);

/**
 * A deployment as a release before left it: the repository at `former`, the
 * checkouts of `main` and `alice/a` its worktrees, an unsaved change in
 * each. `main` is the default branch, the one kind that keeps a working
 * copy; `alice/a` is a draft, whose working copy the start folds into the
 * repository once it can reach it.
 */
async function oldLayout(override?: string) {
  const gitRunner = new NodeGitRunner();
  const former = formerRepositoryDirFor(workspacesRoot, KB, override);
  const now = repositoryDirFor(workspacesRoot, KB, override);
  const old = new KbRepository({ dir: former, kbRepoUrl: () => upstream, gitRunner });
  await old.ensure();
  for (const name of ['main', 'alice/a']) await old.addWorktree(primaryBranch(name), checkout(name));
  await fs.writeFile(path.join(checkout('alice/a'), 'page.md'), 'Edited, not committed');
  await fs.writeFile(path.join(checkout('alice/a'), 'unsaved.md'), 'Not lost');
  await fs.writeFile(path.join(checkout('main'), 'main-unsaved.md'), 'Not lost either');
  const repository = new KbRepository({ dir: now, kbRepoUrl: () => upstream, gitRunner });
  const run = () =>
    newKbStartupRunner({
      gitRunner, repository, formerRepositoryDir: former, kbRepoUrl: () => upstream, workspacesRoot,
      kbDirName: KB,
      defaultBranch: () => primaryBranch('main'), protectedBranches: () => [primaryBranch('main')],
      steps: [],
    }).runAll();
  return { former, now, repository, run, gitRunner };
}

/** The folder a checkout's `.git` file names. */
const gitfileOf = async (dir: string) => (await fs.readFile(path.join(dir, '.git'), 'utf8')).replace(/^gitdir: /, '').trim();

async function expectWorkingAt(repositoryDir: string) {
  // The default branch's working copy, repaired to the repository's place, its unsaved change kept:
  // committed at the start, as what an earlier release saved and never committed is (fab5d0547).
  expect(await git(checkout('main'), 'branch', '--show-current')).toBe('main');
  expect(path.relative(repositoryDir, await gitfileOf(checkout('main'))).startsWith('..')).toBe(false);
  const gitdir = await git(checkout('main'), 'rev-parse', '--absolute-git-dir');
  expect(await fs.realpath(path.dirname(path.dirname(gitdir)))).toBe(await fs.realpath(repositoryDir));
  expect(await git(checkout('main'), 'status', '--porcelain')).toBe('');
  expect(await git(checkout('main'), 'show', 'HEAD:main-unsaved.md')).toBe('Not lost either');
  await expectDraftFoldedIn();
}

/** The draft's working copy, repaired and folded in: its unsaved change on the host, the working copy gone. */
async function expectDraftFoldedIn() {
  expect(await there(checkout('alice/a'))).toBe(false);
  expect(await git(upstream, 'show', 'alice/a:page.md')).toBe('Edited, not committed');
  expect(await git(upstream, 'show', 'alice/a:unsaved.md')).toBe('Not lost');
  expect(await git(upstream, 'log', '-1', '--format=%s', 'alice/a')).toBe('Keep the changes saved before the upgrade');
}

describe('where the first repository is', () => {
  it('is .kb-repositories/primary/<kb>.git under the override, or beside the workspaces root', () => {
    expect(repositoryDirFor('/data/workspaces', KB, '/data/backups')).toBe(
      path.join('/data/backups', '.kb-repositories', 'primary', `${KB}.git`),
    );
    expect(repositoryDirFor('/data/workspaces', KB)).toBe(
      path.join('/data/workspaces.repository', '.kb-repositories', 'primary', `${KB}.git`),
    );
  });

  it('was .kb-repository/<kb>.git under the override, or <workspaces root>.repository/<kb>.git', () => {
    expect(formerRepositoryDirFor('/data/workspaces', KB, '/data/backups')).toBe(path.join('/data/backups', '.kb-repository', `${KB}.git`));
    expect(formerRepositoryDirFor('/data/workspaces', KB)).toBe(path.join('/data/workspaces.repository', `${KB}.git`));
  });

  it('follows the rule of every repository: the folder of its key beside the others', () => {
    const first = repositoryDirFor('/data/workspaces', KB, '/data/backups');
    expect(repositoryDirOf(first, 'primary')).toBe(first);
    expect(repositoryDirOf(repositoryDirOf(first, 'docs'), 'primary')).toBe(first);
  });
});

describe('the start-up phase moves the first repository from where a release before kept it', () => {
  it('moves the folder, repairs both checkouts, and keeps the unsaved change', async () => {
    const f = await oldLayout();
    const tip = await git(checkout('alice/a'), 'rev-parse', 'HEAD');
    await f.run();
    expect(await there(f.former)).toBe(false);
    expect(await there(path.join(f.now, 'HEAD'))).toBe(true);
    await expectWorkingAt(f.now);
    // The draft's change was committed on top of where its working copy was.
    expect(await git(upstream, 'rev-parse', 'alice/a^')).toBe(tip);
    expect(await f.repository.listWorktrees()).toEqual(expect.arrayContaining([checkout('main')]));
    expect(await f.repository.listWorktrees()).not.toContain(checkout('alice/a'));
    // A commit in the repaired checkout of the default branch lands in the repository at its new place.
    await fs.writeFile(path.join(checkout('main'), 'after-move.md'), 'Written after the move');
    await git(checkout('main'), 'add', '.');
    await git(checkout('main'), '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'After the move');
    expect(await git(f.now, 'show', `refs/heads/main:after-move.md`)).toBe('Written after the move');
    expect(await git(f.now, 'show', `refs/heads/main:main-unsaved.md`)).toBe('Not lost either');
  });

  it('moves the folder from .kb-repository under the override, and takes the empty folder away', async () => {
    const backups = path.join(root, 'backups');
    const f = await oldLayout(backups);
    await f.run();
    expect(await there(f.former)).toBe(false);
    expect(await there(path.join(backups, '.kb-repository'))).toBe(false);
    expect(f.now).toBe(path.join(backups, '.kb-repositories', 'primary', `${KB}.git`));
    await expectWorkingAt(f.now);
  });

  it('changes nothing at a second start', async () => {
    const f = await oldLayout();
    await f.run();
    const snapshot = async () => ({
      repositoryRoot: (await fs.readdir(`${workspacesRoot}.repository`, { recursive: true })).filter((p) => !p.includes('objects')).sort(),
      gitfiles: await Promise.all(['main'].map((name) => gitfileOf(checkout(name)))),
      workspaces: (await fs.readdir(workspacesRoot)).sort(),
    });
    const before = await snapshot();
    const info = vi.spyOn(console, 'info');
    await f.run();
    expect(await snapshot()).toEqual(before);
    expect(info.mock.calls.flat().join('\n')).not.toMatch(/moved the repository folder|where the repository is now/);
    await expectWorkingAt(f.now);
  });

  it('repairs the checkouts when the folder was moved but they still name the old place', async () => {
    const f = await oldLayout();
    // A start that crashed between the move and the repair.
    await fs.mkdir(path.dirname(f.now), { recursive: true });
    await fs.rename(f.former, f.now);
    await expect(git(checkout('alice/a'), 'status', '--porcelain')).rejects.toThrow();
    await f.run();
    expect(await there(f.former)).toBe(false);
    await expectWorkingAt(f.now);
  });

  it('moves nothing and says so when both folders are there', async () => {
    const f = await oldLayout();
    // A folder at the new place too: made by hand, or a copy someone started.
    const beside = new KbRepository({ dir: f.now, kbRepoUrl: () => upstream, gitRunner: f.gitRunner });
    await beside.ensure();
    const gitfile = await gitfileOf(checkout('main'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await f.run();
    expect(warn.mock.calls.flat().join('\n')).toContain(`the repository folder "${f.former}" was not moved`);
    expect(await there(path.join(f.former, 'HEAD'))).toBe(true);
    // The default branch's checkout, and its unsaved change, are where they were.
    expect(await gitfileOf(checkout('main'))).toBe(gitfile);
    expect(await fs.readFile(path.join(checkout('main'), 'main-unsaved.md'), 'utf8')).toBe('Not lost either');
    expect(await git(checkout('main'), 'show', 'HEAD:main-unsaved.md')).toBe('Not lost either');
    // The draft's working copy, a worktree of the folder that was not moved, is folded in all the same: its change is on the host.
    await expectDraftFoldedIn();
  });

  it('leaves a checkout of another repository alone', async () => {
    const f = await oldLayout();
    const docsUpstream = path.join(root, 'docs-upstream');
    await seedUpstream(docsUpstream, []);
    const docsDir = repositoryDirOf(f.now, 'docs');
    const docs = new KbRepository({ key: 'docs', dir: docsDir, kbRepoUrl: () => docsUpstream, gitRunner: f.gitRunner });
    await docs.ensure();
    const docsCheckout = path.join(workspacesRoot, workspaceIdForBranch(branchRefFor('docs', 'main')), KB);
    await docs.addWorktree(branchRefFor('docs', 'main'), docsCheckout);
    await fs.writeFile(path.join(docsCheckout, 'draft.md'), 'Docs, not committed');
    const docsGitfile = await gitfileOf(docsCheckout);
    expect(docsGitfile.split(path.sep)).toEqual(expect.arrayContaining(['.kb-repositories', 'docs']));
    const record = path.join(await git(docsCheckout, 'rev-parse', '--absolute-git-dir'), 'gitdir');
    const docsRecord = await fs.readFile(record, 'utf8');
    const runner = vi.spyOn(f.gitRunner, 'run');
    await f.run();
    await expectWorkingAt(f.now);
    expect(await gitfileOf(docsCheckout)).toBe(docsGitfile);
    expect(await fs.readFile(record, 'utf8')).toBe(docsRecord);
    expect(await git(docsCheckout, 'status', '--porcelain')).toBe('?? draft.md');
    // The phase puts its credential and config options before the command.
    const repairs = runner.mock.calls.filter(([, args]) => args.some((a, i) => a === 'worktree' && args[i + 1] === 'repair'));
    expect(repairs.length).toBeGreaterThan(0);
    for (const [, args] of repairs) expect(args).not.toContain(docsCheckout);
  });
});
