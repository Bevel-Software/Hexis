import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ISharedStore, SignalTopic } from '../../contracts/state/index.js';
import { MemorySignal } from '../../state-memory/index.js';
import { PgSharedState, PgSignal, PgStateSession } from '../index.js';

/**
 * The signal over Postgres, when the database stops answering without
 * failing: a query that is never answered. No database here: the carrier is
 * given a connection the test speaks on, and a pool and a store that hang.
 */
const TOPIC: SignalTopic<{ n: number }> = { name: 'numbers' };
const never = (): Promise<never> => new Promise<never>(() => undefined);

function carrier(opts: { parkedGet?: (key: string) => Promise<unknown>; query?: () => Promise<unknown>; maxWorkersHeard?: number }) {
  const wire: { transport?: PgSignal } = {};
  const local = new MemorySignal({
    workerId: 'here',
    relay: (outgoing) => wire.transport?.relay(outgoing),
    askOthers: () => Promise.resolve(undefined),
  });
  let deliver: (payload: string) => void = () => undefined;
  const session = {
    listen: async (_channel: string, handler: (payload: string) => void) => {
      deliver = handler;
      return () => undefined;
    },
    onRestored: () => () => undefined,
  };
  const parked = { get: opts.parkedGet ?? (async () => undefined), set: async () => undefined } as unknown as ISharedStore<unknown>;
  const transport = new PgSignal(local, session as never, { query: opts.query ?? (async () => undefined) }, {
    parked,
    ioMs: 40,
    stopFlushMs: 60,
    ...(opts.maxWorkersHeard === undefined ? {} : { maxWorkersHeard: opts.maxWorkersHeard }),
  });
  wire.transport = transport;
  return { local, transport, fromElsewhere: (envelopes: unknown[]) => deliver(JSON.stringify(envelopes)) };
}

