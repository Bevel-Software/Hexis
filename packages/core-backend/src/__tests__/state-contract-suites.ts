import { expect, it } from 'vitest';
import {
  LOCK_REFUSED,
  LockOrderError,
  LockWaitTimeoutError,
  type CounterWindow,
  type IKeyedLock,
  type ISharedState,
  type LockKind,
  type StoreDeclaration,
} from '../contracts/state/index.js';

/**
 * The behaviour every implementation of a state contract owes, written once
 * and run against each: in memory, and on Postgres where the suite has a
 * database. "Two workers" are two instances over what the workers of one
 * deployment share.
 */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A promise and the means to settle it from outside. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/**
 * Work that holds a lock until told to let go, and SAYS when it has it. A
 * test that needs "the first worker holds the key" waits for `has`, never
 * for a number of milliseconds: on a slow database the contender could be
 * the one that got the key, and the test would be about something else.
 */
function holder(): { has: Promise<void>; letGo: () => void; work: () => Promise<void> } {
  const held = gate();
  const entered = gate();
  return {
    has: entered.opened,
    letGo: held.open,
    work: async () => {
      entered.open();
      await held.opened;
    },
  };
}

const THINGS: StoreDeclaration<{ n: number; tags?: string[] }> = { name: 'test-things' };
const COUNTS: StoreDeclaration<CounterWindow> = { name: 'test-counts' };

/** `workers()` answers two views of one shared state, and a way to move its clock where the suite owns it. */
export function sharedStateContract(workers: () => Promise<{ a: ISharedState; b: ISharedState }>): void {
  it('a record one worker writes is read, taken and deleted by the other', async () => {
    const { a, b } = await workers();
    await a.store(THINGS).set('k1', { n: 1, tags: ['x'] });
    expect(await b.store(THINGS).get('k1')).toEqual({ n: 1, tags: ['x'] });
    expect(await b.store(THINGS).take('k1')).toEqual({ n: 1, tags: ['x'] });
    expect(await a.store(THINGS).get('k1')).toBeUndefined();
    expect(await a.store(THINGS).take('k1')).toBeUndefined();
    await a.store(THINGS).set('k2', { n: 2 });
    expect(await b.store(THINGS).delete('k2')).toBe(true);
    expect(await b.store(THINGS).delete('k2')).toBe(false);
  });

  it('a record is taken by exactly one of many callers', async () => {
    const { a, b } = await workers();
    await a.store(THINGS).set('once', { n: 7 });
    const got = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).store(THINGS).take('once')),
    );
    expect(got.filter((value) => value !== undefined)).toEqual([{ n: 7 }]);
  });

  it('setIfAbsent writes for one caller only', async () => {
    const { a, b } = await workers();
    const wrote = await Promise.all(
      Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).store(THINGS).setIfAbsent('claim', { n: i })),
    );
    expect(wrote.filter(Boolean)).toHaveLength(1);
  });

  it('a record past its lifetime reads as absent and may be written again', async () => {
    const { a, b } = await workers();
    await a.store(THINGS).set('brief', { n: 1 }, { ttlMs: 40 });
    expect(await b.store(THINGS).get('brief')).toEqual({ n: 1 });
    await sleep(80);
    expect(await b.store(THINGS).get('brief')).toBeUndefined();
    expect(await b.store(THINGS).setIfAbsent('brief', { n: 2 })).toBe(true);
    expect(await a.store(THINGS).get('brief')).toEqual({ n: 2 });
    await a.store(THINGS).set('gone', { n: 3 }, { ttlMs: 10 });
    await sleep(40);
    expect(await a.sweepExpired()).toBeGreaterThanOrEqual(1);
  });

  it('update never loses a write between two workers', async () => {
    const { a, b } = await workers();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 ? a : b).store(THINGS).update('sum', (current) => ({ n: (current?.n ?? 0) + 1 })),
      ),
    );
    expect(await a.store(THINGS).get('sum')).toEqual({ n: 20 });
    expect(await b.store(THINGS).update('sum', () => undefined)).toBeUndefined();
    expect(await a.store(THINGS).get('sum')).toBeUndefined();
  });

  it('update keeps a record\'s lifetime unless it is given a new one', async () => {
    const { a, b } = await workers();
    await a.store(THINGS).set('kept', { n: 1 }, { ttlMs: 80 });
    await b.store(THINGS).update('kept', (current) => ({ n: (current?.n ?? 0) + 1 }));
    expect(await a.store(THINGS).get('kept')).toEqual({ n: 2 });
    await sleep(140);
    expect(await a.store(THINGS).get('kept')).toBeUndefined();
    // Created by an update: lives for what the update says.
    await a.store(THINGS).update('made', () => ({ n: 1 }), { ttlMs: 40 });
    await sleep(90);
    expect(await b.store(THINGS).get('made')).toBeUndefined();
    // And an update may extend it.
    await a.store(THINGS).set('longer', { n: 1 }, { ttlMs: 40 });
    await b.store(THINGS).update('longer', (current) => current, { ttlMs: 60_000 });
    await sleep(90);
    expect(await a.store(THINGS).get('longer')).toEqual({ n: 1 });
  });

  it('entries lists the live records of one store only', async () => {
    const { a, b } = await workers();
    await a.store(THINGS).set('e1', { n: 1 });
    await b.store(THINGS).set('e2', { n: 2 });
    await a.store<{ n: number }>({ name: 'test-other' }).set('e3', { n: 3 });
    const keys = (await b.store(THINGS).entries()).map(([key]) => key);
    expect(keys).toEqual(expect.arrayContaining(['e1', 'e2']));
    expect(keys).not.toContain('e3');
  });

  it('a counter counts every increment from both workers in one window', async () => {
    const { a, b } = await workers();
    const windows = await Promise.all(
      Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).counter(COUNTS).increment('who', 60_000)),
    );
    expect(windows.map((w) => w.count).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(new Set(windows.map((w) => w.resetAt)).size).toBe(1);
    expect((await a.counter(COUNTS).peek('who'))?.count).toBe(12);
    await b.counter(COUNTS).reset('who');
    expect(await a.counter(COUNTS).peek('who')).toBeUndefined();
    expect((await a.counter(COUNTS).increment('who', 60_000)).count).toBe(1);
  });

  it('a counter starts over once its window has passed', async () => {
    const { a, b } = await workers();
    expect((await a.counter(COUNTS).increment('brief', 30)).count).toBe(1);
    expect((await b.counter(COUNTS).increment('brief', 30)).count).toBe(2);
    await sleep(60);
    expect(await a.counter(COUNTS).peek('brief')).toBeUndefined();
    expect((await b.counter(COUNTS).increment('brief', 30)).count).toBe(1);
  });
}

