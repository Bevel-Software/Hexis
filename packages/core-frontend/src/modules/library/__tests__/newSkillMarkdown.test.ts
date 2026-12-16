import { describe, it, expect } from 'vitest';
import { parseDocument } from 'yaml';
import { extractFrontmatter } from '@bevel-software/platform-shared';
import { newSkillMarkdown } from '../services/library.api';

/**
 * The scaffold a new skill starts from, read back with the same YAML parser
 * the catalog uses. A folder name is free text short of `/` and `\`, so the
 * `name` line has to survive names YAML would otherwise read as something
 * else: a comment, a nested mapping, a number. The description is the
 * author's own words, carried verbatim, a multi-line description has to
 * survive as one YAML scalar.
 */
function frontmatter(name: string, description = 'What the skill does and when to use it.'): Record<string, unknown> {
  const fm = extractFrontmatter(newSkillMarkdown(name, description));
  if (!fm) throw new Error('no frontmatter fence');
  return parseDocument(fm.frontmatter).toJS() as Record<string, unknown>;
}

describe('newSkillMarkdown', () => {
  it('opens with name, the authored description and metadata.version 1.0.0', () => {
    expect(frontmatter('rfi', 'Drafts the weekly report.')).toEqual({
      name: 'rfi',
      description: 'Drafts the weekly report.',
      metadata: { version: '1.0.0' },
    });
    expect(newSkillMarkdown('rfi', 'Drafts the weekly report.').endsWith('---\n\n')).toBe(true);
  });

  it('carries a multi-line description verbatim, with no truncation, no reflow', () => {
    const description = 'Drafts the weekly report.\nCall it whenever the numbers land.';
    expect(frontmatter('rfi', description).description).toBe(description);
  });

  it.each(['#draft', 'a: b', '2024', 'yes', '[x] done', 'he said "hi"', 'ünïcode'])(
    'reads the name back as itself for %j',
    (name) => {
      expect(frontmatter(name).name).toBe(name);
    },
  );
});
