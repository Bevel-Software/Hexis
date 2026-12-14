import { describe, expect, it } from 'vitest';
import {
  branchLabel,
  repositoryOfBranch,
  defaultBranchOfRepository,
  inSameRepository,
  isFirstRepositoryBranch,
  siblingBranch,
  spaceHolding,
  spaceRootPath,
  type ReachableSpace,
} from '..';

/**
 * A branch names its repository too: `~<repository>~<name>` for every
 * repository. A person reads the
 * name alone.
 */
describe('branchLabel', () => {
  it('is the name itself for a branch of the first repository', () => {
    expect(branchLabel('~primary~main')).toBe('main');
    expect(branchLabel('~primary~alice/fix-typo')).toBe('alice/fix-typo');
  });

  it('is the part after the second ~ for a branch of another repository', () => {
    expect(branchLabel('~handbook~main')).toBe('main');
    expect(branchLabel('~eng-skills~alice/add-skill')).toBe('alice/add-skill');
  });

  it('leaves alone what only looks like one', () => {
    // No second separator or a repository part that could not be one.
    expect(branchLabel('~handbook')).toBe('~handbook');
    expect(branchLabel('~Hand Book~main')).toBe('~Hand Book~main');
    expect(branchLabel('~primary~main')).toBe('main');
    expect(branchLabel('')).toBe('');
  });
});

describe('the repository of a branch', () => {
  it('leaves a plain name without a repository', () => {
    expect(repositoryOfBranch('main')).toBe('');
    expect(isFirstRepositoryBranch('main')).toBe(false);
    expect(repositoryOfBranch('~primary~main')).toBe('primary');
  });
  it('tells the first repository from the others', () => {
    expect(isFirstRepositoryBranch('~primary~main')).toBe(true);
    expect(isFirstRepositoryBranch('~handbook~main')).toBe(false);
  });

  it('puts two branches of one repository together, and two repositories apart', () => {
    expect(inSameRepository('~primary~main', '~primary~alice/draft')).toBe(true);
    expect(inSameRepository('~handbook~main', '~handbook~alice/draft')).toBe(true);
    expect(inSameRepository('~primary~main', '~handbook~main')).toBe(false);
    expect(inSameRepository('~handbook~main', '~docs~main')).toBe(false);
  });

  it('names a new branch in the repository of the one the person is on', () => {
    expect(siblingBranch('~primary~main', 'alice/draft')).toBe('~primary~alice/draft');
    expect(siblingBranch('~handbook~main', 'alice/draft')).toBe('~handbook~alice/draft');
  });
});

const space = (id: string, defaultBranch: string, folder: string): ReachableSpace => ({
  id,
  app: 'knowledge',
  name: id,
  description: '',
  owned: false,
  kind: 'space',
  source: defaultBranch.startsWith('~primary~') ? 'first' : 'hexis',
  repositoryKey: null,
  defaultBranch,
  folder,
  mirror: null,
});

describe('the space a location is in', () => {
  const spaces = [
    space('kb', '~primary~main', 'KnowledgeBase'),
    space('hexis', '~primary~main', 'KnowledgeBase/Hexis'),
    space('dashboards', '~primary~main', 'Dashboards'),
    space('handbook', '~handbook~main', ''),
  ];

  it('is the one whose repository the branch is in and whose folder holds the path', () => {
    expect(spaceHolding(spaces, '~primary~main', 'KnowledgeBase/Welcome.md')?.id).toBe('kb');
    expect(spaceHolding(spaces, '~primary~main', 'Dashboards/Roadmap.html')?.id).toBe('dashboards');
    expect(spaceHolding(spaces, '~handbook~main', 'people/Onboarding.md')?.id).toBe('handbook');
  });

  it('is the same on a draft of that repository', () => {
    expect(spaceHolding(spaces, '~primary~alice/draft', 'KnowledgeBase/Welcome.md')?.id).toBe('kb');
    expect(spaceHolding(spaces, '~handbook~alice/draft', 'people/Onboarding.md')?.id).toBe('handbook');
  });

  it('is the deepest folder when folders nest', () => {
    expect(spaceHolding(spaces, '~primary~main', 'KnowledgeBase/Hexis/Access.md')?.id).toBe('hexis');
  });

  it('is none for a path outside every space, and for a folder that only starts alike', () => {
    expect(spaceHolding(spaces, '~primary~main', 'Data/customers.csv')).toBeNull();
    expect(spaceHolding(spaces, '~primary~main', 'KnowledgeBaseOld/x.md')).toBeNull();
    expect(spaceHolding(spaces, null, 'KnowledgeBase/x.md')).toBeNull();
  });

  it('with no path, is only a space that is everything on its branch', () => {
    expect(spaceHolding(spaces, '~primary~main', '')).toBeNull();
    expect(spaceHolding(spaces, '~handbook~main', '')?.id).toBe('handbook');
  });

  it('roots a space at its folder below the checkout', () => {
    expect(spaceRootPath(spaces[0]!, 'knowledge-base')).toBe('knowledge-base/KnowledgeBase');
    expect(spaceRootPath(spaces[3]!, 'knowledge-base')).toBe('knowledge-base');
  });

  it("takes a repository's default branch from its space, and the first repository's from the deployment", () => {
    expect(defaultBranchOfRepository(spaces, '~primary~alice/draft', '~primary~main')).toBe('~primary~main');
    expect(defaultBranchOfRepository(spaces, '~handbook~alice/draft', '~primary~main')).toBe('~handbook~main');
    // A repository no listed space is in: the deployment's own is the only one known.
    expect(defaultBranchOfRepository(spaces, '~unknown~x', '~primary~main')).toBe('~primary~main');
  });
});
