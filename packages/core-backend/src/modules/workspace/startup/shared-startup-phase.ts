import { randomBytes } from 'node:crypto';
import type {
  Followed,
  IKeyedLock,
  ISharedState,
  ISignal,
  SignalTopic,
  StoreDeclaration,
} from '../../../contracts/state/index.js';
import { LOCKS } from '../../../contracts/locks.js';
import { ClassifiedFailure, gitFailure, type GitFailure } from '../../../shared/git-failure.js';
import { logger } from '../../../shared/logging.js';

const log = logger('kb-startup');

/**
 * THE STARTUP PHASE, AS EVERY SERVER-WORKER OF A DEPLOYMENT SEES IT.
 *
 * The phase maintains the knowledge base's working copies, and whether its
 * last run finished is what keeps the app shut or lets it open (the setup
 * routes' gate). With one process that was a field of the runner. With
 * several server-workers a field is one worker's opinion:
 *
 *   - A boot over an unreachable git host left EVERY worker gated on its own
 *     failure, each retrying on its own timer. The admin's corrected token
 *     was saved through one worker, whose run succeeded and opened it; the
 *     others stayed shut, so every second request was told the deployment
 *     needs setting up, until each one's own retry came round (never, for a
 *     rejected token, which is not retried) and ran the phase once more over
 *     a deployment that was by then open and in use.
 *   - A first-time setup saved through one worker opened the others the
 *     moment they read the saved settings, while the first was still cloning.
 *
 * So what a run came to is ONE record for the deployment, announced to every
 * worker as it changes, and a run is one at a time across all of them:
 *
 *   - `failure()` and `runningElsewhere()` are this worker's copy of that
 *     record, kept current by the announcements.
 *   - A run takes the deployment's startup-phase lock. A caller that only
 *     wants the phase to HAVE run (a worker booting in a start whose phase
 *     another worker already ran, a retry that waited behind a run that
 *     succeeded) takes over what that run came to instead of running again.
 *
 * Without state services (a suite, a mount that has none) it is the plain
 * field it was: `run` runs, and remembers how it ended.
 */

/** What the last run of the phase came to. Plain data: it is stored, and it is announced. */
export interface StartupPhaseRecord {
  status: 'running' | 'ok' | 'failed';
  /** When this was recorded, in epoch milliseconds. */
  at: number;
  /** The server-worker that ran it. */
  by: string;
  /** Which run this is: the same on a run's `running` record and on the record of its end, and on no other run's. */
  run?: string;
  /**
   * Which putting-in-effect of the repository mode the run was for (see
   * `SharedStartupPhaseOptions.modeVersion`). What tells the run that
   * follows a move of the repository from the one before it.
   */
  modeV?: number;
  /** The start of the deployment it ran for, when the run was a boot's. */
  bootId?: string;
  /** Why it failed, redacted. */
  failure?: string;
  /** The same failure classified, for the setup screen. */
  kind?: GitFailure | null;
  /** Whether a boot may come up gated on this failure rather than stop. */
  survivable?: boolean;
}

const PHASE_RECORD: StoreDeclaration<StartupPhaseRecord> = { name: 'startup-phase-state' };
/**
 * The record changed: said by the worker that runs the phase, as it starts
 * and when it ends. Carries nothing. The record is the message, and every
 * worker reads it (`ISignal.follow`), so a telling that arrives late or
 * twice finds the record as it is and cannot set a worker back.
 */
export const STARTUP_PHASE_STATE: SignalTopic<null> = { name: 'startup-phase-state' };
/** One knowledge base per graph, so one key. */
const KEY = 'knowledge-base';
/** A record outlives any start it could matter to. */
const RECORD_TTL_MS = 30 * 24 * 60 * 60_000;
/** How long a run another worker is about to start is waited for before it is taken not to be coming. It announces itself within milliseconds. */
const EXPECTED_RUN_MS = 30_000;
/** How long a worker waits for another's run before giving up: a first run may clone every branch. */
const WAIT_MS = 30 * 60_000;

