import { describe, expect, it, vi } from 'vitest';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';
import type { ISharedState } from '../../contracts/state/index.js';
import { MemorySharedState } from '../../state-memory/index.js';
import { AppliedEverywhere } from '../applied-everywhere.js';

/**
 * A value one server-worker applies to its running graph, applied on all of
 * them. Workers here are `AppliedEverywhere` objects over one shared store
 * and one hub, each with the value it has applied.
 */
function deployment(opts: { sharedFor?: (name: string, shared: ISharedState) => ISharedState } = {}) {
  const shared = new MemorySharedState();
  const hub = new MemorySignalHub();
  /** `cutOff`: this worker hears nothing of the others, on a hub of its own, until that hub says so. */
  const worker = (name: string, cutOff?: MemorySignalHub) => {
    /** The value it was last handed, and how many times it was handed one. */
    const has: { value: string | null; times: number } = { value: null, times: 0 };
    const applied = new AppliedEverywhere<string>(
      { shared: opts.sharedFor?.(name, shared) ?? shared, signal: (cutOff ?? hub).join(name) },
      'test-applied',
      (value) => {
        has.value = value;
        has.times++;
      },
    );
    return { applied, has };
  };
  return { worker, hub, shared };
}

/** How many times the record was written: its number, as the store has it. */
const writes = async (shared: ISharedState, name = 'test-applied'): Promise<number> =>
  (await shared.store<{ v: number }>({ name }).get('knowledge-base'))?.v ?? 0;

