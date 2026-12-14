import { afterEach, describe, expect, it } from 'vitest';
import { configureBranchModel, currentBranchModel } from '@bevel-software/platform-shared';
import { knowledgeSuggestionBranchFor } from '..';

const model = currentBranchModel();
const original = { defaultBranch: model.defaultBranch, protectedBranches: [...model.protectedBranches] };
afterEach(() => configureBranchModel(original));

describe('the knowledge suggestions branch', () => {
  it.each(['primary', 'handbook'])('names the default repository %s', (key) => {
    const branch = `~${key}~main`;
    configureBranchModel({ defaultBranch: branch, protectedBranches: [branch] });
    expect(knowledgeSuggestionBranchFor({ id: '12345678-abcd', email: 'alex@example.com' }))
      .toBe(`~${key}~suggestions/alex-12345678/knowledge`);
  });
});
