import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ISharedStore, SignalTopic } from '../../contracts/state/index.js';
import { MemorySignal } from '../../state-memory/index.js';
import { PgSignal } from '../index.js';

/**
 * The signal over Postgres when a notification cannot be sent. No database
 * here: the carrier is given a connection the test speaks on, and a pool
 * whose sends the test fails (as the state pool does when the database is
 * down or does not answer within its time limit).
 */
const TOPIC: SignalTopic<{ n: number }> = { name: 'numbers' };

function carrier(query: (text: string, values?: unknown[]) => Promise<unknown>) {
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
  const parked = { get: async () => undefined, set: async () => undefined } as unknown as ISharedStore<unknown>;
  const transport = new PgSignal(local, session as never, { query }, { parked });
  wire.transport = transport;
  return { local, transport, fromElsewhere: (envelopes: unknown[]) => deliver(JSON.stringify(envelopes)) };
}

/** A pool that records what it is asked to send, and refuses while `down`. */
function pool() {
  const sent: unknown[][] = [];
  const state = { down: false };
  const query = async (_text: string, values?: unknown[]): Promise<unknown> => {
    if (state.down) throw new Error('connection refused');
    sent.push(JSON.parse(String(values?.[1])) as unknown[]);
    return undefined;
  };
  return { sent, state, query };
}

describe('PgSignal, when a notification cannot be sent', () => {
  afterEach(() => vi.restoreAllMocks());

  /**
   * A signal that could not be sent is one the other workers missed, and
   * they do not know it. The next notification that leaves tells them, ahead
   * of the signals it leaves with, and once.
   */
  it('the next notification that leaves tells the others they may have missed signals, once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sent, state, query } = pool();
    const { local, transport } = carrier(query);
    await transport.start();
    state.down = true;
    local.publish(TOPIC, { n: 1 });
    await transport.flushed();
    expect(sent).toEqual([]);
    state.down = false;
    local.publish(TOPIC, { n: 2 });
    await transport.flushed();
    expect(sent).toEqual([[{ w: 'here', gap: true }, { w: 'here', t: TOPIC.name, p: { n: 2 } }]]);
    local.publish(TOPIC, { n: 3 });
    await transport.flushed();
    expect(sent[1]).toEqual([{ w: 'here', t: TOPIC.name, p: { n: 3 } }]);
  });

  /** With nothing else to publish, the worker's catch-up job says it (`sayGapIfOwed`), and says nothing when nothing is owed. */
  it('says so on its own when asked and nothing else is leaving; and nothing when nothing is owed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sent, state, query } = pool();
    const { local, transport } = carrier(query);
    await transport.start();
    transport.sayGapIfOwed();
    await transport.flushed();
    expect(sent).toEqual([]);
    state.down = true;
    local.publish(TOPIC, { n: 1 });
    await transport.flushed();
    // Still down: asked, it tries, and still owes it.
    transport.sayGapIfOwed();
    await transport.flushed();
    expect(sent).toEqual([]);
    state.down = false;
    transport.sayGapIfOwed();
    await transport.flushed();
    expect(sent).toEqual([[{ w: 'here', gap: true }]]);
    transport.sayGapIfOwed();
    await transport.flushed();
    expect(sent).toHaveLength(1);
  });

  it('a worker told that another may not have sent everything treats what it keeps as stale, before the signals that came with the telling', async () => {
    const { local, transport, fromElsewhere } = carrier(async () => undefined);
    await transport.start();
    const order: string[] = [];
    local.on(TOPIC, 'every-worker', ({ n }) => void order.push(`signal ${n}`));
    local.onGap(() => void order.push('gap'));
    fromElsewhere([{ w: 'there', gap: true }, { w: 'there', t: TOPIC.name, p: { n: 2 } }]);
    await vi.waitFor(() => expect(order).toEqual(['gap', 'signal 2']));
  });

  /**
   * The stop goes on to close the worker's state connection. It waits for the
   * one notification being sent, which the pool bounds, and not for a queue
   * of them behind it.
   */
  it('a stop waits for the notification being sent and drops what is queued behind it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sends: Array<() => void> = [];
    const { local, transport } = carrier(() => new Promise<void>((resolve) => void sends.push(resolve)));
    await transport.start();
    local.publish(TOPIC, { n: 1 });
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    // Queued behind the send in flight: too large to share its notification.
    local.publish(TOPIC, { n: 2 });
    let stopped = false;
    const stopping = transport.stop().then(() => void (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    sends[0]!();
    await stopping;
    // The second was never handed to the pool.
    expect(sends).toHaveLength(1);
  });
});
