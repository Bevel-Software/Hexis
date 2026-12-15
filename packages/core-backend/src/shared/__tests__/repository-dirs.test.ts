import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { OTHER_REPOSITORIES_DIR, repositoryDirOf, repositoryKeyOfDir } from '../repository-dirs.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor, workspaceIdForBranch } from '../workspace-id.js';
import { testKbContext } from '../../__tests__/kb-context.js';

const primaryDir = path.join('/data', 'backups', OTHER_REPOSITORIES_DIR, PRIMARY_REPOSITORY_KEY, 'knowledge-base.git');

describe('repositoryDirOf', () => {
  it('gives the first repository the folder of its key, as every other one', () => {
    expect(repositoryDirOf(primaryDir, PRIMARY_REPOSITORY_KEY)).toBe(path.resolve(primaryDir));
    expect(repositoryDirOf(repositoryDirOf(primaryDir, 'docs'), PRIMARY_REPOSITORY_KEY)).toBe(path.resolve(primaryDir));
  });

  it('has no first-repository case: a folder outside the rule is not answered as itself', () => {
    const former = path.join('/data', 'backups', '.kb-repository', 'knowledge-base.git');
    expect(repositoryDirOf(former, PRIMARY_REPOSITORY_KEY)).toBe(
      path.join(path.resolve('/data', 'backups'), PRIMARY_REPOSITORY_KEY, 'knowledge-base.git'),
    );
  });

  it('gives every other repository a folder of its own beside it', () => {
    expect(repositoryDirOf(primaryDir, 'docs')).toBe(
      path.join(path.resolve('/data', 'backups'), OTHER_REPOSITORIES_DIR, 'docs', 'knowledge-base.git'),
    );
  });

  it('refuses a key that is none', () => {
    expect(() => repositoryDirOf(primaryDir, '../x')).toThrow();
  });
});

describe('repositoryKeyOfDir', () => {
  it('reads the key from a repository folder', () => {
    expect(repositoryKeyOfDir(repositoryDirOf(primaryDir, 'docs'))).toBe('docs');
    expect(repositoryKeyOfDir(primaryDir)).toBe(PRIMARY_REPOSITORY_KEY);
  });

  it('reads the key from a working copy named by its workspace id', () => {
    const checkout = (branch: string) => path.join('/data', 'workspaces', workspaceIdForBranch(branch), 'knowledge-base');
    expect(repositoryKeyOfDir(checkout(branchRefFor('docs', 'alice/x')))).toBe('docs');
    expect(repositoryKeyOfDir(checkout('alice/x'))).toBe(PRIMARY_REPOSITORY_KEY);
    expect(repositoryKeyOfDir(checkout('main'))).toBe(PRIMARY_REPOSITORY_KEY);
  });

  it('reads both separators', () => {
    expect(repositoryKeyOfDir('C:\\data\\workspaces\\~docs~main\\knowledge-base')).toBe('docs');
    expect(repositoryKeyOfDir('C:\\data\\backups\\.kb-repositories\\docs\\knowledge-base.git')).toBe('docs');
  });

  it('answers the first repository for a folder that names none', () => {
    for (const dir of ['/tmp/scratch', '/data/~/x', '/data/~Docs~main/x', '/data/.kb-repositories', '/data/.kb-repositories/Not A Key/x']) {
      expect(repositoryKeyOfDir(dir)).toBe(PRIMARY_REPOSITORY_KEY);
    }
  });
});

describe('KbContext with several repositories', () => {
  const kb = () => {
    const context = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main', 'staging'] } });
    context.applyRepositories(new Map([['docs', 'trunk'], ['skills', 'main']]));
    return context;
  };

  it('answers each repository its own default branch, as a branch reference', () => {
    const context = kb();
    expect(context.defaultBranchOf('~primary~alice/x')).toBe('~primary~main');
    expect(context.defaultBranchOf(branchRefFor('docs', 'alice/x'))).toBe('~docs~trunk');
    expect(context.branchModel.defaultBranch).toBe('main');
    expect([...context.protectedBranches]).toEqual(context.defaultBranches());
    expect(context.defaultBranchOfRepository('skills')).toBe('~skills~main');
    expect(context.defaultBranchOf(branchRefFor('gone', 'main'))).toBe('');
    expect(context.defaultBranches()).toEqual(['~primary~main', '~docs~trunk', '~skills~main']);
  });

  it('tells a default branch from any other, per repository', () => {
    const context = kb();
    expect(context.isDefaultBranch('~primary~main')).toBe(true);
    expect(context.isDefaultBranch('staging')).toBe(false);
    expect(context.isDefaultBranch('~docs~trunk')).toBe(true);
    expect(context.isDefaultBranch('~docs~main')).toBe(false);
    expect(context.isDefaultBranch('~gone~main')).toBe(false);
    expect(context.isDefaultBranch('')).toBe(false);
  });

  it('protects the default branch of every repository, the first included, and no other', () => {
    const context = kb();
    expect(context.isProtectedBranch('~primary~main')).toBe(true);
    expect(context.isProtectedBranch('~primary~staging')).toBe(false); // listed in the model, but not the default
    expect(context.isProtectedBranch('alice/x')).toBe(false);
    expect(context.isProtectedBranch('~docs~trunk')).toBe(true);
    expect(context.isProtectedBranch('~docs~staging')).toBe(false);
    expect(context.isProtectedBranch(null)).toBe(false);
  });

  it('replaces what it was told before', () => {
    const context = kb();
    context.applyRepositories(new Map([['docs', 'main']]));
    expect(context.isProtectedBranch('~docs~trunk')).toBe(false);
    expect(context.defaultBranchOfRepository('skills')).toBe('');
  });
});
