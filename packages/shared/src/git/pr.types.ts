export type PullRequestState = 'open' | 'merged' | 'closed';

/** The level an access request asks for: Can edit, or Owner. */
export type AccessRequestLevel = 'write' | 'owner';

export interface PullRequestAuthor {
  login: string;
  name?: string;
}

export interface PullRequestReviewStatus {
  approvals: number;
  changesRequested: number;
  /** GitHub logins of reviewers with a pending request (no review yet). */
  pendingLogins: string[];
}

export interface PullRequestSummary {
  number: number;
  title: string;
  author: PullRequestAuthor;
  /**
   * Opaque SHA-256 hash of the authoring user's email. Embedded in the PR body via a hidden
   * marker so `/pr/mine` can filter by identity without leaking raw emails into bodies. Absent
   * on PRs not created through this backend. `author.login` is always the GitHub account that
   * actually opened the PR (typically our service account). Compare by re-hashing the caller's
   * email; there is no reverse lookup.
   */
  authorId?: string;
  /**
   * The app user (not the GitHub account) who triggered this PR. Resolved server-side by
   * matching `authorId` against the hash of every app user's email. Use this in user-facing
   * surfaces — `author.login` is always the shared service account.
   *
   * Display name only — no email. Other authenticated workspace members don't need raw
   * emails to render PR attribution. The hash in `authorId` is the stable identity if
   * downstream code needs to compare against the current user.
   *
   * Absent when no app user matches the hash (e.g. PRs opened outside this backend, or after
   * an app user was removed from the users table).
   */
  appAuthor?: { name: string };
  branch: string;
  base: string;
  state: PullRequestState;
  createdAt: string;
  /**
   * The latest moment the change-request ROW records: the latest of its
   * creation time, its `updated_at` stamp (written when the row itself
   * changes — a merge, a close, a recorded apply failure, an edit of its title
   * or description) and its close time.
   * GitHub's `updated_at` on a pull request means "when anything about it
   * last changed"; approvals carry their own times here and do
   * not move this one, so this is as close as the row can honestly answer —
   * never a time guessed from elsewhere. Absent only on a summary built by
   * something other than a change-request row (test doubles).
   */
  updatedAt?: string;
  /** Relative paths within `knowledge-base/`. Empty if not yet computed. */
  touchedNodePaths: string[];
  /**
   * The same changed files as {@link touchedNodePaths}, paired with the path
   * each was renamed from — what a READ gate has to decide over, since
   * `touchedNodePaths` reports a rename under its new name alone and so cannot
   * say that a readable-looking file came out of a folder its reader cannot
   * open.
   *
   * Absent when no summary builder filled it (a test double, a caller that
   * constructs a summary by hand). A read gate must treat absence as "nothing
   * proven" rather than falling back to `touchedNodePaths` — that fallback is
   * precisely the disagreement between a list and a detail this field exists to
   * remove, and it would come back silently.
   */
  touchedNodeFiles?: ChangedPathPair[];
  review: PullRequestReviewStatus;
  /**
   * Link to the change request: absolute (`<public frontend address>/change-requests/<number>`)
   * when the deployment has a public address configured, else the in-app relative path.
   */
  url: string;
  /** Present when `url` is relative — says how to get absolute links. */
  urlNote?: string;
  /**
   * The most recent apply attempt that did not land, while the request is
   * still open — so its author and every other viewer see the refusal the
   * person who clicked Apply saw. Replaced by a newer refusal; null or
   * absent when there is nothing to report.
   */
  lastApplyFailure?: ChangeRequestApplyFailure | null;
}

/**
 * What refused an apply: the merge gate (approvals it still waits on), git
 * (conflicts with the target), or anything else (a push, the roles.yaml guard,
 * an internal error). Decides which later change makes the refusal obsolete.
 */
export type ChangeRequestApplyFailureKind = 'gate' | 'conflicts' | 'error';

/** Why the last apply of a change request failed, as persisted on the request. */
export interface ChangeRequestApplyFailure {
  /** Human-readable reason, credentials already redacted. */
  reason: string;
  /** True when git refused the merge on conflicts with the target. */
  conflicts: boolean;
  /** ISO timestamp of the failed attempt. */
  at: string;
  /** Display name of whoever attempted the apply. */
  byName: string;
}

