import { describe, expect, it } from 'vitest';
import { knowledgeSuggestionBranchFor } from '..';

describe('the knowledge suggestions branch', () => {
  it.each(['primary', 'handbook'])('is a branch of the repository %s the file is in', (key) => {
    // The default branch of the file's repository says which repository: no deployment-wide default is read.
    expect(knowledgeSuggestionBranchFor({ id: '12345678-abcd', email: 'alex@example.com' }, `~${key}~main`))
      .toBe(`~${key}~suggestions/alex-12345678/knowledge`);
  });
});
