import { randomBytes } from 'node:crypto';

/**
 * The supervisor: the parent process of a deployment that runs several
 * server-workers.
 *
 * It starts the workers, starts another when one dies, and stops them all
 * when it is told to stop. It serves no request and knows nothing of the
 * application: it imports no module of it, so it cannot load one, and it
 * stays small enough that it has no reason to die itself.
 *
 * THE PORT. The workers are forked through Node's `cluster`, so each calls
 * `listen` on the same port as if it were alone; the supervisor opens the
 * listening socket and the workers share it. Who accepts a connection is the
 * entry point's choice of `cluster.schedulingPolicy` (see the server app's
 * `main.ts` for which and why). A reverse proxy in front sees one service on
 * one port, as before.
 *
 * WHICH WORKER DOES WHAT is not decided here. The workers are identical;
 * they agree among themselves, through the database, which one holds the
 * lease for the work that must be done once (see `contracts/state`).
 */

/** The slice of `node:cluster` the supervisor uses, so a suite can stand in for it. */
export interface ClusterLike {
  fork(env?: NodeJS.ProcessEnv): WorkerLike;
  on(event: 'exit', listener: (worker: WorkerLike, code: number | null, signal: string | null) => void): unknown;
  on(event: 'listening', listener: (worker: WorkerLike) => void): unknown;
}

export interface WorkerLike {
  readonly id: number;
  readonly process: { pid?: number; kill(signal?: NodeJS.Signals): boolean };
  isDead(): boolean;
}

/** The process as the supervisor touches it. */
export interface SupervisorProcess {
  on(event: 'SIGTERM' | 'SIGINT' | 'SIGHUP', handler: () => void): unknown;
  exit(code: number): void;
}

