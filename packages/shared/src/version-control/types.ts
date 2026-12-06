/**
 * Version-control vocabulary — the abstraction our app speaks instead of raw git/gh.
 *
 * Most types here alias existing engineering types in `@bevel-software/platform-shared/git/*` so
 * the version-control layer is a single source of truth without duplicating the
 * payload shapes our backend already produces. The point of the aliases is the
 * *name*: callers depend on `Change` / `ChangeRequest` / `Branch`, never on
 * `Commit` / `PullRequest` / `Branch` from the git module. When we eventually
 * collapse `modules/git` and `modules/change-request-review` into `modules/version-control`,
 * the alias targets move with the implementation; the consumer-facing names
 * don't need to.
 *
 * New types that have no git counterpart (file locks, change-request open
 * inputs, conflict-resolution payloads) live here directly.
 */

import type { AuthUser } from '../auth/types.js';
import type {
  BranchInfo,
  CommitAttribution,
  MergeIntoBranchOutcome,
  ShareChangesRequest,
  WorkingTreeStatus,
} from '../git/types.js';
import type {
  AccessRequestLevel,
  CancelPrResult,
  FileApprovalState,
  MergePrResult,
  PullRequestDetail,
  PullRequestState,
  PullRequestSummary,
  PullRequestFile,
} from '../git/pr.types.js';

// ── Branches ─────────────────────────────────────────────────────────────────

/** A variation of the ontology. Protected or not. */
export type Branch = BranchInfo;

/**
 * Snapshot of the workspace tied to a branch — currently-checked-out branch,
 * dirty bit, unshared commit count. Mirrors `WorkingTreeStatus` from the git
 * module. Renames to `BranchWorkspaceStatus` in the version-control domain to signal
 * "this describes the branch's workspace state", not raw git plumbing.
 */
export type BranchWorkspaceStatus = WorkingTreeStatus;

// ── Changes ──────────────────────────────────────────────────────────────────

/**
 * A change is the atomic unit of history. Each change affects exactly one file.
 * Creating an empty folder is modeled as a change creating a `.gitkeep` in it.
 * Renames are a single change touching one path with the old path removed in
 * the same atomic operation. Aliases `CommitAttribution` because that's
 * exactly the shape the backend already returns for a single commit.
 */
export type Change = CommitAttribution;

/**
 * Input shape for committing a change. `summary` is required and single-line;
 * `description` is optional and supports a multi-line body. Aliases
 * `ShareChangesRequest` for now — once the version-control module owns the validator
 * gate end-to-end, this shape may grow version-control-specific fields (lock token,
 * forced single-path scope).
 */
export type ChangeInput = ShareChangesRequest;

/**
 * A set of files committed as one change — pushed, or landed locally with its
 * push still owed to the pending-commits worker — as the git service reports
 * it (`VersionControlHooks.onCommitLanded`) and the file-change notifier hands
 * it to the in-process reactors (catalog invalidation, id-repair, a
 * deployment's own listeners) when it lands. A reactor reads the working
 * tree, which carries the commit either way; the later push makes no new
 * commit and is not announced again. One announcement per commit: a
 * single-file save names its one path, a batch every path it committed, a
 * merge every path it brought in — so a reactor that does expensive work per
 * announcement does it once per batch.
 */
export interface FilesChange {
  workspaceId: string;
  branch: string;
  /**
   * Workspace-relative paths the commit touched (≥1; sorted, no path twice —
   * the notifier shapes them so). A reactor that writes one acquires its lock
   * like any writer: a batch's committer releases its locks once the commit's
   * push has gone through or been handed off to the recovery worker (the
   * lock-aware filesystem's acquire retries cover the usual push; a slower one
   * leaves the writer to skip); an autosave
   * checkpoint is announced under the editor's lock, held while the person
   * edits. Either way a writer that could not lock treats it as "not now" and
   * catches up on the path's next announcement — the release commit when it
   * carries new bytes, the file's next change. A reactor re-reads what it is
   * told of, so a path named without a change costs it one read, never a
   * wrong answer.
   */
  paths: string[];
  /** Who the change was committed as — a reacting write (id-repair) acts as the same user. */
  byUser: AuthUser;
}

// ── File locks (new — no git counterpart) ────────────────────────────────────

/**
 * A live edit lock on one (branch, path). Per the version-control spec:
 *   - acquired on first edit in edit mode, or on agent write
 *   - per-(branch, path); the same file on another branch is independently lockable
 *   - autosave checkpoint timer extends the lock and produces intermediate changes
 *   - stale locks (no heartbeat past TTL) auto-release so a disconnected client
 *     can't hold a file hostage
 *
 * Holder identity carries both `userId` (the join key against the users table)
 * and `holderName` (display name, denormalised so consumers can render a
 * "locked by Alice" badge without an extra round-trip). For agent-driven
 * writes the holder is the user driving the agent.
 */
