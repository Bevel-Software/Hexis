import { describe, it, expect } from 'vitest';
import { libraryResults } from '../../toolbar/search/sources';
import { libraryHomeForItemPath, pathForPlugin } from '../routes/library-paths';

/**
 * Commit 671cdeb4f: an old personal plugin folder is no longer labelled
 * "Personal plugin" — not in search, not in an item page's way home.
 */
const OLD = 'Plugins/personal-u1/skills/notes';
const UNDER_PERSONAL_DIR = 'Plugins/personal/u1/skills/notes';

describe('an old personal plugin folder, after the personal plugin', () => {
  const search = (path: string) =>
    libraryResults(
      { skills: [{ name: 'notes', description: '', path }], tools: [], plugins: [] } as Parameters<typeof libraryResults>[0],
      'knowledge-base',
    )[0]!.location;

  it('is not called "Personal plugin" in search', () => {
    expect(search(OLD)).not.toBe('Personal plugin');
    expect(search(UNDER_PERSONAL_DIR)).not.toBe('Personal plugin');
  });

  it('is not called "Personal plugin" on the way home from an item, nor sent to /yours', () => {
    for (const path of [OLD, UNDER_PERSONAL_DIR]) {
      const home = libraryHomeForItemPath(path, null);
      expect(home.label).not.toBe('Personal plugin');
      expect(home.path).not.toMatch(/\/yours$/);
    }
  });

  // Search and the item page disagree on the name: search says "Skills & Tools"
  // (pluginNameForPath still drops a personal folder to null), the item page
  // says the folder name. The commit says it is "named like any plugin".
  it.fails('is named the same way in search as on the item page, like any plugin', () => {
    expect(search(OLD)).toBe(libraryHomeForItemPath(OLD, null).label);
  });

  // `personal` is the folder that holds everyone's personal folders, not a
  // plugin: an item under it with no resolved identity goes "home" to a plugin
  // page named "personal" that no plugin answers. Pinned, not fixed: where it
  // should go (the personal space? Everything?) is a product decision.
  it.fails('does not send an item under the personal folder home to a plugin page named "personal"', () => {
    expect(libraryHomeForItemPath(UNDER_PERSONAL_DIR, null).path).not.toBe(pathForPlugin('personal'));
  });
});
