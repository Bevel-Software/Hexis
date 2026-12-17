import { databaseSpaceIdOf, gitBranchOf, repositoryKeyOfBranch, siblingBranchRef } from '@bevel-software/platform-shared';

/**
 * The frontend passes a branch reference (`~<repository>~<name>`) whole
 * wherever a branch goes (addresses, requests). These helpers are where it
 * is taken apart: to show a name to a person, and to tell which repository a
 * branch is in.
 */

/**
 * A branch as a person reads it: the part after the second `~`. Use it
 * everywhere a branch name is shown.
 */
export function branchLabel(ref: string): string {
  return gitBranchOf(ref);
}

/** Which repository a branch is in. Two branches with the same answer share drafts and change requests. */
export function repositoryOfBranch(ref: string): string {
  return repositoryKeyOfBranch(ref);
}

/** Whether there are drafts and change requests beside this branch. A space kept in the database has neither: they are git's. */
export function hasDrafts(ref: string | null | undefined): boolean {
  return !ref || databaseSpaceIdOf(ref) === null;
}

/** Whether two branches are in the same repository. */
export function inSameRepository(a: string, b: string): boolean {
  return repositoryOfBranch(a) === repositoryOfBranch(b);
}

/** The branch called `name` in the same repository as `ref`. */
export function siblingBranch(ref: string, name: string): string {
  return repositoryOfBranch(ref) === '' ? name : siblingBranchRef(ref, name);
}
