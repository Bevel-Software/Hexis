import { describe, expect, it } from 'vitest';
import { spaceFolderProblem, spaceFoldersOverlap, spaceNameProblem } from '../index.js';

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
