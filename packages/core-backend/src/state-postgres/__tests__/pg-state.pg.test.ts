import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dropScratchDatabases, openMigratedScratchDb, PG_ADMIN_URL, PG_TEST_TIMEOUT } from '../../__tests__/pg-scratch.js';
import { keyedLockContract, sharedStateContract } from '../../__tests__/state-contract-suites.js';
import type { AskTopic, SignalTopic } from '../../contracts/state/index.js';
import type { Database } from '../../modules/database/index.js';
import { MemorySignal } from '../../state-memory/index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../shared/in-process-keyed-lock.js';
import { PgKeyedLock, PgSharedState, PgSignal, PgStateSession } from '../index.js';
import type { StatePool } from '../pg-shared-state.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `check` holds, or fails after `ms`. */
async function eventually(check: () => boolean, ms = 3_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('did not happen in time');
    await sleep(10);
  }
}

/** One server-worker's state on Postgres, as the wiring builds it. */
interface Worker {
  id: string;
  session: PgStateSession;
  signal: MemorySignal;
  transport: PgSignal;
  locks: PgKeyedLock;
  shared: PgSharedState;
  stop(): Promise<void>;
}

describe.skipIf(!PG_ADMIN_URL)('state on Postgres, across two workers', () => {
  let db: Database;
  // Unset when the scratch database could not be made or migrated: the
  // clean-up below must still run, and say nothing in place of that failure.
  let closeDb: (() => Promise<void>) | undefined;
  let workers: Worker[] = [];

  async function startWorker(id: string, tenantKey = ''): Promise<Worker> {
    const pool = db.$client;
    const session = new PgStateSession({ connectionString: pool.options.connectionString, heartbeatMs: 0 });
    const shared = new PgSharedState(pool);
    // The signal and its transport name each other: the transport is reached through this.
    const wire: { transport?: PgSignal } = {};
    const signal = new MemorySignal({
      workerId: id,
      verifyPayloads: true,
      relay: (outgoing) => wire.transport!.relay(outgoing),
      askOthers: (topic, question, timeoutMs) => wire.transport!.askOthers(topic, question, timeoutMs),
    });
    const transport = new PgSignal(signal, session, pool, {
      tenantKey,
      parked: shared.store({ name: 'signal-payloads' }),
    });
    wire.transport = transport;
    const locks = new PgKeyedLock(new MemoryKeyedLock(), session, { tenantKey, workerId: id, notify: pool });
    await session.start();
    await transport.start();
    await locks.start();
    const worker: Worker = {
      id,
      session,
      signal,
      transport,
      locks,
      shared,
      stop: async () => {
        await transport.stop();
        await session.close();
      },
    };
    workers.push(worker);
    return worker;
  }

  beforeAll(async () => {
    ({ db, close: closeDb } = await openMigratedScratchDb('state'));
  }, PG_TEST_TIMEOUT);

  afterEach(async () => {
    await Promise.all(workers.map((worker) => worker.stop()));
    workers = [];
    await db.$client.query('delete from shared_state');
  });

  afterAll(async () => {
    await closeDb?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('shared state', () => {
    sharedStateContract(async () => ({ a: new PgSharedState(db.$client), b: new PgSharedState(db.$client) }));

    /**
     * `update` reads, decides and writes. A `take` that slipped in between
     * would be undone by that write: the record it took, written back. Every
     * write of a key therefore waits for the key's lock, the one-statement
     * writes too. Here the lock is held by hand, as an update in the middle
     * of its work holds it.
     */
    /**
     * The sweep of expired rows takes no key's lock. A record an `update`
     * read as live may run out, and be swept, before the update writes: with
     * the row gone, a write that looked to the row for the lifetime to keep
     * would put the record back with none, to stay for ever.
     */
    it('an update whose record ran out and was swept before its write does not bring it back without an end', async () => {
      const pool = db.$client;
      // The same pool, with the sweep run just before the update's write.
      let before: (() => Promise<void>) | undefined;
      const interrupted = {
        query: (text: string, values?: unknown[]) => pool.query(text, values),
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async (text: string, values?: unknown[]) => {
              if (before && text.trimStart().startsWith('insert into shared_state')) {
                const run = before;
                before = undefined;
                await run();
              }
              return client.query(text, values);
            },
            release: (err?: Error | boolean) => client.release(err),
          };
        },
      } as unknown as StatePool;
      const store = new PgSharedState(interrupted).store<{ n: number }>({ name: 'test-swept-mid-update' });
      // A life long enough that the update's read finds the record live on a
      // slow machine, and a wait before the write that outlasts it.
      await store.set('k', { n: 1 }, { ttlMs: 1_500 });
      before = async () => {
        await sleep(2_000);
        expect(await new PgSharedState(pool).sweepExpired()).toBeGreaterThanOrEqual(1);
      };

      let seen: { n: number } | undefined;
      await store.update('k', (current) => {
        seen = current;
        return { n: (current?.n ?? 0) + 1 };
      });

      // The edge under test is "live at the read": without it this proves nothing.
      expect(seen).toEqual({ n: 1 });
      expect(await store.get('k')).toBeUndefined();
      const { rows } = await pool.query(
        "select expires_at is null as endless from shared_state where store = 'test-swept-mid-update' and key = 'k'",
      );
      expect(rows.map((row) => row.endless)).toEqual([false]);
    });

    /**
     * A write begins its transaction and then waits for the key's lock. The
     * record it is about may run out during that wait. Judged by the moment
     * the transaction began, it would still be taken as there.
     */
    it('a record that ran out while a write waited for the key is gone to that write', async () => {
      const store = new PgSharedState(db.$client).store<{ n: number }>({ name: 'test-expiry-under-lock' });
      // One key per write, so that neither depends on which is let in first.
      await store.set('taken', { n: 1 }, { ttlMs: 150 });
      await store.set('replaced', { n: 1 }, { ttlMs: 150 });
      const holder = await db.$client.connect();
      try {
        await holder.query('begin');
        for (const key of ['taken', 'replaced']) {
          await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`shared_state:test-expiry-under-lock:${key}`]);
        }
        // Asked while the records are live; answered after they have run out.
        const taken = store.take('taken');
        const kept = store.setIfAbsent('replaced', { n: 2 });
        await sleep(400);
        await holder.query('commit');
        expect(await taken).toBeUndefined();
        // Absent, so the newcomer takes its place.
        expect(await kept).toBe(true);
        expect(await store.get('replaced')).toEqual({ n: 2 });
      } finally {
        await holder.query('rollback').catch(() => undefined);
        holder.release();
      }
    });

    /**
     * `update` reads a record and writes what it was changed to. A record
     * with a lifetime keeps that lifetime through an update that names none.
     * If it runs out in the moment between the read and the write, it must
     * not come back as a record that never ends.
     */
    it('an update of a record that runs out between its read and its write does not bring it back for good', async () => {
      const store = new PgSharedState(db.$client).store<{ n: number }>({ name: 'test-update-expiry' });
      await store.set('k', { n: 1 }, { ttlMs: 10_000 });
      // The read sees it live; then its end is moved into the past, as time passing would.
      await store.update('k', (current) => {
        expect(current).toEqual({ n: 1 });
        return { n: 2 };
      });
      expect(await store.get('k')).toEqual({ n: 2 });
      const { rows } = await db.$client.query("select expires_at is not null as ends from shared_state where store = 'test-update-expiry' and key = 'k'");
      // Still a record with an end: the one it had.
      expect(rows[0]?.ends).toBe(true);

      // And the edge itself: live at the read, run out by the write. Time
      // really passes between the two, on a record with a short life.
      await store.set('k', { n: 1 }, { ttlMs: 1_500 });
      const pool = db.$client;
      const raced = {
        query: pool.query.bind(pool),
        connect: async () => {
          const client = await pool.connect();
          let read = false;
          return {
            query: async (text: string, values?: unknown[]) => {
              const result = await client.query(text, values as never[]);
              if (!read && /^select value, expires_at/.test(text)) {
                read = true;
                await sleep(2_000);
              }
              return result;
            },
            release: (err?: Error | boolean) => client.release(err),
          };
        },
      } as unknown as ConstructorParameters<typeof PgSharedState>[0];
      let seen: { n: number } | undefined;
      await new PgSharedState(raced).store<{ n: number }>({ name: 'test-update-expiry' }).update('k', (current) => {
        seen = current;
        return { n: 3 };
      });
      // Changed as a live record, and gone at the end it had.
      expect(seen).toEqual({ n: 1 });
      expect(await store.get('k')).toBeUndefined();
    });

    it.each([
      ['set', (store: ReturnType<PgSharedState['store']>) => store.set('k', { n: 2 })],
      ['setIfAbsent', (store: ReturnType<PgSharedState['store']>) => store.setIfAbsent('k', { n: 2 })],
      ['delete', (store: ReturnType<PgSharedState['store']>) => store.delete('k')],
      ['take', (store: ReturnType<PgSharedState['store']>) => store.take('k')],
      ['update', (store: ReturnType<PgSharedState['store']>) => store.update('k', () => ({ n: 3 }))],
    ] as const)('%s waits for a write of the same key that is in progress, and not for another key', async (_name, write) => {
      const store = new PgSharedState(db.$client).store<{ n: number }>({ name: 'test-writes' });
      await store.set('k', { n: 1 });
      const holder = await db.$client.connect();
      try {
        await holder.query('begin');
        await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['shared_state:test-writes:k']);
        let done = false;
        const writing = write(store).then(() => {
          done = true;
        });
        // Another key is written meanwhile.
        await store.set('other', { n: 9 });
        expect(await store.get('other')).toEqual({ n: 9 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(done).toBe(false);
        await holder.query('commit');
        await writing;
        expect(done).toBe(true);
      } finally {
        await holder.query('rollback').catch(() => undefined);
        holder.release();
      }
    });
  });

  describe('keyed lock', () => {
    keyedLockContract(async () => ({ a: (await startWorker('a')).locks, b: (await startWorker('b')).locks }));

    it('a worker that dies lets go of what it held', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      const kind = { name: 'test-checkout', rank: 20 };
      let entered = false;
      const stuck = a.locks.run(kind, ['main'], async () => {
        entered = true;
        await new Promise(() => undefined);
      });
      void stuck.catch(() => undefined);
      await eventually(() => entered);
      await a.session.close();
      await expect(b.locks.run(kind, ['main'], async () => 'taken over')).resolves.toBe('taken over');
    });

    it('a busy worker does not keep a key from another worker that waits for it', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      const kind = { name: 'test-checkout', rank: 20 };
      let busy = true;
      let turns = 0;
      // Worker a hands the key from one of its callers straight to the next, for as long as `busy`.
      const churn = Array.from({ length: 3 }, async () => {
        while (busy) {
          await a.locks.run(kind, ['hot'], async () => {
            turns++;
            await sleep(5);
          });
        }
      });
      await eventually(() => turns > 3);
      const startedAt = Date.now();
      await b.locks.run(kind, ['hot'], async () => undefined);
      const waited = Date.now() - startedAt;
      busy = false;
      await Promise.all(churn);
      expect(waited).toBeLessThan(1_500);
    });
  });

  describe('signal', () => {
    const CHANGED: SignalTopic<{ paths: string[] }> = { name: 'test-changed' };
    const WHO: AskTopic<{ id: string }, { owner: string }> = { name: 'test-who' };

    /**
     * A payload that cannot be written down can never be sent. Left at the
     * head of the queue it would be tried again for ever, and nothing
     * published after it would leave this worker.
     */
    it('drops a signal that cannot be written down, and sends the ones behind it', async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const a = await startWorker('a');
        const b = await startWorker('b');
        const heard: string[] = [];
        b.signal.on(CHANGED, 'every-worker', (p) => void heard.push(p.paths[0]!));
        // Handed to the transport as the signal hands it, past the check a suite's signal makes first.
        a.transport.relay({ topic: CHANGED.name, payload: { paths: ['never'], n: 1n } });
        a.signal.publish(CHANGED, { paths: ['after'] });
        await eventually(() => heard.includes('after'));
        expect(heard).toEqual(['after']);
      } finally {
        // Whatever happened above: the next test's errors are its own to show.
        quiet.mockRestore();
      }
    });

    /**
     * A LISTEN that failed is no LISTEN. With the channel left on the books
     * as listened to, the next caller would skip its own and hear nothing
     * until the connection was made again.
     */
    it('a channel whose LISTEN failed is listened to again by the next caller', async () => {
      const a = await startWorker('a');
      const query = a.session.query.bind(a.session);
      let fail = true;
      a.session.query = async (text: string, values?: unknown[]) => {
        if (fail && /^listen /.test(text)) {
          fail = false;
          throw new Error('the connection hiccuped');
        }
        return query(text, values);
      };
      await expect(a.session.listen('test_channel', () => undefined)).rejects.toThrow('hiccuped');
      const heard: string[] = [];
      await a.session.listen('test_channel', (payload) => void heard.push(payload));
      await db.$client.query("select pg_notify('test_channel', 'hello')");
      await eventually(() => heard.length > 0);
      expect(heard).toEqual(['hello']);
    });

    it('reaches every-worker listeners on the other worker, in order, and origin-worker listeners only at home', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      const heard: string[] = [];
      b.signal.on(CHANGED, 'every-worker', (p, origin) => void heard.push(`b:${p.paths[0]}:${origin.workerId}:${origin.local}`));
      b.signal.on(CHANGED, 'origin-worker', () => void heard.push('b:origin'));
      a.signal.on(CHANGED, 'origin-worker', (p) => void heard.push(`a:origin:${p.paths[0]}`));
      for (let i = 0; i < 30; i++) a.signal.publish(CHANGED, { paths: [String(i)] });
      await eventually(() => heard.filter((h) => h.startsWith('b:')).length === 30);
      expect(heard.filter((h) => h.startsWith('b:'))).toEqual(
        Array.from({ length: 30 }, (_, i) => `b:${i}:a:false`),
      );
      expect(heard.filter((h) => h.startsWith('a:origin'))).toHaveLength(30);
    });

    it('carries a payload too large for one notification', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      const paths = Array.from({ length: 3_000 }, (_, i) => `KnowledgeBase/Engineering/Knowledge/page-${i}.md`);
      let got: string[] | null = null;
      const order: string[] = [];
      b.signal.on(CHANGED, 'every-worker', (p) => {
        order.push(p.paths.length > 1 ? 'large' : 'small');
        if (p.paths.length > 1) got = p.paths;
      });
      a.signal.publish(CHANGED, { paths });
      a.signal.publish(CHANGED, { paths: ['after'] });
      await eventually(() => order.length === 2);
      expect(got).toEqual(paths);
      expect(order).toEqual(['large', 'small']);
    });

    it('a question is answered by the worker that can', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      b.signal.answer(WHO, (q) => (q.id === 'held-by-b' ? { owner: 'b' } : undefined));
      expect(await a.signal.ask(WHO, { id: 'held-by-b' })).toEqual({ owner: 'b' });
      expect(await a.signal.ask(WHO, { id: 'nobody' }, { timeoutMs: 150 })).toBeUndefined();
    });

    it('never reaches the workers of another knowledge base in the same database', async () => {
      // `plumless` and `buckeroo` have the same CRC-32: a channel named by a
      // short checksum of the knowledge base would be one channel for both.
      const mine = await startWorker('a', 'plumless');
      const sameKb = await startWorker('b', 'plumless');
      const otherKb = await startWorker('c', 'buckeroo');
      const heard: string[] = [];
      sameKb.signal.on(CHANGED, 'every-worker', () => void heard.push('same'));
      otherKb.signal.on(CHANGED, 'every-worker', () => void heard.push('other'));
      otherKb.signal.answer(WHO, () => ({ owner: 'other' }));

      mine.signal.publish(CHANGED, { paths: ['x.md'] });
      await eventually(() => heard.includes('same'));
      expect(await mine.signal.ask(WHO, { id: 'anyone' }, { timeoutMs: 300 })).toBeUndefined();
      expect(heard).toEqual(['same']);
    });

    it('a worker whose connection dropped and came back treats what it holds as stale', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      let gaps = 0;
      b.signal.onGap(() => gaps++);
      // The server ends the state connections of THIS scratch database, as a
      // failover or a network drop would. Only this database's: the server
      // is shared with the suites running beside this one.
      await db.$client.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and application_name = 'hexis-state' and pid <> pg_backend_pid() and query ilike '%listen%'",
      );
      await eventually(() => gaps >= 1, 10_000);
      // And it hears the others again afterwards.
      const heard: string[] = [];
      b.signal.on(CHANGED, 'every-worker', (p) => void heard.push(p.paths[0]!));
      await eventually(() => {
        a.signal.publish(CHANGED, { paths: ['again'] });
        return heard.length > 0;
      }, 10_000);
    });
  });
});
