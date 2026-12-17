import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { newKbStartupRunner, newWorkspaceService } from '../../../__tests__/workspace-service.js';
import type { KbContext } from '../../../shared/kb-context.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { NodeGitRunner } from '../../version-control/git/node-git-runner.js';
import { NO_GIT_CREDENTIALS } from '../../../shared/git.contract.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import { repositoryDirOf, repositoryKeyOfDir } from '../../../shared/repository-dirs.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { KbRepository, repositoryDirFor } from '../kb-repository.js';
import { KbRepositories } from '../kb-repositories.js';
import { FloatingReads, GitStoreObjects, perRepository } from '../index.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * A deployment with TWO repositories: its first, whose default branch is
 * `main`, and `docs`, whose default branch is `trunk`. A branch of `docs` is
 * named `~docs~<branch>` and its working copy is a worktree of the docs
 * repository, never of the first. Real git throughout, with two local bare
 * repositories as the two remotes.
 */

const execFileAsync = promisify(execFile);

/** A path as git prints it: `C:/x/y` on Windows, where node writes `C:\x\y`. */
const asGit = (p: string): string => p.replace(/\\/g, '/');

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

const KB = 'knowledge-base';
const DOCS_TRUNK = '~docs~trunk';
const DOCS_DRAFT = '~docs~alice/x';

let root: string;
let workspacesRoot: string;
/** The first repository's remote, and the docs repository's. */
let firstRemote: string;
let docsRemote: string;
/** Where each repository lives on this deployment's disk. */
let firstRepository: string;
let docsRepository: string;
let svc: WorkspaceService;
let runner: NodeGitRunner;
let first: KbRepository;
let repositories: KbRepositories;
let kb: KbContext;
/** The repositories the deployment has beside its first. */
let otherKeys: string[];

/** A bare remote with one commit on `branch`, holding `file` (its text ends in no line break, so no checkout rewrites it). */
async function remoteWith(name: string, branch: string, file: string, text: string): Promise<string> {
  const remote = path.join(root, `${name}.git`);
  await git(root, ['init', '--bare', '-b', branch, remote]);
  const seed = path.join(root, `.seed-${name}`);
  await fs.mkdir(seed);
  await git(seed, ['init', '-b', branch]);
  await git(seed, ['remote', 'add', 'origin', remote]);
  await fs.writeFile(path.join(seed, file), text);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-m', `init ${name}`]);
  await git(seed, ['push', '-q', 'origin', branch]);
  return remote;
}

const tipOf = async (remote: string, branch: string): Promise<string> => (await git(remote, ['rev-parse', `refs/heads/${branch}`])).trim();
const checkoutOf = (branch: string): string => path.join(workspacesRoot, workspaceIdForBranch(branch), KB);
/** The repository a working copy is a worktree of: the folder its `.git` file names lies in it. */
const repositoryBehind = async (checkout: string): Promise<string> =>
  path.resolve(checkout, (await git(checkout, ['rev-parse', '--git-common-dir'])).trim());

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-several-repositories-')));
  workspacesRoot = path.join(root, 'workspaces');
  await fs.mkdir(workspacesRoot, { recursive: true });
  firstRemote = await remoteWith('first', primaryBranch('main'), 'first.md', 'of the first repository');
  docsRemote = await remoteWith('docs', 'trunk', 'docs.md', 'of the docs repository');
  // A draft of the docs repository, made from its default branch and holding nothing of its own yet.
  await git(docsRemote, ['branch', primaryBranch('alice/x'), 'trunk']);

  // As the composition root wires them: the runner reads the repository from
  // the folder a command runs in, and each repository has a folder of its own.
  runner = new NodeGitRunner(undefined, NO_GIT_CREDENTIALS, { keyOfDir: repositoryKeyOfDir, credentialsOf: () => NO_GIT_CREDENTIALS });
  firstRepository = repositoryDirFor(workspacesRoot, KB);
  docsRepository = repositoryDirOf(firstRepository, 'docs');
  first = new KbRepository({ dir: firstRepository, kbRepoUrl: () => firstRemote, gitRunner: runner });
  otherKeys = ['docs'];
  repositories = new KbRepositories(first, {
    otherKeys: () => otherKeys,
    // Any repository but `docs` is at an address nothing answers at.
    make: (key) =>
      new KbRepository({
        key,
        dir: repositoryDirOf(firstRepository, key),
        kbRepoUrl: () => (key === 'docs' ? docsRemote : path.join(root, 'nothing-here.git')),
        gitRunner: runner,
      }),
  });
  kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
  kb.applyRepositories(new Map([['docs', 'trunk']]));
  svc = newWorkspaceService(workspacesRoot, firstRemote, kb, new NodeFs(), runner, undefined, undefined, repositories);
  // As the composition root wires it: a draft is read from its own repository, never from a working copy.
  svc.readCheckoutlessFromStore(new NodeFs(), perRepository(repositories, (repository) => new GitStoreObjects(runner, repository.dir)));
  svc.readDraftsOverDefaultBranch(perRepository(repositories, (repository) => new FloatingReads(runner, repository.dir)));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A server's start, as the composition root wires it. */
