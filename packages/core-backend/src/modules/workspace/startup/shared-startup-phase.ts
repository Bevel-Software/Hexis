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
  /** The server-worker that ran it. */
  by: string;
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
/** Announced by the worker that runs the phase: as it starts, and with what it came to. */
export const STARTUP_PHASE_STATE: SignalTopic<StartupPhaseRecord> = { name: 'startup-phase-state' };
/** One knowledge base per graph, so one key. */
const KEY = 'knowledge-base';
/** A record outlives any start it could matter to. */
const RECORD_TTL_MS = 30 * 24 * 60 * 60_000;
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
   * For a caller that wants the phase to have SUCCEEDED rather than to run
   * it: when another worker's run finished clean while this one waited for
   * its turn, that is the answer and nothing runs.
   */
  adoptRecent?: boolean;
}

export class SharedStartupPhase {
  private failureText: string | null = null;
  private failureClass: GitFailure | null = null;
  private elsewhere = false;
  private readonly now: () => number;

  constructor(private readonly opts: SharedStartupPhaseOptions) {
    this.now = opts.now ?? Date.now;
    const state = opts.state;
    if (!state) return;
    state.signal.on(STARTUP_PHASE_STATE, 'every-worker', (record, origin) => {
      if (origin.local) return;
      this.take(record);
    });
    // Announcements may have been missed: the record is what they said.
    state.signal.onGap(() => {
      void state.shared
        .store(PHASE_RECORD)
        .get(KEY)
        .then((record) => {
          if (record) this.take(record);
        })
        .catch((err: unknown) => log.warn(`could not read the startup phase's record again: ${String(err)}`));
    });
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
    return this.elsewhere;
  }

  /** What another worker recorded becomes what this one knows. */
  private take(record: StartupPhaseRecord): void {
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
    const record = async (entry: StartupPhaseRecord): Promise<void> => {
      await store.set(KEY, entry, { ttlMs: RECORD_TTL_MS });
      state.signal.publish(STARTUP_PHASE_STATE, entry);
    };
    await state.locks.run(
      LOCKS.startupPhase,
      [KEY],
      async () => {
        this.elsewhere = false;
        const last = await store.get(KEY);
        // A record still saying `running` is of a run that did not end: this
        // caller holds the lock, so nobody is running. It answers nothing.
        if (last && last.status !== 'running') {
          const forThisStart = opts.bootId !== undefined && last.bootId === opts.bootId;
          const cleanSinceAsked = opts.adoptRecent === true && last.status === 'ok' && last.at >= askedAt;
          if (forThisStart || cleanSinceAsked) {
            if (last.status === 'ok') {
              log.info('the startup phase was run by another server-worker for this start; not run again');
              return;
            }
            throw adopted(last);
          }
        }
        const start = opts.bootId ?? this.opts.bootId;
        const mine = { by: state.signal.workerId, ...(start === undefined ? {} : { bootId: start }) };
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