/**
 * One changed file of a change request, named on both sides: where it is now
 * and, for a rename, where it came from.
 *
 * The minimum a READ gate needs. A plain path list says a rename's new name and
 * (with `forAccessCheck`) its old one, but not that the two are the same file —
 * and the diff of a rename shows the old side's content, so a file moved out of
 * a folder its reader cannot open must not be offered under its new name
 * either. Both the list of change requests and the detail of one decide
 * readability over these, so the two cannot disagree about whether a request is
 * visible.
 */
export interface ChangedPathPair {
  path: string;
  previousPath?: string;
}

/**
 * An APPLIED change request, named by BOTH the commit its row records and the
 * number that row carries — because reading the commit's own change is only
 * sound if the commit really is that request's merge commit, and the number is
 * what proves it (the merge commit's subject ends with `(#<number>)`).
 *
 * The pair travels together so no read can ask for a commit without saying which
 * request it must belong to. `merged_sha` is not reliably a commit the request
 * created: a merge with nothing to merge used to record the TARGET TIP, which in
 * a deployment that lands everything through change requests is usually ANOTHER
 * request's merge commit.
 */
export interface AppliedChangeRef {
  /** The change request's number, as its merge commit's subject names it. */
  number: number;
  /** The `merged_sha` the row records. */
  mergeSha: string;
  /**
   * The request's stored title, which lets a merge commit written by an
   * earlier release — the title not yet flattened, so a blank line in it put
   * the number after git's subject — be recognised as the request's own.
   */
  title?: string;
}

/**
 * What applying a change request did.
 *
 * Two different commits, which is why they are two fields:
 *
 *   `sha` is the state the target is left at — the tip at which the request
 *   counts as merged. When there was nothing to merge it is whatever landed on
 *   the target last, usually ANOTHER request's merge commit, so it must never be
 *   recorded as this request's own: a reader would answer with that other
 *   request's files under this number.
 *
 *   `mergeCommit` is the commit this request OWNS, and the only sha a row may
 *   record as its `merged_sha` — the commit this merge wrote, or the one an
 *   earlier attempt wrote and left on the target when it failed to finalize the
 *   row. Null when the request has none, which is the genuinely empty case: its
 *   file list is empty anyway, so nothing readable is lost.
 */
export type AppliedMergeResult =
  | { kind: 'merged'; sha: string; mergeCommit: string | null }
  | { kind: 'conflicts'; paths: string[] };

export type PrFileStatus =
  | 'added'
  | 'modified'
  | 'removed'
  | 'renamed'
  | 'copied'
  | 'changed'
  | 'unchanged';

/**
 * A single file in a PR. Patch is GitHub's unified-diff text; it's absent for
 * binary files and for files larger than the API cutoff (~3 MB). `previousPath`
 * is populated for renames/copies.
 */
export interface PullRequestFile {
  path: string;
  previousPath?: string;
  status: PrFileStatus;
  additions: number;
  deletions: number;
  patch?: string;
  isBinary: boolean;
  /** Blob SHA at the PR head — stable identifier for caching raw content. */
  sha: string;
  /** Authenticated `raw.githubusercontent.com`-style URL for the blob at head. */
  rawUrl: string;
}

/**
 * One owner's approval on one file. Stored straight from the
 * `pr_file_approvals` row, with derived flags the UI needs.
 */
export interface FileApprovalEntry {
  email: string;
  name: string;
  approvedAt: string;
  /** True when this approval was captured against a SHA that is no longer the PR head. */
  isStale: boolean;
  /** True when the approver is the PR author (hash-matched against the PR body marker). */
  isSelfApproval: boolean;
}

/**
 * Per-file approval state the PR viewer needs to render the approval badge,
 * the Approve button, and the merge gate.
 *
 * `eligibleApprovers` lists everyone who could approve this file, derived
 * from the access tree (`roles.yaml` + `access.md`) at `origin/<baseBranch>`,
 * the request's target — never its head, which its author could edit. A file
 * is approved when anyone holding one of those roles (or directly named)
 * submits a non-stale approval, the request's author included:
 * `isSelfApproval` marks such an approval, it does not discount it. The
 * built-in role `everyone` means any signed-in approver is eligible.
 *
 * A MOVED file (one with a `previousPath`) is gated at both ends, as an
 * addition at its path and a deletion at its previous one: it is approved
 * only once each end that has approvers has a non-stale approval from one of
 * its own. Its `eligibleApprovers` name both folders' owners.
 */
