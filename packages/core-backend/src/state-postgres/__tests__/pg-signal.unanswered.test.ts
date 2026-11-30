import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ISharedStore, SignalTopic } from '../../contracts/state/index.js';
import { MemorySignal } from '../../state-memory/index.js';
import { PgSignal, PgStateSession } from '../index.js';

/**
 * The signal over Postgres, when the database stops answering without
 * failing: a query that is never answered. No database here: the carrier is
 * given a connection the test speaks on, and a pool and a store that hang.
 */
const TOPIC: SignalTopic<{ n: number }> = { name: 'numbers' };
const never = (): Promise<never> => new Promise<never>(() => undefined);

function carrier(opts: { parkedGet?: (key: string) => Promise<unknown>; query?: () => Promise<unknown> }) {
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
