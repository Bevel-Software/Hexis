/**
 * Persistent queue of "files written to disk but not yet committed to git."
 *
 * Decouples the lock-release path from git work: `VersionControlService.releaseLock`
 * enqueues a row and returns immediately; the background `PendingCommitsWorker`
 * drains rows by running `commitFile + push`. Persistence is the point — a
 * process crash mid-commit (the bug class that stranded the `GTM/Uploads/*.docx`
 * files) leaves resumable work for the next worker pass instead of an orphan
 * on disk that nobody will ever commit.
 *
 * See `lock-decoupling-plan.md` for the full design context.
 *
 * Lifecycle of a row:
 *
 *     enqueue ──> status='pending'
 *           │
 *     claimNext (atomic UPDATE) ──> status='running'
 *           │
 *     ┌─────┴─────────────────────────────┐
 *     │ commit + push succeeds            │ commit/push throws
 *     ▼                                   ▼
 *     markSucceeded                       attempts++
 *     (row deleted)              ┌────────┴────────────────┐
 *                                │ attempts < N_TRANSIENT  │ attempts ≥ N_TRANSIENT
 *                                ▼                          ▼
 *                                markTransientFailure       markRecoveryStarted
 *                                (status='pending';          (recoveryAgentRuns++;
 *                                 backoff via                 attempts=0;
 *                                 last_attempted_at)          status='pending')
 *                                                              │
 *                                                              ▼
 *                                                  if recoveryAgentRuns ≥ N_RECOVERY:
 *                                                    markNeedsAttention
 *                                                    (status='needs_attention')
 */

import { and, asc, eq, inArray, isNull, min, or, sql, type SQL } from 'drizzle-orm';
import { logger } from '../../shared/logging.js';

const log = logger('pending-commits');
import type { Database } from '../database/index.js';
import { canonicalEmail } from '../../shared/email-identity.js';
import { madeByColumns } from './made-by.js';
import { pendingCommits } from '../database/index.js';
import { canonicalWorkspaceId } from '../../shared/workspace-id.js';

/**
 * Transient-failure budget per recovery cycle. After this many consecutive
 * `commit + push` failures we hand off to the recovery agent (which gets its
 * own budget of N_RECOVERY runs before we escalate). 3 covers a normal
 * teammate-pushed-while-we-were-pushing race plus a backoff retry, while
 * keeping recovery latency bounded for genuinely stuck rows.
 */
export const N_TRANSIENT = 3;

/**
 * How many full recovery-agent runs we kick off before declaring a row
 * unrecoverable and emitting a `'system'` feedback notice. Each run gets a
 * fresh transient budget, so the real ceiling is `N_TRANSIENT × N_RECOVERY`
 * commit attempts per row.
 */
export const N_RECOVERY = 3;

/**
 * Exponential backoff between transient retries, indexed by the current
 * `pending_commits.attempts` value. `claimNext` reads `BACKOFF_MS[attempts]`
 * straight off the row, so:
 *
 *   - `attempts === 0` (fresh enqueue, never tried) is gated by
 *     `BACKOFF_MS[0]` only when `last_attempted_at` is already set — the
 *     usual first-sight case has `last_attempted_at IS NULL` and skips
 *     backoff entirely. The `attempts === 0` arm matters for
 *     recovery-reset rows (see `markRecoveryStarted`), which leave
 *     `last_attempted_at` populated.
 *   - After `markTransientFailure` bumps `attempts` to `1`, the next
 *     retry waits `BACKOFF_MS[1]` (5s).
 *   - And so on, up to `attempts === N_TRANSIENT - 1`, after which the
 *     row leaves the transient-retry phase entirely.
 *
 * Length therefore needs `>= N_TRANSIENT` so every value of `attempts` in
 * `[0, N_TRANSIENT)` has a defined backoff entry.
 */
export const BACKOFF_MS = [1_000, 5_000, 30_000];

// Lives in `shared/workspace-id.ts`, beside the encoding it canonicalises to;
// re-exported for this module's existing importers.
export { canonicalWorkspaceId };

