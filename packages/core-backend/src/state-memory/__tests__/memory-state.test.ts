import { describe, expect, it, vi } from 'vitest';
import { keyedLockContract, sharedStateContract } from '../../__tests__/state-contract-suites.js';
import type { AskTopic, ILease, SignalTopic } from '../../contracts/state/index.js';
import { JobRunner, MemorySharedState, MemorySignal } from '../index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../shared/in-process-keyed-lock.js';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('shared state in memory', () => {
  sharedStateContract(async () => {
    const state = new MemorySharedState();
    return { a: state, b: state };
  });

  it('refuses a store name that is not lowercase words and dashes', () => {
    expect(() => new MemorySharedState().store({ name: 'Not OK' })).toThrow(/lowercase/);
  });

  /** Refused where it is written, not at the read that could not parse it. */
  it('refuses a value that cannot be written down, at the write', async () => {
    const store = new MemorySharedState().store<unknown>({ name: 'unwritable' });
    await expect(store.set('k', undefined)).rejects.toBeInstanceOf(TypeError);
    await expect(store.set('k', () => 1)).rejects.toBeInstanceOf(TypeError);
    expect(await store.get('k')).toBeUndefined();
    await store.set('k', { fine: true });
    expect(await store.get('k')).toEqual({ fine: true });
  });

  it('hands back a copy, never the object that was stored', async () => {
    const store = new MemorySharedState().store<{ list: number[] }>({ name: 'copies' });
    const value = { list: [1] };
    await store.set('k', value);
    value.list.push(2);
    const read = await store.get('k');
    expect(read).toEqual({ list: [1] });
    read!.list.push(3);
    expect(await store.get('k')).toEqual({ list: [1] });
  });
});

