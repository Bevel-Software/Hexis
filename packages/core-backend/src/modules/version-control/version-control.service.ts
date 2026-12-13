/**
 * Version-control facade — the only thing app callers (routes, agent tools, tests)
 * should reach for. Today it delegates to the existing git / PR /
 * change-request-review services; over PLAN steps 2–5 the implementations migrate
 * here directly and the underlying services either disappear or move
 * underneath this module.
 *
 * The facade does no caching, no validation, no policy of its own — it
 * exists to:
 *   1. Lock in the version-control vocabulary on the consumer side.
 *   2. Concentrate every call into git/PR/change-request-review into one place
 *      so the agent prompt can stop knowing about `git` / `gh`.
 */

import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { logger } from '../../shared/logging.js';

// One logger per tag this file has always written under, so a line's prefix
// is unchanged for a reader and its `module` field is exact for a filter.
const log = logger('workflow');
const syncLog = logger('sync');
const lockLog = logger('lock');
const crLog = logger('cr');
const mergeLog = logger('merge');

/** Who the leftover cleanup deletes as. Its deletions skip the authorship check, and the log names them `system`. */
const SYSTEM_ACTOR: AuthUser = { id: 'system', email: 'system', name: 'system' };
import { promises as fs } from 'node:fs';
import type {
  AcquireLockResult,
  AuthUser,
  Branch,
  BranchCounts,
  BranchSyncOutcome,
  BranchWorkspaceStatus,
  CancelChangeRequestResult,
  Change,
  ChangeInput,
  ChangeRequest,
  ChangeRequestApplyFailureKind,
  ChangeRequestDetail,
  ChangeRequestUpdateResult,
  ChangeRequestState,
  ChangedFile,
  DeleteBranchPreview,
  DeleteBranchResult,
  FileApproval,
  FileLock,
  FolderChangeRequest,
  FolderChangeRequestRemoval,
  IVersionControlService,
  IGitService,
  IWorkspaceService,
  MergeBranchOutcome,
  MergeChangeRequestOutcome,
  MergeResolution,
  OpenChangeRequestInput,
  PendingCommitsRefusal,
  RemoteSyncPullResult,
  UpdateBranchOutcome,
  UpdateChangeRequestFields,
} from '@bevel-software/platform-shared';
import {
  isFolderPlaceholder,
  folderPlaceholderPath,
  isPlatformRestoreShape,
  CHANGE_REQUEST_DESCRIPTION_MAX,
  CHANGE_REQUEST_TITLE_MAX,
  ownDraftPrefixFor,
} from '@bevel-software/platform-shared';
import type { KbContext } from '../../shared/kb-context.js';
import { ownershipOf, type ChangeRequestOwnership, type EligibleHoldersAtRef } from './change-request-ownership.js';
import { readableAtCommits, ReadOnBranchDeniedError } from './read-on-branch.js';
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Database } from '../database/index.js';
import { changeRequests, pgErrorCode } from '../database/index.js';
import { branchInRepositoryOf, type GitService } from './git/git.service.js';
import { redactSecret } from '../../shared/redact-secret.js';
import { writesEveryChangedPath, type PullRequestService } from './git/pull-request.service.js';
import type { IChangeRequestReviewService } from './change-request-review/change-request-review.interface.js';
import type { WorkspaceService } from '../workspace/index.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor, workspaceIdForBranch, branchForWorkspaceId, gitBranchOf, repositoryKeyOfBranch, siblingBranchRef } from '../../shared/workspace-id.js';
import type { IAccessControl } from '../access/index.js';
import type { FileLockService } from './file-lock.service.js';
import { canonicalFileIdentity } from '../../shared/canonical-file-identity.js';
import type { PendingCommit, PendingCommitsService } from './pending-commits.service.js';
import type { VersionControlEventBus } from './event-bus.js';
import { describeSyncFailure, sanitizeError } from './sanitize-error.js';
import { VersionControlHooks } from './version-control-hooks.js';
import {
  ChangeRequestHooks,
  type ChangeRequestPerson,
  type IChangeRequestHooks,
} from './change-request-hooks.js';
import { WorkspaceMutex, assertValidBranchName } from '../kb-fs/index.js';
import type { IKeyedLock, JobDeclaration } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';
import { canonicalEmail, hashEmail } from '../../shared/email-identity.js';
import { madeByColumns, writeNamingActor } from './made-by.js';
import {
  BranchAuthorshipError,
  BranchDeleteBlockedError,
  BranchNotFoundError,
  ChangeRequestConflictsError,
  DuplicateChangeRequestError,
  OpenChangeRequestBlocksMergeError,
  ProtectedBranchError,
  RolesYamlPreservationError,
  PullRebaseConflictError,
  PushNeedsAgentResolutionError,
  RemoteBranchGoneError,
  VersionControlDomainError,
  VersionControlValidationError,
} from '../../shared/domain-errors.js';
import { ApprovalCarryPendingError } from './approval-carry-pending-error.js';
import { RECOVERY_BOT_EMAIL, RECOVERY_BOT_NAME } from './recovery-bot.js';
import { EVERYONE_CANONICAL, PushAccessRefusedError, ROLES_YAML_BASENAME, listingUnchangedBy, pushAccessRefusalSentence, toKbRelative, unwritableRefusal, type IChangeReadGate } from '../access-model/index.js';
import { printable } from '../../shared/printable.js';

const execFileAsync = promisify(execFile);

/**
 * What a failed push says of itself in the server log and on the error's
 * detail fields: the error's own words, but for the push gate's refusal,
 * which goes in its record form — its message names the people who may write
 * the file, and log lines carry no names or email addresses.
 */
function pushFailureDetail(err: unknown): string {
  if (err instanceof PushAccessRefusedError) return err.recordMessage;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Whether a failed push is worth the cooperative pull-and-retry: the host
 * turned it away in words that read like a moved remote. One rule for every
 * push that recovers this way (the autosave's and `pushWithRecoveryVia`'s).
 * The platform's own access refusal never is, whatever its file names
 * spell: a pull cannot change who may write a file.
 */
function worthCooperativeRetry(err: unknown): boolean {
  if (err instanceof PushAccessRefusedError) return false;
  return /non-fast-forward|rejected|fetch first|updates were rejected/i.test(pushFailureDetail(err));
}

/** The partial unique index that enforces one OPEN change request per (source, target) pair. */
const OPEN_PAIR_CONSTRAINT = 'change_requests_open_pair_unq';

/** Cap on a persisted apply refusal — long enough to name the files a gate waits on. */
const APPLY_FAILURE_MAX_LEN = 1000;

/**
 * What an update from the target says when it landed but the approvals on the
 * files it left alone could not be carried onto the new head.
 */
const APPROVAL_CARRY_OWED_NOTICE =
  'This request was brought up to date, but the approvals already given could not be carried over to the updated draft yet. ' +
  'The server tries again to carry over the approvals of files the update left alone the next time the request is opened; ' +
  'a file the update changed needs approving again, as after any update.';

/**
 * True only for a Postgres unique violation (23505) on the open-CR-per-pair
 * index. `change_requests` also carries `change_requests_number_unq` on its
 * identity column, so we match the constraint NAME — a violation on any other
 * unique index is a real integrity problem that must not be reported as a
 * duplicate/open-close race.
 */
function isOpenPairViolation(err: unknown): boolean {
  // node-postgres puts `code` + `constraint` on the driver error; Drizzle
  // sometimes wraps that error in `.cause`, so unwrap one level and check both.
  const fieldOf = (e: unknown, key: 'code' | 'constraint' | 'message'): unknown =>
    typeof e === 'object' && e !== null ? (e as Record<string, unknown>)[key] : undefined;
  const cause = typeof err === 'object' && err !== null ? (err as { cause?: unknown }).cause : undefined;
  const is23505 = pgErrorCode(err) === '23505';
  if (!is23505) return false;
  // Prefer the structured `constraint` name; some pg drivers omit it, so fall
  // back to sniffing the named index out of the message (same approach as
  // db-routine.service's isUniqueViolation).
  const constraint = fieldOf(err, 'constraint') ?? fieldOf(cause, 'constraint');
  if (constraint === OPEN_PAIR_CONSTRAINT) return true;
  const message = fieldOf(err, 'message') ?? fieldOf(cause, 'message');
  return typeof message === 'string' && message.includes(OPEN_PAIR_CONSTRAINT);
}

/**
 * The one sentence a remote-sync conflict is reported with — in the sync
 * response, on the branch's banner and in the log — so whoever sees any of
 * the three reads the same thing: which branch, which files, that automatic
 * recovery is under way, and what to do if it does not clear.
 */
export function syncConflictMessage(branch: string, conflictedPaths: string[]): string {
  // Bounded: the same sentence goes to the response, the banner and the log,
  // and it must be one sentence in all three whatever the conflict's size.
  // The full path list rides beside it as `conflictedPaths`.
  const shown = conflictedPaths.slice(0, SYNC_CONFLICT_FILES_NAMED);
  const more = conflictedPaths.length - shown.length;
  const files =
    conflictedPaths.length === 0
      ? 'some files'
      : more > 0
        ? `${shown.join(', ')} and ${more} more file${more === 1 ? '' : 's'}`
        : shown.join(', ');
  return (
    `${branch} is not in sync yet: ${files} changed both in Hexis and on the git host. ` +
    `Recovery is queued; if this stays, open the files on ${branch} in Hexis, keep what you want, and save.`
  );
}

/** How many conflicted files the sync-conflict sentence names before "and N more". */
const SYNC_CONFLICT_FILES_NAMED = 3;

/**
 * Redact a git token from an error string before surfacing it: the one the
 * knowledge base's runner authenticates with, plus whatever the environment
 * holds (`redactSecret` names those itself).
 */
function redactTokens(msg: string, tokens: ReadonlyArray<string | null | undefined> | undefined): string {
  return redactSecret(msg, [...(tokens ?? [])]);
}

/**
 * Only an open request's title and description may change: an applied one is
 * history, and a closed one is no longer asking anything. A worded 409 either
 * way, so the refusal says which.
 */
/**
 * A description — on opening, a replacement, or what an append leaves — is
 * at most {@link CHANGE_REQUEST_DESCRIPTION_MAX} characters; a worded 400
 * past it. Undefined (no description given) always fits.
 */
function assertDescriptionFits(description: string | undefined): void {
  if (description !== undefined && description.length > CHANGE_REQUEST_DESCRIPTION_MAX) {
    throw new VersionControlValidationError(
      `A change request's description is at most ${CHANGE_REQUEST_DESCRIPTION_MAX} characters; this one would have ${description.length}.`,
    );
  }
}

function assertEditable(state: string): void {
  if (state === 'merged') {
    throw new VersionControlDomainError(
      'This change request has already been applied; its title and description can no longer be changed.',
      409,
    );
  }
  if (state !== 'open') {
    throw new VersionControlDomainError(
      'This change request is closed; its title and description can no longer be changed.',
      409,
    );
  }
}

/** The state contracts the version-control service is handed (see `contracts/state`). */
export interface VersionControlState {
  /** The deployment's lock, for the branch lifecycle. */
  locks?: IKeyedLock;
}

/**
 * The one question the open asks of accounts: which of these addresses have
 * a live account. `AuthService.findActiveAccountsByEmail` answers it in a
 * single indexed read; the shape is spelled here so the version-control module
 * imports nothing of auth's. Keyed by the canonical address asked for.
 */
export interface ApproverAccounts {
  findActiveAccountsByEmail(
    emails: readonly string[],
  ): Promise<Map<string, { id: string; email: string; name: string }>>;
}

/** Git commit subjects are capped at 200 characters (`GitService.commitFile`). */
const MAX_COMMIT_SUBJECT = 200;

/**
 * A commit subject that always fits: `full` when it does, else `short` (the
 * file's name instead of its path, a count instead of every request), cut to
 * the cap as a last resort. A long path or many requests on one branch must
 * never fail the commit — and with it the whole folder removal.
 */
function commitSubject(full: string, short: string): string {
  if (full.length <= MAX_COMMIT_SUBJECT) return full;
  if (short.length <= MAX_COMMIT_SUBJECT) return short;
  return `${short.slice(0, MAX_COMMIT_SUBJECT - 1)}…`;
}

const basenameOf = (repoRelPath: string): string => repoRelPath.split('/').pop() ?? repoRelPath;

/** The longest `beforeDeadline` waits past its own timer for the clock to reach the deadline. */
const EARLY_TIMER_GRACE_MS = 50;

/** What `beforeDeadline` rejects with when the wait ran out: not the work's own failure. */
class OutOfTime extends Error {
  constructor() {
    super('the check ran out of time');
    this.name = 'OutOfTime';
  }
}

/**
 * The answer of the work `start` begins, if it comes before `deadline` (epoch
 * ms), else an `OutOfTime` rejection. Nothing is started once the deadline
 * has passed: `start` is then not called. Work started in time is not stopped
 * when the wait runs out, only no longer waited for. An answer that comes at
 * or after the deadline is never returned: it goes to `late`, when one is
 * given, and is dropped otherwise. With `late`, an answer is returned or
 * handed to it, never both. A late failure is dropped: the rejection is
 * `OutOfTime` then too.
 *
 * A clock set back while waiting does not stretch the wait: the timer is
 * re-armed for no more than a moment (`EARLY_TIMER_GRACE_MS`) past the time
 * left when it was first set, counted on the monotonic clock. The wait can
 * then run out with the clock still short of the deadline.
 */
async function beforeDeadline<T>(start: () => Promise<T>, deadline: number, late?: (answer: T) => void): Promise<T> {
  if (deadline === Number.POSITIVE_INFINITY) return start();
  const budget = deadline - Date.now();
  if (budget <= 0) throw new OutOfTime();
  const work = start();
  let gaveUp = false;
  work.then(
    (answer) => {
      if (gaveUp) late?.(answer);
    },
    () => undefined,
  );
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    // A timer can fire a moment before the clock reads the deadline. A caller
    // that then asks whether the deadline has passed should get the same
    // answer, so wait the rest out. Only that moment, counted on the monotonic
    // clock: a clock set back meanwhile does not stretch the wait, which can
    // then run out with the clock still short of the deadline.
    const expire = (): void => {
      const left = deadline - Date.now();
      const spare = budget + EARLY_TIMER_GRACE_MS - (performance.now() - started);
      if (left > 0 && spare > 0) {
        timer = setTimeout(expire, Math.min(left, spare));
        return;
      }
      gaveUp = true;
      reject(new OutOfTime());
    };
    timer = setTimeout(expire, budget);
  });
  let answer: T;
  try {
    answer = await Promise.race([work, expiry]);
  } catch (err) {
    // A failure with the clock already at the deadline is late, as an answer
    // then is: the wait ran out, whatever came after.
    if (Date.now() >= deadline) throw new OutOfTime();
    throw err;
  } finally {
    clearTimeout(timer);
  }
  // An answer can settle the race with the clock already at the deadline,
  // ahead of the timer: that one is late too.
  if (Date.now() >= deadline) {
    late?.(answer);
    throw new OutOfTime();
  }
  return answer;
}

/** `Docs/Sub` and `Docs/Sub/` both → `Docs/Sub/`: a prefix that cannot match `Docs/Subway`. */
function folderPrefix(folder: string): string {
  return `${folder.replace(/\/+$/, '')}/`;
}

/** A draft's saves held in the database (`bundleDraftsWith`). */
export interface DraftSavesHook {
  bundle(workspaceId: string, branch: string): Promise<void>;
  pending(workspaceId: string): Promise<boolean>;
  /** Whether a write to the workspace is a save held in the database (the draft has no checkout). */
  writesToStore?(workspaceId: string): Promise<boolean>;
  /** The files of the draft saved and not in a commit yet, from the repository root. */
  savedPaths?(workspaceId: string): Promise<string[]>;
}

export class VersionControlService implements IVersionControlService {
  /**
   * Concrete `PullRequestService` (not the interface) so the facade can call
   * `invalidateDetailCache` after a mutation lands — the legacy routes do
   * this inline, and the version-control facade absorbs that responsibility so its
   * own routes stay free of cache plumbing. Replaceable later when the PR
   * detail cache moves into the version-control module proper (PLAN step 5).
   *
   * `db` + `workspaceService` + `kbDirName` back `openChangeRequest`, which
   * inserts a change_requests row and runs the local auto-merge — no provider
   * PR API, so the KB can live on any git host.
   */
  /**
   * Concrete `GitService` (not the interface) so the facade can reach
   * `mergeFromOrigin` — the local auto-merge primitive the version-control service needs
   * for `openChangeRequest` + `updateFromTarget` (PLAN §1). The interface
   * intentionally doesn't surface that method because it's an internal
   * implementation detail of the version-control auto-merge story; nothing outside
   * the facade should call it directly.
   */
  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  constructor(
    private readonly db: Database,
    private readonly git: GitService,
    private readonly prs: PullRequestService,
    private readonly changeRequestReview: IChangeRequestReviewService,
    private readonly workspaceService: WorkspaceService,
    private readonly accessControl: IAccessControl,
    private readonly fileLocks: FileLockService,
    /**
     * Background commit queue. `releaseLock` enqueues a row instead of
     * committing inline; the `PendingCommitsWorker` drains the queue and
     * runs commit + push out of band. This keeps git's latency and
     * failure modes entirely off the user-facing lock release path.
     * See `lock-decoupling-plan.md` for the full design.
     */
    private readonly pendingCommits: PendingCommitsService,
    private readonly kb: KbContext,
    /**
     * The read-before-write gate `acquireLock` asks on every branch (see
     * `access-model/change-gate.ts`). Required, and checked at construction:
     * a service without it would let a change land where its author cannot
     * read, so there is no such service.
     */
    private readonly changeGate: IChangeReadGate,
    /**
     * Event bus that fans state changes out to connected SSE sessions.
     * Optional so test harnesses / minimal boots can omit it — emits
     * become no-ops in that case (we null-guard each call). In a real
     * boot the composition root always wires one.
     */
    private readonly events?: VersionControlEventBus,
    /**
     * Version-control lifecycle-hook registry (see `version-control-hooks.ts`). PUBLIC so
     * the composition root registers module-owned behavior against it
     * (`core.versionControlService.hooks.onCommitValidation(…)` /
     * `.onPreWrite(…)`) after `createCoreServices` returns. The composition
     * root passes the SAME instance `GitService` and the agent-access gate
     * consult; the default keeps test constructions (which don't exercise
     * hooks) unchanged.
     */
    public readonly hooks: VersionControlHooks = new VersionControlHooks(),
    /**
     * The seam a deployment's notification extends when a request is opened
     * (see `change-request-hooks.ts`). The composition root passes the SAME
     * instance it exposes as `changeRequestHooks`; the default registers
     * nobody, so a test construction notifies nobody and says so.
     */
    private readonly changeRequestHooks: IChangeRequestHooks = new ChangeRequestHooks(),
    /**
     * Who turns the addresses the access model names into accounts, for the
     * opened event's `approvers`. Absent (a harness without accounts), every
     * approver counts as unresolved.
     */
    private readonly accounts?: ApproverAccounts,
    /**
     * What this service keeps beyond one request, as the deployment's state
     * contracts (`contracts/state`). The composition root passes the ones
     * every server-worker shares; absent (a harness), each is this object's
     * own and reaches no other worker.
     */
    state: VersionControlState = {},
    /**
     * Whether an address is a bot's (`modules/bots`): a bot merges a change
     * request only where it may write every file it changes. Defaulted for the harnesses that construct
     * this service without bots. Without it every bot reads as a person, so
     * the composition root must pass the access module's answer;
     * `core/__tests__/bot-check-wired.test.ts` checks that it does.
     */
    private readonly isBot: (email: string) => boolean = () => false,
  ) {
    // The type already requires it; this holds for a caller the compiler did
    // not see (plain JavaScript, a positional slip in a harness).
    if (!changeGate || typeof changeGate.assertMayChange !== 'function') {
      throw new Error('VersionControlService requires a read-before-write gate (IChangeReadGate)');
    }
    this.branchLifecycle = new WorkspaceMutex(LOCKS.branch, state.locks);
  }

  // ── Branches ──────────────────────────────────────────────────────────────

  /**
   * One-shot guard so the orphan-workspace sweep fires once per process,
   * not on every listBranches call. The sweep runs in the background
   * after the first list returns — failures are swallowed and logged.
   */
  private orphanSweepStarted = false;

  async listBranches(
    workspaceId: string,
    opts?: { freshFetch?: boolean; strictFetch?: boolean },
  ): Promise<Branch[]> {
    const branches = await this.git.listBranches(workspaceId, opts);
    if (!this.orphanSweepStarted) {
      this.orphanSweepStarted = true;
      // Fire-and-forget. The sweep is best-effort cleanup of dirs whose
      // branches no longer exist on origin; nothing else depends on it
      // completing inside the listBranches window.
      this.workspaceService
        .sweepOrphanedWorkspaces(branches.map((b) => b.name))
        .then(({ removed }) => {
          if (removed.length > 0) {
            log.info(`swept ${removed.length} orphaned workspace(s):`, { removed });
          }
        })
        .catch((err) => {
          log.warn('orphan workspace sweep failed:', { err });
        });
    }
    return branches;
  }

  async draftNameFor(workspaceId: string, name: string, user: AuthUser): Promise<string> {
    // A protected name stays as asked, so `createBranch` refuses it rather
    // than this turning the refusal into a draft nobody meant.
    // A draft is made in the repository of the workspace it is made from,
    // and its prefix goes on the name git knows it by.
    const ref = branchInRepositoryOf(branchForWorkspaceId(workspaceId), name);
    const bare = gitBranchOf(ref);
    if (bare.includes('/') || this.kb.isProtectedBranch(ref)) return ref;
    if (await this.mayDelete(workspaceId, ref, user)) return ref;
    return siblingBranchRef(ref, `${ownDraftPrefixFor(user)}${bare}`);
  }

  async createBranch(workspaceId: string, givenName: string, givenBase?: string): Promise<Branch> {
    // Locked, and made, under the reference of the branch in the workspace's repository.
    const within = branchForWorkspaceId(workspaceId);
    const name = branchInRepositoryOf(within, givenName);
    const fromBase = givenBase ? branchInRepositoryOf(within, givenBase) : undefined;
    // Under the branch's lifecycle lock, like `deleteBranch` and the
    // retirement of a clone the host deleted: creating a branch is the one
    // operation that can bring a "gone" branch back, and the retirement's
    // "still gone on origin?" check is only a guarantee if nothing can
    // recreate the branch between that check and the delete.
    return this.branchLifecycle.run(`branch:${name}`, async () => {
      // A draft branched from starts from its saves too: held in the
      // database, they become its commits first.
      await this.bundleDraft(fromBase ?? branchForWorkspaceId(workspaceId));
      return this.git.createBranch(workspaceId, name, fromBase);
    });
  }

  /**
   * Serialises everything that decides a branch's fate — opening a change
   * request from it, deleting it, retiring it after a merge — by branch
   * name. Without it, `retireMergedSourceBranch`'s check-then-delete could
   * interleave with `openChangeRequest`'s check-then-insert (which spans a
   * multi-second auto-merge and push) and delete a branch a request was
   * being opened from. Taken through the deployment's lock, so it holds
   * across server-workers; the key is the branch name.
   */
  private readonly branchLifecycle: WorkspaceMutex;

  /**
   * Hold the lifecycle lock of BOTH branches a change request names, so a
   * check-then-insert spanning them excludes either one being deleted.
   *
   * ATOMICALLY, via `runAll` — not `run(a, () => run(b, …))`. Taking the keys
   * one at a time leaves a gap between them in which a delete of the second
   * branch can start, pass its "is any open request using this?" check
   * (the row does not exist yet) and finish, so the request lands pointing at
   * a branch that was removed while it was being opened. That is the same
   * failure this PR is about, reintroduced one level down — and it would have
   * been a REGRESSION on the source branch, which the previous single-key
   * lock held for the whole sequence.
   *
   * Reserving the set in one step also removes the deadlock question that
   * sequential acquisition raises: two requests can be asked for in opposite
   * directions at once (`A -> B` and `B -> A`; the second is refused, and
   * pairs opened before that rule may still be open both ways), and nothing
   * is ever held while waiting for the other key.
   *
   * A PROTECTED branch's key is NOT reserved, at either end. No path in the
   * system can delete a protected branch (`git.deleteBranch` throws
   * `ProtectedBranchError` before any lock, `retireMergedSourceBranch`
   * returns early on one), so the key would exclude nothing. It would only
   * cost: nearly every request targets the protected default branch, and
   * every draft refreshes FROM it (`updateBranch`, the merge tool's sync),
   * so one shared key there would serialize every open on the hottest path for the
   * duration of a fetch + merge + push + diff. A protected SOURCE takes no
   * key for the same reason: `openChangeRequest` refuses protected sources
   * before locking, and a draft refreshing from the default branch is
   * exactly a protected source.
   */
  private runOnBranchPair<T>(
    source: string,
    target: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    // A PROTECTED branch's key is not reserved at EITHER end (see above):
    // nothing can delete one, so the key would exclude nothing and only
    // serialize every draft that refreshes from the default branch behind
    // every other. The same branch at both ends (a draft syncing its own
    // shared state) takes its one key.
    const keys = [...new Set([source, target].filter((b) => !this.kb.isProtectedBranch(b)).map((b) => `branch:${b}`))];
    return this.branchLifecycle.runAll(keys, fn);
  }

  /**
   * The open change requests that deleting `branch` would strand — every one
   * that NAMES it, at EITHER end.
   *
   * Both ends, not just the source. A change request is a proposal to move
   * commits FROM one branch INTO another and it needs both to exist: the
   * detail read resolves the target BEFORE the source, so a request whose
   * target has been deleted cannot be read, declined, or deleted either. It
   * is also the worse half to lose — a stranded source is closed by the boot
   * sweep, while a stranded target used to survive every restart, because
   * every guard here asked only "is this branch anybody's SOURCE?".
   *
   * That question is what let a merge retire a branch a second, still-open
   * request was pointing INTO: the pair `X -> B` (merged, B retired) and
   * `Y -> X` (open, now unusable forever).
   *
   * Returns the first such request's number and which end of it names the
   * branch, or null when the branch is free. The end matters to the caller's
   * error message: "withdraw your request" is only actionable when the asker
   * owns the request, and a request proposing INTO the branch is someone
   * else's.
   */
  private async openChangeRequestOn(
    branch: string,
  ): Promise<{ number: number; end: 'source' | 'target' } | null> {
    const [row] = await this.db
      .select({ number: changeRequests.number, sourceBranch: changeRequests.sourceBranch })
      .from(changeRequests)
      .where(
        and(
          or(
            eq(changeRequests.sourceBranch, branch),
            eq(changeRequests.targetBranch, branch),
          ),
          eq(changeRequests.state, 'open'),
        ),
      )
      .limit(1);
    if (!row) return null;
    return { number: row.number, end: row.sourceBranch === branch ? 'source' : 'target' };
  }

  async deleteBranch(
    workspaceId: string,
    name: string,
    user: AuthUser,
    opts?: { onlyIfNoRemote?: boolean; systemCleanup?: boolean },
  ): Promise<void> {
    return this.branchLifecycle.run(`branch:${name}`, async () => {
      // A branch backing an OPEN change request is load-bearing: deleting it
      // strands the request (and, in the propose flow's reset-on-reuse, would
      // let one tab wipe the branch another tab just proposed from). The
      // request has to be withdrawn or declined first. `systemCleanup` does
      // its own open-request check under this same lock, and the legacy
      // `onlyIfNoRemote` prune only fires when origin no longer has the ref.
      // A request that proposes nothing any more is closed first, and then
      // blocks nothing. Only for a caller the deletion would go ahead for: a
      // refused deletion changes nothing, a closed request included — so one
      // that fails after the close reopens what it closed.
      let closed: number[] = [];
      if (!opts?.systemCleanup && !opts?.onlyIfNoRemote) {
        let open = await this.openChangeRequestOn(name);
        if (open !== null && !this.kb.isProtectedBranch(name) && (await this.mayDelete(workspaceId, name, user))) {
          closed = await this.closeRequestsOnDelete(name, user.id, { workspaceId, fresh: false });
          open = await this.openChangeRequestOn(name);
        }
        if (open !== null) {
          await this.reopenAfterFailedDelete(closed, name, user.id);
          // Two different situations, two different actors. A request FROM
          // this branch is the deleter's own to withdraw; a request INTO it
          // belongs to someone else, and telling the branch owner to
          // "withdraw" it points them at a verb they cannot use.
          throw new VersionControlValidationError(
            open.end === 'source'
              ? `Branch "${name}" has an open change request (#${open.number}). ` +
                `Withdraw or decline it before deleting the branch.`
              : `Open change request #${open.number} proposes changes into "${name}". ` +
                `Its author can withdraw it, or an admin can decline it; ` +
                `after that the branch can be deleted.`,
          );
        }
      }
      try {
        await this.deleteBranchUnlocked(workspaceId, name, user, opts);
      } catch (err) {
        await this.reopenAfterFailedDelete(closed, name, user.id);
        throw err;
      }
    });
  }

  /** The deletion itself — callers must hold the branch-lifecycle lock. */
  private async deleteBranchUnlocked(
    workspaceId: string,
    name: string,
    user: AuthUser,
    opts?: { onlyIfNoRemote?: boolean; systemCleanup?: boolean; expectTip?: string },
  ): Promise<{ lastCommit: string | null }> {
    const { lastCommit } = await this.git.deleteBranch(workspaceId, name, user, opts);
    // One line per deletion, whoever asked: the commit is what a restore
    // starts from, and for a deletion made in the app or by the cleanup this
    // line is the only trace there is.
    // By id: log lines carry no email addresses.
    const actor = opts?.systemCleanup ? 'system' : user.id;
    log.info(`branch deleted by ${actor}: "${name}" at ${lastCommit ?? '(no commit)'}`);
    // Retire the deleted branch's own workspace clone, best-effort. A stale
    // clone left on disk would be silently REUSED if the branch name is ever
    // recreated (the workspace bootstrap short-circuits on an existing
    // `.git`), resurrecting the deleted branch's content under a fresh ref.
    try {
      const branchWorkspaceId = workspaceIdForBranch(name);
      if (await this.workspaceService.hasBootstrappedWorkspace(branchWorkspaceId)) {
        await this.workspaceService.deleteWorkspace(branchWorkspaceId);
      }
    } catch (err) {
      log.warn(`could not retire workspace clone of deleted branch "${name}":`, { err });
    }
    return { lastCommit };
  }

  /**
   * Every open change request naming `branch`, at either end — the preview's
   * list. `openChangeRequestOn` answers the first one, which is all a refusal
   * needs.
   */
  private async openChangeRequestsOn(
    branch: string,
  ): Promise<{ number: number; end: 'source' | 'target' }[]> {
    const rows = await this.db
      .select({ number: changeRequests.number, sourceBranch: changeRequests.sourceBranch })
      .from(changeRequests)
      .where(
        and(
          or(
            eq(changeRequests.sourceBranch, branch),
            eq(changeRequests.targetBranch, branch),
          ),
          eq(changeRequests.state, 'open'),
        ),
      );
    return rows.map((row) => ({
      number: row.number,
      end: row.sourceBranch === branch ? ('source' as const) : ('target' as const),
    }));
  }

  /**
   * Whether open change request `summary` proposes nothing at this moment:
   * its changes, recomputed now, are empty, and no save to its source branch
   * is still landing (a save under a held lock or queued for the commit
   * worker is on disk but not yet in the diff). Anything that cannot be
   * determined is a no — a request is never closed on a guess.
   *
   * `workspaceId` is the clone to compute in (any clone will do: the diff is
   * between origin's refs); absent, the source branch's own, as the app's
   * lazy close always did. `fresh` says that clone was just fetched, so the
   * refs are read as they are instead of fetched again per request.
   */
  private async proposesNothing(
    summary: { number: number; branch: string; base: string },
    opts: { workspaceId?: string; fresh?: boolean } = {},
  ): Promise<boolean> {
    try {
      // Opened to be read: the question is of published tips, and makes no checkout of a draft that has none.
      const wsId = opts.workspaceId ?? (await this.workspaceService.openForReading(summary.branch)).id;
      const paths = await this.git.changedPathsForPr(
        wsId,
        summary.base,
        summary.branch,
        opts.fresh ? { fetch: false } : {},
      );
      if (paths.length > 0) return false;
    } catch (err) {
      crLog.warn(`empty-check for change request #${summary.number} failed — leaving it open:`, { err });
      return false;
    }
    return !(await this.savesInFlight(workspaceIdForBranch(summary.branch)));
  }

  /**
   * Close open change request `number` if it proposes nothing right now
   * ({@link proposesNothing}), recorded as today's empty-close: closed state
   * and closing time, guarded on `state = 'open'` so a concurrent merge or
   * withdrawal wins. Writes the log line every such close owes. Does NOT
   * retire the source branch — the caller decides that, and a caller holding
   * that branch's lifecycle lock must not. Answers the request's target when
   * this call closed it, else null.
   */
  private async closeIfEmpty(
    number: number,
    // `actor` is a user id or `system`, never an address: it goes into a log line.
    opts: { reason: string; actor: string; workspaceId?: string; fresh?: boolean },
  ): Promise<{ base: string } | null> {
    const summary = await this.prs.getPr(number);
    if (!summary || summary.state !== 'open') return null;
    if (!(await this.proposesNothing(summary, opts))) return null;
    const closed = await this.closeOpenRequest(summary, `by ${opts.actor}: it proposes nothing (${opts.reason})`);
    return closed ? { base: summary.base } : null;
  }