export interface PendingCommit {
  id: string;
  workspaceId: string;
  branch: string;
  path: string;
  authorEmail: string;
  authorName: string;
  /** For a bot's change: the person behind the bot, named beside it on the commit. */
  madeByEmail: string | null;
  madeByName: string | null;
  queuedAt: Date;
  status: 'pending' | 'running' | 'needs_attention';
  attempts: number;
  recoveryAgentRuns: number;
  lastAttemptedAt: Date | null;
  lastError: string | null;
}

export interface EnqueueInput {
  workspaceId: string;
  branch: string;
  path: string;
  authorEmail: string;
  authorName: string;
  /** For a bot's change: the person who made the connection it acts through. */
  madeBy?: { name: string; email: string };
}

export interface WorkspaceDescriptor {
  id: string;
  branch: string;
}

type Row = typeof pendingCommits.$inferSelect;

function rowToPending(row: Row): PendingCommit {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    branch: row.branch,
    path: row.path,
    authorEmail: row.authorEmail,
    authorName: row.authorName,
    madeByEmail: row.madeByEmail ?? null,
    madeByName: row.madeByName ?? null,
    queuedAt: row.queuedAt,
    status: row.status as PendingCommit['status'],
    attempts: row.attempts,
    recoveryAgentRuns: row.recoveryAgentRuns,
    lastAttemptedAt: row.lastAttemptedAt,
    lastError: row.lastError,
  };
}

/**
 * Caller for `startupReconcile` — yields paths the working tree currently
 * has dirty but `pending_commits` doesn't know about (orphans from a prior
 * process crash). Injected rather than baked in so this service stays
 * database-only and the WorkspaceService keeps owning the on-disk walk.
 */
export interface OrphanScanner {
  scan(workspace: WorkspaceDescriptor): Promise<
    Array<{ path: string }>
  >;
}

export class PendingCommitsService {
  constructor(private readonly db: Database) {}

  /**
   * Enqueue a path for the worker to commit. De-duplicates on
   * `(workspaceId, branch, path)`: a second save of the same file while a
   * prior row is still pending bumps `queued_at` so the latest save's bytes
   * win when the row is eventually claimed (commitFile commits whatever's
   * on disk, not "the version that triggered this row"). A row that's
   * `running` or `needs_attention` is left alone — both states represent
   * in-flight or terminal work the caller shouldn't disturb.
   *
   * A bot's save is queued like anyone's, beside the person behind it
   * (`madeBy`), and never refused for that person: its bytes are already on
   * disk, possibly on top of another save still queued for the same path,
   * so a refusal would leave them nobody's to commit and nothing safe to
   * put back. It does not join the record writers' lock (`holdMaker`) for
   * the same reason. Account erasure rewrites the person out of the row in
   * its transaction and once more after it commits; a row the worker
   * claimed before that, or one written after the second pass, commits
   * with the name it was queued with, as every commit made before the
   * erasure keeps its names: git history is never rewritten.
   */
  async enqueue(input: EnqueueInput): Promise<void> {
    const email = canonicalEmail(input.authorEmail);
    // Store the canonical (encoded) workspace id so the worker's per-workspace
    // claim — which keys on `knownWorkspaces()`'s encoded ids — can find this row
    // even when the enqueuing route delivered a URL-decoded id.
    const workspaceId = canonicalWorkspaceId(input.workspaceId);
    // Try to refresh an existing pending row for this path first. If nothing
    // matches, fall through to an INSERT. The `releaseLock` call path serialises
    // these two statements under the per-workspace mutex (`mutex.run(workspaceId,
    // ...)`), so user-driven saves can't interleave here. `startupReconcile`
    // bypasses the mutex (it enqueues orphans found on disk at boot), but the
    // schema explicitly allows duplicate `(workspaceId, branch, path)` rows
    // (see `database/schema.ts` near the `pendingCommits` definition), so a
    // racing INSERT just produces a second row the worker will collapse on its
    // next idempotent commit pass — no constraint violation, no double-commit.
    const updated = await this.db
      .update(pendingCommits)
      .set({
        queuedAt: new Date(),
        authorEmail: email,
        authorEmailBidx: email,
        authorName: input.authorName,
        ...madeByColumns(input.madeBy),
        // Reset transient counters — this is effectively a fresh enqueue.
        attempts: 0,
        lastError: null,
        lastAttemptedAt: null,
      })
      .where(
        and(
          eq(pendingCommits.workspaceId, workspaceId),
          eq(pendingCommits.branch, input.branch),
          eq(pendingCommits.path, input.path),
          eq(pendingCommits.status, 'pending'),
        ),
      )
      .returning({ id: pendingCommits.id });
    if (updated.length > 0) return;
    await this.db.insert(pendingCommits).values({
      workspaceId,
      branch: input.branch,
      path: input.path,
      authorEmail: email,
      authorEmailBidx: email,
      authorName: input.authorName,
      ...madeByColumns(input.madeBy),
    });
  }

