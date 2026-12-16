import { describe, it, expect, vi } from 'vitest';
import { TtlCache } from '../ttl-cache.js';

describe('TtlCache', () => {
  it('serves a value until the TTL runs out, then stops', () => {
    let now = 0;
    const cache = new TtlCache<string>(1000, () => now);
    cache.set('v', cache.begin());
    expect(cache.get()).toBe('v');
    now = 999;
    expect(cache.get()).toBe('v');
    now = 1000;
    expect(cache.get()).toBeNull();
  });

  it('invalidate() drops the value immediately', () => {
    const cache = new TtlCache<string>(1000, () => 0);
    cache.set('v', cache.begin());
    cache.invalidate();
    expect(cache.get()).toBeNull();
  });

  /**
   * The race the token exists for, and the one that made the merge fix a
   * no-op in exactly the case it targeted: a catalog read starts on the
   * pre-merge tree, the merge's pull lands and drops the cache, and the
   * in-flight read then writes its stale list back with a fresh full TTL —
   * silently undoing the drop.
   */
  it('discards a value whose fetch straddled an invalidate()', () => {
    const cache = new TtlCache<string>(1000, () => 0);
    const token = cache.begin(); // read starts on the old tree
    cache.invalidate(); //           the pull lands mid-read
    cache.set('stale', token); //    the read comes back and tries to store
    expect(cache.get()).toBeNull();
  });

  it('stores a value whose fetch did not straddle an invalidate()', () => {
    const cache = new TtlCache<string>(1000, () => 0);
    cache.invalidate();
    const token = cache.begin();
    cache.set('fresh', token);
    expect(cache.get()).toBe('fresh');
  });

  it('keeps refusing a token from before the drop, not just the first time', () => {
    const cache = new TtlCache<string>(1000, () => 0);
    const stale = cache.begin();
    cache.invalidate();
    const fresh = cache.begin();
    cache.set('fresh', fresh);
    cache.set('stale', stale);
    expect(cache.get()).toBe('fresh');
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('TtlCache.getOrLoad', () => {
  it('shares a held load and logs once for all waiters', async () => {
    const lines = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const cache = new TtlCache<string>(1000);
      const held = deferred<{ value: string; store: boolean }>();
      const load = vi.fn(() => held.promise);
      const callers = Array.from({ length: 20 }, () => cache.getOrLoad('skills', load));
      await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(1);
      held.resolve({ value: 'same', store: true });
      expect(await Promise.all(callers)).toEqual(Array(20).fill('same'));
      expect(await cache.getOrLoad('skills', load)).toBe('same');
      expect(lines.mock.calls.filter(([message]) => message === '[cache-build] build finished')).toHaveLength(1);
    } finally { lines.mockRestore(); }
  });

  for (const rejects of [false, true]) {
    it(`keeps the replacement in flight when an old load settles (rejects=${rejects})`, async () => {
      const cache = new TtlCache<string>(1000);
      const old = deferred<{ value: string; store: boolean }>();
      const fresh = deferred<{ value: string; store: boolean }>();
      const load = vi.fn().mockImplementationOnce(() => old.promise).mockImplementationOnce(() => fresh.promise);
      const first = cache.getOrLoad('skills', load);
      const failure = new Error('old failure');
      const settled = rejects ? expect(first).rejects.toBe(failure) : expect(first).resolves.toBe('old');
      cache.invalidate();
      const second = cache.getOrLoad('skills', load);
      if (rejects) old.reject(failure);
      else old.resolve({ value: 'old', store: true });
      await settled;
      expect(cache.get()).toBeNull();
      const third = cache.getOrLoad('skills', load);
      fresh.resolve({ value: 'new', store: true });
      expect(await Promise.all([second, third])).toEqual(['new', 'new']);
      expect(load).toHaveBeenCalledTimes(2);
      expect(cache.get()).toBe('new');
    });
  }

  it('does not overwrite a finished replacement with an old result', async () => {
    const cache = new TtlCache<string>(1000);
    const held = deferred<{ value: string; store: boolean }>();
    const first = cache.getOrLoad('skills', () => held.promise);
    cache.invalidate();
    expect(await cache.getOrLoad('skills', async () => ({ value: 'new', store: true }))).toBe('new');
    held.resolve({ value: 'old', store: true });
    expect(await first).toBe('old');
    expect(cache.get()).toBe('new');
  });

  it('rejects all waiters and retries after failure', async () => {
    const cache = new TtlCache<string>(1000);
    const held = deferred<{ value: string; store: boolean }>();
    const failure = new Error('failure');
    const load = vi.fn(() => held.promise);
    const callers = [cache.getOrLoad('skills', load), cache.getOrLoad('skills', load)];
    const results = Promise.allSettled(callers);
    held.reject(failure);
    expect(await results).toEqual(Array(2).fill({ status: 'rejected', reason: failure }));
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.get()).toBeNull();
    expect(await cache.getOrLoad('skills', async () => ({ value: 'retry', store: true }))).toBe('retry');
  });

  it('shares a non-stored result and retries on the next call', async () => {
    const cache = new TtlCache<string>(1000);
    const held = deferred<{ value: string; store: boolean }>();
    const load = vi.fn(() => held.promise);
    const callers = [cache.getOrLoad('plugins', load), cache.getOrLoad('plugins', load)];
    held.resolve({ value: 'degraded', store: false });
    expect(await Promise.all(callers)).toEqual(['degraded', 'degraded']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.get()).toBeNull();
    await cache.getOrLoad('plugins', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('serves expired values during one refresh and serves the new value once it completes', async () => {
    let now = 0;
    const cache = new TtlCache<string>(1000, () => now);
    cache.set('old', cache.begin());
    const held = deferred<{ value: string; store: boolean }>();
    const load = vi.fn(() => held.promise);
    now = 999;
    expect(await cache.getOrLoad('skills', load)).toBe('old');
    expect(load).not.toHaveBeenCalled();
    now = 1000;
    const readers = Array.from({ length: 10 }, () => cache.getOrLoad('skills', load));
    const fresh = cache.getOrLoad('skills', load, { fresh: true });
    expect(await Promise.all(readers)).toEqual(Array(10).fill('old'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.get()).toBeNull();
    held.resolve({ value: 'new', store: true });
    expect(await fresh).toBe('new');
    expect(await cache.getOrLoad('skills', load)).toBe('new');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('waits for a fresh value after invalidate even if a refresh is still running', async () => {
    let now = 0;
    const cache = new TtlCache<string>(1000, () => now);
    cache.set('old', cache.begin());
    now = 1000;
    const refresh = deferred<{ value: string; store: boolean }>();
    const replacement = deferred<{ value: string; store: boolean }>();
    expect(await cache.getOrLoad('skills', () => refresh.promise)).toBe('old');
    cache.invalidate();
    const settled = vi.fn();
    const read = cache.getOrLoad('skills', () => replacement.promise);
    void read.then(settled);
    refresh.resolve({ value: 'old refresh', store: true });
    await new Promise<void>((done) => setImmediate(done));
    expect(settled).not.toHaveBeenCalled();
    expect(cache.get()).toBeNull();
    replacement.resolve({ value: 'new', store: true });
    expect(await read).toBe('new');
  });

  it.each([true, false])('keeps the expired value when a refresh fails (rejects=%s)', async (rejects) => {
    let now = 0;
    const cache = new TtlCache<string>(1000, () => now);
    cache.set('old', cache.begin());
    now = 1000;
    const load = vi.fn(async () => {
      if (rejects) throw new Error('refresh failed');
      return { value: 'fallback', store: false };
    });
    expect(await cache.getOrLoad('skills', load)).toBe('old');
    await new Promise<void>((done) => setImmediate(done));
    expect(await cache.getOrLoad('skills', load)).toBe('old');
    expect(load).toHaveBeenCalledTimes(2);
    await new Promise<void>((done) => setImmediate(done));
  });

  it('retries after a synchronous loader throw', async () => {
    const cache = new TtlCache<string>(1000);
    const failure = new Error('sync failure');
    await expect(cache.getOrLoad('skills', () => { throw failure; })).rejects.toBe(failure);
    expect(await cache.getOrLoad('skills', async () => ({ value: 'retry', store: true }))).toBe('retry');
  });
});
