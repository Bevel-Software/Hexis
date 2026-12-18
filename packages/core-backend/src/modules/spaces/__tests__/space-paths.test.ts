import { describe, it, expect } from 'vitest';
import { branchInRepository, resolveSpacePath, spaceHolding, spacePathOf, type DefaultBranches, type SpaceView } from '../space-paths.js';
import { SpaceRefusedError } from '../space-names.js';

const NOTES_ID = '0b6c2a6e-6d3f-4c9a-9a4e-3f1f2f0c7d11';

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
  space({ id: NOTES_ID, name: 'Notes', kind: 'personal', repositoryKey: null, folder: '' }),
];

const defaults: DefaultBranches = {
  defaultBranchName: 'main',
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

  it('refuses a path whose first part names no space, on every branch of every repository', () => {
    const refusal = (branch: string, path: string): SpaceRefusedError => {
      try {
        resolve(branch, path);
      } catch (err) {
        return err as SpaceRefusedError;
      }
      throw new Error(`"${path}" on "${branch}" was not refused`);
    };
    for (const branch of ['main', '~primary~main', 'alice/x', '~primary~alice/x', '~docs~trunk', '~docs~alice/x', '~site~main']) {
      for (const [path, first] of [
        ['roles.yaml', 'roles.yaml'],
        ['Data/Support/x.json', 'Data'],
        ['Agents/support.md', 'Agents'],
        ['content/handbook/intro.md', 'content'],
        ['guide/a.md', 'guide'],
      ] as const) {
        const err = refusal(branch, path);
        expect(err).toBeInstanceOf(SpaceRefusedError);
        expect(err.message).toBe(`There is no space named "${first}". A path starts with the name of a space; list the root to see the spaces.`);
        expect(err.status).toBe(404);
        expect(err.payload).toEqual({ kind: 'space-not-found' });
      }
    }
  });

  it('refuses a name that is only a prefix of a space\'s name, or the folder of a space that is not its name', () => {
    expect(() => resolve('main', 'Doc/a.md')).toThrow('There is no space named "Doc".');
    expect(() => resolve('main', 'KnowledgeBas')).toThrow('There is no space named "KnowledgeBas".');
    // `Handbook` is the folder `content/handbook` of `site`: the folder is not a name.
    expect(() => resolve('~site~main', 'content')).toThrow('There is no space named "content".');
  });

  it('refuses every path when there is no space at all, and still answers the root', () => {
    expect(() => resolveSpacePath([], defaults, 'main', 'KnowledgeBase/a.md')).toThrow('There is no space named "KnowledgeBase".');
    expect(resolveSpacePath([], defaults, 'alice/x', '')).toEqual({ space: null, repositoryKey: '', branch: '', path: '', viaFormerName: false });
  });

  it('answers the root on no branch, whichever branch was given', () => {
    for (const branch of ['main', '~primary~main', 'alice/x', '~primary~alice/x', '~docs~alice/x', '~site~main', '~gone~x']) {
      expect(resolve(branch, '')).toEqual({ space: null, repositoryKey: '', branch: '', path: '', viaFormerName: false });
    }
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
      ['~site~alice/x', 'Docs/a.md'],
    ] as const) {
      expect(() => resolve(branch, path)).toThrow(SpaceRefusedError);
    }
    // Another repository's DEFAULT branch means "the default branch": the path's own repository's.
    expect(resolve('~site~main', 'Docs/a.md')).toMatchObject({ repositoryKey: 'docs', branch: '~docs~trunk' });
  });

  it('finds a space by a name it used to have, and says so', () => {
    expect(resolve('main', 'Documentation/a.md')).toMatchObject({ repositoryKey: 'docs', path: 'a.md', viaFormerName: true });
    expect(resolve('main', 'Docs/a.md').viaFormerName).toBe(false);
  });

  it('compares space names without case', () => {
    expect(resolve('main', 'docs/a.md')).toMatchObject({ repositoryKey: 'docs', path: 'a.md' });
  });

  it('answers a space kept in the database with no repository, and the path from the space\'s root', () => {
    expect(resolve('main', 'Notes/todo.md')).toMatchObject({ repositoryKey: null, branch: `~~${NOTES_ID}`, path: 'todo.md', space: { name: 'Notes' } });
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
    // Any repository's default branch is "the default branch", read as the path's own repository's.
    expect(branchInRepository('~site~main', 'docs', defaults)).toBe('~docs~trunk');
    expect(branchInRepository('~primary~main', 'docs', defaults)).toBe('~docs~trunk');
    expect(branchInRepository('', 'docs', defaults)).toBe('~docs~trunk');
    expect(() => branchInRepository('~site~alice/x', 'docs', defaults)).toThrow(SpaceRefusedError);
    expect(() => branchInRepository('~docs~main', 'primary', defaults)).toThrow(SpaceRefusedError);
  });

  it('reads the one branch of a space kept in the database as the default branch of a git space', () => {
    // A page in a personal space names its own branch and asks for a file of another space.
    expect(branchInRepository(`~~${NOTES_ID}`, 'docs', defaults)).toBe('~docs~trunk');
    expect(resolve(`~~${NOTES_ID}`, 'KnowledgeBase/charts/q3.png')).toMatchObject({
      repositoryKey: 'primary',
      branch: '~primary~main',
      path: 'KnowledgeBase/charts/q3.png',
    });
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
    ] as const) {
      const address = resolve(branch, path);
      expect(spacePathOf(spaces, address.repositoryKey!, address.path)).toBe(path);
    }
  });

  it('answers the name a space has now', () => {
    const address = resolve('main', 'Documentation/a.md');
    expect(spacePathOf(spaces, address.repositoryKey!, address.path)).toBe('Docs/a.md');
  });

  it('answers null for a path that is in no space, in every repository, the first included', () => {
    expect(spacePathOf(spaces, 'primary', 'roles.yaml')).toBeNull();
    expect(spacePathOf(spaces, 'primary', 'Agents/support.md')).toBeNull();
    expect(spacePathOf(spaces, 'primary', 'KnowledgeBaseOld/a.md')).toBeNull();
    expect(spacePathOf(spaces, 'primary', '')).toBeNull();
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