export interface SupervisorLog {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface SupervisorOptions {
  /** How many server-workers to keep running. */
  workers: number;
  cluster: ClusterLike;
  process: SupervisorProcess;
  log: SupervisorLog;
  /**
   * A worker that exits sooner than this after starting counts as a failed
   * start. Default 30 s.
   */
  minUptimeMs?: number;
  /**
   * This many failed starts in a row, across the workers, and the supervisor
   * gives up and exits non-zero: the fault is in the deployment (a bad
   * setting, a database that is not there), every worker meets it the same
   * way, and the container's restart policy and its log are where it shows.
   * Default 5.
   */
  maxFailedStarts?: number;
  /** How long the workers get to stop before they are killed. Default 9 s: the shutdown they run is bounded at 8. */
  shutdownGraceMs?: number;
  /** How long a rolling restart waits for a replacement to listen before it gives up on that slot. Default 5 min: a first start may clone. */
  restartWaitMs?: number;
  /** Test seams. */
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (timer: unknown) => void;
}

interface Slot {
  /** 1-based, stable across restarts: what a worker's log lines carry. */
  slot: number;
  worker: WorkerLike | null;
  startedAt: number;
  listening: boolean;
  /** Set while a worker of this slot was asked to stop, so its exit is not taken for a crash. */
  retiring: Set<number>;
}

/**
 * Start the workers and keep them running. Answers at once, with nothing:
 * what the supervisor does is seen in the workers it starts and stops, and
 * in the exit it asks of the process when it has stopped.
 *
 * SIGTERM and SIGINT stop everything: each worker is told to stop, runs its
 * own bounded shutdown (finishing the commit in flight, releasing the
 * lease), and is killed if it has not gone when the grace runs out.
 *
 * SIGHUP restarts the workers ONE AT A TIME, each replacement listening
 * before the worker it replaces is told to stop, so the port is served
 * throughout. For picking up a changed environment file or releasing memory
 * without a gap in service. A worker told to go in a restart is bounded as
 * in a stop: killed if it has not gone when the grace runs out.
 */
export function runSupervisor(opts: SupervisorOptions): void {
  const now = opts.now ?? Date.now;
  const set = opts.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clear = opts.clearTimeout ?? ((timer: unknown) => clearTimeout(timer as NodeJS.Timeout));
  const minUptimeMs = opts.minUptimeMs ?? 30_000;
  const maxFailedStarts = opts.maxFailedStarts ?? 5;
  const graceMs = opts.shutdownGraceMs ?? 9_000;
  const restartWaitMs = opts.restartWaitMs ?? 5 * 60_000;
  const { log } = opts;

  // One id for this start of the deployment, the same in every worker and in
  // every replacement of one: what lets the workers tell "the upkeep at start
  // was already done for this start" from "this is a new start".
  const bootId = randomBytes(8).toString('hex');
  const slots: Slot[] = Array.from({ length: opts.workers }, (_, i) => ({
    slot: i + 1,
    worker: null,
    startedAt: 0,
    listening: false,
    retiring: new Set<number>(),
  }));
  let stopping = false;
  let failedStarts = 0;
  let restarting = false;
  const listeningWaiters = new Map<number, () => void>();

  const slotOf = (worker: WorkerLike): Slot | undefined => slots.find((s) => s.worker?.id === worker.id);
  /**
   * EVERY worker this supervisor forked that has not exited: the one in each
   * slot, and one that was replaced in a rolling restart and is still on its
   * way out. A stop has to reach both. Counting the slots alone left a worker
   * that was told to stop when its replacement came up, and did not, running
   * after the supervisor had gone.
   */
  const forked = new Map<number, WorkerLike>();
  const alive = (): WorkerLike[] => [...forked.values()].filter((worker) => !worker.isDead());

  const start = (slot: Slot): WorkerLike => {
    const worker = opts.cluster.fork({
      SERVER_WORKER_SLOT: String(slot.slot),
      SERVER_WORKERS: String(opts.workers),
      SERVER_BOOT_ID: bootId,
    });
    forked.set(worker.id, worker);
    slot.worker = worker;
    slot.startedAt = now();
    slot.listening = false;
    log.info(`server-worker ${slot.slot} started`, { slot: slot.slot, pid: worker.process.pid });
    return worker;
  };

  let finished = false;
  const finish = (code: number): void => {
    if (finished) return;
    finished = true;
    opts.process.exit(code);
  };

  /**
   * THE ONE WAY A WORKER IS TOLD TO GO, whoever tells it: the stop of
   * everything, a worker replaced in a rolling restart, a replacement that
   * did not come up. It is asked to stop, and killed if it has not gone when
   * the grace runs out. A worker only asked would, if its own shutdown
   * stalled, stay for as long as the supervisor lives: holding its database
   * connections and whatever it had leased, with nobody left to end it.
   */
  const retire = (worker: WorkerLike): void => {
    if (worker.isDead()) return;
    worker.process.kill('SIGTERM');
    set(() => {
      if (worker.isDead()) return;
      log.warn('a server-worker did not stop in time and is killed', { pid: worker.process.pid });
      worker.process.kill('SIGKILL');
    }, graceMs);
  };

  const stopAll = (reason: string, code: number): void => {
    if (stopping) return;
    stopping = true;
    const workers = alive();
    log.info(`stopping ${workers.length} server-worker(s): ${reason}`);
    if (workers.length === 0) return finish(code);
    for (const worker of workers) retire(worker);
    // Set after the workers' own: by the time this runs, each straggler was killed.
    const timer = set(() => finish(code), graceMs);
    const poll = (): void => {
      if (alive().length === 0) {
        clear(timer);
        return finish(code);
      }
      set(poll, 50);
    };
    poll();
  };

  opts.cluster.on('listening', (worker) => {
    const slot = slotOf(worker);
    if (!slot) return;
    slot.listening = true;
    // Listening is not yet a good start: a worker that listens and dies a
    // moment later is a failed start like any other. The count goes back to
    // zero when a worker has lived `minUptimeMs` (see the exit handler).
    log.info(`server-worker ${slot.slot} is listening`, { slot: slot.slot, pid: worker.process.pid });
    listeningWaiters.get(worker.id)?.();
  });

  opts.cluster.on('exit', (worker, code, signal) => {
    forked.delete(worker.id);
    const slot = slots.find((s) => s.worker?.id === worker.id || s.retiring.has(worker.id));
    if (!slot) return;
    listeningWaiters.get(worker.id)?.();
    if (slot.retiring.delete(worker.id)) {
      log.info(`server-worker ${slot.slot} stopped after being replaced`, { slot: slot.slot });
      return;
    }
    slot.worker = null;
    slot.listening = false;
    if (stopping) return;
    const lived = now() - slot.startedAt;
    log.error(`server-worker ${slot.slot} exited`, { slot: slot.slot, code, signal, livedMs: lived });
    if (lived < minUptimeMs) {
      failedStarts++;
      if (failedStarts >= maxFailedStarts) {
        log.error(
          `${failedStarts} server-worker starts failed in a row; the supervisor is giving up. The first failure above says why.`,
        );
        return stopAll('server-workers keep failing to start', 1);
      }
    } else {
      failedStarts = 0;
    }
    // Sooner after a long life, later after each failed start, so a worker
    // that dies at start does not spin.
    const wait = lived < minUptimeMs ? Math.min(30_000, 1_000 * 2 ** (failedStarts - 1)) : 250;
    set(() => {
      if (!stopping && slot.worker === null) start(slot);
    }, wait);
  });

  const untilListening = (worker: WorkerLike): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const timer = set(() => {
        listeningWaiters.delete(worker.id);
        resolve(false);
      }, restartWaitMs);
      listeningWaiters.set(worker.id, () => {
        clear(timer);
        listeningWaiters.delete(worker.id);
        resolve(!worker.isDead());
      });
    });

  const rollingRestart = async (): Promise<void> => {
    if (restarting || stopping) return;
    restarting = true;
    log.info('restarting the server-workers one at a time');
    try {
      for (const slot of slots) {
        if (stopping) return;
        const old = slot.worker;
        if (old) slot.retiring.add(old.id);
        const replacement = start(slot);
        const up = await untilListening(replacement);
        if (!up) {
          // The replacement could not start: keep the old worker serving.
          log.error(`the replacement of server-worker ${slot.slot} did not start; the restart stops here`, { slot: slot.slot });
          if (old && !old.isDead()) {
            slot.retiring.delete(old.id);
            slot.retiring.add(replacement.id);
            retire(replacement);
            slot.worker = old;
            slot.listening = true;
          } else {
            // The old worker went meanwhile, so nothing serves this slot. A
            // replacement that is alive and never listened goes too, as the
            // worker of its slot: its exit is a failed start like any other,
            // and another is started in its place.
            retire(replacement);
          }
          return;
        }
        if (old) retire(old);
      }
      log.info('every server-worker was restarted');
    } finally {
      restarting = false;
    }
  };

  opts.process.on('SIGTERM', () => stopAll('SIGTERM', 0));
  opts.process.on('SIGINT', () => stopAll('SIGINT', 0));
  opts.process.on('SIGHUP', () => void rollingRestart());

  log.info(`supervisor starting ${opts.workers} server-workers`, { workers: opts.workers, bootId });
  for (const slot of slots) start(slot);
}
