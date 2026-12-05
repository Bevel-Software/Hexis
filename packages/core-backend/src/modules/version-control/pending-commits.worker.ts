/**
 * Background worker that drains the `pending_commits` queue: claims a row,
 * runs `commitFile + pushWithRecovery` against the workspace, and either
 * deletes the row (success) or schedules a retry (transient failure) or a
 * recovery-agent run (exhausted transient budget). After the
 * recovery-agent ceiling we escalate to a `'system'` feedback notice.
 *
 * Design context: `lock-decoupling-plan.md`.
 *
 * One worker DRAINS at a time across the deployment: the process holding the
 * commit-worker lease (see `core/lifecycle.ts`) runs this loop, any other
 * process serves requests and waits for the lease. The `claimNext` SQL uses
 * `FOR UPDATE SKIP LOCKED` as a second line — two claimers can never take one
 * row — but the lease is what keeps two processes out of one working tree.
 *
 * Concurrency WITHIN the worker is across workspaces, never within one. Each
 * workspace's rows drain in order, one commit in flight, because they share a
 * clone and the mutex that serializes git on it; different workspaces are
 * different clones, and up to {@link MAX_CONCURRENT_WORKSPACES} of them drain
 * side by side. The point is containment: a remote that has stopped answering
 * costs its own workspace the git deadline, and nobody else anything. It used
 * to cost everyone — the loop was single-flight across all workspaces, so one
 * stalled push parked every other user's save behind it.
 */

import { createHash } from 'node:crypto';
import type { AuthUser } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';

const log = logger('pending-commits');

/**
 * The commit author's synthetic user id: a digest of the address, so the id
 * is stable for one person and carries nothing a reader can turn back into
 * the address. It stands in log lines (`user=<id>`) where a real id would.
 */
function authorIdOf(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 24);
}
import type {
  PendingCommit,
  PendingCommitsService,
  WorkspaceDescriptor,
} from './pending-commits.service.js';
import {
  BACKOFF_MS,
  N_RECOVERY,
  N_TRANSIENT,
  canonicalWorkspaceId,
} from './pending-commits.service.js';
import { sanitizeError } from './sanitize-error.js';
import { sanitizedPath } from '../../shared/printable.js';
import { PushNeedsAgentResolutionError, VersionControlDomainError } from '../../shared/domain-errors.js';

/** How much of a platform access refusal the queue keeps: the file and the roles that may write it, whole. */
const ACCESS_REFUSAL_MAX_LEN = 2000;

/** The platform's own push access check refused: retried like any failure, but never handed to an agent, which cannot change who may write a file. */
function isAccessRefusal(err: unknown): err is PushNeedsAgentResolutionError {
  return err instanceof PushNeedsAgentResolutionError && err.cause === 'access';
}

/**
 * Where the worker escalates terminal failures — the narrow, version-control-owned
 * slice of whatever notice sink the app provides. The enterprise app passes
 * its feedback service (structurally compatible: its `send` accepts a wider
 * source union); a core-only deployment can pass
 * {@link consoleSystemNoticeSink}, which just logs.
 */
export interface ISystemNoticeSink {
  send(notice: {
    source: 'system';
    user: { id: string; email: string; name: string };
    message: string;
  }): Promise<void>;
}

/**
 * Core default: terminal-failure notices go to stderr (no dashboard).
 *
 * Keyed by the user's id, never the email or the name: log lines carry no
 * personal identifiers, and an operator can look the id up.
 */
export const consoleSystemNoticeSink: ISystemNoticeSink = {
  async send(notice) {
    logger('system-notice').error(`user ${notice.user.id}: ${notice.message}`);
  },
};

/**
 * Idle poll interval between drain sweeps. Half a second is short enough
 * that the post-save commit lag is invisible to humans, long enough that
 * an empty queue doesn't burn DB round-trips.
 */
const POLL_INTERVAL_MS = 500;

