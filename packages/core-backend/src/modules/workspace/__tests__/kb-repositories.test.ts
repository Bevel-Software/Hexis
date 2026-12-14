import { primaryBranch, primaryWorkspaceId } from '../../../__tests__/branch-refs.js';
import { describe, it, expect, vi } from 'vitest';
import { KbRepositories, onlyRepository } from '../kb-repositories.js';
import type { IKbRepository } from '../kb-repository.contract.js';
import { BranchNotFoundError } from '../../../shared/domain-errors.js';
import { PRIMARY_REPOSITORY_KEY } from '../../../shared/workspace-id.js';

/** A repository that is only its key: all this suite asks of one, plus whether it was told to forget. */
const repository = (key: string) => ({ key, forget: vi.fn() }) as unknown as IKbRepository;

describe('KbRepositories', () => {
  const build = (keys: string[]) => {
    const primary = repository(PRIMARY_REPOSITORY_KEY);
    const make = vi.fn((key: string) => repository(key));
    return { primary, make, repositories: new KbRepositories(primary, { otherKeys: () => keys, make }) };
  };

  it('answers the repository a branch is in', () => {
    const { primary, repositories } = build(['docs']);
    expect(repositories.ofBranch(primaryBranch('main'))).toBe(primary);
    expect(repositories.ofBranch(primaryBranch('alice/x'))).toBe(primary);
    expect(repositories.ofBranch('~docs~main').key).toBe('docs');
    expect(repositories.ofBranch('~docs~alice/x').key).toBe('docs');
  });

  it('builds each repository once', () => {
    const { make, repositories } = build(['docs']);
    expect(repositories.ofBranch('~docs~main')).toBe(repositories.ofKey('docs'));
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('says a branch of a repository the deployment does not have does not exist', () => {
    const { repositories } = build(['docs']);
    expect(() => repositories.ofBranch('~skills~main')).toThrow(BranchNotFoundError);
    expect(repositories.ofKey('skills')).toBeNull();
  });

  it('lists every repository, the first one first, the others by key', () => {
    const { repositories } = build(['skills', 'docs']);
    expect(repositories.all().map((r) => r.key)).toEqual([PRIMARY_REPOSITORY_KEY, 'docs', 'skills']);
  });

  it('follows the list as it changes: a new repository is found, a removed one is forgotten', () => {
    const keys = ['docs'];
    const { repositories } = build(keys);
    const docs = repositories.ofKey('docs')!;
    keys.push('skills');
    expect(repositories.ofBranch('~skills~main').key).toBe('skills');
    keys.splice(keys.indexOf('docs'), 1);
    expect(repositories.ofKey('docs')).toBeNull();
    expect(docs.forget).toHaveBeenCalledTimes(1);
    expect(repositories.all().map((r) => r.key)).toEqual([PRIMARY_REPOSITORY_KEY, 'skills']);
  });

  it('onlyRepository knows the first repository and no other', () => {
    const primary = repository(PRIMARY_REPOSITORY_KEY);
    const repositories = onlyRepository(primary);
    expect(repositories.ofBranch(primaryBranch('main'))).toBe(primary);
    expect(repositories.all()).toEqual([primary]);
    expect(() => repositories.ofBranch('~docs~main')).toThrow(BranchNotFoundError);
  });
});