  /**
   * The one write that closes an open change request without merging it:
   * closed state and closing time, guarded on `state = 'open'` so a
   * concurrent merge or withdrawal wins, then the cache, the event and the
   * log line every such close owes. `why` ends that line. Answers whether
   * this call closed it.
   */
  private async closeOpenRequest(
    summary: { number: number; branch: string; base: string },
    why: string,
  ): Promise<boolean> {
    const now = new Date();
    const updated = await this.db
      .update(changeRequests)
      .set({ state: 'closed', closedAt: now, updatedAt: now })
      .where(and(eq(changeRequests.number, summary.number), eq(changeRequests.state, 'open')))
      .returning({ id: changeRequests.id });
    if (updated.length === 0) return false;
    this.prs.invalidateDetailCache(summary.number);
    this.events?.emit({ kind: 'change-request-rejected', number: summary.number });
    crLog.info(`closed change request #${summary.number} ("${summary.branch}" into "${summary.base}") ${why}`);
    return true;
  }

  /**
   * The deletion's close move. A request FROM `branch` is withdrawn, whatever
   * it proposes: deleting a draft is how its change request is taken back, and
   * who may delete the branch (its author, or an Admin) is who may withdraw or
   * decline it. A request INTO `branch` is someone else's proposal and is
   * closed only when it proposes nothing. Best effort per request — one that
   * cannot be judged or closed stays open, and the open-request check after
   * this refuses on it. Never retires a branch: the caller holds `branch`'s
   * lifecycle lock, and the deletion itself removes it. Answers the numbers
   * it closed, so a deletion that then fails can reopen them
   * ({@link reopenAfterFailedDelete}).
   */
  private async closeRequestsOnDelete(
    branch: string,
    actor: string,
    // `withdraw` is the agent's delete. The app's own delete leaves a request
    // that proposes something open: its page has a Withdraw button for that.
    opts: { workspaceId?: string; fresh?: boolean; withdraw?: boolean },
  ): Promise<number[]> {
    const closed: number[] = [];
    for (const cr of await this.openChangeRequestsOn(branch)) {
      try {
        if (await this.closeIfEmpty(cr.number, { ...opts, actor, reason: `empty when "${branch}" was deleted` })) {
          closed.push(cr.number);
        } else if (opts.withdraw && cr.end === 'source') {
          const summary = await this.prs.getPr(cr.number);
          if (
            summary?.state === 'open' &&
            (await this.closeOpenRequest(summary, `by ${actor}: withdrawn when "${branch}" was deleted`))
          ) {
            closed.push(cr.number);
          }
        }
      } catch (err) {
        crLog.warn(`could not close change request #${cr.number} before deleting "${branch}":`, { err });
      }
    }
    return closed;
  }

