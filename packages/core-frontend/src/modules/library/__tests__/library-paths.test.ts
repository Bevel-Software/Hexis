import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import {
  LIBRARY_ROOT,
  libraryFilterForPath,
  libraryHomeForItemPath,
  pathForLibraryFilter,
  pathForPlugin,
  pathForTeam,
  urlForItemFile,
  urlForLibraryItem,
  urlForSkillFile,
} from '../routes/library-paths';
import { configureSpaceAddresses, currentSpaceAddresses } from '../../spaces';
import { spaceFixture } from '../../../__tests__/space-addresses';
import type { LibraryFilter } from '../utils/status';

/**
 * The URL↔selection pair, both ways: a path that maps to a filter must map
 * back to itself, or the sidebar lights a row the URL did not name.
 */
describe('libraryFilterForPath ↔ pathForLibraryFilter', () => {
  it('round-trips every lens, the root being Everything', () => {
    const filters: LibraryFilter[] = [
      { kind: 'all' },
      { kind: 'owned' },
      { kind: 'team', group: 'Sales & Ops' },
      { kind: 'group', plugin: 'gtm' },
    ];
    for (const filter of filters) {
      expect(libraryFilterForPath(pathForLibraryFilter(filter))).toEqual(filter);
    }
    expect(pathForLibraryFilter({ kind: 'all' })).toBe(LIBRARY_ROOT);
  });

  // A space is named in the address by its name, so the app's own pages are
  // told from a space by their exact spelling.
  it('reads a filter only from a page spelled exactly: another case is a space', () => {
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/plugins/sales`)).toEqual({ kind: 'group', plugin: 'sales' });
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/Plugins/sales`)).toBeNull();
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/owned`)).toEqual({ kind: 'owned' });
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/Owned`)).toBeNull();
  });

  it('reads a team name back from its encoded segment, and a bad escape as itself', () => {
    expect(pathForTeam('Sales & Ops')).toBe(`${LIBRARY_ROOT}/teams/Sales%20%26%20Ops`);
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/teams/%zz`)).toEqual({ kind: 'team', group: '%zz' });
  });

  it('names no filter for a page that is not a slice of the catalog', () => {
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/welcome`)).toBeNull();
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/teams`)).toBeNull();
    expect(libraryFilterForPath(`${LIBRARY_ROOT}/Skills/x/SKILL.md`)).toBeNull();
  });
});

/**
 * Where "back" goes from an item page. The plugin is named by its IDENTITY
 * (resolved by the caller through the catalog), else by its folder — an old
 * personal plugin folder is named like any other.
 */
describe('libraryHomeForItemPath', () => {
  it('names an old personal plugin folder like any plugin, never "Personal plugin"', () => {
    expect(libraryHomeForItemPath('Plugins/personal-u1/skills/notes', null)).toEqual({
      label: 'personal-u1',
      path: pathForPlugin('personal-u1'),
    });
  });

  it('sends a plugin item to its plugin by identity, labelled by the caller', () => {
    expect(libraryHomeForItemPath('Plugins/GTM/skills/outreach', 'go-to-market', () => 'Go To Market')).toEqual({
      label: 'Go To Market',
      path: pathForPlugin('go-to-market'),
    });
  });

  it('falls back to the folder when the caller resolved no identity', () => {
    expect(libraryHomeForItemPath('Plugins/GTM/skills/outreach')).toEqual({ label: 'GTM', path: pathForPlugin('GTM') });
  });

  it('sends a shared skill to the root, which is Everything', () => {
    expect(libraryHomeForItemPath('Skills/Eng/deploy', null)).toEqual({ label: 'Everything', path: LIBRARY_ROOT });
  });
});

/**
 * A skill or tool of the person's own Skills and Tools space (D121) is listed
 * in the catalogue under `<Space name>/…`, and opens at its address in that
 * space, as an item of any space does.
 */
describe('the address of an item of the person\'s own space', () => {
  const OWN = spaceFixture({
    id: 'ps-alice', app: 'skills', name: "Alice's Skills and Tools", kind: 'personal', source: 'database',
    repositoryKey: null, defaultBranch: '~~5f0c1a52-3f0e-4c1b-9b7e-0a1b2c3d4e5f', folder: '',
  });
  const KB = 'knowledge-base';
  const AT = "/skills-and-tools/Alice's%20Skills%20and%20Tools";
  const before = currentSpaceAddresses().spaces;

  beforeEach(() => configureSpaceAddresses({ spaces: [OWN] }));
  afterEach(() => configureSpaceAddresses({ spaces: before }));

  it('opens a skill of the own space on its SKILL.md', () => {
    expect(urlForLibraryItem(KB, { kind: 'skill', id: 'notes', path: "Alice's Skills and Tools/notes" })).toBe(`${AT}/notes/SKILL.md`);
    expect(urlForSkillFile(KB, "Alice's Skills and Tools/team/notes")).toBe(`${AT}/team/notes/SKILL.md`);
  });

  it('opens a tool of the own space at its file', () => {
    expect(urlForLibraryItem(KB, { kind: 'integration', id: 'lookup', path: "Alice's Skills and Tools/lookup.tool" })).toBe(`${AT}/lookup.tool`);
    expect(urlForItemFile(KB, "Alice's Skills and Tools/lookup.tool")).toBe(`${AT}/lookup.tool`);
  });

  it('gives no address in a space the person cannot open: the path then leads to the Library home', () => {
    configureSpaceAddresses({ spaces: [] });
    expect(urlForItemFile(KB, "Alice's Skills and Tools/lookup.tool")).toBe(LIBRARY_ROOT);
  });
});
