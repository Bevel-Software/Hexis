import { branchRefFor, PRIMARY_REPOSITORY_KEY, workspaceIdForBranch } from '../shared/workspace-id.js';

/** A branch of the repository used by a single-repository fixture. Git setup still uses plain names. */
export const primaryBranch = (name: string): string => branchRefFor(PRIMARY_REPOSITORY_KEY, name);

/** The checkout folder and stored workspace id of that branch. */
export const primaryWorkspaceId = (name: string): string => workspaceIdForBranch(primaryBranch(name));
