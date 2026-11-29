import type { ILease, StateServices, StoreDeclaration } from '../contracts/state/index.js';
import type { StateBackend } from '../core-config.js';
import type { Database } from '../modules/database/connection.js';
import { InProcessKeyedLock } from '../shared/in-process-keyed-lock.js';
import { logger } from '../shared/logging.js';
import {
  InFlightGuards,
  JobRunner,
  MemorySharedState,
  MemorySignal,
  WorkerCaches,
  newWorkerId,
} from '../state-memory/index.js';
import { PgKeyedLock, PgSharedState, PgSignal, PgStateSession } from '../state-postgres/index.js';

const log = logger('worker-state');

/** Signal payloads too large for one notification, parked until every worker has fetched them. */
const PARKED_SIGNAL_PAYLOADS: StoreDeclaration<unknown> = { name: 'signal-payloads' };

/** How often rows of the shared stores past their lifetime are removed. */
const SHARED_STATE_SWEEP_MS = 10 * 60_000;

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
  /** Connect to the other workers. Resolves once this worker hears them. */
  start(): Promise<void>;
  /** Stop the jobs, stop hearing the others, let go of every lock. Idempotent. */
  stop(): Promise<void>;
  /** What was declared through the contracts, for the state register. */
  describe(): StateRegister;
}

/** Everything a graph declared through the state contracts. Sorted, so it can be compared. */
export interface StateRegister {
  backend: StateBackend;
  caches: ReadonlyArray<{ name: string; ttlMs?: number; maxEntries?: number; dropOn: readonly string[] }>;
  stores: readonly string[];
  jobs: ReadonlyArray<{ name: string; runs: 'once' | 'every-worker'; everyMs?: number }>;
  inFlightGuards: readonly string[];
  signals: ReadonlyArray<{ topic: string; audience: 'every-worker' | 'origin-worker'; listeners: number }>;
}

export interface WorkerStateOptions {
  backend: StateBackend;
  /** Needed for `postgres`. */
  db?: Database;
  /** What tells this knowledge base apart from another in the same database: its schema, or empty. */
  tenantKey?: string;
  workerSlot?: string;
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
  const inFlight = new InFlightGuards();
  // Under test a payload that would not survive the trip to another worker
  // is refused where it is published, whichever backend the suite runs on.
  const verifyPayloads = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);

  if (opts.backend === 'memory') {
    const signal = new MemorySignal({ workerId, verifyPayloads });
    const shared = new MemorySharedState();
    const caches = new WorkerCaches(signal);
    jobs.register({
      name: 'shared-state-sweep',
      runs: 'once',
      everyMs: SHARED_STATE_SWEEP_MS,
      firstAfterMs: SHARED_STATE_SWEEP_MS,
      run: async () => void (await shared.sweepExpired()),
    });
    return {
      backend: 'memory',
      workerId,
      signal,
      locks: new InProcessKeyedLock(),
      shared,
      lease,
      jobs,
      caches,
      inFlight,
      start: async () => undefined,
      stop: () => jobs.stop(),
      describe: () => ({
        backend: 'memory',
        caches: caches.declared(),
        stores: shared.declared(),
        jobs: jobs.declared(),
        inFlightGuards: inFlight.declared(),
        signals: signal.listening(),
      }),
    };
  }

  if (!opts.db) throw new Error('The postgres state backend needs the database.');
  const pool = opts.db.$client;
  const tenantKey = opts.tenantKey ?? '';
  const session = new PgStateSession({ connectionString: pool.options.connectionString });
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
  const caches = new WorkerCaches(signal);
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
  let stopped: Promise<void> | null = null;
  return {
    backend: 'postgres',
    workerId,
    signal,
    locks,
    shared,
    lease,
    jobs,
    caches,
    inFlight,
    start: async () => {
      await session.start();
      await transport.start();
      await locks.start();
      log.info(`server-worker ${workerId} shares its state through Postgres`);
    },
    stop: () => {
      stopped ??= (async () => {
        await jobs.stop();
        await transport.stop().catch((err: unknown) => log.warn('stopping the signal failed:', { err }));
        // Ending the session is what releases whatever locks are still held.
        await session.close();
      })();
      return stopped;
    },
    describe: () => ({
      backend: 'postgres',
      caches: caches.declared(),
      stores: shared.declared(),
      jobs: jobs.declared(),
      inFlightGuards: inFlight.declared(),
      signals: signal.listening(),
    }),
  };
}
