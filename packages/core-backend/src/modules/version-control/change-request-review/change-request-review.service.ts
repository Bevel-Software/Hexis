import { and, eq, isNull } from 'drizzle-orm';
import { logger } from '../../../shared/logging.js';

const log = logger('review-workflow');
import type {
  AuthUser,
  CancelPrResult,
  FileApprovalEntry,
  FileApprovalState,
  MergePrResult,
  PullRequestFile,
  PullRequestState,
} from '@bevel-software/platform-shared';
import type { Database } from '../../database/index.js';
import { changeRequests, prFileApprovals, prMergeLog, users } from '../../database/index.js';
import { AccessUnreadableError } from '../../access-model/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { GitService } from '../git/git.service.js';
import type { ApproverAccounts } from '../version-control.service.js';
import { mergeCommitSubject } from '../git/merge-commit.js';
import { redactSecret } from '../../../shared/redact-secret.js';
import {
  ChangeRequestConflictsError,
  VersionControlDomainError,
  VersionControlValidationError,
} from '../../../shared/domain-errors.js';
import { SourceHeadMovedError } from '../source-head-moved-error.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { canonicalEmail, hashEmail } from '../../../shared/email-identity.js';
import { holdMaker, madeByColumns, writeNamingActor } from '../made-by.js';
import type {
  IChangeRequestReviewService,
  MergeGateInput,
  MergeGateResult,
} from './change-request-review.interface.js';
import {
  APPROVAL_LOCK_TIMEOUT_MS,
  isApprovalLockTimeout,
  takeApprovalLock,
  takeEveryApprovalLock,
  type ApprovalTx,
} from './approval-lock.js';

// Merge commit (not squash): change requests can carry many meaningful commits
// (e.g. a bulk node upload split across files) and the KB's history is the audit
// trail — squashing would collapse them into one. A merge commit preserves every
// commit on the branch.
const MERGE_METHOD = 'merge' as const;

/**
 * The hard block an empty file set earns — named, because two places have to
 * agree on it: the gate that raises it, and `finalizeAlreadyApplied`, which
 * recognises it as the one refusal that can mean "already applied" rather than
 * "nothing to apply".
 */
const NOTHING_TO_APPROVE = 'This pull request has no file changes to approve.';
/**
 * The hard block a request earns when its branch was pushed to after the gate
 * read it. It names no file: what changed is for the caller to read again,
 * under their own access.
 */
const REQUEST_CHANGED_SINCE_GATE =
  'This request changed after its approvals were checked, so it was not applied. ' +
  'Open it again to see what changed, then apply it once more.';
const EVERYONE_CANONICAL = 'everyone';

/**
 * Redact a git token from an error string before it is stored: the one the
 * knowledge base's runner authenticates with, plus whatever the environment
 * holds (`redactSecret` names those itself).
 */
function redactTokens(msg: string, token: string | null | undefined): string {
  return redactSecret(msg, [token]);
}

/**
 * Another approval write on this same request is holding the lock and did not
 * let go. Retryable BY THE CALLER, and said in words a business user can act
 * on: nothing was written, and trying again is the whole fix.
 */
class ApprovalBusyError extends VersionControlDomainError {
  constructor() {
    super(
      'This change request is being updated right now — try that again in a moment.',
      503,
      { kind: 'approval-write-busy', retryable: true },
    );
    this.name = 'ApprovalBusyError';
  }
}

class MergeBlockedError extends VersionControlDomainError {
  /**
   * `awaitingApprovals` marks the one refusal an approval answers: every
   * reason is a file still waiting on one. The others (already merged,
   * closed, nothing to approve) are refusals no approval changes, and a
   * caller that rewords the first must not reword those.
   */
  constructor(reasons: string[], opts: { awaitingApprovals?: boolean; waitingPaths?: string[] } = {}) {
    super(`Merge gate rejected: ${reasons.join('; ') || 'unknown'}`, 422, {
      mergeBlockedReasons: reasons,
      ...(opts.awaitingApprovals ? { awaitingApprovals: true } : {}),
      // The files those reasons wait on, by path alone: what a caller that
      // rewords the refusal names, without the approvers the reasons carry.
      ...(opts.waitingPaths ? { waitingPaths: opts.waitingPaths } : {}),
    });
    this.name = 'MergeBlockedError';
  }
}

class MergeExecutionError extends VersionControlDomainError {
  constructor(reason: string) {
    super(`Merge failed: ${reason}`, 502);
    this.name = 'MergeExecutionError';
  }
}

class ApprovalAuthError extends VersionControlDomainError {
  constructor(reason: 'not-eligible' | 'no-eligible-approvers' | 'path-not-in-pr') {
    const { status, msg } = {
      'not-eligible':          { status: 403, msg: "You don't have write access on this file's path" },
      'no-eligible-approvers': { status: 422, msg: 'No one is eligible to approve this file — broaden the access.md rules covering it first' },
      'path-not-in-pr':        { status: 404, msg: 'Path is not part of this PR' },
    }[reason];
    super(msg, status);
    this.name = 'ApprovalAuthError';
  }
}

/**
 * The account this approval would be recorded in the name of is gone — erased
 * between the request being authenticated and its write reaching the table.
 *
 * 401 and not 403: the same answer `requireUser` gives a token whose account
 * no longer exists, which is what the NEXT request from this caller will get.
 * Signing in again makes a fresh account at the same address, and approvals
 * made then are that new person's.
 */
class ApprovalAccountGoneError extends VersionControlDomainError {
  constructor(message = 'This account no longer exists — sign in again to approve.') {
    super(message, 401, {
      kind: 'approval-account-erased',
    });
    this.name = 'ApprovalAccountGoneError';
  }
}

class BypassAuthError extends VersionControlDomainError {
  constructor() {
    super(
      "Only admins can merge with bypass. You need write access to roles.yaml on the base branch to skip approval warnings.",
      403,
    );
    this.name = 'BypassAuthError';
  }
}

class CancelStateError extends VersionControlDomainError {
  constructor(reason: 'already-applied' | 'already-cancelled') {
    const msg =
      reason === 'already-applied'
        ? 'This change request was already applied.'
        : 'This change request is already cancelled.';
    super(msg, 422);
    this.name = 'CancelStateError';
  }
}

class CancelAuthError extends VersionControlDomainError {
  constructor() {
    super(
      "You can't cancel this change request — that takes being its author, an admin, " +
        'or having edit access to every file it changes.',
      403,
    );
    this.name = 'CancelAuthError';
  }
}

function assertValidPrNumber(n: number): void {
  if (!Number.isInteger(n) || n <= 0) {
    throw new VersionControlValidationError('PR number must be a positive integer');
  }
}

/** Human-friendly label for the eligible-approver set, used in gate warnings. */
function eligibleLabel(a: FileApprovalState): string {
  const parts: string[] = [];
  if (a.eligibleApprovers.roles.length) parts.push(a.eligibleApprovers.roles.join(', '));
  if (a.eligibleApprovers.users.length) {
    parts.push(
      a.eligibleApprovers.users
        .map((u) => (u.name ? `${u.name} <${u.email}>` : u.email))
        .join(', '),
    );
  }
  return parts.join('; ') || 'someone with write access';
}

/**
 * The gate split by what can override it: `hardReasons` (closed, merged, no
 * files) refuse every merge; `warnings` (missing approvals) refuse too, but
 * an admin may merge past them with the bypass flag.
 */
