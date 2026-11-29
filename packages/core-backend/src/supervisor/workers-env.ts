import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/** Where a server-worker keeps what outlives a request: inside its own process, or shared through Postgres. */
export type StateBackend = 'memory' | 'postgres';

/**
 * The environment with an env file under it: what the file names and the
 * process's environment does not. The environment wins, as it does when the
 * application loads the same file for itself.
 *
 * For the process's entry, which decides between supervisor and
 * server-worker BEFORE the application (and with it the application's own
 * loading of the file) is loaded: without this a `SERVER_WORKERS=4` written
 * only in the file would start one process. Nothing is written to the
 * process's environment here; a missing or unreadable file changes nothing.
 */
export function envWithFile(file: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return env;
  }
  return { ...parseEnv(text), ...env };
}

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

/** What ONE server-worker may take of what the deployment's workers share: database connections, CPU. */
export interface WorkerSizing {
  /** The most connections this worker's database pool opens. */
  dbPoolMax: number;
  /** The most threads this worker extracts documents on at once. */
  extractionThreads: number;
}

/**
 * The share of ONE server-worker.
 *
 * Every worker has a database pool and a document-extraction pool of its
 * own, so a limit that was right for one process is multiplied by the number
 * of workers. Postgres refuses connections past `max_connections` (100
 * unless raised), and each worker also holds two connections outside its
 * pool (the one it hears the others on, and the commit-worker lease when it
 * holds it). So with several workers the pool defaults to an equal share of
 * 96 connections less those two, never over the 10 a single process has
 * always had and never under 4: 10 each up to eight workers, 6 each at
 * twelve, 4 each from fourteen. Up to sixteen workers that fits a default
 * database; past sixteen `max_connections` has to be raised. `DB_POOL_MAX`
 * sets the pool outright, per worker, for a database with a higher limit.
 *
 * Extraction is CPU: four threads in one process, two per worker when there
 * are several, since the workers are already one per core.
 */
export function workerSizingFromEnv(env: NodeJS.ProcessEnv = process.env): WorkerSizing {
  const { workers } = workersFromEnv(env);
  const raw = (env.DB_POOL_MAX ?? '').trim();
  let dbPoolMax = workers === 1 ? 10 : Math.min(10, Math.max(4, Math.floor(96 / workers) - 2));
  if (raw !== '') {
    const named = Number(raw);
    if (!Number.isInteger(named) || named < 2 || named > 500) {
      throw new Error(`DB_POOL_MAX must be a whole number from 2 to 500 (connections per server-worker); got "${raw}"`);
    }
    dbPoolMax = named;
  }
  return { dbPoolMax, extractionThreads: workers === 1 ? 4 : 2 };
}
