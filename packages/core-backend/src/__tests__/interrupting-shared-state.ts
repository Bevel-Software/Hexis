import type { ISharedState, ISharedStore } from '../contracts/state/index.js';
import { MemorySharedState } from '../state-memory/index.js';

/**
 * Test support: a shared state in memory whose stores call `during` at the
 * end of every call of `method`, before the caller gets its answer.
 *
 * For "something happened while this was waiting on the store": a stop that
 * lands in the middle of a sweep, between its read and its delete.
 */
export function interruptingSharedState(
  method: keyof ISharedStore<unknown>,
  during: () => void,
  when: 'after' | 'before' = 'after',
): ISharedState {
  const real = new MemorySharedState();
  return {
    store: (declaration) => {
      const store = real.store(declaration);
      const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
      const interrupted = async (...args: unknown[]): Promise<unknown> => {
        // `before`: the call was made and has not reached the store yet, as
        // one that waited for the key or for the database.
        if (when === 'before') during();
        const answer = await original(...args);
        if (when === 'after') during();
        return answer;
      };
      return new Proxy(store, {
        get: (target, property) => {
          if (property === method) return interrupted;
          const value = target[property as keyof typeof target] as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
    counter: (declaration) => real.counter(declaration),
    sweepExpired: () => real.sweepExpired(),
  };
}
