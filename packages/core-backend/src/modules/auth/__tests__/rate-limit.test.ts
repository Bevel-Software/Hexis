import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CounterWindow, StoreDeclaration } from '../../../contracts/state/index.js';
import { MemorySharedState } from '../../../state-memory/index.js';
import { FixedWindowRateLimiter } from '../rate-limit.js';

const ATTEMPTS: StoreDeclaration<CounterWindow> = { name: 'test-attempts' };

describe('FixedWindowRateLimiter', () => {
  it('allows up to max attempts per window, then refuses', async () => {
    let now = 0;
    const limiter = new FixedWindowRateLimiter(3, 1000, new MemorySharedState(() => now).counter(ATTEMPTS), 'a-secret');
    expect(await limiter.consume('k')).toBe(true);
    expect(await limiter.consume('k')).toBe(true);
    expect(await limiter.consume('k')).toBe(true);
    expect(await limiter.consume('k')).toBe(false);
    // A different key has its own budget.
    expect(await limiter.consume('other')).toBe(true);
    // Window rollover restores the budget.
    now = 1001;
    expect(await limiter.consume('k')).toBe(true);
  });

  it('reset() clears a key immediately', async () => {
    const limiter = new FixedWindowRateLimiter(1, 60_000, new MemorySharedState(() => 0).counter(ATTEMPTS), 'a-secret');
    expect(await limiter.consume('k')).toBe(true);
    expect(await limiter.consume('k')).toBe(false);
    await limiter.reset('k');
    expect(await limiter.consume('k')).toBe(true);
  });

  it('is one budget for every server-worker that counts in the same shared state', async () => {
    // Two workers, each with its own limiter object, over the state they share.
    const shared = new MemorySharedState();
    const onWorkerA = new FixedWindowRateLimiter(3, 60_000, shared.counter(ATTEMPTS), 'a-secret');
    const onWorkerB = new FixedWindowRateLimiter(3, 60_000, shared.counter(ATTEMPTS), 'a-secret');
    expect(await onWorkerA.consume('ip')).toBe(true);
    expect(await onWorkerB.consume('ip')).toBe(true);
    expect(await onWorkerA.consume('ip')).toBe(true);
    expect(await onWorkerB.consume('ip')).toBe(false);
    expect(await onWorkerA.consume('ip')).toBe(false);
    await onWorkerB.reset('ip');
    expect(await onWorkerA.consume('ip')).toBe(true);
  });

  it('stores a key made from an address or an account as its hash, never as written', async () => {
    const shared = new MemorySharedState();
    const limiter = new FixedWindowRateLimiter(3, 60_000, shared.counter(ATTEMPTS), 'a-secret');
    await limiter.consume('203.0.113.7|alice@example.com');
    const stored = (await shared.store(ATTEMPTS).entries()).map(([key]) => key);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  /**
   * There are few enough addresses to hash every one of them. A stored key
   * that is the plain hash of an address is that address to anyone who can
   * read the table; made under the deployment's secret, it is not.
   */
  it('makes the stored key under the secret: it is not the plain hash of the key, and another secret gives another', async () => {
    const key = '203.0.113.7';
    const storedUnder = async (secret: string) => {
      const shared = new MemorySharedState();
      await new FixedWindowRateLimiter(3, 60_000, shared.counter(ATTEMPTS), secret).consume(key);
      return (await shared.store(ATTEMPTS).entries())[0]![0];
    };
    const one = await storedUnder('one-secret');
    expect(one).not.toBe(createHash('sha256').update(key).digest('hex'));
    expect(await storedUnder('another-secret')).not.toBe(one);
    expect(await storedUnder('one-secret')).toBe(one);
    expect(() => new FixedWindowRateLimiter(3, 60_000, new MemorySharedState().counter(ATTEMPTS), '')).toThrow(/secret/);
  });
});