  /**
   * Undo {@link closeRequestsOnDelete} for a deletion that failed after it: a
   * refused deletion changes nothing, and the requests it closed are open
   * again. Still under the branch's lifecycle lock, so nothing can have
   * merged, withdrawn or declined them in between; guarded on `closed` all
   * the same. Best effort: a request that cannot be reopened is logged.
   */
  private async reopenAfterFailedDelete(numbers: number[], branch: string, actor: string): Promise<void> {
    if (numbers.length === 0) return;
    try {
      const reopened = await this.db
        .update(changeRequests)
        .set({ state: 'open', closedAt: null, updatedAt: new Date() })
        .where(and(inArray(changeRequests.number, numbers), eq(changeRequests.state, 'closed')))
        .returning({ number: changeRequests.number });
      for (const { number } of reopened) {
        this.prs.invalidateDetailCache(number);
        crLog.info(`reopened change request #${number} for ${actor}: deleting "${branch}" failed after it was closed`);
        // The close told every tab the request was gone; announce it back,
        // as an open does, so none keeps leaving it out.
        const summary = await this.prs.getPr(number).catch(() => null);
        if (summary) {
          this.events?.emit({
            kind: 'change-request-opened',
            number,
            source: summary.branch,
            target: summary.base,
            authorIdHash: summary.authorId ?? null,
          });
        }
      }
    } catch (err) {
      crLog.warn(`could not reopen change requests ${numbers.map((n) => `#${n}`).join(', ')} after deleting "${branch}" failed:`, { err });
    }
  }

  /** The author-or-Admin rule, as a yes/no; a rule that cannot be read is a no. */
  private async mayDelete(workspaceId: string, name: string, user: AuthUser): Promise<boolean> {
    try {
      return await this.git.mayDeleteBranch(workspaceId, name, user);
    } catch {
      return false;
    }
  }

  /**
   * The refusal for an open request that still proposes something: names it,
   * links to it, and says who can act — its author withdraws it, an Admin can
   * decline it.
   */
  private openRequestRefusal(
    branch: string,
    cr: { number: number; end: 'source' | 'target'; url: string },
    visible = true,
  ): BranchDeleteBlockedError {
    // One the caller may not see is not named, linked or placed at an end:
    // `get_change_request` answers it as not found, and so does this.
    if (!visible) {
      return new BranchDeleteBlockedError(
        'open-change-request',
        branch,
        `An open change request you cannot see still proposes changes from or into "${branch}". ` +
          `An Admin can decline it in the app; then the branch can be deleted.`,
      );
    }
    return new BranchDeleteBlockedError(
      'open-change-request',
      branch,
      `Change request #${cr.number} (${cr.url}) is open ${cr.end === 'source' ? 'from' : 'into'} "${branch}" and still ` +
        `proposes changes. ` +
        // One FROM the branch is withdrawn by the deletion, so it is named here
        // only when that withdrawal did not go through.
        (cr.end === 'source'
          ? `It could not be withdrawn just now: try again, or an Admin can decline it in the app; `
          : `Its author withdraws it by deleting its own source branch, or an Admin can decline it in the app; `) +
        `then the branch can be deleted.`,
      { number: cr.number, url: cr.url },
    );
  }

  /**
   * The default branch's workspace, freshly fetched — where an agent's
   * deletion and the leftover cleanup both decide and act. Never the
   * branch's own checkout (which git refuses to delete from), and always
   * after a strict, forced fetch: the refs are about to authorize a
   * deletion, and a fetch that failed proves nothing about them.
   */
  private async freshDefaultWorkspace(ofBranch: string): Promise<string> {
    const ws = await this.workspaceService.getOrCreateForBranch(this.defaultBranchFor(ofBranch));
    await this.workspaceService.ensureRemotesFetched(ws.id, { strict: true, force: true });
    return ws.id;
  }

  /**
   * The default branch of the repository `branch` is in: what a branch there
   * is compared with, forked from and proposed into. A branch of a repository
   * the deployment does not have does not exist.
   */
  private defaultBranchFor(branch: string): string {
    if (repositoryKeyOfBranch(branch) === PRIMARY_REPOSITORY_KEY) return this.kb.defaultBranch;
    const own = this.kb.defaultBranchOf(branch);
    if (!own) throw new BranchNotFoundError(branch);
    return own;
  }

  /**
   * A change is proposed, and merged, inside one repository: two branches of
   * different repositories share no history to merge. A change that spans two
   * repositories is two change requests, one in each.
   *
   * Answers the two as branches of one repository. A name given bare beside a
   * branch of another repository is a branch of that repository, as it is
   * when a branch is made: a person or an agent names the target `main`, not
   * the reference. Two names that each say a different repository are refused.
   */
  private inOneRepository(sourceBranch: string, targetBranch: string): [source: string, target: string] {
    const source = repositoryKeyOfBranch(sourceBranch);
    const target = repositoryKeyOfBranch(targetBranch);
    if (source === target) return [sourceBranch, targetBranch];
    if (target === PRIMARY_REPOSITORY_KEY) return [sourceBranch, branchRefFor(source, targetBranch)];
    if (source === PRIMARY_REPOSITORY_KEY) return [branchRefFor(target, sourceBranch), targetBranch];
    throw new VersionControlValidationError(
      `"${sourceBranch}" and "${targetBranch}" are in different repositories. A change across two repositories is two change requests, one in each.`,
      { kind: 'cross-repository', sourceBranch, targetBranch },
    );
  }

  /**
   * {@link freshDefaultWorkspace} for a sweep over branches of any
   * repository: each repository's is fetched once, on the first branch of it
   * the sweep meets. Null for a repository that could not be fetched (said
   * once, with `skipped`), so the sweep leaves its branches for the next run.
   */
  private freshDefaultWorkspaces(skipped: string): (branch: string) => Promise<string | null> {
    const fetched = new Map<string, Promise<string | null>>();
    return (branch) => {
      const key = repositoryKeyOfBranch(branch);
      let wsId = fetched.get(key);
      if (!wsId) {
        wsId = this.freshDefaultWorkspace(branch).catch((err: unknown) => {
          log.warn(`${skipped}: could not fetch the shared repository:`, { err });
          return null;
        });
        fetched.set(key, wsId);
      }
      return wsId;
    };
  }

  async deleteBranchChecked(
    user: AuthUser,
    name: string,
    opts: { dryRun?: boolean; discardUnmerged?: boolean; maySee?: (number: number) => Promise<boolean> } = {},
  ): Promise<DeleteBranchPreview | DeleteBranchResult> {
    assertValidBranchName(name);
    // Saves held in the database become commits first, so what is deleted is
    // all of it. A preview changes nothing, so it commits nothing: it judges
    // the draft's commits as they stand.
    if (!opts.dryRun) await this.bundleDraft(name);
    // The caller's view of a request, as `get_change_request` gives it: one
    // they may not see is never named, linked or judged in an answer. Absent,
    // every request is visible. A verdict that fails is a no.
    const maySee = async (number: number): Promise<boolean> =>
      opts.maySee ? opts.maySee(number).catch(() => false) : true;
    // Under the lock `deleteBranch`, `createBranch` and `openChangeRequest`
    // take, so nothing this answer depends on — a request being opened, the
    // branch being recreated — can change between the checks and the delete.
    // A preview takes it too: it is short, and it then answers a settled state.
    return this.branchLifecycle.run(`branch:${name}`, async () => {
      const isProtected = this.kb.isProtectedBranch(name);
      if (isProtected && !opts.dryRun) throw new ProtectedBranchError(name, 'deleting a protected branch');

      let wsId: string;
      try {
        wsId = await this.freshDefaultWorkspace(name);
      } catch (err) {
        if (err instanceof BranchNotFoundError) throw err;
        log.warn(`delete_branch "${name}": could not fetch the shared repository — deleting nothing:`, { err });
        throw new BranchDeleteBlockedError(
          'state-unconfirmed',
          name,
          `Could not reach the shared repository to confirm the current state of "${name}", so nothing was deleted. Try again shortly.`,
        );
      }

      const state = await this.git.branchState(wsId, name, this.defaultBranchFor(name));
      if (!state.exists) {
        if (!opts.dryRun) throw new BranchNotFoundError(name);
        return {
          kind: 'preview',
          branch: name,
          exists: false,
          canDelete: false,
          refusals: [new BranchNotFoundError(name).message],
          unmergedCommits: 0,
          openChangeRequests: [],
          lastCommit: null,
        };
      }

      // Every refusal, in the order a deletion meets them. The preview lists
      // them all; a deletion throws the first.
      const refusals: Error[] = [];
      if (isProtected) refusals.push(new ProtectedBranchError(name, 'deleting a protected branch'));
      if (!(await this.git.mayDeleteBranch(wsId, name, user))) refusals.push(new BranchAuthorshipError(name));
      // Every open request at either end, each judged now: one that proposes
      // nothing is closed by the deletion and blocks nothing; one that still
      // proposes something — or whose changes cannot be determined — blocks.
      // A request the caller may not see is not part of a preview at all —
      // not listed, not judged, not weighed in `canDelete` — so the preview
      // reads the same whether one exists, and whether it is empty. A
      // deletion still closes it or is refused on it like any other, without
      // naming it: the rules above are the deletion's, not the caller's view.
      const open: (DeleteBranchPreview['openChangeRequests'][number] & { visible: boolean })[] = [];
      for (const cr of await this.openChangeRequestsOn(name)) {
        const visible = await maySee(cr.number);
        if (!visible && opts.dryRun) continue;
        const summary = await this.prs.getPr(cr.number).catch(() => null);
        const empty = summary ? await this.proposesNothing(summary, { workspaceId: wsId, fresh: true }) : false;
        open.push({
          ...cr,
          url: summary?.url ?? `/change-requests/${cr.number}`,
          proposesNothing: empty,
          // Only a request that could be read can be withdrawn: the deletion
          // closes it from that reading, so one it cannot read still blocks.
          withdrawn: !empty && cr.end === 'source' && summary !== null,
          visible,
        });
      }
      // A request FROM the branch does not block: the deletion withdraws it.
      const blocking = open.find((cr) => !cr.proposesNothing && !cr.withdrawn);
      if (blocking) refusals.push(this.openRequestRefusal(name, blocking, blocking.visible));
      // Not coverable by `discardUnmerged`: these are a person's saves on
      // their way into the branch, not work already on it.
      if (await this.savesInFlight(workspaceIdForBranch(name))) {
        refusals.push(this.savesLandingRefusal(name));
      }
      if (state.unmergedCommits > 0 && !opts.discardUnmerged) {
        const n = state.unmergedCommits;
        refusals.push(
          new BranchDeleteBlockedError(
            'unmerged-commits',
            name,
            `"${name}" holds ${n} commit${n === 1 ? '' : 's'} that ${n === 1 ? 'is' : 'are'} not on ${gitBranchOf(this.defaultBranchFor(name))}; ` +
              `deleting it would lose ${n === 1 ? 'it' : 'them'}. Pass discardUnmerged: true to delete it anyway.`,
            { unmergedCommits: n },
          ),
        );
      }

      if (opts.dryRun) {
        return {
          kind: 'preview',
          branch: name,
          exists: true,
          canDelete: refusals.length === 0,
          refusals: refusals.map((r) => r.message),
          unmergedCommits: state.unmergedCommits,
          openChangeRequests: open.map(({ number, end, url, proposesNothing, withdrawn }) => ({
            number,
            end,
            url,
            proposesNothing,
            withdrawn,
          })),
          lastCommit: state.lastCommit,
        };
      }
      // A refused deletion changes nothing: no request is closed either.
      if (refusals[0]) throw refusals[0];

      // The saves check above is a snapshot; a save could take its file lock
      // since. With no lock grantable on the branch, it is made again and
      // nothing can start landing between it and the deletion.
      let closedChangeRequests: number[] = [];
      const { lastCommit } = await this.fileLocks.whileNoneAcquired(name, async () => {
        if (await this.savesInFlight(workspaceIdForBranch(name))) throw this.savesLandingRefusal(name);
        // Every open request proposes nothing: close them, each re-judged at
        // the moment of closing — the last step before the deletion, so no
        // later check can refuse after it. Nothing here takes this branch's
        // lifecycle lock, so a request whose source IS this branch cannot make
        // the deletion wait on itself. Should the deletion still fail (the
        // leased push below), the requests closed here are reopened.
        const closed = await this.closeRequestsOnDelete(name, user.id, { workspaceId: wsId, fresh: true, withdraw: true });
        try {
          const still = (await this.openChangeRequestsOn(name))[0];
          if (still) {
            const summary = await this.prs.getPr(still.number).catch(() => null);
            throw this.openRequestRefusal(
              name,
              { ...still, url: summary?.url ?? `/change-requests/${still.number}` },
              await maySee(still.number),
            );
          }
          // Leased on the tip the checks above were made against, so a commit
          // pushed since is refused by the host instead of deleted unseen.
          const deleted = await this.deleteBranchUnlocked(wsId, name, user, {
            ...(state.lastCommit ? { expectTip: state.lastCommit } : {}),
          });
          closedChangeRequests = closed;
          return deleted;
        } catch (err) {
          await this.reopenAfterFailedDelete(closed, name, user.id);
          throw err;
        }
      });
      return {
        kind: 'deleted',
        branch: name,
        lastCommit: lastCommit ?? state.lastCommit ?? '',
        discardedCommits: state.unmergedCommits,
        closedChangeRequests,
      };
    });
  }

  // No `switchBranch` here on purpose. Under the per-branch workspace model,
  // switching branches is a frontend navigation that triggers a workspace
  // bootstrap (cloning the new branch into its own dir). The backend no
  // longer exposes a "checkout this branch on the source workspace's clone"
  // operation, which was the only place the legacy DirtyWorkingTreeError
  // could surface as a user-facing 409.

  // `forkCurrentToDraft` removed (see IVersionControlService): per-branch workspaces
  // make the dirty-tree-carry-along escape hatch impossible by construction.

  branchStatus(workspaceId: string): Promise<BranchWorkspaceStatus> {
    return this.git.status(workspaceId);
  }

  branchCounts(workspaceId: string): Promise<BranchCounts> {
    return this.git.branchCounts(workspaceId);
  }

  // `discardWorkingChanges` removed: under save=share there's nothing dirty
  // to discard.

  async shareCurrentBranch(workspaceId: string, user: AuthUser): Promise<void> {
    await this.pushWithRecovery(workspaceId, branchForWorkspaceId(workspaceId), '(share)', user);
  }

  refreshRemotes(workspaceId: string): Promise<void> {
    return this.git.fetch(workspaceId);
  }

  /**
   * `git pull` on a workspace, plus the one announcement a pull owes the rest
   * of the process.
   *
   * A pull rewrites a working tree without going through the write routes or
   * the commit pipeline, so it emits neither of the signals those produce —
   * and the catalogs that scan the DEFAULT branch's tree (skills, tool
   * manuals, the plugin index) are keyed to exactly that tree. Every path that
   * pulls the default workspace therefore has to say so, or those catalogs
   * keep serving the pre-pull scan for the rest of their TTL: a merge landing
   * an approved skill, the recovery ladder after a non-fast-forward push, and
   * a user's update-from-remote alike. Routing every pull through here makes
   * that ONE mechanism — "the default branch's tree changed" — instead of a
   * separate special case per event. (The remote sync, `syncWorkspaceFromRemote`,
   * pulls directly: it owes the same announcement to every branch and per
   * file, and makes it from the same `treeChanged` verdict.)
   *
   * Announced only after the pull RESOLVES, and only when it CHANGED the
   * tree's content: a pull that threw left the tree as it was, and so did an
   * "already up to date" pull or one that landed only content-identical
   * commits — dropping every catalog and making every attached browser
   * refetch its file tree for a change that did not happen buys a re-scan
   * and nothing else. The pull itself reports the change, since it is the
   * only code that can observe it under the workspace mutex.
   */
  private async pullWorkspace(
    workspaceId: string,
    opts: { preserveMerges?: boolean } = {},
  ): Promise<boolean> {
    return this.pullWorkspaceVia(() => this.git.pull(workspaceId, opts), workspaceId);
  }

  /**
   * `pullWorkspace` over the pull it is given: the workspace's own
   * (`git.pull`, which takes the workspace's reservation) or one a caller
   * already holding that reservation hands in (a merge's publish). The
   * announcement is the same either way.
   */
  private async pullWorkspaceVia(pull: () => Promise<{ treeChanged: boolean }>, workspaceId: string): Promise<boolean> {
    const { treeChanged } = await pull();
    // The default branch of its own repository: the one every reader of that repository has open.
    const branch = branchForWorkspaceId(workspaceId);
    if (treeChanged && this.kb.isDefaultBranch(branch)) {
      this.events?.emit({ kind: 'fs-tree-changed', workspaceId, branch });
      return true;
    }
    return false;
  }

  async updateFromRemote(workspaceId: string, user?: AuthUser): Promise<void> {
    try {
      await this.pullWorkspace(workspaceId);
    } catch (err) {
      if (err instanceof PullRebaseConflictError) {
        await this.queuePullConflictRecovery(workspaceId, err, user);
      }
      throw err;
    }
  }

  async retireRemoteGoneClone(workspaceId: string): Promise<boolean> {
    const branch = branchForWorkspaceId(workspaceId);
    const id = workspaceIdForBranch(branch);
    // The lock `createBranch` and `deleteBranch` take: no Hexis operation can
    // bring this branch back into being while the clone is examined and
    // removed. The sync's own hold on the clone ended when its outcome was
    // returned, so the branch is asked about AGAIN here rather than trusted
    // from then — a recreate that landed in between keeps its clone. A clone
    // being bootstrapped right now is left alone too: it can only be cloning
    // a branch that exists, so the retirement is already moot. What remains
    // is a recreate pushed from OUTSIDE Hexis in the milliseconds between the
    // origin check and the delete, with a bootstrap starting in that same
    // window; the next sync of that branch clones it fresh.
    return this.branchLifecycle.run(`branch:${branch}`, async () => {
      if (!(await this.workspaceService.hasBootstrappedWorkspace(id))) return false;
      if (this.workspaceService.isBootstrapInFlight(branch)) return false;
      if (await this.git.remoteBranchExists(branch, branch)) return false;
      await this.workspaceService.deleteWorkspace(id);
      // Whatever a sync still owed that clone is owed to nothing now.
      this.owedAnnouncements.delete(id);
      return true;
    });
  }

  /**
   * Cap on per-path `file-changed` events one sync or one merge announces for a branch.
   * Past it the tree event alone carries the news — a bulk import that
   * rewrote hundreds of files would otherwise fan hundreds of events out to
   * every open browser to say what one refresh says.
   */
  private static readonly SYNC_FILE_EVENT_CAP = 200;

  /**
   * Announcements a sync still OWES, per workspace: a pull landed but the
   * events for it could not be sent. The pull is not redone on retry — HEAD
   * has not moved since — so the announcement cannot be re-derived from sha
   * movement; it is remembered here and delivered by the next sync of that
   * workspace, merged with whatever that sync finds.
   */
  private readonly owedAnnouncements = new Map<string, { after: string; changedPaths: string[] }>();

  /**
   * Head moves whose approval carry a change request is still OWED, per
   * request number, oldest first.
   *
   * The server moves a draft's head itself in two places: an update from the
   * target, and the roles.yaml restore Apply makes. Each time, the approvals
   * on the files that commit left alone are copied onto the new head
   * (`carryApprovalsAcross`). When that copy fails, the approvals stay on the
   * old head and read as out of date, and nothing later would repair them:
   * the head has already moved, so no later call sees a move to carry across.
   * The move is remembered here and replayed by the next read of the request.
   *
   * While a request owes one, every later move of its head is appended too,
   * carried or not: a replay of A to B lands rows on B, and they still have
   * to travel B to C. The carry is idempotent, so replaying one that already
   * succeeded writes nothing.
   *
   * In memory, like `owedAnnouncements`: a restart forgets what is owed, and
   * the approvals concerned then need giving again.
   */
  private readonly owedApprovalCarries = new Map<
    number,
    Array<{ workspaceId: string; from: string; to: string }>
  >();
  /** One replay per request at a time: two reads at once must not both splice the list. */
  private readonly settlingApprovalCarries = new Map<number, Promise<void>>();
  /** Past this many owed moves a request's list is dropped: it is not coming back. */
  private static readonly OWED_APPROVAL_CARRY_CAP = 20;

  /**
   * Carry the approvals of change request `number` across a commit the SERVER
   * put on its draft: every file whose bytes are the same at `from` and `to`
   * keeps its approval, decided by git's own diff between the two heads.
   *
   * Answers the paths that differ and how many approval rows were written,
   * or `null` when the diff or the copy failed. A failure is never thrown:
   * the commit is already published and the caller's work must go on. It is
   * logged, and the move is remembered in `owedApprovalCarries` so the next
   * read of the request tries again.
   */
  private async carryApprovalsAcross(
    number: number,
    workspaceId: string,
    from: string,
    to: string,
    when: string,
  ): Promise<{ changedPaths: string[]; carried: number } | null> {
    let outcome: { changedPaths: string[]; carried: number } | null = null;
    try {
      const changedPaths = await this.git.pathsChangedBetween(workspaceId, from, to);
      const carried = await this.changeRequestReview.carryApprovalsForward(number, from, to, changedPaths);
      outcome = { changedPaths, carried };
    } catch (err) {
      log.warn(
        `could not carry approvals forward on change request #${number} ${when}; the next read of the request tries again`,
        { err },
      );
    }
    // The map is read HERE, after the awaits above and with none below: two
    // carries of one request failing at once then append to one list, where a
    // list looked up before the awaits would be two lists and the second
    // `set` would drop the first one's move.
    if (outcome === null || this.owedApprovalCarries.has(number)) {
      const list = this.owedApprovalCarries.get(number) ?? [];
      if (!list.some((move) => move.from === from && move.to === to)) list.push({ workspaceId, from, to });
      if (list.length > VersionControlService.OWED_APPROVAL_CARRY_CAP) {
        log.warn(
          `change request #${number} owes more than ${VersionControlService.OWED_APPROVAL_CARRY_CAP} approval carries; giving up on them`,
        );
        this.owedApprovalCarries.delete(number);
      } else {
        this.owedApprovalCarries.set(number, list);
      }
    }
    return outcome;
  }

  /**
   * Replay the approval carries change request `number` is owed, oldest
   * first, stopping at the first that fails. Never throws: this runs in front
   * of a read, and a read must not fail because of bookkeeping.
   */
  private settleOwedApprovalCarries(number: number): Promise<void> {
    const running = this.settlingApprovalCarries.get(number);
    if (running) return running;
    const run = (async () => {
      const owed = this.owedApprovalCarries.get(number);
      if (!owed) return;
      let settled = 0;
      try {
        // By index, and re-reading the length: a move appended while this
        // runs is replayed by this same pass.
        for (let i = 0; i < owed.length; i++) {
          const move = owed[i]!;
          const changedPaths = await this.git.pathsChangedBetween(move.workspaceId, move.from, move.to);
          await this.changeRequestReview.carryApprovalsForward(number, move.from, move.to, changedPaths);
          settled++;
        }
      } catch (err) {
        log.warn(`change request #${number} is still owed an approval carry; the next read tries again`, { err });
      }
      if (settled === 0) return;
      owed.splice(0, settled);
      if (owed.length === 0 && this.owedApprovalCarries.get(number) === owed) {
        this.owedApprovalCarries.delete(number);
      }
      this.prs.invalidateDetailCache(number);
      log.info(`settled ${settled} owed approval carr${settled === 1 ? 'y' : 'ies'} on change request #${number}`);
    })().finally(() => {
      this.settlingApprovalCarries.delete(number);
    });
    this.settlingApprovalCarries.set(number, run);
    return run;
  }

  /**
   * The latest RUNNING apply attempt per change-request number (see
   * `beginApplyAttempt`). Entries leave when their attempt ends, so the map
   * holds only attempts in flight, never every number anyone ever posted.
   */
  private readonly applyAttempts = new Map<number, number>();
  /** Process-wide attempt counter: a token is never reissued, even after its entry leaves. */
  private applyAttemptSeq = 0;

  async syncWorkspaceFromRemote(workspaceId: string): Promise<BranchSyncOutcome> {
    const branch = branchForWorkspaceId(workspaceId);
    const id = workspaceIdForBranch(branch);
    // Two spellings of one workspace id are in circulation — the encoded
    // directory name (`ali%2Fx`, what the clone listing yields) and the
    // Express-decoded form (`ali/x`, what every HTTP route hands the git
    // layer) — and the git layer's mutex keys on the raw string. Speaking the
    // routes' spelling to git is what puts a webhook's rebase in the same
    // queue as the author's concurrent save on a slashed branch; the event
    // bus gets the encoded form, which every SSE consumer canonicalises.
    const gitId = branch;
    // Every failure below is an OUTCOME, never a throw: the caller runs this
    // over many clones, and one broken clone must not abort the others.
    let pulled: RemoteSyncPullResult;
    try {
      pulled = await this.git.syncFromRemote(gitId);
    } catch (err) {
      if (err instanceof RemoteBranchGoneError) {
        // Not a failure: the host deleted the branch, so there is nothing to
        // sync and the caller retires the stale clone. No banner — nobody is
        // editing a branch that no longer exists. An announcement still owed
        // for that clone dies with it: a branch recreated under the same name
        // is a different tree, and replaying the old paths against it would
        // announce changes that never happened there.
        this.owedAnnouncements.delete(id);
        syncLog.info(`branch "${branch}" no longer exists on the host`);
        return { branch, outcome: 'remote-gone' };
      }
      if (err instanceof PullRebaseConflictError) {
        // Same path as `updateFromRemote`: the rebase was aborted inside
        // the pull (the clone is exactly what it was) and the divergence goes
        // to the retry → recovery-agent → escalate ladder, attributed to the
        // recovery bot since no person triggered this. It is still reported
        // as a conflict because it is not resolved at request time — the
        // caller's retry, or the ladder, settles it; the banner clears on the
        // next clean pull or push.
        await this.queuePullConflictRecovery(gitId, err);
        const message = syncConflictMessage(branch, err.conflictedPaths);
        syncLog.warn(message);
        this.noteGitSyncFailed(gitId, branch, err, { paths: err.conflictedPaths, message });
        return { branch, outcome: 'conflict', conflictedPaths: err.conflictedPaths, error: message };
      }
      const message = sanitizeError(err);
      syncLog.warn(`pull failed for branch "${branch}": ${message}`);
      this.noteGitSyncFailed(gitId, branch, err, undefined, 'pull');
      return { branch, outcome: 'error', error: message };
    }
    // A clean pull is proof origin is reachable and this clone rebases onto
    // it — the condition a `git-sync-failed` banner on this branch was
    // waiting for, whether a sync or a push raised it.
    this.noteGitSyncOk(gitId, branch);
    const { before, after, treeChanged, changedPaths } = pulled;
    // What this branch reports about ITS clone is decided by the pull alone:
    // `updated` when HEAD moved, `up-to-date` otherwise.
    const outcome: BranchSyncOutcome =
      after === null || after === before
        ? { branch, outcome: 'up-to-date', to: after ?? '' }
        : { branch, outcome: 'updated', from: before, to: after };
    // What it ANNOUNCES is what has changed since the last announcement that
    // was actually delivered: this pull's content change, if any, plus one an
    // earlier sync landed but could not send. The announcement keys on the
    // pull's verdict about CONTENT — commits that left the tree identical are
    // nothing for a browser to refetch or a catalog to drop.
    const owed = this.owedAnnouncements.get(id);
    if (!treeChanged && !owed) return outcome;
    const announce = {
      after: after ?? owed?.after ?? '',
      changedPaths: [...new Set([...(owed?.changedPaths ?? []), ...changedPaths])],
    };
    try {
      // Announce the new tree. The tree event alone already refreshes every
      // open file explorer and, on the default branch, drops the skill / tool /
      // plugin catalogues (`catalog-cache-invalidation.ts`); the CR list
      // caches the touched paths it resolved against the old tree, so drop
      // that too.
      this.prs.invalidateListCache();
      this.events?.emit({ kind: 'fs-tree-changed', workspaceId: id, branch });
      // Per-file events so an open tab on a file the host rewrote refetches
      // instead of showing stale bytes until its next tree refresh. The paths
      // were observed under the same hold as the pull, so they are exactly
      // this sync's — never a save that landed alongside. Capped: a bulk
      // import would otherwise fan hundreds of events out to say what one
      // refresh says.
      this.announcePaths(id, branch, announce.changedPaths, announce.after, { id: 'system', name: 'Git sync' });
    } catch (err) {
      // The pull landed, so origin is fine and no banner is raised — but the
      // caller must hear that this branch's announcement did not happen, and
      // the announcement stays owed: the retry the error invites will not
      // move HEAD again, so it must find the debt here rather than in the shas.
      this.owedAnnouncements.set(id, announce);
      const message = sanitizeError(err);
      syncLog.warn(`pulled "${branch}" but could not announce it: ${message}`);
      return { branch, outcome: 'error', error: message };
    }
    this.owedAnnouncements.delete(id);
    return outcome;
  }

  /**
   * A pull hit a rebase conflict — the workspace carries local commits that
   * conflict with origin, a state that never resolves on its own (every
   * retry pull re-hits it, and the local commits are saved-but-unshared
   * content violating save=share). Queue ONE pending-commits row for it so
   * the worker's existing retry → recovery-agent → escalate ladder takes
   * over in the background.
   *
   * `enqueueIfAbsent` (not `enqueue`): sync attempts can fire repeatedly
   * (every branch focus / merge), and a fresh `enqueue` would reset the
   * existing row's retry counters each time — starving the ladder so the
   * recovery agent never spawns. It also refuses to resurrect a
   * `needs_attention` row: once the ladder has escalated to a human, more
   * agent runs on the same divergence are just a loop.
   *
   * One row, smallest conflicted path as the representative: the recovery
   * agent's job is "bring the BRANCH into a pushable state", so one ladder
   * per divergence — not one per conflicted file, which would multiply
   * agent runs for a single underlying conflict. Sorted so the choice is
   * stable across retries regardless of how the caller ordered the paths —
   * a shifting representative would slip past `enqueueIfAbsent`'s
   * per-(workspace, branch, path) dedup and start a second ladder.
   *
   * Best-effort by design — the caller is already surfacing the conflict
   * error; a queue hiccup must not mask it.
   */
  private async queuePullConflictRecovery(
    workspaceId: string,
    err: PullRebaseConflictError,
    user?: AuthUser,
  ): Promise<void> {
    try {
      const queued = await this.pendingCommits.enqueueIfAbsent({
        workspaceId,
        branch: err.branch,
        path: [...err.conflictedPaths].sort()[0],
        authorEmail: user?.email ?? RECOVERY_BOT_EMAIL,
        authorName: user?.name ?? RECOVERY_BOT_NAME,
        madeBy: user?.madeBy,
      });
      if (queued) {
        log.warn(
          `pull conflict on ws=${workspaceId} branch=${err.branch} (${err.conflictedPaths.join(', ')}) — queued background recovery`,
        );
      }
    } catch (queueErr) {
      log.error(`failed to queue pull-conflict recovery for ws=${workspaceId}:`, { err: queueErr });
    }
  }

  resetToRemote(workspaceId: string, branch: string): Promise<void> {
    return this.git.resetToRemote(workspaceId, branch);
  }

  resolveForkBase(workspaceId: string, branch: string): Promise<string | null> {
    return this.git.resolveForkBase(workspaceId, branch);
  }

  countCommitsAhead(workspaceId: string, branch: string, baseBranch: string): Promise<number> {
    return this.git.countCommitsAhead(workspaceId, branch, baseBranch);
  }

  /**
   * The files written and not in a commit yet: a checkout's, waiting in its
   * working tree, and, for a draft with no checkout, its saves held in the
   * database until their bundle.
   */
  async listPendingChangePaths(workspaceId: string): Promise<string[]> {
    const [waiting, saved] = await Promise.all([
      this.git.pendingChanges(workspaceId),
      this.draftSaves?.savedPaths?.(workspaceId) ?? [],
    ]);
    return saved.length === 0 ? waiting : [...new Set([...waiting, ...saved])];
  }

  // `listWorkingChanges` + `diffFileInWorking` removed: working-tree dirty
  // state isn't a meaningful surface under save=share.

  // ── Changes ───────────────────────────────────────────────────────────────

  commitChange(workspaceId: string, user: AuthUser, input: ChangeInput): Promise<Change> {
    return this.git.commit(workspaceId, user, input);
  }

  /**
   * Atomic multi-file commit + push — commits whatever the caller has already
   * written to the working tree as ONE change attributed to `user`, then pushes
   * so collaborators on the branch see it (same commit-then-push shape as the
   * autosave path). Returns null if the tree is clean (no-op). Behind the bulk
   * node-upload flow and the role-rename rewrite (via `LockingFilesystem`) — both
   * write their files first, then call this. Does NOT write content itself; the
   * caller owns the disk write (and any content validation).
   */
  async commitChanges(
    workspaceId: string,
    user: AuthUser,
    summary: string,
    onlyPaths?: string[],
    /**
     * `push: 'queued'`: the commit is made now and its push is left to the
     * commit queue's worker, as a single file's save is. The caller is
     * answered once the commit exists here; a push the host refuses raises
     * the sync banner from the worker. Needs `onlyPaths` (the queue's row
     * names one of them).
     */
    opts?: { push?: 'queued' },
  ): Promise<Change | null> {
    // A draft with no checkout holds the caller's writes as saves, each its
    // author's: they are made its commits now, by the bundler, and published
    // by it. There is no working tree to commit from, and none is made for
    // it. (The bundle names its own commit, `Update <path>`: `summary` is a
    // checkout's.)
    if (await this.writesToStore(workspaceId)) {
      await this.bundleDraft(branchForWorkspaceId(workspaceId));
      return null;
    }
    const change = await this.git.commitChanges(workspaceId, user, summary, onlyPaths);
    // Same recovery as the per-file queue: a bare push here could strand the
    // just-made local commit (committed but never shared — breaking save=share)
    // on any non-fast-forward race. Pull-rebase + retry recovers the common
    // case; a genuine failure still throws the typed agent-handoff error, with
    // the commit intact for the recovery flow — exactly like `runPendingCommit`.
    // Workspace id IS the encoded branch name (see workspace.service.ts).
    if (!change) return change;
    const carrier = opts?.push === 'queued' ? [...(onlyPaths ?? [])].sort()[0] : undefined;
    if (carrier !== undefined) {
      // One row carries the push: its own commit finds the path clean, sees
      // the branch ahead of the remote, and pushes (`runPendingCommit`), with
      // the queue's retries behind it. A queue that cannot take the row leaves
      // the commit unshared with nothing to retry it, so the push is made here.
      try {
        await this.pendingCommits.enqueue({
          workspaceId,
          branch: decodeURIComponent(workspaceId),
          path: carrier,
          authorEmail: user.email,
          authorName: user.name,
          ...(user.madeBy ? { madeBy: user.madeBy } : {}),
        });
        return change;
      } catch (err) {
        log.warn(`could not queue the push of a batch on workspace=${workspaceId}; pushing now:`, { err });
      }
    }
    await this.pushWithRecovery(workspaceId, decodeURIComponent(workspaceId), '(batch)', user);
    return change;
  }

  listChangesForFile(workspaceId: string, path: string, limit?: number): Promise<Change[]> {
    return this.git.logForFile(workspaceId, path, limit);
  }

  compareFile(
    workspaceId: string,
    path: string,
    fromBranch: string,
    toBranch: string,
    authorize: (sides: { from: string[]; to: string[] }) => Promise<void>,
  ): Promise<{ diff: string; from: string; to: string }> {
    return this.git.diffFileBetweenBranches(workspaceId, path, fromBranch, toBranch, authorize);
  }

  fileAtForkPoint(
    workspaceId: string,
    baseBranch: string,
    sha: string,
    path: string,
  ): Promise<string | null> {
    return this.git.readFileAtForkPoint(workspaceId, baseBranch, sha, path);
  }

  changeRequestForkPoint(
    workspaceId: string,
    baseBranch: string,
    headBranch: string,
  ): Promise<string | null> {
    return this.git.mergeBaseForPr(workspaceId, baseBranch, headBranch);
  }

  showFileAtChange(workspaceId: string, path: string, sha: string): Promise<string> {
    return this.git.diffFileAtCommit(workspaceId, path, sha);
  }

  /**
   * Before/after file contents for one commit (`<sha>^` vs `<sha>`). Powers
   * the rendered-markdown history view; `showFileAtChange` keeps serving the
   * raw-patch view for non-markdown files.
   */
  fileAtChange(
    workspaceId: string,
    path: string,
    sha: string,
  ): Promise<{ baseline: string | null; current: string | null }> {
    return this.git.fileContentsAtCommit(workspaceId, path, sha);
  }

  /**
   * The BYTES of one file at a change — what the file page's byte-reading
   * viewers (pdf, image, docx, pptx, xlsx, email) need to show a past save,
   * and what "Download this version" hands over. `fileAtChange` above cannot
   * serve them: it decodes to UTF-8, which ruins every format that is not
   * text.
   */
  fileBytesAtChange(
    workspaceId: string,
    path: string,
    sha: string,
    side: 'after' | 'before',
  ): Promise<{ bytes: Buffer; blobId: string } | null> {
    return this.git.fileBytesAtCommit(workspaceId, path, sha, side);
  }

  /**
   * Resolve write permission for `targetPath` against the access tree at
   * `HEAD` of `branch`. Throws `AccessDeniedError` on denial with the
   * eligible-writers payload attached. Bootstrap-friendly: when no rules are
   * in force at the ref yet, treats the call as allow (matches the legacy
   * commit-time gate's behavior).
   *
   * Always reads at-ref, never at the working tree, so a user can't broaden
   * their own access by editing `roles.yaml` / `access.md` in the same
   * session.
   *
   * Resolves to `'restore'` when the write passed ONLY as a platform-file
   * restore — the caller then knows the destination denies this admin, and
   * the read gate that follows stands aside for the same rescue.
   */
  private async assertCanWriteAtPath(
    workspaceId: string,
    branch: string,
    userEmail: string,
    targetPath: string,
    /**
     * The caller says this write is an admin putting a misplaced platform file
     * back, and names where the file is coming from. Checked in both halves,
     * never taken on trust — see `acquireLock`'s `opts`.
     */
    platformRestore?: { source: string },
  ): Promise<'granted' | 'restore'> {
    // The lock route passes workspace-relative paths
    // (`knowledge-base/GTM/.../Foo.md`), but the access model is keyed by
    // *repo-relative* paths — `git ls-tree` runs inside the inner repo dir,
    // so its access.md entries are at `GTM/.../access.md`, not
    // `knowledge-base/GTM/.../access.md`. Without stripping the kbDirName
    // prefix here, the chain walk only ever matches root access.md, which
    // typically only grants Admin → non-admins get 403'd on files their
    // role's nested access.md actually permits. Mirrors the frontend's
    // `useFileAccess` prefix-strip on the way INTO the API.
    const toRepoRelative = (p: string): string =>
      p.startsWith(`${this.kbDirName}/`) ? p.slice(this.kbDirName.length + 1) : p;
    const repoRelative = toRepoRelative(targetPath);
    const result = await this.accessControl.canWriteBatchAtRef(
      workspaceId,
      `HEAD`,
      userEmail,
      [repoRelative],
    );
    if (!result) return 'granted'; // no config at ref → default-allow (bootstrap)
    if (result.get(repoRelative)) return 'granted';
    // The one write allowed past a destination that denies it: an admin
    // putting a platform file back where the platform reads it. The access
    // module decides who — a repository whose root `access.md` is the file
    // that went missing denies everyone, including the admin who would
    // restore it — and the shape check decides WHICH MOVE may even ask.
    //
    // Both are asked here rather than trusted from the route, because
    // `canRestorePlatformFile` answers only on where the write LANDS: on its
    // own it would approve carrying the root's own `access.md` into a folder
    // that has none, which is the loss this feature exists to prevent, spelled
    // as its own rescue. The source is part of the claim precisely so no
    // future caller can make that claim by passing a flag.
    if (
      typeof platformRestore?.source === 'string' &&
      isPlatformRestoreShape(toRepoRelative(platformRestore.source), repoRelative, this.kb.layout) &&
      (await this.accessControl.canRestorePlatformFile(workspaceId, userEmail, repoRelative))
    ) {
      return 'restore';
    }
    // A caller who may not read the path is told that, and not who may write
    // it. A lock is always taken on a file, so the path is asked about as one.
    throw await unwritableRefusal(
      { accessControl: this.accessControl, changeGate: this.changeGate },
      workspaceId,
      userEmail,
      { wsPath: targetPath, repoRelative, kind: 'file' },
    );
  }

  // ── File locks ────────────────────────────────────────────────────────────

  // Every method below canonicalises the caller's spelling into ONE file
  // identity before it does anything with it. `FileLockService` canonicalises
  // too, and has to: it is the coordination point and a caller can reach it
  // without coming through here. The reason to do it again at this layer is
  // that the path does not only key a lock row here. It is also what the
  // permission gate is evaluated against, what `commitFile` stages, what the
  // commit queue enqueues, and what rides out on every `lock-*` event. Left
  // raw, a checkpoint on `./x//a.md` would find its lock and then fail at the
  // commit, and a release would enqueue a row the worker keys differently from
  // the lock it just dropped. Canonicalising is idempotent, so the second pass
  // inside the lock service is free.

  async acquireLock(
    workspaceId: string,
    branch: string,
    rawPath: string,
    user: AuthUser,
    opts?: { coordination?: boolean; platformRestore?: { source: string } },
  ): Promise<AcquireLockResult> {
    const targetPath = canonicalFileIdentity(rawPath);
    // **Permission check at lock acquisition, not at commit time.** Under the
    // "disk is the source of truth" rule, once a write has landed on disk we
    // must never reject the commit that publishes it — otherwise we'd be
    // destroying the user's work to satisfy a permission rule that should
    // have been enforced earlier. The earliest correct point is HERE, before
    // the user starts editing: if they can't write the file, they don't get
    // the lock and the editor never opens. Once the lock is in hand, the
    // commit + push pipeline does not re-check (see `commitFile`).
    //
    // **Write gate — protected branches only** (mirrors the legacy commit-time
    // gate). On feature/draft branches anyone can write; canonical state
    // changes go through change-request approval, which is where the real
    // security boundary lives. Checking at HEAD (not at the working tree) so a
    // user can't grant themselves access by editing `roles.yaml` in the same
    // session.
    //
    // **Read gate — every branch.** Nothing is created, changed or removed
    // where its author cannot read, drafts included: a proposal that lands in
    // a folder its author cannot see would vanish from them the moment it was
    // added, and a write grant only implies read — a nearer `deny read` can
    // take the read away while the write stands. The one exception, a new
    // folder directly under one of the three roots, and the reasons are in
    // `access-model/change-gate.ts`. A write that passed only as a
    // platform-file restore is not asked: that rescue exists exactly for a
    // destination whose rules deny the admin making it.
    //
    // **Coordination acquires skip both gates** (see the interface doc): the
    // caller wants only mutual exclusion with the path's writer — e.g. the
    // roles admin holding machine-owned `synced-groups.yaml` steady across
    // its IdP-mode recheck — and will never write the path. Gating those on
    // write permission would make a pure serialization hold impossible for
    // exactly the paths (machine-owned ones) that need it most. No write
    // authority flows from the hold: the mode is persisted on the lock row
    // and `commitFileWhileLocked` / `releaseLock` refuse to treat a
    // coordination hold as write possession (see those methods).
    if (!opts?.coordination) {
      let via: 'granted' | 'restore' = 'granted';
      if (this.kb.isProtectedBranch(branch)) {
        // `assertCanWriteAtPath` throws AccessDeniedError on denial, with the
        // eligible-writers payload so the frontend can render a useful refusal.
        via = await this.assertCanWriteAtPath(
          workspaceId,
          branch,
          user.email,
          targetPath,
          opts?.platformRestore,
        );
      }
      if (via !== 'restore') {
        await this.changeGate.assertMayChange(workspaceId, user.email, targetPath, 'file');
      }
    }
    const result = await this.fileLocks.acquire(workspaceId, branch, targetPath, user, opts);
    if (result.acquired) {
      lockLog.info(
        `ACQUIRE ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → acquired`,
      );
      // Only fire on successful acquisition — a contention "false" return
      // means nothing observable changed for other users (someone else
      // already held the lock and still does). Stale-lock takeover is also
      // an acquisition from the perspective of the rest of the UI.
      this.events?.emit({
        kind: 'lock-acquired',
        workspaceId,
        branch,
        path: targetPath,
        holderUserId: user.id,
        holderName: user.name,
      });
    } else {
      lockLog.info(
        // The holder by id only: log lines carry no names.
        `ACQUIRE ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → contended, held by ${result.lock.holderUserId}`,
      );
    }
    return result;
  }

  async heartbeatLock(
    workspaceId: string,
    branch: string,
    rawPath: string,
    user: AuthUser,
  ): Promise<FileLock> {
    const targetPath = canonicalFileIdentity(rawPath);
    try {
      const lock = await this.fileLocks.heartbeat(workspaceId, branch, targetPath, user);
      lockLog.info(
        `HEARTBEAT ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → ok (expires ${lock.expiresAt})`,
      );
      return lock;
    } catch (err) {
      lockLog.warn(
        `HEARTBEAT ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → FAIL ${err instanceof Error ? err.message : err}`,
      );
      throw err;
    }
  }

  /**
   * Commit the lock-held file as a change *without* releasing the lock.
   * The autosave checkpoint timer drives this — periodic commits land
   * while the user keeps editing. Refuses when the caller doesn't hold
   * the lock so a stale client can't sneak commits through after their
   * lock expired and another user took over.
   */
  async commitFileWhileLocked(
    workspaceId: string,
    branch: string,
    rawPath: string,
    user: AuthUser,
    summary?: string,
  ): Promise<Change | null> {
    const targetPath = canonicalFileIdentity(rawPath);
    const lock = await this.fileLocks.get(workspaceId, branch, targetPath);
    if (!lock || lock.holderUserId !== user.id) {
      throw new VersionControlValidationError(
        `Cannot commit "${targetPath}": you don't hold the lock.`,
        { kind: 'lock-not-held', branch, path: targetPath },
      );
    }
    // A coordination hold is NOT write possession (see `acquireLock`): it was
    // acquired past the write-authorization gate on the promise that nothing
    // gets written under it. Treating it like an edit lock here would let the
    // holder checkpoint bytes onto a path — machine-owned files included —
    // whose write rule they never passed.
    if (lock.mode === 'coordination') {
      throw new VersionControlValidationError(
        `Cannot commit "${targetPath}": the lock is a coordination hold, which grants no write authority.`,
        { kind: 'coordination-hold', branch, path: targetPath },
      );
    }
    // A draft with no checkout: each save is already held as the holder's, and
    // the bundler makes the commits. A checkpoint has nothing to commit, as
    // for a file with no edits; committing here would make a checkout.
    if (await this.writesToStore(workspaceId)) return null;
    const change = await this.git.commitFile(workspaceId, user, targetPath, summary);
    // Set when the push below had to pull first: see `pushWithRecovery`.
    let pulled = false;
    // Push the autosave commit so other users on the branch see it
    // without waiting for the eventual lock release. Best-effort, same
    // semantics as the push in `releaseLock`.
    if (change) {
      try {
        await this.git.push(workspaceId, user);
        this.noteGitSyncOk(workspaceId, branch);
      } catch (err) {
        // Non-fast-forward recovery on the autosave path: try the
        // cooperative `pull --rebase` + retry once. Autosave is
        // best-effort and runs every minute while the lock is held —
        // if cooperative recovery fails (the divergence conflicts with
        // our edit), we DON'T auto-force-push (would destroy teammate
        // commits) and we DON'T surface to the agent yet (the user is
        // still typing — agent involvement would be premature). The
        // eventual `releaseLock` push will hit the same condition and
        // surface a structured `PushNeedsAgentResolutionError` at the
        // moment the user actually closes their edit, which is when
        // the agent should step in.
        const detail = pushFailureDetail(err);
        const looksLikeNonFastForward = worthCooperativeRetry(err);
        let recovered = false;
        let recoveryError: unknown = null;
        if (looksLikeNonFastForward) {
          try {
            // Same as `pushWithRecovery`: keep a stranded merge a merge.
            pulled = true;
            await this.pullWorkspace(workspaceId, { preserveMerges: true });
            await this.git.push(workspaceId, user);
            recovered = true;
            this.noteGitSyncOk(workspaceId, branch);
          } catch (recoveryErr) {
            recoveryError = recoveryErr;
            log.warn(
              'autosave cooperative recovery (pull-rebase) failed; leaving the unpushed commit for the next save / releaseLock to surface:',
              // The gate's refusal goes to the log in its record form: the
              // error itself names the people who may write the file.
              recoveryErr instanceof PushAccessRefusedError ? { detail: recoveryErr.recordMessage } : { err: recoveryErr },
            );
          }
        }
        if (!recovered) {
          // Still best-effort — we don't fail the autosave. What gets the
          // BANNER is only the class that cannot clear itself: auth or host
          // failures, which no later attempt fixes. A non-fast-forward here —
          // recovery attempted or not — is the routine two-editors race the
          // surrounding flow already handles: the release push retries it,
          // and if THAT fails the user gets the typed agent hand-off plus the
          // banner from `pushWithRecovery`. Bannering it from a background
          // autosave would tell an author mid-keystroke that the deployment
          // is broken over a race that usually settles on its own — while an
          // auth failure swallowed into a log line is how a broken deployment
          // once stacked 136 local commits before anyone found out.
          if (!looksLikeNonFastForward) {
            this.noteGitSyncFailed(workspaceId, branch, recoveryError ?? err);
          }
          log.warn('push after autosave commit failed (commit landed locally):', { detail });
        }
      }
      this.events?.emit({
        kind: 'file-changed',
        workspaceId,
        branch,
        path: targetPath,
        newSha: change.sha,
        byUserId: user.id,
        byUserName: user.name,
        ...(pulled ? {} : this.listingMark(change, targetPath)),
      });
    }
    return change;
  }

  /**
   * Release the lock AND commit the file's pending edits as one atomic
   * change. The lock guarantees the file is the only one this caller has
   * been editing, so we use the path-scoped `commitFile` rather than the
   * one-file-per-change-enforcing `commit` — other dirty files in the
   * workspace (e.g. concurrent agent edits on a separate flow) are left
   * alone. Returns `null` when the file had no pending edits, so opening
   * a lock + closing without typing is a clean no-op.
   */
  /**
   * Release a lock the caller holds. **Does NOT commit or push** — those
   * happen out of band in the `PendingCommitsWorker` after this method
   * enqueues a row. The user-visible contract is:
   *
   *   1. Bytes the caller wrote inside the lock are on disk in the shared
   *      per-branch workspace.
   *   2. All same-workspace SSE subscribers see the new bytes via the
   *      `fs-tree-changed` event the upload routes already emit.
   *   3. Git history catches up later, asynchronously.
   *
   * This is the structural fix for the bug class that stranded files on
   * disk whenever the inline commit failed (transient git error, process
   * SIGTERM mid-commit, etc.). See `lock-decoupling-plan.md`.
   *
   * Signature change from the previous shape: no more `summary` /
   * `skipValidator` / `skipPush` / return value. Summary is computed by
   * the worker (`buildDefaultCommitSummary(path)`); validator runs in the
   * worker; push is the worker's job; there's no synchronous `Change`
   * object to return because the commit hasn't happened yet.
   */
  async releaseLock(
    workspaceId: string,
    branch: string,
    rawPath: string,
    user: AuthUser,
  ): Promise<void> {
    const targetPath = canonicalFileIdentity(rawPath);
    // Ownership check — the lock service's `release` is idempotent and
    // would silently no-op for a non-holder, but we'd still enqueue a
    // commit attributed to whoever called us. The guard rejects callers
    // who don't actually hold the row so impersonation can't enqueue
    // commits as a third party.
    lockLog.info(`RELEASE start ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id}`);
    const lock = await this.fileLocks.get(workspaceId, branch, targetPath);
    if (!lock || lock.holderUserId !== user.id) {
      lockLog.warn(
        `RELEASE refused ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → ${lock ? `held by ${lock.holderUserId}` : 'no lock row'}`,
      );
      throw new VersionControlValidationError(
        `Cannot release lock on "${targetPath}": not held by you (or no longer exists).`,
        { kind: 'lock-not-held', branch, path: targetPath },
      );
    }
    // Releasing a coordination hold must NEVER enqueue a commit: the hold was
    // granted past the write-authorization gate (see `acquireLock`) on the
    // promise that nothing gets written under it, so a release commit would
    // publish whatever bytes are on disk — an unauthorized route write, a
    // prior save's still-queued work — under this caller's name. Refusing
    // (rather than silently degrading) surfaces the caller bug loudly; the
    // sanctioned releases for a coordination hold are `releaseLockNoCommit`
    // and `releaseLockUntouched`. Worst case a refused caller strands the
    // row until its TTL.
    if (lock.mode === 'coordination') {
      lockLog.warn(
        `RELEASE refused ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → coordination hold (no commit may be enqueued)`,
      );
      throw new VersionControlValidationError(
        `Cannot release lock on "${targetPath}" with a commit: it is a coordination hold. Use releaseLockNoCommit.`,
        { kind: 'coordination-hold', branch, path: targetPath },
      );
    }
    // Order matters here:
    //   1. Drop the lock row. Other sessions can re-acquire immediately.
    //   2. Enqueue the commit. Worker will pick it up on next sweep.
    //   3. Emit `lock-released` SSE.
    //
    // We swap (1) and (2) — enqueue first, drop second — so a process
    // crash between the two leaves the lock held (TTL will release it)
    // rather than dropping the lock without queueing the commit (which
    // would re-introduce the orphan-files class of bug this refactor
    // exists to fix). Worst case: brief over-lock that resolves on TTL.
    //
    // A bot's save takes the same path: the queue never refuses a save for
    // the person behind the bot (see `PendingCommitsService.enqueue`), so
    // no refusal here leaves its bytes nobody's to commit, and nothing is
    // put back that another queued save of the path still needs.
    //
    // A draft with no checkout: the write was a save held in the database, as
    // its author, and the bundler commits it. Nothing is queued: the queue's
    // commit would make a checkout to commit in.
    const saved = await this.writesToStore(workspaceId);
    if (!saved) {
      await this.pendingCommits.enqueue({
        workspaceId,
        branch,
        path: targetPath,
        authorEmail: user.email,
        authorName: user.name,
        ...(user.madeBy ? { madeBy: user.madeBy } : {}),
      });
      // The bytes are in the checkout and their commit is only queued: the
      // branch's access model applies them now, before this write answers,
      // and not when the worker's commit lands. (The `file-changed` event
      // below waits for that commit: it carries the commit's id.)
      const kbPrefix = `${this.kbDirName}/`;
      if (targetPath.startsWith(kbPrefix)) this.accessControl.filesChanged(workspaceId, [targetPath.slice(kbPrefix.length)]);
    }
    await this.fileLocks.release(workspaceId, branch, targetPath, user);
    lockLog.info(
      `RELEASE done ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} (${saved ? 'saved for the bundler' : 'commit queued for background worker'})`,
    );
    // The `file-changed` SSE event used to fire here after the synchronous
    // commit landed, carrying the new sha. Under the queue model the
    // commit hasn't happened yet — the worker emits `file-changed` itself
    // (with the resolved sha) when its commit lands. Same downstream
    // semantics for the frontend, just deferred by the queue's drain
    // latency (typically < 1s).
    this.events?.emit({
      kind: 'lock-released',
      workspaceId,
      branch,
      path: targetPath,
    });
    // The worker announces a queued commit's file once it lands; a save has
    // no worker run, so its file is announced here, with no commit yet. Only
    // when the file HAS a save: a lock let go with nothing written under it
    // (an editor opened and closed) changed no file, as the worker finds
    // nothing to commit for one on a checkout.
    if (saved && (await this.hasSaveAt(workspaceId, targetPath))) {
      this.events?.emit({
        kind: 'file-changed',
        workspaceId,
        branch,
        path: targetPath,
        newSha: null,
        byUserId: user.id,
        byUserName: user.name,
      });
    }
  }

  /** Whether the draft holds a save of `targetPath` (workspace-relative) not in a commit yet; yes when that cannot be told. */
  private async hasSaveAt(workspaceId: string, targetPath: string): Promise<boolean> {
    if (!this.draftSaves?.savedPaths) return true;
    const rel = targetPath.startsWith(`${this.kbDirName}/`) ? targetPath.slice(this.kbDirName.length + 1) : targetPath;
    try {
      return (await this.draftSaves.savedPaths(workspaceId)).includes(rel);
    } catch {
      return true;
    }
  }

  /** Whether a write to `workspaceId` is a save held in the database; no when that cannot be told (the checkout's way). */
  private async writesToStore(workspaceId: string): Promise<boolean> {
    if (!this.draftSaves?.writesToStore) return false;
    try {
      return await this.draftSaves.writesToStore(workspaceId);
    } catch (err) {
      log.warn(`could not tell whether workspace=${workspaceId} has a checkout; releasing as a checkout's write:`, { err });
      return false;
    }
  }

  /**
   * Worker entry point: commit whatever's currently on disk for `path`,
   * then push the branch. This is the body that used to live inline in
   * `releaseLock` — extracted so the background queue runs the same
   * commit + cooperative-push pipeline a synchronous save once did.
   *
   * Throws on commit / push failure so the worker can decide whether to
   * retry, hand off to the recovery agent, or escalate. Emits
   * `file-changed` on success so frontends see the new sha.
   */
  async runPendingCommit(
    workspaceId: string,
    branch: string,
    targetPath: string,
    user: AuthUser,
    /**
     * `summary` overrides the path-derived commit subject; see `commitFile`.
     * `push: false` commits and leaves the push to a later row of the same
     * burst (the queue's worker pushes once for all of them).
     */
    opts?: { systemAuthorized?: boolean; skipValidation?: boolean; summary?: string; push?: boolean },
  ): Promise<void> {
    const push = opts?.push !== false;
    // `skipValidation` is the worker telling us this commit is not the last of
    // a burst. The validator is advisory — it parses the whole KB to produce a
    // report nothing reads but the log — so running it once on the burst's
    // final state says the same thing as running it per file, for a fraction
    // of the work. Nothing downstream depends on it having run.
    const change = await this.git.commitFile(
      workspaceId,
      user,
      targetPath,
      opts?.summary,
      opts?.skipValidation,
    );
    if (!change) {
      // No-op commit — the path was already clean. Usually a double-enqueue
      // or a save of bytes identical to HEAD, BUT a clean tree does NOT
      // prove there's nothing to share: the autosave path
      // (`commitFileWhileLocked`) commits locally with a best-effort push,
      // and when that push fails the commit stays stranded on the local
      // branch with the tree clean. Treating that as success dropped the
      // row without ever starting the retry → recovery-agent ladder —
      // which is exactly how a diverged workspace ends up stuck forever.
      // So: if the branch is ahead of its remote-tracking ref, push (with
      // the same cooperative recovery, so a conflicting divergence throws
      // and the worker's ladder takes over). No `file-changed` either way —
      // there's no new sha.
      if (push && (await this.git.hasUnpushedCommits(workspaceId))) {
        await this.pushWithRecovery(workspaceId, branch, targetPath, user, opts);
      }
      // Nothing landed here, so nothing is announced: the git layer reports
      // each commit as it lands (an autosave checkpoint, a batch whose push
      // retry this row is), and this row made none.
      return;
    }
    const { pulled } = push ? await this.pushWithRecovery(workspaceId, branch, targetPath, user, opts) : { pulled: false };
    this.events?.emit({
      kind: 'file-changed',
      workspaceId,
      branch,
      path: targetPath,
      newSha: change.sha,
      byUserId: user.id,
      byUserName: user.name,
      // A push that had to pull first brought other people's commits into
      // the checkout: the listing may differ whatever this commit did.
      ...(pulled ? {} : this.listingMark(change, targetPath)),
    });
  }

  /**
   * The `listingUnchanged` mark of the `file-changed` event for `change`, a
   * commit of the one file at `targetPath`: set when the commit edited a file
   * that was already there and the file decides nobody's access, so that an
   * open file explorer keeps its tree instead of asking for all of it again.
   */
  private listingMark(change: Change, targetPath: string): { listingUnchanged?: true } {
    const repoRelative = toKbRelative(targetPath, this.kbDirName) ?? targetPath;
    return listingUnchangedBy(change.contentEdit, repoRelative, this.kb.layout.pluginsDir) ? { listingUnchanged: true } : {};
  }

  /**
   * Workspaces whose last push failed. Purely so the recovery event fires on
   * the transition back to healthy instead of on every subsequent save — a
   * push runs on every write, and the healthy case must stay silent.
   *
   * Process-local and deliberately not persisted: a restart clears it, and the
   * worst that costs is one redundant `git-sync-recovered` on a workspace that
   * was already fine, which clients treat as a no-op.
   */
  private readonly gitSyncFailing = new Set<string>();

  /**
   * A draft with no checkout: its bundle of saves failed to reach the remote
   * (`DraftBundler`), or one went through. Announced as a checkout's failed
   * and recovered push are, so its people learn the saves are not landing
   * instead of only the log knowing.
   */
  noteBundleFailed(workspaceId: string, branch: string, err: unknown): void {
    this.noteGitSyncFailed(workspaceId, branch, err);
  }

  noteBundlePublished(workspaceId: string, branch: string): void {
    this.noteGitSyncOk(workspaceId, branch);
  }

  /**
   * Announce that a push landed. Emits only when this workspace was previously
   * failing — see `gitSyncFailing`.
   */
  private noteGitSyncOk(workspaceId: string, branch: string): void {
    // Callers hand this both spellings of a workspace id — HTTP routes pass
    // the Express-decoded `user/feat`, internal callers (the pending-commits
    // worker, the agent filesystem) the encoded `user%2Ffeat`. Keyed raw, a
    // failure recorded by one caller could never be cleared by the other's
    // success, and the banner would stick. Canonicalize the key AND the
    // emitted id so every consumer sees one spelling.
    const id = branchForWorkspaceId(workspaceId);
    if (!this.gitSyncFailing.delete(id)) return;
    log.info(`git sync recovered for workspace=${id} branch=${branch}`);
    this.events?.emit({ kind: 'git-sync-recovered', workspaceId: id, branch });
  }

  /**
   * Announce that a commit is sitting locally because its push failed.
   *
   * This is the visibility half of the failure paths below; it never changes
   * what they DO. The commit is already safe on disk and the retry / hand-off
   * machinery is unaffected — all this adds is that someone finds out, rather
   * than the deployment looking healthy while nothing reaches the remote.
   */
  private noteGitSyncFailed(
    workspaceId: string,
    branch: string,
    err: unknown,
    /**
     * The files a person must reconcile, and the sentence we composed about
     * them. That sentence is ours (branch name + repo paths, no git stderr),
     * so it goes out verbatim — the same string the sync response and the
     * log carry — rather than through the sanitiser, whose 200-character
     * clip would make the banner disagree with them. Callers that already
     * hold the sentence pass it; otherwise it is derived below.
     */
    explicitConflict?: { paths: string[]; message: string },
    /**
     * Which side of the sync failed. A 403 or "Repository not found" on a
     * pull means the credentials cannot READ the repository, and telling the
     * operator to grant push access would send them to the wrong setting.
     */
    operation: 'push' | 'pull' = 'push',
  ): void {
    // A rebase conflict is a conflict whichever path ran into it. The remote
    // sync names its files on purpose; the push-recovery paths (autosave, the
    // lock release, the queued retries) raise the same banner with the raw
    // error — and the banner keeps the LATEST failure per branch, so a retry
    // landing after the sync would replace the conflict variant, with the
    // files as links, by the generic "check the server logs" one. Seen on
    // staging: the sync's 409 named the file, the worker's retry a moment
    // later took the links away. Derive the paths from the error itself so
    // every path agrees.
    const conflict =
      explicitConflict ??
      (err instanceof PullRebaseConflictError
        ? { paths: err.conflictedPaths, message: syncConflictMessage(branch, err.conflictedPaths) }
        : undefined);
    // Same canonicalization as `noteGitSyncOk` — the pair must agree on keys.
    const id = branchForWorkspaceId(workspaceId);
    this.gitSyncFailing.add(id);
    // The platform's own access check refused: the host was never asked. The
    // event fans out to every session on the branch, not only the pusher's,
    // so it carries the file and its writers whole, with the file marked;
    // the events route's delivery rule then names them only to a viewer who
    // may read that file, and tells everyone else the platform refused
    // without them.
    if (!conflict && err instanceof PushAccessRefusedError) {
      this.events?.emit({
        kind: 'git-sync-failed',
        workspaceId: id,
        branch,
        reason: pushAccessRefusalSentence(branch, err.blocked),
        accessRefusal: { path: err.blocked.path },
      });
      return;
    }
    this.events?.emit({
      kind: 'git-sync-failed',
      workspaceId: id,
      branch,
      // Never the git output itself — not even sanitised: stderr quotes the
      // host's own error text and URLs, and the banner is user-facing. A
      // fixed sentence says what kind of failure it was; the raw text is in
      // the server log, where the banner points whoever can act on it.
      reason: conflict ? conflict.message : describeSyncFailure(err, operation),
      ...(conflict ? { conflictedPaths: conflict.paths } : {}),
    });
  }

  /**
   * Shared implementation of "push, and on non-fast-forward try a
   * cooperative pull-rebase + retry, then hand off to the agent if that
   * still fails." The full rationale lives at the call site in
   * `releaseLock`; this method is the de-duplicated body.
   *
   * EVERY version-control push goes through here — saves, sharing a branch, opening
   * a request, update-from-target, the decline revert, the roles.yaml
   * restore — so a push the host refuses answers one way everywhere: the
   * commit stays local, the sync banner goes up, and the caller gets the
   * 409 saved-locally sentence instead of a raw git error (which a route
   * would turn into a 500). A later successful push of the branch carries
   * the commits and clears the banner.
   */
  private async pushWithRecovery(
    workspaceId: string,
    branch: string,
    targetPath: string,
    user: AuthUser,
    opts?: { systemAuthorized?: boolean },
  ): Promise<{ pulled: boolean }> {
    // Whether the recovery pulled: other people's commits then arrived in the
    // checkout with this push, and what the caller announces must not claim
    // the tree is as it was.
    let pulled = false;
    // No explicit `undefined` third argument when there are no options: the
    // call shape stays the bare `push(workspaceId, user)` every caller made.
    await this.pushWithRecoveryVia(
      {
        push: () => (opts ? this.git.push(workspaceId, user, opts) : this.git.push(workspaceId, user)),
        pull: () => {
          pulled = true;
          return this.pullWorkspace(workspaceId, { preserveMerges: true });
        },
      },
      workspaceId,
      branch,
      targetPath,
      user,
    );
    return { pulled };
  }

  /**
   * `pushWithRecovery`'s policy over the two moves it is made of — the push,
   * and the pull-rebase that keeps a stranded merge a merge — so that a
   * caller already holding the workspace's reservation (a merge publishing
   * itself, `updateBranch`) runs the SAME policy over its own unlocked moves,
   * and a push the host refuses answers one way there too.
   */
  private async pushWithRecoveryVia(
    ops: { push: () => Promise<void>; pull: () => Promise<unknown> },
    workspaceId: string,
    branch: string,
    targetPath: string,
    user: AuthUser,
  ): Promise<void> {
    const push = ops.push;
    try {
      await push();
      this.noteGitSyncOk(workspaceId, branch);
    } catch (firstPushErr) {
      const firstDetail = pushFailureDetail(firstPushErr);
      const looksLikeNonFastForward = worthCooperativeRetry(firstPushErr);
      let recovered = false;
      let recoveryDetail = '(cooperative path not attempted)';
      let recoveryError: unknown = null;
      // The retry push's own rejection, when the pull got that far: the
      // divergence is cured by then, so it — not the first rejection — says
      // whether the host is refusing.
      let retryDetail: string | null = null;
      if (looksLikeNonFastForward) {
        try {
          // `preserveMerges` on every push, not only the ones that make a
          // merge: a merge stranded by a refused open or update rides along
          // with whatever push of the branch comes next — a save, a share —
          // and a plain rebase would flatten it into cherry-picks. With no
          // merge among the local commits the two spellings replay the same.
          await ops.pull();
          try {
            await push();
          } catch (retryErr) {
            retryDetail = pushFailureDetail(retryErr);
            throw retryErr;
          }
          recovered = true;
          this.noteGitSyncOk(workspaceId, branch);
          log.info(
            `non-fast-forward push recovered via pull --rebase for workspace=${workspaceId} branch=${branch} path=${targetPath}`,
          );
        } catch (recoveryErr) {
          recoveryError = recoveryErr;
          recoveryDetail = pushFailureDetail(recoveryErr);
          log.warn(
            `cooperative recovery (pull-rebase) failed for workspace=${workspaceId} user=${user.id}; handing off to agent:`,
            { detail: recoveryDetail },
          );
        }
      }
      if (!recovered) {
        // Banner first, then the typed throw. The throw only reaches a UI that
        // is still mounted and listening — the release fired as an editor
        // unmounts has nowhere to surface it — whereas the event reaches every
        // session on the branch regardless of what triggered the push.
        // When recovery RAN, its error is the current state of the world (the
        // first rejection may be a stale non-fast-forward the pull already
        // cured); when it was skipped, the first error is all there is.
        // A recovery that failed before its retry push failed in the PULL.
        const failedInPull = recoveryError !== null && retryDetail === null;
        this.noteGitSyncFailed(
          workspaceId,
          branch,
          recoveryError ?? firstPushErr,
          undefined,
          failedInPull ? 'pull' : 'push',
        );
        log.warn(
          `push failed for workspace=${workspaceId} user=${user.id}; throwing PushNeedsAgentResolutionError so the frontend can hand off to the agent:`,
          { detail: firstDetail },
        );
        // The platform's own gate refused (the first push, or the retry once
        // the pull had replayed the branch): the host was never asked, so
        // the sentence says the platform refused and names what it named.
        const current = recoveryError ?? firstPushErr;
        if (current instanceof PushAccessRefusedError) {
          throw new PushNeedsAgentResolutionError(branch, targetPath, firstDetail, recoveryDetail, 'access', {
            told: current.reason,
            recorded: current.recordReason,
            shared: current.sharedReason,
          });
        }
        throw new PushNeedsAgentResolutionError(
          branch,
          targetPath,
          firstDetail,
          recoveryDetail,
          // `rejected` above also matches the host's own `[remote rejected]`
          // (an outage, a hook): worth the cooperative try, but only a real
          // divergence is described as one.
          /non-fast-forward|fetch first|updates were rejected|! \[rejected\]/i.test(retryDetail ?? firstDetail)
            ? 'diverged'
            : 'refused',
        );
      }
    }
  }

  /**
   * Failure-path counterpart to `releaseLock`. Skips `commitFile` + push
   * entirely so a half-finished write doesn't accidentally persist its
   * partial state as a committed change. The lock row goes away (so the
   * next caller can edit the file); whatever's on disk stays — the next
   * acquirer will see it. `LockingFilesystem.withLock` calls this from
   * its catch arm so a thrown op (path traversal, validator 422,
   * permission denied) doesn't end up committing.
   */
  async releaseLockNoCommit(
    workspaceId: string,
    branch: string,
    rawPath: string,
    user: AuthUser,
  ): Promise<void> {
    const targetPath = canonicalFileIdentity(rawPath);
    // Verify ownership first so the emit only fires when something
    // observable actually changed. `fileLocks.release` silently no-ops
    // when the caller doesn't hold the row (idempotent-by-design), so
    // without this guard a non-holder calling this method would emit
    // `lock-released` and trick every other client into clearing their
    // "Locked by X" banner even though the lock is still held.
    lockLog.info(
      `RELEASE-NO-COMMIT start ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id}`,
    );
    const lock = await this.fileLocks.get(workspaceId, branch, targetPath);
    if (!lock || lock.holderUserId !== user.id) {
      lockLog.info(
        `RELEASE-NO-COMMIT no-op ws=${workspaceId} path=${targetPath} → ${lock ? `held by ${lock.holderName}` : 'no lock row'}`,
      );
      return;
    }
    // **Discard the file's working-tree changes before dropping the lock.**
    // The whole point of this method is "release without committing" —
    // historically that meant "leave partial bytes on disk", but the user-
    // visible consequence was a chronically-dirty working tree that
    // blocked branch switches and could be silently committed by the next
    // acquirer under the wrong author. The system's invariant is now:
    // every release leaves the working tree clean. If we're not
    // committing the bytes, we're throwing them away.
    //
    // One refinement for COORDINATION holds: the holder never legitimately
    // wrote the path (the write paths refuse coordination possession), so
    // anything dirty there is either bytes smuggled in around version control —
    // which the discard rightly wipes — or a PRIOR save's work whose commit
    // is still queued. Only the queue can tell those apart: when a live
    // pending-commit row exists for the path, the dirty bytes are that
    // queued save's and the discard would silently destroy a landed edit,
    // so we skip it and let the worker publish them.
    // A draft with no checkout has no working tree: a write to it is one save,
    // recorded whole or not at all, so a failed one left nothing to discard.
    let skipDiscard = await this.writesToStore(workspaceId);
    if (!skipDiscard && lock.mode === 'coordination') {
      try {
        skipDiscard = await this.pendingCommits.hasLiveRowFor(workspaceId, branch, targetPath);
      } catch (err) {
        // Queue unreadable — fall back to the discard (the strict default:
        // never let a coordination hold end with publishable stray bytes).
        log.warn(`pending-commit lookup failed for workspace=${workspaceId} path=${targetPath}; discarding:`, {
          err,
        });
      }
    }
    let discarded = false;
    if (!skipDiscard) {
      try {
        await this.git.discardPath(workspaceId, targetPath);
        discarded = true;
      } catch (err) {
        // Best-effort: a discard failure is logged but doesn't block the
        // lock release. Worst case the working tree stays dirty for one
        // path until the next save on it cleans up.
        log.warn(`discardPath failed for workspace=${workspaceId} branch=${branch} path=${targetPath}:`, {
          err,
        });
      }
    }
    await this.fileLocks.release(workspaceId, branch, targetPath, user);
    lockLog.info(
      `RELEASE-NO-COMMIT done ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → ${discarded ? 'discarded + released' : 'released (working tree untouched)'}`,
    );
    this.events?.emit({
      kind: 'lock-released',
      workspaceId,
      branch,
      path: targetPath,
    });
    // The disk just changed (revert / removal). Tell anyone watching so
    // their open tabs refresh to the post-discard state — but only when the
    // discard actually RAN: a skipped one (coordination hold shielding a
    // queued save's bytes) or a failed one left the disk exactly as it was,
    // and announcing a change would trigger refresh/invalidation for nothing.
    if (discarded) {
      this.events?.emit({
        kind: 'file-changed',
        workspaceId,
        branch,
        path: targetPath,
        newSha: null,
        byUserId: user.id,
        byUserName: user.name,
      });
    }
  }

  /**
   * Third release shape (see the interface doc): the caller held the lock
   * but never touched the path, so the release must leave BOTH the disk and
   * the commit queue exactly as they are. `releaseLock` would enqueue a
   * commit — re-attributing a prior save's still-queued dirty bytes to this
   * caller and resetting that row's retry ladder; `releaseLockNoCommit`
   * would discard to HEAD — destroying those same bytes. This drops the
   * lock row, nothing else. Same idempotent non-holder no-op (and emit
   * discipline) as `releaseLockNoCommit`.
   */
  async releaseLockUntouched(
    workspaceId: string,
    branch: string,
    rawPath: string,
    user: AuthUser,
  ): Promise<void> {
    const targetPath = canonicalFileIdentity(rawPath);
    lockLog.info(
      `RELEASE-UNTOUCHED start ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id}`,
    );
    const lock = await this.fileLocks.get(workspaceId, branch, targetPath);
    if (!lock || lock.holderUserId !== user.id) {
      lockLog.info(
        `RELEASE-UNTOUCHED no-op ws=${workspaceId} path=${targetPath} → ${lock ? `held by ${lock.holderName}` : 'no lock row'}`,
      );
      return;
    }
    await this.fileLocks.release(workspaceId, branch, targetPath, user);
    lockLog.info(
      `RELEASE-UNTOUCHED done ws=${workspaceId} branch=${branch} path=${targetPath} user=${user.id} → released (disk + queue untouched)`,
    );
    this.events?.emit({
      kind: 'lock-released',
      workspaceId,
      branch,
      path: targetPath,
    });
    // No `file-changed` here on purpose — unlike the no-commit release,
    // nothing on disk moved.
  }

  hasQueuedCommit(workspaceId: string, branch: string, rawPath: string): Promise<boolean> {
    // The row was stored under the canonical identity (`releaseLock`), so the
    // question is asked under it too — whatever spelling the caller has.
    return this.pendingCommits.hasLiveRowFor(workspaceId, branch, canonicalFileIdentity(rawPath));
  }

  hasUnpushedCommits(workspaceId: string): Promise<boolean> {
    return this.git.hasUnpushedCommits(workspaceId);
  }

  getLock(
    workspaceId: string,
    branch: string,
    rawPath: string,
  ): Promise<FileLock | null> {
    return this.fileLocks.get(workspaceId, branch, canonicalFileIdentity(rawPath));
  }

  // ── Change Requests ───────────────────────────────────────────────────────

  listChangeRequests(opts?: { fresh?: boolean }): Promise<ChangeRequest[]> {
    return this.prs.listOpenPrs(opts);
  }

  listChangeRequestsByState(
    states: ChangeRequestState[],
    opts?: { fresh?: boolean; workspaceId?: string },
  ): Promise<ChangeRequest[]> {
    return this.prs.listPrsByState(states, opts);
  }

  listChangeRequestsAuthoredBy(
    emailOrLogin: string,
    opts?: { fresh?: boolean },
  ): Promise<ChangeRequest[]> {
    return this.prs.listPrsAuthoredBy(emailOrLogin, opts);
  }

  listChangeRequestsForUser(
    workspaceId: string,
    email: string,
    opts?: { fresh?: boolean },
  ): Promise<ChangeRequest[]> {
    return this.prs.listPrsForOwnerEmail(workspaceId, email, opts);
  }

  getChangeRequest(number: number): Promise<ChangeRequest | null> {
    return this.prs.getPr(number);
  }

  /**
   * The newest non-open change request from `sourceBranch` by `authorEmail`.
   *
   * Read straight off `change_requests` rather than through the PR listing,
   * which serves OPEN requests only: the whole point here is the closed ones.
   * `author_email` is stored lowercased at insert, so the needle is too.
   * Ordered by `closed_at` with `created_at` as the tiebreak, because a row
   * closed before the column existed (or by a path that forgot to stamp it)
   * still has a creation time and must not sort as the oldest.
   */
  async latestClosedChangeRequest(
    authorEmail: string,
    sourceBranch: string,
  ): Promise<{ number: number; state: ChangeRequestState } | null> {
    const email = authorEmail.trim().toLowerCase();
    if (!email || !sourceBranch) return null;
    const [row] = await this.db
      .select({ number: changeRequests.number, state: changeRequests.state })
      .from(changeRequests)
      .where(
        and(
          eq(changeRequests.authorEmailBidx, email),
          eq(changeRequests.sourceBranch, sourceBranch),
          ne(changeRequests.state, 'open'),
        ),
      )
      .orderBy(desc(changeRequests.closedAt), desc(changeRequests.createdAt))
      .limit(1);
    if (!row) return null;
    return { number: row.number, state: row.state as ChangeRequestState };
  }

  /**
   * A change request as `viewerEmail` sees it. For a BOT viewer of an open
   * request, the bot's own refusal of an apply — a file outside its write
   * access — is among its `mergeBlockedReasons`, judged by the check its
   * merge runs (`assertBotMayWriteMerged`) at the head and target the detail
   * was read at, over the paths the merge writes (`writtenPathsBetweenCommits`,
   * less roles.yaml, whose change the merge restores away first, as for
   * every account: `preserveBaseRolesYaml`). So
   * whatever a reader derives from the blockers ("may I apply this?") says
   * what the merge would answer for the bot; the merge itself still asks
   * again, inside its reservation. A verdict is kept briefly per pair of
   * commits and bot (see {@link botApplyVerdicts}).
   */
  async getChangeRequestDetail(
    number: number,
    opts?: { fresh?: boolean; workspaceId?: string; viewerEmail?: string; patches?: boolean },
  ): Promise<ChangeRequestDetail | null> {
    // A request that is owed an approval carry gets it tried again here, in
    // front of the approvals this read reports. One map lookup otherwise.
    if (this.owedApprovalCarries.has(number)) await this.settleOwedApprovalCarries(number);
    const detail = await this.prs.getPrDetail(number, opts);
    if (!detail || detail.state !== 'open' || !opts?.viewerEmail || !opts.workspaceId || !this.isBot(opts.viewerEmail)) {
      return detail;
    }
    const refusal = await this.botApplyRefusal(opts.viewerEmail, {
      sha: detail.baseSha,
      sourceSha: detail.headSha,
      workspaceId: opts.workspaceId,
    });
    return refusal === null
      ? detail
      : { ...detail, mergeableInBevel: false, mergeBlockedReasons: [...detail.mergeBlockedReasons, refusal] };
  }

  /**
   * The sentence a bot's apply would be refused with at `target`, or null when
   * its check passes. A check that cannot be answered (a read of either
   * commit fails) is a refusal too, worded as such: "may apply" is never
   * claimed unchecked.
   */
  private async botApplyRefusal(
    email: string,
    at: { sha: string; sourceSha: string; workspaceId: string },
  ): Promise<string | null> {
    const key = [at.workspaceId, at.sha, at.sourceSha, email.toLowerCase()].join('\0');
    const kept = this.botApplyVerdicts.get(key);
    if (kept && Date.now() - kept.at < VersionControlService.BOT_APPLY_VERDICT_TTL_MS) return kept.refusal;
    let refusal: string | null;
    try {
      const written = await this.git.writtenPathsBetweenCommits(at.workspaceId, at.sha, at.sourceSha);
      const target = { ...at, changedPaths: written.filter((p) => p !== ROLES_YAML_BASENAME) };
      await this.assertBotMayWriteMerged(email, target);
      refusal = null;
    } catch (err) {
      if (!(err instanceof VersionControlDomainError)) {
        // Not kept: the next read asks again.
        mergeLog.warn('could not judge whether a bot may apply a change request:', { err: sanitizeError(err) });
        return 'Whether this bot may apply the request could not be checked right now.';
      }
      refusal = err.message;
    }
    this.botApplyVerdicts.delete(key);
    if (this.botApplyVerdicts.size >= VersionControlService.BOT_APPLY_VERDICTS_MAX) {
      const oldest = this.botApplyVerdicts.keys().next().value;
      if (oldest !== undefined) this.botApplyVerdicts.delete(oldest);
    }
    this.botApplyVerdicts.set(key, { at: Date.now(), refusal });
    return refusal;
  }

  /**
   * A bot's apply verdict per (workspace, target commit, source commit, bot):
   * the two commits fix what is changed and the access files it is judged
   * by, so a detail read again — every poll of the page, every agent call —
   * reads no file a second time. Kept for a short while only, because not
   * everything the answer depends on lives in the commits (which addresses
   * are bots', which says whose grant a line is, is the bots' rows); the merge never reads
   * this and judges for itself. A verdict that could not be reached is not
   * kept. Bounded, oldest first.
   */
  // eslint-disable-next-line bevel/no-worker-local-state -- a short-lived display memo keyed by the two commits; it also reads each worker's copy of the bots' rows, so workers may differ until it expires, and the merge never reads it
  private readonly botApplyVerdicts = new Map<string, { at: number; refusal: string | null }>();
  private static readonly BOT_APPLY_VERDICT_TTL_MS = 30_000;
  private static readonly BOT_APPLY_VERDICTS_MAX = 500;

  /**
   * Open a new change request. A change request is a plain `change_requests`
   * row plus the two branches — no provider PR — so any git host works.
   *
   *   1. Validation — non-empty branches, distinct branches, source is not
   *      protected, title present.
   *   2. CR uniqueness — refuse if an open CR already exists for the same
   *      `(source, target)` pair, in either direction (A→B blocks A→B and
   *      B→A).
   *   3. Auto-merge — `git merge origin/<target>` into `<source>` locally,
   *      so the resulting CR shows the post-merge diff. Conflicts surface
   *      as `ChangeRequestConflictsError` (409 with the conflicting paths)
   *      so the caller (agent or UI) can route into the resolution flow.
   *   4. Push the source branch so the remote carries every commit the CR
   *      will reference, including the auto-merge commit if any.
   *   5. Insert the `change_requests` row (author stored directly — no service
   *      account, so no hidden body marker). The DB-assigned number is the CR id.
   *   6. Re-fetch the full detail via the PR service so the response shape
   *      matches every other CR endpoint.
   *   7. Tell the deployment's change-request listeners (see
   *      `change-request-hooks.ts`); `notified` in the answer says which
   *      channels reached the approvers. Once per request, here, whether a
   *      person or an agent opened it — both take this road.
   */
  async openChangeRequest(
    workspaceId: string,
    user: AuthUser,
    given: OpenChangeRequestInput,
  ): Promise<ChangeRequestDetail & { notified: string[] } & ChangeRequestOwnership> {
    if (!given.sourceBranch) throw new VersionControlValidationError('sourceBranch is required');
    if (!given.targetBranch) throw new VersionControlValidationError('targetBranch is required');
    const [source, target] = this.inOneRepository(given.sourceBranch, given.targetBranch);
    const input: OpenChangeRequestInput = { ...given, sourceBranch: source, targetBranch: target };
    if (input.sourceBranch === input.targetBranch) {
      throw new VersionControlValidationError('source and target branches must differ');
    }
    if (!input.title?.trim()) throw new VersionControlValidationError('title is required');
    assertDescriptionFits(input.description?.trim());
    if (this.kb.isProtectedBranch(input.sourceBranch)) {
      throw new VersionControlValidationError(
        `Cannot open a change request *from* a protected branch ("${input.sourceBranch}").`,
        { kind: 'source-is-protected', sourceBranch: input.sourceBranch },
      );
    }
    // What the request proposes is what was saved: a draft's saves held in the database become its commits first.
    await this.bundleDraft(input.sourceBranch);

    // The whole open sequence — uniqueness check through row insert — runs
    // under the lifecycle lock of BOTH branches. `retireMergedSourceBranch`
    // and `deleteBranch` take the lock of the branch they are removing around
    // their own check-then-delete, so a cleanup can never race into the
    // multi-second gap between this method's "no open request" answer and its
    // row landing, and delete a branch out from under a request being opened.
    //
    // BOTH, because that gap is symmetric: a request is unusable if EITHER of
    // its branches is retired inside the window, and holding only the source
    // left a `Y -> X` request open to X being deleted under it — the very
    // failure the widened guards exist to prevent.
    //
    // The deployment's listeners are told AFTER the locks are released: they
    // are awaited (the answer's `notified` is true to what happened), and a
    // slow mailer must hold up this answer alone, never a delete or a merge
    // on either branch. So the locked part answers what it made — the detail,
    // or the refusal — and the telling follows.
    const outcome = await this.runOnBranchPair(input.sourceBranch, input.targetBranch, async (): Promise<
      { number: number; eligible: EligibleHoldersAtRef; owners: EligibleHoldersAtRef; ownership: ChangeRequestOwnership } & (
        | { detail: ChangeRequestDetail; pushRefused: null; detailError: null }
        | { detail: null; pushRefused: PushNeedsAgentResolutionError; detailError: null }
        | { detail: null; pushRefused: null; detailError: Error }
      )
    > => {
    // Uniqueness rule — A→B blocks A→B. `listOpenPrs` is cached for 30s so we
    // force-fresh to catch a CR that opened just now.
    const openCrs = await this.prs.listOpenPrs({ fresh: true });
    const duplicate = openCrs.find(
      (cr) => cr.branch === input.sourceBranch && cr.base === input.targetBranch,
    );
    if (duplicate) {
      throw new DuplicateChangeRequestError(
        input.sourceBranch,
        input.targetBranch,
        duplicate.number,
      );
    }
    // A→B blocks B→A too. A request from the target into the source is open:
    // opening this one would merge that request's unreviewed changes into its
    // target (the refresh below, or this request's Update later), which is
    // the merge `mergeBranch` refuses while it is open. Refused with the same
    // answer, whether or not the draft has a checkout: nothing is merged into
    // the source and no request is stored. The source's own saves held in the
    // database were made its commits above, as for any refused open.
    const reverse = openCrs.find(
      (cr) => cr.branch === input.targetBranch && cr.base === input.sourceBranch,
    );
    if (reverse) {
      throw new OpenChangeRequestBlocksMergeError(input.targetBranch, input.sourceBranch, reverse.number);
    }

    // A draft with no checkout is ASKED whether the target would merge into
    // it, and nothing is merged: its saves became its commits above, the
    // merge is tried in the repository, and a conflict refuses the open as
    // it always has. The draft does not move for being proposed, so no
    // "refresh" commit lands on it, no approval is carried across one, and
    // there is nothing to push. The request is of the draft as its author
    // left it; the target is merged for real when the request is applied, or
    // when the author updates the draft from it.
    const inStore = await this.writesToStore(workspaceId);
    // Auto-merge target → source. `mergeFromOrigin` enforces "current
    // branch == source" and "clean working tree" before attempting; both
    // failures surface as structured version-control errors that pass straight
    // through to the caller.
    const mergeOutcome = inStore
      ? await this.git
          .conflictsOfMergeInStore(workspaceId, input.targetBranch)
          .then((paths) => (paths.length > 0 ? { kind: 'conflicts' as const, paths } : { kind: 'clean' as const, alreadyUpToDate: true }))
      : await this.git.mergeFromOrigin(workspaceId, input.sourceBranch, input.targetBranch, user);
    if (mergeOutcome.kind === 'conflicts') {
      throw new ChangeRequestConflictsError(
        input.sourceBranch,
        input.targetBranch,
        mergeOutcome.paths,
      );
    }

    // Push the source *after* the auto-merge so the remote sees the merge
    // commit too. A push the host refuses does not undo the open: the merge
    // is committed locally, the request is a DB row, and the next push of
    // the branch carries the commits — so the row is still created below and
    // the refusal (409, the saved-locally sentence, the sync banner) is
    // answered once it exists.
    let pushRefused: PushNeedsAgentResolutionError | null = null;
    // A draft with no checkout has nothing local to push: what it holds is published.
    if (!inStore) {
      try {
        await this.pushWithRecovery(
          workspaceId,
          branchForWorkspaceId(workspaceId),
          '(opening a change request)',
          user,
        );
      } catch (err) {
        if (!(err instanceof PushNeedsAgentResolutionError)) throw err;
        pushRefused = err;
      }
    }

    // Touched paths between target and source — the diff the request will
    // surface — and the eligible approvers and the owners per path at the
    // target, resolved once for the opened event, which hands the same people
    // to the deployment's listeners. None of it is written into the body: the request
    // is a DB row whose author is a column, whose body is the description and
    // nothing else, and whose access-request level and note are columns of
    // their own. Who must approve each file is resolved live, per file,
    // whenever the request is read.
    const touchedPaths = inStore
      ? // Between the two published tips, read in the repository: the draft's is all of it.
        await this.git.changedPathsForPr(workspaceId, input.targetBranch, input.sourceBranch).catch((err: unknown) => {
          log.warn('the paths a change request touches could not be listed:', {
            detail: redactTokens(err instanceof Error ? err.message : String(err), this.git.tokens),
          });
          return null;
        })
      : await this.listChangedPathsBetweenBranches(
          path.join(await this.workspaceService.getWorkspacePath(workspaceId), this.kbDirName),
          input.targetBranch,
          input.sourceBranch,
        );
    const eligible = await this.holdersAtTarget('write', workspaceId, input.targetBranch, touchedPaths);
    const owners = await this.holdersAtTarget('owner', workspaceId, input.targetBranch, touchedPaths);
    const ownership = ownershipOf(touchedPaths, owners, input.targetBranch);
    const note = input.accessRequest?.note?.trim();

    let prNumber: number;
    try {
      // The author (`writeNamingActor`), with the person behind a bot.
      const [row] = await writeNamingActor(this.db, user, async (q, author) =>
        q
          .insert(changeRequests)
          .values({
            sourceBranch: input.sourceBranch,
            targetBranch: input.targetBranch,
            title: input.title.trim(),
            body: input.description?.trim() ?? '',
            authorEmail: author,
            authorEmailBidx: author,
            authorName: user.name,
            // A bot opening it: the person behind the bot is in its history too.
            ...madeByColumns(user.madeBy),
            accessRequestLevel: input.accessRequest?.level ?? null,
            accessRequestNote: note ? note : null,
          })
          .returning({ number: changeRequests.number })
      );
      prNumber = row.number;
    } catch (err) {
      // The partial unique index (source, target WHERE state='open') is the
      // race-proof backstop for the pre-check above: a concurrent open of the
      // same pair lands here. Surface it as the same duplicate error, with the
      // winning CR's number. Any OTHER unique violation (e.g. the identity
      // `change_requests_number_unq`) is a genuine integrity fault and falls
      // through to the generic path below rather than being mislabeled.
      if (isOpenPairViolation(err)) {
        const [existing] = await this.db
          .select({ number: changeRequests.number })
          .from(changeRequests)
          .where(
            and(
              eq(changeRequests.sourceBranch, input.sourceBranch),
              eq(changeRequests.targetBranch, input.targetBranch),
              eq(changeRequests.state, 'open'),
            ),
          )
          .limit(1);
        // Normally the conflicting open CR is right there. If it vanished (the
        // rival was merged/closed in the microsecond between the conflict and
        // this re-query), don't fabricate a #0 — report it as a transient race.
        if (!existing) {
          throw new VersionControlValidationError(
            `Change request for "${input.sourceBranch}" → "${input.targetBranch}" ` +
              'raced with a concurrent open/close; retry.',
            { kind: 'open-change-request-failed' },
          );
        }
        throw new DuplicateChangeRequestError(
          input.sourceBranch,
          input.targetBranch,
          existing.number,
        );
      }
      // Non-uniqueness failure AFTER the auto-merge + push already advanced the
      // source branch: no `change_requests` row was created, but the source now
      // carries the auto-merge commit. This is safely retryable — re-running
      // openChangeRequest finds no duplicate, re-runs the (idempotent, already
      // up-to-date) auto-merge, and inserts the row.
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new VersionControlValidationError(
        `Failed to open change request: ${redactTokens(rawMsg, this.git.tokens)}`,
        { kind: 'open-change-request-failed' },
      );
    }
    this.prs.invalidateDetailCache(prNumber);
    const opened = {
      kind: 'change-request-opened',
      number: prNumber,
      source: input.sourceBranch,
      target: input.targetBranch,
      authorIdHash: hashEmail(user.email),
    } as const;
    if (pushRefused) {
      // The request exists; its detail reads the published refs, which the
      // refused push never moved — answering the refusal is what the caller
      // needs, not a detail read that may fail on a branch the host lacks.
      this.events?.emit(opened);
      return { number: prNumber, eligible, owners, ownership, detail: null, pushRefused, detailError: null };
    }

    // The row exists and the push landed: every tab is told, whatever the
    // read-back below does.
    this.events?.emit(opened);
    // Reading the detail back is the caller's answer, not the open: a read
    // that fails is reported, but it is not allowed to cost the reviewers
    // their message — the request stands, and a retry of the open meets the
    // duplicate check, so there is no second chance to tell them.
    let detail: ChangeRequestDetail | null = null;
    let detailError: Error | null = null;
    try {
      detail = await this.prs.getPrDetail(prNumber, {
        fresh: true,
        workspaceId,
        viewerEmail: user.email,
      });
    } catch (err) {
      detailError = err instanceof Error ? err : new Error(String(err));
    }
    if (detail) return { number: prNumber, eligible, owners, ownership, detail, pushRefused: null, detailError: null };
    return {
      number: prNumber,
      eligible,
      owners,
      ownership,
      detail: null,
      pushRefused: null,
      detailError:
        detailError ?? new VersionControlValidationError(`Created change request #${prNumber} but could not fetch its detail`),
    };
    });

    // The request exists in every branch of the outcome — the listeners are
    // told all the same when the push was refused (`pushPending` says so:
    // the request is there to find, its commits reach the host with the
    // branch's next push, and what that is worth to a reviewer is each
    // listener's call) and when its detail could not be read back. Only
    // then is the refusal or the failed read the caller's answer.
    const notified = await this.notifyOpened(
      outcome.number, input, user, outcome.eligible, outcome.owners, outcome.pushRefused !== null,
    );
    if (outcome.pushRefused) throw outcome.pushRefused;
    if (outcome.detailError) throw outcome.detailError;
    return { ...outcome.detail, notified, ...outcome.ownership };
  }

  /**
   * Tell the deployment's listeners the request was opened (see
   * {@link IChangeRequestHooks}); the channels that reached them. Never
   * throws: a listener's failure is the hooks' to log, and a failed read of
   * the accounts hands the listeners none of them, counted as unresolved.
   */
  private async notifyOpened(
    number: number,
    input: OpenChangeRequestInput,
    user: AuthUser,
    eligible: EligibleHoldersAtRef,
    owners: EligibleHoldersAtRef,
    pushPending: boolean,
  ): Promise<string[]> {
    // An `owner: everyone` grant names nobody to tell: its path adds no one
    // to the owners, however many people the access model would expand it to.
    // The expansion names every person the access tree names, so an owner named beside
    // `everyone` cannot be told apart and is left out too.
    const [approvers, ownedBy] = await this.resolvePeople([
      { eligible, everyoneListsNobody: false },
      { eligible: owners, everyoneListsNobody: true },
    ]);
    // Only an address a person can open from outside is handed over; the
    // relative in-app path (no `PUBLIC_FRONTEND_URL`) is the listener's to
    // complete.
    const link = this.prs.linkFor(number);
    return this.changeRequestHooks.runChangeRequestOpened({
      number,
      title: input.title.trim(),
      sourceBranch: input.sourceBranch,
      targetBranch: input.targetBranch,
      openedBy: { id: user.id, email: user.email, name: user.name },
      approvers: approvers.people,
      unresolvedApprovers: approvers.unresolved,
      owners: ownedBy.people,
      unresolvedOwners: ownedBy.unresolved,
      ...(link.urlNote === undefined ? { url: link.url } : {}),
      pushPending,
    });
  }

  /**
   * The distinct people of each eligibility map, as accounts, in one read of
   * the accounts for them all. Each path's eligibility already expands its
   * roles and groups to the addresses the access model names (`emails`), so
   * a person is one address however many paths or roles name them. An
   * address with no account, or with one switched off, and the built-in
   * `everyone` (anyone signed in; nobody can be listed for that), are
   * counted, not handed over. With `everyoneListsNobody`, a path granted to
   * `everyone` contributes that count alone and none of its addresses.
   */
  private async resolvePeople(
    lists: { eligible: EligibleHoldersAtRef; everyoneListsNobody: boolean }[],
  ): Promise<{ people: ChangeRequestPerson[]; unresolved: number }[]> {
    const wanted = lists.map(({ eligible, everyoneListsNobody }) => {
      const addresses = new Set<string>();
      let everyone = false;
      for (const info of eligible?.values() ?? []) {
        const toEveryone = info.roles.includes(EVERYONE_CANONICAL);
        if (toEveryone) everyone = true;
        if (toEveryone && everyoneListsNobody) continue;
        for (const email of info.emails) addresses.add(canonicalEmail(email));
      }
      return { addresses, everyone };
    });
    const all = new Set(wanted.flatMap(({ addresses }) => [...addresses]));
    let accounts = new Map<string, { id: string; email: string; name: string }>();
    if (all.size > 0 && this.accounts) {
      try {
        accounts = await this.accounts.findActiveAccountsByEmail([...all]);
      } catch (err) {
        crLog.warn('the people of a change request could not be read as accounts; the listeners are handed none:', { err });
      }
    }
    return wanted.map(({ addresses, everyone }) => {
      const people: ChangeRequestPerson[] = [];
      let unresolved = everyone ? 1 : 0;
      for (const address of addresses) {
        const account = accounts.get(address);
        if (account) people.push({ id: account.id, email: account.email, name: account.name });
        else unresolved++;
      }
      people.sort((x, y) => x.email.localeCompare(y.email));
      return { people, unresolved };
    });
  }

  /**
   * Refresh an existing change request from its target — re-runs the
   * `target → source` auto-merge so the CR diff reflects what the merge
   * would actually produce against the current target. Conflicts surface
   * as `ChangeRequestConflictsError`; the caller (UI or agent) is expected
   * to route into the resolution flow exactly as on open.
   *
   * Approvals are carried across the merge BY CONTENT: every approval on a
   * file whose bytes the merge left alone is re-pinned to the new head, and
   * only a file the merge actually changed loses its approval (staleness is
   * still `row.headSha !== headSha`, unchanged). Without this, a merge
   * nobody asked for would void every approval on the request — including
   * the files it never touched — and since the dialog now runs this update
   * by itself, every stale request would cost a second round of review.
   * This holds for EVERY caller of the route, agent or UI.
   *
   * Authority: the request's author, or anyone who may apply it — the
   * detail's `viewerCanUpdate`, computed for THIS caller, so the button and
   * the enforcement read one predicate. A conflicting merge is aborted
   * inside `mergeFromOrigin`: nothing is committed or pushed, and the branch
   * is exactly what it was.
   *
   * ONE detail read after the merge. The read before it exists only to
   * decide authority and to name the two branches, so it asks for no patches
   * — that is one git subprocess per changed file it does not spend. The
   * approvals carry-forward runs BEFORE the final read rather than after it,
   * against a head resolved with `resolvePrShas` (two rev-parses) instead of
   * a whole second detail, so the detail that goes back already describes the
   * approvals it carried. What used to be three detail reads is now one.
   */
  async updateFromTarget(
    workspaceId: string,
    user: AuthUser,
    number: number,
  ): Promise<ChangeRequestUpdateResult> {
    // No patches: all this read decides is authority, state and the two
    // branch names. Asking for patch text here would diff every changed file
    // in a request that is about to be merged and read in full anyway.
    const detail = await this.prs.getPrDetail(number, {
      fresh: true,
      workspaceId,
      viewerEmail: user.email,
      patches: false,
    });
    if (!detail) {
      throw new VersionControlValidationError(
        `Change request #${number} not found.`,
        { kind: 'change-request-not-found', number },
      );
    }
    if (detail.state !== 'open') {
      throw new VersionControlValidationError(
        `Change request #${number} is ${detail.state} — only open requests can refresh from target.`,
        { kind: 'change-request-not-open', state: detail.state },
      );
    }
    if (!detail.viewerCanUpdate) {
      throw new VersionControlDomainError(
        'Only the author of this change request, or someone who may apply it, can update it.',
        403,
      );
    }
    // A request the other way round (the target into the source) is open:
    // this update would merge that request's unreviewed changes into its
    // target, the merge `mergeBranch` refuses while it is open, and is
    // refused with the same answer. `openChangeRequest` refuses to open such
    // a pair, so only pairs opened before it did can reach this: asked once,
    // with no lock. A request that is closed while its own update runs is not
    // held open by this, as it was not before: the reverse one could then be
    // opened before the merge below.
    const reverse = await this.openRequestBlockingMerge(detail.base, detail.branch);
    if (reverse !== null) throw new OpenChangeRequestBlocksMergeError(detail.base, detail.branch, reverse);
    // Taken BEFORE the head moves (the pull below can move it too): only a
    // refusal recorded earlier describes the revision this replaces (see
    // `clearApplyFailure`).
    const headMovedAfter = new Date();
    // Freshen the source checkout first, and let a failure stop the Update:
    // merging onto a head behind its own origin branch would leave a local
    // merge commit that then cannot push, stranding it in the workspace. A
    // rebase conflict hands the stranded saves to recovery, as every other
    // pull does, before the refusal reaches the caller.
    //
    // `preserveMerges`: this is the one pull whose unpushed commit may be a
    // MERGE — the update that ran before this one and could not push. A plain
    // rebase replays it as cherry-picks of the target's commits, which drops
    // the target as a parent, so the branch never contains the target's head
    // however many times the update runs. Replayed with `--rebase-merges` it
    // stays a merge and the next push ends the loop.
    //
    // A draft with no checkout holds nothing the remote does not: there is
    // no checkout to freshen and no local commit to strand. Its saves held
    // in the database become its commits first, and the merge below is made
    // in the repository, on its published tip, and published by itself.
    const inStore = await this.writesToStore(workspaceId);
    if (inStore) {
      await this.bundleDraft(detail.branch);
    } else {
      try {
        await this.pullWorkspace(workspaceId, { preserveMerges: true });
      } catch (err) {
        if (err instanceof PullRebaseConflictError) {
          await this.queuePullConflictRecovery(workspaceId, err, user);
        }
        throw err;
      }
    }
    // The head an approval is pinned to is whatever is PUBLISHED on the
    // request's branch — and the pull above may just have moved it: an agent,
    // or the author from another client, can push while this dialog is still
    // reading the detail. Resolve it HERE rather than trusting the
    // `detail.headSha` read before the pull: an approval made against that
    // newer head carries a sha the pre-pull detail does not name, so carrying
    // forward from the stale one would find no rows and void every approval
    // the merge never touched.
    //
    // Best effort, like the carry-forward it feeds: the bookkeeping must never
    // be what stops a request from being brought up to date, so a failed
    // resolve falls back to the sha the detail reported.
    let headBeforeMerge = detail.headSha;
    try {
      const at = await this.git.resolvePrShas(workspaceId, detail.base, detail.branch);
      headBeforeMerge = at.headSha;
    } catch (err) {
      log.warn(
        `could not resolve the published head of change request #${number} before updating it from target; falling back to the head its detail reported`,
        { err },
      );
    }
    const outcome = await this.git.mergeFromOrigin(
      workspaceId,
      detail.branch,
      detail.base,
      user,
    );
    if (outcome.kind === 'conflicts') {
      throw new ChangeRequestConflictsError(detail.branch, detail.base, outcome.paths);
    }
    // Push whenever the CLONE holds a commit origin has not seen — not when
    // THIS merge authored one. The two differ in exactly the case that keeps
    // a request behind for good: an earlier update merged, its push failed,
    // and the merge is sitting in the workspace. That merge already contains
    // the target, so this call's `mergeFromOrigin` reports
    // `alreadyUpToDate` and the old gate skipped the push — leaving the
    // request behind on the remote, and the next open with the same work to
    // do. Asking git what is unpushed retries it instead.
    //
    // A failed probe falls back to the old gate rather than to "push
    // anyway": a push on a clone with nothing to push is a wasted
    // round trip on every single update.
    // (A draft with no checkout has no unpushed commit to carry: its merge was published as it was made.)
    const hasUnpushed = inStore
      ? false
      : await this.git.hasUnpushedCommits(workspaceId).catch((err: unknown) => {
          log.warn(
            `could not tell whether change request #${number} has unpushed commits; falling back to whether this merge authored one`,
            { err },
          );
          return !outcome.alreadyUpToDate;
        });
    if (hasUnpushed) {
      // A refusal answers 409 with the saved-locally sentence and leaves the
      // merge applied in the clone; the probe above makes the next update
      // (or any save on the branch) push it.
      await this.pushWithRecovery(
        workspaceId,
        branchForWorkspaceId(workspaceId),
        `(update from ${detail.base})`,
        user,
      );
    }
    // Where the branch ended up, as PUBLISHED — two rev-parses, not a second
    // detail read. Everything below needs only the sha, and the detail that
    // goes back to the caller is read once, at the end, after the approvals
    // it should describe have been carried.
    let headAfterMerge = headBeforeMerge;
    try {
      const at = await this.git.resolvePrShas(workspaceId, detail.base, detail.branch);
      headAfterMerge = at.headSha;
    } catch (err) {
      log.warn(
        `could not resolve the published head of change request #${number} after updating it from target`,
        { err },
      );
    }
    const headMoved = Boolean(headBeforeMerge) && headAfterMerge !== headBeforeMerge;
    // The source head moved: the refusal described a revision that is gone.
    // `hasUnpushed` counts as well as the sha comparison, and deliberately —
    // a push that just landed moved the published head by definition, and
    // reading the sha to confirm it is a call that can fail. A refusal left
    // standing over a revision nobody can apply any more is the worse error.
    if (headMoved || hasUnpushed) {
      await this.clearApplyFailure(number, { recordedBefore: headMovedAfter });
    }
    // The merge is a commit the APPROVERS did not make. Re-pin their
    // approvals onto the new head for every file whose bytes it left alone —
    // git's own two-dot diff between the two heads is the verdict on which
    // those are. A request that IS up to date is worth far more than the
    // bookkeeping, so a carry that fails does not fail the update: the fresh
    // detail still goes back, with a sentence saying the approvals were not
    // carried, and the carry is owed (see `owedApprovalCarries`).
    //
    // The head moving is the real gate: nothing moved, nothing moved under
    // anyone. It also covers the sha that is not a sha — a resolve that
    // failed onto a detail with no head — which `pathsChangedBetween` and
    // `carryApprovalsForward` would refuse anyway.
    //
    // This runs BEFORE the detail read, not after it. The rows it writes are
    // what the caller's `approvals` must describe, so doing it first means
    // the one read at the end is already correct — where carrying afterwards
    // needed a THIRD read to correct a detail assembled before the rows
    // existed.
    //
    // The same list answers the caller's `updatedPaths`: "which files did
    // this merge change" is one question, and the two answers must not be
    // allowed to differ — a file whose approval was carried (so: untouched)
    // that the dialog then re-read would be the dialog discarding content the
    // server just called unchanged.
    let updatedPaths: string[] = [];
    let approvalCarryNotice: string | undefined;
    if (headMoved) {
      const carry = await this.carryApprovalsAcross(
        number,
        workspaceId,
        headBeforeMerge,
        headAfterMerge,
        'after updating from target',
      );
      if (carry) {
        updatedPaths = carry.changedPaths;
      } else {
        // Which files moved is not known for certain. Say so as "every file
        // this request had", which is every file a caller can already be
        // showing: slow beats a dialog that goes on presenting pre-merge text
        // as current. Anything the merge ADDED is not on the list and does
        // not need to be — no caller has read it yet.
        updatedPaths = (detail.files ?? []).map((f) => f.path);
        approvalCarryNotice = APPROVAL_CARRY_OWED_NOTICE;
      }
    }
    this.prs.invalidateDetailCache(number);
    const refreshed = await this.prs.getPrDetail(number, {
      fresh: true,
      workspaceId,
      viewerEmail: user.email,
    });
    if (!refreshed) {
      throw new VersionControlValidationError(
        `Refreshed change request #${number} but could not re-fetch its detail.`,
      );
    }
    return { ...refreshed, updatedPaths, ...(approvalCarryNotice ? { approvalCarryNotice } : {}) };
  }

  async approveFile(
    number: number,
    path: string,
    user: AuthUser,
    files: ChangedFile[],
    headSha: string,
    baseBranch: string,
    authorIdHash: string | null,
    workspaceId: string,
  ): Promise<FileApproval[]> {
    // Taken BEFORE the approval lands (see `clearApplyFailure`).
    const approvedAfter = new Date();
    const approvals = await this.changeRequestReview.approveFile(
      number,
      path,
      user,
      files,
      headSha,
      baseBranch,
      authorIdHash,
      workspaceId,
    );
    // A recorded approval can answer a GATE refusal only — a conflict or a git
    // error still describes the request — and only once the gate that refused
    // would now pass: approving one file of several leaves the rest waiting,
    // and the refusal naming them still stands. Warnings count too, since an
    // apply without bypass is refused on them.
    if (this.gateWouldPass(number, approvals)) {
      await this.clearApplyFailure(number, { kinds: ['gate'], recordedBefore: approvedAfter });
    }
    this.prs.invalidateDetailCache(number);
    this.events?.emit({
      kind: 'approval-changed',
      number,
      path,
      targetBranch: baseBranch,
      approverUserId: user.id,
      change: 'added',
    });
    return approvals;
  }

  async unapproveFile(
    number: number,
    path: string,
    user: AuthUser,
    files: ChangedFile[],
    headSha: string,
    baseBranch: string,
    authorIdHash: string | null,
    workspaceId: string,
  ): Promise<FileApproval[]> {
    const approvals = await this.changeRequestReview.unapproveFile(
      number,
      path,
      user,
      files,
      headSha,
      baseBranch,
      authorIdHash,
      workspaceId,
    );
    this.prs.invalidateDetailCache(number);
    this.events?.emit({
      kind: 'approval-changed',
      number,
      path,
      targetBranch: baseBranch,
      approverUserId: user.id,
      change: 'removed',
    });
    return approvals;
  }

  /**
   * The folder placeholder a file's revert takes along, or null. When a
   * request removed a folder's last file, the placeholder that keeps the
   * folder came with it (git may even pair them as one rename); reverting the
   * file alone would leave that hidden placeholder as a change nobody can
   * see. So it is reverted too — when the request changed it, and only when
   * that cannot leave the folder with nothing in git: either the file comes
   * back, or the base had the placeholder to restore.
   */
  private async placeholderRevertedWith(
    workspaceId: string,
    mergeBase: string,
    repoRelPath: string,
    changedPaths: string[],
  ): Promise<string | null> {
    if (isFolderPlaceholder(repoRelPath)) return null;
    const slash = repoRelPath.lastIndexOf('/');
    const placeholder = folderPlaceholderPath(slash === -1 ? '' : repoRelPath.slice(0, slash));
    if (!changedPaths.includes(placeholder)) return null;
    if (await this.git.pathExistsAtRef(workspaceId, mergeBase, repoRelPath)) return placeholder;
    return (await this.git.pathExistsAtRef(workspaceId, mergeBase, placeholder)) ? placeholder : null;
  }

  /**
   * Decline ONE file of an open change request: restore its merge-base
   * version on the SOURCE branch (commit + push), so the file drops out of
   * the request's three-dot diff — the same mechanics
   * `preserveBaseRolesYaml` uses to neutralise roles.yaml, offered as a
   * reviewer's verb. Accept-or-revert per file is how a reviewer takes the
   * good half of a proposal without rejecting the whole thing.
   *
   * Authority: write on the file's path per the access tree on
   * `origin/<base>` — for a file that is not moved, exactly the approval
   * predicate, so declining takes the same permission as accepting. A MOVED
   * file's approval also asks its previous path, but declining restores only
   * its path: the request still deletes the previous path, gated as any
   * deletion is. So the two differ either way: a writer of the previous path
   * alone may approve but not decline, and a writer of the path alone may
   * decline before the previous path is settled, when `approveFile` still
   * refuses them. The detail's `viewerCanDecline` reports this rule for a
   * moved file.
   *
   * When the LAST file is reverted the request proposes nothing: it closes
   * itself and its source branch is retired, exactly as a merge would have
   * retired it — a shell of a request pointing at an empty diff serves
   * nobody (see the zero-files dialog state this replaces).
   */
  async revertChangeRequestFile(
    number: number,
    user: AuthUser,
    repoRelPath: string,
  ): Promise<{ closed: boolean; remainingPaths: string[] }> {
    const summary = await this.prs.getPr(number);
    if (!summary) throw new VersionControlDomainError('change request not found', 404);
    if (summary.state !== 'open') {
      throw new VersionControlDomainError('This change request is no longer open.', 422);
    }
    const baseBranch = summary.base;
    const headBranch = summary.branch;
    // Taken BEFORE the head moves (see `clearApplyFailure`).
    const headMovedAfter = new Date();

    // A draft with no checkout: its saves become its commits first, there is
    // no checkout to freshen, and the file is put back by a commit made in
    // the repository on the draft's published tip.
    await this.bundleDraft(headBranch);
    const ws = await this.workspaceService.openForReading(headBranch);
    const inStore = await this.writesToStore(ws.id);
    // Best-effort freshen of the source checkout: the diff below reads origin
    // refs, but the restore commits from the working tree — a stale tree
    // would push non-fast-forward and fail loudly anyway; this just makes
    // that rare. `preserveMerges`: the branch may carry a merge a refused open
    // or update stranded locally, and a plain rebase would flatten it before
    // the revert's push publishes the branch.
    if (!inStore) await this.pullWorkspace(ws.id, { preserveMerges: true }).catch(() => undefined);

    // The verb acts on the request as it is NOW — never a cached file list.
    const paths = await this.git.changedPathsForPr(ws.id, baseBranch, headBranch);
    if (!paths.includes(repoRelPath)) {
      throw new VersionControlDomainError('That file is not part of this change request.', 422);
    }

    const canDecline = await this.accessControl.canWriteAtRef(
      ws.id,
      `origin/${baseBranch}`,
      user.email,
      repoRelPath,
    );
    if (canDecline !== true) {
      throw new VersionControlDomainError(
        'Only someone who may write this file can decline it.',
        403,
      );
    }

    const mergeBase = await this.git.mergeBaseForPr(ws.id, baseBranch, headBranch);
    if (!mergeBase) {
      throw new VersionControlDomainError('These branches share no history to revert to.', 422);
    }

    const placeholder = await this.placeholderRevertedWith(ws.id, mergeBase, repoRelPath, paths);
    const reverted = placeholder ? [repoRelPath, placeholder] : [repoRelPath];

    // Same per-file lock every other editor of this path takes — a concurrent
    // save must not race the restore between write and commit.
    const held: string[] = [];
    let revertError: { reason: unknown } | null = null;
    // A push the host refuses leaves the revert committed on the branch
    // locally; it is answered (409, the saved-locally sentence) only after
    // the locks are released and the request's caches reflect the new head.
    let pushRefused: PushNeedsAgentResolutionError | null = null;
    try {
      for (const p of reverted) {
        const lockPath = `${this.kbDirName}/${p}`;
        const lock = await this.fileLocks.acquire(ws.id, headBranch, lockPath, user);
        if (!lock.acquired) {
          throw new VersionControlDomainError(
            p === repoRelPath
              ? `${repoRelPath} is being edited by ${lock.lock.holderName} — try again once the edit settles.`
              : `The folder of ${repoRelPath} is being changed by ${lock.lock.holderName} — try again once the edit settles.`,
            409,
          );
        }
        held.push(lockPath);
      }
      if (inStore) {
        // One commit for the file and what goes back with it (its folder's
        // placeholder), published whole or not at all: a draft that moved
        // meanwhile is answered with nothing changed.
        await this.git.restorePathsInStore(ws.id, mergeBase, reverted, user, `Revert ${repoRelPath} (declined in change request #${number})`);
      } else {
        for (const p of reverted) {
          await this.git.restorePathFromRef(ws.id, mergeBase, p);
          await this.git.commitFile(
            ws.id,
            user,
            p,
            `Revert ${p} (declined in change request #${number})`,
            true, // skipValidator — this restores an already-validated base version
          );
        }
        try {
          await this.pushWithRecovery(ws.id, headBranch, repoRelPath, user);
        } catch (err) {
          if (!(err instanceof PushNeedsAgentResolutionError)) throw err;
          pushRefused = err;
        }
      }
    } catch (err) {
      revertError = { reason: err };
    }
    // Committed inline — drop the lock rows directly rather than enqueueing
    // a duplicate commit through releaseLock. Each is released on its own, on
    // success and failure alike: one failed release must not leave the other
    // lock held. The revert's own error wins; otherwise a failed release
    // still surfaces, as a single release's did.
    const released = await Promise.allSettled(
      held.map((lockPath) => this.fileLocks.release(ws.id, headBranch, lockPath, user)),
    );
    if (revertError) throw revertError.reason;
    const failedRelease = released.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failedRelease) throw failedRelease.reason;
    this.prs.invalidateDetailCache(number);
    // A refused push moved nothing the request is judged on. A recorded
    // apply failure describes the published head, which is still where it
    // was, so it stays; and the file list reads the published refs, so
    // closing an "empty" request is decided once the push lands.
    if (pushRefused) throw pushRefused;
    // The source head moved: the refusal described a revision that is gone.
    await this.clearApplyFailure(number, { recordedBefore: headMovedAfter });

    const remaining = await this.git.changedPathsForPr(ws.id, baseBranch, headBranch);
    if (remaining.length > 0) {
      // Answered like the file list: the placeholder is not a remaining file.
      return { closed: false, remainingPaths: remaining.filter((p) => !isFolderPlaceholder(p)) };
    }
    // Every change declined → the request proposes nothing.
    await this.closeEmptyChangeRequest(number, user);
    return { closed: true, remainingPaths: [] };
  }

