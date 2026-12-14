import { describe, expect, it } from 'vitest';
import {
  branchRefFor,
  databaseSpaceIdOf,
  databaseSpaceWorkspaceId,
  isBranchRef,
  partsOfBranchRef,
  repositoryKeyOfWorkspaceId,
  workspaceIdForBranch,
} from '../workspace-id.js';

/**
 * The workspace id of a space kept in the database: `~~<space id>`. It names
 * the space for whatever is keyed by a workspace, and it is no branch
 * reference.
 */
describe('the workspace id of a space kept in the database', () => {
  const id = '0b6c2a6e-6d3f-4c9a-9a4e-3f1f2f0c7d11';

  it('is ~~ and the space id, and reads back', () => {
    expect(databaseSpaceWorkspaceId(id)).toBe(`~~${id}`);
    expect(databaseSpaceIdOf(databaseSpaceWorkspaceId(id))).toBe(id);
  });

  it('is no branch reference: it names no repository', () => {
    const ws = databaseSpaceWorkspaceId(id);
    expect(partsOfBranchRef(ws)).toEqual({ repositoryKey: '', branch: ws });
    expect(partsOfBranchRef('~~x')).toEqual({ repositoryKey: '', branch: '~~x' });
    expect(isBranchRef(ws)).toBe(false);
    expect(repositoryKeyOfWorkspaceId(ws)).toBe('');
  });

  it('reads no space from any other workspace id', () => {
    for (const other of [
      '',
      '~~',
      '~',
      workspaceIdForBranch('main'),
      workspaceIdForBranch(branchRefFor('primary', 'main')),
      workspaceIdForBranch(branchRefFor('primary', 'alice/draft')),
      `x~~${id}`,
    ]) {
      expect(databaseSpaceIdOf(other), other).toBeNull();
    }
  });

  it('is never the workspace id of a branch of any repository', () => {
    // A repository key is lowercase letters, digits and hyphens, so `~~` never starts a branch's id.
    for (const branch of ['main', branchRefFor('primary', 'main'), branchRefFor('a', 'b/c')]) {
      expect(workspaceIdForBranch(branch).startsWith('~~')).toBe(false);
    }
  });
});
