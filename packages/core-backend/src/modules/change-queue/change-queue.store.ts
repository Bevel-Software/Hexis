import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { DbExecutor } from '../database/index.js';
import { changeQueue, changeQueueItems } from '../database/index.js';
import { canonicalEmail } from '../../shared/email-identity.js';
import { canonicalWorkspaceId } from '../../shared/workspace-id.js';
import type {
  ChangeAuthor,
  ChangeQueueEntry,
  ChangeQueueItem,
  ChangeQueueKind,
  ChangeQueueOperation,
  ChangeQueueStatus,
  EnqueueChangeInput,
  IChangeQueue,
} from './change-queue.contract.js';

type Row = typeof changeQueue.$inferSelect;

/** What a space with no repository queues under: `space:<space id>`. Kept as it is written. */
const SPACE_QUEUE_PREFIX = 'space:';

/**
 * The one spelling of a workspace in the queue, so the writer and the runner
 * meet on the same rows: a workspace id in its canonical (encoded) form, as
 * `pending_commits` keeps it; a space's own queue name unchanged.
 */
function queueKey(workspaceId: string): string {
  return workspaceId.startsWith(SPACE_QUEUE_PREFIX) ? workspaceId : canonicalWorkspaceId(workspaceId);
}

/** The change queue, in the `change_queue` and `change_queue_items` tables. */
export class DbChangeQueue implements IChangeQueue {
  constructor(private readonly db: DbExecutor) {}

  async enqueue(input: EnqueueChangeInput, tx?: DbExecutor): Promise<number> {
    for (const item of input.items) {
      if (item.operation === 'move' && !item.newPath) throw new Error(`a queued move names where the file goes: ${JSON.stringify(item.path)}`);
    }
    const email = canonicalEmail(input.author.email);
    const madeByEmail = input.madeBy ? canonicalEmail(input.madeBy.email) : null;
    return (tx ?? this.db).transaction(async (t) => {
      const [entry] = await t
        .insert(changeQueue)
        .values({
          workspaceId: queueKey(input.workspaceId),
          repositoryId: input.repositoryId ?? null,
          branch: input.branch ?? '',
          kind: input.kind,
          crNumber: input.crNumber ?? null,
          commits: input.commits ?? null,
          message: input.message ?? null,
          authorEmail: email,
          authorEmailBidx: email,
          authorName: input.author.name,
          madeByEmail,
          madeByEmailBidx: madeByEmail,
          madeByName: input.madeBy?.name ?? null,
        })
        .returning({ id: changeQueue.id });
      if (input.items.length > 0) {
        await t.insert(changeQueueItems).values(
          input.items.map((item, seq) => ({
            queueId: entry.id,
            seq,
            operation: item.operation,
            path: item.path,
            newPath: item.newPath ?? null,
            nodeId: item.nodeId ?? null,
            content: item.content ?? null,
            blobId: item.blobId ?? null,
            mode: item.mode ?? null,
            baseBlobId: item.baseBlobId ?? null,
          })),
        );
      }
      return entry.id;
    });
  }

  /**
   * One statement, which is what makes it a claim. The entry taken is the
   * workspace's oldest `waiting` one, and only when no other entry of the
   * workspace is `applying` and no older one is `waiting` or `failed`.
   * `waiting` is in that list for the caller that arrives while another holds
   * the oldest row: it skips the locked row, and the next one must not be
   * handed to it. "No other", not "no older", for an entry queued again
   * behind a newer one that is being applied.
   */
  async claimNext(workspaceId: string): Promise<ChangeQueueEntry | null> {
    const key = queueKey(workspaceId);
    const [claimed] = await this.db
      .update(changeQueue)
      // To the millisecond, which is what a `Date` carries: the claim is compared as it was read.
      .set({ status: 'applying', claimedAt: sql`date_trunc('milliseconds', now())` })
      .where(
        sql`${changeQueue.id} = (
          select q.id from ${changeQueue} q
          where q.workspace_id = ${key}
            and q.status = 'waiting'
            and not exists (
              select 1 from ${changeQueue} other
              where other.workspace_id = ${key}
                and other.id <> q.id
                and (other.status = 'applying' or (other.id < q.id and other.status in ('waiting', 'failed')))
            )
          order by q.id
          limit 1
          for update skip locked
        )`,
      )
      .returning();
    return claimed ? toEntry(claimed) : null;
  }

  async byId(id: number): Promise<ChangeQueueEntry | null> {
    const [row] = await this.db.select().from(changeQueue).where(eq(changeQueue.id, id)).limit(1);
    return row ? toEntry(row) : null;
  }

  async itemsOf(id: number): Promise<ChangeQueueItem[]> {
    const rows = await this.db
      .select()
      .from(changeQueueItems)
      .where(eq(changeQueueItems.queueId, id))
      .orderBy(asc(changeQueueItems.seq));
    return rows.map((row) => ({
      operation: row.operation as ChangeQueueOperation,
      path: row.path,
      newPath: row.newPath,
      nodeId: row.nodeId,
      content: row.content,
      blobId: row.blobId,
      mode: row.mode,
      baseBlobId: row.baseBlobId,
    }));
  }

  async markApplied(id: number, outcome: { commitSha?: string | null }, tx?: DbExecutor): Promise<boolean> {
    return this.settle(tx, id, { status: 'applied', commitSha: outcome.commitSha ?? null, lastError: null, appliedAt: sql`now()` });
  }

