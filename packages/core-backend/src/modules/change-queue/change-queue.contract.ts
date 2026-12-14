import type { DbExecutor } from '../database/index.js';

/** `save`: files changed in Hexis. `merge`: a branch or change request merged. `incoming`: commits that arrived from the host. */
export type ChangeQueueKind = 'save' | 'merge' | 'incoming';

/**
 *   waiting    not applied yet
 *   applying   a runner has taken it
 *   applied    done
 *   conflict   it could not be applied over what is there; a person decides
 *   failed     an attempt broke; it keeps its place until it is queued again
 */
export type ChangeQueueStatus = 'waiting' | 'applying' | 'applied' | 'conflict' | 'failed';

export type ChangeQueueOperation = 'write' | 'delete' | 'move';

/** A person, as a change names its author. */
export interface ChangeAuthor {
  readonly name: string;
  readonly email: string;
}

/** One file of a queued change. */
export interface ChangeQueueItem {
  readonly operation: ChangeQueueOperation;
  /** A repository path, or a space path for a space with no repository. */
  readonly path: string;
  /** Where a moved file goes. */
  readonly newPath?: string | null;
  readonly nodeId?: string | null;
  /** The new text, when it rides in the entry. */
  readonly content?: string | null;
  /** The new content's object id, when it is already in the repository. */
  readonly blobId?: string | null;
  readonly mode?: string | null;
  /**
   * The content id of what the file held when it was changed; null when no
   * file was there. Absent: not recorded, and the item is applied as it is.
   * On a draft the bundler reads it; on a default branch the runner does,
   * for a text it writes.
   */
  readonly baseBlobId?: string | null;
}

export interface EnqueueChangeInput {
  /** The repository-qualified workspace, or `space:<space id>` for a space with no repository. */
  readonly workspaceId: string;
  readonly repositoryId?: string | null;
  readonly branch?: string;
  readonly kind: ChangeQueueKind;
  readonly author: ChangeAuthor;
  /** The person behind the author, when the author is a bot. */
  readonly madeBy?: ChangeAuthor;
  readonly message?: string | null;
  readonly crNumber?: number | null;
  /** For a merge or an incoming entry: the commits it brings. */
  readonly commits?: string | null;
  /** The files, in the order they are applied. */
  readonly items: readonly ChangeQueueItem[];
}

/** One queue entry, without its files. */
export interface ChangeQueueEntry {
  readonly id: number;
  readonly workspaceId: string;
  readonly repositoryId: string | null;
  readonly branch: string;
  readonly kind: ChangeQueueKind;
  readonly crNumber: number | null;
  readonly commits: string | null;
  readonly message: string | null;
  readonly author: ChangeAuthor;
  readonly madeBy?: ChangeAuthor;
  readonly status: ChangeQueueStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly commitSha: string | null;
  readonly createdAt: Date;
  readonly appliedAt: Date | null;
  /** When a runner took it; null while it waits. The claim is that moment (`holds`). */
  readonly claimedAt: Date | null;
}

/**
 * The queue of changes waiting to be applied: one queue per workspace,
 * applied strictly in the order the entries were queued. Shared through the
 * database, so any server-worker may queue and any runner may claim.
 */
export interface IChangeQueue {
  /** Queue one change with its files, together or not at all. Answers the entry's id. */
  enqueue(input: EnqueueChangeInput, tx?: DbExecutor): Promise<number>;
  /**
   * Take the next entry of a workspace: its oldest `waiting` one, marked
   * `applying`. Answers null when there is none, when another entry of the
   * workspace is `applying`, and when an older one is `failed`: one entry of
   * a workspace is applied at a time, and nothing overtakes an entry that has
   * not been settled. Two callers never get the same entry.
   */
  claimNext(workspaceId: string): Promise<ChangeQueueEntry | null>;
  /** One entry as it stands, or null. */
  byId(id: number): Promise<ChangeQueueEntry | null>;
  /** The files of an entry, in order. */
  itemsOf(id: number): Promise<ChangeQueueItem[]>;
  /** The claimed entry was applied. Answers false when the entry is not `applying`. */
  markApplied(id: number, outcome: { commitSha?: string | null }, tx?: DbExecutor): Promise<boolean>;
  /** The claimed entry cannot be applied over what is there. Later entries go on. */
  markConflict(id: number, error: string, tx?: DbExecutor): Promise<boolean>;
  /** An attempt at the claimed entry broke: one more attempt is counted and the entry keeps its place. */
  markFailed(id: number, error: string, tx?: DbExecutor): Promise<boolean>;
  /** Put a `failed` or `conflict` entry back to `waiting`. Answers whether one was. */
  requeue(id: number, tx?: DbExecutor): Promise<boolean>;
  /**
   * Put every `failed` entry back to `waiting`, for another round of
   * attempts: what broke it (a refused commit, a host that was away) may be
   * over. Its place and its count of attempts stay. Answers how many.
   */
  requeueFailed(): Promise<number>;
  /** The workspaces that have an entry `waiting`. */
  workspacesWithWaiting(): Promise<string[]>;
  /** How many entries are not settled yet (`waiting`, `applying` or `failed`), of one workspace or of all. */
  pendingCount(workspaceId?: string): Promise<number>;
  /**
   * Every entry a runner took more than `olderThanMs` ago and never settled,
   * back to `waiting`: the runner that took it is gone. A claim younger than
   * that is a live runner's and is left. Answers how many.
   */
  reviveApplying(olderThanMs: number): Promise<number>;
  /**
   * Whether the entry is still this runner's: `applying`, under the claim the
   * entry was read with. False once it was taken back and claimed again.
   */
  holds(entry: Pick<ChangeQueueEntry, 'id' | 'claimedAt'>): Promise<boolean>;
}
