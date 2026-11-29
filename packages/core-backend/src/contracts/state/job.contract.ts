/**
 * A job: work a domain module wants done on a timer or at start, declared
 * by the module and run by the server-worker.
 *
 * The module states the one thing it knows about its job: whether it is safe
 * for every worker to run it, or whether it must run once across the
 * deployment. How "once" is achieved (which worker, what happens when that
 * worker dies) is the server-worker's business, not the module's.
 *
 * A module that starts its own `setInterval` runs its work once per worker.
 * For a sweep that deletes files, that is several sweeps racing over one
 * folder.
 */
export interface JobDeclaration {
  /** Unique in the deployment. Lowercase words and dashes. */
  readonly name: string;
  /**
   * `once`: one worker at a time runs it, the one holding the lease.
   * `every-worker`: each worker runs its own (work on the worker's own
   * memory: trimming a cache, closing idle connections).
   */
  readonly runs: 'once' | 'every-worker';
  /** Run again this long after a run ends. Without it the job runs once per start (and once per taking of the lease, for a `once` job). */
  readonly everyMs?: number;
  /** Wait this long before the first run. Default: run at once. */
  readonly firstAfterMs?: number;
  /**
   * The work. `signal` aborts when the worker stops or loses the lease: a
   * long job checks it between steps and stops changing things. A throw is
   * logged and the job runs again at its next time.
   */
  run(signal: AbortSignal): Promise<void>;
}

export interface IJobRunner {
  /** Hand a job over. It starts running once the runner is started. */
  register(job: JobDeclaration): void;
  /** Every registered job, for the state register. */
  declared(): ReadonlyArray<Pick<JobDeclaration, 'name' | 'runs' | 'everyMs'>>;
}
