import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dropScratchDatabases, openMigratedScratchDb, PG_ADMIN_URL, PG_TEST_TIMEOUT } from '../../__tests__/pg-scratch.js';
import { keyedLockContract, sharedStateContract } from '../../__tests__/state-contract-suites.js';
import type { AskTopic, SignalTopic } from '../../contracts/state/index.js';
import type { Database } from '../../modules/database/connection.js';
import { MemoryKeyedLock, MemorySignal, WorkerCaches } from '../../state-memory/index.js';
import { PgKeyedLock, PgSharedState, PgSignal, PgStateSession } from '../index.js';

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
  let closeDb: () => Promise<void>;
  let workers: Worker[] = [];

  async function startWorker(id: string): Promise<Worker> {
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
    const transport = new PgSignal(signal, session, pool, { parked: shared.store({ name: 'signal-payloads' }) });
    wire.transport = transport;
    const locks = new PgKeyedLock(new MemoryKeyedLock(), session, { workerId: id, notify: pool });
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
    await closeDb();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('shared state', () => {
    sharedStateContract(async () => ({ a: new PgSharedState(db.$client), b: new PgSharedState(db.$client) }));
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

    it('a worker whose connection dropped and came back treats what it holds as stale', async () => {
      const a = await startWorker('a');
      const b = await startWorker('b');
      const cache = new WorkerCaches(b.signal).create<string>({ name: 'tree', dropOn: [{ topic: CHANGED }] });
      cache.set('k', 'before', cache.begin());
      let gaps = 0;
      b.signal.onGap(() => gaps++);
      // The server ends b's state connection, as a failover or a network drop would.
      await db.$client.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'hexis-state' and pid <> pg_backend_pid() and query ilike '%listen%'",
      );
      await eventually(() => gaps >= 1, 10_000);
      expect(cache.get('k')).toBeUndefined();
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