describe('keyed lock in memory', () => {
  keyedLockContract(async () => {
    const lock = new MemoryKeyedLock();
    return { a: lock, b: lock };
  });

  it('leaves every key free once everything has finished', async () => {
    const lock = new MemoryKeyedLock();
    const kind = { name: 'k', rank: 1 };
    await Promise.all([lock.run(kind, ['a', 'b'], async () => 1), lock.tryShared(kind, 'c', async () => 2)]);
    // A shared hold is refused while a key is held for one caller alone.
    expect(await Promise.all(['a', 'b', 'c'].map((key) => lock.tryShared(kind, key, async () => key)))).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('reports an out-of-order request without refusing it when told to log', async () => {
    const lock = new MemoryKeyedLock({ onOrderViolation: 'log' });
    const low = { name: 'low', rank: 1 };
    const high = { name: 'high', rank: 2 };
    await expect(lock.run(high, ['x'], () => lock.run(low, ['x'], async () => 'ran'))).resolves.toBe('ran');
  });
});

describe('signal in memory', () => {
  const CHANGED: SignalTopic<{ paths: string[] }> = { name: 'test-changed' };
  const WHO: AskTopic<{ id: string }, { owner: string }> = { name: 'test-who' };

  it('runs both audiences on the publishing worker before publish returns', () => {
    const signal = new MemorySignal();
    const heard: string[] = [];
    signal.on(CHANGED, 'every-worker', (p, origin) => void heard.push(`every:${p.paths[0]}:${origin.local}`));
    signal.on(CHANGED, 'origin-worker', (p) => void heard.push(`origin:${p.paths[0]}`));
    signal.publish(CHANGED, { paths: ['a.md'] });
    expect(heard).toEqual(['every:a.md:true', 'origin:a.md']);
  });

  it('a listener that throws or rejects does not reach the publisher or the other listeners', () => {
    const signal = new MemorySignal();
    const heard: string[] = [];
    signal.on(CHANGED, 'every-worker', () => {
      throw new Error('bad listener');
    });
    signal.on(CHANGED, 'every-worker', () => Promise.reject(new Error('bad async listener')));
    signal.on(CHANGED, 'every-worker', () => void heard.push('ok'));
    expect(() => signal.publish(CHANGED, { paths: [] })).not.toThrow();
    expect(heard).toEqual(['ok']);
  });

  it('reaches every-worker listeners on the other workers, and origin-worker listeners nowhere else', async () => {
    const hub = new MemorySignalHub();
    const a = hub.join('a');
    const b = hub.join('b');
    const heard: string[] = [];
    for (const [name, worker] of [['a', a], ['b', b]] as const) {
      worker.on(CHANGED, 'every-worker', (_p, origin) => void heard.push(`${name}:every:from-${origin.workerId}`));
      worker.on(CHANGED, 'origin-worker', () => void heard.push(`${name}:origin`));
    }
    a.publish(CHANGED, { paths: ['x'] });
    expect(heard).toEqual(['a:every:from-a', 'a:origin']);
    await hub.settled();
    expect(heard).toEqual(['a:every:from-a', 'a:origin', 'b:every:from-a']);
  });

  it('keeps one worker\'s signals in order for the others', async () => {
    const hub = new MemorySignalHub();
    const a = hub.join();
    const b = hub.join();
    const heard: string[] = [];
    b.on(CHANGED, 'every-worker', (p) => void heard.push(p.paths[0]!));
    for (let i = 0; i < 20; i++) a.publish(CHANGED, { paths: [String(i)] });
    await hub.settled();
    expect(heard).toEqual(Array.from({ length: 20 }, (_, i) => String(i)));
  });

  it('refuses a payload another worker would receive different', () => {
    const hub = new MemorySignalHub();
    const a = hub.join();
    expect(() => a.publish({ name: 'test-date' } as SignalTopic<unknown>, { at: new Date() })).toThrow(/JSON/);
    expect(() => a.publish({ name: 'test-map' } as SignalTopic<unknown>, { m: new Map() })).toThrow(/JSON/);
    expect(() => a.publish({ name: 'test-plain' } as SignalTopic<unknown>, { a: [1, 'x', null], b: undefined })).not.toThrow();
  });

  it('a question is answered by the worker that can, wherever it is asked', async () => {
    const hub = new MemorySignalHub();
    const a = hub.join();
    const b = hub.join();
    a.answer(WHO, (q) => (q.id === 'held-by-a' ? { owner: 'a' } : undefined));
    b.answer(WHO, (q) => (q.id === 'held-by-b' ? { owner: 'b' } : undefined));
    expect(await a.ask(WHO, { id: 'held-by-a' })).toEqual({ owner: 'a' });
    expect(await a.ask(WHO, { id: 'held-by-b' })).toEqual({ owner: 'b' });
    expect(await b.ask(WHO, { id: 'held-by-a' })).toEqual({ owner: 'a' });
    expect(await b.ask(WHO, { id: 'nobody' })).toBeUndefined();
  });

  /**
   * The time limit is the asker's, and covers whoever is asked: this
   * worker's own responder as much as another worker's. One that never
   * answers would otherwise hold the asker for ever.
   */
  it('a question is given up on at its time limit, even when the responder that stalls is this worker’s own', async () => {
    const hub = new MemorySignalHub();
    const a = hub.join();
    hub.join();
    a.answer(WHO, () => new Promise<undefined>(() => undefined));
    const startedAt = performance.now();
    expect(await a.ask(WHO, { id: 'anyone' }, { timeoutMs: 60 })).toBeUndefined();
    const took = performance.now() - startedAt;
    // At the limit it was given: not before it, and not at some longer one
    // (the default is two seconds). The slack is for a busy machine.
    expect(took).toBeGreaterThanOrEqual(55);
    expect(took).toBeLessThan(400);
  });

  it('what is left of the limit after this worker’s responders is all the other workers are given', async () => {
    const hub = new MemorySignalHub();
    const a = hub.join();
    const b = hub.join();
    // This worker's responder takes most of the limit and has no answer.
    a.answer(WHO, async () => {
      await sleep(80);
      return undefined;
    });
    // The other worker's would answer, but only after more than is left.
    b.answer(WHO, async () => {
      await sleep(200);
      return { owner: 'b' };
    });
    const startedAt = performance.now();
    expect(await a.ask(WHO, { id: 'anyone' }, { timeoutMs: 150 })).toBeUndefined();
    expect(performance.now() - startedAt).toBeLessThan(260);
  });

  it('unsubscribing stops delivery', () => {
    const signal = new MemorySignal();
    const heard: number[] = [];
    const off = signal.on(CHANGED, 'every-worker', () => void heard.push(1));
    signal.publish(CHANGED, { paths: [] });
    off();
    signal.publish(CHANGED, { paths: [] });
    expect(heard).toEqual([1]);
    expect(signal.listening()).toEqual([]);
  });
});

/** A lease a test takes and loses by hand. */
class HandLease implements ILease {
  held = false;
  private readonly gained = new Set<() => void>();
  private readonly lost = new Set<() => void>();
  onGained(listener: () => void): () => void {
    this.gained.add(listener);
    return () => this.gained.delete(listener);
  }
  onLost(listener: () => void): () => void {
    this.lost.add(listener);
    return () => this.lost.delete(listener);
  }
  take(): void {
    this.held = true;
    for (const listener of this.gained) listener();
  }
  lose(): void {
    this.held = false;
    for (const listener of this.lost) listener();
  }
}

describe('the job runner', () => {
  it('runs a once job only while the lease is held, and an every-worker job regardless', async () => {
    const lease = new HandLease();
    const runner = new JobRunner(lease);
    const ran: string[] = [];
    runner.register({ name: 'sweep', runs: 'once', everyMs: 15, run: async () => void ran.push('once') });
    runner.register({ name: 'trim', runs: 'every-worker', everyMs: 15, run: async () => void ran.push('every') });
    runner.start();
    await sleep(50);
    expect(ran).toContain('every');
    expect(ran).not.toContain('once');
    lease.take();
    await sleep(50);
    expect(ran.filter((r) => r === 'once').length).toBeGreaterThanOrEqual(2);
    lease.lose();
    await sleep(20);
    const before = ran.filter((r) => r === 'once').length;
    await sleep(60);
    expect(ran.filter((r) => r === 'once').length).toBe(before);
    await runner.stop();
    const stopped = ran.length;
    await sleep(40);
    expect(ran.length).toBe(stopped);
  });

  it('says when the once runs have ended, without waiting for a job every worker runs', async () => {
    const lease = new HandLease();
    lease.held = true;
    const runner = new JobRunner(lease);
    let endOnce: () => void = () => undefined;
    let onceRunning = false;
    runner.register({
      name: 'sweep',
      runs: 'once',
      run: () =>
        new Promise<void>((resolve) => {
          onceRunning = true;
          endOnce = resolve;
        }),
    });
    // Never ends: a job of the worker's own is not what the lease waits for.
    runner.register({ name: 'trim', runs: 'every-worker', run: () => new Promise<void>(() => undefined) });
    runner.start();
    await sleep(10);
    expect(onceRunning).toBe(true);

    lease.lose();
    let ended = false;
    const waiting = runner.onceRunsEnded().then(() => (ended = true));
    await sleep(20);
    // Told to stop is not stopped: the run is still inside.
    expect(ended).toBe(false);
    endOnce();
    await waiting;
    expect(ended).toBe(true);
  });

  it('tells a run in flight to stop when the lease goes, never overlaps a job with itself, and survives a failing job', async () => {
    const lease = new HandLease();
    lease.held = true;
    const runner = new JobRunner(lease);
    let inside = 0;
    let most = 0;
    let aborted = false;
    let failures = 0;
    runner.register({
      name: 'slow',
      runs: 'once',
      everyMs: 1,
      run: async (signal) => {
        inside++;
        most = Math.max(most, inside);
        signal.addEventListener('abort', () => (aborted = true));
        await sleep(25);
        inside--;
      },
    });
    runner.register({
      name: 'failing',
      runs: 'every-worker',
      everyMs: 5,
      run: async () => {
        failures++;
        throw new Error('job failed');
      },
    });
    runner.start();
    await sleep(60);
    lease.lose();
    expect(aborted).toBe(true);
    await runner.stop();
    expect(most).toBe(1);
    expect(failures).toBeGreaterThanOrEqual(2);
    expect(runner.declared()).toEqual([
      { name: 'failing', runs: 'every-worker', everyMs: 5 },
      { name: 'slow', runs: 'once', everyMs: 1 },
    ]);
  });

  /**
   * The lease goes and comes back within the length of one run (a database
   * hiccup). The run that was told to stop is still on its way out when the
   * lease is held again: the job waits for it, and only then starts.
   */
  it('does not start a job again on a lease regained while its last run is still ending', async () => {
    const lease = new HandLease();
    lease.held = true;
    const runner = new JobRunner(lease);
    let inside = 0;
    let most = 0;
    let runs = 0;
    runner.register({
      name: 'slow',
      runs: 'once',
      run: async () => {
        runs++;
        inside++;
        most = Math.max(most, inside);
        await sleep(60);
        inside--;
      },
    });
    runner.start();
    await sleep(15);
    expect(inside).toBe(1);
    lease.lose();
    lease.take();
    await sleep(20);
    // Still the first run, alone.
    expect(runs).toBe(1);
    await sleep(120);
    expect(runs).toBe(2);
    expect(most).toBe(1);
    await runner.stop();
  });

  it('runs a job without a period once per start', async () => {
    const runner = new JobRunner({ held: true, onGained: () => () => undefined, onLost: () => () => undefined });
    const run = vi.fn(async () => undefined);
    runner.register({ name: 'boot', runs: 'once', run });
    runner.start();
    await sleep(30);
    await runner.stop();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
