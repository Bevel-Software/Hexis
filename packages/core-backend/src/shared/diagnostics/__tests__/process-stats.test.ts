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

    micros = 60_000_000;
    at = 61_000;
    stats.tick(); // sample 3: 60 s cpu over a 60 s wall, the 5 s window is empty
    expect(stats.snapshot().cpuPercent.last5s).toBe(0);
    expect(stats.snapshot().cpuPercent.last60s).toBe(100);
  });
});
