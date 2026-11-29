/**
 * The state contracts implemented inside ONE process: what every unit test
 * builds on, and what a deployment that runs a single server-worker uses.
 *
 * Imports the contracts and nothing of the application. The caches, the
 * in-flight guards and the job runner here are also what a deployment of
 * several workers uses: they are a worker's own by nature, and become
 * correct across workers through the signal and the lease they are given.
 */
import type { ILease, ISignal, StateServices } from '../contracts/state/index.js';
import { InFlightGuards } from './in-flight-guards.js';
import { AlwaysHeldLease, JobRunner } from './job-runner.js';
import { InProcessKeyedLock as MemoryKeyedLock, type InProcessKeyedLockOptions as MemoryKeyedLockOptions } from '../shared/in-process-keyed-lock.js';
import { MemorySharedState } from './memory-shared-state.js';
import { MemorySignal } from './memory-signal.js';
import { WorkerCaches } from './worker-caches.js';

export { InFlightGuards } from './in-flight-guards.js';
export { AlwaysHeldLease, JobRunner, type JobRunnerOptions } from './job-runner.js';
// The lock inside one process is plain queueing with no I/O, so it lives with
// the shared utilities, where a module's own default can reach it too.
export {
  DEFAULT_LOCK_WAIT_MS,
  InProcessKeyedLock as MemoryKeyedLock,
  type InProcessKeyedLockOptions as MemoryKeyedLockOptions,
} from '../shared/in-process-keyed-lock.js';
export { MemorySharedState } from './memory-shared-state.js';
export {
  MemorySignal,
  MemorySignalHub,
  newWorkerId,
  type MemorySignalOptions,
  type OutgoingSignal,
} from './memory-signal.js';
export { WorkerCaches } from './worker-caches.js';

/** {@link StateServices} with the concrete job runner, which the server-worker starts and stops. */
export interface RunnableState extends StateServices {
  readonly jobs: JobRunner;
}

export interface MemoryStateOptions {
  /** A signal joined to other workers' (a `MemorySignalHub`'s). Default: a signal of its own. */
  signal?: ISignal;
  /** The other workers' shared state, for a suite that stands several workers up in one process. */
  shared?: MemorySharedState;
  /** The lock shared with the other workers of such a suite. */
  locks?: MemoryKeyedLock;
  lease?: ILease;
  lockOrder?: MemoryKeyedLockOptions['onOrderViolation'];
  now?: () => number;
}

/** Every state contract, inside this process. */
export function createMemoryState(opts: MemoryStateOptions = {}): RunnableState {
  const signal = opts.signal ?? new MemorySignal({ verifyPayloads: process.env.NODE_ENV === 'test' });
  const lease = opts.lease ?? new AlwaysHeldLease();
  return {
    signal,
    locks: opts.locks ?? new MemoryKeyedLock({ onOrderViolation: opts.lockOrder }),
    shared: opts.shared ?? new MemorySharedState(opts.now),
    lease,
    jobs: new JobRunner(lease),
    caches: new WorkerCaches(signal, opts.now),
    inFlight: new InFlightGuards(),
  };
}
