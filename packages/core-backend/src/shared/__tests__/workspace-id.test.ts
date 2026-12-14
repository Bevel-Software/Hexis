import { describe, it, expect } from 'vitest';
import {
  PRIMARY_REPOSITORY_KEY,
  branchForWorkspaceId,
  branchRefFor,
  canonicalWorkspaceId,
  gitBranchOf,
  isRepositoryKey,
  isBranchRef,
  partsOfBranchRef,
  repositoryKeyOfBranch,
  repositoryKeyOfWorkspaceId,
  siblingBranchRef,
  workspaceIdForBranch,
} from '../workspace-id.js';

describe('workspace-id mapping', () => {
  it('round-trips branch names, slashes included', () => {
    for (const branch of ['current-company-state', 'alice/draft', 'a b', '100%']) {
      expect(branchForWorkspaceId(workspaceIdForBranch(branch))).toBe(branch);
    }
  });

  it('never throws on a malformed id — it names a branch that does not exist', () => {
    for (const malformed of ['%', '100%', '%2', '%zz', 'a%2Gb']) {
      expect(() => branchForWorkspaceId(malformed)).not.toThrow();
      expect(branchForWorkspaceId(malformed)).toBe(malformed);
    }
  });
});

describe('a branch reference names the repository too', () => {
  it('qualifies the first repository and leaves plain names without a repository', () => {
    expect(branchRefFor(PRIMARY_REPOSITORY_KEY, 'alice/draft')).toBe('~primary~alice/draft');
    expect(partsOfBranchRef('alice/draft')).toEqual({ repositoryKey: '', branch: 'alice/draft' });
  });

  it('round-trips a branch of another repository', () => {
    for (const branch of ['main', 'alice/draft', 'a b', '100%']) {
      const ref = branchRefFor('docs-site', branch);
      expect(partsOfBranchRef(ref)).toEqual({ repositoryKey: 'docs-site', branch });
      expect(gitBranchOf(ref)).toBe(branch);
      expect(repositoryKeyOfBranch(ref)).toBe('docs-site');
    }
  });

  it('keeps two repositories apart for a branch of the same name, in the reference and in the workspace id', () => {
    const refs = [branchRefFor(PRIMARY_REPOSITORY_KEY, 'main'), branchRefFor('docs-site', 'main'), branchRefFor('skills', 'main')];
    expect(new Set(refs).size).toBe(3);
    expect(new Set(refs.map(workspaceIdForBranch)).size).toBe(3);
  });

  it('gives a workspace id that round-trips to the reference and stays one path segment', () => {
    for (const branch of ['main', 'alice/draft', 'a b']) {
      const ref = branchRefFor('docs-site', branch);
      const id = workspaceIdForBranch(ref);
      expect(id).not.toMatch(/[/\\]/);
      expect(branchForWorkspaceId(id)).toBe(ref);
      expect(repositoryKeyOfWorkspaceId(id)).toBe('docs-site');
    }
    expect(repositoryKeyOfWorkspaceId(workspaceIdForBranch(branchRefFor(PRIMARY_REPOSITORY_KEY, 'alice/draft')))).toBe(PRIMARY_REPOSITORY_KEY);
  });

  it('names a sibling branch in the same repository', () => {
    expect(siblingBranchRef(branchRefFor('docs-site', 'alice/draft'), 'main')).toBe(branchRefFor('docs-site', 'main'));
    expect(siblingBranchRef('~primary~alice/draft', 'main')).toBe('~primary~main');
  });

  it('leaves malformed references without a repository', () => {
    for (const ref of ['~docs', '~Docs~main', '~a_b~main', '~~main']) {
      expect(partsOfBranchRef(ref)).toEqual({ repositoryKey: '', branch: ref });
    }
  });
});

describe('isBranchRef', () => {
  it('recognizes references for every repository and refuses plain names', () => {
    for (const ref of ['~primary~main', '~docs~alice/x']) expect(isBranchRef(ref)).toBe(true);
    for (const ref of ['main', 'alice/x', '~docs', '~Docs~main', '~~main']) expect(isBranchRef(ref)).toBe(false);
  });
});

describe('canonicalWorkspaceId', () => {
  it('collapses the decoded and the encoded spelling to the encoded one', () => {
    expect(canonicalWorkspaceId('alice/feature')).toBe('alice%2Ffeature');
    expect(canonicalWorkspaceId('alice%2Ffeature')).toBe('alice%2Ffeature');
  });

  it('does the same for a branch of another repository', () => {
    expect(canonicalWorkspaceId('~docs~alice/feature')).toBe('~docs~alice%2Ffeature');
    expect(canonicalWorkspaceId('~docs~alice%2Ffeature')).toBe('~docs~alice%2Ffeature');
    expect(canonicalWorkspaceId('~docs~alice/feature')).toBe(workspaceIdForBranch(branchRefFor('docs', 'alice/feature')));
  });

  it('leaves a malformed id as it is', () => {
    expect(canonicalWorkspaceId('%zz')).toBe('%zz');
    expect(canonicalWorkspaceId('~docs~%zz')).toBe('~docs~%zz');
  });
});

describe('isRepositoryKey', () => {
  it('accepts lowercase letters, digits and inner hyphens', () => {
    for (const key of ['primary', 'docs', 'docs-site', 'a', 'r2', 'a-b-c']) expect(isRepositoryKey(key)).toBe(true);
  });

  it('refuses anything that could leave the reference or the folder it names', () => {
    for (const key of ['', 'Docs', 'a_b', '-a', 'a-', 'a/b', 'a~b', 'a.b', 'a b', 'x'.repeat(41)]) {
      expect(isRepositoryKey(key)).toBe(false);
    }
  });
});