  /**
   * Enqueue ONLY when no row — in ANY status — exists for
   * `(workspaceId, branch, path)`. The pull-conflict recovery dispatch uses
   * this instead of `enqueue` because that path can fire repeatedly (every
   * branch focus / merge retries the pull) and `enqueue`'s refresh
   * semantics would reset the existing row's retry counters each time —
   * starving the worker's ladder so the recovery agent never spawns. A
   * `needs_attention` row also blocks re-entry on purpose: the ladder
   * already escalated that divergence to a human; spawning more agents on
   * it would loop.
   *
   * Returns whether a row was inserted. Race window between the existence
   * check and the insert is harmless — the schema allows duplicate rows and
   * the worker's idempotent commit pass collapses them (same reasoning as
   * `startupReconcile`'s bypass of the mutex).
   */
  async enqueueIfAbsent(input: EnqueueInput): Promise<boolean> {
    const workspaceId = canonicalWorkspaceId(input.workspaceId);
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(pendingCommits)
      .where(
        and(
          eq(pendingCommits.workspaceId, workspaceId),
          eq(pendingCommits.branch, input.branch),
          eq(pendingCommits.path, input.path),
        ),
      );
    if ((rows[0]?.count ?? 0) > 0) return false;
    const email = canonicalEmail(input.authorEmail);
    await this.db.insert(pendingCommits).values({
      workspaceId,
      branch: input.branch,
      path: input.path,
      authorEmail: email,
      authorEmailBidx: email,
      authorName: input.authorName,
      ...madeByColumns(input.madeBy),
    });
    return true;
  }

  /**
   * Atomically claim the next ready row for `workspaceId`. "Ready" means:
   *
   *   - `status = 'pending'`, AND
   *   - either `last_attempted_at IS NULL` (never tried yet) OR
   *     `last_attempted_at + backoff(attempts) <= now()` (backoff elapsed).
   *     `backoff(attempts)` (not `attempts - 1`) is intentional: it covers
   *     the recovery-reset case where `attempts` is `0` but
   *     `last_attempted_at` is non-null, otherwise the row would fall into
   *     the default arm and idle for the max backoff after each recovery.
   *
   * Uses `FOR UPDATE SKIP LOCKED` inside a sub-select so two worker passes
   * (in case a future deploy ever runs multiple processes) can't double-claim
   * the same row. The outer UPDATE flips `status` to `'running'` and bumps
   * `last_attempted_at` to fence subsequent loops.
   *
   * Returns the claimed row, or `null` if nothing is ready.
   */
  async claimNext(rawWorkspaceId: string, now: Date): Promise<PendingCommit | null> {
    // Match the canonical form `enqueue` stores (see `canonicalWorkspaceId`).
    const workspaceId = canonicalWorkspaceId(rawWorkspaceId);
    const readyExpr = readyPredicate(now);
    const claimed = await this.db
      .update(pendingCommits)
      .set({ status: 'running', lastAttemptedAt: now })
      .where(
        sql`${pendingCommits.id} = (
          SELECT ${pendingCommits.id} FROM ${pendingCommits}
          WHERE ${pendingCommits.workspaceId} = ${workspaceId}
            AND ${pendingCommits.status} = 'pending'
            AND ${readyExpr}
          ORDER BY ${pendingCommits.queuedAt} ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )`,
      )
      .returning();
    return claimed.length > 0 ? rowToPending(claimed[0]) : null;
  }

