import type { Server } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closeDb, type Database } from '../modules/database/connection.js';
import type { AdvisoryLease } from '../modules/database/advisory-lock.js';
import { bootMaySurvive, type KbStartupRunner } from '../modules/workspace/startup/kb-startup-runner.js';
import { noteBesideCheckout } from '../modules/workspace/startup/beside-checkout.js';
import { unregisterBevelSecretsVariableLoader } from '../modules/secrets-vault/secrets-variable-loader.js';
import type { GitService } from '../modules/version-control/git/git.service.js';
import type { PluginJoinRequestJobs } from '../modules/plugins/join-request-jobs.service.js';
import type { ILease, ISignal, SignalTopic } from '../contracts/state/index.js';
import { printable } from '../shared/printable.js';
import { logger } from '../shared/logging.js';

const startupLog = logger('kb-startup');

/**
 * The process lifecycle: who may drain the commit queue, and how the process
 * stops.
 *
 * Hexis is single-replica by design, and nothing used to enforce it — while
 * the deployment topology guarantees two processes on every redeploy, for as
 * long as the outgoing container takes to exit. Two commit workers sharing
 * one `workspaces` volume run two in-process mutexes, which is no mutual
 * exclusion at all: `SKIP LOCKED` keeps them off the same ROW, and nothing
 * keeps them out of the same working tree. The lease loop below is what
 * does: the worker drains only while this process holds the commit-worker
 * lease, and a process that does not hold it serves HTTP and declines to
 * drain, retrying until the holder exits.
 *
 * And a process that could not stop cleanly dropped everything it held on
 * the way out: an in-flight push killed mid-write, SSE streams cut without a
 * word, the pool's connections left for the server to time out. The shutdown
 * sequence is the order those things are let go in, bounded so a step that
 * hangs cannot outlive the orchestrator's patience.
 */

/** The worker as the lease loop drives it. */
export interface LeasedWorker {
  start(): void;
  stop(): Promise<void>;
}

export interface LeaseLoopOptions {
  /** How often a process that does not hold the lease asks again. Default 5s. */
  retryMs?: number;
  /** Test seam — defaults to `setTimeout` wrapped as a promise. */
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
  /** Test seam: the clock {@link LeaseLoopHandle.yieldFor} measures with. */
  now?: () => number;
  /** How often {@link LeaseLoopHandle.take} asks while it waits. Default 200ms. */
  takeRetryMs?: number;
  /**
   * Resolves once nothing the followers ran under the lease is still running
   * (the jobs declared `once`). The followers are TOLD the lease is going
   * (`onLost`), which stops them starting anything and tells a run in flight
   * to stop; this is what waits for that run to end. Awaited before every
   * release this process makes on purpose, so the next holder never starts a
   * job this one is still inside. Never rejects.
   */
  followersEnded?: () => Promise<void>;
}

/**
 * The lease loop, as the rest of the graph sees it. It is also THE lease of
 * the state contracts (`ILease`): the server-worker that drains the commit
 * queue is the one that runs every job declared `once`.
 */
export interface LeaseLoopHandle extends ILease {
  /** Whether THIS process holds the lease, and so is the one draining. */
  readonly held: boolean;
  /** End the loop: stop the worker if it runs, release the lease. Idempotent. */
  stop(): Promise<void>;
  /**
   * Let another process have the lease: stop the worker (the commit in
   * flight finishes first), release the lease, and do not ask for it again
   * for `ms`. A process that does not hold it only stands back for `ms`, so
   * that it does not take the lease from under the one it is meant for.
   * Resolves once nothing of this process is draining.
   */
  yieldFor(ms: number): Promise<void>;
  /**
   * Ask for the lease now, and keep asking until it is held or `timeoutMs`
   * has passed. True when this process holds it. The worker is started on
   * acquisition as always; a caller that wants the lease WITHOUT the worker
   * running takes it inside a hold (see {@link HoldableWorker.whileHeld}).
   */
  take(timeoutMs: number): Promise<boolean>;
}