function evaluateGateParts(input: MergeGateInput): { hardReasons: string[]; warnings: string[]; waitingPaths: string[] } {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const waitingPaths: string[] = [];

  if (input.state === 'merged') {
    reasons.push('This pull request has already been merged.');
  } else if (input.state === 'closed') {
    reasons.push('This pull request is closed.');
  }

  // Empty approvals = empty files array = nothing to approve. That's not
  // mergeable either — a PR that touches no files shouldn't be opened in
  // the first place, let alone merged.
  if (input.approvals.length === 0 && input.state === 'open') {
    reasons.push(NOTHING_TO_APPROVE);
  }

  // Ownership enforcement binds every file with an eligible approver,
  // whatever its extension; files nobody can approve are silent. Which files
  // those are is `inMergeGate`, decided by `getApprovalStates` from every
  // end's eligibility. For the gate-relevant files, "owner hasn't approved the current head" is a
  // missing approval — it blocks, and only an admin bypass merges past it.
  for (const a of input.approvals) {
    if (!a.inMergeGate) continue;
    if (a.isApproved) continue;

    const hasStale = a.approvedBy.some((e) => e.isStale);
    const label = eligibleLabel(a);
    waitingPaths.push(a.path);
    if (hasStale) {
      warnings.push(`${label} need to re-approve ${a.path} after the latest push.`);
    } else {
      warnings.push(`Waiting on approval for ${a.path} from ${label}.`);
    }
  }

  return { hardReasons: reasons, warnings, waitingPaths };
}

/** Who may write one path at `origin/<base>`, as the access tree resolves it. */
interface PathEligibility {
  roles: string[];
  users: { name: string; email: string }[];
  emails: Set<string>;
  excludedEmails?: Set<string>;
  /** For display: the addresses of `emails` that each entry of `roles` stands for. */
  roleMembers?: { role: string; admin: boolean; emails: string[] }[];
}

const NO_ELIGIBILITY: PathEligibility = { roles: [], users: [], emails: new Set<string>() };

/**
 * The path a file LEAVES, when the request moves it: its `previousPath`, and
 * null for any other change. A move takes the file out of that folder exactly
 * as a deletion would, so the folder's owners are asked about it as they are
 * about a deletion — see {@link mayApproveFile}.
 */
function sourceOf(file: Pick<PullRequestFile, 'path' | 'previousPath'>): string | null {
  return file.previousPath && file.previousPath !== file.path ? file.previousPath : null;
}

/** Does any rule grant write on the path — is there anyone who could approve it? */
function hasApprovers(e: PathEligibility): boolean {
  return e.roles.length > 0 || e.users.length > 0;
}

/**
 * Is there an approval of the CURRENT head by someone `eligible` names? A
 * `write: everyone` grant lets any signed-in approver qualify, except those a
 * denial at any tier carves out (`excludedEmails`); otherwise only the
 * explicitly eligible writers count. False when nobody is eligible.
 */
function approvedByEligible(
  eligible: PathEligibility,
  rows: readonly { approverEmail: string; headSha: string }[],
  headSha: string,
  botWrites: (approver: string) => boolean | null,
): boolean {
  const everyoneCanApprove = eligible.roles.includes(EVERYONE_CANONICAL);
  const excluded = eligible.excludedEmails ?? new Set<string>();
  return rows.some((r) => {
    if (r.headSha !== headSha) return false;
    const approver = r.approverEmail.toLowerCase();
    // A bot is usually granted through `everyone` or `Agents`, which name
    // nobody: the resolver's own answer for this path decides, alone
    // (`botWrites`: null for a person).
    const asBot = botWrites(approver);
    if (asBot !== null) return asBot;
    return everyoneCanApprove ? !excluded.has(approver) : eligible.emails.has(approver);
  });
}

/** The approvers of a moved file: its destination's, then its source's not already named. */
function unionApprovers(
  destination: PathEligibility,
  source: PathEligibility,
): FileApprovalState['eligibleApprovers'] {
  const roles = [...new Set([...destination.roles, ...source.roles])];
  const seen = new Set(destination.users.map((u) => u.email.toLowerCase()));
  const users = [...destination.users];
  for (const u of source.users) {
    if (seen.has(u.email.toLowerCase())) continue;
    seen.add(u.email.toLowerCase());
    users.push(u);
  }
  return { roles, users };
}

/**
 * The named rosters of one path's eligibility, for display only: each role's
 * members reduced to the people with a live account. `people` is null for a
 * caller with no session, when there is no account service, or when the
 * lookup failed; the rosters stay out in every one of those cases, and the
 * rest of the answer is unchanged.
 */
function rostersOf(
  e: PathEligibility,
  people: ReadonlyMap<string, { name: string }> | null,
): FileApprovalState['eligibleApprovers']['roleMembers'] {
  if (!people) return undefined;
  return (e.roleMembers ?? [])
    .filter((m) => e.roles.includes(m.role))
    .map((m) => ({
      role: m.role,
      admin: m.admin,
      people: m.emails
        .filter((email) => e.emails.has(email) && people.has(canonicalEmail(email)))
        .map((email) => ({ name: people.get(canonicalEmail(email))?.name ?? '', email })),
    }));
}

/**
 * The rosters of a moved file: its destination's, then its source's not
 * already named. The same union `unionApprovers` applies to the roles and
 * the direct grants.
 */
function unionRoleMembers(
  destination: NonNullable<ReturnType<typeof rostersOf>>,
  source: NonNullable<ReturnType<typeof rostersOf>>,
): NonNullable<ReturnType<typeof rostersOf>> {
  const byRole = new Map<string, { role: string; admin: boolean; people: { name: string; email: string }[] }>();
  for (const roster of [destination, source]) {
    for (const entry of roster) {
      const kept = byRole.get(entry.role);
      if (!kept) {
        byRole.set(entry.role, { ...entry, people: [...entry.people] });
        continue;
      }
      const have = new Set(kept.people.map((p) => p.email.toLowerCase()));
      for (const p of entry.people) if (!have.has(p.email.toLowerCase())) kept.people.push(p);
    }
  }
  return [...byRole.values()];
}

/**
 * May this person approve this file — the one rule `approveFile` enforces and
 * `viewerCanApprove` reports.
 *
 * A file that is not moved: whoever may write it. A MOVED file is two changes
 * in one — an addition at its new path and a deletion at its previous one —
 * and the deletion is gated as every deletion is, on the source folder's
 * owners. So a person who may write the source approves it (their approval
 * counts for each side they are eligible on); a person who may write only the
 * destination approves it once the source side is settled — nobody could
 * approve the source anyway, or one of its approvers has approved the current
 * head. Before that,
 * the destination writer's click would take the file out of a folder they may
 * not write with nobody's consent but their own.
 */
function mayApproveFile(input: {
  writesDestination: boolean;
  source: { writes: boolean; settled: boolean } | null;
}): boolean {
  if (!input.source) return input.writesDestination;
  return input.source.writes || (input.writesDestination && input.source.settled);
}

function assertValidPath(p: unknown): asserts p is string | undefined {
  if (p === undefined || p === null) return;
  if (typeof p !== 'string') throw new VersionControlValidationError('path must be a string');
  if (!p) throw new VersionControlValidationError('path, if provided, must be non-empty');
  if (p.length > 4096) throw new VersionControlValidationError('path exceeds 4096 character limit');
  if (p.includes('\0')) throw new VersionControlValidationError('path contains NUL');
}

