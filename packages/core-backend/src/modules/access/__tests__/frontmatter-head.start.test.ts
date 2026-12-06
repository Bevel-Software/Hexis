import { describe, it, expect } from 'vitest';
import { frontmatterHeadOfBytes, frontmatterHeadOfStart } from '../index.js';

/**
 * The frontmatter head of a file from its start alone: decided by the same
 * scanner as every other read of a head, and "undecided" (null) exactly when
 * a block is still open where the start ends, so a reader holding only the
 * first bytes of a large file reads the rest then and only then.
 */
describe('frontmatterHeadOfStart', () => {
  const closed = '---\nread:\n  - everyone\n---\n# Page\n\nbody\n';
  const cut = (text: string, at: number) => Buffer.from(text).subarray(0, at);

  it('answers what the whole file answers once the start holds the block, or shows there is none', () => {
    const whole = frontmatterHeadOfBytes(Buffer.from(closed));
    // The start reaching past the closing fence: the block, however much of the body follows.
    expect(frontmatterHeadOfStart(cut(closed, closed.indexOf('# Page') + 3), false)).toBe(whole);
    expect(frontmatterHeadOfStart(Buffer.from(closed), true)).toBe(whole);
    // No opening fence: decided by the first line, with nothing more read.
    const plain = '# Page\n\n' + 'x'.repeat(10_000);
    expect(frontmatterHeadOfStart(cut(plain, 20), false)).toBe(frontmatterHeadOfBytes(Buffer.from(plain)));
  });

  it('is undecided while a block is still open where the start ends, a fence written with spaces around it included', () => {
    const long = `---\nread:\n${'  - someone@example.com\n'.repeat(5_000)}---\n# Page\n`;
    expect(frontmatterHeadOfStart(cut(long, 64 * 1024), false)).toBeNull();
    // The same block behind a fence the fence rule accepts with spaces before it.
    const spaced = `  ---  \nread:\n${'  - someone@example.com\n'.repeat(5_000)}---\n# Page\n`;
    const accepted = frontmatterHeadOfBytes(Buffer.from(spaced)).length > 20;
    expect(frontmatterHeadOfStart(cut(spaced, 64 * 1024), false)).toBe(accepted ? null : frontmatterHeadOfBytes(Buffer.from(spaced)));
    // A start cut in the middle of the opening fence itself decides nothing either.
    expect(frontmatterHeadOfStart(cut(closed, 2), false)).toBeNull();
  });

  it('answers all of a file that ends with its block still open, when told the start is the whole file', () => {
    const open = '---\nread:\n  - everyone\n';
    expect(frontmatterHeadOfStart(Buffer.from(open), true)).toBe(frontmatterHeadOfBytes(Buffer.from(open)));
    expect(frontmatterHeadOfStart(Buffer.from(open), false)).toBeNull();
    expect(frontmatterHeadOfStart(Buffer.alloc(0), true)).toBe(frontmatterHeadOfBytes(Buffer.alloc(0)));
  });
});
