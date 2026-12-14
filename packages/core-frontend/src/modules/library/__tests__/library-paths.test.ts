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
import { configureSpaceAddresses } from '../../spaces';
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
      { kind: 'ungrouped' },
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
 * (resolved by the caller through the catalog) but a personal shelf is a
 * place decided by the FOLDER — a personal item's identity is null, and it
 * must still go home to "Yours".
 */
describe('libraryHomeForItemPath', () => {
  it('sends a personal item to Yours even though it has no plugin identity', () => {
    expect(libraryHomeForItemPath('Plugins/personal-u1/skills/notes', null)).toEqual({
      label: 'Personal plugin',
      path: `${LIBRARY_ROOT}/yours`,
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
 * in the catalogue under `<Space name>/…`. It is on no branch, so it opens at
 * the personal space's address, `/personal/skills/<path inside the space>`.
 */
describe('the address of an item of the person\'s own space', () => {
  const OWN = { id: 'ps-alice', app: 'skills' as const, name: "Alice's Skills and Tools" };
  const KB = 'knowledge-base';

  beforeEach(() => configureSpaceAddresses({ personal: [OWN] }));
  afterEach(() => configureSpaceAddresses({ personal: [] }));

  it('opens a skill of the own space on its SKILL.md at /personal/skills/…', () => {
    expect(urlForLibraryItem(KB, { kind: 'skill', id: 'notes', path: "Alice's Skills and Tools/notes" })).toBe('/personal/skills/notes/SKILL.md');
    expect(urlForSkillFile(KB, "Alice's Skills and Tools/team/notes")).toBe('/personal/skills/team/notes/SKILL.md');
  });

  it('opens a tool of the own space at its file in /personal/skills/…', () => {
    expect(urlForLibraryItem(KB, { kind: 'integration', id: 'lookup', path: "Alice's Skills and Tools/lookup.tool" })).toBe('/personal/skills/lookup.tool');
    expect(urlForItemFile(KB, "Alice's Skills and Tools/lookup.tool")).toBe('/personal/skills/lookup.tool');
  });

  it('gives no personal address once the space is not the person\'s own: the path then leads to the Library home', () => {
    configureSpaceAddresses({ personal: [] });
    expect(urlForItemFile(KB, "Alice's Skills and Tools/lookup.tool")).toBe(LIBRARY_ROOT);
  });
});
