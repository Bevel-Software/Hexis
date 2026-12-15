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

  // Folders from before personal spaces move into the person's personal space
  // the first time it is made, so these answers are accepted as they are.
  it('is named "Skills & Tools" in search and by its folder on the item page', () => {
    expect(search(OLD)).toBe('Skills & Tools');
    expect(libraryHomeForItemPath(OLD, null)).toEqual({ label: 'personal-u1', path: pathForPlugin('personal-u1') });
  });

  it('sends an item under the personal folder home to the plugin page named "personal"', () => {
    expect(libraryHomeForItemPath(UNDER_PERSONAL_DIR, null)).toEqual({ label: 'personal', path: pathForPlugin('personal') });
  });
});
