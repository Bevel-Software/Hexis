import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { urlForLibraryItem } from '../../library/routes/library-paths';
import { cataloguePlaceOf, configureCatalogueSpaces } from '../utils/catalogue-place';
import type { ReachableSpace } from '../utils/space-location';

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
  space({ id: 's1', name: 'Skills', folder: 'Skills' }),
  space({ id: 's2', name: 'Field Skills', source: 'hexis', repositoryKey: 'field-skills', defaultBranch: '~field-skills~main', folder: '' }),
  space({ id: 's3', name: 'Community', source: 'mirror', repositoryKey: 'community', defaultBranch: '~community~release', folder: 'skills' }),
];

afterEach(() => configureCatalogueSpaces([]));

describe('where a catalogue path is kept', () => {
  it('is the first repository for every path until the spaces are known, and for its own folders after', () => {
    expect(cataloguePlaceOf('Field Skills/onsite/site-visit')).toBeNull();
    configureCatalogueSpaces(SPACES);
    expect(cataloguePlaceOf('Skills/deploy')).toBeNull();
    expect(cataloguePlaceOf('Plugins/sales/crm.tool')).toBeNull();
  });

  it('is the branch and path of the space that names it', () => {
    configureCatalogueSpaces(SPACES);
    expect(cataloguePlaceOf('Field Skills/onsite/site-visit')).toEqual({ branch: '~field-skills~main', path: 'onsite/site-visit' });
    // A space that is one folder of its repository: the path starts at the repository's root.
    expect(cataloguePlaceOf('Community/pdf')).toEqual({ branch: '~community~release', path: 'skills/pdf' });
    // A name that only starts like a space's is not in it.
    expect(cataloguePlaceOf('Field Skills Archive/x')).toBeNull();
  });
});

describe('where a library card leads', () => {
  it('opens an item of the first repository on its library page, as before', () => {
    configureCatalogueSpaces(SPACES);
    expect(urlForLibraryItem('knowledge-base', { kind: 'skill', id: 'deploy', path: 'Skills/deploy' })).toBe(
      `/workspace/${encodeURIComponent(DEFAULT_BRANCH)}/knowledge-base/Skills/deploy`,
    );
  });

  it('opens an item kept in another repository as its file, on that space’s branch', () => {
    configureCatalogueSpaces(SPACES);
    expect(urlForLibraryItem('knowledge-base', { kind: 'skill', id: 'site-visit', path: 'Field Skills/onsite/site-visit' })).toBe(
      '/workspace/~field-skills~main/knowledge-base/onsite/site-visit/SKILL.md',
    );
    expect(urlForLibraryItem('knowledge-base', { kind: 'integration', id: 'crm', path: 'Community/crm/crm.tool' })).toBe(
      '/workspace/~community~release/knowledge-base/skills/crm/crm.tool',
    );
  });
});
