import type { DbExecutor } from '../database/index.js';
import type { RepositoryCrMirror, RepositoryRecord } from '../repositories/index.js';

/** A pull request's state as its host says it. */
export type HostPullRequestState = 'open' | 'merged' | 'closed';

/** A pull request (a merge request on GitLab) as its host answers it. */
export interface HostPullRequest {
  /** The host's own name for it: GitHub's number, GitLab's iid, Azure DevOps' id. */
  readonly id: string;
  /** Where a person opens it. */
  readonly url: string;
  readonly state: HostPullRequestState;
  /** The commit the merge made on the target, when merged and the host names one. */
  readonly mergeCommit: string | null;
}

/** What a pull request says: the change request's own title and description. */
export interface PullRequestText {
  readonly title: string;
  readonly description: string;
}

export interface OpenPullRequestInput extends PullRequestText {
  /** The draft's branch, by git's own name. */
  readonly head: string;
  /** The change request's target branch, by git's own name. */
  readonly base: string;
}

/**
 * What Hexis asks of a git host about one repository's pull requests. One
 * implementation per host. Every method throws a `PullRequestHostError` when
 * the host did not give what was asked; its message never carries the token.
 */
export interface IPullRequestHost {
  /**
   * Open the pull request from `head` into `base`. When the host already has
   * an open one for that pair, that one is answered with `existed: true`
   * instead of a failure, so a retry after a lost answer finds it.
   */
  open(input: OpenPullRequestInput): Promise<HostPullRequest & { existed: boolean }>;
  /** Replace the title and description. */
  update(id: string, text: PullRequestText): Promise<void>;
  /** Close it without merging. */
  close(id: string): Promise<void>;
  read(id: string): Promise<HostPullRequest>;
}

/** The pull request that mirrors a change request, as the `change_request_mirrors` table holds it. */
export interface ChangeRequestMirrorRecord {
  readonly changeRequestNumber: number;
  readonly repositoryId: string;
  readonly host: RepositoryCrMirror;
  /** Null until the host has opened the pull request. */
  readonly hostId: string | null;
  readonly url: string | null;
  /** The state the host last answered. Null until the pull request is open. */
  readonly hostState: HostPullRequestState | null;
  readonly mergeCommit: string | null;
  /** A hash of the title and description last sent. */
  readonly sentHash: string | null;
  /** What the last failed call said. Null after one that worked. */
  readonly lastError: string | null;
  readonly lastErrorAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Which row: the change request, and the repository and host it is mirrored to. */
export interface ChangeRequestMirrorKey {
  readonly changeRequestNumber: number;
  readonly repositoryId: string;
  readonly host: RepositoryCrMirror;
}

/** What may change on a row. A field left out stays as it is. */
export interface ChangeRequestMirrorPatch {
  readonly hostId?: string;
  readonly url?: string;
  readonly hostState?: HostPullRequestState;
  readonly mergeCommit?: string | null;
  readonly sentHash?: string | null;
  /** A sentence records a failure and stamps its time. Null clears both. */
  readonly lastError?: string | null;
}

export interface IChangeRequestMirrorStore {
  byNumber(changeRequestNumber: number): Promise<ChangeRequestMirrorRecord | null>;
  /** The rows of these change requests, in no order. */
  byNumbers(changeRequestNumbers: readonly number[]): Promise<ChangeRequestMirrorRecord[]>;
  /** The rows of a repository whose pull request is open on the host, or was never opened. */
  unsettledOf(repositoryId: string): Promise<ChangeRequestMirrorRecord[]>;
  /**
   * Write the row of a change request, made when there is none. Safe from
   * several server-workers at once: one row per change request comes of it.
   */
  save(key: ChangeRequestMirrorKey, patch: ChangeRequestMirrorPatch, tx?: DbExecutor): Promise<ChangeRequestMirrorRecord>;
  /** Remove the row. Answers whether one went. */
  remove(changeRequestNumber: number, tx?: DbExecutor): Promise<boolean>;
}

/** A change request, as far as its mirror needs it. */
export interface MirroredChangeRequest {
  readonly number: number;
  readonly title: string;
  readonly description: string;
  /** Branch references (`~<key>~<branch>` outside the first repository). */
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly state: 'open' | 'merged' | 'closed';
  /** When it was merged or closed in Hexis. Null while open. */
  readonly settledAt: Date | null;
}

/** The change requests, read for their mirror. Nothing here reaches git. */
export interface IChangeRequestReader {
  byNumber(number: number): Promise<MirroredChangeRequest | null>;
  /** The numbers of the open change requests whose branches are in this repository. */
  openNumbersIn(repositoryKey: string): Promise<number[]>;
}

/** What the mirror reads of a repository. */
export type MirroredRepository = Pick<RepositoryRecord, 'id' | 'key' | 'source' | 'url' | 'syncDirection' | 'crMirror'>;

/**
 * What a state seen on the host does to the change request in Hexis. The
 * composition root hands these over; the mirror itself never writes a change
 * request. Each answers whether the change request is in that state now. A
 * false answer is asked again at the next exchange: the merge may not have
 * arrived through the sync yet.
 */
export interface HostOutcomes {
  /** The pull request was merged on the host. */
  merged(changeRequestNumber: number, mergeCommit: string | null): Promise<boolean>;
  /** The pull request was closed on the host without merging. */
  closed(changeRequestNumber: number): Promise<boolean>;
}

/** What the interface shows of a change request's mirror. */
export interface ChangeRequestMirrorLink {
  readonly host: RepositoryCrMirror;
  /** The pull request's address. Null while the host has not opened it. */
  readonly url: string | null;
  readonly state: HostPullRequestState | null;
  /** What the last failed call to the host said. Null when the last one worked. */
  readonly problem: string | null;
}
