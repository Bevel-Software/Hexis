import { describe, expect, it } from 'vitest';
import { withItsId } from '../index.js';

/**
 * `withItsId` (D87): the text of a Markdown file with the id the platform
 * would write into it, for a caller that writes many new files at once (a
 * starter pack), so no commit of the id follows.
 */
describe('withItsId', () => {
  it('gives a page the id formed from its name', () => {
    expect(withItsId('About us.md', '# About us\n')).toBe('---\nid: about-us\n---\n# About us\n');
    expect(withItsId('Customers/Key Accounts (2026).md', '# Key\n')).toBe('---\nid: key-accounts-2026\n---\n# Key\n');
  });

  it('keeps the frontmatter a page has, adding the id to it', () => {
    const out = withItsId('Pricing.md', '---\ntitle: Pricing\n---\n# Pricing\n');
    expect(out).toContain('id: pricing');
    expect(out).toContain('title: Pricing');
    expect(out.endsWith('# Pricing\n')).toBe(true);
  });

  it('gives a SKILL.md its declared name, or else its folder', () => {
    expect(withItsId('sales-starter/skills/call-prep/SKILL.md', '---\nname: call-prep-v2\n---\nPrepare a call.\n')).toContain(
      'id: call-prep-v2',
    );
    expect(withItsId('sales-starter/skills/forecast/SKILL.md', '# Forecast\n')).toBe('---\nid: forecast\n---\n# Forecast\n');
  });

  it('leaves a file that has an id, an access.md and a file that is no Markdown as they are', () => {
    const withId = '---\nid: our-own\n---\n# About us\n';
    expect(withItsId('About us.md', withId)).toBe(withId);
    const rules = '---\n---\nread:\n  - everyone\n';
    expect(withItsId('Team/access.md', rules)).toBe(rules);
    expect(withItsId('lookup.tool', 'name: lookup\n')).toBe('name: lookup\n');
  });
});