  async markConflict(id: number, error: string, tx?: DbExecutor): Promise<boolean> {
    return this.settle(tx, id, { status: 'conflict', lastError: error });
  }

  async markFailed(id: number, error: string, tx?: DbExecutor): Promise<boolean> {
    return this.settle(tx, id, { status: 'failed', lastError: error, attempts: sql`${changeQueue.attempts} + 1` });
  }

  /** Only an entry that is `applying` is settled: a runner whose entry was revived under it settles nothing. */
  private async settle(tx: DbExecutor | undefined, id: number, set: PgUpdateSetSource<typeof changeQueue>): Promise<boolean> {
    const settled = await (tx ?? this.db)
      .update(changeQueue)
      .set(set)
      .where(and(eq(changeQueue.id, id), eq(changeQueue.status, 'applying')))
      .returning({ id: changeQueue.id });
    return settled.length > 0;
  }

  async requeue(id: number, tx?: DbExecutor): Promise<boolean> {
    const queued = await (tx ?? this.db)
      .update(changeQueue)
      .set({ status: 'waiting' })
      .where(and(eq(changeQueue.id, id), inArray(changeQueue.status, ['failed', 'conflict'])))
      .returning({ id: changeQueue.id });
    return queued.length > 0;
  }

  async requeueFailed(): Promise<number> {
    const queued = await this.db.update(changeQueue).set({ status: 'waiting' }).where(eq(changeQueue.status, 'failed')).returning({ id: changeQueue.id });
    return queued.length;
  }

  async workspacesWithWaiting(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ workspaceId: changeQueue.workspaceId })
      .from(changeQueue)
      .where(eq(changeQueue.status, 'waiting'))
      .orderBy(asc(changeQueue.workspaceId));
    return rows.map((row) => row.workspaceId);
  }

  /**
   * When the oldest entry not committed yet was queued, or null when nothing
   * waits: how far behind git is. Of `workspaceIds` only, when given (a
   * draft's saves wait for their bundle by design; a default branch's do not).
   */
  async oldestWaitingAt(workspaceIds?: readonly string[]): Promise<Date | null> {
    if (workspaceIds?.length === 0) return null;
    const [row] = await this.db
      .select({ createdAt: changeQueue.createdAt })
      .from(changeQueue)
      .where(
        and(
          inArray(changeQueue.status, ['waiting', 'applying', 'failed']),
          workspaceIds === undefined ? undefined : inArray(changeQueue.workspaceId, workspaceIds.map(queueKey)),
        ),
      )
      .orderBy(asc(changeQueue.createdAt))
      .limit(1);
    return row?.createdAt ?? null;
  }

  /** Is an entry of `workspaceId` left failed, with every later change of the workspace waiting behind it? */
  async hasFailed(workspaceId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: changeQueue.id })
      .from(changeQueue)
      .where(and(eq(changeQueue.status, 'failed'), eq(changeQueue.workspaceId, queueKey(workspaceId))))
      .limit(1);
    return row !== undefined;
  }

  async pendingCount(workspaceId?: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(changeQueue)
      .where(
        and(
          inArray(changeQueue.status, ['waiting', 'applying', 'failed']),
          workspaceId === undefined ? undefined : eq(changeQueue.workspaceId, queueKey(workspaceId)),
        ),
      );
    return row?.count ?? 0;
  }

  async reviveApplying(olderThanMs: number): Promise<number> {
    const revived = await this.db
      .update(changeQueue)
      .set({ status: 'waiting', claimedAt: null })
      .where(
        and(
          eq(changeQueue.status, 'applying'),
          // No claim time: taken by a release before claims were timed.
          sql`(${changeQueue.claimedAt} is null or ${changeQueue.claimedAt} < now() - make_interval(secs => ${olderThanMs / 1000}))`,
        ),
      )
      .returning({ id: changeQueue.id });
    return revived.length;
  }

  async holds(entry: Pick<ChangeQueueEntry, 'id' | 'claimedAt'>): Promise<boolean> {
    if (entry.claimedAt === null) return false;
    const [row] = await this.db
      .select({ id: changeQueue.id })
      .from(changeQueue)
      .where(and(eq(changeQueue.id, entry.id), eq(changeQueue.status, 'applying'), eq(changeQueue.claimedAt, entry.claimedAt)))
      .limit(1);
    return row !== undefined;
  }
}

function toEntry(row: Row): ChangeQueueEntry {
  const madeBy: ChangeAuthor | undefined =
    row.madeByEmail !== null && row.madeByName !== null ? { name: row.madeByName, email: row.madeByEmail } : undefined;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    repositoryId: row.repositoryId,
    branch: row.branch,
    // The columns are `text` with a CHECK each, which is what makes these casts honest.
    kind: row.kind as ChangeQueueKind,
    crNumber: row.crNumber,
    commits: row.commits,
    message: row.message,
    author: { name: row.authorName, email: row.authorEmail },
    ...(madeBy ? { madeBy } : {}),
    status: row.status as ChangeQueueStatus,
    attempts: row.attempts,
    lastError: row.lastError,
    commitSha: row.commitSha,
    createdAt: row.createdAt,
    appliedAt: row.appliedAt,
    claimedAt: row.claimedAt,
  };
}
