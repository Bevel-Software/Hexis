import type { IKbRepositories } from './kb-repositories.js';
import type { IKbRepository } from './kb-repository.contract.js';

/**
 * Something that is built over ONE repository's folder (its objects, its
 * content store, the commits its drafts are read at), for every repository of
 * the deployment: asked with a branch reference, it answers the one of that
 * branch's repository, built on first use and kept.
 *
 * A reference to a repository the deployment does not have fails as
 * `IKbRepositories.ofBranch` does: the branch does not exist. A repository
 * that was removed and made again under the same key is another object, and
 * gets another one built.
 */
export function perRepository<T>(repositories: IKbRepositories, make: (repository: IKbRepository) => T): PerRepository<T> {
  // One worker's own, and right to be: the objects this worker built, one per
  // repository. Each is a reader of that repository's folder, which every worker shares.
  const made = new Map<string, { repository: IKbRepository; value: T }>();
  const of = (repository: IKbRepository): T => {
    const kept = made.get(repository.key);
    if (kept && kept.repository === repository) return kept.value;
    const value = make(repository);
    made.set(repository.key, { repository, value });
    return value;
  };
  return Object.assign((branchRef: string) => of(repositories.ofBranch(branchRef)), {
    of,
    all: () => {
      const now = repositories.all();
      // What was built for a repository that is gone is let go.
      for (const key of made.keys()) if (!now.some((repository) => repository.key === key)) made.delete(key);
      return now.map((repository) => ({ repository, value: of(repository) }));
    },
  });
}

/** The resolver {@link perRepository} answers: by branch reference, by repository, and every one there is. */
export interface PerRepository<T> {
  (branchRef: string): T;
  /** The one of `repository`. */
  of(repository: IKbRepository): T;
  /** The one of every repository the deployment has now, the first one first. */
  all(): Array<{ repository: IKbRepository; value: T }>;
}

/**
 * What a service is handed for something per repository: the resolver, or,
 * from a caller that has one repository and nothing to vary (a harness), the
 * thing itself.
 */
export type PerBranch<T extends object> = T | ((branchRef: string) => T);

/** {@link PerBranch} as the resolver it stands for. */
export function resolverOf<T extends object>(given: PerBranch<T>): (branchRef: string) => T {
  return typeof given === 'function' ? (given as (branchRef: string) => T) : () => given;
}
