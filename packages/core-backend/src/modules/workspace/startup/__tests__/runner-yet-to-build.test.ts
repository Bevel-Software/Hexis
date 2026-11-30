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
    const mayBeOver: boolean[] = [];
    return {
      told,
      mayBeOver,
      expectRunElsewhere: (since?: number, opts?: { mayBeOver?: boolean }) => {
        told.push(since);
        mayBeOver.push(opts?.mayBeOver === true);
      },
    };
  }

  /** A run that was inferred and not told may be over already: the runner is told so, then or later. */
  it('says that a run may be over already, whether the runner exists yet or not', () => {
    const before = new RunnerYetToBuild(() => 1_000);
    const r1 = runner();
    before.expectRunElsewhere({ mayBeOver: true });
    before.built(r1);
    expect(r1.mayBeOver).toEqual([true]);

    const after = new RunnerYetToBuild();
    const r2 = runner();
    after.built(r2);
    after.expectRunElsewhere({ mayBeOver: true });
    after.expectRunElsewhere();
    expect(r2.mayBeOver).toEqual([true, false]);
  });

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