export interface FileApprovalState {
  path: string;
  /**
   * Roles + direct user grants that confer write access on this file under
   * the access tree at `origin/<baseBranch>`. `roles` may include the
   * built-in role `everyone`. For a moved file, the previous path's are
   * included too. Whether the merge gate
   * binds the file is `inMergeGate`, not the emptiness of this list.
   */
  eligibleApprovers: {
    roles: string[];
    users: { name: string; email: string }[];
    /**
     * For display: the people each entry of `roles` stands for on this file,
     * so the dialog can name who approves instead of only a role. Only
     * people with a live account. `admin` marks the Admin role. `everyone`
     * has no members. Absent when the accounts could not be read, when no
     * accounts service is wired, when the eligibility is unresolved
     * (`eligibilityResolved` false), or when the caller has no session. An
     * empty roster names nobody, and the dialog needs it for its no-owner
     * state.
     */
    roleMembers?: { role: string; admin: boolean; people: { name: string; email: string }[] }[];
  };
  approvedBy: FileApprovalEntry[];
  /**
   * True only when `eligibleApprovers` is the access tree's actual answer for
   * this file. False (or absent) when it could not be resolved — no workspace,
   * no usable access config on the base, a failed lookup — in which case the
   * empty approver set means "unknown", not "outside the gate", and anything
   * granted on the strength of that emptiness must fail closed.
   */
  eligibilityResolved?: boolean;
  /**
   * True iff at least one eligible approver has submitted a non-stale
   * approval. For a moved file, true iff each end that has approvers (the
   * path and the previous path) has a non-stale approval from one of that
   * end's own eligible writers. Always `false` when no end has approvers —
   * with no eligible set, nobody can satisfy the check.
   * Whether the gate *cares* about this file is `inMergeGate`: a file no end
   * of which has approvers is excluded from the gate, so `isApproved: false`
   * on one of them does not block merge.
   */
  isApproved: boolean;
  /**
   * Whether the merge gate binds this file at all — the backend's one
   * relevance rule, stamped per file so clients read the verdict instead of
   * re-deriving it: true iff some end of the file has approvers. False files
   * neither warn nor block a merge, so no surface should count them as
   * pending or name anyone to wait on.
   */
  inMergeGate: boolean;
  /**
   * Pre-computed for the requesting viewer: would `approveFile` accept their
   * click? Read under the access tree at `origin/<baseBranch>`. For a file
   * that is not moved: true iff the viewer may write its path. For a moved
   * file: `writesPreviousPath || (writesPath && previousPathSettled)`, where
   * the previous path is settled when it has no approvers or one of them has
   * approved the current head. Approving is not always completing: see
   * `viewerApprovalLeavesWaiting`. The frontend uses this to gate the
   * Approve button — without it, the button shows for any user whenever the
   * eligible-roles list is non-empty, which is misleading because most users
   * aren't actually in those roles. Backend remains authoritative; this is a
   * UX hint, not a security boundary.
   */
  viewerCanApprove: boolean;
  /**
   * Present, and true, when the requesting viewer may approve the file
   * (`viewerCanApprove`) but their approval would still leave it unapproved:
   * some end with approvers is neither approved yet nor one they may write.
   * Only a moved file can be in that state — a viewer who writes its previous
   * path but not its path, while the path's owners have not approved: their
   * approval is the source's consent, and the path's owners still have to
   * give theirs. Absent otherwise, so `isApproved || (viewerCanApprove &&
   * !viewerApprovalLeavesWaiting)` is whether the viewer's click finishes
   * the file, which is what offering Apply asks.
   */
  viewerApprovalLeavesWaiting?: true;
  /**
   * Present on a MOVED file only: may the requesting viewer decline it
   * (`revertChangeRequestFile`, the app's "Decline this file" and "Revert
   * file…")? True iff they may write its path at `origin/<baseBranch>`, the
   * rule that route enforces. It can differ from `viewerCanApprove` either
   * way: a writer of the previous path alone may approve but not decline, and
   * a writer of the path alone may decline before the previous path is
   * settled, when they may not approve yet. For any other file the two
   * are one rule, and the field is absent: read it through `viewerMayDecline`.
   */
  viewerCanDecline?: boolean;
}

