import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { changeQueue, changeRequests, pendingCommits } from '../database/index.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor, isRepositoryKey, partsOfBranchRef } from '../../shared/workspace-id.js';

/** The work on a repository's branches that is not in its default branch yet, as the database knows it. */
export interface RepositoryWork {
  /** The numbers of the open change requests between its branches. */
  readonly changeRequests: readonly number[];
  /** The drafts, by their git names, that hold saves not in a commit yet. */
  readonly draftsWithSaves: readonly string[];
  /** How many saves wait to be written into a working copy of it. */
  readonly waitingSaves: number;
}

export interface IRepositoryWork {
  /** What is open on the repository with this key. For a repository beside the first only. */
  of(repositoryKey: string): Promise<RepositoryWork>;
}

/**
 * Change requests, draft saves and waiting saves are keyed by branch
 * reference, and every reference of a repository beside the first starts
 * with `~<key>~`. So what is open on one repository is read by that prefix.
 */
export class DbRepositoryWork implements IRepositoryWork {
  constructor(
    private readonly db: DbExecutor,
    /** The default branch of a repository, as a branch reference; `''` when it has none yet. */
    private readonly defaultBranchOf: (repositoryKey: string) => string = () => '',
  ) {}

  async of(repositoryKey: string): Promise<RepositoryWork> {
    if (!isRepositoryKey(repositoryKey) || repositoryKey === PRIMARY_REPOSITORY_KEY) {
      throw new Error(`"${repositoryKey}" is not the key of a repository beside the first`);
    }
    // A key holds lowercase letters, digits and hyphens only: nothing a LIKE pattern reads as a wildcard.
    const ofIt = `${branchRefFor(repositoryKey, '')}%`;
    const [requests, drafts, [waiting]] = await Promise.all([
      this.db
        .select({ number: changeRequests.number })
        .from(changeRequests)
        .where(and(eq(changeRequests.state, 'open'), or(like(changeRequests.sourceBranch, ofIt), like(changeRequests.targetBranch, ofIt)))),
      // A draft's saves are its entries of the change queue that are not in a commit yet (D35).
      this.db
        .select({ branch: changeQueue.branch, entries: sql<number>`count(*)::int` })
        .from(changeQueue)
        .where(and(like(changeQueue.workspaceId, ofIt), eq(changeQueue.kind, 'save'), inArray(changeQueue.status, ['waiting', 'failed', 'conflict', 'applying'])))
        .groupBy(changeQueue.branch),
      this.db.select({ count: sql<number>`count(*)::int` }).from(pendingCommits).where(like(pendingCommits.workspaceId, ofIt)),
    ]);
    // The default branch's entries are changes still being committed, not a draft's saves.
    const defaultBranch = this.defaultBranchOf(repositoryKey);
    // Each of its entries is a change waiting, not the branch once.
    const onDefault = drafts.find((draft) => draft.branch === defaultBranch)?.entries ?? 0;
    return {
      changeRequests: requests.map((request) => request.number).sort((a, b) => a - b),
      draftsWithSaves: drafts.filter((draft) => draft.branch !== defaultBranch).map((draft) => partsOfBranchRef(draft.branch).branch).sort(),
      waitingSaves: (waiting?.count ?? 0) + onDefault,
    };
  }
}
