import { describe, it, expect } from 'vitest';
import { branchInRepository, resolveSpacePath, spaceHolding, spacePathOf, type DefaultBranches, type SpaceView } from '../space-paths.js';
import { SpaceRefusedError } from '../space-names.js';

const space = (over: Partial<SpaceView> & { name: string }): SpaceView => ({
  id: `id-${over.name}`,
  app: 'knowledge',
  kind: 'space',
  repositoryKey: 'primary',
  folder: over.name,
  formerNames: [],
  ...over,
});

/**
 * A deployment as the migration leaves one, plus two spaces of their own
 * repositories: `Docs` is the whole of the repository `docs` (default branch
 * `trunk`), `Handbook` is the folder `content/handbook` of `site`.
 */
const spaces: SpaceView[] = [
  space({ name: 'KnowledgeBase' }),
  space({ name: 'Skills', app: 'skills' }),
  space({ name: 'Plugins', app: 'skills' }),
  space({ name: 'Docs', repositoryKey: 'docs', folder: '', formerNames: ['Documentation'] }),
  space({ name: 'Handbook', repositoryKey: 'site', folder: 'content/handbook' }),
  space({ name: 'Notes', kind: 'personal', repositoryKey: null, folder: '' }),
];

const defaults: DefaultBranches = {
  defaultBranch: '~primary~main',
  defaultBranchOfRepository: (key) => ({ primary: '~primary~main', docs: '~docs~trunk', site: '~site~main' })[key] ?? '',
};

const resolve = (branch: string, path: string) => resolveSpacePath(spaces, defaults, branch, path);

describe('resolveSpacePath', () => {
  it('leaves a path of a first space as it is', () => {
    expect(resolve('main', 'KnowledgeBase/Product/a.md')).toMatchObject({
      repositoryKey: 'primary',
      branch: '~primary~main',
      path: 'KnowledgeBase/Product/a.md',
      space: { name: 'KnowledgeBase' },
    });
    expect(resolve('alice/x', 'Skills/pdf/SKILL.md')).toMatchObject({ branch: '~primary~alice/x', path: 'Skills/pdf/SKILL.md' });
  });

  it('leaves a path of the first repository outside every space as it is', () => {
    expect(resolve('main', 'roles.yaml')).toMatchObject({ space: null, repositoryKey: 'primary', branch: '~primary~main', path: 'roles.yaml' });
    expect(resolve('main', 'Data/Support/x.json')).toMatchObject({ space: null, path: 'Data/Support/x.json' });
    expect(resolve('main', '')).toMatchObject({ space: null, repositoryKey: 'primary', path: '' });
  });

  it('leads into the repository of a space that has its own', () => {
    expect(resolve('~docs~alice/x', 'Docs/guide/a.md')).toMatchObject({ repositoryKey: 'docs', branch: '~docs~alice/x', path: 'guide/a.md' });
    expect(resolve('~docs~trunk', 'Docs')).toMatchObject({ repositoryKey: 'docs', path: '' });
    expect(resolve('~site~main', 'Handbook/intro.md')).toMatchObject({ repositoryKey: 'site', path: 'content/handbook/intro.md' });
    expect(resolve('~site~main', 'Handbook')).toMatchObject({ path: 'content/handbook' });
  });

  it('takes the deployment\'s default branch to mean the default branch of the space\'s own repository', () => {
    expect(resolve('main', 'Docs/a.md')).toMatchObject({ repositoryKey: 'docs', branch: '~docs~trunk' });
    expect(resolve('main', 'Handbook/a.md')).toMatchObject({ repositoryKey: 'site', branch: '~site~main' });
  });

  it('takes any other plain branch name to be a branch of the space\'s own repository', () => {
    expect(resolve('alice/x', 'Docs/a.md')).toMatchObject({ repositoryKey: 'docs', branch: '~docs~alice/x' });
    expect(resolve('trunk', 'Docs/a.md')).toMatchObject({ branch: '~docs~trunk' });
  });

  it('refuses a branch of one repository with a path into another', () => {
    for (const [branch, path] of [
      ['~docs~alice/x', 'Handbook/a.md'],
      ['~docs~alice/x', 'KnowledgeBase/a.md'],
      ['~docs~alice/x', 'roles.yaml'],
      ['~site~main', 'Docs/a.md'],
    ] as const) {
      expect(() => resolve(branch, path)).toThrow(SpaceRefusedError);
    }
  });

  it('finds a space by a name it used to have, and says so', () => {
    expect(resolve('main', 'Documentation/a.md')).toMatchObject({ repositoryKey: 'docs', path: 'a.md', viaFormerName: true });
    expect(resolve('main', 'Docs/a.md').viaFormerName).toBe(false);
  });

  it('compares space names without case', () => {
    expect(resolve('main', 'docs/a.md')).toMatchObject({ repositoryKey: 'docs', path: 'a.md' });
  });

  it('answers a space kept in the database with no repository, and the path from the space\'s root', () => {
    expect(resolve('main', 'Notes/todo.md')).toMatchObject({ repositoryKey: null, branch: '~primary~main', path: 'todo.md', space: { name: 'Notes' } });
  });

  it('follows a first space that was renamed: the folder stays, the name leads to it', () => {
    const renamed = [space({ name: 'Knowledge', folder: 'KnowledgeBase', formerNames: ['KnowledgeBase'] })];
    expect(resolveSpacePath(renamed, defaults, 'main', 'Knowledge/a.md')).toMatchObject({ path: 'KnowledgeBase/a.md', viaFormerName: false });
    expect(resolveSpacePath(renamed, defaults, 'main', 'KnowledgeBase/a.md')).toMatchObject({ path: 'KnowledgeBase/a.md', viaFormerName: true });
  });
});