/** May the requesting viewer decline this file — `viewerCanDecline` where set, else `viewerCanApprove`. */
export function viewerMayDecline(a: Pick<FileApprovalState, 'viewerCanApprove' | 'viewerCanDecline'>): boolean {
  return a.viewerCanDecline ?? a.viewerCanApprove;
}

/**
 * Is this file approved once the requesting viewer has approved it — already
 * approved, or theirs to approve with nothing else left waiting? The one
 * reading every "may this viewer apply" answer takes: the app's Apply and the
 * backend's `viewerCanUpdate`.
 */
export function viewerFinishesApproval(
  a: Pick<FileApprovalState, 'isApproved' | 'viewerCanApprove' | 'viewerApprovalLeavesWaiting'>,
): boolean {
  return a.isApproved || (a.viewerCanApprove && !a.viewerApprovalLeavesWaiting);
}

/**
 * Full read-only PR detail for the in-app viewer. Extends the summary with
 * body, SHAs and file list. Later phases add
 * `approvals` and merge-gate fields — this shape grows incrementally.
 */
export interface PullRequestDetail extends PullRequestSummary {
  /**
   * The request's description — the whole body, exactly as its author (or a
   * later edit) left it. Hexis writes nothing of its own into it: who must
   * approve each file is resolved live and answered per file in `approvals`,
   * and an access request's level and note are `accessRequest`'s.
   */
  body: string;
  /**
   * Set on a request the access-request flow opened: the level the person
   * asked for, and their note when they wrote one. Absent on every other
   * request.
   */
  accessRequest?: { level: AccessRequestLevel; note?: string };
  headSha: string;
  baseSha: string;
  files: PullRequestFile[];
  /**
   * One entry per file in `files`, same order. Empty when the caller had no
   * resolvable workspace to do the owner lookup against.
   */
  approvals: FileApprovalState[];
  /**
   * True iff no blocking reason remains — the PR is open, has files, isn't
   * merged/closed, and every file with an eligible approver (of any file
   * type) holds a current approval. False while any approval is missing; an
   * admin may still merge past missing approvals with the bypass flag.
   */
  mergeableInBevel: boolean;
  /**
   * Blocking reasons — hard blocks (PR state, no files) followed by each
   * missing approval. Empty exactly when `mergeableInBevel` is true.
   */
  mergeBlockedReasons: string[];
  /**
   * The missing approvals alone — files of any type with an eligible approver
   * who hasn't approved (or whose approval is stale). An admin bypass merges
   * past exactly these and records them. Files nobody can approve are silent.
   */
  mergeWarnings: string[];
  /**
   * True iff the viewer holds write on `roles.yaml` at `origin/<base>` —
   * i.e. they're in the Admin role on the canonical access tree. The
   * frontend uses this to hide / disable the bypass action for non-admins;
   * the backend enforces the same check on the merge route. False when no
   * viewer was passed (anonymous detail fetch) or when the access tree on
   * base can't be resolved.
   */
  viewerCanBypassMerge: boolean;
  /**
   * True iff the viewer is allowed to cancel this change request: the PR is
   * open AND the viewer is its author (hash-matched against the body
   * marker), an admin (write on `roles.yaml` at `origin/<base>` — same
   * predicate `viewerCanBypassMerge` uses), or the holder of write at
   * `origin/<base>` on every path it changes, a moved file's previous path
   * included. Not derived from `viewerCanApprove`, which for a moved file
   * can hold on write at one end alone. The frontend renders the Cancel
   * button as disabled when this is false; the backend re-checks server-side
   * on `POST /pr/:n/cancel`, so this is a UX hint, not a security boundary.
   * False when no viewer was passed, the state isn't `open`, or the access
   * tree can't be resolved.
   */
  viewerCanCancel: boolean;
  /**
   * The commit this request forked from its target (merge base of `headSha`
   * and `baseSha`). Every file diff in the request reads its "before" side
   * here, never at the target tip — an edit made on the target after the
   * proposal must not look like something the proposal deletes. `null` when
   * the branches share no history (or no workspace could resolve them).
   */
  mergeBaseSha: string | null;
  /**
   * True iff the target holds commits the proposal does not contain. False
   * for anything not open.
   *
   * This is the honest git fact and nothing more — it says the two branches
   * have diverged, NOT that anything about this request has gone stale. On a
   * knowledge base where every shared save commits to the default branch,
   * it is true again minutes after any update. What the dialog acts on is
   * `needsUpdate`.
   */
  behind: boolean;
  /**
   * True iff the request is `behind` AND at least one of the files it
   * changes was also changed on the target since the fork point — the only
   * case where the proposal's diff describes text that has moved under it,
   * and so the only case worth merging the target in for.
   *
   * A target that moved in files this request does not contain leaves the
   * request's diff exactly as true as it was: every "before" side is read at
   * the fork point, and the apply merges against the latest target whether an
   * update ran or not. So a request that is `behind` but not `needsUpdate`
   * opens straight to its files.
   *
   * Rename-safe in the conservative direction: the target's change list is
   * computed without rename detection, so a file the target renamed appears
   * under both names and a request holding either name counts as affected.
   * False whenever `behind` is false, and true (with `behind`) when the two
   * branches share no history at all — there is no fork point to intersect
   * against, so nothing may be assumed unaffected.
   */
  needsUpdate: boolean;
  /**
   * True iff the viewer may Update the request (merge its target into it):
   * the request is open AND the viewer is its author or may apply it. A UX
   * hint — the update route re-checks the same predicate server-side.
   */
  viewerCanUpdate: boolean;
  /**
   * True iff the viewer is this request's author — the person who opened it,
   * hash-matched against the stored `authorId` so the client never has to
   * hash an email (and no raw email is exposed to do it with). A request a
   * person's agent opened belongs to that person. Drives wording that speaks
   * to the author directly ("You can delete it below.") rather than naming
   * them in the third person. False when no viewer was passed, and for a
   * request opened outside this backend (no `authorId`).
   */
  viewerIsAuthor: boolean;
  /**
   * True iff the viewer may delete this request (close it AND retire its
   * branch): the request is not applied AND the viewer is either its author
   * or an admin (`viewerCanBypassMerge` is the proxy — the same
   * `canWriteAtRef('roles.yaml')` predicate the DELETE route enforces).
   * Deliberately NOT `viewerCanCancel`: that one also grants the changed
   * files' owners, who may decline a request but must not destroy someone
   * else's text and branch.
   *
   * Note this is true on a CLOSED request too, mirroring the server: a
   * request withdrawn in another tab still has a leftover branch for the
   * delete to retire. Only an applied one is nobody's to delete. A UX hint —
   * `DELETE /api/workflow/change-requests/:number` re-checks server-side.
   */
  viewerCanDelete: boolean;
  /**
   * True iff the viewer may change the request's title and description: the
   * request is open AND the viewer is its author or someone who may merge it
   * (an admin, or the holder of write on every changed path, a moved file's
   * previous path included) — exactly
   * `viewerCanCancel`'s grants, since what is asked belongs to the same people
   * who may close it. A UX hint — `PATCH /api/workflow/change-requests/:number`
   * re-checks server-side.
   */
  viewerCanEdit: boolean;
}

