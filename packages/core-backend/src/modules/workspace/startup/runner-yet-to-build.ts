/** What of the startup runner is told that a run is about to start elsewhere. */
interface ExpectsRuns {
  expectRunElsewhere(since?: number, opts?: { mayBeOver?: boolean }): void;
}

/**
 * The startup runner, for whoever must tell it that a run is about to start
 * on another server-worker BEFORE the runner exists.
 *
 * A graph listens to the other workers from early in its build, and its
 * runner is made later, after waits. A repository mode put in effect elsewhere
 * in between is followed by a run of the startup phase there, and this worker
 * must be shut on that run (see `SharedStartupPhase.expectRunElsewhere`).
 * Told here before the runner is built, it is remembered with the time it was
 * told, and the runner is told the moment it is handed over; told afterwards,
 * it goes straight on.
 */
export class RunnerYetToBuild {
  private runner: ExpectsRuns | null = null;
  /** When a run was last told before the runner existed; null when none was. */
  private toldAt: number | null = null;
  /** Whether any of those tellings was of a run that may be over already. */
  private mayBeOver = false;

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A run is about to start on another worker. `mayBeOver`: it was not told
   * but inferred (this worker found the mode changed after missing
   * announcements), so it may have started or ended unheard.
   */
  expectRunElsewhere(opts: { mayBeOver?: boolean } = {}): void {
    if (this.runner) {
      this.runner.expectRunElsewhere(undefined, opts);
      return;
    }
    this.toldAt = this.now();
    this.mayBeOver ||= opts.mayBeOver === true;
  }

  /**
   * The runner exists now: it hears what was told before it did, as of when
   * it was told. The wait for the run counts from the telling and not from
   * here, so a long build does not keep this worker shut for longer than a
   * run that never comes is waited for.
   */
  built(runner: ExpectsRuns): void {
    this.runner = runner;
    if (this.toldAt === null) return;
    const since = this.toldAt;
    const opts = this.mayBeOver ? { mayBeOver: true } : undefined;
    this.toldAt = null;
    this.mayBeOver = false;
    runner.expectRunElsewhere(since, opts);
  }
}
