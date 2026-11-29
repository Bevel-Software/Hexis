import { describe, expect, it } from 'vitest';
import { InProcessKeyedLock } from '../../shared/in-process-keyed-lock.js';
import { PgKeyedLock } from '../index.js';
import type { PgStateSession } from '../pg-state-session.js';

/**
 * A session-level lock belongs to the connection it was taken on. If that
 * connection is lost while a set of keys is being taken, the keys taken so
 * far went with it: the work must not start holding only the later ones.
 *
 * The session here is a stand-in that keeps the locks as Postgres keeps them
 * (per connection, gone when it goes), so the loss can be placed exactly
 * between the first key and the second.
 */
function sessionLosingItsConnectionAfter(firstLocks: number) {
  let epoch = 0;
  let held = new Set<string>();
  let lockCalls = 0;
  const lost: Array<() => void> = [];
  const session = {
    get connectionEpoch() {
      return epoch;
    },
    onLost(listener: () => void) {
      lost.push(listener);
      return () => undefined;
    },
    async listen() {
      return () => undefined;
    },
    async query(text: string, values?: unknown[]) {
      const id = String(values?.[0]);
      if (text.includes('pg_try_advisory_lock(')) {
        lockCalls++;
        held.add(id);
        if (lockCalls === firstLocks) {
          // The connection drops: Postgres lets go of everything it held.
          held = new Set();
          epoch++;
          for (const listener of lost) listener();
        }
        return [{ held: true }];
      }
      if (text.includes('pg_advisory_unlock(')) held.delete(id);
      return [{}];
    },
  };
  return { session: session as unknown as PgStateSession, heldNow: () => held.size, lockCalls: () => lockCalls };
}

describe('the keyed lock when its connection is lost while a set of keys is being taken', () => {
  it('takes the whole set again, and runs holding every key of it', async () => {
    const { session, heldNow, lockCalls } = sessionLosingItsConnectionAfter(1);
    const lock = new PgKeyedLock(new InProcessKeyedLock(), session, {
      workerId: 'w1',
      notify: { query: async () => undefined },
    });

    let heldWhenRun = -1;
    await lock.run({ name: 'test-kind', rank: 1 }, ['a', 'b'], async () => {
      heldWhenRun = heldNow();
    });

    // Both keys, on the connection there is now: not the one that survived the loss alone.
    expect(heldWhenRun).toBe(2);
    // Four asks: the first key on the connection that was lost, the second
    // after it, and then both again on the connection there is now.
    expect(lockCalls()).toBe(4);
    // And everything is given back.
    expect(heldNow()).toBe(0);
  });

  it('a single key taken on a connection that is lost before the work starts is taken again', async () => {
    const { session, heldNow } = sessionLosingItsConnectionAfter(1);
    const lock = new PgKeyedLock(new InProcessKeyedLock(), session, {
      workerId: 'w1',
      notify: { query: async () => undefined },
    });
    let heldWhenRun = -1;
    await lock.run({ name: 'test-kind', rank: 1 }, ['a'], async () => {
      heldWhenRun = heldNow();
    });
    expect(heldWhenRun).toBe(1);
  });
});