const DEFAULT_RETRY_MS = 5_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run `worker` for exactly as long as this process holds `lease`.
 *
 * Acquire is a poll rather than a blocking wait, because the process has
 * other work to do meanwhile — every request it serves is served whether or
 * not it is the one draining. On loss the worker is stopped and the loop goes
 * back to asking; on acquisition it starts. A worker mid-`stop` is awaited
 * before any restart, so a loss-then-reacquire within one commit's duration
 * cannot leave two drain loops running in one process.
 *
 * THE ONE WINDOW THIS LEAVES OPEN. A loss is the holding session dying, and
 * from that instant Postgres no longer holds the lock for anyone: the commit
 * in flight here finishes (it cannot be abandoned mid-write without leaving
 * the clone worse), and a replacement that asks in the meantime is granted.
 * Fencing that window would need every git write to carry a token the
 * volume checked, which a filesystem does not do. What bounds it instead:
 * the replacement asks every `retryMs`, a commit takes seconds, and the
 * session dies only when the database or the network does — a fault the
 * whole deployment is already reporting, not a redeploy, where the outgoing
 * holder releases only after its worker has stopped.
 *
 * THE OTHER WINDOW, ON EVERY REDEPLOY. The knowledge-base startup phase — the
 * boot's maintenance of the protected-branch clones, and its retry while the
 * remote is unreachable — runs in the process that is booting, whether or
 * not that process holds the lease (see `createCoreServer`). For the seconds
 * the phase takes, the replacement writes to the shared clones while the
 * outgoing holder may still be committing to them. This is known and left
 * open here: closing it means running the phase only in the holder — before
 * the routes open when the lease is free, as the first leased task when it
 * is not — since waiting for the lease at boot would deadlock the redeploy
 * (the outgoing container stops only once the new one is healthy, and the
 * new one is healthy only after boot). That reshapes the boot and is its own
 * change.
 */
export function holdCommitWorkerLease(
  lease: AdvisoryLease,
  worker: LeasedWorker,
  opts: LeaseLoopOptions = {},
): LeaseLoopHandle {
  const retryMs = opts.retryMs ?? DEFAULT_RETRY_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const log = opts.log ?? ((message: string) => logger('lifecycle').info(message));

  const now = opts.now ?? Date.now;
  const takeRetryMs = opts.takeRetryMs ?? 200;
  const followersEnded = async (): Promise<void> => {
    await opts.followersEnded?.().catch((err: unknown) => log(`waiting for the leased jobs to end failed: ${String(err)}`));
  };

  let running = true;
  let workerRunning = false;
  let stopping: Promise<void> | null = null;
  let wake: (() => void) | null = null;
  /** Until when this process leaves the lease to another (see `yieldFor`). */
  let standingBackUntil = 0;
  /** How many callers of `take` are waiting: they ask at once and often, standing back or not. */
  let taking = 0;
  /** A release in flight: the loop does not ask while this process is still letting go. */
  let yielding: Promise<void> | null = null;
  const gainedListeners = new Set<() => void>();
  const lostListeners = new Set<() => void>();
  /** Whether the followers were last told this process holds the lease: they hear each change once. */
  let announcedHeld = false;
  const announce = (holds: boolean): void => {
    if (announcedHeld === holds) return;
    announcedHeld = holds;
    for (const listener of [...(holds ? gainedListeners : lostListeners)]) {
      try {
        listener();
      } catch (err) {
        log(`a lease listener failed: ${String(err)}`);
      }
    }
  };

  const stopWorker = (): Promise<void> => {
    if (!workerRunning) return stopping ?? Promise.resolve();
    workerRunning = false;
    stopping = worker
      .stop()
      .catch((err: unknown) => log(`commit worker stop failed: ${String(err)}`))
      .finally(() => {
        stopping = null;
      });
    return stopping;
  };

  lease.onLost(() => {
    announce(false);
    if (!running) return;
    log('the commit-worker lease was lost — stopping the worker until it is held again');
    void stopWorker();
    wake?.();
  });

  const loop = (async () => {
    while (running) {
      if (stopping) await stopping;
      if (yielding) await yielding;
      if (running && !lease.held && (taking > 0 || now() >= standingBackUntil)) {
        let acquired = false;
        try {
          acquired = await lease.tryAcquire();
        } catch (err) {
          log(`could not ask for the commit-worker lease: ${String(err)}`);
        }
        if (acquired && running) {
          workerRunning = true;
          worker.start();
          log('this process holds the commit-worker lease and is draining the queue');
          announce(true);
        }
      }
      if (!running) break;
      await Promise.race([
        sleep(taking > 0 ? takeRetryMs : retryMs),
        new Promise<void>((resolve) => {
          wake = resolve;
        }),
      ]);
      wake = null;
    }
  })();

  let stopped: Promise<void> | null = null;
  return {
    yieldFor(ms) {
      standingBackUntil = Math.max(standingBackUntil, now() + ms);
      if (!running || !lease.held) return yielding ?? Promise.resolve();
      yielding ??= (async () => {
        log('giving the commit-worker lease to another process that asked for it');
        // The followers first, as on a stop: what they run under the lease
        // is told to stop, and has ended, before another process is given it.
        announce(false);
        await stopWorker();
        await followersEnded();
        await lease.release();
      })().finally(() => {
        yielding = null;
      });
      return yielding;
    },
    async take(timeoutMs) {
      if (lease.held && !yielding) return true;
      const deadline = now() + timeoutMs;
      taking++;
      try {
        while (running && now() < deadline) {
          wake?.();
          await sleep(Math.min(takeRetryMs, Math.max(1, deadline - now())));
          if (lease.held && !yielding) return true;
        }
        return lease.held && !yielding;
      } finally {
        taking--;
      }
    },
    get held() {
      return lease.held;
    },
    onGained(listener) {
      gainedListeners.add(listener);
      return () => gainedListeners.delete(listener);
    },
    onLost(listener) {
      lostListeners.add(listener);
      return () => lostListeners.delete(listener);
    },
    stop() {
      stopped ??= (async () => {
        running = false;
        // The followers first: what they run under the lease is told to stop
        // before the lease is given to another process.
        announce(false);
        wake?.();
        await loop;
        // The worker is asked to stop whether or not this process is running
        // it: a worker that can be held still (`holdable`) may be in the
        // middle of a hold that uses the database, and its stop is what
        // waits for that. Stopping a worker that is not running is nothing.
        const idle = !workerRunning && !stopping;
        await stopWorker();
        if (idle) await worker.stop().catch((err: unknown) => log(`commit worker stop failed: ${String(err)}`));
        await followersEnded();
        await lease.release();
      })();
      return stopped;
    },
  };
}

