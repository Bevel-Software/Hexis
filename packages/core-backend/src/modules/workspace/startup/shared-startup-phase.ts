import type { IKeyedLock, ISharedState, ISignal, SignalTopic, StoreDeclaration } from '../../../contracts/state/index.js';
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
  /**
   * Which of two records is the later: each one written is higher than the
   * one before it. A worker that hears two out of order (an announcement and
   * a read of the record crossing) keeps what the higher one says.
   */
  v?: number;
  /** The server-worker that ran it. */
  by: string;
  /** The start of the deployment it ran for, when the run was a boot's. */
  bootId?: string;
  /** Which repository it ran for: a mark of its address, never the address (see `SharedStartupPhaseOptions.repository`). */
  repository?: string;
  /** Why it failed, redacted. */
  failure?: string;
  /** The same failure classified, for the setup screen. */
  kind?: GitFailure | null;
  /** Whether a boot may come up gated on this failure rather than stop. */
  survivable?: boolean;
}

const PHASE_RECORD: StoreDeclaration<StartupPhaseRecord> = { name: 'startup-phase-state' };
/** Announced by the worker that runs the phase: as it starts, and with what it came to. */
export const STARTUP_PHASE_STATE: SignalTopic<StartupPhaseRecord> = { name: 'startup-phase-state' };
/** One knowledge base per graph, so one key. */
const KEY = 'knowledge-base';
/** A record outlives any start it could matter to. */
const RECORD_TTL_MS = 30 * 24 * 60 * 60_000;
/** How long a run another worker is about to start is waited for before it is taken not to be coming. It announces itself within milliseconds. */
const EXPECTED_RUN_MS = 30_000;
/** How soon a read of the record that failed after a gap is made again, when this worker is asked. */
const CATCH_UP_RETRY_MS = 5_000;
/** How long a read of the record after a gap is waited for before it is taken not to be coming. */
const READ_GIVEN_UP_MS = 30_000;
/** How many reads of the record may be out, unanswered, before no further one is made. */
const MAX_UNANSWERED_READS = 2;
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
   * A mark of the repository this worker would run the phase for, as it
   * reads its settings now: the same on every worker for the same repository,
   * and saying nothing of its address (a digest; an address can carry a
   * credential, and the record is stored and announced). Stamped on every
   * record, so a worker can tell a run for the repository it is on from one
   * for the repository the deployment was moved from.
   */
  repository?: () => string;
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
  /** Until when a run that another worker is about to start counts as running (see `expectRunElsewhere`). */
  private expectedUntil = 0;
  /** The repository the expected run is for, when the expectation is of a run that may be over (see `expectRunElsewhere`); else null. */
  private expectedFor: string | null = null;
  /** The version of the latest record this worker knows of: its own, or one it took from another. */
  private newest = 0;
  /** Since when a read of the record after a gap is owed because it failed; null when none is. */
  private behindSince: number | null = null;
  /** Since when a read of the record is under way (null: none), which read it is, and whether a further gap arrived during it. */
  private readingSince: number | null = null;
  private reads = 0;
  private readAgain = false;
  /** Reads of the record whose query has not ended, those given up on included. */
  private unansweredReads = 0;
  private readonly now: () => number;

  constructor(private readonly opts: SharedStartupPhaseOptions) {
    this.now = opts.now ?? Date.now;
    const state = opts.state;
    if (!state) return;
    state.signal.on(STARTUP_PHASE_STATE, 'every-worker', (record, origin) => {
      if (origin.local) return;
      this.take(record);
    });
    // Announcements may have been missed: the record is what they said. The
    // read takes a moment, and an announcement can arrive during it, older
    // or newer than what the read brings back. Which of two records is the
    // later one is said by the records themselves (`v`), and `take` keeps
    // the later: a "running" read just before the run's end was announced,
    // and answered after it, does not shut this worker again, and a read
    // that is newer than the last announcement heard is not thrown away.
    state.signal.onGap(() => this.readRecordAgain());
  }

  /**
   * Read the record, after announcements may have been missed. A read that
   * fails leaves this worker knowing it may be behind (`behindSince`), and
   * nothing would say so again: the gap has been spent. So the read is made
   * again when this worker is next ASKED what the phase stands at, no sooner
   * than {@link CATCH_UP_RETRY_MS} after the last try. On being asked and not
   * on a timer: a worker nobody asks has nobody to answer wrongly, and a
   * stopped graph is asked nothing, so nothing of it outlives its pool.
   */
  private readRecordAgain(): void {
    const state = this.opts.state;
    if (!state) return;
    // A read that has not been answered within READ_GIVEN_UP_MS is taken not
    // to be coming (a query hung on a connection that never says it is gone):
    // it no longer stands in the way of the next, and whatever it brings
    // later is still judged by `take`, which keeps only the later record.
    const readInFlight = this.readingSince !== null && this.now() - this.readingSince < READ_GIVEN_UP_MS;
    if (readInFlight) {
      // A gap during a read: what that read brings may be from before it.
      this.readAgain = true;
      return;
    }
    // A read given up on still holds its query, and with it a connection,
    // until the database answers or the connection dies. While
    // MAX_UNANSWERED_READS of them are out no further one is made: it is owed,
    // and made when the worker is asked again once one of them has ended.
    if (this.unansweredReads >= MAX_UNANSWERED_READS) {
      this.readingSince = null;
      this.behindSince = this.now();
      return;
    }
    this.behindSince = null;
    this.readAgain = false;
    this.readingSince = this.now();
    const read = ++this.reads;
    this.unansweredReads++;
    void state.shared
      .store(PHASE_RECORD)
      .get(KEY)
      .then((record) => {
        if (record) this.take(record);
      })
      .catch((err: unknown) => {
        // Of a read given up on, a failure says nothing new: a later one is out.
        if (read !== this.reads) return;
        this.behindSince = this.now();
        log.warn(`could not read the startup phase's record again; it is read again when next asked for: ${String(err)}`);
      })
      .finally(() => {
        this.unansweredReads--;
        if (read !== this.reads) return;
        this.readingSince = null;
        if (this.readAgain) this.readRecordAgain();
      });
  }

  /** Make the read that is owed, when it is due: one that failed, or one never answered (see {@link readRecordAgain}). */
  private catchUpIfBehind(): void {
    const failedAndDue = this.behindSince !== null && this.now() - this.behindSince >= CATCH_UP_RETRY_MS;
    const neverAnswered = this.readingSince !== null && this.now() - this.readingSince >= READ_GIVEN_UP_MS;
    if (failedAndDue || neverAnswered) this.readRecordAgain();
  }

  /** Why the last run failed, on whichever worker it ran; null when it finished. */
  failure(): string | null {
    this.catchUpIfBehind();
    return this.failureText;
  }

  /** The same failure classified; null when the last run finished. */
  failureKind(): GitFailure | null {
    this.catchUpIfBehind();
    return this.failureClass;
  }

  /** Whether another server-worker is running the phase right now. */
  runningElsewhere(): boolean {
    this.catchUpIfBehind();
    return this.elsewhere || this.now() < this.expectedUntil;
  }

  /**
   * A run is about to start on ANOTHER worker, which has not said so yet:
   * count the phase as running there from now. For what changes on this
   * worker just before the other one's run (the repository mode a setup save
   * put in effect): the app must already be shut here when this worker starts
   * reading the new repository, not a moment later when the run announces
   * itself. Ended by that run's own announcement, which takes over from
   * here; and by the clock when none comes within {@link EXPECTED_RUN_MS} (a
   * save that put a mode in effect and then had no phase to run, a worker
   * that died in between), so an expectation can never keep a worker shut.
   */
  expectRunElsewhere(since: number = this.now(), opts: { mayBeOver?: boolean } = {}): void {
    // `since`: when the run was told, for a telling that reached this worker
    // before its runner existed. The wait counts from the telling.
    this.expectedUntil = since + EXPECTED_RUN_MS;
    this.expectedFor = null;
    // `mayBeOver`: the change was not told but found (this worker missed
    // announcements and read the settings again), so the run it expects may
    // have started, or ended, unheard. The record says which: read now, it
    // takes over from the expectation, shut while the run is under way and
    // open once it is over.
    //
    // But only a record OF THAT RUN says it is over. The record there is
    // may be of the run before the repository moved, finished long ago:
    // taken for the answer, it would open this worker onto the new
    // repository before the run that prepares its working copies has begun.
    // So the expectation names the repository it is for (as this worker now
    // reads it from the settings), and a finished record ends it only when
    // it is of a run for that same repository.
    if (opts.mayBeOver) {
      this.expectedFor = this.opts.repository?.() ?? null;
      this.readRecordAgain();
    }
  }

  /** What another worker recorded becomes what this one knows. */
  private take(record: StartupPhaseRecord): void {
    // A record this worker wrote says nothing about another worker. Read back
    // after a gap in the middle of its own run, its own `running` would
    // otherwise be taken for a run elsewhere, and nothing would end it: the
    // run's result is announced to the others, not to itself.
    if (record.by === this.opts.state?.signal.workerId) return;
    // Only the later of two records says what the phase stands at. The same
    // record heard twice (a run adopted and said again) is taken again,
    // which changes nothing.
    const version = record.v ?? 0;
    if (version < this.newest) return;
    this.newest = version;
    // The run that was expected has spoken, or another has: what is known
    // now is what it says. Except a FINISHED record of a run for another
    // repository than the one a run is expected for (see
    // `expectRunElsewhere`): that is the run before the move, and the one
    // expected is still to come. The expectation stands, until that run
    // speaks or its time is up.
    const ofAnEarlierRun =
      this.expectedFor !== null && record.status !== 'running' && record.repository !== this.expectedFor;
    if (!ofAnEarlierRun) {
      this.expectedUntil = 0;
      this.expectedFor = null;
    }
    this.elsewhere = record.status === 'running';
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
    try {
      await this.runShared(runOnce, opts);
      this.failureText = null;
      this.failureClass = null;
    } catch (err) {
      this.failureText = this.opts.redact(err instanceof Error ? err.message : String(err));
      this.failureClass = this.opts.classify(err);
      throw err;
    }
  }

  private async runShared(runOnce: () => Promise<void>, opts: PhaseRunOptions): Promise<void> {
    const state = this.opts.state;
    if (!state) return runOnce();
    const askedAt = this.now();
    const store = state.shared.store(PHASE_RECORD);
    // Each record is later than the one before it: one more than the last,
    // and never less than the clock, so that the order also holds across a
    // record that ran out and was written anew. Records are written under
    // the lock below, one writer at a time.
    let version = 0;
    const record = async (entry: Omit<StartupPhaseRecord, 'v'>): Promise<void> => {
      version = Math.max(version + 1, this.now());
      const versioned: StartupPhaseRecord = { ...entry, v: version };
      await store.set(KEY, versioned, { ttlMs: RECORD_TTL_MS });
      // This worker's own record is the newest it knows of: an older one of
      // another worker, arriving late, says nothing any more.
      this.newest = Math.max(this.newest, version);
      state.signal.publish(STARTUP_PHASE_STATE, versioned);
    };
    await state.locks.run(
      LOCKS.startupPhase,
      [KEY],
      async () => {
        this.elsewhere = false;
        const last = await store.get(KEY);
        version = last?.v ?? 0;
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
            // (see `expectRunElsewhere`) from one that died before running
            // it hears here what the phase stands at.
            this.newest = Math.max(this.newest, last.v ?? 0);
            state.signal.publish(STARTUP_PHASE_STATE, last);
            if (last.status === 'ok') {
              log.info('the startup phase was run by another server-worker; not run again');
              return;
            }
            throw adopted(last);
          }
        }
        const start = opts.bootId ?? this.opts.bootId;
        const repository = this.opts.repository?.();
        const mine = {
          by: state.signal.workerId,
          ...(start === undefined ? {} : { bootId: start }),
          ...(repository === undefined ? {} : { repository }),
        };
        await record({ status: 'running', at: this.now(), ...mine });
        try {
          await runOnce();
        } catch (err) {
          // Recorded on the way out and never instead of the failure: a
          // database that cannot take the record must not hide why the phase
          // failed.
          await record({
            status: 'failed',
            at: this.now(),
            ...mine,
            failure: this.opts.redact(err instanceof Error ? err.message : String(err)),
            kind: this.opts.classify(err),
            survivable: this.opts.survivable(err),
          }).catch((recordErr: unknown) => log.warn(`could not record the startup phase's failure: ${String(recordErr)}`));
          throw err;
        }
        await record({ status: 'ok', at: this.now(), ...mine });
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
