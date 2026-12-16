import { repositoryKeyOfBranch } from '@bevel-software/platform-shared';

/**
 * The branch ↔ workspace-directory naming convention. Workspaces are
 * per-branch (one on-disk clone per branch name), and the workspace id IS the
 * URL-encoded branch name — deterministic both ways, so every caller
 * (backend, frontend, agent) can compute one from the other without a DB
 * round-trip. Consumed by nearly every module that touches a workspace, so it
 * lives in `backend/src/shared` rather than inside the workspace module.
 *
 * A BRANCH NAME HERE NAMES THE REPOSITORY TOO. A deployment can hold several
 * repositories, and two of them can each have a branch `main`. So what the
 * application calls a branch is a branch reference,
 * `~<repository key>~<git branch>`, for every repository alike (D105). Names
 * stored before that had no repository part; the migration
 * `0028_spaces_and_nodes` and the start-up step that renames the
 * checkouts gave them one.
 *
 * A reference cannot be confused with a git name: git allows no `~` in a
 * branch name. A repository key is lowercase letters, digits and hyphens
 * ({@link isRepositoryKey}), and `encodeURIComponent` leaves `~` and those as
 * they are, so the id of a reference is the same prefix followed by the
 * encoded git branch, and stays one path segment.
 *
 * Everything keyed by a branch (rows, lock keys, routes, events, checkout
 * folders, the per-process maps) therefore keeps two repositories apart
 * without knowing there are two. Only two things take a reference apart
 * ({@link partsOfBranchRef}): whatever hands a branch name to git, which
 * needs the git name and the right repository, and whatever shows a name to
 * a person.
 *
 * Pure string handling — no IO, no DB.
 */

/**
 * The key of the repository the deployment's settings describe (its address
 * and branch model). Its references are written like every other's. Goes when
 * setup makes spaces like any other (D113, D114).
 */
export const PRIMARY_REPOSITORY_KEY = 'primary';

// The grammar of a reference is the app's too, so it lives in the shared package.
export {
  branchRefFor,
  gitBranchOf,
  isBranchRef,
  isRepositoryKey,
  partsOfBranchRef,
  repositoryKeyOfBranch,
  siblingBranchRef,
  withPlainBranchNames,
  type BranchRefParts,
} from '@bevel-software/platform-shared';

/**
 * Map a branch name to the directory that contains its workspace clone.
 * `encodeURIComponent` handles `/` in branch names (e.g. `alice/foo`) by
 * encoding it to `%2F` — single-segment-safe on every supported filesystem.
 */
export function workspaceIdForBranch(branch: string): string {
  return encodeURIComponent(branch);
}

/**
 * Map a workspace id back to its branch name. Workspace ids come in from
 * request paths and from directory names on disk, so malformed input (a lone
 * `%`, `%` without two hex digits) must not throw — `decodeURIComponent`
 * would raise a `URIError` that surfaces as an unhandled 500 in every route
 * that resolves an id. A malformed id can never equal a valid encoding, so
 * returning it unchanged is safe: it simply names a branch that does not
 * exist, and the caller's own lookup fails with its normal not-found path.
 */
export function branchForWorkspaceId(workspaceId: string): string {
  try {
    return decodeURIComponent(workspaceId);
  } catch {
    return workspaceId;
  }
}

/** The key of the repository the workspace `workspaceId` is a branch of. */
export function repositoryKeyOfWorkspaceId(workspaceId: string): string {
  return repositoryKeyOfBranch(branchForWorkspaceId(workspaceId));
}

/**
 * The workspace id of a space kept in the database only (a personal space).
 * Such a space has no repository and no branch, so no working copy stands
 * behind the id: it exists so that whatever is keyed by a workspace (an
 * access question, above all) can name the space. `~~<space id>` is no
 * branch reference: between its two `~` there is no repository key.
 */
export function databaseSpaceWorkspaceId(spaceId: string): string {
  return `~~${spaceId}`;
}

/** The id of the space a {@link databaseSpaceWorkspaceId} names; null for any other workspace id. */
export function databaseSpaceIdOf(workspaceId: string): string | null {
  return workspaceId.startsWith('~~') && workspaceId.length > 2 ? workspaceId.slice(2) : null;
}

/**
 * Canonicalize a workspace id so every row keyed on one — a queued save, a
 * file lock — and every reader of those rows key on the SAME string.
 *
 * The id reaches `enqueue` and a lock's `acquire` via a route `:id` path
 * param, which Express URL-decodes — so a slashed feature branch arrives as `alice/feature`. But the
 * worker claims per `WorkspaceService.knownWorkspaces()`, whose ids are
 * `encodeURIComponent(branch)` → `alice%2Ffeature`. Those strings differ, so
 * `WHERE workspace_id = …` never matched and the row was never drained —
 * silently stranding every human save on a feature branch (protected branches
 * have no `/`, so encoded == decoded and they were unaffected).
 *
 * `encodeURIComponent(decodeURIComponent(id))` is idempotent and collapses both
 * forms to the encoded id `knownWorkspaces()` uses. A malformed `%` sequence
 * (which `decodeURIComponent` would throw on) is left untouched.
 */
export function canonicalWorkspaceId(id: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(id));
  } catch {
    return id;
  }
}
