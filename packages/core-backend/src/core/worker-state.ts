import type { ILease, StateServices, StoreDeclaration } from '../contracts/state/index.js';
import type { StateBackend } from '../core-config.js';
import { closeDb, createDb, type Database } from '../modules/database/connection.js';
import { InProcessKeyedLock } from '../shared/in-process-keyed-lock.js';
import { logger } from '../shared/logging.js';
import { withinLoopTime } from '../shared/loop-time-limit.js';
import { JobRunner, MemorySharedState, MemorySignal, newWorkerId } from '../state-memory/index.js';
import { PgKeyedLock, PgSharedState, PgSignal, PgStateSession } from '../state-postgres/index.js';

const log = logger('worker-state');

/** Signal payloads too large for one notification, parked until every worker has fetched them. */
const PARKED_SIGNAL_PAYLOADS: StoreDeclaration<unknown> = { name: 'signal-payloads' };

/** How often rows of the shared stores past their lifetime are removed. */
const SHARED_STATE_SWEEP_MS = 10 * 60_000;
/**
 * THE BOUND ON WHAT THE STATE SERVICES MAY TAKE OF THE DATABASE, set once,
 * where their connections are made: a few connections (`database.max`, which
 * the composition root takes out of the worker's own allowance), and no
 * statement for longer than this. Everything the state services send (a
 * shared record, a signal, a lock's announcement) and every re-read of a
 * followed copy goes through the one handle these are set on, and the one
 * connection that is not the pool's (the session's, for listening and for
 * the locks) is given the same limit. So a database that stops answering
 * costs each of them one failed statement a few seconds later, and can hold
 * no more than those connections while it does; none of them bounds a
 * statement, counts retries or caps its outstanding statements for itself.
 * The pool every other query uses is a separate one and is not touched.
 *
 * A state statement is a row read or written by key, or a notification:
 * milliseconds. Five seconds is a database that is not answering.
 */
const STATE_STATEMENT_MS = 5_000;
/** How often a followed copy whose read failed is read again, and a gap this worker owes the others is said. */
const CATCH_UP_EVERY_MS = 5_000;
/** How long the stop waits for the jobs before it closes the state connection regardless. */
const JOBS_STOP_MS = 5_000;

/**
 * A lease whose holder is decided later. The state services are made before
 * anything else in the graph; the loop that asks for the lease is the last
 * thing started. This stands between them: `held` is false until the loop
 * is attached and takes it.
 */
export class RelayedLease implements ILease {
  private source: ILease | null = null;
  private readonly gained = new Set<() => void>();
  private readonly lost = new Set<() => void>();

  get held(): boolean {
    return this.source?.held ?? false;
  }

  onGained(listener: () => void): () => void {
    this.gained.add(listener);
    return () => this.gained.delete(listener);
  }

  onLost(listener: () => void): () => void {
    this.lost.add(listener);
    return () => this.lost.delete(listener);
  }

  /** Follow `source` from now on. Once. */
  attach(source: ILease): void {
    if (this.source) throw new Error('The lease is already attached.');
    this.source = source;
    source.onGained(() => {
      for (const listener of [...this.gained]) listener();
    });
    source.onLost(() => {
      for (const listener of [...this.lost]) listener();
    });
    if (source.held) for (const listener of [...this.gained]) listener();
  }
}

/**
 * One server-worker's state: an implementation of every state contract,
 * with what the wiring itself needs to start and stop them.
 */
export interface WorkerState extends StateServices {
  readonly backend: StateBackend;
  readonly workerId: string;
  readonly jobs: JobRunner;
  /** The lease the jobs follow; the wiring attaches the loop that asks for it. */
  readonly lease: RelayedLease;
  /**
   * The state services' own database handle, with its bounds (see
   * {@link STATE_STATEMENT_MS}): what a followed copy whose truth is a table
   * re-reads it through. Absent on the `memory` backend, where there are no
   * other workers to follow.
   */
  readonly db?: Database;
  /** Connect to the other workers. Resolves once this worker hears them. */
  start(): Promise<void>;
  /** Stop the jobs, stop hearing the others, let go of every lock, close the state's connections. Idempotent. */
  stop(): Promise<void>;
}

export interface WorkerStateOptions {
  backend: StateBackend;
  /**
   * Needed for `postgres`: where the database is, and the schema and key the
   * knowledge base's own handle has. The state services open a handle of
   * their own on it, of at most `max` connections, and close it when they
   * stop.
   */
  database?: { url: string; schema?: string; piiKey?: string; max: number };
  /** What tells this knowledge base apart from another in the same database: its schema, or empty. */
  tenantKey?: string;
  workerSlot?: string;
  /** How long the stop waits for the jobs. Default 5 s. */
  jobsStopMs?: number;
  /** The time limit on every statement of the state services. Default 5 s. */
  statementTimeoutMs?: number;
}

/**
 * THE place an implementation is chosen for each state contract. Everything
 * above the contracts is handed what this returns and never names an
 * implementation itself.
 */