describe('branchInRepository', () => {
  it('keeps a reference to the same repository, qualifies a plain name, and refuses another repository\'s', () => {
    expect(branchInRepository('~docs~alice/x', 'docs', defaults)).toBe('~docs~alice/x');
    expect(branchInRepository('alice/x', 'docs', defaults)).toBe('~docs~alice/x');
    expect(branchInRepository('main', 'docs', defaults)).toBe('~docs~trunk');
    expect(branchInRepository('main', 'primary', defaults)).toBe('~primary~main');
    expect(() => branchInRepository('~site~main', 'docs', defaults)).toThrow(SpaceRefusedError);
    expect(() => branchInRepository('~docs~main', 'primary', defaults)).toThrow(SpaceRefusedError);
  });

  it('qualifies the default branch name itself for a repository whose default is not known yet', () => {
    expect(branchInRepository('main', 'new', defaults)).toBe('~new~main');
  });
});

describe('qualified defaults', () => {
  it('maps the default reference into each space repository', () => {
    expect(branchInRepository('~primary~main', 'docs', defaults)).toBe('~docs~trunk');
    expect(resolve('~primary~main', 'Docs/a.md').branch).toBe('~docs~trunk');
    expect(branchInRepository('~primary~main', 'primary', defaults)).toBe('~primary~main');
  });
});

describe('spacePathOf', () => {
  it('is the way back from resolveSpacePath', () => {
    for (const [branch, path] of [
      ['main', 'KnowledgeBase/Product/a.md'],
      ['main', 'Docs/guide/a.md'],
      ['main', 'Docs'],
      ['main', 'Handbook/intro.md'],
      ['main', 'Handbook'],
      ['main', 'roles.yaml'],
    ] as const) {
      const address = resolve(branch, path);
      expect(spacePathOf(spaces, address.repositoryKey!, address.path)).toBe(path);
    }
  });

  it('answers the name a space has now', () => {
    const address = resolve('main', 'Documentation/a.md');
    expect(spacePathOf(spaces, address.repositoryKey!, address.path)).toBe('Docs/a.md');
  });

  it('answers null for a path of another repository that is in no space', () => {
    expect(spacePathOf(spaces, 'site', 'README.md')).toBeNull();
    expect(spacePathOf(spaces, 'site', 'content/handbooks/a.md')).toBeNull();
    expect(spacePathOf(spaces, 'gone', 'a.md')).toBeNull();
  });
});

describe('spaceHolding', () => {
  it('finds the space whose folder a path is in, and no space for a neighbour with a longer name', () => {
    expect(spaceHolding(spaces, 'site', 'content/handbook/a.md')?.name).toBe('Handbook');
    expect(spaceHolding(spaces, 'site', 'content/handbook')?.name).toBe('Handbook');
    expect(spaceHolding(spaces, 'site', 'content/handbook-old/a.md')).toBeNull();
    expect(spaceHolding(spaces, 'primary', 'roles.yaml')).toBeNull();
  });
});
