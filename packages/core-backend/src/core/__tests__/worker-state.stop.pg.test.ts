import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dropScratchDatabases, openMigratedScratchDb, PG_ADMIN_URL, PG_TEST_TIMEOUT } from '../../__tests__/pg-scratch.js';
import type { Database } from '../../modules/database/index.js';
import { createWorkerState } from '../worker-state.js';

/**
 * A server-worker's state holds a database connection of its own (the one it
 * hears the others on and holds its locks through). Stopping the state must
 * close it, whatever else is stuck: a graph a tenant host evicts would
 * otherwise leave one open per eviction, with the locks it held.
 */
describe.skipIf(!PG_ADMIN_URL)('a worker\'s state, when it is stopped', () => {
  let db: Database;
  let closeDb: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ db, close: closeDb } = await openMigratedScratchDb('workerstop'));
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await closeDb?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  /** The session-level advisory locks held in this database: what a state connection that is still open keeps. */
  async function sessionLocksHeld(): Promise<number> {
    const { rows } = await db.$client.query(
      `select count(*)::int as held from pg_locks
        where locktype = 'advisory' and granted
          and database = (select oid from pg_database where datname = current_database())`,
    );
    return (rows[0] as { held: number }).held;
  }

  const database = () => ({
    url: (db.$client as unknown as { options: { connectionString: string } }).options.connectionString,
    max: 2,
  });

  /**
   * THE bound on what the state services take of the database is set where
   * their handle is made: every statement through it has a time limit. A
   * database that does not answer costs a state statement that limit, and
   * the connection is not kept for it.
   */
  it('a statement through the state handle that the database does not answer in time fails, and the handle goes on working', async () => {
    const state = createWorkerState({ backend: 'postgres', database: database(), statementTimeoutMs: 300 });
    try {
      await state.start();
      const started = Date.now();
      await expect(state.db!.$client.query('select pg_sleep(10)')).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(5_000);
      // Through the shared store as well, which is what the modules hold: a write that waits behind a held key.
      const store = state.shared.store<{ n: number }>({ name: 'test-bounded' });
      await store.set('k', { n: 1 });
      expect(await store.get('k')).toEqual({ n: 1 });
    } finally {
      await state.stop();
    }
  }, PG_TEST_TIMEOUT);

  it('closes its state connection though a job never stops', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const state = createWorkerState({ backend: 'postgres', database: database(), jobsStopMs: 100 });
    try {
      await state.start();
      let running = false;
      state.jobs.register({
        name: 'test-never-stops',
        runs: 'every-worker',
        // Stuck in one call that does not answer, deaf to the stop.
        run: () => {
          running = true;
          return new Promise<void>(() => undefined);
        },
      });
      state.jobs.start();
      await vi.waitFor(() => expect(running).toBe(true));
      // Something held through the state connection, by work that is not over.
      void state.locks
        .run({ name: 'test-kind', rank: 1 }, ['held-at-stop'], () => new Promise<void>(() => undefined))
        .catch(() => undefined);
      await vi.waitFor(async () => expect(await sessionLocksHeld()).toBe(1), { timeout: 5_000 });

      const started = Date.now();
      await state.stop();
      expect(Date.now() - started).toBeLessThan(5_000);
      // The connection is gone, and with it what it held.
      await vi.waitFor(async () => expect(await sessionLocksHeld()).toBe(0), { timeout: 5_000 });
    } finally {
      // Whatever failed above: no state connection is left behind, connecting again. (A second stop is the first.)
      await state.stop();
    }
  }, PG_TEST_TIMEOUT);
});
