import { describe, it, expect } from 'vitest';
import { decidesListing, listingUnchangedBy } from '../index.js';

describe('which files decide what a listing shows', () => {
  it.each([
    ['.bevelignore', true],
    ['Data/Big/.bevelignore', true],
    // Access is not in a file, so no file of the old access sources decides a listing.
    ['access.md', false],
    ['Data/Sales/access.md', false],
    ['roles.yaml', false],
    ['groups.yaml', false],
    ['synced-groups.yaml', false],
    ['Plugins/sales/plugin.json', false],
    ['Data/Sales/Customer.md', false],
    ['Data/Sales/my.bevelignore', false],
    ['Plugins/sales/skills/call/SKILL.md', false],
  ])('%s: %s', (p, expected) => {
    expect(decidesListing(p)).toBe(expected);
  });
});

describe('a commit that left every listing as it was', () => {
  it('is an edit of an ordinary file', () => {
    expect(listingUnchangedBy(true, 'Data/Sales/Customer.md')).toBe(true);
  });
  it('is not an edit of a file that decides a listing', () => {
    expect(listingUnchangedBy(true, 'Data/Sales/.bevelignore')).toBe(false);
  });
  it('is not a commit of another kind, or one whose kind is not known', () => {
    expect(listingUnchangedBy(undefined, 'Data/Sales/Customer.md')).toBe(false);
  });
});
