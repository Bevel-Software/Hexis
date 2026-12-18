import { afterEach, describe, expect, it } from 'vitest';
import {
  configureBranchModel,
  configureOtherRepositoryDefaults,
  currentBranchModel,
  isProtectedBranch,
  protectedBranchDisplayName,
} from '@bevel-software/platform-shared';

describe("the default branch of a space's own repository", () => {
  afterEach(() => {
    configureOtherRepositoryDefaults([]);
  });

  it('is protected like the deployment default branch once the spaces are read, and a draft there is not', () => {
    configureBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
    expect(isProtectedBranch(currentBranchModel(), '~docs~main')).toBe(false);
    configureOtherRepositoryDefaults(['~docs~main', '~docs~main', 'main', '', '~handbook~trunk']);
    const model = currentBranchModel();
    expect(isProtectedBranch(model, '~docs~main')).toBe(true);
    expect(isProtectedBranch(model, '~handbook~trunk')).toBe(true);
    expect(isProtectedBranch(model, 'main')).toBe(true);
    expect(isProtectedBranch(model, '~docs~my-draft')).toBe(false);
    expect(model.defaultBranch).toBe('main');
    expect(protectedBranchDisplayName(model, '~handbook~trunk')).toBe(protectedBranchDisplayName(
      (configureBranchModel({ defaultBranch: 'trunk', protectedBranches: ['trunk'] }), currentBranchModel()),
      'trunk',
    ));
  });
});