export interface FileLock {
  branch: string;
  path: string;
  holderUserId: string;
  holderName: string;
  /**
   * How the lock was acquired. `'edit'` (the default when absent) is a normal
   * write hold — the holder is editing and the release publishes their bytes.
   * `'coordination'` is a pure-mutex hold (see `IVersionControlService.acquireLock`)
   * that grants NO write authority: the write/checkpoint/commit-enqueue paths
   * must refuse to treat it as write possession, even though its contention,
   * TTL, and heartbeat surface is identical.
   */
  mode?: 'edit' | 'coordination';
  /** ISO timestamp when the lock was first acquired. */
  acquiredAt: string;
  /** ISO timestamp of the most recent heartbeat — the autosave/keepalive ping. */
  lastHeartbeatAt: string;
  /** ISO timestamp after which a non-heartbeated lock is considered stale and may be reclaimed. */
  expiresAt: string;
}

/**
 * Result of attempting to acquire a lock. `acquired: false` carries the
 * current holder so the UI can render "Locked by X" without a follow-up call.
 */
export type AcquireLockResult =
  | { acquired: true; lock: FileLock }
  | { acquired: false; lock: FileLock };

// ── Change Requests ──────────────────────────────────────────────────────────

/**
 * A change request is the reconciliation of two branches, kept as a
 * `change_requests` row plus the two branches; it shares the pull-request
 * shapes, and the alias hides that from callers. `state` values map 1:1
 * (`open`/`merged`/`closed`).
 *
 * `openChangeRequest` on `IVersionControlService` auto-merges target →
 * source first, so the request shows the post-merge diff.
 */
export type ChangeRequest = PullRequestSummary;
export type ChangeRequestDetail = PullRequestDetail;
/**
 * What an Update hands back: the refreshed detail, plus the repo-relative
 * paths the merge actually changed on the request's branch.
 *
 * The dialog runs its update behind the files it is already showing, so when
 * the update lands it has to replace file content it has read. `updatedPaths`
 * is which — git's own two-dot diff between the branch head before the merge
 * and after it, the same list the approvals carry-forward is decided on. A
 * client that forgot everything instead would re-read every file in the
 * request to replace the one or two the merge touched, and blank the pane the
 * reader is mid-sentence in.
 *
 * Empty when the merge changed nothing on the branch — including the case
 * where there was nothing to merge.
 */
export type ChangeRequestUpdateResult = ChangeRequestDetail & {
  updatedPaths: string[];
  /**
   * Set only when the update landed but the approvals on the files it left
   * alone could not be carried onto the new head. A sentence for the reader:
   * the approvals show as out of date until the carry succeeds, and the next
   * read of the request tries it again.
   */
  approvalCarryNotice?: string;
};
export type ChangeRequestState = PullRequestState;
export type ChangedFile = PullRequestFile;

export type FileApproval = FileApprovalState;
export type MergeChangeRequestResult = MergePrResult;
export type CancelChangeRequestResult = CancelPrResult;

/**
 * One open change request proposing files under a folder, as a folder delete
 * lists it. `mayRemove`: the caller may take those files out of it (their own,
 * they are an admin, or they may write every file it proposes under the
 * folder); a refusal always says why.
 */
export type FolderChangeRequest = {
  number: number;
  title: string;
  authorName: string | null;
  /** The caller authored it. */
  mine: boolean;
  /** KB-repo-relative paths it proposes under the folder. */
  paths: string[];
} & ({ mayRemove: true } | { mayRemove: false; reason: string });

/** What removing a folder's files did to one change request. */
export interface FolderChangeRequestRemoval {
  number: number;
  removedPaths: string[];
  /** The request proposed nothing else, so it was withdrawn. */
  withdrawn: boolean;
  /**
   * Files under the folder it still proposes: added while the removal ran,
   * so never judged, and left alone.
   */
  stillProposed: string[];
  /**
   * It proposes nothing now but was kept open, because a save to its branch
   * was still landing — withdrawing would have deleted that save.
   */
  keptForSaves: boolean;
}

/**
 * Input for opening a new change request. The version-control service auto-merges
 * `targetBranch` into `sourceBranch` as part of opening, so callers don't
 * pass a head SHA — the version-control service resolves the head itself.
 *
 * `title` + `description` are the change request's metadata. The description
 * is stored exactly as given and IS the request's body: Hexis appends nothing
 * of its own to it.
 */
export interface OpenChangeRequestInput {
  sourceBranch: string;
  targetBranch: string;
  title: string;
  description?: string;
  /**
   * The access-request flow's own facts about the request it opens: the level
   * asked for and the person's note, kept on the request's row rather than in
   * its prose. Only that flow sets it — the open route and the agent's
   * `open_change_request` build their input field by field and never forward
   * it.
   */
  accessRequest?: { level: AccessRequestLevel; note?: string };
}

/**
 * Result of asking the version-control service to merge a change request. Mirrors
 * `MergePrResult` — caller learns the resulting change (commit) sha and the
 * timestamp the merge landed.
 *
 * When the merge attempt hits conflicts the version-control service falls back to an
 * agent-driven resolution path; the caller does NOT get a `MergeChangeRequestResult`
 * back in that case — they get a `ConflictPending` shape instead so the UI
 * can route into the resolution flow.
 */
export type MergeChangeRequestOutcome =
  | { kind: 'merged'; result: MergeChangeRequestResult }
  | { kind: 'conflicts-need-resolution'; conflictedPaths: string[] };