describe('PgSignal, when the database does not answer', () => {
  afterEach(() => vi.restoreAllMocks());

  /**
   * Arrivals are delivered in order, each after the one before it. A parked
   * payload whose fetch is never answered would hold back every signal that
   * arrives after it, for the life of the process.
   */
  it('a parked payload that is never fetched is a signal missed, and the signals after it are delivered', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { local, transport, fromElsewhere } = carrier({ parkedGet: never });
    await transport.start();
    const heard: number[] = [];
    let gaps = 0;
    local.on(TOPIC, 'every-worker', ({ n }) => void heard.push(n));
    local.onGap(() => void gaps++);
    fromElsewhere([{ w: 'there', t: TOPIC.name, r: 'parked-key' }]);
    fromElsewhere([{ w: 'there', t: TOPIC.name, p: { n: 2 } }]);
    // The second waits behind the first, and is not lost with it.
    expect(heard).toEqual([]);
    await vi.waitFor(() => expect(heard).toEqual([2]), { timeout: 2000 });
    expect(gaps).toBe(1);
  });

  /**
   * A worker's stop closes its state connection AFTER the signal has
   * stopped. A send that is never answered must not keep the stop from
   * getting there.
   */
  it('a stop does not wait for ever for signals the database never takes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { local, transport } = carrier({ query: never });
    await transport.start();
    local.publish(TOPIC, { n: 1 });
    local.publish(TOPIC, { n: 2 });
    const started = Date.now();
    await transport.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  /**
   * A send given up on is not cancelled: it may be lost, or arrive after the
   * signals sent behind it. Either way the other workers cannot trust what
   * they keep from this one, and are told so with the next notification.
   */
  it('after a send that was given up on, the next notification tells the others that signals may be missing or late', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent: unknown[][] = [];
    let answer = false;
    const query = (_text?: string, values?: unknown[]): Promise<unknown> => {
      if (!answer) return never();
      sent.push(JSON.parse(String(values?.[1])) as unknown[]);
      return Promise.resolve();
    };
    const { local, transport } = carrier({ query: query as () => Promise<unknown> });
    await transport.start();
    local.publish(TOPIC, { n: 1 });
    await transport.flushed();
    expect(sent).toEqual([]);
    answer = true;
    local.publish(TOPIC, { n: 2 });
    await transport.flushed();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject([{ w: 'here', gap: true, n: 1 }, { w: 'here', t: TOPIC.name, n: 2, p: { n: 2 } }]);
    // Said once: the notification after it is the signal alone.
    local.publish(TOPIC, { n: 3 });
    await transport.flushed();
    expect(sent[1]).toHaveLength(1);
    expect(sent[1]).toMatchObject([{ w: 'here', t: TOPIC.name, n: 3, p: { n: 3 } }]);
  });

  /**
   * The send that was given up on may still be taken by the database, and
   * then arrives behind the signals sent after it. By then the others have
   * been told to treat what they keep as stale and have read things again:
   * the late signal says what was true before that. Delivered, it would put
   * the old back (a repository mode that has since been replaced).
   */
  it('a signal that arrives after later ones of the same worker is not delivered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { local, transport, fromElsewhere } = carrier({});
    await transport.start();
    const heard: number[] = [];
    local.on(TOPIC, 'every-worker', ({ n }) => void heard.push(n));
    fromElsewhere([{ w: 'there', gap: true }, { w: 'there', t: TOPIC.name, n: 2, p: { n: 2 } }]);
    // The first, late.
    fromElsewhere([{ w: 'there', t: TOPIC.name, n: 1, p: { n: 1 } }]);
    fromElsewhere([{ w: 'there', t: TOPIC.name, n: 3, p: { n: 3 } }]);
    // Another worker counts its own signals: its first is not behind anything.
    fromElsewhere([{ w: 'elsewhere', t: TOPIC.name, n: 1, p: { n: 10 } }]);
    await vi.waitFor(() => expect(heard).toEqual([2, 3, 10]));
  });

  it('a worker told that another\'s signals may be missing treats what it keeps as stale, before the signals that came with the telling', async () => {
    const { local, transport, fromElsewhere } = carrier({});
    await transport.start();
    const order: string[] = [];
    local.on(TOPIC, 'every-worker', ({ n }) => void order.push(`signal ${n}`));
    local.onGap(() => void order.push('gap'));
    fromElsewhere([{ w: 'there', gap: true }, { w: 'there', t: TOPIC.name, p: { n: 2 } }]);
    await vi.waitFor(() => expect(order).toEqual(['gap', 'signal 2']));
  });

  /**
   * The numbers heard are kept per worker, and workers come and go (each
   * start has a new id). When there are too many, the one silent for longest
   * is let go of, and the workers still talking keep theirs.
   */
  it('letting go of the worker silent for longest does not let a late signal of the others through', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { local, transport, fromElsewhere } = carrier({ maxWorkersHeard: 2 });
    await transport.start();
    const heard: number[] = [];
    local.on(TOPIC, 'every-worker', ({ n }) => void heard.push(n));
    fromElsewhere([{ w: 'gone', t: TOPIC.name, n: 5, p: { n: 1 } }]);
    fromElsewhere([{ w: 'busy', t: TOPIC.name, n: 5, p: { n: 2 } }]);
    // `busy` is heard from again, so `gone` is the one silent for longest.
    fromElsewhere([{ w: 'busy', t: TOPIC.name, n: 6, p: { n: 3 } }]);
    fromElsewhere([{ w: 'new', t: TOPIC.name, n: 1, p: { n: 4 } }]);
    // A late signal of `busy`: still known to be late.
    fromElsewhere([{ w: 'busy', t: TOPIC.name, n: 4, p: { n: 99 } }]);
    await vi.waitFor(() => expect(heard).toEqual([1, 2, 3, 4]));
  });

  /**
   * Giving up on a send does not end its query, which still holds a
   * connection of the pool. A database that answers nothing must not be
   * handed the pool one signal at a time.
   */
  it('with four sends out and unanswered, no further one is started until one of them ends', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const out: Array<() => void> = [];
    let answer = false;
    let started = 0;
    const query = (): Promise<unknown> => {
      started++;
      if (answer) return Promise.resolve();
      return new Promise<void>((resolve) => void out.push(resolve));
    };
    const { local, transport } = carrier({ query });
    await transport.start();
    for (let n = 1; n <= 6; n++) {
      local.publish(TOPIC, { n });
      await transport.flushed();
    }
    // Four were started and given up on; the fifth and sixth were not started at all.
    expect(started).toBe(4);
    // One of the old queries ends: the next signal is sent.
    answer = true;
    out[0]!();
    await new Promise((resolve) => setTimeout(resolve, 10));
    local.publish(TOPIC, { n: 7 });
    await transport.flushed();
    expect(started).toBe(5);
  });

  /**
   * The gap is told with whatever leaves next, and that may be a question or
   * an answer, which carry no number. The late signal must still be known
   * for late: the telling says up to which number signals were given up on.
   */
  it('a signal given up on is not delivered when it arrives after the telling, even with no later signal heard', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { local, transport, fromElsewhere } = carrier({});
    await transport.start();
    const heard: number[] = [];
    let gaps = 0;
    local.on(TOPIC, 'every-worker', ({ n }) => void heard.push(n));
    local.onGap(() => void gaps++);
    fromElsewhere([{ w: 'there', gap: true, n: 3 }, { w: 'there', re: 'no-such-question', to: 'here', a: null }]);
    fromElsewhere([{ w: 'there', t: TOPIC.name, n: 3, p: { n: 3 } }]);
    fromElsewhere([{ w: 'there', t: TOPIC.name, n: 4, p: { n: 4 } }]);
    await vi.waitFor(() => expect(heard).toEqual([4]));
    expect(gaps).toBe(1);
  });

  it('the telling names the highest number given up on', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent: unknown[][] = [];
    let answer = false;
    const query = (_text?: string, values?: unknown[]): Promise<unknown> => {
      if (!answer) return never();
      sent.push(JSON.parse(String(values?.[1])) as unknown[]);
      return Promise.resolve();
    };
    const { local, transport } = carrier({ query: query as () => Promise<unknown> });
    await transport.start();
    local.publish(TOPIC, { n: 1 });
    local.publish(TOPIC, { n: 2 });
    await transport.flushed();
    answer = true;
    local.publish(TOPIC, { n: 3 });
    await transport.flushed();
    expect(sent[0]?.[0]).toEqual({ w: 'here', gap: true, n: 2 });
  });

  /**
   * A signal long on its way, with nothing of its worker heard since, cannot
   * be told for late by its number. What ANOTHER worker said meanwhile may be
   * newer. It is not delivered, and what is kept is read again instead.
   */
  it('a signal that was long on its way is treated as missed, not delivered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { local, transport, fromElsewhere } = carrier({});
    await transport.start();
    const heard: number[] = [];
    let gaps = 0;
    local.on(TOPIC, 'every-worker', ({ n }) => void heard.push(n));
    local.onGap(() => void gaps++);
    fromElsewhere([{ w: 'there', t: TOPIC.name, n: 1, at: Date.now() - 120_000, p: { n: 1 } }]);
    fromElsewhere([{ w: 'there', t: TOPIC.name, n: 2, at: Date.now(), p: { n: 2 } }]);
    await vi.waitFor(() => expect(heard).toEqual([2]));
    expect(gaps).toBe(1);
  });

  /**
   * A statement on the state connection that was not answered may still run:
   * a lock asked for is then granted to a caller that was told it failed,
   * and nobody gives it back. The connection is retired, which releases it.
   */
  it('a statement that is not answered retires the state connection; one the server refuses does not', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let ended = 0;
    let fail: unknown = null;
    const client = {
      on: () => undefined,
      query: async () => {
        if (fail) throw fail;
        return { rows: [] };
      },
      end: async () => void ended++,
    };
    const session = new PgStateSession({ connect: async () => client as never, heartbeatMs: 0, endWaitMs: 20, retryMs: 5 });
    await session.start();
    let lost = 0;
    session.onLost(() => void lost++);
    // Refused by the server: the statement did not run, the connection is as it was.
    fail = Object.assign(new Error('syntax error'), { severity: 'ERROR', code: '42601' });
    await expect(session.query('select nonsense')).rejects.toThrow('syntax error');
    expect(lost).toBe(0);
    expect(ended).toBe(0);
    // Not answered in time: unknown whether it ran.
    fail = new Error('Query read timeout');
    await expect(session.query('select pg_try_advisory_lock(1)')).rejects.toThrow('Query read timeout');
    expect(lost).toBe(1);
    expect(ended).toBe(1);
    fail = null;
    await session.close();
  });

  /**
   * A write to the shared state holds a connection of the pool and the key's
   * lock for as long as it runs. One whose statement is never answered must
   * give both back: its connection is destroyed, not returned.
   */
  describe('a write to the shared state', () => {
    function pool(query: (text: string) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>) {
      const released: Array<Error | boolean | undefined> = [];
      const statements: string[] = [];
      const statePool = {
        query: async () => ({ rows: [], rowCount: 0 }),
        connect: async () => ({
          query: (text: string) => {
            statements.push(text.trim().split(/\s+/).slice(0, 2).join(' '));
            return query(text);
          },
          release: (err?: Error | boolean) => void released.push(err),
        }),
      };
      return { statePool, released, statements };
    }
    const ok = async () => ({ rows: [], rowCount: 1 });

    it('that is never answered fails within its time, and its connection is destroyed', async () => {
      const { statePool, released } = pool((text) => (text.includes('insert into') ? never() : ok()));
      const store = new PgSharedState(statePool, { writeMs: 40 }).store<{ n: number }>({ name: 'test-unanswered' });
      await expect(store.set('k', { n: 1 })).rejects.toThrow(/not finished within/);
      expect(released).toHaveLength(1);
      expect(released[0]).toBeInstanceOf(Error);
    });

    it('whose statement fails without an answer of the server is not rolled back on that connection, which is destroyed', async () => {
      const { statePool, released, statements } = pool((text) =>
        text.includes('insert into') ? Promise.reject(new Error('Connection terminated unexpectedly')) : ok(),
      );
      const store = new PgSharedState(statePool).store<{ n: number }>({ name: 'test-unanswered' });
      await expect(store.set('k', { n: 1 })).rejects.toThrow('Connection terminated');
      expect(statements).not.toContain('rollback');
      expect(released).toHaveLength(1);
      expect(released[0]).toBeInstanceOf(Error);
    });

    it('that the server refuses, or whose change refuses, is rolled back and its connection goes back to the pool', async () => {
      const refused = Object.assign(new Error('value too long'), { severity: 'ERROR', code: '22001' });
      const first = pool((text) => (text.includes('insert into') ? Promise.reject(refused) : ok()));
      await expect(new PgSharedState(first.statePool).store({ name: 'test-unanswered' }).set('k', 1)).rejects.toThrow('value too long');
      expect(first.statements).toContain('rollback');
      expect(first.released).toEqual([undefined]);

      const second = pool(ok);
      const store = new PgSharedState(second.statePool).store<{ n: number }>({ name: 'test-unanswered' });
      await expect(
        store.update('k', () => {
          throw new Error('not yours to change');
        }),
      ).rejects.toThrow('not yours to change');
      expect(second.statements).toContain('rollback');
      expect(second.released).toEqual([undefined]);
    });
  });

  /** The same for the state connection itself: an `end` the server never answers. */
  it('closing the state connection does not wait for ever for an end that is never answered', async () => {
    const client = { on: () => undefined, query: async () => ({ rows: [] }), end: never };
    const session = new PgStateSession({ connect: async () => client as never, heartbeatMs: 0, endWaitMs: 40 });
    await session.start();
    const started = Date.now();
    await session.close();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
