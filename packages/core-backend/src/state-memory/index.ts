/**
 * The state contracts implemented inside ONE process: what every unit test
 * builds on, and what a deployment that runs a single server-worker uses.
 *
 * Imports the contracts and nothing of the application. The job runner here
 * is also what a deployment of several workers uses: it is a worker's own by
 * nature, and becomes correct across workers through the lease it is given.
 *
 * The pieces only: putting them together into one worker's state is done in
 * one place, `core/worker-state.ts`, for this implementation as for the
 * Postgres one. The lock inside one process is plain queueing with no I/O,
 * so it lives with the shared utilities (`shared/in-process-keyed-lock.ts`),
 * where a module's own default can reach it too.
 */
export { JobRunner } from './job-runner.js';
export { MemorySharedState } from './memory-shared-state.js';
export { MemorySignal, newWorkerId } from './memory-signal.js';