/**
 * Body of `PATCH /api/workflow/change-requests/:number`. At least one field;
 * an absent field keeps its current text. `description` replaces the
 * request's description whole — the body is nothing but the description.
 * `appendDescription` instead adds a paragraph after the description as the
 * server holds it at the moment of the write, so two appends racing each
 * other both land (never together with `description`). A title is at most
 * {@link CHANGE_REQUEST_TITLE_MAX} characters and a description, after an
 * append as much as after a replacement, at most
 * {@link CHANGE_REQUEST_DESCRIPTION_MAX}.
 *
 * A union of the allowed shapes, so a client cannot build `{}` or a
 * `description` together with `appendDescription`. The server reads the
 * body as untrusted JSON all the same — as {@link UpdateChangeRequestFields}
 * — and answers any other shape with a worded 400.
 */
export type UpdateChangeRequestInput =
  | { title: string; description?: string; appendDescription?: never }
  | { title?: string; description: string; appendDescription?: never }
  | { title?: string; description?: never; appendDescription: string };

/**
 * The fields of a `PATCH /api/workflow/change-requests/:number` body as the
 * server receives them — any combination, since the body is untrusted JSON.
 * `VersionControlService.updateChangeRequest` checks the shape and refuses what
 * {@link UpdateChangeRequestInput} rules out with a worded 400.
 */