  /**
   * The open change requests that propose files under a KB folder, and
   * whether the caller may take those files out of each — what a folder
   * delete asks before it offers "Delete folder and its proposed changes".
   *
   * The caller may act on a request they authored, on any request as an
   * admin, or on a request whose every proposed file under the folder they
   * may write — per file, not at the folder's top: a subfolder can deny a
   * writer of its parent. The last two are judged on `origin/<base>`, like
   * every other request verb. An access answer that cannot be resolved
   * (null) is a no.
   */
  async changeRequestsUnderFolder(folder: string, user: AuthUser): Promise<FolderChangeRequest[]> {
    const prefix = folderPrefix(folder);
    const open = await this.prs.listOpenPrs({ fresh: true });
    // The list's touched paths are best-effort: a diff it could not read comes
    // back EMPTY, indistinguishable from a request proposing nothing. This
    // answer gates a destructive action, so a request listed empty is read
    // again here, and one whose diff still cannot be read fails the question
    // rather than dropping out of it.
    const resolved = await Promise.all(
      open.map(async (cr) => {
        if (cr.touchedNodePaths.length > 0) return { cr, touched: cr.touchedNodePaths };
        try {
          // Opened to be read: a question of published tips, which makes no checkout of a draft that has none.
          const ws = await this.workspaceService.openForReading(cr.branch);
          return { cr, touched: await this.git.changedPathsForPr(ws.id, cr.base, cr.branch) };
        } catch (err) {
          log.warn(
            `changedPathsForPr failed for #${cr.number} under folder ${printable(folder)}: ${printable(sanitizeError(err))}`,
          );
          throw new VersionControlDomainError(
            `Couldn't read what change request #${cr.number} proposes — try again in a moment.`,
            500,
          );
        }
      }),
    );
    const touching = resolved
      .map(({ cr, touched }) => ({ cr, paths: touched.filter((p) => p.startsWith(prefix)) }))
      .filter((t) => t.paths.length > 0);
    if (touching.length === 0) return [];
    const callerHash = hashEmail(user.email);
    // One admin answer per base branch; the requests almost always share one.
    const baseWorkspaces = new Map<string, Promise<string>>();
    const baseWorkspace = (base: string): Promise<string> => {
      let ws = baseWorkspaces.get(base);
      if (!ws) {
        ws = this.workspaceService.openForReading(base).then((w) => w.id);
        baseWorkspaces.set(base, ws);
      }
      return ws;
    };
    const adminByBase = new Map<string, Promise<boolean>>();
    const adminOn = (base: string): Promise<boolean> => {
      let admin = adminByBase.get(base);
      if (!admin) {
        admin = baseWorkspace(base).then(
          async (wsId) => (await this.accessControl.canWriteAtRef(wsId, `origin/${base}`, user.email, 'roles.yaml')) === true,
        );
        adminByBase.set(base, admin);
      }
      return admin;
    };
    const writerOfAll = async (base: string, paths: string[]): Promise<boolean> => {
      const answers = await this.accessControl.canWriteBatchAtRef(
        await baseWorkspace(base),
        `origin/${base}`,
        user.email,
        paths,
      );
      return answers !== null && paths.every((p) => answers.get(p) === true);
    };

    return Promise.all(
      touching.map(async ({ cr, paths }): Promise<FolderChangeRequest> => {
        const mine = !!cr.authorId && cr.authorId === callerHash;
        const listed = {
          number: cr.number,
          title: cr.title,
          authorName: cr.appAuthor?.name ?? cr.author.name ?? null,
          mine,
          paths,
        };
        if (mine || (await adminOn(cr.base)) || (await writerOfAll(cr.base, paths))) {
          return { ...listed, mayRemove: true };
        }
        return {
          ...listed,
          mayRemove: false,
          reason: `#${cr.number} was proposed by ${cr.appAuthor?.name ?? 'someone else'}; only its author, an admin or someone who can write every file it proposes here can change it.`,
        };
      }),
    );
  }

