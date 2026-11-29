/** Where a server-worker keeps what outlives a request: inside its own process, or shared through Postgres. */
export type StateBackend = 'memory' | 'postgres';

/**
 * How many server-workers the deployment runs (`SERVER_WORKERS`, default 1)
 * and where they keep shared state (`STATE_BACKEND`, default `postgres` for
 * more than one worker, else `memory`). More than one worker with `memory`
 * is refused: each worker would keep its own locks and its own pending
 * records, on one set of checkouts.
 *
 * Read by the supervisor to know how many to start, and by each
 * server-worker's configuration to know which backend it is on, so the two
 * cannot disagree.
 */
export function workersFromEnv(env: NodeJS.ProcessEnv = process.env): { workers: number; stateBackend: StateBackend } {
  const raw = (env.SERVER_WORKERS ?? '').trim();
  const workers = raw === '' ? 1 : Number(raw);
  if (!Number.isInteger(workers) || workers < 1 || workers > 64) {
    throw new Error(`SERVER_WORKERS must be a whole number from 1 to 64; got "${raw}"`);
  }
  const named = (env.STATE_BACKEND ?? '').trim().toLowerCase();
  if (named !== '' && named !== 'memory' && named !== 'postgres') {
    throw new Error(`STATE_BACKEND must be "memory" or "postgres"; got "${named}"`);
  }
  if (workers > 1 && named === 'memory') {
    throw new Error(
      'STATE_BACKEND=memory cannot be used with SERVER_WORKERS above 1: each server-worker would keep its own locks ' +
        'and pending records over one set of checkouts. Remove STATE_BACKEND, or set it to "postgres".',
    );
  }
  return { workers, stateBackend: (named || (workers > 1 ? 'postgres' : 'memory')) as StateBackend };
}