describe('AppliedEverywhere', () => {
  it('what one worker applied is applied on the others, once', async () => {
    const { worker, hub, shared } = deployment();
    const a = worker('a');
    const b = worker('b');
    await Promise.all([a.applied.follow(), b.applied.follow()]);
    await a.applied.applied('one');
    await hub.settled();
    expect(b.has).toEqual({ value: 'one', times: 1 });
    // The worker that applied it is not handed its own value back.
    expect(a.has.times).toBe(0);
    expect(await writes(shared)).toBe(1);
  });

  /**
   * Two saves on two workers: the database puts their writes in an order,
   * and every worker ends on the later one, the two that wrote included.
   */
  it('of two values applied on two workers, every worker ends on the one written last', async () => {
    const { worker, hub, shared } = deployment();
    const a = worker('a');
    const b = worker('b');
    const c = worker('c');
    await Promise.all([a.applied.follow(), b.applied.follow(), c.applied.follow()]);
    await Promise.all([a.applied.applied('from-a'), b.applied.applied('from-b')]);
    await hub.settled();
    // Whichever was written last: the same for all three, and the one that
    // wrote first has taken the other's.
    const last = c.has.value;
    expect(['from-a', 'from-b']).toContain(last);
    const first = last === 'from-a' ? b : a;
    expect(first.has.value).toBe(last);
    expect(await writes(shared)).toBe(2);
  });

  /**
   * The signal carries nothing, so there is nothing in it to set a worker
   * back: a telling that arrives late or twice starts a read, and the read
   * finds the record as it is.
   */
  it('a telling that arrives late, or again, changes nothing', async () => {
    const { worker, hub } = deployment();
    const a = worker('a');
    const b = worker('b');
    await Promise.all([a.applied.follow(), b.applied.follow()]);
    await a.applied.applied('one');
    await a.applied.applied('two');
    await hub.settled();
    expect(b.has.value).toBe('two');
    const taken = b.has.times;
    // The telling of the first, arriving now; and of the second, again.
    const late = hub.join('late');
    late.publish({ name: 'test-applied' }, null);
    late.publish({ name: 'test-applied' }, null);
    await hub.settled();
    expect(b.has.value).toBe('two');
    expect(b.has.times).toBe(taken);
  });

  it('a worker that missed the telling takes the value when it learns it may have missed something', async () => {
    const { worker, hub } = deployment();
    const a = worker('a');
    // b hears nothing of a.
    const bsOwn = new MemorySignalHub();
    const b = worker('b', bsOwn);
    await Promise.all([a.applied.follow(), b.applied.follow()]);
    await a.applied.applied('one');
    await hub.settled();
    await bsOwn.settled();
    expect(b.has.value).toBeNull();
    // Its connection to the others is back.
    bsOwn.gapAll();
    await bsOwn.settled();
    expect(b.has).toEqual({ value: 'one', times: 1 });
  });

  /**
   * A worker starts with its own configuration, not with the record: what
   * was applied before it started is in what it read. Only what is applied
   * AFTER it began is taken, including while it was still being built.
   */
  it('a starting worker takes what was applied after it began, and not what was applied before', async () => {
    const { worker, hub } = deployment();
    const a = worker('a');
    await a.applied.follow();
    await a.applied.applied('before-b-began');
    const b = worker('b');
    await b.applied.begin();
    // b is being built: it reads its configuration, makes its services.
    await a.applied.applied('while-b-was-built');
    await hub.settled();
    expect(b.has.value).toBeNull();
    await b.applied.follow();
    expect(b.has).toEqual({ value: 'while-b-was-built', times: 1 });

    const c = worker('c');
    await c.applied.begin();
    await c.applied.follow();
    // Nothing was applied since c began: it keeps what it started with.
    expect(c.has.value).toBeNull();
  });

  /**
   * A read of another worker's value takes a moment. A value this worker
   * applies in that moment is the later one, though the record does not say
   * so yet. Put over it, the read would leave this worker's graph on the
   * other's value while the record, a moment later, says its own.
   */
  it('a value read from the record is not put over one this worker applied while the read was out', async () => {
    let answer: (() => void) | undefined;
    let hold = false;
    // b's reads of the record are answered when the test says so, with what they found when they were made.
    const slowReads = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'get') return (value as (...args: unknown[]) => unknown).bind(target);
            return async (key: string) => {
              const found = await target.get(key);
              if (hold) await new Promise<void>((resolve) => (answer = resolve));
              return found;
            };
          },
        });
      },
    });
    const { worker, hub, shared } = deployment({ sharedFor: (name, inner) => (name === 'b' ? slowReads(inner) : inner) });
    const a = worker('a');
    const b = worker('b');
    await Promise.all([a.applied.follow(), b.applied.follow()]);
    // a applies; b starts reading it.
    hold = true;
    await a.applied.applied('from-a');
    await vi.waitFor(() => expect(answer).toBeDefined());
    hold = false;
    // b applies its own while that read is out, and then the read is answered.
    const mine = b.applied.applied('from-b');
    answer!();
    await mine;
    await hub.settled();
    // b was never handed a's value: its own is the later, on b and in the record.
    expect(b.has.times).toBe(0);
    expect(a.has.value).toBe('from-b');
    expect(await writes(shared)).toBe(2);
  });

  /**
   * A worker may apply before it has started taking what the others apply
   * (its graph is still being built). Its writes go through the same one
   * queue from the start, so two of them leave in the order they were
   * applied, and what the others applied meanwhile is not lost: it is taken
   * when the worker starts following.
   */
  it('values applied before following starts are written in order, one at a time', async () => {
    const shared = new MemorySharedState();
    const hub = new MemorySignalHub();
    let inFlight = 0;
    let most = 0;
    const counting: ISharedState = {
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'update') return (value as (...args: unknown[]) => unknown).bind(target);
            return async (...args: unknown[]) => {
              inFlight++;
              most = Math.max(most, inFlight);
              await new Promise((resolve) => setTimeout(resolve, 10));
              const out = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
              inFlight--;
              return out;
            };
          },
        });
      },
    };
    const early = new AppliedEverywhere<string>({ shared: counting, signal: hub.join('early') }, 'test-early', () => undefined);
    const seen: string[] = [];
    const other = new AppliedEverywhere<string>({ shared, signal: hub.join('other') }, 'test-early', (value) => void seen.push(value));
    await other.follow();
    // Not following yet.
    await Promise.all([early.applied('first'), early.applied('second')]);
    await hub.settled();
    expect(most).toBe(1);
    expect(seen.at(-1)).toBe('second');
  });

  /**
   * A value that could not be TAKEN (applying it threw) is a read that
   * failed: it is still there to take when the read is made again.
   */
  it('a value whose applying threw is applied by the next catch-up, not skipped', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const shared = new MemorySharedState();
    const hub = new MemorySignalHub();
    const a = new AppliedEverywhere<string>({ shared, signal: hub.join('a') }, 'test-take-throws', () => undefined);
    const taken: string[] = [];
    let refuse = true;
    const b = new AppliedEverywhere<string>({ shared, signal: hub.join('b') }, 'test-take-throws', (value) => {
      if (refuse) throw new Error('not now');
      taken.push(value);
    });
    await Promise.all([a.follow(), b.follow()]);
    await a.applied('one');
    await hub.settled();
    expect(taken).toEqual([]);
    refuse = false;
    hub.retryFollowed();
    await hub.settled();
    expect(taken).toEqual(['one']);
  });

  /**
   * A value that could not be written is the failure of whoever applied it,
   * and stays owed: it is written with the next catch-up, without being
   * applied again, and the others then take it.
   */
  it('a value that could not be recorded fails its caller, and is recorded by the next catch-up', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let down = true;
    // The same store, whose writes fail while the database is away.
    const failingWrites = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'update') return (value as (...args: unknown[]) => unknown).bind(target);
            return async (...args: unknown[]) => {
              if (down) throw new Error('connection refused');
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
      },
    });
    const { worker, hub, shared } = deployment({ sharedFor: (name, inner) => (name === 'a' ? failingWrites(inner) : inner) });
    const a = worker('a');
    const b = worker('b');
    await Promise.all([a.applied.follow(), b.applied.follow()]);
    await expect(a.applied.applied('one')).rejects.toThrow('connection refused');
    await hub.settled();
    expect(b.has.value).toBeNull();
    // Still down: the catch-up fails too, and it stays owed.
    hub.retryFollowed();
    await hub.settled();
    expect(b.has.value).toBeNull();
    down = false;
    hub.retryFollowed();
    await hub.settled();
    expect(b.has).toEqual({ value: 'one', times: 1 });
    expect(await writes(shared)).toBe(1);
  });
});