  /**
   * Take every file under `folder` out of every open change request that
   * proposes one — the request half of "Delete folder and its proposed
   * changes". All-or-nothing on permission: when the caller may not act on
   * even one of the requests, nothing is touched. A request left proposing
   * nothing is withdrawn (closed, its branch retired), exactly as declining
   * its last file would.
   */
  async removeFolderFromChangeRequests(
    folder: string,
    user: AuthUser,
  ): Promise<FolderChangeRequestRemoval[]> {
    const requests = await this.changeRequestsUnderFolder(folder, user);
    const refused = requests.filter((r) => !r.mayRemove);
    if (refused.length > 0) {
      throw new VersionControlDomainError(
        `You can't remove proposed changes from ${refused.map((r) => `#${r.number}`).join(', ')} — only the author, an admin or someone who can write every file it proposes here can.`,
        403,
      );
    }
    const prefix = folderPrefix(folder);

    // Everything that can refuse happens before the first commit, so a
    // refusal leaves every request as it was: each request's source checkout
    // brought up to date (a failed pull stops here — restoring into a stale
    // or conflicted tree could commit the wrong content), its paths read as
    // they are NOW rather than as the list saw them, its merge base found,
    // and every file's lock held.
    const plans: { number: number; branch: string; wsId: string; inStore: boolean; paths: string[]; mergeBase: string | null }[] = [];
    for (const request of requests) {
      const summary = await this.prs.getPr(request.number);
      if (!summary || summary.state !== 'open') continue;
      // A draft with no checkout: its saves become its commits first, so what
      // it proposes is all in its published tip; there is no checkout to bring
      // up to date, and its files are put back by a commit made in the
      // repository on that tip.
      await this.bundleDraft(summary.branch);
      const ws = await this.workspaceService.openForReading(summary.branch);
      const inStore = await this.writesToStore(ws.id);
      try {
        // `preserveMerges`: a merge a refused open or update stranded on the
        // request's branch must survive until the branch's next push.
        if (!inStore) await this.pullWorkspace(ws.id, { preserveMerges: true });
      } catch (err) {
        log.warn(
          `pull failed for #${summary.number} before removing folder ${printable(folder)}: ${printable(sanitizeError(err))}`,
        );
        throw new VersionControlDomainError(
          `#${summary.number} could not be brought up to date, so nothing was removed — try again in a moment.`,
          409,
        );
      }
      const paths = (await this.git.changedPathsForPr(ws.id, summary.base, summary.branch)).filter((p) =>
        p.startsWith(prefix),
      );
      // The permission above was judged on the paths the request proposed
      // then. One proposed since was never judged — a writer of every earlier
      // file need not be one of it — so the request has to be asked about again.
      const unjudged = paths.filter((p) => !request.paths.includes(p));
      if (unjudged.length > 0) {
        throw new VersionControlDomainError(
          `#${summary.number} changed while the folder was being deleted (${unjudged.length === 1 ? unjudged[0] :`${unjudged.length} new files`}), so no proposed changes were removed — try again.`,
          409,
        );
      }
      let mergeBase: string | null = null;
      if (paths.length > 0) {
        mergeBase = await this.git.mergeBaseForPr(ws.id, summary.base, summary.branch);
        if (!mergeBase) {
          throw new VersionControlDomainError(`#${summary.number} shares no history with its target to revert to.`, 422);
        }
      }
      plans.push({ number: summary.number, branch: summary.branch, wsId: ws.id, inStore, paths, mergeBase });
    }

    // Requests can share a source branch, and so a workspace and even a file.
    // The work is grouped per workspace: each file is locked, restored and
    // committed once, and each branch pushed once. One restore can only undo a
    // shared file for requests that agree on what it reverts TO — requests on
    // one branch aimed at targets with different merge bases do not, and one
    // of them would be reported emptied while still proposing the file. That
    // combination is refused here, before anything is locked or changed.
    const byWorkspace = new Map<
      string,
      { wsId: string; branch: string; inStore: boolean; plans: typeof plans; paths: { path: string; mergeBase: string }[] }
    >();
    for (const plan of plans) {
      let group = byWorkspace.get(plan.wsId);
      if (!group) {
        group = { wsId: plan.wsId, branch: plan.branch, inStore: plan.inStore, plans: [], paths: [] };
        byWorkspace.set(plan.wsId, group);
      }
      group.plans.push(plan);
      for (const repoRelPath of plan.paths) {
        const seen = group.paths.find((p) => p.path === repoRelPath);
        if (!seen) {
          group.paths.push({ path: repoRelPath, mergeBase: plan.mergeBase! });
        } else if (seen.mergeBase !== plan.mergeBase) {
          const sharing = group.plans.map((other) => `#${other.number}`).join(', ');
          throw new VersionControlDomainError(
            `${sharing} propose ${repoRelPath} from the same branch against different targets, so it can't be taken out of both at once. Decline it in each request instead.`,
            422,
          );
        }
      }
    }
    const groups = [...byWorkspace.values()];
    const toChange = groups.filter((g) => g.paths.length > 0);

    const held: { wsId: string; branch: string; lockPath: string }[] = [];
    // Every held lock is let go, each on its own: one failed release must not
    // keep the rest held until they expire.
    const releaseAll = async () => {
      for (const h of held.splice(0)) {
        try {
          await this.fileLocks.release(h.wsId, h.branch, h.lockPath, user);
        } catch (err) {
          log.warn(`lock release failed for ${printable(h.lockPath)}: ${printable(sanitizeError(err))}`);
        }
      }
    };
    const pushed: typeof toChange = [];
    let pushFailure: { group: (typeof toChange)[number]; err: unknown } | null = null;
    try {
      for (const group of toChange) {
        for (const { path: repoRelPath } of group.paths) {
          const lockPath = `${this.kbDirName}/${repoRelPath}`;
          const lock = await this.fileLocks.acquire(group.wsId, group.branch, lockPath, user);
          if (!lock.acquired) {
            throw new VersionControlDomainError(
              `${repoRelPath} is being edited by ${lock.lock.holderName} — try again once the edit settles.`,
              409,
            );
          }
          held.push({ wsId: group.wsId, branch: group.branch, lockPath });
        }
      }
      // The git half is ONE operation under one reservation of every checkout
      // involved: it records each HEAD, commits every revert before pushing
      // anything, pushes branch by branch, and undoes what didn't publish (see
      // `GitService.revertPathsAndPush`). A failed restore or commit throws
      // with every request left as it was. Pushes can't be made atomic, so a
      // failed push leaves the requests split into "done" and "untouched", and
      // running the action again finishes the rest.
      const onDisk = toChange.filter((group) => !group.inStore);
      if (onDisk.length > 0) {
        const outcome = await this.git.revertPathsAndPush(
          user,
          onDisk.map((group) => {
            const numbers = group.plans.map((plan) => `#${plan.number}`).join(', ');
            return {
              workspaceId: group.wsId,
              paths: group.paths.map(({ path: repoRelPath, mergeBase }) => ({
                path: repoRelPath,
                ref: mergeBase,
                subject: commitSubject(
                  `Revert ${repoRelPath} (folder deleted; removed from change request ${numbers})`,
                  `Revert ${basenameOf(repoRelPath)} (folder deleted; removed from ${group.plans.length === 1 ? `change request ${numbers}` : `${group.plans.length} change requests`})`,
                ),
                undoSubject: commitSubject(
                  `Undo revert of ${repoRelPath} (folder removal stopped)`,
                  `Undo revert of ${basenameOf(repoRelPath)} (folder removal stopped)`,
                ),
              })),
            };
          }),
        );
        for (const group of onDisk) {
          if (outcome.pushed.includes(group.wsId)) {
            this.noteGitSyncOk(group.wsId, group.branch);
            pushed.push(group);
            for (const plan of group.plans) this.prs.invalidateDetailCache(plan.number);
          } else if (outcome.failed?.workspaceId === group.wsId) {
            this.noteGitSyncFailed(group.wsId, group.branch, outcome.failed.error);
            pushFailure = { group, err: outcome.failed.error };
          }
        }
      }
      // The drafts with no checkout, after the checkouts and only if those all
      // published: each draft's files are put back by ONE commit on its
      // published tip, whatever commits they go back to (its requests may aim
      // at different targets), published whole or not at all. A draft that
      // moved meanwhile is left as it was and stops the rest, as a failed push
      // does: running the action again finishes them.
      for (const group of toChange) {
        if (!group.inStore || pushFailure) continue;
        const numbers = group.plans.map((plan) => `#${plan.number}`).join(', ');
        const from = `folder deleted; removed from ${group.plans.length === 1 ? `change request ${numbers}` : `${group.plans.length} change requests`}`;
        const baseOf = new Map(group.paths.map(({ path: repoRelPath, mergeBase }) => [repoRelPath, mergeBase]));
        const paths = [...baseOf.keys()];
        const subject =
          paths.length === 1
            ? commitSubject(`Revert ${paths[0]} (${from})`, `Revert ${basenameOf(paths[0]!)} (${from})`)
            : `Revert ${paths.length} files (${from})`;
        const body = paths.length === 1 ? '' : `\n\n${paths.map((p) => `- ${p}`).join('\n')}`;
        try {
          await this.git.restorePathsInStore(group.wsId, (p) => baseOf.get(p)!, paths, user, `${subject}${body}`);
          pushed.push(group);
          for (const plan of group.plans) this.prs.invalidateDetailCache(plan.number);
        } catch (err) {
          pushFailure = { group, err };
        }
      }
    } finally {
      await releaseAll();
    }

    const finished = (pushFailure ? pushed : groups).flatMap((group) => group.plans);
    if (pushFailure && finished.length === 0) throw pushFailure.err;
    const results: FolderChangeRequestRemoval[] = [];
    for (const plan of finished) {
      const withdrawn = await this.closeEmptyChangeRequest(plan.number, user);
      // A request still open is read once more, to say why: a file under the
      // folder proposed while this ran (never judged, so left alone), or —
      // proposing nothing at all — a save still landing kept it open.
      let stillProposed: string[] = [];
      let keptForSaves = false;
      if (!withdrawn) {
        try {
          const summary = await this.prs.getPr(plan.number);
          if (summary?.state === 'open') {
            const now = await this.git.changedPathsForPr(plan.wsId, summary.base, summary.branch);
            stillProposed = now.filter((p) => p.startsWith(prefix) && !isFolderPlaceholder(p));
            keptForSaves = now.length === 0;
          }
        } catch (err) {
          log.warn(
            `could not re-read #${plan.number} after removing folder ${printable(folder)}: ${printable(sanitizeError(err))}`,
          );
        }
      }
      results.push({ number: plan.number, removedPaths: plan.paths, withdrawn, stillProposed, keptForSaves });
    }
    if (pushFailure) {
      const failed = pushFailure.group.plans.map((plan) => `#${plan.number}`).join(', ');
      log.warn(
        `push failed for ${failed} removing folder ${printable(folder)}: ${printable(sanitizeError(pushFailure.err))}`,
      );
      throw new VersionControlDomainError(
        `The folder's files were removed from ${finished.map((plan) => `#${plan.number}`).join(', ')}, but ${failed} could not be updated and it and any later requests were left as they were. Run the delete again to finish.`,
        500,
      );
    }
    return results;
  }

