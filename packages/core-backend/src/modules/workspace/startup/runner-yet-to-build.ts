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
  private runner: { expectRunElsewhere(since?: number): void } | null = null;
  /** When a run was last told before the runner existed; null when none was. */
  private toldAt: number | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** A run is about to start on another worker. */
  expectRunElsewhere(): void {
    if (this.runner) this.runner.expectRunElsewhere();
    else this.toldAt = this.now();
  }

  /**
   * The runner exists now: it hears what was told before it did, as of when
   * it was told. The wait for the run counts from the telling and not from
   * here, so a long build does not keep this worker shut for longer than a
   * run that never comes is waited for.
   */
  built(runner: { expectRunElsewhere(since?: number): void }): void {
    this.runner = runner;
    if (this.toldAt === null) return;
    const since = this.toldAt;
    this.toldAt = null;
    runner.expectRunElsewhere(since);
  }
}