export interface UpdateChangeRequestFields {
  title?: string;
  description?: string;
  appendDescription?: string;
}

/** Longest title a change request may carry — the route and the agent tool alike. */
export const CHANGE_REQUEST_TITLE_MAX = 256;

/**
 * Longest description a change request may carry, in characters — on
 * opening, on a replacement and on what an append leaves, for the routes and
 * the agent tools alike. The body is decrypted by every listing and every
 * detail read, and the propose flow appends a note on each later round, so
 * without a ceiling a request's body grows for as long as it is open. The
 * same ceiling comments had.
 */
export const CHANGE_REQUEST_DESCRIPTION_MAX = 64_000;

/**
 * Result of a successful merge via the in-app gate. `sha` is the merge commit
 * GitHub produced; the UI uses it to link to the resulting commit and to
 * invalidate any stale views.
 */
export interface MergePrResult {
  prNumber: number;
  sha: string;
  mergedAt: string;
  /**
   * The request's own merge commit, which `sha` is not always: with nothing
   * left to merge `sha` is the target's tip. This apply made it, or an
   * earlier attempt that pushed it and failed before recording it, which
   * this apply finalized. Null or absent when there is none.
   */
  mergeCommit?: string | null;
}

/**
 * Result of a successful cancel via `POST /pr/:n/cancel`. No SHA — closing a
 * PR without merging produces no merge commit. `cancelledAt` is the
 * server-side timestamp the close was recorded; useful for audit display.
 */
export interface CancelPrResult {
  prNumber: number;
  cancelledAt: string;
}

export interface IPullRequestService {
  /**
   * `opts.fresh` bypasses the internal 30s list cache — used when the UI has
   * a reason to believe the server-side state just changed (agent-opened PR
   * via `gh pr create`) and the user expects to see the update immediately.
   */
  listOpenPrs(opts?: { fresh?: boolean }): Promise<PullRequestSummary[]>;
  /**
   * PRs in ANY of `states`, newest first — what `listOpenPrs` answers for the
   * open ones, widened to the closed and merged rows it filters out. Only the
   * `['open']` case goes through that method's 30s list cache; a read that
   * asks for closed rows is rare (a reader catching up on what happened) and
   * is served straight from the table.
   */
  listPrsByState(
    states: PullRequestState[],
    opts?: { fresh?: boolean; workspaceId?: string },
  ): Promise<PullRequestSummary[]>;
  listPrsAuthoredBy(githubLoginOrEmail: string): Promise<PullRequestSummary[]>;
  /**
   * PRs whose touched paths have an owner with the given email.
   * Resolution uses the given workspace's KB — caller passes their own workspaceId.
   */
  listPrsForOwnerEmail(
    workspaceId: string,
    email: string,
    opts?: { fresh?: boolean },
  ): Promise<PullRequestSummary[]>;
  getPr(prNumber: number): Promise<PullRequestSummary | null>;
  /**
   * Full detail for the in-app PR viewer. `opts.fresh` bypasses the detail cache
   * — use for event-driven refreshes (post-merge, share-dialog create).
   * `opts.viewerEmail` pre-computes `viewerCanApprove` per file.
   */
  getPrDetail(
    prNumber: number,
    /**
     * `patches: false` skips per-file patch generation and keeps the result
     * out of the detail cache: for internal reads (approve / withdraw /
     * revert pin their work on the detail) that never look at
     * `files[].patch`. Clients get the full detail by default.
     */
    opts?: { fresh?: boolean; workspaceId?: string; viewerEmail?: string; patches?: boolean },
  ): Promise<PullRequestDetail | null>;
}