/**
 * Ceiling on rows drained from ONE workspace before the sweep moves on.
 * Fairness, not throughput: a workspace being drained holds one of the
 * in-flight slots, so an unbounded drain would let one workspace's
 * thousand-file migration keep that slot from every other user's save until
 * it finished. At this size a normal bulk change (tens of files) still lands
 * in one sweep, and a huge one gives way after a bounded stretch and resumes
 * on the next pass.
 */
const MAX_BURST_PER_WORKSPACE = 50;

/**
 * How many WORKSPACES drain at once. Each in-flight commit is a git process
 * (and, on push, a network round-trip), so this is also the ceiling on
 * concurrent git the worker can spawn. Four is enough that one unresponsive
 * remote — or four — leaves other workspaces draining, and small enough that
 * a busy deployment's saves do not turn into a fork storm on the host that
 * every other request shares. Within a workspace nothing changes: rows drain
 * in order, because they share a clone.
 */
const MAX_CONCURRENT_WORKSPACES = 4;

/**
 * The recovery-agent dispatcher the worker calls when a row exhausts its
 * transient budget. Pulled behind an interface so the unit tests can
 * substitute a fake without bringing the entire BackgroundAgentFactory
 * along.
 */
export interface RecoveryAgentRunner {
  /**
   * Kick off one recovery-agent run for a stuck pending commit. The
   * agent's commits enqueue normal `pending_commits` rows that the
   * worker drains on subsequent passes — that's how the recovery
   * commits AND the original orphan both land.
   *
   * Implementations should await the agent's terminal step before
   * returning so the worker's retry budget counts whole runs, not
   * mid-stream tool calls.
   */
  run(input: {
    workspaceId: string;
    branch: string;
    path: string;
    lastError: string;
    originalAuthorEmail: string;
  }): Promise<void>;
}

/**
 * Version-control surface the worker depends on. A subset of the real
 * `VersionControlService` — pulled behind an interface so tests can stub the
 * commit/push pipeline without spinning up a real git workspace.
 */
export interface VersionControlCommitDriver {
  /**
   * Commit whatever's currently on disk for `path`, then push the branch.
   * Uses `pushWithRecovery` semantics internally (cooperative pull-rebase
   * on non-FF). Throws when commit / push terminally fail; the worker
   * catches and decides whether to retry or escalate.
   */
  runPendingCommit(
    workspaceId: string,
    branch: string,
    path: string,
    user: AuthUser,
    /** `push: false`: commit only; a later row of the same burst pushes for this one too. */
    opts?: { skipValidation?: boolean; push?: boolean },
  ): Promise<void>;
}

/**
 * Source of workspaces to poll. The real implementation reads
 * `WorkspaceService.branchDirs.keys()` — the in-memory cache of
 * already-bootstrapped branches. Lazy-bootstrapped workspaces show up
 * here as soon as `getOrCreateForBranch` resolves, so a freshly-touched
 * branch's commits start draining within one poll interval.
 */
export interface WorkspaceProvider {
  knownWorkspaces(): Iterable<WorkspaceDescriptor>;
  /**
   * The ids of the workspaces that have a row waiting in the queue, read
   * from the queue itself. With several server-workers a save is queued by
   * whichever worker took the request, for a workspace the worker that
   * drains may never have opened: its own list of opened workspaces would
   * leave that row waiting until somebody happened to open the branch
   * there. Optional: a harness that drains only what it opened omits it.
   */
  queuedWorkspaces?(): Promise<Iterable<string>>;
}

export interface PendingCommitsWorkerDeps {
  service: PendingCommitsService;
  versionControl: VersionControlCommitDriver;
  recoveryAgent: RecoveryAgentRunner;
  feedback: ISystemNoticeSink;
  workspaces: WorkspaceProvider;
  /**
   * The synthetic identity used for `'system'` feedback notices when a
   * row terminally fails. Author of the recovery commits themselves is
   * the recovery agent's own configured user — that's a separate concern.
   */
  recoveryBot: { id: string; email: string; name: string };
  /** Test seam — defaults to `Date.now`. */
  now?: () => Date;
  /** Test seam — defaults to `setTimeout` wrapped as a promise. */
  sleep?: (ms: number) => Promise<void>;
}