export function createWorkerState(opts: WorkerStateOptions): WorkerState {
  const workerId = newWorkerId(opts.workerSlot);
  const lease = new RelayedLease();
  const jobs = new JobRunner(lease);
  // Under test a payload that would not survive the trip to another worker
  // is refused where it is published, whichever backend the suite runs on.
  const verifyPayloads = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);

  if (opts.backend === 'memory') {
    const signal = new MemorySignal({ workerId, verifyPayloads });
    const shared = new MemorySharedState();
    jobs.register({
      name: 'shared-state-sweep',
      runs: 'once',
      everyMs: SHARED_STATE_SWEEP_MS,
      firstAfterMs: SHARED_STATE_SWEEP_MS,
      run: async () => void (await shared.sweepExpired()),
    });
    // The same one retry as on Postgres (below), so a followed copy behaves
    // the same on a deployment of one worker.
    jobs.register({
      name: 'state-catch-up',
      runs: 'every-worker',
      everyMs: CATCH_UP_EVERY_MS,
      firstAfterMs: CATCH_UP_EVERY_MS,
      run: async () => signal.retryFollowed(),
    });
    return {
      backend: 'memory',
      workerId,
      signal,
      locks: new InProcessKeyedLock(),
      shared,
      lease,
      jobs,
      start: async () => undefined,
      stop: async () => {
        await jobs.stop();
        await signal.stopFollowing();
      },
    };
  }

  if (!opts.database) throw new Error('The postgres state backend needs the database.');
  const statementMs = opts.statementTimeoutMs ?? STATE_STATEMENT_MS;
  const db = createDb(opts.database.url, {
    schema: opts.database.schema,
    piiKey: opts.database.piiKey,
    max: opts.database.max,
    statementTimeoutMs: statementMs,
  });
  const pool = db.$client;
  const tenantKey = opts.tenantKey ?? '';
  const session = new PgStateSession({ connectionString: opts.database.url, timeoutMs: statementMs });
  const shared = new PgSharedState(pool);
  // The signal and its transport name each other; the transport is reached through this.
  const wire: { transport?: PgSignal } = {};
  const signal = new MemorySignal({
    workerId,
    verifyPayloads,
    relay: (outgoing) => wire.transport?.relay(outgoing),
    askOthers: (topic, question, timeoutMs) =>
      wire.transport ? wire.transport.askOthers(topic, question, timeoutMs) : Promise.resolve(undefined),
  });
  const transport = new PgSignal(signal, session, pool, { tenantKey, parked: shared.store(PARKED_SIGNAL_PAYLOADS) });
  wire.transport = transport;
  const locks = new PgKeyedLock(new InProcessKeyedLock(), session, { tenantKey, workerId, notify: pool });
  jobs.register({
    name: 'shared-state-sweep',
    runs: 'once',
    everyMs: SHARED_STATE_SWEEP_MS,
    firstAfterMs: SHARED_STATE_SWEEP_MS,
    run: async () => {
      const removed = await shared.sweepExpired();
      if (removed > 0) log.debug(`removed ${removed} expired shared-state row(s)`);
    },
  });
  // THE retry of everything that keeps up with the other workers: a followed
  // copy whose read failed is read again, and a gap this worker owes the
  // others (a signal it could not send) is said. One job for all of it, so
  // nothing that follows keeps a timer of its own, and all of it stops when
  // the jobs do.
  jobs.register({
    name: 'state-catch-up',
    runs: 'every-worker',
    everyMs: CATCH_UP_EVERY_MS,
    firstAfterMs: CATCH_UP_EVERY_MS,
    run: async () => {
      signal.retryFollowed();
      transport.sayGapIfOwed();
    },
  });
  let stopped: Promise<void> | null = null;
  return {
    backend: 'postgres',
    workerId,
    signal,
    locks,
    shared,
    lease,
    jobs,
    db,
    start: async () => {
      await session.start();
      await transport.start();
      await locks.start();
      log.info(`server-worker ${workerId} shares its state through Postgres`);
    },
    stop: () => {
      stopped ??= (async () => {
        try {
          // Waited for within a limit: a run stuck in one call (a filesystem
          // that does not answer) must not keep the connections below from
          // being closed. A run that outlasts the wait removes nothing more
          // once its call returns: it has been told to stop.
          await withinLoopTime(jobs.stop(), opts.jobsStopMs ?? JOBS_STOP_MS).catch((err: unknown) =>
            log.warn('the jobs did not stop in time; closing the state connections regardless:', { err }),
          );
          // No more re-reads, and the ones under way are let finish while
          // what they read through is still open. The pool bounds them.
          await signal.stopFollowing();
          await transport.stop().catch((err: unknown) => log.warn('stopping the signal failed:', { err }));
        } finally {
          // Whatever happened above. Ending the session is what releases
          // whatever locks are still held; the handle is this function's own.
          await session.close();
          await closeDb(db).catch((err: unknown) => log.warn('closing the state database handle failed:', { err }));
        }
      })();
      return stopped;
    },
  };
}
