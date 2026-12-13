/**
 * What the application calls a branch names its repository too. A branch of
 * the repository the deployment was set up with is its plain name. A branch
 * of any other repository is `~<repository>~<name>`. Git allows no `~` in a
 * branch name, so the two cannot be confused.
 *
 * The frontend passes the whole string wherever a branch goes (addresses,
 * requests). These helpers are the only place that takes one apart: to show a
 * name to a person, and to tell which repository a branch is in. The rules
 * mirror the backend's `shared/workspace-id.ts`.
 */

/** The repository the deployment was set up with: its branches carry no repository part. */
export const FIRST_REPOSITORY = 'primary';

const REPOSITORY_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

function partsOf(ref: string): { repository: string; name: string } {
  if (ref.startsWith('~')) {
    const end = ref.indexOf('~', 1);
    if (end > 0) {
      const repository = ref.slice(1, end);
      if (REPOSITORY_RE.test(repository) && repository !== FIRST_REPOSITORY) {
        return { repository, name: ref.slice(end + 1) };
      }
    }
  }
  return { repository: FIRST_REPOSITORY, name: ref };
}

/**
 * A branch as a person reads it: the part after the second `~` for a branch
 * of another repository, the name itself otherwise. Use it everywhere a
 * branch name is shown.
 */
export function branchLabel(ref: string): string {
  return partsOf(ref).name;
}

/** Which repository a branch is in. Two branches with the same answer share drafts and change requests. */
export function repositoryOfBranch(ref: string): string {
  return partsOf(ref).repository;
}

/** Whether a branch is in the repository the deployment was set up with. */
export function isFirstRepositoryBranch(ref: string): boolean {
  return repositoryOfBranch(ref) === FIRST_REPOSITORY;
}

/** Whether two branches are in the same repository. */
export function inSameRepository(a: string, b: string): boolean {
  return repositoryOfBranch(a) === repositoryOfBranch(b);
}

/** The branch called `name` in the same repository as `ref`. */
export function siblingBranch(ref: string, name: string): string {
  const repository = repositoryOfBranch(ref);
  return repository === FIRST_REPOSITORY ? name : `~${repository}~${name}`;
}
