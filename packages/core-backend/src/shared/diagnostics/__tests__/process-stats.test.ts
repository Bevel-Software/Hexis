import { afterEach, describe, expect, it } from 'vitest';
import { ProcessStats } from '../process-stats.js';

let stats: ProcessStats | undefined;

afterEach(() => {
  stats?.stop();
  stats = undefined;
});

function blockLoop(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* busy wait */
  }
}

describe('ProcessStats with real loop delay', () => {
  it('closes a bucket that holds recorded delay without throwing', async () => {
    stats = new ProcessStats();
    stats.start();
    // Let the 10 ms sampler fire, block the loop, then let it record the stall.
    await new Promise((r) => setTimeout(r, 30));
    blockLoop(60);
    await new Promise((r) => setTimeout(r, 30));

    const open = stats.snapshot();
    expect(open.eventLoopDelay.last60s.maxMs).toBeGreaterThan(0);
    // The open bucket feeds last5s too, so a stall shows before the next tick.
    expect(open.eventLoopDelay.last5s.maxMs).toBeGreaterThan(0);

    expect(() => stats!.tick()).not.toThrow();
    expect(stats.lastBucketP99Ms()).toBeGreaterThan(0);
    const closed = stats.snapshot();
    expect(closed.eventLoopDelay.last5s.maxMs).toBeGreaterThanOrEqual(30);
    expect(closed.eventLoopDelay.last60s.maxMs).toBeGreaterThanOrEqual(30);

    // The tick reset the open histogram, so an empty tick gives zeros.
    stats.tick();
    expect(stats.lastBucketP99Ms()).toBe(0);
    expect(stats.snapshot().eventLoopDelay.last60s.maxMs).toBeGreaterThanOrEqual(30);
  });

  it('keeps the 60 s window at twelve 5 s buckets with the open one included', async () => {
    stats = new ProcessStats();
    stats.start();
    await new Promise((r) => setTimeout(r, 30));
    blockLoop(60);
    await new Promise((r) => setTimeout(r, 30));
    stats.tick(); // bucket 1 holds the stall
    for (let i = 0; i < 11; i++) stats.tick(); // buckets 2 to 12 close empty
    // The oldest closed bucket falls out, so 11 closed plus the open one stay within 60 s.
    expect(stats.snapshot().eventLoopDelay.last60s.maxMs).toBeLessThan(30);
  });
});

describe('ProcessStats with an injected clock', () => {
  it('computes cpu percent over the 5 s and the 60 s window from the samples it kept', () => {
    let at = 1_000;
    let micros = 0;
    stats = new ProcessStats(
      () => at,
      () => ({ user: micros, system: 0 }),
    );
    stats.tick(); // sample 1: t=1_000, cpu 0
    micros = 2_500_000;
    at = 6_000;
    stats.tick(); // sample 2: 2.5 s cpu over a 5 s wall
    expect(stats.snapshot().cpuPercent.last5s).toBe(50);
    expect(stats.snapshot().cpuPercent.last60s).toBe(50);

    micros = 57_500_000;
    at = 61_000;
    stats.tick(); // sample 3: no sample pair fits the 5 s window, so it falls back to the last interval
    expect(stats.snapshot().cpuPercent.last5s).toBe(100); // 55 s cpu over the 55 s to sample 2
    expect(stats.snapshot().cpuPercent.last60s).toBe(95.8); // 57.5 s cpu over the 60 s to sample 1
  });

  it('falls back to the previous sample when a late tick empties the 5 s window', () => {
    let at = 0;
    let micros = 0;
    stats = new ProcessStats(
      () => at,
      () => ({ user: micros, system: 0 }),
    );
    stats.tick(); // sample 1: t=0, cpu 0
    micros = 5_000_000;
    at = 65_000;
    stats.tick(); // sample 2: no sample pair within the 5 s window, but cpu ran all along
    expect(stats.snapshot().cpuPercent.last5s).toBe(7.7);
  });

  it('starts a fresh run after a stop, without stale samples', () => {
    let at = 0;
    let micros = 0;
    stats = new ProcessStats(
      () => at,
      () => ({ user: micros, system: 0 }),
    );
    stats.tick(); // t=0, cpu 0
    micros = 5_000_000;
    at = 5_000;
    stats.tick(); // 5 s cpu over a 5 s wall
    expect(stats.snapshot().cpuPercent.last5s).toBe(100);
    stats.stop();
    stats.start(); // a new run forgets the old buckets and samples
    expect(stats.snapshot().cpuPercent.last5s).toBe(0);
  });
});