/**
 * A worker whose start is preceded by one asynchronous task, run under the
 * same lease: the commit queue's recovery, which resets rows a dead holder
 * left `running` and must therefore run only once this process IS the holder
 * — run at boot, before the lease, it would reset rows the outgoing process
 * is still committing. A task that fails is logged and the worker starts
 * anyway; a stop during the task waits for it, then stops the worker.
 */
export function withStartupTask(
  worker: LeasedWorker,
  task: () => Promise<void>,
  log: (message: string) => void = (message) => logger('lifecycle').warn(message),
): LeasedWorker {
  let starting: Promise<void> | null = null;
  return {
    start() {
      starting ??= task()
        .catch((err: unknown) => log(`startup task failed; the worker starts regardless: ${String(err)}`))
        .then(() => worker.start())
        .finally(() => {
          starting = null;
        });
    },
    async stop() {
      if (starting) await starting;
      await worker.stop();
    },
  };
}

/** A worker the lease loop drives, which something else may hold still for a while. */
export interface HoldableWorker extends LeasedWorker {
  /**
   * Run `work` with the worker stopped, and start it again afterwards if the
   * lease loop still wants it running. A hold waits for the commit in flight
   * to finish, as a stop does. Holds may overlap; the worker starts again
   * when the last one ends, whether `work` resolved or threw.
   */
  whileHeld<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * A worker that can be HELD STILL without the lease loop knowing.
 *
 * The lease loop decides whether this process is the one draining the commit
 * queue; it starts the worker when the lease is taken and stops it when the
 * lease is lost. Moving the deployment to another repository needs a second,
 * independent reason for the worker not to run: while working copies are
 * being set aside and cloned again, a queued commit must not be written into
 * a directory that is being renamed away, nor into the fresh clone of a
 * repository it was never meant for. Stopping the loop itself would release
 * the lease, and another process would take the queue over mid-move.
 *
 * So the two reasons are kept apart. `wanted` is the lease loop's word,
 * `holds` counts the moves in flight, and the worker runs exactly when it is
 * wanted and nothing holds it.
 *
 * A stop waits for the holds in flight as well as for the worker. Shutdown
 * awaits this stop (bounded by its own budget) before it ends the database
 * pool, and a move still setting copies aside and cloning needs that pool:
 * it is either finished, or known to have been cut.
 */
export function holdable(worker: LeasedWorker): HoldableWorker {
  let wanted = false;
  const inFlight = new Set<Promise<unknown>>();
  /**
   * ONE stop at a time, shared by everyone who asks. A worker's own stop is
   * idempotent by answering a second caller at once, while the first is
   * still waiting for the commit in flight; a second hold given that answer
   * would set a working copy aside under that commit.
   */
  let stopping: Promise<void> | null = null;
  const stopWorker = (): Promise<void> => {
    stopping ??= worker.stop().finally(() => {
      stopping = null;
    });
    return stopping;
  };
  return {
    start() {
      wanted = true;
      if (inFlight.size === 0) worker.start();
    },
    async stop() {
      wanted = false;
      await stopWorker();
      await Promise.allSettled([...inFlight]);
    },
    whileHeld<T>(work: () => Promise<T>): Promise<T> {
      const held = (async () => {
        await stopWorker();
        return work();
      })();
      inFlight.add(held);
      const ended = (): void => {
        inFlight.delete(held);
        if (inFlight.size === 0 && wanted) worker.start();
      };
      held.then(ended, ended);
      return held;
    },
  };
}

/** Published by a server-worker that needs every commit stopped: whoever holds the lease gives it up. */
export const COMMIT_LEASE_WANTED: SignalTopic<Record<string, never>> = { name: 'commit-lease-wanted' };

/** No commit could be held still: another process kept the commit-worker lease. The caller may try again. */
export class CommitsNotHeldError extends Error {
  /** Read by the HTTP error mapper: the caller may try again. */
  readonly status = 503;
  constructor(waitedMs: number) {
    super(
      `Could not stop the commit worker within ${Math.round(waitedMs / 1000)}s: another process is still writing ` +
        'queued commits and did not hand over. Nothing was changed; try again in a moment.',
    );
    this.name = 'CommitsNotHeldError';
  }
}

export interface CommitsHeldOptions {
  /** The commit worker of THIS process, which a hold stops. */
  worker: HoldableWorker;
  /** The lease loop of this process. A function: the loop is made after the things that hold. */
  lease: () => Pick<LeaseLoopHandle, 'held' | 'take' | 'yieldFor'>;
  signal: ISignal;
  /** How long to wait for the lease before refusing. Default 2 min: a commit in flight elsewhere finishes first. */
  waitMs?: number;
  /** How long the others leave the lease alone after each asking. Default 15s. */
  standBackMs?: number;
  /** How often the asking is repeated while waiting. Default 5s. */
  askEveryMs?: number;
  now?: () => number;
}

/**
 * Run a piece of work with NO commit being written, on any server-worker.
 *
 * Stopping this process's own commit worker (`HoldableWorker.whileHeld`) is
 * enough only when this process is the one draining. With several
 * server-workers it usually is not: the worker that holds the commit-worker
 * lease drains, and a move of the repository asked of another worker would
 * set working copies aside under that one's commits.
 *
 * So the worker that needs the stillness BECOMES the one that drains, with
 * its own commit worker held: it says so to the others, the holder finishes
 * the commit in flight, stops and releases the lease, the others leave the
 * lease alone for a while, and this worker takes it. From then on nobody
 * else may commit, by the same rule that keeps two processes from draining
 * at any other time, and this process does not because of the hold. When the
 * work is over the hold ends and this worker drains: it holds the lease.
 *
 * Nothing new can be left behind. A worker that dies in the middle loses the
 * lease with its database session, exactly as a draining worker does, and
 * another takes the queue over.
 *
 * A process that does not hear the others (one worker, state in memory) has
 * nobody to ask: its signal reaches only itself, and the wait below would be
 * for a lease that, on a redeploy, the outgoing container holds until it
 * exits. It is refused then rather than run under that container's commits.
 */
export function commitsHeldAcrossWorkers(opts: CommitsHeldOptions): <T>(work: () => Promise<T>) => Promise<T> {
  const waitMs = opts.waitMs ?? 120_000;
  const standBackMs = opts.standBackMs ?? 15_000;
  const askEveryMs = opts.askEveryMs ?? 5_000;
  const now = opts.now ?? Date.now;
  opts.signal.on(COMMIT_LEASE_WANTED, 'every-worker', (_payload, origin) => {
    if (origin.local) return;
    return opts.lease().yieldFor(standBackMs);
  });
  return (work) =>
    opts.worker.whileHeld(async () => {
      const lease = opts.lease();
      const startedAt = now();
      while (!lease.held) {
        const left = waitMs - (now() - startedAt);
        if (left <= 0) throw new CommitsNotHeldError(now() - startedAt);
        opts.signal.publish(COMMIT_LEASE_WANTED, {});
        await lease.take(Math.min(askEveryMs, left));
      }
      return work();
    });
}

/**
 * What one knowledge base's graph needs of itself to be STARTED: the boot
 * side effects that used to run inside `createCoreServer`, named so a host
 * can run them for a graph it builds on demand, and stop them again.
 */
export interface BootableCore {
  config: {
    workspacesRoot: string;
    /**
     * Which start of the deployment this server-worker belongs to: the same
     * for every worker the supervisor started, and for a worker it starts
     * again later. Absent in a deployment of one worker.
     */
    bootId?: string;
  };
  kbDirName: string;
  kbStartupRunner: Pick<KbStartupRunner, 'runAll' | 'retryUntilMaintained'>;
  /**
   * The version-control service, for the boot-time clearing of a rebase a
   * restart cut off (see `GitService.clearStaleRebase`). Optional: a host that
   * builds its own core object without one skips the clearing.
   */
  gitService?: Pick<GitService, 'clearStaleRebase'>;
  pluginJoinRequestJobs: Pick<PluginJoinRequestJobs, 'startSweeping'>;
  /**
   * The startup phase's retry, when the boot survived an unreachable remote
   * and is asking again on a timer; null otherwise. Set by {@link startCore},
   * stopped by {@link stopCore}.
   */
  startupRetry: { stop(): void } | null;
  /**
   * This server-worker's state services (see `core/worker-state.ts`): the
   * jobs the modules declared, started once the graph is up. Optional: a
   * harness's graph may have none, and then no job runs.
   */
  state?: { jobs: { start(): void } };
}

/**
 * Run the knowledge-base startup phase, ONCE per start of the deployment.
 *
 * The phase maintains the protected branches' checkouts, which every
 * server-worker shares. Several workers starting together would each run it
 * over the same folders, so the runner takes them in turn: the first runs
 * the phase and records what it came to for this start (its boot id); the
 * others, and a worker the supervisor starts again later, take that over. A
 * phase that FAILED is taken over too, so every worker of one start comes up
 * gated, or every one stops, without each dialing an unreachable host in
 * turn. How: `modules/workspace/startup/shared-startup-phase.ts`.
 *
 * A deployment of one worker has no boot id, and the phase simply runs at
 * every start, as it always did.
 */
function runStartupPhaseOncePerStart(core: BootableCore): Promise<void> {
  const bootId = core.config.bootId;
  return core.kbStartupRunner.runAll(bootId ? { bootId } : {});
}

/**
 * Bring a built graph up: the distribution's boot hook, the note about what
 * sits beside a checkout, the knowledge-base startup phase with its
 * unreachable-remote fallback, the deleted-branch sweep and the join-request
 * jobs. `createCoreServer` runs this for a single-tenant deployment; a host
 * serving several knowledge bases runs it when a tenant is activated.
 *
 * Throws to stop the boot on every failure but the ones the host answered
 * about the repository or the credentials (see `bootMaySurvive`) — the
 * container's restart policy is the retry — see `kb-startup-runner.ts`.
 */
export async function startCore<C extends BootableCore>(
  core: C,
  ext: { onBoot?(core: C): Promise<void> | void } = {},
): Promise<void> {
  // Overlay boot-time side effects (startup reconciles, periodic sweeps).
  await ext.onBoot?.(core);

  // What is already sitting beside a checkout, named once per boot and touched
  // by nothing. Outside the KB startup phase below on purpose: that phase is
  // gated on the branch model and the repository URL, and a deployment whose
  // setup never finished — or whose remote is down — is exactly one whose
  // strays would otherwise go unmentioned. A diagnostic never stops a boot, so
  // an unreadable workspaces root is logged and the boot carries on.
  try {
    await noteBesideCheckout(core.config.workspacesRoot, core.kbDirName);
  } catch (err) {
    // `printable`, because the message quotes a path off the disk (an ENOENT
    // or EACCES names the file it failed on) and a name carrying a control
    // character would forge a second line of the operator's log.
    startupLog.warn('could not look for content beside the checkouts:', {
      detail: printable(err instanceof Error ? err.message : String(err)),
    });
  }

  // A rebase a restart cut off blocks every later sync of its clone, so it is
  // cleared once per boot, before the startup phase pulls. Each clone on its
  // own: one that cannot be cleared is logged, and the boot carries on.
  if (core.gitService) {
    for (const cwd of await clonesUnder(core.config.workspacesRoot, core.kbDirName)) {
      await core.gitService.clearStaleRebase(cwd).catch((err: unknown) => {
        startupLog.warn('could not check the clone for a stale rebase:', {
          detail: printable(err instanceof Error ? err.message : String(err)),
        });
      });
    }
  }

  // The KB startup phase — AFTER the distribution's onBoot, because a FATAL
  // template finding raised there must stop the boot before anything seeds
  // from that template; the runner then brings every branch up to this build
  // before any route can serve KB content. Throws to stop the boot (the
  // container's restart policy is the retry) — see kb-startup-runner.ts.
  //
  // Runs in the booting process whether or not it holds the commit-worker
  // lease, so on a redeploy it overlaps the outgoing holder's commits for the
  // seconds it takes — the documented window at `holdCommitWorkerLease`. Of
  // several server-workers started together, one runs it.
  try {
    await runStartupPhaseOncePerStart(core);
  } catch (err) {
    // The failures a boot survives: the host ANSWERED about the repository or
    // the credentials, or could not be reached at all. None of them says
    // anything about the knowledge base — what we would write is not known to
    // be wrong — and every one of them is fixed somewhere else: the host comes
    // back, the repository is created, the token is granted access, a rotated
    // token is typed into the setup screen. Refusing to boot took away the
    // login and setup screens the fix is entered on, and on 2026-09-28 a
    // repository that had been replaced crash-looped a deployment for exactly
    // that reason. The deployment comes up GATED instead: the setup routes
    // read the runner's standing failure and keep the app shut, the setup
    // screen shows why, saving it retries, and the runner keeps trying on its
    // own. Every other failure still stops the boot, because it means the
    // template or a step would write something wrong. See `bootMaySurvive`.
    if (!bootMaySurvive(err)) throw err;
    startupLog.error('booting UNMAINTAINED and gated — the knowledge base could not be initialized:', {
      detail: err instanceof Error ? err.message : String(err),
    });
    // Kept on the graph so that stopping the graph stops the asking: a
    // retry that outlived its graph would clone into a workspaces folder
    // nobody serves any more.
    core.startupRetry = core.kbStartupRunner.retryUntilMaintained();
  }

  // (Closing the change requests whose branch has been deleted, and the
  // tidy-up after it, used to be kicked off here. They are a job the
  // version-control service declares now, run once across the deployment by
  // the jobs started at the end of this function: after the startup phase,
  // as before, and not awaited, as before.)

  // Recorded join requests that are still owed, resumed — now, and then on a
  // timer. SEQUENCED AFTER the startup phase for the same reason as the sweep
  // above: the work needs the default-branch clone the runner maintains and
  // the plugin catalog read from it, and a sweep that ran first would refuse
  // every row for a knowledge base that simply was not ready — telling people
  // their request could not be sent when nothing had gone wrong with it.
  //
  // ON A TIMER rather than at boot alone, because boot cannot cover the
  // redeploy: this process sweeps while the outgoing one still holds a
  // record, skips it (correctly — two servers must not do git on one branch),
  // and the outgoing process then exits mid-work. Nothing else would look at
  // that row again. The requester cannot prompt it either: a pending record
  // shows them the "Requested" card, not a button.
  //
  // Not awaited, and nothing to report here but the failure to read the table
  // at all: a first request from a person is a full clone, nothing else at
  // boot depends on it, and each row records its own outcome.
  core.pluginJoinRequestJobs.startSweeping();

  // The jobs the modules declared: from here on each runs on its timer, the
  // ones marked `once` only on the server-worker that holds the lease. Among
  // them the sweep of the workspaces' `tmp/` folders, the sweeps of uploads
  // and download links nobody used, and the closing of change requests whose
  // branch has gone, each of which used to be started on its own.
  core.state?.jobs.start();
}

/**
 * What one knowledge base's graph holds that must be let go of when it
 * stops: the pieces {@link stopCore} winds down, in the order it winds
 * them down. `createShutdown` takes the same, plus the listening server.
 */
export interface CoreStopDeps {
  /** The lease loop from {@link holdCommitWorkerLease}: its stop finishes the in-flight commit and releases the lease. */
  commitWorker: Pick<LeaseLoopHandle, 'stop'>;
  /**
   * The plugin join-request jobs, whose sweep must be wound down before the
   * pool goes. The timer is stopped first so nothing new is scheduled, then
   * the jobs already running are awaited (within the budget) so the pool is
   * not ended under a clone or a push that is still writing to it. Optional:
   * a caller that has not built them yet passes nothing.
   *
   * Named as `CoreServices` names it, because the graph IS what is passed
   * here (`stopCore(graph.core)`): under another name the slot stayed empty,
   * the sweep outlived every stopped graph, and a multi-tenant host gained
   * one more sweeper querying an ended pool, every minute, per eviction.
   */
  pluginJoinRequestJobs?: { stopSweeping(): void; drain(): Promise<void> };
  /**
   * The grep pattern matcher, whose worker threads are this graph's own: ended
   * here so a graph a tenant host evicts leaves no worker behind. Optional: a
   * caller that has not built one passes nothing.
   */
  patternMatcher?: { close(): Promise<void> };
  /**
   * The document extractor, whose worker threads are this graph's own for the
   * same reason: ended here, so no extraction worker outlives its graph.
   * Optional like the matcher.
   */
  documentExtractor?: { close(): Promise<void> };
  /**
   * The version-control service, for the tidy-up it runs after each sweep (closing
   * empty requests, removing leftover branches): detached from whatever
   * started it, so stopped and awaited here before the pool goes. Optional:
   * a caller that has not built one passes nothing.
   */
  versionControlService?: { stopTidying(): void; drainTidy(): Promise<void> };
  /** The startup phase's retry, if the boot left one asking — see {@link BootableCore.startupRetry}. */
  startupRetry?: { stop(): void } | null;
  /**
   * This server-worker's state services (see `core/worker-state.ts`). Its
   * jobs are stopped with the other timed work, before the commit worker;
   * the rest (the connection it hears the other workers on and holds its
   * locks through) after it, since a commit in flight runs under a lock.
   * Optional: a caller that has not built one passes nothing.
   */
  state?: { jobs: { stop(): Promise<void> }; stop(): Promise<void> };
  /** The database — its pool is ended last, once nothing above can still need it. */
  db: Pick<Database, '$client'>;
  /**
   * The scope this graph's secrets vault was registered under with the UTCP
   * variable loader (see `secrets-variable-loader.ts`); forgotten on stop so
   * a descriptor that outlives the graph resolves nothing. Optional: a
   * single-tenant process exits right after, and has nothing to forget.
   */
  secretsScope?: string;
  log?: (message: string) => void;
}

export interface ShutdownDeps extends CoreStopDeps {
  /** The listening server — stops accepting, lets requests in flight finish for a moment, then drops what is connected. */
  server: Pick<Server, 'close' | 'closeAllConnections'> & Partial<Pick<Server, 'closeIdleConnections'>>;
}

export interface ShutdownOptions {
  /**
   * Total time the sequence may take. Default 8s: Docker's `stop_grace_period`
   * is 10s and none of the compose files raise it, so past that the container
   * is killed anyway, and a sequence still running then has achieved nothing
   * a kill would not.
   */
  deadlineMs?: number;
  /**
   * How long requests already in flight are given to be answered before
   * every remaining connection is dropped. Default 1.5 s: long enough for a
   * call that was accepted a moment before the stop, short enough to leave
   * most of the deadline to the commit in flight. Out of `deadlineMs`, not
   * on top of it. Zero drops everything at once.
   */
  requestGraceMs?: number;
}

const DEFAULT_SHUTDOWN_DEADLINE_MS = 8_000;
const DEFAULT_REQUEST_GRACE_MS = 1_500;

/** Await `promise` for at most `ms`; on expiry log and move on rather than hang the exit. */
async function bounded(promise: Promise<unknown>, ms: number, label: string, log: (m: string) => void): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<'expired'>((resolve) => {
    timer = setTimeout(() => resolve('expired'), Math.max(0, ms));
  });
  try {
    const outcome = await Promise.race([promise.then(() => 'done' as const), expired]);
    if (outcome === 'expired') log(`${label} did not finish within ${ms}ms — continuing the shutdown`);
  } catch (err) {
    log(`${label} failed: ${String(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The shutdown sequence, as a function the process's signal handlers call.
 * Idempotent: a second signal awaits the sequence already running rather than
 * starting another.
 *
 * The order is the point:
 *
 *   1. Stop accepting, let the requests already in flight be answered (for
 *      `requestGraceMs`), and drop every connection still open after that.
 *      SSE streams end here;
 *      the browser's EventSource reconnects on its own, and the replacement
 *      process — whose replay buffer is empty — answers the reconnect with a
 *      resync, which is the behaviour the event bus already defines for it.
 *      No stream is told anything, because nothing it could be told would
 *      beat that.
 *   2. Stop the commit worker, which finishes the commit it is in the middle
 *      of, then release the lease so the replacement can take it. A commit
 *      that cannot finish inside the deadline is abandoned as `running` in the
 *      queue, and the startup reconcile of the next boot returns it to
 *      `pending` — the recovery the queue has always had for a process that
 *      died mid-commit, now the exception rather than the rule.
 *   3. End the pool.
 */
/**
 * Let go of everything a graph holds, in order, within `remaining()`.
 * The order is the point — see {@link createShutdown} for why each step
 * sits where it does.
 */
async function releaseCore(deps: CoreStopDeps, remaining: () => number, log: (m: string) => void): Promise<void> {
  // First, and BEFORE the commit worker is stopped. Stopping that worker
  // awaits an in-flight commit and can spend most of the remaining budget
  // doing it; a sweep tick firing inside that window reads the still-open
  // pool and starts fresh clone/commit/push work that the end of the
  // sequence then kills mid-git. Nothing new can be recorded once the
  // server is closed (or the tenant is no longer routed to), so this is the
  // earliest point the interval is dead weight. Synchronous and unfailing
  // — it just clears an interval — so it needs no budget of its own.
  deps.pluginJoinRequestJobs?.stopSweeping();
  // A startup phase still asking for an unreachable remote stops asking:
  // synchronous, and nothing after it must be able to clone into a
  // workspaces folder that is about to belong to nobody.
  deps.startupRetry?.stop();
  // The post-sweep tidy-up: no new round, and the one under way stops at its
  // next request or branch. Synchronous.
  deps.versionControlService?.stopTidying();
  // Clearing the interval stops future ticks; it does nothing to a job a
  // tick already started, which holds a claim it heartbeats through the
  // pool and is mid-clone or mid-push. Awaited here, in the budget: a job
  // that finishes releases or marks its row. One that cannot in time is
  // NOT cancelled — the bounded wait only stops waiting — and what becomes
  // of it depends on who is stopping: a process shutting down takes it
  // along; a tenant host evicting one graph ends the pool under it, which
  // cancels nothing already running — a clone or push in flight finishes
  // on its own — but its next heartbeat or database write fails, so from
  // there the job records nothing and stops. Either way its claim goes
  // stale and the next sweep — the next boot's, or a live graph's — picks
  // the row up and does the whole thing again, which is the recovery every
  // crash already gets (and why each step is written to be redone).
  if (deps.pluginJoinRequestJobs) {
    await bounded(deps.pluginJoinRequestJobs.drain(), remaining(), 'finishing the join-request jobs', log);
  }
  // The declared jobs (the sweeps of the workspaces' `tmp/` folders, of
  // uploads and of download links among them): none is scheduled again, and
  // each run in flight is told to stop (it removes nothing more) and waited
  // for, so the next graph over the same folders does not meet a sweep still
  // walking them. A run stuck inside one filesystem call can outlast the
  // wait; it still removes nothing once that call returns.
  if (deps.state) await bounded(deps.state.jobs.stop(), remaining(), 'stopping the jobs', log);
  // The tidy-up in flight fetches and deletes branches through the pool and
  // the default branch's checkout: awaited, so the next graph for this
  // tenant cannot find a branch deletion still running under it.
  if (deps.versionControlService) {
    await bounded(deps.versionControlService.drainTidy(), remaining(), 'finishing the branch tidy-up', log);
  }
  // Its ripgrep runs end with the graph; a search still running is answered busy or stopped.
  if (deps.patternMatcher) {
    await bounded(deps.patternMatcher.close(), remaining(), 'ending the running searches', log);
  }
  // Likewise: an extraction still running is answered busy, and nothing about its file is remembered.
  if (deps.documentExtractor) {
    await bounded(deps.documentExtractor.close(), remaining(), 'ending the extraction workers', log);
  }
  await bounded(deps.commitWorker.stop(), remaining(), 'stopping the commit worker', log);
  // After the commit worker, whose commit in flight holds a lock through it,
  // and before the pool, which it sends its last signals on.
  if (deps.state) await bounded(deps.state.stop(), remaining(), 'closing the state connection', log);
  if (deps.secretsScope !== undefined) unregisterBevelSecretsVariableLoader(deps.secretsScope);
  await bounded(closeDb(deps.db), remaining(), 'ending the database pool', log);
}

export interface StopCoreOptions {
  /** Total time the stop may take. Default: the shutdown's 8s. */
  deadlineMs?: number;
}

/**
 * Stop one knowledge base's graph without stopping the process: the
 * shutdown sequence minus closing the server. What a host runs when it
 * evicts a tenant, and what {@link createShutdown} runs after the server
 * has closed. Bounded like the shutdown, so a step that hangs cannot hold
 * the host's event loop hostage.
 */
export async function stopCore(core: CoreStopDeps, opts: StopCoreOptions = {}): Promise<void> {
  const log = core.log ?? ((message: string) => logger('lifecycle').info(message));
  const deadlineMs = opts.deadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS;
  const startedAt = Date.now();
  const remaining = () => Math.max(0, deadlineMs - (Date.now() - startedAt));
  await releaseCore(core, remaining, log);
  log(`graph stopped in ${Date.now() - startedAt}ms`);
}

export function createShutdown(
  deps: ShutdownDeps,
  opts: ShutdownOptions = {},
): (reason: string) => Promise<void> {
  const log = deps.log ?? ((message: string) => logger('lifecycle').info(message));
  const deadlineMs = opts.deadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS;
  let inFlight: Promise<void> | null = null;

  return (reason: string) => {
    inFlight ??= (async () => {
      const startedAt = Date.now();
      const remaining = () => Math.max(0, deadlineMs - (Date.now() - startedAt));
      log(`shutting down: ${reason}`);

      // Stop accepting; let what was already accepted be answered; then drop
      // what is left. A request this process took in the moment before it
      // was told to stop is somebody's call in flight: dropped at once, it
      // is a connection reset for a caller of a deployment that never went
      // down (one worker of several being replaced). So connections with
      // nothing in flight go now, the others get `requestGraceMs` to finish,
      // and only what is still open then (a browser's event stream, a
      // request that is slow) is dropped.
      const graceMs = Math.min(opts.requestGraceMs ?? DEFAULT_REQUEST_GRACE_MS, remaining());
      await bounded(
        new Promise<void>((resolve) => {
          // Set before `close` is called: a server with nothing open may
          // answer `close` at once, and the timer must be there to clear.
          const grace = graceMs > 0 ? setTimeout(() => deps.server.closeAllConnections(), graceMs) : undefined;
          deps.server.close(() => {
            clearTimeout(grace);
            resolve();
          });
          deps.server.closeIdleConnections?.();
          if (graceMs <= 0) deps.server.closeAllConnections();
        }),
        remaining(),
        'closing the server',
        log,
      );
      await releaseCore(deps, remaining, log);

      log(`shutdown complete in ${Date.now() - startedAt}ms`);
    })();
    return inFlight;
  };
}

/** Every `<workspace>/<kbDirName>` clone already on disk; none on a cold start. */
async function clonesUnder(workspacesRoot: string, kbDirName: string): Promise<string[]> {
  const workspaces = await fs.readdir(workspacesRoot, { withFileTypes: true }).catch(() => []);
  const clones = workspaces.filter((w) => w.isDirectory()).map((w) => path.join(workspacesRoot, w.name, kbDirName));
  const isClone = await Promise.all(clones.map((c) => fs.stat(path.join(c, '.git')).then(() => true, () => false)));
  return clones.filter((_, i) => isClone[i]);
}