const BRANCH: LockKind = { name: 'test-branch', rank: 10 };
const CHECKOUT: LockKind = { name: 'test-checkout', rank: 20 };

/** `workers()` answers two workers' views of one lock. */
export function keyedLockContract(workers: () => Promise<{ a: IKeyedLock; b: IKeyedLock }>): void {
  it('one holder at a time per key, across workers', async () => {
    const { a, b } = await workers();
    let inside = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (i % 2 ? a : b).run(CHECKOUT, ['main'], async () => {
          inside++;
          most = Math.max(most, inside);
          await sleep(5);
          order.push(i);
          inside--;
        }),
      ),
    );
    expect(most).toBe(1);
    expect(order).toHaveLength(12);
  });

  it('different keys do not wait for each other', async () => {
    const { a, b } = await workers();
    const held = gate();
    const first = a.run(CHECKOUT, ['one'], () => held.opened);
    await b.run(CHECKOUT, ['two'], async () => undefined);
    held.open();
    await first;
  });

  it('several keys are held together, and two callers wanting them in opposite orders both finish', async () => {
    const { a, b } = await workers();
    let inside = 0;
    let most = 0;
    const work = async (): Promise<void> => {
      inside++;
      most = Math.max(most, inside);
      await sleep(5);
      inside--;
    };
    await Promise.all([
      ...Array.from({ length: 5 }, () => a.run(BRANCH, ['x', 'y'], work)),
      ...Array.from({ length: 5 }, () => b.run(BRANCH, ['y', 'x'], work)),
      ...Array.from({ length: 5 }, () => a.run(BRANCH, ['y'], work)),
    ]);
    expect(most).toBe(1);
  });

  it('the lock is released when the work throws', async () => {
    const { a, b } = await workers();
    await expect(a.run(CHECKOUT, ['boom'], async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(b.run(CHECKOUT, ['boom'], async () => 'next')).resolves.toBe('next');
  });

  it('a wait past its limit is refused, and the lock still works afterwards', async () => {
    const { a, b } = await workers();
    const held = holder();
    const first = a.run(CHECKOUT, ['slow'], held.work);
    await held.has;
    await expect(b.run(CHECKOUT, ['slow'], async () => 'never', { waitMs: 60 })).rejects.toBeInstanceOf(LockWaitTimeoutError);
    held.letGo();
    await first;
    await expect(b.run(CHECKOUT, ['slow'], async () => 'now')).resolves.toBe('now');
  });

  it('a higher-rank kind may be taken inside a lower one, and the reverse is refused', async () => {
    const { a } = await workers();
    await expect(a.run(BRANCH, ['o'], () => a.run(CHECKOUT, ['o'], async () => 'ok'))).resolves.toBe('ok');
    await expect(a.run(CHECKOUT, ['o'], () => a.run(BRANCH, ['o'], async () => 'no'))).rejects.toBeInstanceOf(LockOrderError);
    await expect(a.run(CHECKOUT, ['o'], () => a.run(CHECKOUT, ['p'], async () => 'no'))).rejects.toBeInstanceOf(LockOrderError);
    // Work started under a lock and left running may take locks once that lock is released.
    let later!: Promise<string>;
    await a.run(CHECKOUT, ['o'], async () => {
      later = sleep(30).then(() => a.run(BRANCH, ['o'], async () => 'after'));
    });
    await expect(later).resolves.toBe('after');
  });

  it('shared holders run together, on both workers', async () => {
    const { a, b } = await workers();
    const held = gate();
    let inside = 0;
    let most = 0;
    const work = async (): Promise<string> => {
      inside++;
      most = Math.max(most, inside);
      await held.opened;
      inside--;
      return 'in';
    };
    const all = [a.tryShared(BRANCH, 's', work), b.tryShared(BRANCH, 's', work), a.tryShared(BRANCH, 's', work)];
    // Until all three are inside at once: they cannot be unless shared holders run together.
    for (let waited = 0; most < 3 && waited < 5000; waited += 5) await sleep(5);
    expect(most).toBe(3);
    held.open();
    expect(await Promise.all(all)).toEqual(['in', 'in', 'in']);
  });

  it('a shared request is refused while the key is held exclusively by the other worker', async () => {
    const { a, b } = await workers();
    const held = holder();
    const exclusive = a.run(BRANCH, ['d'], held.work);
    await held.has;
    expect(await b.tryShared(BRANCH, 'd', async () => 'in')).toBe(LOCK_REFUSED);
    held.letGo();
    await exclusive;
    expect(await b.tryShared(BRANCH, 'd', async () => 'in')).toBe('in');
  });

  it('an exclusive caller waits for the shared holders on the other worker, and none is admitted while it waits', async () => {
    const { a, b } = await workers();
    const held = holder();
    const events: string[] = [];
    const shared = a.tryShared(BRANCH, 'w', async () => {
      await held.work();
      events.push('shared done');
    });
    await held.has;
    const exclusive = b.run(BRANCH, ['w'], async () => {
      events.push('exclusive ran');
    });
    // A waiter has nothing to say it is waiting. Given time to ask, it has
    // not run; and the refusal below is what shows it is in the queue (were
    // it not yet, the late sharer would be let in and the test would fail).
    await sleep(120);
    expect(events).toEqual([]);
    expect(await a.tryShared(BRANCH, 'w', async () => 'late')).toBe(LOCK_REFUSED);
    held.letGo();
    await Promise.all([shared, exclusive]);
    expect(events).toEqual(['shared done', 'exclusive ran']);
  });
}
