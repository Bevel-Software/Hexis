import { describe, expect, it } from 'vitest';
import { RunnerYetToBuild } from '../runner-yet-to-build.js';

/**
 * A graph hears the other server-workers before its startup runner is built.
 * A run announced in between must still shut this worker once the runner
 * exists; reaching for the runner at that moment used to throw.
 */
describe('RunnerYetToBuild', () => {
  function runner() {
    const told: Array<number | undefined> = [];
    return { told, expectRunElsewhere: (since?: number) => void told.push(since) };
  }

  it('a run told before the runner is built is told to it once, when it is built, as of when it was told', () => {
    let clock = 1_000;
    const slot = new RunnerYetToBuild(() => clock);
    const r = runner();
    expect(() => slot.expectRunElsewhere()).not.toThrow();
    clock = 2_000;
    slot.expectRunElsewhere();
    expect(r.told).toEqual([]);
    // The build takes a while longer. The wait for the run counts from the
    // telling, so the build's length is not added to how long this worker is shut.
    clock = 60_000;
    slot.built(r);
    expect(r.told).toEqual([2_000]);
  });

  it('a run told after the runner is built goes straight to it, as of now', () => {
    const slot = new RunnerYetToBuild();
    const r = runner();
    slot.built(r);
    expect(r.told).toEqual([]);
    slot.expectRunElsewhere();
    slot.expectRunElsewhere();
    expect(r.told).toEqual([undefined, undefined]);
  });
});