  /**
   * DELETE a change request outright: close it (whatever its diff says) and
   * retire its source branch — the request, its proposal, and the branch that
   * carried it are gone in one verb. The request's AUTHOR or an admin, and
   * nobody else: it is the author's own proposal and their own branch to throw
   * away, and it is the moderation verb for a shared deployment. Admin rights
   * resolve the same way every other admin check here does (write on
   * `roles.yaml` at `origin/<base>`, never a local ref); authorship is the
   * STORED `authorId` hash, never anything the caller sends.
   *
   * Stronger than reject, which the changed files' owners may also do and which
   * leaves the branch for a second round. They keep reject and do not get this:
   * an owner must not be able to destroy someone else's text and branch.
   */
  async deleteChangeRequest(number: number, user: AuthUser): Promise<void> {
    const summary = await this.prs.getPr(number);
    if (!summary) throw new VersionControlDomainError('change request not found', 404);
    if (summary.state === 'merged') {
      throw new VersionControlDomainError('This change request has already been applied.', 422);
    }

    // Which `roles.yaml` authorizes this? The base branch's, exactly as every
    // other admin check here. When the base branch itself is gone, this
    // bootstrap (or the at-ref check below) fails; that failure is NOT proven
    // absence, so it never re-keys authorization to some other branch. It
    // kicks the deleted-branch sweep instead: the one mechanism that proves a
    // branch is missing (fresh fetch, then a set lookup) and closes every
    // request stranded by it, this one included. This call still fails; by
    // the next attempt the sweep has either closed the row (nothing left to
    // delete) or shown the base alive, meaning the failure was transient and
    // a retry can succeed.
    let ws: { id: string };
    let isAdmin: boolean | null;
    try {
      ws = await this.workspaceService.getOrCreateForBranch(summary.base);
      // STRICT: the admin check below reads roles.yaml at `origin/<base>`,
      // and on a swallowed fetch failure that ref is whatever the clone last
      // saw — a user whose rights were since revoked would still pass
      // against the stale tree. Authorization never runs against refs of
      // unknown age.
      try {
        await this.workspaceService.ensureRemotesFetched(ws.id, { strict: true });
      } catch {
        throw new VersionControlDomainError(
          `Could not verify the base branch "${summary.base}" — origin was unreachable. Retry in a moment.`,
          409,
        );
      }
      isAdmin = await this.accessControl.canWriteAtRef(
        ws.id,
        `origin/${summary.base}`,
        user.email,
        'roles.yaml',
      );
    } catch (err) {
      this.kickDeletedBranchSweep();
      throw err;
    }
    // null is "the ref did not resolve", not "denied" — and saying "only an
    // admin can do this" to an admin whose base branch is merely unfetchable
    // sent people chasing their role instead of the branch. Kick the sweep
    // (it proves absence itself, with a strict fetch, and closes the
    // stranded rows) and fail with the honest condition; by the next
    // attempt the sweep has either closed the row or shown the base alive.
    if (isAdmin === null) {
      this.kickDeletedBranchSweep();
      throw new VersionControlDomainError(
        `The base branch "${summary.base}" could not be resolved — it may have been deleted, or origin was unreachable. A background check is running; retry in a moment.`,
        409,
      );
    }
    // Authorship is decided from the STORED author hash, never from anything
    // the caller sends. Note what is deliberately NOT short-circuited for an
    // author: the strict fetch and the `null` check above still run. An
    // author's grant needs no `roles.yaml` read, so skipping them would look
    // free — but it would let a delete close the request while the branch
    // removal silently failed against an unreachable origin, and "the shared
    // repository was down, so nothing changed" is the one refusal that has to
    // stay honest.
    const callerIsAuthor = !!(summary.authorId && summary.authorId === hashEmail(user.email));
    if (!callerIsAuthor && isAdmin !== true) {
      throw new VersionControlDomainError("Only the request's author or an admin can delete it.", 403);
    }

    // Close first (idempotent: an already-closed request just skips to the
    // branch retirement). Guarded on `open` so a concurrent merge wins.
    const now = new Date();
    const updated = await this.db
      .update(changeRequests)
      .set({ state: 'closed', closedAt: now, updatedAt: now })
      .where(and(eq(changeRequests.number, number), eq(changeRequests.state, 'open')))
      .returning({ id: changeRequests.id });
    if (updated.length > 0) {
      this.prs.invalidateDetailCache(number);
      this.events?.emit({ kind: 'change-request-rejected', number });
    } else {
      const fresh = await this.prs.getPr(number);
      if (fresh?.state === 'merged') {
        throw new VersionControlDomainError('This change request has already been applied.', 422);
      }
    }
    await this.retireMergedSourceBranch(number, summary.base, user);
  }

  /**
   * The one rule for who may DECIDE an open change request — close it
   * (`rejectChangeRequest`) or rewrite what it asks (`updateChangeRequest`):
   *   - its author (the stored author hash, never anything the caller sends),
   *   - an admin (write on `roles.yaml` at `origin/<base>`), or
   *   - the holder of write on every file it changes at `origin/<base>`
   *     (a moved file's previous path included), i.e. anyone who may merge it.
   * Returns which grant the caller holds, or `null` for none.
   *
   * The grants beyond authorship are read at `origin/<base>`, never a local
   * ref, behind a STRICT fetch: a right revoked a moment ago must not still
   * pass against a stale tree, so an unreachable origin is a worded 409, not
   * a refusal. The path list comes from a fresh detail read, so the rule
   * applies to the current head. A base that cannot be read, or a detail read
   * that fails (one of the request's branches is gone), kicks the
   * deleted-branch sweep; see `kickDeletedBranchSweep`.
   */
  private async changeRequestDecisionGrant(
    number: number,
    user: AuthUser,
    authorIdHash: string | null,
    baseBranch: string,
    resolveWorkspaceId: () => Promise<string>,
  ): Promise<'author' | 'admin' | 'writes-every-file' | null> {
    if (authorIdHash && authorIdHash === hashEmail(user.email)) return 'author';
    const workspaceId = await resolveWorkspaceId();
    // `force` as well as `strict`: `strict` alone trusts a fetch from
    // within the cache window, so a right revoked inside it — with origin
    // down for the refresh — would still pass against the older refs.
    try {
      await this.workspaceService.ensureRemotesFetched(workspaceId, { strict: true, force: true });
    } catch {
      this.kickDeletedBranchSweep();
      throw new VersionControlDomainError(
        `Could not verify the base branch "${baseBranch}" — origin was unreachable. Retry in a moment.`,
        409,
      );
    }
    const isAdmin = await this.accessControl.canWriteAtRef(
      workspaceId,
      `origin/${baseBranch}`,
      user.email,
      'roles.yaml',
    );
    if (isAdmin === true) return 'admin';
    // A base that cannot be read decides nothing further: the per-file check
    // below reads the same tree and would answer the same, after a detail
    // read and a batch lookup done for nothing.
    if (isAdmin === null) {
      this.kickDeletedBranchSweep();
      throw new VersionControlDomainError(
        `The base branch "${baseBranch}" could not be resolved — it may have been deleted, or origin was unreachable. A background check is running; retry in a moment.`,
        409,
      );
    }
    let detail;
    try {
      detail = await this.prs.getPrDetail(number, {
        fresh: true,
        workspaceId,
        viewerEmail: user.email,
        // Only `files[].path` is read below; a patch per file would be one
        // git subprocess each, generated for nothing.
        patches: false,
      });
    } catch (err) {
      this.kickDeletedBranchSweep();
      throw err;
    }
    const writesAll = await writesEveryChangedPath(
      this.accessControl,
      workspaceId,
      `origin/${baseBranch}`,
      user.email,
      detail?.files ?? [],
    );
    return writesAll ? 'writes-every-file' : null;
  }