const newStartup = () =>
  newKbStartupRunner({
    gitRunner: runner,
    kbRepoUrl: () => firstRemote,
    workspacesRoot,
    kbDirName: KB,
    defaultBranch: () => kb.defaultBranchOfRepository(first.key),
    protectedBranches: () => [kb.defaultBranchOfRepository(first.key)].filter(Boolean),
    steps: [],
    repository: first,
    repositories,
    defaultBranchOfRepository: (key) => kb.defaultBranchOfRepository(key),
  });

describe('WorkspaceService over several repositories', () => {
  it('opens a branch of another repository as a worktree of THAT repository', async () => {
    const info = await svc.getOrCreateForBranch(DOCS_TRUNK);

    expect(info.id).toBe('~docs~trunk');
    expect(asGit(info.absolutePath)).toBe(asGit(path.join(workspacesRoot, '~docs~trunk')));
    const checkout = checkoutOf(DOCS_TRUNK);
    expect(asGit(await repositoryBehind(checkout))).toBe(asGit(docsRepository));
    // On git's own name for the branch, at the docs remote's commit, with the docs repository's files.
    expect((await git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('trunk');
    expect((await git(checkout, ['rev-parse', 'HEAD'])).trim()).toBe(await tipOf(docsRemote, 'trunk'));
    expect(await svc.readFile(info.id, `${KB}/docs.md`)).toBe('of the docs repository');
    await expect(fs.access(path.join(checkout, 'first.md'))).rejects.toThrow();
    // The first repository was not asked for anything: it has not even been made.
    await expect(fs.access(firstRepository)).rejects.toThrow();
  });

  it('a file written and committed there lands in the docs remote, and not in the first', async () => {
    const firstMainBefore = await tipOf(firstRemote, primaryBranch('main'));
    const { id } = await svc.getOrCreateForBranch(DOCS_TRUNK);
    await svc.getOrCreateForBranch(primaryBranch('main'));

    await svc.writeFile(id, `${KB}/Notes/Page.md`, '# A page of the docs\n');
    const checkout = checkoutOf(DOCS_TRUNK);
    await git(checkout, ['add', '-A']);
    await git(checkout, ['commit', '-q', '-m', 'Add a page']);
    // Pushed as the git layer pushes: the branch reference in the arguments, the runner giving git its name.
    await runner.run(checkout, ['push', '--quiet', 'origin', DOCS_TRUNK]);

    expect(await git(docsRemote, ['show', 'trunk:Notes/Page.md'])).toBe('# A page of the docs\n');
    expect(await tipOf(docsRemote, 'trunk')).toBe((await git(checkout, ['rev-parse', 'HEAD'])).trim());
    // Nothing reached the first remote: its `main` is where it was, and it has no `trunk`.
    expect(await tipOf(firstRemote, primaryBranch('main'))).toBe(firstMainBefore);
    await expect(git(firstRemote, ['show', 'main:Notes/Page.md'])).rejects.toThrow();
    expect((await git(firstRemote, ['for-each-ref', '--format=%(refname)'])).trim()).toBe('refs/heads/main');
    // Nor the first repository's working copy of `main`.
    await expect(fs.access(path.join(checkoutOf(primaryBranch('main')), 'Notes', 'Page.md'))).rejects.toThrow();
    expect((await git(checkoutOf(primaryBranch('main')), ['status', '--porcelain'])).trim()).toBe('');
  });

  it("a draft of another repository stands on that repository's default branch, read from that repository with no working copy", async () => {
    // The docs repository is there once its default branch is.
    await svc.getOrCreateForBranch(DOCS_TRUNK);
    const { id } = await svc.getOrCreateForBranch(DOCS_DRAFT);

    expect(id).toBe('~docs~alice%2Fx');
    await expect(fs.access(checkoutOf(DOCS_DRAFT))).rejects.toThrow();
    // Forked from docs `trunk`: it is at its commit in the docs repository, none of the first repository's `main`.
    const docsTrunk = await tipOf(docsRemote, 'trunk');
    expect((await git(docsRepository, ['rev-parse', `refs/remotes/origin/alice/x`])).trim()).toBe(docsTrunk);
    expect(docsTrunk).not.toBe(await tipOf(firstRemote, primaryBranch('main')));
    expect(await svc.readFile(id, `${KB}/docs.md`)).toBe('of the docs repository');
    // The default branch the draft is read over is its own repository's, not the deployment's first.
    expect(await svc.defaultBranchHead(DOCS_DRAFT)).toBe(docsTrunk);
    await svc.getOrCreateForBranch(primaryBranch('main'));
    expect(await svc.defaultBranchHead()).toBe(await tipOf(firstRemote, primaryBranch('main')));
  });

  it('lists the branches of both repositories as references', async () => {
    await svc.getOrCreateForBranch(primaryBranch('main'));
    await svc.getOrCreateForBranch(DOCS_TRUNK);
    await svc.getOrCreateForBranch(DOCS_DRAFT);

    // What is on disk, for a server that has just started: the default branches only; a draft has no working copy.
    expect((await svc.listClonedWorkspaces()).map((w) => w.branch).sort()).toEqual([primaryBranch('main'), '~docs~trunk'].sort());
    // A working copy that stands in for "any of the first repository's" is one of the first.
    expect(await svc.findAnyWorkspaceId()).toBe(primaryBranch('main'));
  });

  it("leaves the first repository's own branch as it was", async () => {
    const firstMain = await tipOf(firstRemote, primaryBranch('main'));
    await svc.getOrCreateForBranch(primaryBranch('main'));
    await svc.getOrCreateForBranch(DOCS_TRUNK);
    await svc.getOrCreateForBranch(DOCS_DRAFT);
    // A draft has no working copy to remove; the other repository's default branch has one.
    await svc.deleteWorkspace(workspaceIdForBranch(DOCS_TRUNK));

    const main = checkoutOf(primaryBranch('main'));
    expect(asGit(await repositoryBehind(main))).toBe(asGit(firstRepository));
    expect((await git(main, ['rev-parse', 'HEAD'])).trim()).toBe(firstMain);
    expect(await svc.readFile(primaryBranch('main'), `${KB}/first.md`)).toBe('of the first repository');
    await expect(fs.access(path.join(main, 'docs.md'))).rejects.toThrow();
    // The first repository knows its own branch and nothing of the other's. Git 2.48 and later
    // also write `refs/remotes/origin/HEAD` on the first fetch, a symbolic ref to origin's default
    // branch and no branch: it is not counted.
    const firstRefs = (await git(firstRepository, ['for-each-ref', '--format=%(refname)%09%(symref)', 'refs/heads', 'refs/remotes']))
      .split('\n')
      .map((line) => line.split('\t'))
      .filter(([name, symref]) => name && !symref)
      .map(([name]) => name);
    expect(firstRefs.sort()).toEqual([
      'refs/heads/main',
      'refs/remotes/origin/main',
    ]);
    expect(await tipOf(firstRemote, primaryBranch('main'))).toBe(firstMain);
    // The docs working copy went from the docs repository; the docs repository still knows its branches, the first its own.
    await expect(fs.access(checkoutOf(DOCS_TRUNK))).rejects.toThrow();
    await expect(fs.access(checkoutOf(DOCS_DRAFT))).rejects.toThrow();
    expect((await git(docsRepository, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/trunk'])).trim()).toBe('refs/remotes/origin/trunk');
    expect((await svc.listClonedWorkspaces()).map((w) => w.branch)).toEqual([primaryBranch('main')]);
  });

  it('a start gives the default branch of every other repository a working copy, and one that cannot be made does not fail it', async () => {
    // `wiki` is at an address nothing answers at.
    otherKeys = ['docs', 'wiki'];
    kb.applyRepositories(new Map([['docs', 'trunk'], ['wiki', primaryBranch('main')]]));
    const startup = newStartup();

    await startup.runAll();

    expect(startup.lastFailure()).toBeNull();
    const checkout = checkoutOf(DOCS_TRUNK);
    expect(asGit(await repositoryBehind(checkout))).toBe(asGit(docsRepository));
    expect((await git(checkout, ['rev-parse', 'HEAD'])).trim()).toBe(await tipOf(docsRemote, 'trunk'));
    // The workspace service finds it there, as it finds the first repository's.
    expect((await svc.listClonedWorkspaces()).map((w) => w.branch)).toContain(DOCS_TRUNK);
    await expect(fs.access(checkoutOf('~wiki~main'))).rejects.toThrow();

    // A repository added while the server runs is prepared when asked, the ones already made left alone.
    const trunkBefore = (await git(checkout, ['rev-parse', 'HEAD'])).trim();
    otherKeys = ['docs'];
    await startup.prepareOtherRepositories({ onlyNew: true });
    expect((await git(checkout, ['rev-parse', 'HEAD'])).trim()).toBe(trunkBefore);

    // The next start finds the working copy made and keeps it: the first
    // repository's phase does not take it for a clone of another repository.
    await startup.runAll();
    expect(startup.lastFailure()).toBeNull();
    expect(asGit(await repositoryBehind(checkout))).toBe(asGit(docsRepository));
    expect((await git(checkout, ['rev-parse', 'HEAD'])).trim()).toBe(trunkBefore);
    expect(await svc.readFile(workspaceIdForBranch(DOCS_TRUNK), `${KB}/docs.md`)).toBe('of the docs repository');
  });

  it('a repository with nothing in it is started on its host, and can be opened and written to', async () => {
    await fs.rm(docsRemote, { recursive: true, force: true });
    await git(root, ['init', '--bare', '-b', 'trunk', docsRemote]);

    await newStartup().prepareOtherRepositories({ onlyNew: true });

    expect((await git(docsRemote, ['log', '--format=%s', 'trunk'])).trim()).toBe('Start the repository');
    const { id } = await svc.getOrCreateForBranch(DOCS_TRUNK);
    await svc.writeFile(id, `${KB}/snt/Skills/page.md`, 'first');
    expect(await svc.readFile(id, `${KB}/snt/Skills/page.md`)).toBe('first');
    // Asked again, also by another server: it is left as it is.
    const tip = await tipOf(docsRemote, 'trunk');
    await newStartup().prepareOtherRepositories();
    expect(await tipOf(docsRemote, 'trunk')).toBe(tip);
  });

  it('a repository that has branches, and not the one asked for, is not given it', async () => {
    kb.applyRepositories(new Map([['docs', 'elsewhere']]));
    await newStartup().prepareOtherRepositories({ onlyNew: true });
    expect((await git(docsRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n')).not.toContain('elsewhere');
  });

  it('a branch of a repository the deployment does not have does not exist', async () => {
    await expect(svc.getOrCreateForBranch('~wiki~main')).rejects.toBeInstanceOf(BranchNotFoundError);
    await expect(svc.openForReading('~wiki~main')).rejects.toBeInstanceOf(BranchNotFoundError);
    expect(await svc.isBranchMissing('~wiki~main')).toBe(true);
    // Nothing was made for it.
    expect(await fs.readdir(workspacesRoot)).toEqual([]);
    // A branch the docs repository does not have is asked of the DOCS remote: `main` is the first's, not its.
    expect(await svc.isBranchMissing('~docs~main')).toBe(true);
    expect(await svc.isBranchMissing(DOCS_TRUNK)).toBe(false);
    expect(await svc.isBranchMissing(primaryBranch('main'))).toBe(false);
  });
});