export class ChangeRequestReviewService implements IChangeRequestReviewService {
  constructor(
    private readonly db: Database,
    private readonly accessControl: IAccessControl,
    private readonly workspaceService: WorkspaceService,
    private readonly git: GitService,
    /**
     * Who turns the addresses the access model names into live accounts, for
     * the approver rosters (`roleMembers`) and the names of direct grants.
     * Absent (a harness without accounts), no rosters go out and blank grant
     * names stay blank.
     */
    private readonly accounts?: ApproverAccounts,
  ) {}

  async getApprovalStates(
    prNumber: number,
    files: PullRequestFile[],
    headSha: string,
    baseBranch: string,
    prAuthorIdHash: string | null,
    workspaceId?: string,
    viewerEmail?: string,
  ): Promise<FileApprovalState[]> {
    assertValidPrNumber(prNumber);

    // Eligible approvers are resolved against `origin/<baseBranch>` — the
    // PR's target. Reading from the PR head would let the PR author grant
    // themselves approval rights via access.md edits in their own branch;
    // reading from the source's working tree would let any user with edit
    // access to access.md there do the same. Both are privilege-escalation
    // paths. Both gates below (`eligibleWritersForPathsAtRef` and
    // `canWriteBatchAtRef`) ask at `origin/<baseBranch>`. When that ref
    // resolves in this clone, it is answered from the TARGET branch's live
    // model: its rule files as saved on the target, a save whose push is
    // still being retried included. Every such save passed the target's own
    // write gate on the rules as they were, so it cannot grant its author
    // anything, and a grant or a revoke an owner saved there applies to
    // approvals at once (the ticket asks the gates to answer from the branch
    // as it is now). When the ref does not resolve here, it is read at its
    // commit, after a fetch.
    //
    // Without a workspace we can't do the git-show lookup, so return
    // entries with empty eligibility and let the caller decide.
    const baseRef = `origin/${baseBranch}`;
    // A moved file is asked about at both ends: where it lands and where it
    // leaves (see `mayApproveFile`). One batch for all of them.
    const paths = [
      ...new Set(
        files.flatMap((f) => {
          const source = sourceOf(f);
          return source ? [f.path, source] : [f.path];
        }),
      ),
    ];
    let eligibilityByPath: Map<string, PathEligibility> = new Map();
    // Viewer-can-approve runs the same gate the Approve route applies, but
    // batched per PR. Default is false — both when the access tree can't be
    // resolved (no workspace, fetch failure, no roles.yaml on base) and when
    // the caller is unauthenticated. The frontend can still surface the
    // eligible roles/users list; it just won't render an Approve button.
    let viewerCanApproveByPath: Map<string, boolean> = new Map();
    let eligibilityResolved = false;
    if (workspaceId) {
      await this.workspaceService.ensureRemotesFetched(workspaceId).catch(() => undefined);
      try {
        const resolved = await this.accessControl.eligibleWritersForPathsAtRef(
          workspaceId,
          baseRef,
          paths,
        );
        if (resolved) {
          eligibilityByPath = resolved;
          eligibilityResolved = true;
        }
      } catch (err) {
        // An unreadable tree is not "no eligible writers": that answer would
        // drop every file out of the merge gate. Fail closed instead.
        if (err instanceof AccessUnreadableError) throw err;
        log.warn(`eligibleWritersForPathsAtRef failed for PR #${prNumber} (base=${baseBranch}):`, { err });
      }

      if (viewerEmail) {
        try {
          const batch = await this.accessControl.canWriteBatchAtRef(
            workspaceId,
            baseRef,
            viewerEmail,
            paths,
          );
          if (batch) viewerCanApproveByPath = batch;
        } catch (err) {
          if (err instanceof AccessUnreadableError) throw err;
          // The viewer is not named: log lines carry no email addresses.
          log.warn(`canWriteBatchAtRef failed for PR #${prNumber} (for the viewer):`, { err });
        }
      }
    }

    // One round-trip for all approvals on this PR. Filtering + staleness check
    // happens in memory — trivial at the expected row counts.
    const rows = await this.db
      .select()
      .from(prFileApprovals)
      .where(eq(prFileApprovals.prNumber, prNumber));

    // A bot's approval is judged by the resolver itself, on the same base ref:
    // the eligible lists name people, and a bot is usually granted through
    // `everyone` or `Agents`, which name nobody. Unresolved means not counted.
    const botCanWriteByPath = new Map<string, Map<string, boolean>>();
    if (workspaceId) {
      const botApprovers = new Set(
        rows
          .filter((r) => r.headSha === headSha)
          .map((r) => r.approverEmail.toLowerCase())
          .filter((email) => this.accessControl.isBot(email)),
      );
      for (const email of botApprovers) {
        try {
          const batch = await this.accessControl.canWriteBatchAtRef(workspaceId, baseRef, email, paths);
          if (batch) botCanWriteByPath.set(email, batch);
        } catch (err) {
          if (err instanceof AccessUnreadableError) throw err;
          log.warn(`canWriteBatchAtRef failed for PR #${prNumber} (for a bot's approval):`, { err });
        }
      }
    }

    // The person accounts behind the rosters and the direct grants, for
    // display only. Null when there is no lookup or it failed: `roleMembers`
    // then stays out and blank grant names stay blank. Only a caller with a
    // session gets the lookup at all, so an anonymous caller reads exactly
    // what it read before. One indexed read for the whole request.
    let personByEmail: ReadonlyMap<string, { name: string }> | null = null;
    if (eligibilityResolved && viewerEmail && this.accounts) {
      const members = new Set<string>();
      for (const entry of eligibilityByPath.values()) {
        for (const m of entry.roleMembers ?? []) for (const email of m.emails) members.add(email);
        for (const u of entry.users) members.add(u.email);
      }
      personByEmail = await this.accounts.findActiveAccountsByEmail([...members]).catch((err) => {
        // The query's bound values are the addresses themselves: name and code
        // only, never the whole error, so the log stays free of them.
        log.warn('the approver names stay out: the account lookup failed:', {
          name: err instanceof Error ? err.name : undefined,
          code: (err as { code?: string } | null | undefined)?.code,
        });
        return null;
      });
    }

    return files.map((file): FileApprovalState => {
      const destination = eligibilityByPath.get(file.path) ?? NO_ELIGIBILITY;
      const sourcePath = sourceOf(file);
      const source = sourcePath ? (eligibilityByPath.get(sourcePath) ?? NO_ELIGIBILITY) : null;
      // In a fixed order, never the one the query happened to return (Postgres
      // may answer from the unique index, which runs by head sha): approvals
      // given at earlier heads first, then those at the current head, each by
      // when it was given. `approvedAt` alone cannot order them: a carried
      // approval keeps its original time. Ties go by approver, then head: the
      // row's unique key, so no two rows compare equal.
      const pathRows = rows
        .filter((r) => r.path === file.path)
        .sort(
          (a, b) =>
            Number(a.headSha === headSha) - Number(b.headSha === headSha) ||
            a.approvedAt.getTime() - b.approvedAt.getTime() ||
            a.approverEmail.localeCompare(b.approverEmail) ||
            a.headSha.localeCompare(b.headSha),
        );

      const approvedBy: FileApprovalEntry[] = pathRows.map((r) => ({
        email: r.approverEmail,
        name: r.approverName,
        approvedAt: r.approvedAt.toISOString(),
        isStale: r.headSha !== headSha,
        isSelfApproval: prAuthorIdHash ? hashEmail(r.approverEmail) === prAuthorIdHash : false,
      }));

      // A file is approved when, for each side of it anyone could approve, an
      // eligible writer of THAT side (per the access tree on
      // `origin/<baseBranch>`) has an approval of the current head. A file
      // that is not moved has one side. A moved file has two, the destination
      // and the source it is taken out of, whose owners must have approved as
      // surely as for a deletion of it. Files nobody can approve at any end
      // are outside the merge gate (`inMergeGate`).
      const writes = (p: string) => viewerCanApproveByPath.get(p) === true;
      const ends: { side: PathEligibility; path: string; viewerWrites: boolean }[] = [
        { side: destination, path: file.path, viewerWrites: writes(file.path) },
        ...(source && sourcePath ? [{ side: source, path: sourcePath, viewerWrites: writes(sourcePath) }] : []),
      ];
      // A bot's approval is judged for the end it is asked about: the resolver's
      // own answer for that path (`botCanWriteByPath`), never the lists of people.
      const settled = (end: { side: PathEligibility; path: string }) =>
        !hasApprovers(end.side) ||
        approvedByEligible(end.side, pathRows, headSha, (approver) =>
          this.accessControl.isBot(approver) ? botCanWriteByPath.get(approver)?.get(end.path) === true : null,
        );
      const isApproved = ends.some((e) => hasApprovers(e.side)) && ends.every((e) => settled(e));

      const viewerCanApprove = mayApproveFile({
        writesDestination: writes(file.path),
        source: source && sourcePath ? { writes: writes(sourcePath), settled: settled({ side: source, path: sourcePath }) } : null,
      });
      // An approval counts for each end its giver may write, so it finishes
      // the file only when every other end is already settled.
      const leavesWaiting = !isApproved && viewerCanApprove && !ends.every((e) => e.viewerWrites || settled(e));
      // Only people with a live account, and only for the roles still in the
      // set. Every signed-in viewer reads the rosters, so anyone can see whom
      // to ask for an approval; a caller with no session reads none.
      const destinationRoster = rostersOf(destination, personByEmail);
      const sourceRoster = source ? rostersOf(source, personByEmail) : undefined;
      const roster =
        destinationRoster && sourceRoster
          ? unionRoleMembers(destinationRoster, sourceRoster)
          : (destinationRoster ?? sourceRoster);
      const eligibleApprovers = source
        ? unionApprovers(destination, source)
        : { roles: destination.roles, users: destination.users };
      // Direct approvers get their account name when the grant spelled none:
      // the row names people, and an email is not a name.
      const namedUsers = personByEmail
        ? eligibleApprovers.users.map((u) => {
            if (u.name) return u;
            const name = personByEmail.get(canonicalEmail(u.email))?.name;
            return name ? { ...u, name } : u;
          })
        : eligibleApprovers.users;
      return {
        path: file.path,
        eligibleApprovers: {
          roles: eligibleApprovers.roles,
          users: namedUsers,
          ...(roster ? { roleMembers: roster } : {}),
        },
        approvedBy,
        eligibilityResolved,
        isApproved,
        inMergeGate: ends.some((e) => hasApprovers(e.side)),
        viewerCanApprove,
        ...(leavesWaiting ? { viewerApprovalLeavesWaiting: true as const } : {}),
        // Declining takes the file out at its path, which is what
        // `revertChangeRequestFile` asks write on: the source's writer alone
        // may approve the move but not decline it.
        ...(source ? { viewerCanDecline: writes(file.path) } : {}),
      };
    });
  }

