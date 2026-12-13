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
 * application calls a branch is a branch reference:
 *
 *  - `<git branch>`: a branch of the deployment's FIRST repository, the one it
 *    had before a deployment could hold several. Every name and id written
 *    before then has this form and keeps naming what it named.
 *  - `~<repository key>~<git branch>`: a branch of any other repository.
 *
 * The two cannot be confused: git allows no `~` in a branch name. A
 * repository key is lowercase letters, digits and hyphens
 * ({@link isRepositoryKey}), and `encodeURIComponent` leaves `~` and those as
 * they are, so the id of a qualified reference is the same prefix followed by
 * the encoded git branch, and stays one path segment.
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

/** The key of the deployment's first repository: the one whose branch references carry no repository part. */
export const PRIMARY_REPOSITORY_KEY = 'primary';

const REPOSITORY_KEY_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** Whether `key` may name a repository: lowercase letters, digits and inner hyphens, at most 40 characters. */
export function isRepositoryKey(key: string): boolean {
  return REPOSITORY_KEY_RE.test(key);
}

/** A branch reference taken apart: the repository it is in, and its name in git. */
export interface BranchRefParts {
  repositoryKey: string;
  /** The branch's name as git knows it. */
  branch: string;
}

/**
 * The reference of the git branch `branch` in the repository `repositoryKey`:
 * the bare name for the first repository, `~<key>~<name>` for any other.
 */
export function branchRefFor(repositoryKey: string, branch: string): string {
  return repositoryKey === PRIMARY_REPOSITORY_KEY ? branch : `~${repositoryKey}~${branch}`;
}

/**
 * The repository and the git branch a reference names. A reference that
 * starts with `~` but carries no well-formed key between two `~` (or the
 * first repository's own key, which is never written qualified) is not a
 * qualified reference: it is answered whole, as a branch of the first
 * repository that cannot exist, and the caller's own lookup fails with its
 * normal not-found path.
 */
export function partsOfBranchRef(ref: string): BranchRefParts {
  if (ref.startsWith('~')) {
    const end = ref.indexOf('~', 1);
    if (end > 0) {
      const repositoryKey = ref.slice(1, end);
      if (isRepositoryKey(repositoryKey) && repositoryKey !== PRIMARY_REPOSITORY_KEY) {
        return { repositoryKey, branch: ref.slice(end + 1) };
      }
    }
  }
  return { repositoryKey: PRIMARY_REPOSITORY_KEY, branch: ref };
}

/** The name git knows the referenced branch by. What every git command, ref path and remote is given. */
export function gitBranchOf(ref: string): string {
  return partsOfBranchRef(ref).branch;
}

/** The key of the repository a branch reference is in. */
export function repositoryKeyOfBranch(ref: string): string {
  return partsOfBranchRef(ref).repositoryKey;
}

/** The reference of the git branch `branch` in the same repository as `ref`. */
export function siblingBranchRef(ref: string, branch: string): string {
  return branchRefFor(repositoryKeyOfBranch(ref), branch);
}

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
