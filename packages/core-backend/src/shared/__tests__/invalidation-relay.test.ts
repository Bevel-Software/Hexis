import { describe, expect, it } from 'vitest';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';
import { InvalidationRelay } from '../invalidation-relay.js';

/** One server-worker's copy of some memory, with the relay a service would give it. */
function memoryOn(hub: MemorySignalHub | null, name: string) {
  const held = new Set<string>(['x', 'y']);
  const dropped: string[] = [];
  const relay = new InvalidationRelay<string>(
    hub?.join(name),
    { name: 'test-memory-stale' },
    (key) => {
      held.delete(key);
      dropped.push(key);
    },
    () => {
      held.clear();
      dropped.push('*');
    },
  );
  /** What a service's own `invalidate` does: drop its copy, then tell the others. */
  const invalidate = (key: string): void => {
    held.delete(key);
    relay.announce(key);
  };
  return { held, dropped, invalidate };
}

describe('InvalidationRelay', () => {
  it('a drop announced on one worker drops the copy on every other, and not a second time where it was made', async () => {
    const hub = new MemorySignalHub();
    const a = memoryOn(hub, 'a');
    const b = memoryOn(hub, 'b');
    const c = memoryOn(hub, 'c');
    a.invalidate('x');
    expect([...a.held]).toEqual(['y']);
    // The announcing worker's own drop is the caller's: the relay does not repeat it.
    expect(a.dropped).toEqual([]);
    await hub.settled();
    expect(b.dropped).toEqual(['x']);
    expect(c.dropped).toEqual(['x']);
    expect([...b.held]).toEqual(['y']);
  });

  it('hearing a drop does not announce it again: no echo between workers', async () => {
    const hub = new MemorySignalHub();
    const a = memoryOn(hub, 'a');
    const b = memoryOn(hub, 'b');
    a.invalidate('x');
    await hub.settled();
    await hub.settled();
    expect(a.dropped).toEqual([]);
    expect(b.dropped).toEqual(['x']);
  });

  it('a worker that may have missed announcements drops everything', () => {
    const hub = new MemorySignalHub();
    const a = memoryOn(hub, 'a');
    hub.gapAll();
    expect(a.dropped).toEqual(['*']);
    expect(a.held.size).toBe(0);
  });

  it('without a signal, announcing does nothing and the service behaves as it did', () => {
    const alone = memoryOn(null, 'alone');
    alone.invalidate('x');
    expect([...alone.held]).toEqual(['y']);
    expect(alone.dropped).toEqual([]);
  });
});