export interface SharedStartupPhaseState {
  locks: IKeyedLock;
  shared: ISharedState;
  signal: ISignal;
}

export interface SharedStartupPhaseOptions {
  state?: SharedStartupPhaseState;
  /**
   * The start of the deployment this server-worker belongs to. Every run it
   * records is stamped with it, a setup save's as much as a boot's: a worker
   * the supervisor starts again later in the same start then finds that the
   * phase has been run for this start, whichever run was the last, and does
   * not run it once more over a deployment that is serving.
   */
  bootId?: string;
  /**
   * The number of the putting-in-effect this worker's repository mode is
   * from (`SharedRepositoryMode.version`). Stamped on every record, so a
   * worker waiting for the run that follows a move of the repository
   * ({@link SharedStartupPhase.expectRunFor}) can tell that run from one
   * that was for the repository before the move.
   */
  modeVersion?: () => number;
  /** Scrubs credentials from a failure's text before it is kept or announced. */
  redact: (text: string) => string;
  /** The classification of a failure, as the setup screen shows it. */
  classify: (err: unknown) => GitFailure;
  /** Whether a boot may come up gated on this failure. */
  survivable: (err: unknown) => boolean;
  now?: () => number;
}

export interface PhaseRunOptions {
  /**
   * The start of the deployment this run belongs to. A phase already run for
   * it by another worker is not run again: what it came to is taken over, a
   * failure included, so every worker of one start boots the same way.
   */
  bootId?: string;
  /**
   * For a caller that wants the phase to have been TRIED rather than to run
   * it itself (the retry of a gated boot): when another worker's run ended
   * while this one waited for its turn, what that run came to is the answer,
   * clean or failed, and nothing runs.
   */
  adoptRecent?: boolean;
}

