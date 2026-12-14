import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultKbTemplateDir } from '../../../assets.js';
import { extractFrontmatter, parseAccessFile } from '../access-grammar.js';

/**
 * The `access.md` the template ships: the rules every first space of a new
 * deployment brings in (d729a86ed). It opens with its `---` fence, so the
 * access grammar reads it, and a new deployment does not drop its two rules
 * with a warning ("expected `---` on the first line, so its rules are not kept").
 */
describe('the template access.md', () => {
  const text = readFileSync(join(defaultKbTemplateDir(), 'access.md'), 'utf8');

  it('opens with the frontmatter fence and closes it', () => {
    expect(text.split(/\r?\n/)[0]).toBe('---');
    expect(extractFrontmatter(text).ok).toBe(true);
  });

  it('is accepted by the access grammar, with no warning, and grants write and download to Admin', () => {
    const parsed = parseAccessFile(text, 'access.md');
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings).toEqual([]);
    expect(parsed.file.dir).toBe('');
    const roles = (verb: keyof typeof parsed.file.entries) =>
      parsed.file.entries[verb].map((entry) => (entry.kind === 'role' ? { role: entry.role, deny: entry.deny } : entry));
    expect(roles('write')).toEqual([{ role: 'role/admin', deny: false }]);
    expect(roles('download')).toEqual([{ role: 'role/admin', deny: false }]);
    for (const verb of Object.keys(parsed.file.entries) as Array<keyof typeof parsed.file.entries>) {
      if (verb !== 'write' && verb !== 'download') expect(parsed.file.entries[verb], verb).toEqual([]);
    }
  });
});