  /**
   * Change an OPEN request's title and/or description. Who may: the people
   * who may close it — `changeRequestDecisionGrant`, the one rule both verbs
   * share. What a request asks belongs to the same people who may decide it.
   *
   * `description` replaces the body whole — the body is the description and
   * nothing else; `appendDescription` adds a paragraph after it as stored.
   */
  async updateChangeRequest(
    number: number,
    user: AuthUser,
    input: UpdateChangeRequestFields,
  ): Promise<ChangeRequest> {
    const title = input.title === undefined ? undefined : input.title.trim();
    const description = input.description === undefined ? undefined : input.description.trim();
    const appended = input.appendDescription === undefined ? undefined : input.appendDescription.trim();
    if (title === undefined && description === undefined && appended === undefined) {
      throw new VersionControlValidationError('Give a new title, a new description, or both.');
    }
    if (description !== undefined && appended !== undefined) {
      throw new VersionControlValidationError('Give either a new description or text to append to it, not both.');
    }
    if (title !== undefined && title.length === 0) {
      throw new VersionControlValidationError('A change request needs a title; it cannot be empty.');
    }
    if (title !== undefined && title.length > CHANGE_REQUEST_TITLE_MAX) {
      throw new VersionControlValidationError(
        `A change request's title is at most ${CHANGE_REQUEST_TITLE_MAX} characters; this one has ${title.length}.`,
      );
    }
    // A replacement is measured here; an append is measured on what it
    // leaves, inside the transaction, since that depends on the body as
    // stored.
    assertDescriptionFits(description);
    const summary = await this.prs.getPr(number);
    if (!summary) throw new VersionControlDomainError('change request not found', 404);
    assertEditable(summary.state);

    // The grants beyond authorship are read in the base branch's own workspace,
    // resolved only once authorship has not already decided: an author's edit
    // touches no workspace. Any failure to resolve it kicks the deleted-branch
    // sweep, as delete does.
    const grant = await this.changeRequestDecisionGrant(
      number,
      user,
      summary.authorId ?? null,
      summary.base,
      async () => {
        try {
          return (await this.workspaceService.getOrCreateForBranch(summary.base)).id;
        } catch (err) {
          this.kickDeletedBranchSweep();
          throw err;
        }
      },
    );
    if (grant === null) {
      throw new VersionControlDomainError(
        "Only the request's author, an admin, or someone who may approve every file it changes can edit its title and description.",
        403,
      );
    }

    // The body is rewritten from the row as stored, not from the summary read
    // above, inside one transaction holding the row's lock (`FOR UPDATE`) from
    // the read to the write: a merge or close that won the race leaves no open
    // row and refuses the edit instead of being written over, and an edit
    // racing this one waits for it and then applies to the body it left — so
    // two appends racing each other both land. The lock, never a comparison of
    // the stored body, is what serialises them: `body` is encrypted with a
    // fresh IV on every write, so its ciphertext never equals a re-encryption
    // of the same text.
    const updated = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ body: changeRequests.body })
        .from(changeRequests)
        .where(and(eq(changeRequests.number, number), eq(changeRequests.state, 'open')))
        .limit(1)
        .for('update');
      if (!row) return false;
      // The body IS the description: a replacement is written as given, an
      // append goes after the text as stored. An access request's level and
      // note live on their own columns and are never touched by an edit.
      const body =
        appended === undefined
          ? description
          : [row.body.trim(), appended].filter((s) => s.length > 0).join('\n\n');
      // What an append leaves is measured against the same ceiling as a
      // replacement; a refusal here rolls the transaction back and writes
      // nothing.
      assertDescriptionFits(body);
      const written = await tx
        .update(changeRequests)
        .set({
          ...(title !== undefined ? { title } : {}),
          ...(body !== undefined ? { body } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(changeRequests.number, number), eq(changeRequests.state, 'open')))
        .returning({ id: changeRequests.id });
      return written.length > 0;
    });
    this.prs.invalidateDetailCache(number);
    if (!updated) {
      const fresh = await this.prs.getPr(number);
      if (!fresh) throw new VersionControlDomainError('change request not found', 404);
      assertEditable(fresh.state);
      throw new VersionControlDomainError('This change request changed while it was being edited. Retry in a moment.', 409);
    }
    crLog.info(`#${number} title/description edited`);
    this.events?.emit({ kind: 'change-request-edited', number });
    const fresh = await this.prs.getPr(number);
    if (!fresh) throw new VersionControlDomainError('change request not found', 404);
    return fresh;
  }

  /**
   * Close an open change request whose diff has EMPTIED — everything it
   * proposed has since landed on the target, been reverted, or been undone on
   * its own branch — and retire its source branch, exactly as a merge would
   * have. A request pointing at an empty diff serves nobody: reviewers never
   * see it (zero touched paths routes to no one) and the author sees a shell.
   *
   * Called after the last per-file revert, and as a lazy reconcile whenever a
   * detail read observes an open request with no files (the join-requests
   * pattern: derived state, settled on observation). The emptiness check here
   * is AUTHORITATIVE — recomputed, and a diff failure aborts rather than
   * closes, so a transient git error can never eat a live request.
   *
   * An empty diff is not yet an empty request while a save to its branch is
   * still landing: one under a held lock or queued for the commit worker is
   * on disk but not in the diff. Retiring the branch deletes its checkout and
   * that save with it, so such a request stays open — the save commits and it
   * proposes something again, or a later look closes it.
   *
   * Returns true when THIS call closed it.
   */
  async closeEmptyChangeRequest(number: number, user: AuthUser): Promise<boolean> {
    const closed = await this.closeIfEmpty(number, { reason: 'found empty', actor: user.id });
    if (!closed) return false;
    await this.retireMergedSourceBranch(number, closed.base, user);
    return true;
  }

  /**
   * Whether a save to this branch's checkout is still landing: a live file
   * lock (the write is mid-flight) or any queued commit, stuck ones included
   * (their file is still only on disk). An answer that cannot be read is a
   * yes — the caller is about to delete the checkout.
   */
  private savesLandingRefusal(name: string): BranchDeleteBlockedError {
    return new BranchDeleteBlockedError(
      'saves-landing',
      name,
      `"${name}" still has saves waiting to be committed or a file held for editing. Try again once they have landed.`,
    );
  }

  /**
   * A draft with no checkout holds its saves in the database until a bundle
   * commits them (`DraftBundler`): set by the composition root. `bundle`
   * makes them the draft's commits now; `pending` says whether any are held;
   * `writesToStore` whether a write to the workspace is such a save.
   */
  private draftSaves: DraftSavesHook | null = null;

  bundleDraftsWith(draftSaves: DraftSavesHook): void {
    this.draftSaves = draftSaves;
  }

  /**
   * Make `branch`'s saves held in the database its commits now: before what
   * acts on its commits (a request opened, applied or merged, an update from
   * its target, its deletion), as a checkout's queued saves are waited for.
   * A failure to commit them is said, never acted past.
   */
  async bundleDraft(branch: string): Promise<void> {
    if (!this.draftSaves || this.kb.isProtectedBranch(branch)) return;
    await this.draftSaves.bundle(workspaceIdForBranch(branch), branch);
  }

  async bundleChangeRequestSource(number: number): Promise<void> {
    const [row] = await this.db
      .select({ sourceBranch: changeRequests.sourceBranch })
      .from(changeRequests)
      .where(eq(changeRequests.number, number))
      .limit(1);
    if (row) await this.bundleDraft(row.sourceBranch);
  }

  private async savesInFlight(wsId: string): Promise<boolean> {
    try {
      return (
        (await this.fileLocks.hasAnyActive(wsId)) ||
        (await this.pendingCommits.hasAnyForWorkspace(wsId)) ||
        ((await this.draftSaves?.pending(wsId)) ?? false)
      );
    } catch (err) {
      crLog.warn(`could not tell whether saves are landing on ${printable(wsId)} — keeping its request open:`, { err });
      return true;
    }
  }

  /**
   * Close every open change request either of whose branches no longer exists.
   *
   * A change request is a proposal to merge one branch into another, so it
   * needs BOTH. When either is gone — deleted after a manual merge, pruned as
   * abandoned, or left behind by a feature that has itself been removed — the
   * request cannot be read, reviewed, applied or declined. It is not a pending
   * decision, it is a tombstone, and it costs more than tidiness: `listOpenPrs`
   * resolves each open request's changed paths, so every one of these throws
   * `unknown branch` on every poll, filling the log and slowing the list it
   * appears in.
   *
   * The TARGET half is the one that used to be missed, and it was the worse
   * half: a missing source could only ever arrive by a path that also closed
   * the request, while a request whose target had been retired under it was
   * unreadable, undeclinable, undeletable — and invisible here, so it survived
   * every restart.
   *
   * CLOSED, NOT DELETED. The row is evidence — who proposed what, when, and
   * that it was never applied — and it is the only remaining trace once the
   * branch is gone. Closing takes it out of every open list (which is the
   * whole visible problem) while a `state = 'closed'` row can still be read,
   * counted, and reopened by hand. Deleting would make this sweep the one
   * operation in version control that destroys history without a human asking.
   *
   * ONE fetch, then a set lookup. The freshness matters more than the cost:
   * `changedPathsForPr` fails when a branch is missing from THAT
   * workspace's refs, which is not the same thing as missing from origin —
   * a clone that never fetched a branch someone else created reports exactly
   * the same error. Closing on that signal would eat live requests. So the
   * verdict comes from `listBranches({ freshFetch: true })`, which fetches
   * with prune and unions local heads with origin's, on a single workspace.
   *
   * Fails SAFE: any error listing branches abandons the sweep entirely rather
   * than closing anything, because "I could not reach origin" and "the branch
   * is gone" are indistinguishable from the inside and only one of them is a
   * reason to act.
   *
   * Returns how many it closed.
   */
  async closeChangeRequestsWithDeletedBranches(): Promise<number> {
    const open = await this.db
      .select({
        number: changeRequests.number,
        sourceBranch: changeRequests.sourceBranch,
        targetBranch: changeRequests.targetBranch,
      })
      .from(changeRequests)
      .where(eq(changeRequests.state, 'open'));
    if (open.length === 0) return 0;

    let live: Set<string>;
    try {
      live = new Set();
      // Every repository's branches, each listed from its own default branch.
      // One that cannot be listed closes nothing anywhere, as before.
      const others = this.kb.defaultBranches().filter((ref) => ref !== this.kb.defaultBranch);
      for (const defaultBranch of [this.kb.defaultBranch, ...others]) {
        const branches = await this.git.listBranches(workspaceIdForBranch(defaultBranch), {
          freshFetch: true,
          // The list is used to PROVE absence, and the listing's normal
          // degrade-to-stale behaviour would report every branch created since
          // the last good fetch as missing — closing live requests. Strict:
          // a failed fetch throws into the catch below, which closes nothing.
          strictFetch: true,
        });
        for (const b of branches) live.add(b.name);
      }
    } catch (err) {
      crLog.warn('branch sweep skipped — could not list branches:', { err });
      return 0;
    }
    // An empty branch list means something is wrong with the clone, not that
    // every branch in the repo was deleted at once. Refuse to act on it.
    if (live.size === 0) {
      crLog.warn('branch sweep skipped — branch list came back empty');
      return 0;
    }

    let closed = 0;
    for (const cr of open) {
      // Either end being gone makes the request unusable — the detail read
      // resolves the target first, so a missing target fails it just as hard
      // as a missing source, and no other path ever closes those.
      const missing = !live.has(cr.sourceBranch)
        ? cr.sourceBranch
        : !live.has(cr.targetBranch)
          ? cr.targetBranch
          : null;
      if (!missing) continue;
      const now = new Date();
      // Guarded on `state = 'open'`, so a merge or withdraw racing this call
      // wins and this becomes a no-op.
      const updated = await this.db
        .update(changeRequests)
        .set({ state: 'closed', closedAt: now, updatedAt: now })
        .where(and(eq(changeRequests.number, cr.number), eq(changeRequests.state, 'open')))
        .returning({ id: changeRequests.id });
      if (updated.length === 0) continue;
      this.prs.invalidateDetailCache(cr.number);
      this.events?.emit({ kind: 'change-request-rejected', number: cr.number });
      crLog.info(`closed change request #${cr.number}: branch "${missing}" no longer exists`);
      closed++;
    }
    return closed;
  }

  /**
   * How many change requests are open right now.
   *
   * Read by the setup screen's repository-change confirmation, which has to
   * say how many requests the admin is deciding about BEFORE the address is
   * saved. A plain count — nothing here reaches the repository, so it answers
   * just as well for a repository that is already gone.
   */
  async countOpenChangeRequests(): Promise<number> {
    const [row] = await this.db
      .select({ open: sql<number>`count(*)::int` })
      .from(changeRequests)
      .where(eq(changeRequests.state, 'open'));
    return row?.open ?? 0;
  }

  /**
   * Close every open change request because the knowledge-base REPOSITORY was
   * replaced, and answer how many were closed.
   *
   * The admin's own choice on the setup screen: a repository that merely
   * MOVED keeps its requests (the branches came along), while a repository
   * that was REPLACED has none of those branches, so every request points at
   * something this deployment can no longer fetch. Nothing is deleted — the
   * rows stay, closed, carrying `closed_reason = 'repository-replaced'` so
   * the reason survives the person who chose it.
   *
   * Locks held on those branches go with them. Their holder cannot publish
   * the bytes (the branch is not in the new repository) and cannot release
   * the lock by finishing (the request is closed), so the row would sit there
   * refusing the path until its TTL ran out — and a still-connected client's
   * heartbeat keeps pushing that out.
   *
   * The close is ONE statement per pass — `update … where state = 'open'
   * returning` — not a count followed by a row-at-a-time loop. Read first and
   * then written, every request opened while the loop ran would be missed and
   * left open against a branch the new repository does not have. One
   * set-shaped statement cannot miss a row that exists when it runs, and the
   * guard is the statement's own `where`, so a merge or a withdrawal racing it
   * wins and its request is simply not in the returned set.
   *
   * Repeated while a pass still finds something, because a request can be
   * opened BETWEEN passes: the caller has not saved the new address yet, so
   * the deployment is still live and `POST /change-requests` is still being
   * served. Bounded, so a client opening requests in a loop cannot hold the
   * save open forever — what survives the last pass is a request opened after
   * the repository was replaced, which the deleted-branch sweep closes on its
   * own terms.
   */
  async closeOpenChangeRequestsAsRepositoryReplaced(): Promise<number> {
    let closed = 0;
    for (let pass = 0; pass < 5; pass++) {
      const now = new Date();
      const justClosed = await this.db
        .update(changeRequests)
        .set({ state: 'closed', closedAt: now, updatedAt: now, closedReason: 'repository-replaced' })
        .where(eq(changeRequests.state, 'open'))
        .returning({ number: changeRequests.number, sourceBranch: changeRequests.sourceBranch });
      if (justClosed.length === 0) break;
      for (const cr of justClosed) {
        // Best effort, per branch: a lock table that will not answer must not
        // leave the requests half closed — the close is the decision the admin
        // made, and the locks expire on their own within the minute.
        try {
          const released = await this.fileLocks.releaseAllOnBranch(cr.sourceBranch);
          if (released > 0) {
            crLog.info(`released ${released} file lock(s) held on "${cr.sourceBranch}"`);
          }
        } catch (err) {
          crLog.warn(`could not release the file locks on "${cr.sourceBranch}":`, { err });
        }
        // The bytes a release already enqueued belong to the repository that
        // is gone — see `markNeedsAttentionOnBranch`. Taken out of the
        // worker's reach in the same breath as the locks, because dropping a
        // lock is precisely what leaves a row behind.
        try {
          const quarantined = await this.pendingCommits.markNeedsAttentionOnBranch(
            cr.sourceBranch,
            'The knowledge-base repository was replaced while this commit was still queued, so it was never ' +
              'written. The bytes are kept here: the branch it was meant for belongs to the previous repository.',
          );
          if (quarantined > 0) {
            crLog.warn(
              `${quarantined} queued commit(s) on "${cr.sourceBranch}" need attention: the repository was replaced ` +
                'before they landed, so they were not written to the new one.',
            );
          }
        } catch (err) {
          crLog.warn(`could not set aside the queued commits on "${cr.sourceBranch}":`, { err });
        }
        this.prs.invalidateDetailCache(cr.number);
        this.events?.emit({ kind: 'change-request-rejected', number: cr.number });
        closed++;
      }
    }
    if (closed > 0) {
      crLog.info(`closed ${closed} change request(s): the knowledge-base repository was replaced`);
    }
    return closed;
  }

  /**
   * The sweep above, on demand. Boot runs it once (`create-core-server`),
   * which clears requests stranded BEFORE the process started; a branch that
   * goes missing mid-uptime would otherwise keep its requests broken until
   * the next restart. Verbs that hit a failure which MIGHT mean a missing
   * branch kick it here.
   *
   * Detached, because the kicking verb is already surfacing its own error
   * and must not hold its response on a fetch. Coalesced, because the kick
   * sites are user actions that cluster when something is stranded (retry,
   * decline, delete) and one sweep answers all of them. The sweep proves
   * absence itself and fails safe by closing nothing, so a spurious kick
   * costs one fetch and never closes a live request.
   */
  private sweepKick: Promise<void> | null = null;
  private kickDeletedBranchSweep(): void {
    if (this.sweepKick) return;
    this.sweepKick = this.closeChangeRequestsWithDeletedBranches()
      .then((n) => {
        if (n > 0) {
          crLog.info(`on-demand sweep closed ${n} stranded change request${n === 1 ? '' : 's'}`);
        }
      })
      .catch((err) => crLog.warn('on-demand deleted-branch sweep failed:', { err }))
      // Every sweep is followed by the tidy-up, which never throws.
      .then(() => this.tidyAfterSweep())
      .then(() => undefined)
      .finally(() => {
        this.sweepKick = null;
      });
  }

  private tidyRound: Promise<{ closedEmpty: number; removedLeftovers: number }> | null = null;
  private tidyStopped = false;

  /**
   * Stop the tidy-up when the graph stops: no round starts after this, and a
   * round under way stops at its next request or branch. Then
   * {@link drainTidy} waits for it, so it cannot fetch or delete once the
   * pool is ended or a replacement graph owns the same checkout.
   */
  stopTidying(): void {
    this.tidyStopped = true;
  }

  /** Settles once no tidy-up (nor the sweep that leads into one) is running. */
  async drainTidy(): Promise<void> {
    await Promise.allSettled([this.sweepKick, this.tidyRound]);
  }

  /**
   * The work this service wants done at start, for the server-worker to run
   * (see `contracts/state/job.contract.ts`).
   *
   * Closing the change requests whose source branch has been deleted, then
   * the tidy-up: ONCE across the deployment. It clears the requests stranded
   * while nothing was running; several server-workers starting together
   * would each close the same requests and announce each one several times.
   * It runs after the startup phase (the server-worker starts its jobs
   * then), because the sweep's fetch opens the default branch's checkout,
   * which that phase maintains, and on a brand-new deployment the remote is
   * not seeded before it. Nothing waits for it: a slow or unreachable remote
   * must not hold up the server, and the requests it closes have been
   * unusable since their branch went away. It fails safe by closing nothing.
   */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'change-requests-with-deleted-branches',
        runs: 'once',
        run: async (signal) => {
          // Told to stop (this worker no longer holds the lease, or is
          // shutting down): each step that has not started yet is left to
          // the worker that runs the job next.
          if (signal.aborted) return;
          try {
            const n = await this.closeChangeRequestsWithDeletedBranches();
            if (n > 0) crLog.info(`closed ${n} change request${n === 1 ? '' : 's'} with a deleted branch`);
          } catch (err) {
            crLog.warn('deleted-branch sweep failed:', { err });
          }
          if (signal.aborted) return;
          // Then the tidy-up: open requests that propose nothing are closed,
          // and the branches merged requests left behind removed (behind its
          // own setting). Fails safe on a failed fetch, and never throws.
          await this.tidyAfterSweep();
        },
      },
    ];
  }

  /**
   * What follows every sweep for deleted branches — at startup, on a remote
   * sync, after a merge and on demand: first the open requests that propose
   * nothing are closed and their source branch removed
   * ({@link closeEmptyOpenChangeRequests}), then the branches merged requests
   * left behind ({@link retireLeftoverMergedBranches}, behind its own
   * setting). In that order, because closing an empty request is what can
   * free a branch for the second. Never throws; coalesced.
   */
  tidyAfterSweep(): Promise<{ closedEmpty: number; removedLeftovers: number }> {
    if (this.tidyRound) return this.tidyRound;
    if (this.tidyStopped) return Promise.resolve({ closedEmpty: 0, removedLeftovers: 0 });
    this.tidyRound = (async () => {
      const closedEmpty = await this.closeEmptyOpenChangeRequests().catch((err: unknown) => {
        crLog.warn('background close of empty change requests failed:', { err });
        return 0;
      });
      const removedLeftovers = await this.retireLeftoverMergedBranches();
      return { closedEmpty, removedLeftovers };
    })().finally(() => {
      this.tidyRound = null;
    });
    return this.tidyRound;
  }

  /**
   * Close every open change request that proposes nothing, and remove its
   * source branch — what opening such a request's page in the app does
   * (`closeEmptyChangeRequest`), done without anyone opening it. Each is
   * judged from the default branch's workspace against origin's refs, after
   * ONE strict fetch, so no request's branch is cloned for the question; a
   * round whose fetch fails closes nothing. A request whose changes cannot be
   * determined, or with a save still landing on its branch, stays open.
   * Returns how many it closed.
   *
   * The source branch is removed under the same guards as any other
   * deletion: under its lifecycle lock, only with no request open from or
   * into it, with no save landing and no lock grantable on it at that moment,
   * and leased on the tip the request was judged empty at — a commit pushed
   * since is refused by the host instead of deleted unseen.
   */
  async closeEmptyOpenChangeRequests(): Promise<number> {
    const open = await this.db
      .select({ number: changeRequests.number, sourceBranch: changeRequests.sourceBranch })
      .from(changeRequests)
      .where(eq(changeRequests.state, 'open'));
    if (open.length === 0) return 0;
    // Each request is judged from its own repository's default branch.
    const freshOf = this.freshDefaultWorkspaces('background close of empty change requests skipped');
    let closed = 0;
    for (const { number, sourceBranch } of open) {
      if (this.tidyStopped) break;
      try {
        const wsId = await freshOf(sourceBranch);
        if (wsId === null) continue;
        // The fetch can take a while: a stop asked meanwhile holds here too.
        if (this.tidyStopped) break;
        // Read before the request is judged, so the lease below covers
        // anything that reached the branch after the judgement.
        const tip = this.kb.isProtectedBranch(sourceBranch)
          ? null
          : (await this.git.branchState(wsId, sourceBranch, this.defaultBranchFor(sourceBranch))).lastCommit;
        const done = await this.closeIfEmpty(number, {
          workspaceId: wsId,
          fresh: true,
          actor: 'system',
          reason: 'empty in the background sweep',
        });
        if (!done) continue;
        closed++;
        if (tip) await this.retireEmptySourceBranch(wsId, sourceBranch, tip);
      } catch (err) {
        crLog.warn(`background close of change request #${number} failed — leaving it open:`, { err });
      }
    }
    return closed;
  }

  /**
   * Remove the source branch of a request the background sweep just closed
   * as empty, from the default branch's freshly fetched workspace `wsId`.
   * Skips quietly when another request is open from or into it or a save is
   * landing on it; the delete is leased on `tip`. Never throws.
   */
  private async retireEmptySourceBranch(wsId: string, branch: string, tip: string): Promise<void> {
    try {
      await this.branchLifecycle.run(`branch:${branch}`, async () => {
        if ((await this.openChangeRequestOn(branch)) !== null) return;
        await this.fileLocks.whileNoneAcquired(branch, async () => {
          if (await this.savesInFlight(workspaceIdForBranch(branch))) {
            crLog.info(`kept "${branch}" after closing its empty change request: a save is still landing on it`);
            return;
          }
          await this.deleteBranchUnlocked(wsId, branch, SYSTEM_ACTOR, { systemCleanup: true, expectTip: tip });
        });
      });
    } catch (err) {
      crLog.warn(`could not remove "${branch}" after closing its empty change request (non-fatal):`, { err });
    }
  }

  /**
   * Whether the leftover cleanup below runs — the `retireMergedBranches`
   * deployment setting, read at every round so the Deployment page applies
   * without a restart. Set by the composition root; on by default.
   */
  leftoverCleanupEnabled: () => boolean = () => true;

  private leftoverRound: Promise<number> | null = null;

  /**
   * Remove the branches merged change requests left behind: sources of a
   * merge from before the post-merge retirement existed (core-backend 0.5.0),
   * and ones whose retirement failed. What `retireMergedSourceBranch` does
   * after a merge, applied to every merge on record.
   *
   * A branch goes only when ALL hold: it is not protected; it was the source
   * of a merged request; it has no commit that is not on the default branch;
   * no request is open from or into it; its tip is contained in the merge
   * commit recorded for one of those requests — a branch recreated under the
   * same name after the merge is somebody's new draft, and a request with no
   * recorded merge commit proves nothing; and its checkout has no saves
   * landing and no file held. Each is decided and deleted under the branch's
   * lifecycle lock, like the post-merge retirement.
   *
   * Fails SAFE, like the deleted-branch sweep it runs beside: a round whose
   * fetch fails removes nothing, and a branch whose state cannot be read is
   * left. The switch covers this round only; the post-merge retirement is not
   * asked. Never throws. Coalesced, because boot, the remote sync and the
   * on-demand sweep can all start one. Returns how many it removed.
   */
  retireLeftoverMergedBranches(): Promise<number> {
    if (this.leftoverRound) return this.leftoverRound;
    this.leftoverRound = this.retireLeftoverMergedBranchesOnce()
      .catch((err) => {
        log.warn('leftover branch cleanup failed:', { err });
        return 0;
      })
      .finally(() => {
        this.leftoverRound = null;
      });
    return this.leftoverRound;
  }

  private async retireLeftoverMergedBranchesOnce(): Promise<number> {
    if (!this.leftoverCleanupEnabled()) return 0;
    const merged = await this.db
      .select({ sourceBranch: changeRequests.sourceBranch, mergedSha: changeRequests.mergedSha })
      .from(changeRequests)
      .where(eq(changeRequests.state, 'merged'));
    const mergeCommits = new Map<string, string[]>();
    for (const row of merged) {
      if (this.kb.isProtectedBranch(row.sourceBranch)) continue;
      const shas = mergeCommits.get(row.sourceBranch) ?? [];
      if (row.mergedSha) shas.push(row.mergedSha);
      mergeCommits.set(row.sourceBranch, shas);
    }
    if (mergeCommits.size === 0) return 0;

    // Each branch is judged from its own repository's default branch.
    const freshOf = this.freshDefaultWorkspaces('leftover branch cleanup skipped');

    let removed = 0;
    for (const [branch, shas] of mergeCommits) {
      if (this.tidyStopped) break;
      if (shas.length === 0) continue;
      try {
        const wsId = await freshOf(branch);
        if (wsId === null) continue;
        // The fetch can take a while: a stop asked meanwhile holds here too.
        if (this.tidyStopped) break;
        const done = await this.branchLifecycle.run(`branch:${branch}`, async () => {
          const state = await this.git.branchState(wsId, branch, this.defaultBranchFor(branch));
          if (!state.exists || state.lastCommit === null || state.unmergedCommits > 0) return false;
          if ((await this.openChangeRequestOn(branch)) !== null) return false;
          let contained = false;
          for (const sha of shas) {
            if (await this.git.isAncestor(wsId, state.lastCommit, sha).catch(() => false)) {
              contained = true;
              break;
            }
          }
          if (!contained) return false;
          const tip = state.lastCommit;
          return this.fileLocks.whileNoneAcquired(branch, async () => {
            if (await this.savesInFlight(workspaceIdForBranch(branch))) return false;
            await this.deleteBranchUnlocked(wsId, branch, SYSTEM_ACTOR, { systemCleanup: true, expectTip: tip });
            return true;
          });
        });
        if (done) removed++;
      } catch (err) {
        log.warn(`leftover branch cleanup could not remove "${branch}":`, { err });
      }
    }
    if (removed > 0) log.info(`removed ${removed} branch${removed === 1 ? '' : 'es'} left over from merged change requests`);
    return removed;
  }


  /**
   * Reject (close-without-merging) a change request. Who may: the people
   * `changeRequestDecisionGrant` names — its author, an admin, or the holder
   * of write on every file it changes at `origin/<target>`.
   *
   * A caller holding a grant reaches the underlying `cancelPr` as the author
   * (its `authorIdHash` is set to the caller's own hash); one holding none is
   * passed through unchanged, and `cancelPr` refuses it.
   */
  async rejectChangeRequest(
    number: number,
    user: AuthUser,
    state: ChangeRequestState,
    authorIdHash: string | null,
    baseBranch: string,
    workspaceId: string,
  ): Promise<CancelChangeRequestResult> {
    let effectiveAuthorIdHash = authorIdHash;
    // A request that is no longer open is refused by `cancelPr` with its own
    // already-applied / already-cancelled answer; no grant is read for it.
    if (state === 'open') {
      const grant = await this.changeRequestDecisionGrant(
        number,
        user,
        authorIdHash,
        baseBranch,
        async () => workspaceId,
      );
      if (grant !== null) {
        // Spoof so the underlying `cancelPr` authorizes via its viewer-is-
        // author branch. The spoofing is safe because no caller outside this
        // method can construct an `authorIdHash` that matches its own email's
        // hash — `cancelPr` receives the hash via this internal call only.
        effectiveAuthorIdHash = hashEmail(user.email);
      }
    }

    const result = await this.changeRequestReview.cancelPr(
      number,
      user,
      state,
      effectiveAuthorIdHash,
      baseBranch,
      workspaceId,
    );
    this.prs.invalidateDetailCache(number);
    this.events?.emit({ kind: 'change-request-rejected', number });
    return result;
  }

  /**
   * Merge a change request. The underlying `mergePr` does a local
   * `git merge --no-ff` + push; when it hits conflicts it throws
   * `ChangeRequestConflictsError`, which we translate into a structured
   * `conflicts-need-resolution` outcome (carrying the actual conflicting
   * paths) so the agent can resolve them on the source branch and retry.
   *
   * Hard-block and warning gates (PR state, approvals, admin bypass) are
   * still enforced by the underlying `mergePr` — this method just adds
   * the conflict short-circuit on top.
   */
  async mergeChangeRequest(
    number: number,
    user: AuthUser,
    headSha: string,
    approvals: FileApproval[],
    state: ChangeRequestState,
    title: string,
    baseBranch: string,
    workspaceId: string,
    opts?: { bypass?: boolean },
  ): Promise<MergeChangeRequestOutcome> {
    // Conflicts are surfaced by the local merge itself now (with the actual
    // conflicting paths) — no provider "mergeable" pre-check needed.

    // roles.yaml is the file that decides admin membership, and only an admin
    // may edit it (enforced at lock-acquire on protected branches). Feature
    // branches are a free-for-all, so a non-admin CAN edit roles.yaml on their
    // own draft — and a CR merge is the one path that lands draft content on a
    // protected branch. To stop that becoming a privilege-escalation vector, we
    // never let a CR carry a roles.yaml change across the merge: if the CR's
    // roles.yaml differs from the base branch's, we restore the base version on
    // the source branch (commit + push) BEFORE merging, so the merged diff
    // carries no roles.yaml change. roles.yaml is mutable ONLY via the admin
    // App roles surface (itself admin-gated). The rest of the CR merges
    // normally. Best-effort by design is NOT acceptable here — a failure to
    // neutralise must abort the merge, never fall through.
    //
    // A bot is held to this as every account is, and to one thing more,
    // asked inside the merge: every file the merge changes must be one it
    // may write (`assertBotMayWriteMerged`), since no approval of others
    // stands in for its own grants.
    const bot = this.isBot(user.email);
    const preserved = await this.preserveBaseRolesYaml(number, user, baseBranch);

    // When preservation pushed a restore commit, the source-branch head advanced,
    // so the caller's `headSha`/`approvals` (resolved against the pre-preservation
    // head) are now stale — wrong for the merge log's `headShaAtMerge` and for the
    // approval-staleness the gate reads. Re-resolve from the live PR before merging.
    // Fail CLOSED: if the fresh detail can't be loaded we abort rather than fall
    // back to the stale inputs — merging on outdated gate inputs after a
    // security-sensitive rewrite is exactly what this path exists to prevent.
    //
    // The restore commit is the SERVER's, and it touches roles.yaml alone, so
    // the approvals given on the head it replaced are carried across it by
    // content, exactly as an update from the target carries them. From the
    // head the restore REPLACED, as the guard resolved it, not from the
    // caller's `headSha`: if the author pushed in between, the approvals on
    // the caller's head are out of date by that push and stay so. Without the
    // carry every approval on the request went out of date here, seconds after
    // it was given, and the gate below told the approver to approve again
    // files nobody had changed. That happened to every draft cut before the
    // target's roles.yaml last changed: the guard compares the draft's copy
    // with the target's current one, so an old copy counts as a change.
    let mergeHeadSha = headSha;
    let mergeApprovals = approvals;
    if (preserved) {
      const reload = async (): Promise<ChangeRequestDetail> => {
        const fresh = await this.getChangeRequestDetail(number, {
          fresh: true,
          workspaceId,
          viewerEmail: user.email,
        });
        if (!fresh) {
          throw new RolesYamlPreservationError(
            `could not reload change request #${number} after roles.yaml preservation; refusing to merge on stale gate inputs`,
          );
        }
        return fresh;
      };
      let fresh = await reload();
      const replacedHead = preserved.replacedHead;
      if (replacedHead && fresh.headSha && fresh.headSha !== replacedHead) {
        const carry = await this.carryApprovalsAcross(
          number,
          workspaceId,
          replacedHead,
          fresh.headSha,
          'after restoring roles.yaml',
        );
        // The detail above was assembled before the rows existed. Read again
        // only when rows were written; this is the restore path alone.
        if (carry && carry.carried > 0) {
          this.prs.invalidateDetailCache(number);
          fresh = await reload();
        }
      }
      mergeHeadSha = fresh.headSha;
      mergeApprovals = fresh.approvals;
    }

    let result;
    try {
      result = await this.changeRequestReview.mergePr(
        number,
        user,
        mergeHeadSha,
        mergeApprovals,
        state,
        title,
        baseBranch,
        workspaceId,
        {
          ...opts,
          authorize: bot ? (target) => this.assertBotMayWriteMerged(user.email, target) : undefined,
        },
      );
    } catch (err) {
      // The local merge hit conflicts — hand the caller (agent/UI) the actual
      // conflicting paths so they can resolve on the source branch and retry.
      if (err instanceof ChangeRequestConflictsError) {
        return { kind: 'conflicts-need-resolution', conflictedPaths: err.conflictedPaths };
      }
      // The gate is waiting on approvals while a carry is still owed: some of
      // its reasons may name approvals that are out of date only because the
      // server could not copy them, others a file the head move really
      // changed. Say what happened, and name the files the gate waits on.
      // Only that refusal: one that says the request is already merged,
      // closed or empty carries the same `mergeBlockedReasons` and is true as
      // worded. An approver who approves again anyway passes the gate, so
      // this can never hold a request for good.
      if (
        this.owedApprovalCarries.has(number) &&
        err instanceof VersionControlDomainError &&
        err.payload?.awaitingApprovals === true
      ) {
        const paths = err.payload.waitingPaths;
        throw new ApprovalCarryPendingError(Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : []);
      }
      throw err;
    }
    this.owedApprovalCarries.delete(number);
    // The row says `merged` from here, so the cached lists are wrong from
    // here: drop them now, on every server-worker, not after the pull below.
    // The pull is git IO that can take seconds, and for that long a worker
    // holding a cached list would keep serving the request as open while a
    // worker without one already reads it as merged.
    this.prs.invalidateDetailCache(number);
    await this.pullMergeTarget(baseBranch, user, result.mergeCommit ?? null);
    // Again after the pull: a list read in between resolved its touched paths
    // against the tree as it was before the merge arrived in it.
    this.prs.invalidateDetailCache(number);
    this.events?.emit({ kind: 'change-request-merged', number });
    // AFTER the event: the applying UI is waiting on `change-request-merged`,
    // and branch retirement is git IO it must never wait behind. Only at the
    // head the merge landed: a push that reached the branch after the merge
    // read it is on no other branch, and must not be deleted with this one.
    await this.retireMergedSourceBranch(number, baseBranch, user, mergeHeadSha);
    // A merge can empty OTHER open requests into the same target; the sweep's
    // tidy-up closes those. Detached and coalesced, like every kick.
    this.kickDeletedBranchSweep();
    return { kind: 'merged', result };
  }

  /**
   * The merge landed on `origin/<targetBranch>`. Pull the TARGET branch's own
   * workspace so its working tree doesn't fall behind the remote — the file
   * tools serve the working tree (not origin), so without this a read right
   * after a merge misses the just-merged change. Best-effort: the merge already
   * succeeded on origin, so a pull hiccup must not fail the response (a later
   * fetch/pull reconciles).
   */
  private async pullMergeTarget(targetBranch: string, user: AuthUser, mergeCommit: string | null): Promise<void> {
    let targetWorkspaceId: string | undefined;
    /** Whether the pull below already announced the new tree. See the emit after it. */
    let announced = false;
    try {
      const targetWorkspace = await this.workspaceService.getOrCreateForBranch(targetBranch);
      targetWorkspaceId = targetWorkspace.id;
      announced = await this.pullWorkspace(targetWorkspace.id);
    } catch (err) {
      // Still best-effort for the merge response (the merge already landed
      // on origin) — but a rebase CONFLICT here means the target workspace
      // is stranded (local commits vs origin, never self-heals), so queue
      // the background recovery ladder before shrugging. A conflict can
      // only have come from the pull, so the workspace id is always set on
      // this arm — the guard just satisfies the narrowing.
      if (err instanceof PullRebaseConflictError && targetWorkspaceId) {
        await this.queuePullConflictRecovery(targetWorkspaceId, err, user);
      }
      mergeLog.warn(`post-merge pull of target "${targetBranch}" failed — its workspace may be momentarily behind origin`, {
        err,
      });
    }
    // THE MERGE ITSELF CHANGED THE TREE, and the pull above almost never says
    // so. Both callers — applying a change request, and an agent merging a
    // branch — run `git merge --no-ff` in this very workspace and push the
    // result, so by the time we pull, the clone is already at origin: the pull
    // reports "up to date", `treeChanged` is false, and nothing is announced —
    // while the working tree holds a `.tool` or a `SKILL.md` that was not
    // there a second ago.
    //
    // Nothing else covers it. `change-request-merged` carries no branch and no
    // workspace, so the catalog subscriber cannot act on it; a later
    // `POST /api/sync/<branch>` answers "up-to-date" without pulling, for the
    // same reason. So an approved tool stayed invisible — to every open MCP
    // connection and every browser — until some unrelated write to the default
    // branch happened to drop the caches, or the catalogs' own TTL ran out.
    // That is the merge path of "whichever path made the commit".
    //
    // Emitted only when the pull did not already: on the rare path where the
    // clone WAS behind (someone else pushed between the merge and the pull),
    // the pull announced the same tree and a second event buys a duplicate
    // re-scan and a duplicate browser refetch.
    //
    // A pull that FAILED is still announced, and that is not a guess about a
    // tree nobody reconciled. The merge ran in THIS workspace — the target
    // branch's own, resolved above — before pushing, so the merged bytes were
    // on that disk before the pull was attempted, and a pull that could not
    // run cannot un-merge them. (For a change request, `targetBranch` is the
    // branch the merge acted on: `preserveBaseRolesYaml` refuses the merge
    // outright if it disagrees with the request's own base.) The failure the
    // pull reports is about OTHER people's commits not arriving, which leaves
    // the catalogs no staler than they were.
    //
    // With the merge commit known, the announcement is the merge's own, on
    // any branch: the tree and every path it changed (`announceMerge`), so a
    // page open on a file the merge deleted says so. Without one (nothing was
    // merged, or the caller could not tell) only the default branch's tree is
    // announced, for the catalogs.
    if (!targetWorkspaceId) return;
    if (mergeCommit) {
      await this.announceMerge(targetWorkspaceId, targetBranch, mergeCommit, user, { treeAnnounced: announced });
    } else if (!announced && this.kb.isDefaultBranch(targetBranch)) {
      this.events?.emit({ kind: 'fs-tree-changed', workspaceId: targetWorkspaceId, branch: targetBranch });
    }
  }

  /**
   * A merge commit landed on `branch`: say so to everyone watching it, as a
   * sync says a pull. The tree event refreshes every file explorer (and, on the
   * default branch, drops the catalogs); one `file-changed` per path the merge
   * changed makes a page open on one of them read it again, so a file the
   * merge DELETED shows "This file was deleted" instead of its old content,
   * named after the person who merged. Capped as a sync is: past the cap the
   * tree event alone carries the news.
   *
   * The merge has landed whatever happens here, so a failure to list its paths
   * does not fail the merge: it is logged, and the tree event still goes.
   */
  private async announceMerge(
    workspaceId: string,
    branch: string,
    mergeCommit: string,
    user: AuthUser,
    opts: { treeAnnounced?: boolean } = {},
  ): Promise<void> {
    let paths: string[] = [];
    try {
      paths = await this.git.pathsChangedByCommit(workspaceId, mergeCommit);
    } catch (err) {
      mergeLog.warn(`could not list the paths merge ${mergeCommit} changed on "${branch}"; announcing its tree only`, {
        err: sanitizeError(err),
      });
    }
    if (!opts.treeAnnounced) this.events?.emit({ kind: 'fs-tree-changed', workspaceId, branch });
    this.announcePaths(workspaceId, branch, paths, mergeCommit, user);
  }

  /**
   * One `file-changed` per repo-relative path a sync or a merge brought onto
   * `branch`, so a page open on one reads it again, or says it was deleted.
   * Nothing past the cap: the tree event the caller sent carries that news.
   */
  private announcePaths(
    workspaceId: string,
    branch: string,
    paths: readonly string[],
    newSha: string,
    by: { id: string; name: string },
  ): void {
    if (paths.length > VersionControlService.SYNC_FILE_EVENT_CAP) return;
    for (const p of paths) {
      this.events?.emit({
        kind: 'file-changed',
        workspaceId,
        branch,
        path: `${this.kbDirName}/${p}`,
        newSha,
        byUserId: by.id,
        byUserName: by.name,
      });
    }
  }

  /**
   * How long `mergeBranch` waits for the source's queued commits, and how
   * often it asks. The worker polls every half second and a commit takes a few
   * seconds; twenty seconds of waiting is an outage, not latency.
   *
   * Twenty, not thirty, because of who is waiting on THIS call: an agent over
   * `/api/mcp` reaches the tool through `@utcp/http`, whose request timeout is
   * a fixed 30 seconds (its call-template schema drops any `timeout` field).
   * The wait plus the merge after it (fetch, merge, push) must fit inside
   * that, or the agent hears "timeout of 30000ms exceeded" instead of the
   * `pending-commits` answer this wait exists to give. Mutable for tests only.
   */
  mergeWaitForPendingCommits = { timeoutMs: 20_000, pollMs: 250 };

  /**
   * Wait until no commit is queued on `branch`, or the bound runs out. A
   * commit escalated to a person ends the wait at once: nothing will land it.
   * Before that answer is given, the escalated rows whose save has nothing
   * left to push are cleared (`clearEscalatedCommits`), once per call and
   * within the same bound (a check that runs out of it keeps its rows), and
   * the queue is asked again: a row still there (its change missing, or not
   * checkable) refuses the merge, and comes back in `stuck`, from the same
   * read that decided the refusal.
   *
   * Polls the queue rather than draining it: the worker's own per-workspace
   * serialization stays the only writer to the clone, and the row is deleted
   * only after its push, so "no row" means the remote holds the commit.
   */
  private async awaitPendingCommits(branch: string): Promise<
    | { ok: true }
    | { ok: false; pending: number }
    | { ok: false; pending: number; needsAttention: string; stuck: Array<{ workspaceId: string; path: string }> }
  > {
    // A draft's saves held in the database are made its commits now; a checkout's queue is waited for below.
    await this.bundleDraft(branch);
    const { timeoutMs, pollMs } = this.mergeWaitForPendingCommits;
    const deadline = Date.now() + timeoutMs;
    let cleared = false;
    for (;;) {
      const { queued, stuck, needsAttention } = await this.pendingCommits.queuedOnBranch(branch);
      if (needsAttention !== null && !cleared) {
        await this.clearEscalatedCommits(branch, deadline);
        cleared = true;
        continue;
      }
      if (needsAttention !== null) return { ok: false, pending: queued + stuck.length, needsAttention, stuck };
      if (queued === 0) return { ok: true };
      if (Date.now() >= deadline) return { ok: false, pending: queued };
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
    }
  }

  /**
   * Remove the rows escalated to `needs_attention` (on `branch`, or on every
   * branch) whose save has nothing left to push: the file is the same in the
   * working copy as at HEAD, and the shared repository holds HEAD's version of
   * it (`GitService.unpublishedPaths`, one fetch and one reservation per
   * working copy). A row whose workspace has no checkout is removed too, its
   * checkout's folder shown absent (`IWorkspaceService.workingCopyOf`): a
   * deleted branch, or a draft whose checkout was given back, which happens
   * only once nothing in it is missing from the repository. No working copy
   * is left that could hold its bytes; a folder that cannot be read, or one
   * that is there and is no working copy, is not absent. Every
   * other row is kept — its change is missing, or the check could not be
   * made. A person lands any kept row by saving the file again, and this
   * check then finds it settled.
   *
   * What marked the row makes no difference, the knowledge-base repository
   * being replaced or moved included: such a row is checked against the
   * working copy that took the old one's place, and cleared by the same rule.
   * The copy that was set aside is kept on disk and is not read here, so what
   * only it holds stays there with no row pointing at it (an accepted
   * consequence: Specification, Decision 5).
   *
   * Asked before a merge out of a branch is refused over such rows, and once
   * at startup. Never throws: a working copy that cannot be checked keeps its
   * rows and is logged, and so does one not checked by `deadline` (epoch ms;
   * the merge's wait passes its own). Every wait in here ends at the
   * deadline, not the git check alone: reading the rows, asking where a
   * working copy is, checking it, and removing the rows found settled. None
   * of these is started once the deadline has passed: the rows of a copy not
   * reached are kept, and so are rows found settled too late for their
   * removal to start (the next check finds them settled again). One started
   * in time may finish after its wait. A late answer to a read or a check is
   * not used. A removal that lands late has removed its rows all the same,
   * and each is logged then as it would have been; one that never lands
   * leaves them for the next check. Each removal is one log line
   * and no notice; the notice went out when the row was marked. `pending`
   * and `running` rows are never read or touched here.
   *
   * The check and the delete are not one reservation, and need not be: a
   * `needs_attention` row is driven by nobody, so nothing can change what it
   * stands for in between, and a save of the same file made meanwhile is a
   * row of its own that carries those bytes.
   */
  async clearEscalatedCommits(branch?: string, deadline = Number.POSITIVE_INFINITY): Promise<void> {
    let rows: PendingCommit[];
    try {
      rows = await beforeDeadline(() => this.pendingCommits.listNeedsAttention(branch), deadline);
    } catch (err) {
      log.warn('could not read the stuck saves; none cleared:', { err: sanitizeError(err) });
      return;
    }
    const groups = new Map<string, PendingCommit[]>();
    for (const row of rows) {
      const key = `${row.workspaceId}\u0000${row.branch}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const done: string[] = [];
    // Through the contract: where a working copy is, is the workspace module's answer.
    const workingCopies: Pick<IWorkspaceService, 'workingCopyOf'> = this.workspaceService;
    // And what a working copy has yet to publish is the git contract's.
    const published: Pick<IGitService, 'unpublishedPaths'> = this.git;
    let unreached = 0;
    for (const group of groups.values()) {
      const { workspaceId, branch: rowBranch } = group[0]!;
      if (Date.now() >= deadline) {
        unreached += group.length;
        continue;
      }
      try {
        const copy = await beforeDeadline(() => workingCopies.workingCopyOf(workspaceId), deadline);
        const unpublished = copy === 'gone'
          ? new Set<string>()
          : await beforeDeadline(
              () => published.unpublishedPaths(workspaceId, rowBranch, group.map((r) => r.path)),
              deadline,
            );
        done.push(...group.filter((r) => !unpublished.has(r.path)).map((r) => r.id));
      } catch (err) {
        log.warn(
          `could not check ${group.length} stuck save(s) on ${printable(rowBranch)} in workspace ${printable(workspaceId)}; kept:`,
          { err: sanitizeError(err) },
        );
      }
    }
    if (unreached > 0) log.warn(`ran out of time before checking ${unreached} stuck save(s); kept`);
    if (done.length === 0) return;
    if (Date.now() >= deadline) {
      log.warn(`ran out of time before removing ${done.length} stuck save(s) found settled; kept`);
      return;
    }
    const logCleared = (removed: PendingCommit[]): void => {
      for (const row of removed) {
        log.info(
          `cleared a stuck save with nothing left to push: branch=${printable(row.branch)} ` +
            `path=${printable(row.path)} queued=${row.queuedAt.toISOString()}`,
        );
      }
    };
    try {
      logCleared(await beforeDeadline(() => this.pendingCommits.removeEscalated(done), deadline, logCleared));
    } catch (err) {
      if (err instanceof OutOfTime) {
        log.warn(
          `could not remove the stuck saves found settled in time (${done.length}); ` +
            'not waited for, and logged like any other if the removal still lands',
        );
      } else {
        log.warn('could not remove the stuck saves found settled; kept:', { err: sanitizeError(err) });
      }
    }
  }

  /**
   * The `pending-commits` answer of a merge out of `branch` or an update of
   * it, built in this one place for both. When escalated rows refused it,
   * `stuck` names their files (the rows the wait read, no second query): at
   * most ten `user` may read, sorted, and how many more there are. Every
   * stuck save is a file of the repository and is asked of its read rules,
   * whichever way its row spells it: from the workspace (`<kb dir>/…`) or,
   * as a pull conflict's row does, from the repository's root. A file `user`
   * may not read, or whose verdict could not be had, is counted and never
   * named.
   */
  private async pendingCommitsRefusal(
    user: AuthUser,
    branch: string,
    waited: Exclude<Awaited<ReturnType<VersionControlService['awaitPendingCommits']>>, { ok: true }>,
    retry: 'merge' | 'update',
  ): Promise<PendingCommitsRefusal> {
    if (!('needsAttention' in waited)) {
      return {
        kind: 'pending-commits',
        branch,
        pending: waited.pending,
        message: `${waited.pending} write(s) on "${branch}" are still being committed. Nothing was merged. Retry the ${retry} shortly.`,
      };
    }
    const rows = waited.stuck;
    const all = [...new Set(rows.map((r) => r.path))].sort();
    const readable = new Set<string>();
    for (const workspaceId of new Set(rows.map((r) => r.workspaceId))) {
      const mine = [...new Set(rows.filter((r) => r.workspaceId === workspaceId).map((r) => r.path))];
      // The path the read rules know each one by.
      const inRepo = new Map(mine.map((p) => [p, toKbRelative(p, this.kb.kbDirName) ?? p]));
      try {
        const verdict = await this.accessControl.canReadBatch(workspaceId, user.email, [...new Set(inRepo.values())]);
        for (const p of mine) if (verdict.get(inRepo.get(p)!) === true) readable.add(p);
      } catch (err) {
        log.warn('could not resolve read access to the stuck saves; none named:', { err: sanitizeError(err) });
      }
    }
    const files = all.filter((p) => readable.has(p)).slice(0, 10);
    return {
      kind: 'pending-commits',
      branch,
      pending: waited.pending,
      needsAttention: waited.needsAttention,
      stuck: { files, more: all.length - files.length },
      message:
        `A save on "${branch}" failed and the shared repository is not known to hold it: ${waited.needsAttention} ` +
        `Nothing was merged. Tell the user: saving each file in \`stuck\` again lands it, then ${retry} again.`,
    };
  }

  /** The one question `mergeBranch` refuses on: is a request from `source` into `target` open? */
  private async openRequestBlockingMerge(sourceBranch: string, targetBranch: string): Promise<number | null> {
    const [open] = await this.db
      .select({ number: changeRequests.number })
      .from(changeRequests)
      .where(
        and(
          eq(changeRequests.sourceBranch, sourceBranch),
          eq(changeRequests.targetBranch, targetBranch),
          eq(changeRequests.state, 'open'),
        ),
      )
      .limit(1);
    return open ? open.number : null;
  }

  async mergeBranch(user: AuthUser, givenSource: string, givenTarget: string): Promise<MergeBranchOutcome> {
    const [sourceBranch, targetBranch] = this.inOneRepository(givenSource, givenTarget);
    if (sourceBranch === targetBranch) {
      throw new VersionControlValidationError(`\`source\` and \`target\` are both "${sourceBranch}" — name two different branches.`);
    }

    // Asked once BEFORE waiting, so a merge the open request forbids is refused
    // at once rather than after the source's commits have landed. Not the
    // answer that counts — that one is asked again under the locks below.
    const openBefore = await this.openRequestBlockingMerge(sourceBranch, targetBranch);
    if (openBefore !== null) throw new OpenChangeRequestBlocksMergeError(sourceBranch, targetBranch, openBefore);

    // Writes are committed asynchronously: a write tool answers once the bytes
    // are on disk and the pending-commits worker commits and pushes them a few
    // seconds later. The merge below merges what the REMOTE holds of the
    // source, so issued in those seconds it would find nothing new and land
    // nothing. Wait for them first — OUTSIDE the lifecycle locks, which guard
    // creating, deleting and opening requests on these branches, and must not
    // be held for seconds of waiting on a queue.
    const settled = await this.awaitPendingCommits(sourceBranch);
    if (!settled.ok) return this.pendingCommitsRefusal(user, sourceBranch, settled, 'merge');

    // Under the lifecycle lock of BOTH branches, the same protocol
    // `openChangeRequest` follows — and for the same window. That method holds
    // these keys across its whole check-then-insert (an auto-merge and a push,
    // seconds of it), so the "no open request" answer below is only sound
    // while they are held: a bare read would let a person open the request
    // mid-merge and the agent would land its content anyway, which is the one
    // thing this tool exists to prevent. `runOnBranchPair` drops a protected
    // branch's key at either end; a draft source's key is held, and every
    // competing request from this source takes it too.
    return this.runOnBranchPair(sourceBranch, targetBranch, async () => {
      // A change request lands through its own gate. Only the request's OWN direction is
      // blocked: the target merged into the source is how a draft under review
      // stays current, and that must keep working while the request is open.
      const open = await this.openRequestBlockingMerge(sourceBranch, targetBranch);
      if (open !== null) throw new OpenChangeRequestBlocksMergeError(sourceBranch, targetBranch, open);

      // Into a draft with no checkout the merge is made in the repository, on
      // the draft's published tip, and published by itself: the draft's saves
      // are made its commits first (a checkout refuses a merge over edits not
      // shared yet; here they are shared now), and no checkout is made.
      if (!this.kb.isProtectedBranch(targetBranch)) {
        const read = await this.workspaceService.openForReading(targetBranch);
        if (await this.writesToStore(read.id)) {
          await this.bundleDraft(targetBranch);
          if (!(await this.git.remoteBranchExists(read.id, sourceBranch))) {
            throw new VersionControlValidationError(`No branch named "${sourceBranch}" on the shared remote.`);
          }
          const outcome = await this.git.mergeIntoBranch(read.id, targetBranch, sourceBranch, user, {
            subject: `Merge ${gitBranchOf(sourceBranch)} into ${gitBranchOf(targetBranch)}`,
            body: `Merged via Bevel by ${user.name} <${user.email}>`,
          });
          if (outcome.kind === 'conflicts') return { kind: 'conflicts-need-resolution', conflictedPaths: outcome.unresolved };
          if (outcome.kind === 'nothing-to-merge') return { kind: 'nothing-to-merge', sha: outcome.sha };
          await this.announceMerge(read.id, targetBranch, outcome.sha, user);
          return { kind: 'merged', sha: outcome.sha };
        }
      }

      // The merge runs in the target's own workspace, like a change request's.
      const targetWorkspaceId = (await this.workspaceService.getOrCreateForBranch(targetBranch)).id;
      if (!(await this.git.remoteBranchExists(targetWorkspaceId, sourceBranch))) {
        throw new VersionControlValidationError(`No branch named "${sourceBranch}" on the shared remote.`);
      }

      const result = await this.git.mergeChangeRequest(
        targetWorkspaceId,
        sourceBranch,
        targetBranch,
        {
          subject: `Merge ${gitBranchOf(sourceBranch)} into ${gitBranchOf(targetBranch)}`,
          body: `Merged via Bevel by ${user.name} <${user.email}>`,
        },
        user,
        {
          // The merge resets that workspace to the published target tip, which
          // would throw away edits still on their way out. Refuse until they
          // are shared — asked inside the merge's own reservation, so a save
          // cannot land between the question and the reset.
          requireCleanTarget: true,
          // Into a protected branch, a merge is a commit of every file it
          // changes: allowed only for a caller who could commit each of them
          // directly (the same at-HEAD rule the write lock applies). The hook
          // runs inside that reservation too, against the target tip this
          // merge is built on rather than a workspace HEAD that may be behind
          // it — so the rules read are the ones the merge is about to change.
          //
          // `changedPaths` is the authorizing set: roles.yaml kept (unlike a
          // change request's merge, nothing strips it here — so its presence
          // is what the hook refuses on) and both sides of a rename, since the
          // old name is a file this merge deletes.
          authorize: this.kb.isProtectedBranch(targetBranch)
            ? async (target) => {
                const { sha, changedPaths } = target;
                if (changedPaths.length === 0) return;
                // roles.yaml never changes through a merge. A change request's
                // merge restores the target's copy on the source first
                // (`preserveBaseRolesYaml`): a draft is a free-for-all, and the
                // merge is what lands its content on a protected branch. This
                // path lands draft content the same way, so it refuses rather
                // than authorizing — even an admin, who could write the file
                // directly, gets the app's roles surface for that, where the
                // file is validated (parsable, groups that exist); the agent's
                // own write tools refuse it under the same guard. A merged
                // roles.yaml would bypass both, on the one file the access
                // model cannot survive being wrong.
                if (changedPaths.includes('roles.yaml')) {
                  throw new VersionControlDomainError(
                    `"${targetBranch}" is protected and this merge would change its roles.yaml. ` +
                      `Roles never change through a merge: restore roles.yaml on "${sourceBranch}" to the version on ` +
                      `"${targetBranch}" and merge again, and ask the user to change roles in the app.`,
                    403,
                    { kind: 'protected-merge-changes-roles', targetBranch, sourceBranch },
                  );
                }
                const allowed = await this.accessControl.canWriteBatchAtRef(
                  targetWorkspaceId,
                  sha,
                  user.email,
                  changedPaths,
                );
                const denied = allowed ? changedPaths.filter((p) => !allowed.get(p)) : [];
                if (denied.length === 0) return;
                throw new VersionControlDomainError(
                  `"${targetBranch}" is protected and you cannot commit directly to it: ` +
                    `${denied.length} changed file(s) are outside your write access (${denied.join(', ')}). ` +
                    `Open a change request from "${sourceBranch}" into "${targetBranch}" and ask the user to review it in the app.`,
                  403,
                  { kind: 'protected-merge-target', targetBranch, deniedPaths: denied },
                );
              }
            : undefined,
        },
      );
      if (result.kind === 'conflicts') {
        return { kind: 'conflicts-need-resolution', conflictedPaths: result.paths };
      }
      await this.pullMergeTarget(targetBranch, user, result.mergeCommit);
      // No merge commit: the target already held everything on the source, and
      // `sha` is its unchanged tip. Reported as such — a `merged` that applied
      // nothing is what sent agents on as if their write had landed.
      if (result.mergeCommit === null) return { kind: 'nothing-to-merge', sha: result.sha };
      // What landed on the target may have emptied open requests into it.
      this.kickDeletedBranchSweep();
      return { kind: 'merged', sha: result.sha };
    });
  }

  /**
   * Start an apply attempt on `number` and return its token. Only the latest
   * attempt may record a refusal: when two people apply the same request at
   * once, an older attempt that finishes last must not overwrite the newer
   * one's verdict. In-process, like the detail and list caches this reads with.
   * Every attempt must be ended with `endApplyAttempt`.
   */
  beginApplyAttempt(number: number): number {
    const attempt = ++this.applyAttemptSeq;
    this.applyAttempts.set(number, attempt);
    return attempt;
  }

  /**
   * An attempt finished. Its entry leaves only if no newer attempt replaced it;
   * an older attempt ending later then finds no entry and records nothing,
   * because its token can never match one issued again.
   */
  endApplyAttempt(number: number, attempt: number): void {
    if (this.applyAttempts.get(number) === attempt) this.applyAttempts.delete(number);
  }

  /**
   * Persist why an apply did not land and tell every session. The apply route
   * already answers the clicker directly (user-scoped `merge-failed`); this is
   * for everyone else who can see the still-open request — above all its
   * author, who otherwise sees it pending forever with no word of the refusal.
   * The event carries only the number: the reason is read back through the
   * list and detail endpoints, so a session that misses the event gets the
   * same answer on its next fetch.
   *
   * Returns false, writing and announcing nothing, when a newer attempt has
   * started since `attempt` or the request is no longer open (a concurrent
   * apply landed it) — a refusal nobody can act on must not reach anyone.
   */
  async recordApplyFailure(
    number: number,
    failure: { reason: string; kind: ChangeRequestApplyFailureKind; at?: Date },
    user: AuthUser,
    attempt: number,
  ): Promise<boolean> {
    if (this.applyAttempts.get(number) !== attempt) return false;
    const at = failure.at ?? new Date();
    // Who could not apply it (`writeNamingActor`: a bot at the address its row has now;
    // the bot alone is named, so an erased maker does not refuse the note).
    const updated = await writeNamingActor(this.db, user, async (q, by) =>
      q
        .update(changeRequests)
        .set({
          applyFailureReason: sanitizeError(failure.reason, { maxLen: APPLY_FAILURE_MAX_LEN }),
          applyFailureConflicts: failure.kind === 'conflicts',
          applyFailureKind: failure.kind,
          applyFailedAt: at,
          applyFailedByName: user.name,
          applyFailedByEmailBidx: by,
        })
        // The write itself refuses to go backwards: the attempt map above is an
        // early exit within this process, but an older UPDATE still in flight (or
        // one from another replica) must never replace a newer refusal.
        .where(
          and(
            eq(changeRequests.number, number),
            eq(changeRequests.state, 'open'),
            or(isNull(changeRequests.applyFailedAt), lt(changeRequests.applyFailedAt, at)),
          ),
        )
        .returning({ number: changeRequests.number }),
      { namesMaker: false },
    );
    if (updated.length === 0) return false;
    this.prs.invalidateDetailCache(number);
    this.events?.emit({ kind: 'change-request-apply-failed', number });
    return true;
  }

  /**
   * Forget a request's recorded refusal because a change made it obsolete.
   * Otherwise the request keeps saying "<name> could not apply this: Waiting on
   * approval…" after the approval arrived, with nothing dating it.
   *
   * WHICH refusals a change makes obsolete is `kinds`: an approval answers only
   * the gate — a conflict or a git error is untouched by it and must keep
   * saying so — while a moved source head replaces the revision every kind of
   * refusal described (omit `kinds` to clear any). A row with no recorded kind
   * is only cleared by the latter. `recordedBefore` is taken before the change
   * starts: a refusal recorded after it is newer than the change and stays. Announced on the same event a new refusal
   * uses — every list and open dialog re-reads the request. Best-effort: the
   * mutation that triggered it already happened and must not fail on this.
   */
  /**
   * Whether the merge gate would now let an apply through without bypass — no
   * hard reason, no warning. Part of the best-effort clear: an evaluation that
   * fails answers "no" (the refusal stays) instead of failing the approval.
   */
  private gateWouldPass(number: number, approvals: FileApproval[]): boolean {
    try {
      const gate = this.changeRequestReview.evaluateMergeGate({ prNumber: number, state: 'open', approvals });
      return gate?.mergeable === true && gate.warnings.length === 0;
    } catch (err) {
      crLog.warn(`could not re-evaluate the merge gate of change request #${number}; keeping its refusal:`, { err });
      return false;
    }
  }

  private async clearApplyFailure(
    number: number,
    scope: { kinds?: readonly ChangeRequestApplyFailureKind[]; recordedBefore: Date },
  ): Promise<void> {
    const { kinds, recordedBefore } = scope;
    try {
      const cleared = await this.db
        .update(changeRequests)
        .set({
          applyFailureReason: null,
          applyFailureConflicts: null,
          applyFailedAt: null,
          applyFailedByName: null,
          applyFailedByEmailBidx: null,
          applyFailureKind: null,
        })
        .where(
          and(
            eq(changeRequests.number, number),
            isNotNull(changeRequests.applyFailedAt),
            // Only a refusal that PREDATES the change: one an apply recorded
            // while the change was landing may already have seen it, and is
            // the newer verdict — never erase it.
            lt(changeRequests.applyFailedAt, recordedBefore),
            kinds ? inArray(changeRequests.applyFailureKind, [...kinds]) : undefined,
          ),
        )
        .returning({ number: changeRequests.number });
      if (cleared.length === 0) return;
      this.prs.invalidateDetailCache(number);
      this.events?.emit({ kind: 'change-request-apply-failed', number });
    } catch (err) {
      crLog.warn(`could not clear the recorded apply failure of change request #${number}:`, { err });
    }
  }

  /**
   * Best-effort retirement of a merged change request's source branch — the
   * standard "delete branch on merge" a git host performs, done here because
   * this app IS the host. Everything the branch carried is on the target
   * now, and leaving it behind has a real cost: the propose flow REUSES an
   * existing branch by name, so a leftover base goes stale against the
   * target and seeds the next proposal with outdated text (or, worse,
   * re-proposes withdrawn commits).
   *
   * Refuses quietly when the branch is protected or still carries another
   * OPEN request. Runs from the TARGET's workspace (guaranteed not to be
   * checked out on the branch being deleted) with `systemCleanup`, since the
   * merger need not be the branch's author — the merge itself was the
   * authorization. Never throws: the merge has already succeeded, and a
   * cleanup failure only means the next proposal falls back to branch reuse.
   *
   * `mergedTip` is the commit of the branch a merge has just landed. When it
   * is given, the shared repository deletes the branch only while it is still
   * at that commit (`expectTip`), so a commit pushed to the branch after the
   * merge read it keeps its branch. The two callers that close a request
   * without merging its head here pass none.
   */
  private async retireMergedSourceBranch(
    number: number,
    baseBranch: string,
    user: AuthUser,
    mergedTip?: string,
  ): Promise<void> {
    try {
      const rows = await this.db
        .select({ sourceBranch: changeRequests.sourceBranch })
        .from(changeRequests)
        .where(eq(changeRequests.number, number))
        .limit(1);
      const sourceBranch = rows[0]?.sourceBranch;
      if (!sourceBranch || this.kb.isProtectedBranch(sourceBranch)) return;
      // The open-check and the deletion hold the branch's lifecycle lock
      // TOGETHER — `openChangeRequest` holds the same lock across its own
      // check-then-insert, so a request being opened from this branch either
      // lands its row before the check below (retirement backs off) or waits
      // until retirement finishes (and fails loudly on the missing branch,
      // retryable, instead of losing the branch mid-open).
      await this.branchLifecycle.run(`branch:${sourceBranch}`, async () => {
        // EITHER end (see `openChangeRequestOn`). The request being merged is
        // already `merged` by now, so it never matches itself; anything left
        // is a live request that still needs this branch — including one
        // proposing INTO it, which the source-only question used to miss.
        const stillOpen = await this.openChangeRequestOn(sourceBranch);
        if (stillOpen !== null) return;

        const targetWs = await this.workspaceService.getOrCreateForBranch(baseBranch);
        // The remote-tracking ref must be current, or deleteBranch's
        // "does origin still have it?" probe skips the remote delete.
        await this.workspaceService.ensureRemotesFetched(targetWs.id).catch(() => {});
        await this.deleteBranchUnlocked(targetWs.id, sourceBranch, user, {
          systemCleanup: true,
          ...(mergedTip ? { expectTip: mergedTip } : {}),
        });
        mergeLog.info(`retired merged source branch "${sourceBranch}"`);
      });
    } catch (err) {
      mergeLog.warn(`could not retire the merged source branch of change request #${number} (non-fatal):`, {
        err,
      });
    }
  }

  /**
   * A bot merges a change request only where it is granted: it must be able
   * to write every file the merge changes, judged at the target commit the
   * merge is built on — the rule a merge into a protected branch applies to
   * every caller (`mergeBranch`). A person's Apply is authorized by the
   * approval gate alone; a bot is held to its own grants as well, so a bot
   * that may only read cannot land a request because others approved it.
   */
  private async assertBotMayWriteMerged(
    email: string,
    target: { sha: string; changedPaths: string[]; workspaceId: string },
  ): Promise<void> {
    const { sha, changedPaths, workspaceId } = target;
    if (changedPaths.length === 0) return;
    const allowed = await this.accessControl.canWriteBatchAtRef(workspaceId, sha, email, changedPaths);
    const denied = allowed ? changedPaths.filter((p) => !allowed.get(p)) : changedPaths;
    if (denied.length === 0) return;
    throw new VersionControlDomainError(
      `A bot merges a change request only where it may write every file it changes: ` +
        `${denied.length} changed file(s) are outside its write access (${denied.join(', ')}). ` +
        `Ask the user to apply it in the app.`,
      403,
      { kind: 'bot-merge-outside-grant', deniedPaths: denied },
    );
  }

  /**
   * Guarantee a CR carries NO `roles.yaml` change across its merge: if the CR's
   * `roles.yaml` differs from the base branch's, restore the base version on the
   * SOURCE branch (commit + push) so the merged diff has no roles.yaml change.
   * No-op when the CR doesn't touch roles.yaml. Always resolves identity from
   * `origin/<base>` and `origin/<head>` (the published state) — never the local
   * working tree, which a caller could have dirtied.
   *
   * Fail-CLOSED: any error restoring the base version throws
   * {@link RolesYamlPreservationError}, aborting the merge. We must never let a
   * roles.yaml change slip through because the neutralisation step failed.
   *
   * Answers `null` when nothing was restored, else the published head the
   * restore replaced (`replacedHead`, `null` when it could not be resolved).
   */
  private async preserveBaseRolesYaml(
    number: number,
    user: AuthUser,
    baseBranch: string,
  ): Promise<{ replacedHead: string | null } | null> {
    const ROLES_YAML = 'roles.yaml';
    let headBranch: string;
    try {
      const summary = await this.prs.getPr(number);
      if (!summary) throw new Error(`change request #${number} not found`);
      // Use the PR's own authoritative base rather than trusting the caller's
      // baseBranch arg throughout — cross-check to catch stale/mismatched inputs.
      if (summary.base !== baseBranch)
        throw new Error(
          `change request #${number} base mismatch: expected "${baseBranch}", PR reports "${summary.base}"`,
        );
      headBranch = summary.branch;
      // A CR into a protected branch is the only escalation vector we're closing;
      // base is always a protected branch here, head is always a feature branch.
      // Guard against a degenerate self-targeting CR (head === base) just in case.
      if (!headBranch || headBranch === summary.base) return null;

      // Work in the SOURCE branch's own per-branch workspace (already checked out
      // on that branch). Fetch so we read the CR's TRUE published roles.yaml from
      // the origin refs below (the comparison never touches the working tree) and
      // so a restoring commit fast-forwards on push. We deliberately DON'T
      // `resetToRemote` here: that workspace is shared per-branch and can carry
      // disk-first edits whose commits are still queued (see PendingCommitsService),
      // and a hard reset would silently discard them.
      // Opened to be read: a draft with no checkout gets none for this check,
      // which finds nothing to restore on almost every apply.
      const ws = await this.workspaceService.openForReading(headBranch);
      await this.git.fetch(ws.id);

      const baseRoles = await this.git.readFileAtRef(ws.id, `origin/${summary.base}`, ROLES_YAML);
      const headRoles = await this.git.readFileAtRef(ws.id, `origin/${headBranch}`, ROLES_YAML);

      // Identical (incl. both-absent) → the CR doesn't change roles.yaml. Done.
      if (baseRoles === headRoles) return null;

      // The published head the restore commit is about to replace: the head
      // the approvals are carried FROM. Resolved here, from the refs the
      // fetch above just brought, and not taken from the caller: an author
      // may have pushed since the caller read the request, and approvals
      // given before that push are out of date by the author's commit, which
      // no carry may undo. Bookkeeping only, so a failure costs the carry and
      // never the guard.
      let replacedHead: string | null = null;
      try {
        replacedHead = (await this.git.resolvePrShas(ws.id, summary.base, headBranch)).headSha;
      } catch (err) {
        mergeLog.warn(
          `could not resolve the published head of change request #${number} before restoring roles.yaml; its approvals will not be carried across the restore`,
          { err },
        );
      }

      // The restore below writes roles.yaml directly to the shared per-branch
      // working tree. `LockingFilesystem` serializes every OTHER roles.yaml edit
      // (human save button, agent write) through the SAME per-file lock, keyed on
      // the workspace-relative path (`<kbDirName>/roles.yaml`) — see
      // `access.routes.ts` (`wsEditPath`) and `LockingFilesystem.withLock`. Take
      // that lock here too, or a concurrent same-branch editor can overwrite our
      // restore between the write and the commit (or slip a fresh roles.yaml
      // change past the neutralisation). Contended → the editor holds it → fail
      // CLOSED: abort the merge rather than race. TTL-expiry on abandoned locks
      // means a stale holder can't wedge merges forever.
      const rolesLockPath = `${this.kbDirName}/${ROLES_YAML}`;
      const lock = await this.fileLocks.acquire(ws.id, headBranch, rolesLockPath, user);
      if (!lock.acquired) {
        throw new Error(
          `roles.yaml is being edited on "${headBranch}" (locked by ${lock.lock.holderName}); refusing to merge until the edit settles`,
        );
      }

      try {
        // Restore the base version on the source branch so the change disappears
        // from the merge diff. (If base has no roles.yaml at all — baseRoles ===
        // null — restore by deleting the file.)
        if (await this.writesToStore(ws.id)) {
          // Put back by a commit made in the repository, on the draft's published tip, and published as it is made.
          await this.git.restorePathsInStore(
            ws.id,
            `refs/remotes/origin/${summary.base}`,
            [ROLES_YAML],
            user,
            'Preserve official roles.yaml (not editable via change request)',
          );
          return { replacedHead };
        }
        const repoDir = path.join(await this.workspaceService.getWorkspacePath(ws.id), this.kbDirName);
        const abs = path.join(repoDir, ROLES_YAML);
        if (baseRoles === null) {
          await fs.rm(abs, { force: true });
        } else {
          await fs.writeFile(abs, baseRoles, 'utf-8');
        }

        // Commit ONLY roles.yaml via commitFile (`git add -- roles.yaml`), never
        // an unscoped `commitChanges` (`git add -A`): on this shared per-branch workspace other
        // files may be dirty from a concurrent same-branch save, and `add -A` would
        // sweep those unrelated edits into our "preserve roles.yaml" commit under the
        // wrong author/message. Feature branch → the protected-branch gate doesn't
        // fire, so this commits cleanly. Then publish so the merge sees the
        // neutralised source. A push that still fails after the cooperative
        // pull-rebase throws PushNeedsAgentResolutionError → the merge aborts,
        // fail-closed, with the restore kept locally for the next push.
        const committed = await this.git.commitFile(
          ws.id,
          user,
          ROLES_YAML,
          'Preserve official roles.yaml (not editable via change request)',
          true, // skipValidator — this restores an already-validated base version
        );

        // We are past the `baseRoles === headRoles` check, so origin/<head> and
        // origin/<base> DO differ — a restore commit is REQUIRED to protect the
        // remote. If commitFile produced nothing (the local working tree already
        // matched the base version, e.g. the per-branch checkout is out of sync
        // with origin/<head>), then origin/<head> STILL carries the divergent
        // roles.yaml and the merge would land it. Treat that as a hard failure —
        // returning false here would fail OPEN. Fail closed instead.
        //
        // One shape of "nothing to commit" is not out of sync: a restore an
        // earlier merge attempt committed, whose push the host refused. The
        // clone's HEAD already carries the base version — that is why there
        // was nothing new to commit — and only the push is owed. Without this,
        // the retry the refusal promises could never succeed: every attempt
        // would find the file already restored and stop here, and the merge
        // would stay refused until some unrelated save pushed the branch.
        //
        // The question is NOT "does the clone hold unpushed commits" — any
        // queued save answers yes. It is whether HEAD already holds all of
        // origin/<head>, so that the push fast-forwards origin to a head whose
        // roles.yaml is the base version. A clone BEHIND origin would have
        // origin's divergent copy rebased into HEAD by the cooperative pull on
        // the way to the push, and the merge would land it: that clone is the
        // out-of-sync one this guard refuses. A probe that cannot answer
        // throws, and the guard fails closed with it.
        if (!committed && !(await this.git.headContainsOrigin(ws.id))) {
          throw new Error(
            'roles.yaml restore produced no commit while origin still diverges from base — source workspace out of sync; refusing to merge',
          );
        }
        await this.pushWithRecovery(ws.id, headBranch, ROLES_YAML, user);
        return { replacedHead };
      } finally {
        // We already committed inline, so drop the lock row directly rather than
        // going through `releaseLock` (which would enqueue a duplicate commit).
        await this.fileLocks.release(ws.id, headBranch, rolesLockPath, user);
      }
    } catch (err) {
      // A refused push: the restore is committed on the source locally and the
      // merge does not run (origin still carries the divergent roles.yaml).
      // Answer it like every other refused push — 409, the saved-locally
      // sentence, the banner already raised — so the merge can be retried
      // once the host accepts the push.
      if (err instanceof PushNeedsAgentResolutionError) throw err;
      const detail = err instanceof Error ? err.message : String(err);
      // Log the raw git/push detail server-side; the thrown error keeps it OFF
      // the client-facing 502 message (see RolesYamlPreservationError).
      mergeLog.warn(`roles.yaml preservation failed for #${number}:`, { detail });
      throw new RolesYamlPreservationError(detail);
    }
  }

  /**
   * Names of files changed between the target branch (on origin) and the
   * source (HEAD) — the diff the CR will surface. Three-dot range so
   * commits that exist only on origin/target but not on source don't
   * inflate the list. Read NUL-separated (`-z`), so a non-ASCII or
   * whitespace name arrives verbatim, not quoted, and matches its access
   * rules. Null when git cannot list them, never an empty list, which would
   * read as a request that changes nothing; the open goes on.
   */
  private async listChangedPathsBetweenBranches(
    cwd: string,
    targetBranch: string,
    sourceBranch: string,
  ): Promise<string[] | null> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', cwd, 'diff', '--name-only', '-z', `origin/${targetBranch}...${sourceBranch}`],
        { env: { ...process.env }, maxBuffer: 4 * 1024 * 1024 },
      );
      return stdout.split('\0').filter(Boolean);
    } catch (err) {
      log.warn('listChangedPathsBetweenBranches failed:', {
        detail: redactTokens(err instanceof Error ? err.message : String(err), this.git.tokens),
      });
      return null;
    }
  }

  /**
   * The holders of `verb` per changed path — the eligible approvers
   * (`write`) or the owners — per the access tree on `origin/<targetBranch>`,
   * the same tree the approval gate uses server-side, so what the listeners
   * are told matches who can actually approve at merge time. Null when there
   * are no touched paths, they could not be listed, or the tree cannot be
   * resolved: telling nobody is not a reason to abort the open.
   */
  private async holdersAtTarget(
    verb: 'write' | 'owner',
    workspaceId: string,
    targetBranch: string,
    paths: string[] | null,
  ): Promise<EligibleHoldersAtRef> {
    if (!paths?.length) return null;
    const ref = `origin/${targetBranch}`;
    try {
      return verb === 'write'
        ? await this.accessControl.eligibleWritersForPathsAtRef(workspaceId, ref, paths)
        : await this.accessControl.eligibleOwnersForPathsAtRef(workspaceId, ref, paths);
    } catch (err) {
      const message = redactTokens(err instanceof Error ? err.message : String(err), this.git.tokens);
      log.warn(`the ${verb} holders of a change request's paths could not be resolved:`, { message });
      return null;
    }
  }

  async updateBranch(
    workspaceId: string,
    user: AuthUser,
    opts: { from?: string } & (
      | { resolutions?: undefined; validateWrite?: undefined }
      | { resolutions: MergeResolution[]; validateWrite: (wsPath: string, content: string) => void | Promise<void> }
    ) = {},
  ): Promise<UpdateBranchOutcome> {
    const branch = branchForWorkspaceId(workspaceId);
    // The branch being updated says the repository; a bare `from` is a branch of it.
    const from = opts.from ? branchInRepositoryOf(branch, opts.from) : branch;
    // A resolution writes on the draft: it is somebody's to gate, and a
    // caller that brings none gates nothing (closed) — the type says so for
    // a compiled caller, this for any other.
    if ((opts.resolutions?.length ?? 0) > 0 && typeof opts.validateWrite !== 'function') {
      throw new Error('updateBranch: resolutions need a `validateWrite` to be asked before the merge');
    }
    if (this.kb.isProtectedBranch(branch)) {
      throw new VersionControlDomainError(
        `"${branch}" is protected: it is changed through change requests, never merged into directly.`,
        403,
        { kind: 'protected-update-target', branch },
      );
    }
    // An open change request lands by being applied, and `mergeBranch`
    // refuses a merge of its source into its target while it is open. An
    // update that would land an OPEN request from `from` into this draft is
    // that merge by another name, and the same gate refuses it here too —
    // asked once before waiting, and again under the locks below, where the
    // answer counts. (The other direction, the request's target into its
    // source, is how a draft under review stays current, and is never
    // blocked.)
    if (from !== branch) {
      const openBefore = await this.openRequestBlockingMerge(from, branch);
      if (openBefore !== null) throw new OpenChangeRequestBlocksMergeError(from, branch, openBefore);
    }
    // The merge takes what the REMOTE holds of `from`, and the push publishes
    // the branch: writes still being committed on either would be missed by
    // the first or swept up by the second. Waited for, as `mergeBranch` waits
    // — outside the lifecycle locks, which must not be held for seconds of
    // waiting on a queue.
    for (const b of from === branch ? [branch] : [from, branch]) {
      const settled = await this.awaitPendingCommits(b);
      if (!settled.ok) return this.pendingCommitsRefusal(user, b, settled, 'update');
    }
    // Under the lifecycle lock of both branches, as `mergeBranch` and
    // `openChangeRequest` run: the "no open request" answer is only sound
    // while nobody can open one mid-merge, and a branch being merged into is
    // not one to delete or recreate meanwhile. A protected `from` takes no
    // key, and the branch's own shared state (from = branch) takes the one.
    return this.runOnBranchPair(from, branch, async () => {
      if (from !== branch) {
        const open = await this.openRequestBlockingMerge(from, branch);
        if (open !== null) throw new OpenChangeRequestBlocksMergeError(from, branch, open);
      }
      if (!(await this.git.remoteBranchExists(workspaceId, from))) {
        throw new VersionControlValidationError(`No branch named "${from}" on the shared repository.`);
      }
      const resolutions = opts.resolutions ?? [];
      // The commit says the names git knows the branches by.
      const [fromName, branchName] = [gitBranchOf(from), gitBranchOf(branch)];
      const subject = from === branch ? `Merge the shared ${branchName} into the local one` : `Merge ${fromName} into ${branchName}`;
      const body =
        (from === branch
          ? `The branch had moved on the shared repository while this workspace held commits of its own; both are kept.`
          : `Brings the latest ${fromName} into ${branchName}.`) +
        (resolutions.length > 0
          ? ` Conflicts resolved by ${user.name} <${user.email}> in: ${resolutions.map((r) => r.path).join(', ')}.`
          : '');
      // Published inside the merge's own reservation: nothing lands between
      // the merge commit and its push, and the push is EVERY version-control push's
      // `pushWithRecovery`, run over the merge's own unlocked moves — a
      // rejection replays the merge (kept as a merge) onto the moved branch
      // and pushes again; a replay that conflicts or a host that refuses
      // answers as every refused share answers, the banner noted and the
      // typed hand-off thrown, naming the branch (no single file is at issue)
      // and never a conflicted path. The merge commit stays local for the
      // next push of the branch to carry.
      return this.git.mergeIntoBranch(workspaceId, branch, from, user, {
        subject,
        body,
        resolutions,
        publish: (ops) =>
          this.pushWithRecoveryVia(
            { push: ops.push, pull: () => this.pullWorkspaceVia(ops.pullRebase, workspaceId) },
            workspaceId,
            branch,
            branch,
            user,
          ),
        // A resolution writes a file on the draft from what both branches
        // hold of it. It is authorized inside the merge's reservation, after
        // the fetch and before the merge touches the checkout — the draft's
        // tree clean at its own commit, so the rules read from it are the
        // draft's, never a rule file mid-merge: the caller must read the
        // file at the draft's commit and at the source commit the merge is
        // of, and may change it on the draft by the one rule every draft
        // write takes — the change gate `acquireLock` asks, not a write
        // permission a draft never requires.
        authorizeResolutions: async ({ ours, theirs }) => {
          for (const r of resolutions) {
            const rel = r.path.startsWith(`${this.kbDirName}/`) ? r.path.slice(this.kbDirName.length + 1) : r.path;
            // At the two COMMITS the merge is of — pinned by the merge itself,
            // never at a ref a concurrent fetch can move between this verdict
            // and the merge — by the one rule the tool shows a conflict by.
            if (!(await readableAtCommits(this.accessControl, workspaceId, user.email, rel, [ours, theirs]))) {
              throw new ReadOnBranchDeniedError(rel, from);
            }
            // The gate takes the WORKSPACE path, as `acquireLock` hands it
            // one: a repository-relative path reads as outside the knowledge
            // base there, which the gate waves through.
            await this.changeGate.assertMayChange(workspaceId, user.email, `${this.kbDirName}/${rel}`, 'file');
            // Content the resolution brings takes the caller's pre-disk write
            // gate, as its file writes do before a byte lands; a side kept
            // whole is a commit's own bytes and brings none.
            if (r.content !== undefined && opts.validateWrite) await opts.validateWrite(`${this.kbDirName}/${rel}`, r.content);
          }
        },
      });
    });
  }

  fileAtBranch(
    workspaceId: string,
    path: string,
    branch: string,
    authorize: (commits: string[]) => Promise<void>,
  ): Promise<{ sha: string; ref: string; content: string | null }> {
    return this.git.readFileAtBranch(workspaceId, path, branch, authorize);
  }

  changedPathsBetweenBranches(workspaceId: string, base: string, branch: string): Promise<string[]> {
    return this.git.changedPathsForPr(workspaceId, base, branch);
  }
}