  async approveFile(
    prNumber: number,
    path: string,
    user: AuthUser,
    files: PullRequestFile[],
    headSha: string,
    baseBranch: string,
    prAuthorIdHash: string | null,
    workspaceId: string,
  ): Promise<FileApprovalState[]> {
    assertValidPrNumber(prNumber);
    assertValidPath(path);
    if (!headSha) throw new VersionControlValidationError('head sha is required');
    if (!baseBranch) throw new VersionControlValidationError('base branch is required');

    const file = files.find((f) => f.path === path);
    if (!file) {
      throw new ApprovalAuthError('path-not-in-pr');
    }
    const sourcePath = sourceOf(file);

    // Resolve eligibility against `origin/<baseBranch>` — the canonical
    // access tree for the PR's target. Reading from the PR head or the
    // working tree would let users grant themselves approval rights via
    // local edits to access.md. Fetch remotes first so the ref resolves
    // on a clone that hasn't seen recent base updates.
    await this.workspaceService.ensureRemotesFetched(workspaceId).catch(() => undefined);
    const baseRef = `origin/${baseBranch}`;
    const [canApprove, canApproveSource] = await Promise.all([
      this.accessControl.canWriteAtRef(workspaceId, baseRef, user.email, path),
      sourcePath ? this.accessControl.canWriteAtRef(workspaceId, baseRef, user.email, sourcePath) : null,
    ]);
    if (canApprove === null && canApproveSource === null) throw new ApprovalAuthError('no-eligible-approvers');
    const allowed = mayApproveFile({
      writesDestination: canApprove === true,
      source: sourcePath
        ? {
            writes: canApproveSource === true,
            // Read only when it decides the answer — a destination writer who
            // may not write the source — and before the insert, not under its
            // lock. Safely so: the gate re-derives each side from the rows when
            // it is read, so a source approval withdrawn in between leaves this
            // one counting for the destination alone.
            settled:
              canApprove === true && canApproveSource !== true
                ? await this.sourceSettled(prNumber, path, sourcePath, headSha, workspaceId, baseRef)
                : false,
          }
        : null,
    });
    if (!allowed) throw new ApprovalAuthError('not-eligible');

    // Unique index on (prNumber, path, approverEmail, headSha) makes this
    // idempotent — `onConflictDoNothing` turns a double-click into a no-op.
    //
    // Under the same per-request lock the carry-forward takes: an approval
    // that landed between that copy's select and its insert would be pinned to
    // the head the update was replacing and silently dropped from the request
    // it was made on. Serialized, the approval either precedes the copy and is
    // carried with the rest, or follows it and is honestly an approval of a
    // head that has already moved — which the dialog then shows as stale.
    await this.withApprovalLock(prNumber, async (tx) => {
      // Is there still an account to record this in the name of?
      //
      // The route proved there was before the access read above, and that read
      // fetches remotes — seconds, on a cold clone. An erasure that commits in
      // that window has already rewritten every row this person's address was
      // on, so an insert landing after it would put the address back, on a row
      // created after the last trace of them was supposed to be gone. The lock
      // makes the two orderings the only two: erased first and this finds
      // nothing and refuses; approved first and the erasure's own rewrite —
      // which waits for this transaction — takes the new row with the rest.
      //
      // By id, not by address: a NEW account signed in at the same address
      // since is a different person, and this caller is not them.
      const [account] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);
      if (!account) throw new ApprovalAccountGoneError();
      // A bot's approval names the person behind it too, and their erasure
      // rewrites that name under this same lock: asked here as well
      // (`holdMaker`, as every record that names them asks), so an erasure
      // that committed first is not undone by this insert.
      await holdMaker(tx, user.madeBy);
      const approver = canonicalEmail(user.email);
      await tx
        .insert(prFileApprovals)
        .values({
          prNumber,
          path,
          approverEmail: approver,
          approverEmailBidx: approver,
          approverName: user.name,
          // A bot approving: the person behind the bot is in the approval too.
          ...madeByColumns(user.madeBy),
          headSha,
        })
        .onConflictDoNothing();
    });

