import { describe, expect, it } from 'vitest';
import { RunnerYetToBuild } from '../runner-yet-to-build.js';

/**
 * A graph hears the other server-workers before its startup runner is built.
 * A run announced in between must still shut this worker once the runner
 * exists; reaching for the runner at that moment used to throw.
 */
describe('RunnerYetToBuild', () => {
  function runner() {
    const told = { times: 0 };
    return { told, expectRunElsewhere: () => void told.times++ };
  }

  it('a run told before the runner is built is told to it once, when it is built', () => {
    const slot = new RunnerYetToBuild();
    const r = runner();
    expect(() => slot.expectRunElsewhere()).not.toThrow();
    slot.expectRunElsewhere();
    expect(r.told.times).toBe(0);
    slot.built(r);
    expect(r.told.times).toBe(1);
  });

  it('a run told after the runner is built goes straight to it', () => {
    const slot = new RunnerYetToBuild();
    const r = runner();
    slot.built(r);
    expect(r.told.times).toBe(0);
    slot.expectRunElsewhere();
    slot.expectRunElsewhere();
    expect(r.told.times).toBe(2);
  });
});