export class PendingCommitsWorker {
  private readonly deps: Required<Omit<PendingCommitsWorkerDeps, 'recoveryBot'>> & {
    recoveryBot: PendingCommitsWorkerDeps['recoveryBot'];
  };
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private stopSignal: ((value: void) => void) | null = null;

  constructor(deps: PendingCommitsWorkerDeps) {
    this.deps = {
      ...deps,
      now: deps.now ?? (() => new Date()),
      sleep: deps.sleep ?? defaultSleep,
    };
  }

  /**
   * Start the drain loop. Idempotent — a second `start()` while the
   * worker is already running is a no-op.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.runLoop();
  }

  /**
   * Stop the drain loop. Awaits the in-flight pass (so a commit
   * mid-flight gets to finish or fail naturally), then resolves.
   * Idempotent.
   */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    // Unblock the sleep early so shutdown isn't gated on POLL_INTERVAL_MS.
    if (this.stopSignal) {
      const signal = this.stopSignal;
      this.stopSignal = null;
      signal();
    }
    await this.loopPromise;
    this.loopPromise = null;
  }

  /**
   * Run one drain pass: rotate through known workspaces, draining each
   * one's ready rows before moving on. Exposed publicly so tests can step
   * the loop deterministically without driving `setTimeout`.
   *
   * Draining a BURST rather than a single row per sweep is what keeps a
   * bulk change honest. One row per sweep, with a `POLL_INTERVAL_MS` sleep
   * after every pass, capped a workspace at ~2 commits/second no matter how
   * fast git was — so a migration or an agent run that touched a hundred
   * files spent a minute of pure polling latency, and anything waiting on
   * the queue to settle (a change request being applied) waited with it.
   *
   * A failing row cannot spin this loop: `markTransientFailure` leaves
   * `lastAttemptedAt` set, so the backoff gate in `claimNext` refuses to
   * hand the same row back within the same sweep.
   */
  async drainOnce(): Promise<void> {
    // Distinct CLONES, under one spelling each. `knownWorkspaces()` reports
    // encoded ids and the queue stores the canonical form, but the invariant
    // the whole worker rests on — one clone is never worked by two drains at
    // once — must not depend on where an id came from. Two spellings of one
    // workspace here would be two concurrent drains of one working tree, which
    // is exactly the interleaving the mutex exists to prevent and the reason
    // the id is canonicalized BEFORE anything runs side by side.
    //
    // The workspaces this process opened, and every workspace the queue
    // itself names: a row queued by another server-worker is found here even
    // though this one never opened its branch. A queue that cannot be read
    // this pass costs those rows one poll interval, not the pass.
    let queued: string[] = [];
    try {
      queued = [...((await this.deps.workspaces.queuedWorkspaces?.()) ?? [])];
    } catch (err) {
      log.warn('could not read which workspaces have queued commits; draining the ones this process opened:', { err });
    }
    const ids = [
      ...new Set([...[...this.deps.workspaces.knownWorkspaces()].map((w) => w.id), ...queued].map(canonicalWorkspaceId)),
    ];
    const queue = ids;
    const slots = Math.min(MAX_CONCURRENT_WORKSPACES, queue.length);
    await Promise.all(
      Array.from({ length: slots }, async () => {
        // Bail between workspaces if stop() fired — the in-flight workspace
        // gets to finish but no new one is started.
        while (this.running) {
          const id = queue.shift();
          if (id === undefined) return;
          // Contained here, in the slot: a rejection that escaped would settle
          // the `Promise.all` below while the other slots were still draining,
          // and the loop would start the next pass — and possibly the same
          // clone — alongside them. The failure is the workspace's, logged;
          // the pass ends when every slot has.
          try {
            await this.drainWorkspace(id);
          } catch (err) {
            log.error(`drain failed for ws=${id}; its rows wait for the next pass:`, { err });
          }
        }
      }),
    );
  }

  /**
   * Drain one workspace's ready rows, in order, up to the burst ceiling.
   *
   * ONE PUSH PER BURST. Every row but the last commits and leaves the push
   * to the last, whose push carries every commit before it: the round trip
   * to the remote is paid once for the burst, not once per file. A row that
   * committed without pushing (`carried`) stays claimed until that push has
   * been tried, so a process that stops in between finds it again at the
   * next start (`startupReconcile` puts a claimed row back) and pushes then.
   * When the push fails, the last row keeps it in the retry ladder, and the
   * rows before it are done: their commits ride that row's next attempt.
   */
  private async drainWorkspace(workspaceId: string): Promise<void> {
    const carried: PendingCommit[] = [];
    const settle = async (): Promise<void> => {
      for (const row of carried.splice(0)) {
        // Best effort: a row left claimed is put back at the next start, and its commit is then found made.
        await this.deps.service.markSucceeded(row.id).catch((err: unknown) => {
          log.warn(`could not clear a committed row for ws=${workspaceId}; the next start clears it: ${sanitizeError(err)}`);
        });
      }
    };
    try {
      await this.drainBurst(workspaceId, carried, settle);
    } finally {
      // The burst ended on a row that left its push to a later one, and none
      // came (the worker is stopping, or the row peeked at was gone): the
      // last one carried pushes for all of them.
      const last = carried.pop();
      if (last) {
        await this.processRow(last, { skipValidation: true });
        await settle();
      }
    }
  }

  private async drainBurst(workspaceId: string, carried: PendingCommit[], settle: () => Promise<void>): Promise<void> {
    for (let drained = 0; drained < MAX_BURST_PER_WORKSPACE; drained += 1) {
      if (!this.running) return;
      const row = await this.deps.service.claimNext(workspaceId, this.deps.now());
      if (!row) break;
      // Is this the last commit of the burst? Everything before it can skip
      // the advisory commit validator, which parses the whole KB to produce
      // a report that is only logged. Running it per file made a bulk change
      // pay one full parse per commit; running it on the last one reports
      // the same end state once. Asked AFTER the claim, so the row in hand
      // is already out of `pending` and cannot answer for itself.
      //
      // At the burst ceiling this IS the last commit of the pass, however
      // many rows remain queued — so it must validate, or a backlog larger
      // than the cap would end every sweep on a skipped validation. Known
      // without asking, so the ceiling is checked BEFORE the peek rather
      // than folded in after it: on a big backlog that would be one wasted
      // round-trip per sweep, on the hot path this change exists to speed up.
      let lastOfBurst = drained === MAX_BURST_PER_WORKSPACE - 1;
      if (!lastOfBurst) {
        // The peek is an OPTIMISATION, never a gate: the row is already
        // claimed and `running`, and throwing here would abandon it in that
        // state — nothing resets it, so the workspace would stop draining
        // until the process restarted. A failed peek therefore means
        // "assume last", costing one extra validation pass and nothing else.
        try {
          lastOfBurst = !(await this.deps.service.hasReadyRow(workspaceId, this.deps.now()));
        } catch (peekErr) {
          log.warn(`ready-row peek failed for ws=${workspaceId}; validating this commit: ${sanitizeError(peekErr)}`);
          lastOfBurst = true;
        }
      }
      if (!lastOfBurst) {
        if (await this.processRow(row, { skipValidation: true, push: false })) carried.push(row);
        continue;
      }
      await this.processRow(row, { skipValidation: false });
      await settle();
    }
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        await this.drainOnce();
      } catch (err) {
        // A throw out of drainOnce means something inside the loop
        // itself failed — claimNext, processRow's outer scope, etc.
        // Log loudly and keep looping; the next pass may succeed.
        log.error('worker loop iteration threw:', { err });
      }
      if (!this.running) break;
      await this.interruptibleSleep(POLL_INTERVAL_MS);
    }
  }

  private async interruptibleSleep(ms: number): Promise<void> {
    if (!this.running) return;
    await Promise.race([
      this.deps.sleep(ms),
      new Promise<void>((resolve) => {
        this.stopSignal = resolve;
      }),
    ]);
  }

  /**
   * Process a single claimed row. Outcome paths (see plan §lifecycle):
   *   - commit + push succeeds → delete the row.
   *   - throws because the path is outside the repository → markNeedsAttention
   *     + feedback notice at once (no retry can change it, see below).
   *   - throws, transient budget remains → markTransientFailure.
   *   - throws, transient exhausted, recovery budget remains → spawn agent.
   *   - throws, recovery exhausted → markNeedsAttention + feedback notice.
   */
  private async processRow(row: PendingCommit, opts?: { skipValidation?: boolean; push?: boolean }): Promise<boolean> {
    const user: AuthUser = {
      // The worker doesn't have a real `users.id` for the commit author —
      // commit attribution flows through `git commit --author="Name <email>"`,
      // not through any FK. Drop a synthetic id so the AuthUser shape is
      // satisfied without hitting the users table. OPAQUE, like a real id:
      // the push path logs `user=<id>` when a push or its recovery fails,
      // and log lines carry no email addresses — so the id is a digest of
      // the address, stable per person and nothing a reader can turn back.
      id: `pending-commit-author:${authorIdOf(row.authorEmail)}`,
      email: row.authorEmail,
      name: row.authorName,
      // A bot's change keeps the person behind the bot: the commit names both.
      ...(row.madeByEmail ? { madeBy: { email: row.madeByEmail, name: row.madeByName ?? row.madeByEmail } } : {}),
    };
    try {
      await this.deps.versionControl.runPendingCommit(row.workspaceId, row.branch, row.path, user, {
        skipValidation: opts?.skipValidation,
        ...(opts?.push === false ? { push: false } : {}),
      });
      // A row that left its push to a later one stays claimed until that push was tried (`drainWorkspace`).
      if (opts?.push !== false) await this.deps.service.markSucceeded(row.id);
      return true;
    } catch (err) {
      await this.failed(row, err);
      return false;
    }
  }

  /** What becomes of a row whose commit or push threw: a retry, a recovery agent, or a person. */
  private async failed(row: PendingCommit, err: unknown): Promise<void> {
    {
      // Sanitize once at the source: this string flows into the DB
      // (`pending_commits.last_error`), stdout logs, the recovery-agent
      // LLM prompt, AND the user-facing feedback notice. Git stderr can
      // contain credentialed URLs ("https://x-access-token:ghp_…@…"); we
      // can't undo a persisted leak, so mask before any of them sees it.
      //
      // A refusal by the platform's own access check goes two ways, because
      // its readers differ. `message` is what the queue KEEPS: `last_error`
      // is handed, as `needsAttention`, to whoever next merges or updates
      // the branch, who may not be allowed to read the blocking file, so it
      // names no file and no writer. `logged` is the operator's record (the
      // log line and the notice): the file and the roles that may write it,
      // with the people who may counted and never named, since log lines
      // carry no names or email addresses. The default cap would cut the
      // file or the roles off, and the sentence is ours (paths and roles, no
      // git output).
      const message = isAccessRefusal(err) ? sanitizeError(err.sharedMessage, { maxLen: ACCESS_REFUSAL_MAX_LEN }) : sanitizeError(err);
      const logged = isAccessRefusal(err) ? sanitizeError(err.recordMessage, { maxLen: ACCESS_REFUSAL_MAX_LEN }) : message;

      const corrected = pathOutsideRepoCorrection(err);
      if (corrected !== null) {
        // The bytes sit BESIDE the clone (a workspace-relative path without
        // the clone-folder prefix), so git will never see them: no retry can
        // succeed, and a recovery agent has no commit to repair. Every attempt
        // would throw this same refusal, so escalate now, with the corrected
        // path in the notice, instead of spending the transient budget and
        // N_RECOVERY agent runs to reach the same row state.
        await this.escalate(row, message, strayPathNotice(row, message, corrected), 'path outside the repository');
        return;
      }

      const nextAttempts = row.attempts + 1;

      if (nextAttempts < N_TRANSIENT) {
        // Transient — back off and retry on the next sweep that finds
        // the backoff elapsed.
        await this.deps.service.markTransientFailure(row.id, message);
        log.warn(
          `transient failure ws=${row.workspaceId} branch=${row.branch} path=${row.path} attempt=${nextAttempts}/${N_TRANSIENT}: ${logged}`,
        );
        return;
      }

      if (isAccessRefusal(err)) {
        // The retries above are worth their backoff: the branch's next push
        // by someone who may write the blocking file carries this commit
        // too, and the retry then finds it shared. A recovery agent is not:
        // it cannot change who may write a file, so its runs would only
        // delay this notice. Escalate with what an operator can act on.
        await this.escalate(row, message, accessRefusalNotice(row, logged), 'refused by the access check', logged);
        return;
      }

      if (row.recoveryAgentRuns < N_RECOVERY) {
        // Transient budget exhausted — hand off to the recovery agent.
        // markRecoveryStarted resets `attempts` so the post-recovery
        // commits get a fresh transient budget.
        await this.deps.service.markRecoveryStarted(row.id);
        log.warn(
          `transient budget exhausted ws=${row.workspaceId} branch=${row.branch} path=${row.path}; spawning recovery agent (run ${row.recoveryAgentRuns + 1}/${N_RECOVERY}): ${message}`,
        );
        try {
          await this.deps.recoveryAgent.run({
            workspaceId: row.workspaceId,
            branch: row.branch,
            path: row.path,
            lastError: message,
            originalAuthorEmail: row.authorEmail,
          });
        } catch (agentErr) {
          // The recovery agent itself crashed (rare — would mean broken
          // codemode wiring, missing deps, etc.). Treat it the same as
          // the agent finishing without resolving the issue — the row
          // stays `pending` and the next worker pass will hit the same
          // underlying error or escalate after another recovery cycle.
          log.error(`recovery agent threw for ws=${row.workspaceId} path=${row.path}:`, {
            detail: sanitizeError(agentErr),
          });
        }
        return;
      }

      // Recovery budget exhausted — escalate.
      await this.escalate(row, message, terminalFailureNotice(row, message), `after ${N_RECOVERY} recovery runs`);
    }
  }

  /**
   * The last step of every terminal path: flag the row `needs_attention`
   * and tell the dashboard. `why` is the log line's reason; `notice` is the
   * body the admin reads. `message` is what the row keeps; `logged` is what
   * the log line says, when the two differ.
   */
  private async escalate(row: PendingCommit, message: string, notice: string, why: string, logged = message): Promise<void> {
    await this.deps.service.markNeedsAttention(row.id, message);
    log.error(`TERMINAL ws=${row.workspaceId} branch=${row.branch} path=${row.path} ${why}: ${logged}`);
    try {
      await this.deps.feedback.send({
        source: 'system',
        user: this.deps.recoveryBot,
        message: notice,
      });
    } catch (feedbackErr) {
      // Don't let a feedback-sink hiccup mask the underlying terminal
      // failure — the row is already `needs_attention` and the next
      // process restart will keep logging it. Just note that the
      // notice didn't reach the dashboard.
      log.error(`failed to emit terminal-failure feedback notice for ws=${row.workspaceId} path=${row.path}:`, {
        detail: sanitizeError(feedbackErr),
      });
    }
  }
}