export class SharedStartupPhase {
  private failureText: string | null = null;
  private failureClass: GitFailure | null = null;
  private elsewhere = false;
  /**
   * A run that another worker is about to start, for the putting-in-effect
   * of this number, counts as running until this time (see `expectRunFor`).
   * Null: none is expected.
   */
  private expected: { modeV: number; until: number } | null = null;
  /** This worker's copy of the record, kept current. */
  private readonly followed: Followed | undefined;
  /** How this worker's last run ended, while that is not in the record yet (see `recordEnd`). */
  private owedEnd: StartupPhaseRecord | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: SharedStartupPhaseOptions) {
    this.now = opts.now ?? Date.now;
    const state = opts.state;
    if (!state) return;
    // Read when the worker running the phase says the record changed, when
    // that may have been missed, and until the read succeeds. One read at a
    // time, each of the record as it is then: so what this worker knows only
    // ever moves forward, whatever order the tellings arrive in.
    this.followed = state.signal.follow(STARTUP_PHASE_STATE, async () => {
      const store = state.shared.store(PHASE_RECORD);
      // What this worker's own run came to, when that is still to be
      // recorded (see `recordEnd`): written first, and only over THAT RUN's
      // own `running`. Never over a record a later run has left, this
      // worker's next run included: an end belongs to one run, and a retry
      // of it that is still on its way when the next run has begun must not
      // say that run is over.
      const owed = this.owedEnd;
      if (owed) {
        await store.update(
          KEY,
          (current) => (!current || (current.run === owed.run && current.status === 'running') ? owed : current),
          { ttlMs: RECORD_TTL_MS },
        );
        if (this.owedEnd === owed) this.owedEnd = null;
        state.signal.publish(STARTUP_PHASE_STATE, null);
      }
      const record = await store.get(KEY);
      if (record) this.take(record);
    });
  }

  /**
   * Record how this worker's run ended. THE END OF A RUN IS OWED UNTIL IT IS
   * RECORDED: a run that ended and could not say so would leave the record
   * at `running`, and every other worker shut on a run that is over, with
   * nothing to open them. So the end is kept, written through the same door
   * as every read of the record, and written again by the catch-up until it
   * is in the record. It never fails the run: a database that cannot take
   * the record must not turn a run that finished into one that did not, nor
   * hide why one failed.
   */
  private async recordEnd(entry: StartupPhaseRecord): Promise<void> {
    this.owedEnd = entry;
    await this.followed?.read().catch((err: unknown) =>
      log.warn(`could not record how the startup phase ended; it is recorded again shortly: ${String(err)}`),
    );
  }

  /** Why the last run failed, on whichever worker it ran; null when it finished. */
  failure(): string | null {
    return this.failureText;
  }

  /** The same failure classified; null when the last run finished. */
  failureKind(): GitFailure | null {
    return this.failureClass;
  }

  /** Whether another server-worker is running the phase right now. */
  runningElsewhere(): boolean {
    return this.elsewhere || (this.expected !== null && this.now() < this.expected.until);
  }

  /**
   * Another worker put the repository mode in effect (its putting-in-effect
   * number is `modeV`) and runs the phase for it next: count the phase as
   * running there from now. The app must already be shut here when this
   * worker starts reading the new repository, not a moment later when that
   * run says it has started.
   *
   * Ended by the record of THAT run, under way or finished, and of no
   * earlier one: the record there is now may be of the run before the move,
   * and taking it for the answer would open this worker onto a repository
   * whose working copies nobody has prepared yet. And ended by the clock
   * when no such record comes within {@link EXPECTED_RUN_MS} (a save that
   * put a mode in effect and then had no phase to run, a worker that died in
   * between), so an expectation can never keep a worker shut.
   *
   * The run may also have started, or ended, before this worker learned of
   * the change at all, so the record is read now.
   */
  expectRunFor(modeV: number): void {
    this.expected = { modeV, until: this.now() + EXPECTED_RUN_MS };
    this.followed?.read().catch((err: unknown) =>
      log.warn(`could not read the startup phase's record; it is read again shortly: ${String(err)}`),
    );
  }

  /** What the record says becomes what this worker knows. */
  private take(record: StartupPhaseRecord): void {
    // Of a run for an earlier putting-in-effect than the one a run is
    // expected for: the run before the move. The expectation stands.
    if (this.expected && (record.modeV ?? 0) >= this.expected.modeV) this.expected = null;
    // The record is what the phase stands at, whoever wrote it, this worker
    // included: its own finished run is read here like any other (see
    // `run`), so an older record that a read brought late cannot outlast it.
    // Only "running ELSEWHERE" is about who: this worker's own `running`,
    // read back in the middle of its run, is not a run elsewhere.
    this.elsewhere = record.status === 'running' && record.by !== this.opts.state?.signal.workerId;
    if (record.status === 'ok') {
      this.failureText = null;
      this.failureClass = null;
    } else if (record.status === 'failed') {
      this.failureText = record.failure ?? 'the startup phase failed on another server-worker';
      this.failureClass = record.kind ?? null;
    }
  }

  /**
   * Run the phase, one run at a time across the deployment, and remember how
   * it ended. Rejects with the phase's failure, or with the failure taken
   * over from the run that already answered for this caller.
   */
  async run(runOnce: () => Promise<void>, opts: PhaseRunOptions = {}): Promise<void> {
    // What this run came to is set first, and the record is read after it:
    // the record is what the phase stands at, so where the two differ (a
    // later run on another worker has already ended) the record wins. Where
    // the record could not be written or read, what this run came to stands.
    try {
      await this.runShared(runOnce, opts);
      this.failureText = null;
      this.failureClass = null;
      await this.readAfterOwnRun();
    } catch (err) {
      this.failureText = this.opts.redact(err instanceof Error ? err.message : String(err));
      this.failureClass = this.opts.classify(err);
      await this.readAfterOwnRun();
      throw err;
    }
  }

  /**
   * Read the record once this worker's own run is over. A run's end is told
   * to the others and not to itself, so nothing else would make this worker
   * read the record it has just written; and a read that began before the
   * run ended may still be out, with what the phase stood at then. Reads are
   * one at a time, so this one comes after it, and what this worker knows
   * ends on the record as it is now. A read that fails here is made again by
   * the catch-up, like any other.
   */
  private async readAfterOwnRun(): Promise<void> {
    await this.followed?.read().catch((err: unknown) =>
      log.warn(`could not read the startup phase's record after this worker's run; it is read again shortly: ${String(err)}`),
    );
  }

  private async runShared(runOnce: () => Promise<void>, opts: PhaseRunOptions): Promise<void> {
    const state = this.opts.state;
    if (!state) return runOnce();
    const askedAt = this.now();
    const store = state.shared.store(PHASE_RECORD);
    // Records are written under the lock below, one writer at a time; the
    // others are told the record changed, and read it.
    const record = async (entry: StartupPhaseRecord): Promise<void> => {
      await store.set(KEY, entry, { ttlMs: RECORD_TTL_MS });
      state.signal.publish(STARTUP_PHASE_STATE, null);
    };
    await state.locks.run(
      LOCKS.startupPhase,
      [KEY],
      async () => {
        // This worker holds the phase's lock: nobody else is running it, and
        // a run it was expecting from another is not coming before its own.
        this.elsewhere = false;
        this.expected = null;
        const last = await store.get(KEY);
        // A record still saying `running` is of a run that did not end: this
        // caller holds the lock, so nobody is running. It answers nothing.
        if (last && last.status !== 'running') {
          const forThisStart = opts.bootId !== undefined && last.bootId === opts.bootId;
          // Clean or failed: a retry that waited behind a run which has just
          // FAILED must not dial the host again either. A token the host
          // rejected is offered once, not once per waiting worker.
          const settledSinceAsked = opts.adoptRecent === true && last.at >= askedAt;
          if (forThisStart || settledSinceAsked) {
            // Said again to the others: a worker that was expecting a run
            // (see `expectRunFor`) from one that died before running it
            // reads here what the phase stands at.
            state.signal.publish(STARTUP_PHASE_STATE, null);
            if (last.status === 'ok') {
              log.info('the startup phase was run by another server-worker; not run again');
              return;
            }
            throw adopted(last);
          }
        }
        const start = opts.bootId ?? this.opts.bootId;
        const modeV = this.opts.modeVersion?.();
        const mine = {
          by: state.signal.workerId,
          run: randomBytes(8).toString('hex'),
          ...(start === undefined ? {} : { bootId: start }),
          ...(modeV === undefined ? {} : { modeV }),
        };
        // An end still owed from an earlier run of this worker is that run's:
        // this one starts over, and says how it ends itself.
        this.owedEnd = null;
        await record({ status: 'running', at: this.now(), ...mine });
        try {
          await runOnce();
        } catch (err) {
          await this.recordEnd({
            status: 'failed',
            at: this.now(),
            ...mine,
            failure: this.opts.redact(err instanceof Error ? err.message : String(err)),
            kind: this.opts.classify(err),
            survivable: this.opts.survivable(err),
          });
          throw err;
        }
        await this.recordEnd({ status: 'ok', at: this.now(), ...mine });
      },
      { waitMs: WAIT_MS },
    );
  }
}

/**
 * The failure another worker's run recorded, as this worker's own: the same
 * words, and the same answer to "may the boot survive it", so the workers of
 * one start all come up gated or all stop.
 */
function adopted(record: StartupPhaseRecord): Error {
  const message = record.failure ?? 'the startup phase failed on another server-worker';
  // Not one a boot survives: a plain error stops this worker's boot as the
  // original stopped the other's.
  if (!record.survivable) return new Error(message);
  // A failure a boot survives is one of the kinds the host answered with; one
  // that was survivable by its type alone (the remote out of reach at first
  // contact) is that kind.
  const kind = record.kind && record.kind.kind !== 'step-failed' ? record.kind : gitFailure('unreachable');
  return new ClassifiedFailure(message, kind);
}
