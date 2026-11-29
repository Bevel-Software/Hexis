import type { IJobRunner, ILease, JobDeclaration } from '../contracts/state/index.js';
import { logger } from '../shared/logging.js';

const log = logger('jobs');

const NAME = /^[a-z][a-z0-9-]*$/;

export interface JobRunnerOptions {
  /** Test seams. */
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (timer: unknown) => void;
}

interface Running {
  job: JobDeclaration;
  /** Aborts the run in flight and stops the next from being scheduled. */
  abort: AbortController | null;
  timer: unknown;
  inFlight: Promise<void> | null;
}

/**
 * Runs the jobs the modules declared. An `every-worker` job runs from
 * {@link start} to {@link stop}. A `once` job runs only while this worker
 * holds the lease: it starts when the lease is taken, and when the lease
 * goes its run in flight is told to stop (its signal aborts) and no further
 * run is scheduled until the lease is back.
 *
 * The same class serves one worker and several: with one worker the lease is
 * always held, and every job simply runs.
 */
export class JobRunner implements IJobRunner {
  private readonly jobs = new Map<string, Running>();
  private started = false;
  private unsubscribe: Array<() => void> = [];

  constructor(
    private readonly lease: ILease,
    private readonly opts: JobRunnerOptions = {},
  ) {}

  register(job: JobDeclaration): void {
    if (!NAME.test(job.name)) throw new Error(`A job's name is lowercase words and dashes; got "${job.name}"`);
    if (this.jobs.has(job.name)) throw new Error(`Two jobs are named "${job.name}"; a job's name is unique in the deployment`);
    const running: Running = { job, abort: null, timer: undefined, inFlight: null };
    this.jobs.set(job.name, running);
    if (this.started && this.mayRun(job)) this.begin(running);
  }

  declared(): ReadonlyArray<Pick<JobDeclaration, 'name' | 'runs' | 'everyMs'>> {
    return [...this.jobs.values()]
      .map(({ job }) => ({ name: job.name, runs: job.runs, ...(job.everyMs === undefined ? {} : { everyMs: job.everyMs }) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Begin running what may run on this worker now, and follow the lease from here on. Idempotent. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribe = [
      this.lease.onGained(() => {
        for (const running of this.jobs.values()) if (running.job.runs === 'once') this.begin(running);
      }),
      this.lease.onLost(() => {
        for (const running of this.jobs.values()) if (running.job.runs === 'once') this.halt(running);
      }),
    ];
    for (const running of this.jobs.values()) if (this.mayRun(running.job)) this.begin(running);
  }

  /** Stop scheduling, tell every run in flight to stop, and wait for them. Idempotent. */
  async stop(): Promise<void> {
    this.started = false;
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    const inFlight: Array<Promise<void>> = [];
    for (const running of this.jobs.values()) {
      if (running.inFlight) inFlight.push(running.inFlight);
      this.halt(running);
    }
    await Promise.allSettled(inFlight);
  }

  /**
   * Resolves once no run of a `once` job is in flight on this worker. For
   * the holder of the lease, which gives it up only after this: the runs
   * were told to stop when the lease was announced as going, and the next
   * holder must not start a job this worker is still inside. Never rejects.
   */
  async onceRunsEnded(): Promise<void> {
    const inFlight: Array<Promise<void>> = [];
    for (const running of this.jobs.values()) {
      if (running.job.runs === 'once' && running.inFlight) inFlight.push(running.inFlight);
    }
    await Promise.allSettled(inFlight);
  }

  private mayRun(job: JobDeclaration): boolean {
    return job.runs === 'every-worker' || this.lease.held;
  }

  private begin(running: Running): void {
    if (running.abort) return;
    const abort = new AbortController();
    running.abort = abort;
    // A run told to stop may still be finishing (the lease went and came
    // back within one run's length). The job starts again only when that run
    // has ended: a job never overlaps itself, on a lease regained as on its
    // own period.
    const previous = running.inFlight;
    if (!previous) return this.schedule(running, running.job.firstAfterMs ?? 0);
    void previous.then(() => {
      if (running.abort === abort && !abort.signal.aborted) this.schedule(running, running.job.firstAfterMs ?? 0);
    });
  }

  private halt(running: Running): void {
    running.abort?.abort();
    running.abort = null;
    if (running.timer !== undefined) {
      (this.opts.clearTimeout ?? ((timer: unknown) => clearTimeout(timer as NodeJS.Timeout)))(running.timer);
      running.timer = undefined;
    }
  }

  private schedule(running: Running, afterMs: number): void {
    const abort = running.abort;
    if (!abort) return;
    const set =
      this.opts.setTimeout ??
      ((fn: () => void, ms: number) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return timer;
      });
    running.timer = set(() => {
      running.timer = undefined;
      if (abort.signal.aborted) return;
      const run = (async () => {
        try {
          await running.job.run(abort.signal);
        } catch (err) {
          if (!abort.signal.aborted) log.error(`the "${running.job.name}" job failed:`, { err });
        }
      })();
      running.inFlight = run;
      void run.then(() => {
        if (running.inFlight === run) running.inFlight = null;
        // Scheduled from the END of a run: a run that takes longer than its
        // period is never overlapped by the next one.
        if (!abort.signal.aborted && running.abort === abort && running.job.everyMs !== undefined) {
          this.schedule(running, running.job.everyMs);
        }
      });
    }, afterMs);
  }
}
