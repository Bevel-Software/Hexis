import type { IAccessControl } from '../access/index.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { repositoryKeyOfBranch, repositoryKeyOfWorkspaceId, workspaceIdForBranch } from '../../shared/workspace-id.js';

/**
 * Which of `paths` `userEmail` may read, as a membership set: one rule for
 * the change-request reads (their file lists) and for `branch_status` (the
 * paths a request would carry). The rules are the same on every branch, so
 * the workspace only names the repository.
 */
export async function readablePaths(
  accessControl: Pick<IAccessControl, 'canReadBatch'>,
  workspaceId: string,
  userEmail: string,
  paths: string[],
): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const verdicts = await accessControl.canReadBatch(workspaceId, userEmail, [...new Set(paths)]);
  return new Set([...verdicts].filter(([, allowed]) => allowed).map(([p]) => p));
}

/**
 * A workspace to read the published state of `branch` in. What a branch
 * holds is read in its own repository: `preferred` when it is a branch of
 * that repository, else any working copy of it, else the branch's own
 * workspace, which a read opens with no checkout.
 */
export async function workspaceInRepositoryOf(
  workspaces: { findAnyWorkspaceId(inRepositoryOf?: string): Promise<string | null> },
  preferred: string,
  branch: string,
): Promise<string> {
  if (repositoryKeyOfWorkspaceId(preferred) === repositoryKeyOfBranch(branch)) return preferred;
  return (await workspaces.findAnyWorkspaceId(branch)) ?? workspaceIdForBranch(branch);
}

/** The refusal of a read of another branch's content, as every caller words it. */
export class ReadOnBranchDeniedError extends VersionControlDomainError {
  constructor(displayPath: string, branch: string) {
    super(`You don't have permission to read "${displayPath}" on "${branch}".`, 403, {
      kind: 'read-denied',
      path: displayPath,
      branch,
    });
    this.name = 'ReadOnBranchDeniedError';
  }
}

/** Refuse content served from `branch` to a caller who may not read its path. */
export async function assertReadableOnBranch(
  accessControl: Pick<IAccessControl, 'canRead'>,
  workspaceId: string,
  userEmail: string,
  repoRelativePath: string,
  branch: string,
  displayPath: string = repoRelativePath,
): Promise<void> {
  if (!(await accessControl.canRead(workspaceId, userEmail, repoRelativePath))) {
    throw new ReadOnBranchDeniedError(displayPath, branch);
  }
}
