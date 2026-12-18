import { describe, expect, it } from 'vitest';
import { spaceFolderProblem, spaceFoldersOverlap, spaceNameProblem } from '../index.js';
import { personalSpaceName } from '../spaces.service.js';

describe('spaceNameProblem', () => {
  it('takes an ordinary name', () => {
    for (const name of ['KnowledgeBase', 'Sales & Marketing', 'Q3 plans', 'Ünïcode', 'a.b', 'Nodes 2']) {
      expect(spaceNameProblem(name), name).toBeNull();
    }
  });

  it('refuses the reserved name in any case', () => {
    for (const name of ['Nodes', 'nodes', 'NODES']) expect(spaceNameProblem(name), name).toMatch(/reserved/);
  });

  it('refuses a slash, a leading dot, an empty name and outer spaces', () => {
    expect(spaceNameProblem('a/b')).toMatch(/slash/);
    expect(spaceNameProblem('a\\b')).toMatch(/slash/);
    expect(spaceNameProblem('.hidden')).toMatch(/dot/);
    expect(spaceNameProblem('')).toMatch(/needs a name/);
    expect(spaceNameProblem('   ')).toMatch(/needs a name/);
    expect(spaceNameProblem(' Plans')).toMatch(/start or end/);
    expect(spaceNameProblem('Plans ')).toMatch(/start or end/);
  });

  it('refuses a name longer than a part of a path may be, counted in bytes', () => {
    expect(spaceNameProblem('n'.repeat(255))).toBeNull();
    expect(spaceNameProblem('n'.repeat(256))).toBe('A space name cannot be longer than 255 bytes.');
    // 128 letters of two bytes each.
    expect(spaceNameProblem('\u00fc'.repeat(127))).toBeNull();
    expect(spaceNameProblem('\u00fc'.repeat(128))).toMatch(/longer than 255 bytes/);
  });
});

describe('personalSpaceName', () => {
  it("is the person's name and what the space holds", () => {
    expect(personalSpaceName('Ada Lovelace', 'knowledge')).toBe("Ada Lovelace's Knowledge");
    expect(personalSpaceName('Ada Lovelace', 'skills')).toBe("Ada Lovelace's Skills and Tools");
    expect(personalSpaceName(' Ada//Lovelace ', 'knowledge')).toBe("Ada Lovelace's Knowledge");
    expect(personalSpaceName('/', 'knowledge')).toBe("My's Knowledge");
  });

  it('cuts a name too long for a space, on a whole character, so the space can still be made and numbered', () => {
    for (const fullName of ['n'.repeat(400), '\u00fc'.repeat(300), `${'n'.repeat(231)} \ud83d\ude00\ud83d\ude00`]) {
      for (const app of ['knowledge', 'skills'] as const) {
        const name = personalSpaceName(fullName, app);
        expect(spaceNameProblem(name), name).toBeNull();
        // The hundredth namesake's space still has a name it may take.
        expect(spaceNameProblem(`${name} 100`), name).toBeNull();
        expect(name).not.toContain('\ufffd');
        expect(name.endsWith(app === 'knowledge' ? "'s Knowledge" : "'s Skills and Tools")).toBe(true);
      }
    }
    expect(personalSpaceName('n'.repeat(400), 'skills')).toBe(`${'n'.repeat(232)}'s Skills and Tools`);
  });

  it("starts with neither a dot nor a space, whatever the person's name starts with", () => {
    for (const fullName of ['. Ada', '.. .Ada', ' .Ada', './Ada']) {
      const name = personalSpaceName(fullName, 'knowledge');
      expect(name, fullName).toBe("Ada's Knowledge");
      expect(spaceNameProblem(name), fullName).toBeNull();
    }
  });

  it('cuts a letter together with its accents, never between them', () => {
    // "e" with a combining acute is one letter to the reader and three bytes: one byte too many after 231 others.
    expect(personalSpaceName(`${'n'.repeat(231)}e\u0301`, 'skills')).toBe(`${'n'.repeat(231)}'s Skills and Tools`);
    expect(personalSpaceName(`${'n'.repeat(229)}e\u0301`, 'skills')).toBe(`${'n'.repeat(229)}e\u0301's Skills and Tools`);
  });
});

describe('spaceFolderProblem', () => {
  it('takes the whole repository and a path from its root', () => {
    for (const folder of ['', 'KnowledgeBase', 'teams/sales', '.github']) expect(spaceFolderProblem(folder), folder).toBeNull();
  });

  it('refuses what is not a path from the repository root', () => {
    for (const folder of ['/abs', 'trailing/', 'a//b', 'a/../b', './a', 'a\\b', '..']) {
      expect(spaceFolderProblem(folder), folder).not.toBeNull();
    }
  });
});

describe('spaceFoldersOverlap', () => {
  it('is true for the same folder, and for one inside the other', () => {
    expect(spaceFoldersOverlap('docs', 'docs')).toBe(true);
    expect(spaceFoldersOverlap('docs', 'docs/sales')).toBe(true);
    expect(spaceFoldersOverlap('docs/sales/emea', 'docs')).toBe(true);
  });

  it('is true for the whole repository against anything', () => {
    expect(spaceFoldersOverlap('', 'docs')).toBe(true);
    expect(spaceFoldersOverlap('docs', '')).toBe(true);
    expect(spaceFoldersOverlap('', '')).toBe(true);
  });

  it('is false for folders side by side, also when one name starts with the other', () => {
    expect(spaceFoldersOverlap('docs', 'skills')).toBe(false);
    expect(spaceFoldersOverlap('docs', 'docs-old')).toBe(false);
    expect(spaceFoldersOverlap('docs/a', 'docs/b')).toBe(false);
    // Git paths are compared as they are written.
    expect(spaceFoldersOverlap('Docs', 'docs')).toBe(false);
  });
});