/**
 * What a direct branch-to-branch merge (`mergeBranch`) did:
 *
 *  - `merged`                    — a merge commit `sha` was made and published
 *                                  on the target.
 *  - `nothing-to-merge`          — the target already contained the source;
 *                                  `sha` is the target's unchanged tip.
 *  - `conflicts-need-resolution` — stopped on conflicts, nothing written.
 *  - `pending-commits`           — see {@link PendingCommitsRefusal}.
 */
export type MergeBranchOutcome =
  | { kind: 'merged'; sha: string }
  | { kind: 'nothing-to-merge'; sha: string }
  | { kind: 'conflicts-need-resolution'; conflictedPaths: string[] }
  | PendingCommitsRefusal;

/**
 * A merge or an update refused before anything was merged because saves on
 * `branch` have not reached the shared repository. `branch` is the branch
 * whose saves blocked it: a merge's source, or either side of an update.
 *
 * Either the saves are still being committed (the wait ran out), or one of
 * them failed. Then `needsAttention` carries the worker's message and `stuck`
 * names the files of the failed saves: at most ten the caller may read, and
 * `more`, how many others (past the ten, or not the caller's to read). Saving
 * such a file again lands it. A failed save git confirms has nothing left to
 * push is cleared before this answer is built and is not counted; one that
 * could not be checked is kept, and counted.
 */
export type PendingCommitsRefusal =
  | { kind: 'pending-commits'; branch: string; pending: number; message: string }
  | {
      kind: 'pending-commits';
      branch: string;
      pending: number;
      needsAttention: string;
      stuck: { files: string[]; more: number };
      message: string;
    };

/**
 * What updating a branch from another (`updateBranch`) did: the merge's own
 * outcomes (see `MergeIntoBranchOutcome`; `merged` here means the merge commit
 * was also published), or `pending-commits` when writes on either branch were
 * still being committed and nothing was merged.
 */
export type UpdateBranchOutcome =
  | MergeIntoBranchOutcome
  | PendingCommitsRefusal;

/**
 * What deleting a branch would do, as an agent's `delete_branch` preview
 * (`dryRun`) reports it. It reserves nothing: every check runs again when the
 * deletion is asked for.
 *
 * - `exists`             — the branch is on the shared repository (or on the server).
 * - `canDelete`          — a deletion asked for now, by this caller, would go
 *                          through; `refusals` says why not when it would not.
 * - `unmergedCommits`    — commits on the branch that are not on the default branch.
 * - `openChangeRequests` — open change requests from (`source`) or into (`target`) it,
 *                          with their link; one that `proposesNothing` would be
 *                          closed by the deletion and blocks nothing, and one
 *                          from the branch that still proposes something would
 *                          be `withdrawn` by it. Only one into the branch that
 *                          still proposes something blocks.
 * - `lastCommit`         — the branch's tip; null when it does not exist.
 */
export interface DeleteBranchPreview {
  kind: 'preview';
  branch: string;
  exists: boolean;
  canDelete: boolean;
  refusals: string[];
  unmergedCommits: number;
  openChangeRequests: {
    number: number;
    end: 'source' | 'target';
    url: string;
    proposesNothing: boolean;
    withdrawn: boolean;
  }[];
  lastCommit: string | null;
}

/**
 * A completed deletion: the tip it had, so it can be restored, how many
 * commits `discardUnmerged` threw away, and the change requests it closed
 * (one from the branch is withdrawn by its deletion).
 */
export interface DeleteBranchResult {
  kind: 'deleted';
  branch: string;
  lastCommit: string;
  discardedCommits: number;
  closedChangeRequests: number[];
}

/**
 * What a remote sync did to one branch's clone. One entry per branch in the
 * `POST /api/sync` response, so a pipeline can read exactly which branch
 * moved, which was already current, and which needs a person.
 *
 *  - `updated`     — the clone moved from `from` (null when it had no commits
 *                    yet) to `to`.
 *  - `up-to-date`  — origin had nothing new; `to` is the unchanged HEAD.
 *  - `not-cloned`  — Hexis has no clone of this branch, so there is nothing
 *                    to refresh (the first visit clones it fresh).
 *  - `remote-gone` — the branch no longer exists on the host; the stale clone
 *                    is removed. Not a failure: a deleted branch has nothing
 *                    to sync.
 *  - `conflict`    — Hexis-side commits contradict what landed on the host.
 *                    The clone is untouched; `error` is the message to show
 *                    and `conflictedPaths` the files a person must reconcile.
 *  - `error`       — the pull failed for another reason (origin unreachable,
 *                    credential refused); `error` is the sanitised message.
 */
export type BranchSyncOutcome =
  | { branch: string; outcome: 'updated'; from: string | null; to: string }
  | { branch: string; outcome: 'up-to-date'; to: string }
  | { branch: string; outcome: 'not-cloned' }
  | { branch: string; outcome: 'remote-gone' }
  | { branch: string; outcome: 'conflict'; conflictedPaths: string[]; error: string }
  | { branch: string; outcome: 'error'; error: string };
