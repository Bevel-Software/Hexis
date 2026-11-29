/**
 * The state contracts implemented ACROSS server-workers, on Postgres: the
 * signal over `NOTIFY`, the keyed lock over session-level advisory locks,
 * the shared stores in one table.
 *
 * Imports the contracts and the database driver, and nothing of the
 * application. Each class here carries what one worker does to the others;
 * what a worker does inside itself (queueing its own callers, running its
 * own listeners) it is handed as a contract, by the server-worker's wiring.
 */
export { PgKeyedLock, lockChannel, lockId, type PgKeyedLockOptions } from './pg-keyed-lock.js';
export { PgSharedState, type StatePool } from './pg-shared-state.js';
export { PgSignal, signalChannel, type LocalSignal, type NotifyPool, type PgSignalOptions } from './pg-signal.js';
export { PgStateSession, type PgStateSessionOptions, type SessionClient } from './pg-state-session.js';
