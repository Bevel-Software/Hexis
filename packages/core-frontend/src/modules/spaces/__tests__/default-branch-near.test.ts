import { describe, expect, it } from 'vitest';
import { spaceFixture } from '../../../__tests__/space-addresses';
import {
  anyDefaultBranch,
  configureSpaceAddresses,
  currentSpaceAddresses,
  defaultBranchNear,
  isDefaultBranchOfItsRepository,
  type SpaceAddresses,
} from '..';

/**
 * No repository is the deployment's own: a default branch is that of the
 * repository a branch is in, read from the spaces. Two repositories with two
 * spaces each, and a third repository no space is in.
 */

const A_MAIN = '~alpha~main';
const B_MAIN = '~beta~trunk';

const known = (spaces: SpaceAddresses['spaces']): SpaceAddresses => ({ spaces, personal: [], kbDirName: 'knowledge-base' });

const twoRepositories = known([
  spaceFixture({ id: 'a1', name: 'Handbook', repositoryKey: 'alpha', defaultBranch: A_MAIN }),
  spaceFixture({ id: 'b1', name: 'Playbook', repositoryKey: 'beta', defaultBranch: B_MAIN }),
  spaceFixture({ id: 'a2', name: 'Skills', app: 'skills', repositoryKey: 'alpha', defaultBranch: A_MAIN }),
  spaceFixture({ id: 'b2', name: 'Recipes', app: 'skills', repositoryKey: 'beta', defaultBranch: B_MAIN }),
]);
const none = known([]);

describe('defaultBranchNear', () => {
  it.each([
    [A_MAIN, A_MAIN],
    ['~alpha~ali/fix', A_MAIN],
    [B_MAIN, B_MAIN],
    ['~beta~ali/fix', B_MAIN],
    ['~beta~suggestions/rae-u9/knowledge', B_MAIN],
  ])('%s is near %s', (branch, expected) => {
    expect(defaultBranchNear(branch, twoRepositories)).toBe(expected);
  });

  it.each([['~gamma~main'], ['~gamma~ali/fix'], [null], [undefined], ['']])('is empty for %s', (branch) => {
    expect(defaultBranchNear(branch, twoRepositories)).toBe('');
  });

  it('is empty for any branch with no space at all', () => {
    expect(defaultBranchNear(A_MAIN, none)).toBe('');
    expect(defaultBranchNear('~alpha~ali/fix', none)).toBe('');
  });

  it('reads the spaces the page knows when none are given', () => {
    const before = currentSpaceAddresses();
    try {
      configureSpaceAddresses({ spaces: twoRepositories.spaces });
      expect(defaultBranchNear('~beta~ali/fix')).toBe(B_MAIN);
      configureSpaceAddresses({ spaces: [] });
      expect(defaultBranchNear('~beta~ali/fix')).toBe('');
    } finally {
      configureSpaceAddresses(before);
    }
  });
});

describe('isDefaultBranchOfItsRepository', () => {
  it.each([
    [A_MAIN, true],
    [B_MAIN, true],
    ['~alpha~ali/fix', false],
    ['~beta~ali/fix', false],
    ['~gamma~main', false],
    [null, false],
    [undefined, false],
    ['', false],
  ])('%s → %s', (branch, expected) => {
    expect(isDefaultBranchOfItsRepository(branch, twoRepositories)).toBe(expected);
  });

  it('is false for every branch with no space at all', () => {
    expect(isDefaultBranchOfItsRepository(A_MAIN, none)).toBe(false);
    expect(isDefaultBranchOfItsRepository('', none)).toBe(false);
  });
});

describe('anyDefaultBranch', () => {
  it("is the first space's default branch", () => {
    expect(anyDefaultBranch(twoRepositories)).toBe(A_MAIN);
    expect(anyDefaultBranch(known([...twoRepositories.spaces].reverse()))).toBe(B_MAIN);
  });

  it('is empty with no space', () => {
    expect(anyDefaultBranch(none)).toBe('');
    const before = currentSpaceAddresses();
    try {
      configureSpaceAddresses({ spaces: [] });
      expect(anyDefaultBranch()).toBe('');
    } finally {
      configureSpaceAddresses(before);
    }
  });
});
