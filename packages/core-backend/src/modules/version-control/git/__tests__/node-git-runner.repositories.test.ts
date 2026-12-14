import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../node-git-runner.js';
import { GitRunError, gitCredentials, type GitRepositories } from '../../../../shared/git.contract.js';
import { repositoryDirOf, repositoryKeyOfDir } from '../../../../shared/repository-dirs.js';
import { branchRefFor } from '../../../../shared/workspace-id.js';

/**
 * Real git, in two repositories of one deployment: the first, and one with
 * the key `docs`. What is under test is that a command reaches the right
 * repository's branch and carries the right repository's credential from
 * nothing but the folder it runs in.
 */
describe('NodeGitRunner with several repositories', () => {
  let root: string;
  let primaryDir: string;
  let docsDir: string;

  const repositories: GitRepositories = {
    keyOfDir: repositoryKeyOfDir,
    credentialsOf: (key) => gitCredentials('x-access-token', `token-of-${key}`),
  };
  const runner = () => new NodeGitRunner(undefined, gitCredentials('x-access-token', 'token-of-primary'), repositories);

  const commitOn = async (dir: string, branch: string, file: string) => {
    const plain = new NodeGitRunner();
    await fs.mkdir(dir, { recursive: true });
    await plain.run(dir, ['init', `--initial-branch=${branch}`]);
    await fs.writeFile(path.join(dir, file), file);
    await plain.run(dir, ['add', '.']);
    await plain.run(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-m', `add ${file}`]);
    return (await plain.run(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'git-runner-repos-'));
    primaryDir = path.join(root, 'backups', '.kb-repositories', 'primary', 'kb.git');
    docsDir = repositoryDirOf(primaryDir, 'docs');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  it('gives git the branch name of a reference to the repository the command runs in', async () => {
    const tip = await commitOn(docsDir, 'trunk', 'a.md');
    const ref = branchRefFor('docs', 'trunk');
    expect((await runner().run(docsDir, ['rev-parse', ref])).stdout.trim()).toBe(tip);
    expect((await runner().run(docsDir, ['rev-parse', `refs/heads/${ref}`])).stdout.trim()).toBe(tip);
    expect((await runner().run(docsDir, ['show', `${ref}:a.md`])).stdout).toBe('a.md');
  });

  it('makes a branch from a reference, under its git name', async () => {
    await commitOn(docsDir, 'trunk', 'a.md');
    await runner().run(docsDir, ['branch', branchRefFor('docs', 'alice/x'), branchRefFor('docs', 'trunk')]);
    const { stdout } = await new NodeGitRunner().run(docsDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
    expect(stdout.trim().split('\n').sort()).toEqual(['alice/x', 'trunk']);
  });

  it('does not take a reference to another repository for a branch of this one', async () => {
    await commitOn(primaryDir, 'main', 'a.md');
    await commitOn(docsDir, 'main', 'b.md');
    // In the first repository's folder `~docs~main` names nothing: git refuses it, and no other branch is read.
    await expect(runner().run(primaryDir, ['rev-parse', '--verify', branchRefFor('docs', 'main')])).rejects.toBeInstanceOf(GitRunError);
    await expect(runner().run(docsDir, ['rev-parse', '--verify', branchRefFor('skills', 'main')])).rejects.toBeInstanceOf(GitRunError);
  });

  it('carries the credential of the repository the command runs in', async () => {
    await commitOn(primaryDir, 'main', 'a.md');
    await commitOn(docsDir, 'main', 'b.md');
    const helper = `!f() { printf '%s\\n' "username=u" "password=\${GITHUB_TOKEN-none}"; }; f`;
    const fill = (dir: string) =>
      runner().run(dir, ['-c', `credential.helper=${helper}`, 'credential', 'fill'], { input: 'protocol=https\nhost=example.test\n\n' });
    expect((await fill(primaryDir)).stdout).toContain('password=token-of-primary');
    expect((await fill(docsDir)).stdout).toContain('password=token-of-docs');
  });

  it('keeps the other repository\'s token out of a failure', async () => {
    await commitOn(docsDir, 'main', 'b.md');
    const failure = await runner()
      .run(docsDir, ['rev-parse', '--verify', 'token-of-docs'])
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(GitRunError);
    expect((failure as GitRunError).message).not.toContain('token-of-docs');
  });

  it('reads qualified branches without a repository registry too', async () => {
    await commitOn(docsDir, 'main', 'b.md');
    const plain = new NodeGitRunner(undefined, gitCredentials('x-access-token', 'token-of-primary'));
    expect((await plain.run(docsDir, ['rev-parse', '--verify', branchRefFor('docs', 'main')])).stdout.trim()).toBe((await plain.run(docsDir, ['rev-parse', 'main'])).stdout.trim());
  });
});
