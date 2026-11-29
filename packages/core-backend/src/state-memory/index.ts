/**
 * The state contracts implemented inside ONE process: what every unit test
 * builds on, and what a deployment that runs a single server-worker uses.
 *
 * Imports the contracts and nothing of the application. The caches, the
 * in-flight guards and the job runner here are also what a deployment of
 * several workers uses: they are a worker's own by nature, and become
 * correct across workers through the signal and the lease they are given.
 *
 * The pieces only: putting them together into one worker's state is done in
 * one place, `core/worker-state.ts`, for this implementation as for the
 * Postgres one.
 */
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
