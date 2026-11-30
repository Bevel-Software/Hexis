import { describe, expect, it } from 'vitest';
import { LOCK_REFUSED } from '../../contracts/state/index.js';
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
  let unlocks = 0;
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
      if (text.includes('pg_try_advisory_lock_shared(')) {
        lockCalls++;
        held.add(id);
        if (lockCalls === firstLocks) {
          held = new Set();
          epoch++;
          for (const listener of lost) listener();
        }
        return [{ held: true }];
      }
      if (text.includes('pg_advisory_unlock')) {
        unlocks++;
        held.delete(id);
      }
      return [{}];
    },
  };
  return {
    session: session as unknown as PgStateSession,
    heldNow: () => held.size,
    lockCalls: () => lockCalls,
    unlocks: () => unlocks,
  };
}

/**
 * A waiter tells the other workers that it wants the key, as a hint (they
 * hand it over sooner). Under contention that is said often, through the
 * pool; a database that takes none of it must not be handed the pool for it.
 */
describe('the keyed lock when the database does not take its announcements', () => {
  it('sends no further announcement while four are out and unanswered', async () => {
    let announced = 0;
    const session = {
      connectionEpoch: 0,
      onLost: () => () => undefined,
      listen: async () => () => undefined,
      // Every key is held by another worker.
      query: async (text: string) => (text.includes('pg_try_advisory_lock') ? [{ held: false }] : [{}]),
    } as unknown as PgStateSession;
    const lock = new PgKeyedLock(new InProcessKeyedLock(), session, {
      workerId: 'w1',
      notify: {
        query: () => {
          announced++;
          return new Promise<never>(() => undefined);
        },
      },
    });
    // Six waiters, each on a key of its own: six announcements wanted.
    const waits = ['a', 'b', 'c', 'd', 'e', 'f'].map((key) =>
      lock.run({ name: 'test-kind', rank: 1 }, [key], async () => undefined, { waitMs: 80 }).catch(() => undefined),
    );
    await Promise.all(waits);
    expect(announced).toBe(4);
  });
});

describe('the keyed lock when its connection is lost while a set of keys is being taken', () => {
  it('takes the whole set again, and runs holding every key of it', async () => {
    // Lost as the SECOND key is granted: the first was taken on the connection that went.
    const { session, heldNow, lockCalls } = sessionLosingItsConnectionAfter(2);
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
    // Five asks: both keys on the connection that was lost, the second again
    // once it is back, and then the whole set on the connection there is now.
    expect(lockCalls()).toBe(5);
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

  it('unlocks only what it holds on the connection there is now', async () => {
    const { session, unlocks, heldNow } = sessionLosingItsConnectionAfter(2);
    const lock = new PgKeyedLock(new InProcessKeyedLock(), session, {
      workerId: 'w1',
      notify: { query: async () => undefined },
    });
    await lock.run({ name: 'test-kind', rank: 1 }, ['a', 'b'], async () => undefined);
    // The second key, taken again after the loss, is given back before the
    // set is taken anew; then the two of that round, when the work ends. The
    // first key went with its connection and is not unlocked on the next one.
    expect(unlocks()).toBe(3);
    expect(heldNow()).toBe(0);
  });

  it('a shared hold granted on a connection that is then lost is refused, and the work does not run', async () => {
    const { session, unlocks } = sessionLosingItsConnectionAfter(1);
    const lock = new PgKeyedLock(new InProcessKeyedLock(), session, {
      workerId: 'w1',
      notify: { query: async () => undefined },
    });
    let ran = false;
    const answer = await lock.tryShared({ name: 'test-kind', rank: 1 }, 'a', async () => {
      ran = true;
    });
    expect(answer).toBe(LOCK_REFUSED);
    expect(ran).toBe(false);
    // Nothing to give back: the hold went with the connection.
    expect(unlocks()).toBe(0);
  });
});
