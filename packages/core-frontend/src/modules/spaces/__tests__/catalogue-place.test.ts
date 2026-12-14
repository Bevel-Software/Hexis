import { describe, expect, it } from 'vitest';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { urlForLibraryItem } from '../../library/routes/library-paths';
import { catalogueFileOf, cataloguePlaceOf } from '../utils/catalogue-place';
import type { ReachableSpace } from '../utils/space-location';
import { configureSpaces } from '../../../__tests__/space-addresses';

const space = (over: Partial<ReachableSpace>): ReachableSpace =>
  ({
    id: 'id',
    app: 'skills',
    name: 'Skills',
    source: 'first',
    repositoryKey: 'primary',
    defaultBranch: 'main',
    folder: 'Skills',
    mirror: null,
    ...over,
  }) as ReachableSpace;

const SPACES = [
  // The library reads the first repository on the default branch: so is its space.
  space({ id: 's1', name: 'Skills', folder: 'Skills', defaultBranch: DEFAULT_BRANCH }),
  space({ id: 's2', name: 'Field Skills', source: 'hexis', repositoryKey: 'field-skills', defaultBranch: '~field-skills~main', folder: '' }),
  space({ id: 's3', name: 'Community', source: 'mirror', repositoryKey: 'community', defaultBranch: '~community~release', folder: 'skills' }),
];

describe('where a catalogue path is kept', () => {
  it('is nowhere until the spaces are known, and nowhere for a path no space of Skills & Tools names', () => {
    configureSpaces([]);
    expect(cataloguePlaceOf('Field Skills/onsite/site-visit')).toBeNull();
    configureSpaces(SPACES);
    expect(cataloguePlaceOf('Plugins/sales/crm.tool')).toBeNull();
    // A Knowledge space is no catalogue's.
    configureSpaces([...SPACES, space({ id: 'k', app: 'knowledge', name: 'Docs', folder: 'Docs' })]);
    expect(cataloguePlaceOf('Docs/a.md')).toBeNull();
  });

  it('is the first repository for a space of it, on its default branch, at its folder', () => {
    configureSpaces(SPACES);
    expect(cataloguePlaceOf('Skills/deploy')).toEqual({ branch: DEFAULT_BRANCH, path: 'Skills/deploy' });
    // The space itself: its folder.
    expect(cataloguePlaceOf('Skills')).toEqual({ branch: DEFAULT_BRANCH, path: 'Skills' });
  });

  it('is named by the space, not the folder: a space named unlike its folder', () => {
    configureSpaces([space({ id: 't', name: 'Team Skills', folder: 'Skills', defaultBranch: DEFAULT_BRANCH })]);
    expect(cataloguePlaceOf('Team Skills/deploy')).toEqual({ branch: DEFAULT_BRANCH, path: 'Skills/deploy' });
    // The folder's name is no catalogue path.
    expect(cataloguePlaceOf('Skills/deploy')).toBeNull();
  });

  it('is the branch and path of the space that names it', () => {
    configureSpaces(SPACES);
    expect(cataloguePlaceOf('Field Skills/onsite/site-visit')).toEqual({ branch: '~field-skills~main', path: 'onsite/site-visit' });
    // A space that is one folder of its repository: the path starts at the repository's root.
    expect(cataloguePlaceOf('Community/pdf')).toEqual({ branch: '~community~release', path: 'skills/pdf' });
    // A name that only starts like a space's is not in it.
    expect(cataloguePlaceOf('Field Skills Archive/x')).toBeNull();
  });
});

describe('a catalogue path as the file routes take it', () => {
  it('is the workspace of its space branch and the path below the kb folder, in the first repository', () => {
    configureSpaces([space({ id: 't', name: 'Team Skills', folder: 'Skills', defaultBranch: DEFAULT_BRANCH })]);
    expect(catalogueFileOf('Team Skills/deploy/SKILL.md', 'knowledge-base')).toEqual({
      branch: DEFAULT_BRANCH,
      workspaceId: encodeURIComponent(DEFAULT_BRANCH),
      workspacePath: 'knowledge-base/Skills/deploy/SKILL.md',
    });
  });

  it('is the workspace of the second repository for a space kept there', () => {
    configureSpaces([space({ id: 'x', name: 'Kit', source: 'hexis', repositoryKey: 'second', defaultBranch: '~second~main', folder: 'Kit' })]);
    expect(catalogueFileOf('Kit/crm.tool', 'knowledge-base')).toEqual({
      branch: '~second~main',
      workspaceId: encodeURIComponent('~second~main'),
      workspacePath: 'knowledge-base/Kit/crm.tool',
    });
  });

  it('is the kb folder itself for a space that is its whole repository, named alone', () => {
    configureSpaces(SPACES);
    expect(catalogueFileOf('Field Skills', 'knowledge-base')).toEqual({
      branch: '~field-skills~main',
      workspaceId: encodeURIComponent('~field-skills~main'),
      workspacePath: 'knowledge-base',
    });
    expect(catalogueFileOf('Nowhere/x', 'knowledge-base')).toBeNull();
  });
});

describe('where a library card leads', () => {
  /** What the spaces provider says with each list: where a catalogue path is kept, and which spaces an address can name. */
  const know = (spaces: ReachableSpace[]) => configureSpaces(spaces);

  it('opens an item of the first repository at its address in its space', () => {
    know(SPACES);
    expect(urlForLibraryItem('knowledge-base', { kind: 'integration', id: 'crm', path: 'Skills/sales/crm.tool' })).toBe(
      '/skills-and-tools/Skills/sales/crm.tool',
    );
  });

  it('opens a skill directly in its space at its SKILL.md: one segment after the space is where an id goes', () => {
    know(SPACES);
    expect(urlForLibraryItem('knowledge-base', { kind: 'skill', id: 'deploy', path: 'Skills/deploy' })).toBe(
      '/skills-and-tools/Skills/deploy/SKILL.md',
    );
    expect(urlForLibraryItem('knowledge-base', { kind: 'skill', id: 'deploy', path: 'Skills/ops/deploy' })).toBe(
      '/skills-and-tools/Skills/ops/deploy',
    );
  });

  it('opens an item kept in another repository as its file, in that space', () => {
    know(SPACES);
    // A skill one folder down opens at its folder, as in the first repository.
    expect(urlForLibraryItem('knowledge-base', { kind: 'skill', id: 'site-visit', path: 'Field Skills/onsite/site-visit' })).toBe(
      '/skills-and-tools/Field%20Skills/onsite/site-visit',
    );
    // Directly in its space, at its SKILL.md.
    expect(urlForLibraryItem('knowledge-base', { kind: 'skill', id: 'site-visit', path: 'Field Skills/site-visit' })).toBe(
      '/skills-and-tools/Field%20Skills/site-visit/SKILL.md',
    );
    // A space that is one folder of its repository: the address has the path inside the space, not the folder.
    expect(urlForLibraryItem('knowledge-base', { kind: 'integration', id: 'crm', path: 'Community/crm/crm.tool' })).toBe(
      '/skills-and-tools/Community/crm/crm.tool',
    );
  });

  it('leads to the home of Skills & Tools for an item that lies in no space: it has no address', () => {
    know(SPACES);
    expect(urlForLibraryItem('knowledge-base', { kind: 'integration', id: 'crm', path: 'Plugins/sales/crm.tool' })).toBe(
      '/skills-and-tools',
    );
  });
});