    // WITH the caller as viewer: these approvals go straight back to the UI
    // that just clicked, and omitting the viewer computed every
    // `viewerCanApprove` as false — one approval made the apply button and
    // every remaining approve control vanish until a fresh detail fetch.
    return this.getApprovalStates(prNumber, files, headSha, baseBranch, prAuthorIdHash, workspaceId, user.email);
  }

  /**
   * Is the source side of a moved file settled: nobody could approve its
   * previous path, or one of that path's eligible writers has approved the
   * file at `headSha`? An access tree that cannot be resolved settles nothing.
   */
  private async sourceSettled(
    prNumber: number,
    path: string,
    sourcePath: string,
    headSha: string,
    workspaceId: string,
    baseRef: string,
  ): Promise<boolean> {
    const resolved = await this.accessControl.eligibleWritersForPathsAtRef(workspaceId, baseRef, [sourcePath]);
    if (!resolved) return false;
    const source = resolved.get(sourcePath) ?? NO_ELIGIBILITY;
    if (!hasApprovers(source)) return true;
    const rows = await this.db
      .select()
      .from(prFileApprovals)
      .where(and(eq(prFileApprovals.prNumber, prNumber), eq(prFileApprovals.path, path)));
    // A bot's approval of the source is the resolver's answer for it, as in `getApprovalStates`.
    const botWritesSource = new Map<string, boolean>();
    for (const r of rows) {
      const approver = r.approverEmail.toLowerCase();
      if (r.headSha !== headSha || !this.accessControl.isBot(approver) || botWritesSource.has(approver)) continue;
      botWritesSource.set(approver, (await this.accessControl.canWriteAtRef(workspaceId, baseRef, approver, sourcePath)) === true);
    }
    return approvedByEligible(source, rows, headSha, (approver) =>
      this.accessControl.isBot(approver) ? botWritesSource.get(approver) === true : null,
    );
  }

  /**
   * See the interface. The lock is taken right before the statement it has to
   * cover, not at the top of the caller's transaction: what it orders is this
   * rewrite and everything after it, and every millisecond earlier is that
   * much longer for approvals to queue behind an erasure.
   */
  async eraseApprover(
    tx: ApprovalTx,
    email: string,
    erased: { email: string; name: string },
  ): Promise<void> {
    await takeEveryApprovalLock(tx);
    // Matched via the blind index — the email column is randomized
    // ciphertext — and the index is rewritten to the placeholder's too, so no
    // value keyed to the erased address survives.
    await tx
      .update(prFileApprovals)
      .set({ approverEmail: erased.email, approverEmailBidx: erased.email, approverName: erased.name })
      .where(eq(prFileApprovals.approverEmailBidx, email));
    // The person behind a bot's approvals, erased the same way.
    await tx
      .update(prFileApprovals)
      .set({ madeByEmail: erased.email, madeByEmailBidx: erased.email, madeByName: erased.name })
      .where(eq(prFileApprovals.madeByEmailBidx, email));
  }

  /**
   * Pure in `this`: the whole verdict comes out of `evaluateGateParts`, a
   * module-level function. Call-sites borrow this off the prototype against a
   * bare object to get the real gate without a service, so keep it that way —
   * reaching for an instance field here breaks them with a TypeError.
   */
  evaluateMergeGate(input: MergeGateInput): MergeGateResult {
    // A missing approval is both: a blocking reason (the request is not
    // mergeable while it remains) and a warning (the admin bypass names it).
    const { hardReasons, warnings } = evaluateGateParts(input);
    const reasons = [...hardReasons, ...warnings];
    return { mergeable: reasons.length === 0, reasons, warnings };
  }

  async mergePr(
    prNumber: number,
    user: AuthUser,
    headSha: string,
    approvals: FileApprovalState[],
    state: PullRequestState,
    prTitle: string,
    baseBranch: string,
    workspaceId: string,
    opts: {
      bypass?: boolean;
      /**
       * A further check of the merge, run where the git layer runs its own:
       * inside the merge's reservation, against the target and source commits
       * this attempt actually merges (see `GitService.mergeChangeRequest`), in
       * the clone the merge runs in (`workspaceId`), which holds both commits.
       * Throwing a domain error refuses the merge, and the refusal reaches
       * the caller as it was thrown; any other error is a failed merge.
       * Not called when this attempt merges nothing because an earlier one
       * already merged and failed to record it (`finalizeAlreadyApplied`):
       * that merge passed the check when it ran.
       */
      authorize?: (target: { sha: string; sourceSha: string; changedPaths: string[]; workspaceId: string }) => Promise<void>;
    } = {},
  ): Promise<MergePrResult> {
    assertValidPrNumber(prNumber);
    if (!headSha) throw new VersionControlValidationError('head sha is required');
    if (!baseBranch) throw new VersionControlValidationError('base branch is required');
    if (!workspaceId) throw new VersionControlValidationError('workspace id is required');

    // Server-side re-validation — never trust the frontend's cached gate.
    // Hard blocks always refuse. Missing approvals refuse unless the caller
    // opted into bypass; with bypass, the bypassed warnings get inlined in the
    // merge commit body so git history captures the decision.
    const gate = evaluateGateParts({ prNumber, state, approvals });
    if (gate.hardReasons.length > 0) {
      // One of those reasons can mean the opposite of what it says. "No file
      // changes to approve" is also what an ALREADY APPLIED request looks like:
      // its change is on the target, so it differs from it by nothing. That is
      // the state a request is left in when an attempt pushed its merge commit
      // and then failed to record the row — and refusing the retry here is what
      // kept the recovery inside the merge from ever running (cubic P2 on #347).
      const recovered = await this.finalizeAlreadyApplied(prNumber, user, headSha, gate.hardReasons);
      if (recovered) return recovered;
      throw new MergeBlockedError(gate.hardReasons);
    }
    if (gate.warnings.length > 0 && !opts.bypass) {
      throw new MergeBlockedError(gate.warnings, { awaitingApprovals: true, waitingPaths: gate.waitingPaths });
    }

    // Bypass authority: admin-only. Resolved against `origin/<baseBranch>`
    // (same authoritative source the approval gate uses) so a PR author
    // can't grant themselves bypass rights by editing roles.yaml in their
    // own branch. Using `canWriteAtRef(..., 'roles.yaml')` because
    // `canWriteResolved` short-circuits that path to "is the caller in the
    // Admin role"; that's exactly the predicate we want here. A null result
    // (no usable access config on origin/<base>) is treated as "no admin can
    // be identified, no bypass" — the safe default for a misconfigured tree.
    if (opts.bypass && gate.warnings.length > 0) {
      const isAdmin = await this.accessControl.canWriteAtRef(
        workspaceId,
        `origin/${baseBranch}`,
        user.email,
        'roles.yaml',
      );
      if (isAdmin !== true) throw new BypassAuthError();
    }

    // Authoritative branches come from the CR row, not the passed baseBranch
    // (which only drove the gate) — the merge acts on what the row records.
    const [cr] = await this.db
      .select()
      .from(changeRequests)
      .where(eq(changeRequests.number, prNumber))
      .limit(1);
    if (!cr) throw new VersionControlValidationError(`Change request #${prNumber} not found`);
    // Re-validate lifecycle against the AUTHORITATIVE row, not the caller's
    // `state` (which only drove the gate). A stale or duplicate request must not
    // re-run the git merge on a CR that's already merged or closed.
    if (cr.state !== 'open') {
      throw new MergeBlockedError([
        cr.state === 'merged'
          ? 'This change request has already been merged.'
          : 'This change request is closed.',
      ]);
    }

    // Who started it (`writeNamingActor`: a bot at the address its row has now).
    const [logRow] = await writeNamingActor(this.db, user, async (q, triggeredByEmail) =>
      q
        .insert(prMergeLog)
        .values({
          prNumber,
          triggeredByEmail,
          triggeredByEmailBidx: triggeredByEmail,
          triggeredByName: user.name,
          // A bot merging: the person behind the bot is in the merge's history too.
          ...madeByColumns(user.madeBy),
          headShaAtMerge: headSha,
          mergeMethod: MERGE_METHOD,
          succeeded: false,
        })
        .returning({ id: prMergeLog.id })
    );

    // Attribution lives on the merge commit itself (authored as the human
    // triggerer). When bypass is used, the bypassed warnings are appended so the
    // decision survives in git history — no separate audit table needed.
    // One place builds this, one place reads it back — `merge-commit.ts` says
    // why an applied request's reader has to verify the subject at all.
    const subject = mergeCommitSubject(prTitle, prNumber);
    const bypassFooter =
      opts.bypass && gate.warnings.length > 0
        ? `\n\nApproval requirements bypassed:\n${gate.warnings.map((w) => `- ${w}`).join('\n')}`
        : '';
    const body = `Merged via Bevel by ${user.name} <${user.email}>${bypassFooter}`;

    // The actual merge: local `git merge --no-ff` on the base branch's workspace,
    // pushed to origin. Provider-agnostic — no PR API. A merge failure flips the
    // log to `succeeded: false` and surfaces MergeExecutionError; a conflict is a
    // caller-resolvable precondition (ChangeRequestConflictsError, 409).
    const baseWorkspace = await this.workspaceService.getOrCreateForBranch(cr.targetBranch);
    let mergeResult: Awaited<ReturnType<GitService['mergeChangeRequest']>>;
    // A refusal from the check below is the caller's answer, not a failed
    // merge: kept apart so it is not rewrapped as one.
    let refusal: unknown = null;
    try {
      mergeResult = await this.git.mergeChangeRequest(
        baseWorkspace.id,
        cr.sourceBranch,
        cr.targetBranch,
        { subject, body },
        user,
        // Named so a merge that finds nothing to merge can tell an empty request
        // apart from one a previous attempt already merged and failed to record
        // (see `ownMergeCommitOn`),
        // and pinned to the head the gate above judged: the approvals are for
        // that commit, so a push that lands after the caller read the request
        // is refused here, never merged on their strength.
        {
          appliedChangeNumber: prNumber,
          appliedChangeTitle: cr.title,
          expectedSourceHead: headSha,
          // The caller's own check, asked inside the merge's reservation at
          // the commits this attempt merges.
          authorize: async (target) => {
            try {
              await opts.authorize?.({ ...target, workspaceId: baseWorkspace.id });
            } catch (err) {
              // Only a refusal is the caller's answer. A git or infrastructure
              // failure inside the check takes the redacted path below, like
              // any other failure of the merge.
              if (err instanceof VersionControlDomainError) refusal = err;
              throw err;
            }
          },
        },
      );
    } catch (err) {
      if (err instanceof SourceHeadMovedError) {
        await this.db
          .update(prMergeLog)
          .set({ succeeded: false, completedAt: new Date(), error: 'the source branch moved after the gate read it' })
          .where(eq(prMergeLog.id, logRow.id));
        throw new MergeBlockedError([REQUEST_CHANGED_SINCE_GATE]);
      }
      if (err === refusal) {
        await this.db
          .update(prMergeLog)
          .set({ succeeded: false, completedAt: new Date(), error: err instanceof Error ? err.message : String(err) })
          .where(eq(prMergeLog.id, logRow.id));
        throw err;
      }
      const redacted = redactTokens(err instanceof Error ? err.message : String(err), this.git.credentials?.token());
      await this.db
        .update(prMergeLog)
        .set({ succeeded: false, completedAt: new Date(), error: redacted })
        .where(eq(prMergeLog.id, logRow.id));
      throw new MergeExecutionError(redacted);
    }

    if (mergeResult.kind === 'conflicts') {
      await this.db
        .update(prMergeLog)
        .set({
          succeeded: false,
          completedAt: new Date(),
          error: `conflicts: ${mergeResult.paths.join(', ')}`,
        })
        .where(eq(prMergeLog.id, logRow.id));
      throw new ChangeRequestConflictsError(cr.sourceBranch, cr.targetBranch, mergeResult.paths);
    }

    // Merged. Record CR + log success together; do the CR-state update FIRST so
    // the merge is durably reflected even if the log write hiccups. Gate the
    // write on the row STILL being `open` (CAS): if a concurrent merge/close won
    // the race between our lifecycle re-check above and here, `.returning()` is
    // empty and we refuse to clobber its terminal state instead of overwriting.
    const completedAt = new Date();
    const [updatedCr] = await this.db
      .update(changeRequests)
      .set({
        state: 'merged',
        // Only the commit this request OWNS, never `sha`. With nothing to merge
        // `sha` is the target tip — usually another request's merge commit — and
        // recording it here would let this request be read back with that other
        // request's files under its number (cubic P1 on #347).
        //
        // `mergeCommit` is also what makes a retry after a failed finalization
        // idempotent: the merge commit a previous attempt pushed is found and
        // recorded instead of being dropped as "nothing was merged" (cubic P2 on
        // #347). It is null only when the request has no merge commit at all,
        // and such a request has no file list to lose.
        mergedSha: mergeResult.mergeCommit,
        closedAt: completedAt,
        updatedAt: completedAt,
      })
      .where(and(eq(changeRequests.id, cr.id), eq(changeRequests.state, 'open')))
      .returning({ id: changeRequests.id });
    if (!updatedCr) {
      // Something else moved the row out of `open` between our lifecycle
      // re-check and here. Our own git merge was a harmless idempotent no-op,
      // but this attempt did NOT finalize the CR. Finalize this log row with an
      // explanatory error and a completedAt so it doesn't linger as a phantom
      // `succeeded=false, error=null` entry that a "failed merges" audit query
      // would misread — and say only what the lost CAS proves, which is that the
      // row was no longer open: a cancel closes it too, and naming a concurrent
      // MERGE would file that cancellation under the wrong cause (cubic P2 on
      // #347, raised against the copy of this line in `finalizeAlreadyApplied`).
      const raceError = 'Change request was no longer open; this attempt did not finalize it.';
      await this.db
        .update(prMergeLog)
        .set({ succeeded: false, completedAt, error: raceError })
        .where(eq(prMergeLog.id, logRow.id));
      throw new MergeExecutionError(raceError);
    }
    await this.db
      .update(prMergeLog)
      .set({ succeeded: true, completedAt })
      .where(eq(prMergeLog.id, logRow.id));

    return {
      prNumber,
      sha: mergeResult.sha,
      mergeCommit: mergeResult.mergeCommit,
      mergedAt: completedAt.toISOString(),
    };
  }

  /**
   * Record a change request that is ALREADY applied — its merge commit is on the
   * target — and that the gate was about to refuse for having nothing to merge.
   * Null when the request owns no such commit, which is every other reason an
   * approval set can be empty.
   *
   * The case this exists for: an attempt pushed the merge commit and then failed
   * to write the row (a transient database fault in between). The request stays
   * `open` while its change is on the target, so the diff that produces its file
   * list — and with it every approval the gate reads — is empty. The retry is
   * then refused BEFORE the merge runs, which is where the recovery inside
   * `mergeChangeRequest` sits, so the request can never be finalized: it is
   * fileless, author-only, and un-appliable for good, with the commit holding
   * its files sitting on the target unreferenced (cubic P2 on #347).
   *
   * Nothing is merged, committed or pushed here. The only write is the row that
   * should have been written by the attempt that pushed, and the merge-log entry
   * that says this caller finalized it.
   *
   * Narrow on purpose:
   *   • exactly ONE hard reason, and it is the empty-file-set one. A request that
   *     is already `merged` or `closed` has its own reason and must keep it.
   *   • the row must still be `open`, read here and re-checked by the CAS below.
   *   • the commit must be the request's OWN, by the same subject predicate the
   *     reader verifies with (`mergeCommitSubjectNames`), so this records only
   *     what `appliedChangeShas` will accept. No branch name a user can choose
   *     can produce that subject — `assertValidBranchName` forbids both the space
   *     and the `#` the agent `merge_branch` subject would need.
   *
   * Who may trigger it needs no extra check: the app resolves the request's
   * detail for the caller first and refuses when it answers nothing, and a
   * request with no readable file list is visible to its author alone. So the
   * author is the one who can finalize their own stuck request.
   */
  private async finalizeAlreadyApplied(
    prNumber: number,
    user: AuthUser,
    headSha: string,
    hardReasons: string[],
  ): Promise<MergePrResult | null> {
    if (hardReasons.length !== 1 || hardReasons[0] !== NOTHING_TO_APPROVE) return null;

    const [cr] = await this.db
      .select()
      .from(changeRequests)
      .where(eq(changeRequests.number, prNumber))
      .limit(1);
    if (!cr || cr.state !== 'open' || !cr.targetBranch) return null;

    // The cheap question first, of the database alone: did an attempt on this
    // request push and then crash before recording? Such an attempt leaves its
    // log row begun and never completed — `succeeded: false` with no error,
    // the shape no finished attempt has. Without one there is nothing to
    // recover, and a genuinely empty request is refused here as it always
    // was, without a clone being created or a remote fetched on its behalf.
    const [begun] = await this.db
      .select({ id: prMergeLog.id })
      .from(prMergeLog)
      .where(and(eq(prMergeLog.prNumber, prNumber), eq(prMergeLog.succeeded, false), isNull(prMergeLog.error)))
      .limit(1);
    if (!begun) return null;

    const baseWorkspace = await this.workspaceService.getOrCreateForBranch(cr.targetBranch);
    const own = await this.git.appliedMergeCommitOnTarget(baseWorkspace.id, cr.targetBranch, prNumber, cr.title);
    if (!own) return null;

    // The attempt is logged BEFORE the row is finalized, in the same order the
    // merge path logs its own: a log write that fails must not leave a request
    // recorded as merged with no attempt behind it, and failing here fails
    // before anything is committed, so the retry is clean (cubic P2 on #347).
    // Who started it (`writeNamingActor`: a bot at the address its row has now).
    const [logRow] = await writeNamingActor(this.db, user, async (q, triggeredByEmail) =>
      q
        .insert(prMergeLog)
        .values({
          prNumber,
          triggeredByEmail,
          triggeredByEmailBidx: triggeredByEmail,
          triggeredByName: user.name,
          // A bot merging: the person behind the bot is in the merge's history too.
          ...madeByColumns(user.madeBy),
          headShaAtMerge: headSha,
          mergeMethod: MERGE_METHOD,
          succeeded: false,
          // Not an error — the one thing a reader of this row has to know is that
          // no merge was performed under it, because it had already been
          // performed. Written at the start so it survives a crash in between.
          error: `Finalizing an earlier attempt's merge commit ${own}; nothing is merged by this one.`,
        })
        .returning({ id: prMergeLog.id })
    );

    // Same CAS as the merge path: a concurrent finalization wins and we say so
    // rather than overwriting its terminal state.
    const completedAt = new Date();
    const [updated] = await this.db
      .update(changeRequests)
      .set({ state: 'merged', mergedSha: own, closedAt: completedAt, updatedAt: completedAt })
      .where(and(eq(changeRequests.id, cr.id), eq(changeRequests.state, 'open')))
      .returning({ id: changeRequests.id });
    if (!updated) {
      // The CAS loses to ANY terminal transition, not just a merge: `cancelPr`
      // closes a request the same way. So the row is re-read and the reason it
      // actually carries is what goes into the audit line and into the refusal
      // — a cancellation filed as "a concurrent merge won" sends whoever reads
      // pr_merge_log after the fact to the wrong cause (cubic P2 on #347).
      const [current] = await this.db
        .select({ state: changeRequests.state })
        .from(changeRequests)
        .where(eq(changeRequests.id, cr.id))
        .limit(1);
      const raceError =
        `Change request was no longer open (${current?.state ?? 'row missing'}); this attempt did not finalize it.`;
      await this.db
        .update(prMergeLog)
        .set({ succeeded: false, completedAt, error: raceError })
        .where(eq(prMergeLog.id, logRow.id));
      throw new MergeBlockedError([
        current?.state === 'merged'
          ? 'This change request has already been merged.'
          : 'This change request is closed.',
      ]);
    }
    await this.db
      .update(prMergeLog)
      .set({
        succeeded: true,
        completedAt,
        error: `Finalized an earlier attempt's merge commit ${own}; nothing was merged by this one.`,
      })
      .where(eq(prMergeLog.id, logRow.id));
    log.warn(
      `change request #${prNumber} was already merged as ${own} but its row was never updated; recorded it now.`,
    );

    // `own` is this request's merge commit: the attempt that made it crashed
    // before announcing what it changed, so the caller announces it now.
    return { prNumber, sha: own, mergeCommit: own, mergedAt: completedAt.toISOString() };
  }

  async cancelPr(
    prNumber: number,
    user: AuthUser,
    state: PullRequestState,
    authorIdHash: string | null,
    baseBranch: string,
    workspaceId: string,
  ): Promise<CancelPrResult> {
    assertValidPrNumber(prNumber);
    if (!baseBranch) throw new VersionControlValidationError('base branch is required');
    if (!workspaceId) throw new VersionControlValidationError('workspace id is required');

    // Refuse early on terminal states so the gh call only fires for genuinely
    // open PRs. Two distinct 422s — frontend distinguishes "already applied"
    // from "already cancelled" in friendlyGitError to drive different copy.
    if (state === 'merged') throw new CancelStateError('already-applied');
    if (state === 'closed') throw new CancelStateError('already-cancelled');

    // Authorization: author OR admin. Author check is a pure hash compare; the
    // admin check shells through to the access tree on origin/<base>. Same
    // canWriteAtRef call mergePr's bypass uses — never resolve against the PR
    // head or working tree (privilege-escalation paths). Fetch remotes first so
    // the ref resolves on a clone that hasn't seen recent base updates.
    const viewerIsAuthor = !!(authorIdHash && authorIdHash === hashEmail(user.email));
    let viewerIsAdmin = false;
    if (!viewerIsAuthor) {
      // Fetch failure is non-authoritative: skip the admin check rather than
      // resolve roles.yaml against a stale local ref (could grant admin to
      // someone who was just demoted on origin).
      let fetchOk = true;
      try {
        await this.workspaceService.ensureRemotesFetched(workspaceId);
      } catch {
        fetchOk = false;
      }
      if (fetchOk) {
        const isAdmin = await this.accessControl.canWriteAtRef(
          workspaceId,
          `origin/${baseBranch}`,
          user.email,
          'roles.yaml',
        );
        viewerIsAdmin = isAdmin === true;
      }
    }
    if (!viewerIsAuthor && !viewerIsAdmin) throw new CancelAuthError();

    // Close = flip the row to `closed`. Guard on `state = 'open'` so a race
    // (someone merged/closed it between the pre-check and here) updates zero
    // rows; we then re-read to return the precise already-applied /
    // already-cancelled error the client renders distinct copy for. The source
    // branch is intentionally left intact — the author may still want it.
    const now = new Date();
    const updated = await this.db
      .update(changeRequests)
      .set({ state: 'closed', closedAt: now, updatedAt: now })
      .where(and(eq(changeRequests.number, prNumber), eq(changeRequests.state, 'open')))
      .returning({ id: changeRequests.id });

    if (updated.length === 0) {
      const [row] = await this.db
        .select({ state: changeRequests.state })
        .from(changeRequests)
        .where(eq(changeRequests.number, prNumber))
        .limit(1);
      throw new CancelStateError(row?.state === 'merged' ? 'already-applied' : 'already-cancelled');
    }

    return {
      prNumber,
      cancelledAt: now.toISOString(),
    };
  }

  /**
   * Carry the per-file approvals across a commit that the APPROVERS did not
   * make — the merge an update-from-target lands on the proposal's branch.
   *
   * An approval is pinned to a head sha (that is what makes an author's own
   * later edit reset it), so a merge commit voided every approval on the
   * request, including the many files it never touched. Reviewers then had to
   * re-approve text nobody had changed, which is how automatic updates would
   * have turned every stale request into a second round of review.
   *
   * What survives is decided by CONTENT, not by trust: `changedPaths` is
   * every path whose bytes differ between the two heads, and only a path
   * absent from it keeps its approval. The original `approvedAt` travels with
   * the row, because the reviewer approved then, not now. Idempotent under
   * the unique index, so a retried or concurrent update inserts nothing twice.
   *
   * Read and write sit inside one `withApprovalLock` transaction because a
   * REVOKE landing between them would otherwise be undone: `unapproveFile`
   * deletes the approver's rows at every head, and a copy taken before that
   * delete would re-insert the row it just removed, silently restoring an
   * approval its owner withdrew. Under the lock the two orderings are the only
   * two possible ones — revoke first, and the select finds nothing to carry;
   * carry first, and the revoke's delete sees both rows and takes both.
   *
   * Returns how many rows were actually WRITTEN (`returning()`, not the size
   * of the candidate list): on a retry where every row already exists nothing
   * is written, and the caller re-reads the detail only when that is non-zero.
   */
  async carryApprovalsForward(
    prNumber: number,
    fromHeadSha: string,
    toHeadSha: string,
    changedPaths: string[],
  ): Promise<number> {
    assertValidPrNumber(prNumber);
    if (!fromHeadSha || !toHeadSha) {
      throw new VersionControlValidationError('both head shas are required');
    }
    if (fromHeadSha === toHeadSha) return 0;

    const written = await this.withApprovalLock(prNumber, async (tx) => {
      const rows = await tx
        .select()
        .from(prFileApprovals)
        .where(
          and(eq(prFileApprovals.prNumber, prNumber), eq(prFileApprovals.headSha, fromHeadSha)),
        );
      const touched = new Set(changedPaths);
      const carried = rows
        .filter((r) => !touched.has(r.path))
        .map((r) => ({
          prNumber,
          path: r.path,
          approverEmail: r.approverEmail,
          // The address, not the stored index read back beside it: an index
          // column is written with what it is the index of.
          approverEmailBidx: r.approverEmail,
          approverName: r.approverName,
          // A bot's approval keeps the person behind it (as above for the index).
          madeByEmail: r.madeByEmail,
          madeByEmailBidx: r.madeByEmail,
          madeByName: r.madeByName,
          headSha: toHeadSha,
          approvedAt: r.approvedAt,
        }));
      if (carried.length === 0) return [];
      return tx.insert(prFileApprovals).values(carried).onConflictDoNothing().returning();
    });
    if (written.length === 0) return 0;

    log.info(
      `carried ${written.length} approval(s) forward on PR #${prNumber} from ${fromHeadSha} to ${toHeadSha}`,
    );
    return written.length;
  }

  /**
   * Run one change request's approval write under the lock every writer of
   * these rows takes (see `approval-lock.ts` for what it orders and why),
   * inside one transaction that holds it until it commits or rolls back.
   *
   * Every approval write this service makes goes through here — carry forward,
   * approve, revoke — because a write that skipped it would be exactly the one
   * that interleaves with the others. Account erasure, in another module,
   * takes the same lock's exclusive form.
   *
   * Keep the body SHORT — no git, no network, no access-control read. This
   * holds a lock and a pooled connection; `approveFile` and `unapproveFile`
   * deliberately leave their access checks and their detail re-read outside.
   *
   * The wait is bounded, and hitting that bound is reported as the retryable
   * refusal it is: nothing was written.
   */
  private async withApprovalLock<T>(
    prNumber: number,
    fn: (tx: ApprovalTx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.transaction(async (tx) => {
        await takeApprovalLock(tx, prNumber);
        return fn(tx);
      });
    } catch (err) {
      if (isApprovalLockTimeout(err)) {
        log.warn(
          `gave up waiting for the approval lock on PR #${prNumber} after ${APPROVAL_LOCK_TIMEOUT_MS}ms`,
        );
        throw new ApprovalBusyError();
      }
      throw err;
    }
  }

  async unapproveFile(
    prNumber: number,
    path: string,
    user: AuthUser,
    files: PullRequestFile[],
    headSha: string,
    baseBranch: string,
    prAuthorIdHash: string | null,
    workspaceId: string,
  ): Promise<FileApprovalState[]> {
    assertValidPrNumber(prNumber);
    assertValidPath(path);
    if (!headSha) throw new VersionControlValidationError('head sha is required');

    // Only revoke the caller's OWN approval — never someone else's. Filter on
    // (PR, path, approverEmail) without pinning the SHA so a user revoking
    // after a force-push can drop their stale row in one click.
    //
    // Under the same per-request lock `carryApprovalsForward` takes: an
    // automatic update copies the approvals of the head it is replacing onto
    // the new one, and a delete that interleaved with that copy would be
    // undone by it — the revoked approval would come back at the new head.
    await this.withApprovalLock(prNumber, async (tx) => {
      const callerEmail = canonicalEmail(user.email);
      await tx
        .delete(prFileApprovals)
        .where(
          and(
            eq(prFileApprovals.prNumber, prNumber),
            eq(prFileApprovals.path, path),
            eq(prFileApprovals.approverEmailBidx, callerEmail),
          ),
        );
    });

    // WITH the caller as viewer: these approvals go straight back to the UI
    // that just clicked, and omitting the viewer computed every
    // `viewerCanApprove` as false — one approval made the apply button and
    // every remaining approve control vanish until a fresh detail fetch.
    return this.getApprovalStates(prNumber, files, headSha, baseBranch, prAuthorIdHash, workspaceId, user.email);
  }
}