/**
 * The commit layer's refusal of a path whose bytes sit beside the clone
 * rather than in it (`kb-fs/repo-path.ts`): the corrected path it carries,
 * or null for any other error. Read from the payload, not the message: the
 * message the worker keeps is sanitized and truncated to fit `last_error`,
 * and the correction is what gets cut. Deterministic: the same row throws
 * it on every attempt.
 */
function pathOutsideRepoCorrection(err: unknown): string | null {
  if (!(err instanceof VersionControlDomainError) || err.payload?.kind !== 'path-outside-repo') return null;
  const corrected = err.payload.corrected;
  return typeof corrected === 'string' && corrected.length > 0 ? corrected : '(see error)';
}

/**
 * The lines every notice opens with: where the row is. A file name and a
 * branch name are the caller's text and may carry a line break or a control
 * character; each is escaped to stay on its own line, so a name cannot forge
 * a line of the notice.
 */
function rowLines(row: PendingCommit): string[] {
  return [
    `Workspace: ${sanitizedPath(row.workspaceId)}`,
    `Branch:    ${sanitizedPath(row.branch)}`,
    `Path:      ${sanitizedPath(row.path)}`,
  ];
}

function strayPathNotice(row: PendingCommit, error: string, correctedPath: string): string {
  const corrected = sanitizedPath(correctedPath);
  return [
    '[pending_commits] Commit refused: the file is outside the repository.',
    '',
    ...rowLines(row),
    `Use instead: ${corrected}`,
    `Queue row: ${row.id} (names the author; log lines carry no email addresses)`,
    `Queued at: ${row.queuedAt.toISOString()}`,
    `Error: ${error}`,
    '',
    'The bytes were written beside the git clone (a workspace-relative path',
    'without the clone-folder prefix), so git never sees them. Nothing was',
    'committed, retrying cannot change that, and no recovery agent was run.',
    '',
    'Resolve manually:',
    `  - move the file to "${corrected}" and save it again, or delete it if it`,
    '    should be discarded',
    '  - then delete the row from pending_commits.',
  ].join('\n');
}