  /**
   * The workspaces that have at least one `pending` row, ready or not: where
   * the worker has something to drain now or soon. Read from the queue, so
   * it names a workspace whichever server-worker queued the row.
   */
  async workspacesWithPendingRows(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ workspaceId: pendingCommits.workspaceId })
      .from(pendingCommits)
      .where(eq(pendingCommits.status, 'pending'));
    return rows.map((row) => row.workspaceId);
  }

  /**
   * Whether another row is ready for `workspaceId` right now — a peek, with
   * the same readiness rule `claimNext` uses but claiming nothing.
   *
   * The worker asks this AFTER claiming a row, to learn whether the one in
   * hand is the last of a burst. Everything before the last can skip the
   * advisory commit validator: it parses the whole KB to produce a report
   * that is only logged, and re-parsing per file made a bulk change (a
   * migration, an agent run) cost one full parse per commit.
   */
  async hasReadyRow(rawWorkspaceId: string, now: Date): Promise<boolean> {
    const workspaceId = canonicalWorkspaceId(rawWorkspaceId);
    const rows = await this.db
      .select({ id: pendingCommits.id })
      .from(pendingCommits)
      .where(
        and(
          eq(pendingCommits.workspaceId, workspaceId),
          eq(pendingCommits.status, 'pending'),
          readyPredicate(now),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Commit + push landed. Drop the row.
   */
  async markSucceeded(id: string): Promise<void> {
    await this.db.delete(pendingCommits).where(eq(pendingCommits.id, id));
  }

  /**
   * Transient failure. Bump `attempts`, store the error, flip back to
   * `'pending'` so the next worker pass can re-claim once backoff elapses.
   * Caller (worker) only invokes this when `attempts + 1 < N_TRANSIENT`.
   */
  async markTransientFailure(id: string, error: string): Promise<void> {
    await this.db
      .update(pendingCommits)
      .set({
        status: 'pending',
        attempts: sql`${pendingCommits.attempts} + 1`,
        lastError: error,
        lastAttemptedAt: new Date(),
      })
      .where(eq(pendingCommits.id, id));
  }

  /**
   * About to spawn a recovery agent. Bump `recovery_agent_runs`, reset
   * `attempts` to 0 so the post-recovery commits get a fresh transient
   * budget, flip back to `'pending'` so the next worker pass picks the
   * row up again (post-recovery the underlying error is usually fixed).
   */
  async markRecoveryStarted(id: string): Promise<void> {
    await this.db
      .update(pendingCommits)
      .set({
        status: 'pending',
        attempts: 0,
        recoveryAgentRuns: sql`${pendingCommits.recoveryAgentRuns} + 1`,
        lastAttemptedAt: new Date(),
      })
      .where(eq(pendingCommits.id, id));
  }

  /**
   * Terminal failure: the worker stops trying. The row stays in
   * `needs_attention` until `VersionControlService` finds nothing of its save
   * left to push (checked before a merge out of the branch is refused over
   * it, and at startup), then it is removed. A save of the same file lands as
   * a row of its own, which is how a person lands a change still missing; once
   * it has landed, that same check finds nothing of this row left to push. The
   * worker emits a `'system'` feedback notice in the same pass — that lives
   * in the worker, not here, so the service stays storage-only.
   */
  async markNeedsAttention(id: string, error: string): Promise<void> {
    await this.db
      .update(pendingCommits)
      .set({
        status: 'needs_attention',
        lastError: error,
        lastAttemptedAt: new Date(),
      })
      .where(eq(pendingCommits.id, id));
  }

  /**
   * Take every commit still queued for `branch` out of the worker's reach,
   * and answer how many moved.
   *
   * The one caller is the knowledge-base repository being REPLACED. A release
   * ENQUEUES the bytes and only then drops its lock, so the moment the locks
   * on a branch are dropped there may be rows already waiting — bytes that
   * were written against a working copy of the repository that is gone. Left
   * `pending`, the worker would pick them up after the re-clone and commit
   * them onto a same-named branch of a DIFFERENT repository: someone else's
   * file, overwritten by a change nobody made to it.
   *
   * `needs_attention`, not deleted — the same rule as everything else about a
   * replacement: the reason is on the row, and the working copy that was set
   * aside keeps the bytes. The row itself is cleared by the ordinary rule
   * (`VersionControlService.clearEscalatedCommits`), which reads the new
   * working copy: once that one has nothing of the file left to push, the row
   * goes, and the set-aside copy stays on disk for a person to look in.
   * `running` rows go too: the worker checks the row back in when it finishes,
   * and a row it is mid-flight with is exactly one whose destination just
   * changed under it.
   */
  async markNeedsAttentionOnBranch(branch: string, error: string): Promise<number> {
    return this.escalateQueued(eq(pendingCommits.branch, branch), error);
  }

  /** Every commit still queued that `which` selects goes to a person, with the reason. Answers how many. */
  private async escalateQueued(which: SQL, error: string): Promise<number> {
    const moved = await this.db
      .update(pendingCommits)
      .set({
        status: 'needs_attention',
        lastError: error,
        lastAttemptedAt: new Date(),
      })
      .where(and(which, inArray(pendingCommits.status, ['pending', 'running'])))
      .returning({ id: pendingCommits.id });
    return moved.length;
  }

  /**
   * The same, for every commit still queued against ONE WORKING COPY, and
   * answer how many moved.
   *
   * The caller is the startup phase setting a working copy aside: a clone of
   * a repository the configured one shares no history with. Whatever was
   * queued for it was written against that clone, on any branch, the default
   * one included, and the directory the worker would write to is now a fresh
   * clone of another repository. Closing change requests covers the branches
   * of the requests that were closed and nothing else, which is why this is
   * keyed on the working copy: it is the thing that was replaced.
   *
   * A working copy that was only pointed at a new address (the same
   * repository, moved) keeps its queue, and is never passed here.
   */
  async markNeedsAttentionInWorkspace(workspaceId: string, error: string): Promise<number> {
    // The canonical form `enqueue` stores (see `canonicalWorkspaceId`), so the
    // caller's spelling of the id cannot make this match nothing.
    return this.escalateQueued(eq(pendingCommits.workspaceId, canonicalWorkspaceId(workspaceId)), error);
  }

  /**
   * When the oldest commit still waiting to land was queued, or null when
   * nothing waits — the readiness answer's one number. `pending` and
   * `running` both count: a row the worker holds is still not in git, and a
   * row it holds for too long is exactly the stall this measures.
   * `needs_attention` does not: that row has already been escalated through
   * the notice sink and waits for a person to save the file again, and
   * counting it here would keep the deployment "degraded" until then rather
   * than saying whether draining keeps up.
   */
  async oldestQueuedAt(): Promise<Date | null> {
    const [row] = await this.db
      .select({ oldest: min(pendingCommits.queuedAt) })
      .from(pendingCommits)
      .where(inArray(pendingCommits.status, ['pending', 'running']));
    return row?.oldest ?? null;
  }

  /**
   * Every row escalated to `needs_attention` — on `branch` when one is
   * named — oldest first. What `VersionControlService` checks against git to
   * clear the rows whose save has nothing left to push.
   */
  async listNeedsAttention(branch?: string): Promise<PendingCommit[]> {
    const escalated = eq(pendingCommits.status, 'needs_attention');
    const rows = await this.db
      .select()
      .from(pendingCommits)
      .where(branch === undefined ? escalated : and(escalated, eq(pendingCommits.branch, branch)))
      .orderBy(asc(pendingCommits.queuedAt), asc(pendingCommits.id));
    return rows.map(rowToPending);
  }

  /**
   * Delete the rows of `ids` that are still `needs_attention`, and answer the
   * ones deleted. The status is part of the statement, so a row the worker
   * drives (`pending`, `running`) is never removed here, whatever id is passed.
   */
  async removeEscalated(ids: readonly string[]): Promise<PendingCommit[]> {
    if (ids.length === 0) return [];
    const removed = await this.db
      .delete(pendingCommits)
      .where(and(inArray(pendingCommits.id, [...ids]), eq(pendingCommits.status, 'needs_attention')))
      .returning();
    return removed.map(rowToPending);
  }

  /**
   * Test / admin helper — how many `pending` rows for this workspace?
   * `running` and `needs_attention` are excluded; both represent work the
   * worker is NOT going to pick up on its next sweep.
   */
  async countPending(rawWorkspaceId: string): Promise<number> {
    const workspaceId = canonicalWorkspaceId(rawWorkspaceId);
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(pendingCommits)
      .where(
        and(
          eq(pendingCommits.workspaceId, workspaceId),
          eq(pendingCommits.status, 'pending'),
        ),
      );
    return rows[0]?.count ?? 0;
  }

  /**
   * What still stands between `branch`'s saved files and its remote: how many
   * commits are queued (`pending` or `running` — a row the worker holds is not
   * pushed yet either), which were escalated to `needs_attention` (their
   * working copy and path, oldest first), and the message of the oldest of
   * those, or null when none was.
   *
   * Keyed on the branch the row was written for, not a workspace id: the
   * question is asked by `mergeBranch`, which merges what the REMOTE holds of
   * that branch, whichever clone the bytes are waiting in.
   */
  async queuedOnBranch(branch: string): Promise<{
    queued: number;
    stuck: Array<{ workspaceId: string; path: string }>;
    needsAttention: string | null;
  }> {
    const rows = await this.db
      .select({
        status: pendingCommits.status,
        lastError: pendingCommits.lastError,
        workspaceId: pendingCommits.workspaceId,
        path: pendingCommits.path,
      })
      .from(pendingCommits)
      .where(eq(pendingCommits.branch, branch))
      // Oldest first, so the message reported is the same on every call.
      .orderBy(asc(pendingCommits.queuedAt), asc(pendingCommits.id));
    const stuck = rows.filter((r) => r.status === 'needs_attention');
    return {
      queued: rows.filter((r) => r.status === 'pending' || r.status === 'running').length,
      stuck: stuck.map((r) => ({ workspaceId: r.workspaceId, path: r.path })),
      needsAttention:
        stuck.length === 0 ? null : (stuck[0]?.lastError || 'A queued commit on this branch failed and needs a person.'),
    };
  }

  /**
   * Is a LIVE row — `pending` or `running`, the statuses the worker will
   * still drive — queued for `(workspaceId, branch, path)`? A
   * `needs_attention` row deliberately does NOT count: its ladder has
   * escalated to a human and nothing will retry it, so a caller asking
   * "is my landed-but-unpushed commit going to be published?" must hear no.
   * Backs `IVersionControlService.hasQueuedCommit` (the synced-groups committer's
   * armed-retry proof) and the coordination-release discard guard.
   */
  async hasLiveRowFor(rawWorkspaceId: string, branch: string, path: string): Promise<boolean> {
    const workspaceId = canonicalWorkspaceId(rawWorkspaceId);
    const rows = await this.db
      .select({ id: pendingCommits.id })
      .from(pendingCommits)
      .where(
        and(
          eq(pendingCommits.workspaceId, workspaceId),
          eq(pendingCommits.branch, branch),
          eq(pendingCommits.path, path),
          inArray(pendingCommits.status, ['pending', 'running']),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Is there ANY row (regardless of status) for this workspace? Used by the
   * git status path to tell an EXPECTED dirty working tree (files saved to
   * disk whose commits are still queued/running/stuck) apart from a genuinely
   * orphaned one — only the latter deserves the loud "missed lock-release
   * commit" warning.
   */
  async hasAnyForWorkspace(rawWorkspaceId: string): Promise<boolean> {
    const workspaceId = canonicalWorkspaceId(rawWorkspaceId);
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(pendingCommits)
      .where(eq(pendingCommits.workspaceId, workspaceId));
    return (rows[0]?.count ?? 0) > 0;
  }

  /**
   * Process startup recovery. Two jobs:
   *
   *   1. Reset any `status='running'` rows back to `'pending'`. The
   *      previous process crashed mid-commit; the new worker should pick
   *      these up just like any other pending row.
   *   2. For each known workspace, walk the working tree (via the injected
   *      scanner) and enqueue any dirty path that isn't already
   *      represented in the queue. This is what cleans up disk-only
   *      orphans left by past pre-queue crashes (the existing
   *      `GTM/Uploads/*.docx` strays on `target-company-state`).
   *
   * `systemAuthor` is the synthetic recovery-bot identity sweep-enqueued
   * rows are attributed to — the original author isn't recoverable
   * post-hoc.
   */
  async startupReconcile(
    workspaces: Iterable<WorkspaceDescriptor>,
    scanner: OrphanScanner,
    systemAuthor: { email: string; name: string },
  ): Promise<void> {
    // One-time backfill: rows enqueued before `canonicalWorkspaceId` landed may
    // hold a URL-decoded workspace_id that `claimNext` (which keys on the encoded
    // `knownWorkspaces()` id) never matched — so they'd sit forever unclaimed.
    // Rewrite any non-canonical id to its canonical form so those rows drain.
    // (Two decoded/encoded variants collapsing to one id just yields duplicate
    // rows, which the worker's idempotent commit pass harmlessly no-ops.)
    const distinctIds = await this.db
      .selectDistinct({ workspaceId: pendingCommits.workspaceId })
      .from(pendingCommits);
    for (const { workspaceId } of distinctIds) {
      const canonical = canonicalWorkspaceId(workspaceId);
      if (canonical !== workspaceId) {
        await this.db
          .update(pendingCommits)
          .set({ workspaceId: canonical })
          .where(eq(pendingCommits.workspaceId, workspaceId));
      }
    }

    await this.db
      .update(pendingCommits)
      .set({ status: 'pending', lastAttemptedAt: new Date() })
      .where(eq(pendingCommits.status, 'running'));

    for (const workspace of workspaces) {
      let dirty: Array<{ path: string }>;
      try {
        dirty = await scanner.scan(workspace);
      } catch (err) {
        log.warn(`startup scan failed for workspace=${workspace.id}:`, { err });
        continue;
      }
      for (const entry of dirty) {
        await this.enqueue({
          workspaceId: workspace.id,
          branch: workspace.branch,
          path: entry.path,
          authorEmail: systemAuthor.email,
          authorName: systemAuthor.name,
        });
      }
    }
  }
}


/**
 * The "ready to attempt" gate, shared by `claimNext` and `hasReadyRow` so a
 * peek can never disagree with the claim that follows it.
 *
 * Backoff is a SQL CASE so the gate runs server-side instead of round-tripping
 * every row to compute eligibility. The index into `BACKOFF_MS` is `attempts`
 * directly, not `attempts - 1`: that covers the recovery-reset case where
 * `attempts` is 0 but `lastAttemptedAt` is non-null, which would otherwise
 * fall into the default arm and idle for the maximum backoff after every
 * recovery run.
 */
function readyPredicate(now: Date) {
  const caseArms = BACKOFF_MS.map((ms, i) => sql`WHEN ${i} THEN ${ms}`);
  const lastMs = BACKOFF_MS[BACKOFF_MS.length - 1];
  const backoffMsExpr = sql`(CASE ${pendingCommits.attempts} ${sql.join(caseArms, sql` `)} ELSE ${lastMs} END)`;
  return or(
    isNull(pendingCommits.lastAttemptedAt),
    sql`${pendingCommits.lastAttemptedAt} + (${backoffMsExpr} || ' milliseconds')::interval <= ${now}`,
  );
}
