/**
 * The startup runner, for whoever must tell it that a run is about to start
 * on another server-worker BEFORE the runner exists.
 *
 * A graph listens to the other workers from early in its build, and its
 * runner is made later, after waits. A repository mode put in effect elsewhere
 * in between is followed by a run of the startup phase there, and this worker
 * must be shut on that run (see `SharedStartupPhase.expectRunElsewhere`).
 * Told here before the runner is built, it is remembered, and the runner is
 * told the moment it is handed over; told afterwards, it goes straight on.
 */
export class RunnerYetToBuild {
  private runner: { expectRunElsewhere(): void } | null = null;
  private expected = false;

  /** A run is about to start on another worker. */
  expectRunElsewhere(): void {
    if (this.runner) this.runner.expectRunElsewhere();
    else this.expected = true;
  }

  /** The runner exists now: it hears what was told before it did. */
  built(runner: { expectRunElsewhere(): void }): void {
    this.runner = runner;
    if (!this.expected) return;
    this.expected = false;
    runner.expectRunElsewhere();
  }
}