function accessRefusalNotice(row: PendingCommit, error: string): string {
  return [
    "[pending_commits] Push refused by the platform's access check.",
    '',
    ...rowLines(row),
    `Queue row: ${row.id} (names the author; log lines carry no email addresses)`,
    `Queued at: ${row.queuedAt.toISOString()}`,
    `Error: ${error}`,
    '',
    'The file is saved in the workspace, and the repository host was never',
    'asked: an unshared commit on the branch changes a file that neither its',
    'author nor the person sharing may write. No recovery agent was run for',
    'this refusal; an agent cannot change who may write a file.',
    '',
    'Resolve:',
    '  - someone who may write the file the error names saves on the branch:',
    '    their push carries it, and every other unshared commit whose files',
    '    its author or they may write. Or change the access rule so the',
    '    author may write the file. If the next push is refused again, it',
    '    names the next file.',
    '  - then delete the row from pending_commits.',
  ].join('\n');
}

function terminalFailureNotice(row: PendingCommit, error: string): string {
  const elapsedMs = Date.now() - row.queuedAt.getTime();
  const elapsed = formatElapsed(elapsedMs);
  return [
    `[pending_commits] Terminal commit failure after ${N_RECOVERY} recovery attempts.`,
    '',
    ...rowLines(row),
    `Queue row: ${row.id} (names the author; log lines carry no email addresses)`,
    `Queued at: ${row.queuedAt.toISOString()} (${elapsed} ago)`,
    `Last error: ${error}`,
    '',
    "This file's bytes are on disk in the workspace but have never been",
    'committed to git. The recovery agent attempted to fix the underlying',
    `issue ${N_RECOVERY} times without success.`,
    '',
    'Investigate manually:',
    '  - shell into the deployment, cd into the workspace dir',
    "  - inspect `git status` and the file's on-disk state",
    '  - either commit the file manually (after fixing the underlying issue)',
    '    or delete the row from pending_commits if the file should be',
    '    discarded.',
  ].join('\n');
}

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Re-exports so consumers can pull worker + constants from one place
// without reaching into the service file for the budgets.
export { BACKOFF_MS, N_RECOVERY, N_TRANSIENT };
