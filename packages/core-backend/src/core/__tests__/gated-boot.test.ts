import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startCore, type BootableCore } from '../lifecycle.js';
import type { ISharedState } from '../../contracts/state/index.js';
import { MemorySharedState } from '../../state-memory/index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../shared/in-process-keyed-lock.js';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';
import { ClassifiedFailure, failureOf, gitFailure } from '../../shared/git-failure.js';
import { SharedStartupPhase, STARTUP_PHASE_STATE } from '../../modules/workspace/startup/shared-startup-phase.js';
import {
  KbRemoteUnreachableError,
  bootMaySurvive,
} from '../../modules/workspace/startup/kb-startup-runner.js';

/**
 * A boot over a knowledge-base repository the host will not serve.
 *
 * On 2026-09-28 a deployment's repository was deleted and replaced. The new
 * address saved and its connection test passed, but a working copy still
 * fetching through the OLD address answered "repository not found" inside a
 * startup step — which was not the one failure a boot survived, so the
 * container stopped, restarted, and stopped again, taking the setup screen
 * that would have fixed it with it.
 *
 * The rule now: whatever the host ANSWERED about the repository or the
 * credentials lets the boot come up GATED. Only a failure that says the
 * knowledge base itself would be written wrong still stops it.
 */

/** An empty workspaces root, so the beside-the-checkout note finds nothing to say. */
let workspacesRoot: string;

beforeEach(async () => {
  workspacesRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gated-boot-'));
});

afterEach(async () => {
  await fsp.rm(workspacesRoot, { recursive: true, force: true });
});

/** A core whose startup phase fails in a way the test picks. */
function bootable(runAll: () => Promise<void>) {
  const retries = { started: 0, jobsStarted: 0 };
  const core: BootableCore = {
    config: { workspacesRoot },
    kbDirName: 'knowledge-base',
    kbStartupRunner: {
      runAll,
      retryUntilMaintained: () => {
        retries.started += 1;
        return { stop() {} };
      },
    } as BootableCore['kbStartupRunner'],
    pluginJoinRequestJobs: { startSweeping() {} } as BootableCore['pluginJoinRequestJobs'],
    // The declared jobs: the sweeps and the start-up tidy among them.
    state: {
      jobs: {
        start() {
          retries.jobsStarted += 1;
        },
      },
    },
    startupRetry: null,
  };
  return { core, retries };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('startCore over a repository the host will not serve', () => {
  it('comes up gated on "repository not found" raised inside the phase — no restart loop', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { core, retries } = bootable(async () => {
      throw new ClassifiedFailure(
        'KB startup step "groups-to-plugins" failed: git fetch failed: repository not found',
        gitFailure('not-found'),
      );
    });

    // Resolves: the server boots. The setup routes keep it gated on the
    // runner's standing failure, and the admin can sign in and fix it.
    await expect(startCore(core)).resolves.toBeUndefined();
    // And it keeps asking on its own: a repository that is created, or a token
    // that is granted access to it, needs no settings change on this side.
    expect(retries.started).toBe(1);
    expect(core.startupRetry).not.toBeNull();
    // The jobs (the tmp sweep reads the workspaces root alone) still start on a gated boot.
    expect(retries.jobsStarted).toBe(1);
  });

  it('comes up gated when the host rejected the credentials', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { core } = bootable(async () => {
      throw new ClassifiedFailure('git push failed: Authentication failed', gitFailure('credentials-rejected'));
    });
    await expect(startCore(core)).resolves.toBeUndefined();
    // The same gated contract as the sibling above: the boot hands the retry
    // handle to the runner rather than leaving the deployment to a restart.
    // (Handle CREATION is what this pins — the stub counts
    // `retryUntilMaintained` calls, which cannot tell a handle being made from
    // a retry loop actually running; that semantics is
    // `kb-startup-runner.degraded.test.ts`'s.)
    expect(core.startupRetry).not.toBeNull();
  });

  it('still STOPS the boot when the failure is about what a step would write', async () => {
    const { core, retries } = bootable(async () => {
      throw new ClassifiedFailure(
        'KB startup step "template-files" failed: the template is missing roles.yaml',
        { kind: 'step-failed', cause: 'The startup step "template-files" failed.' },
      );
    });

    // Booting over this would scaffold something wrong into every branch.
    await expect(startCore(core)).rejects.toThrow(/template-files/);
    expect(retries.started).toBe(0);
    // And nothing was started on its way out.
    expect(retries.jobsStarted).toBe(0);
  });
});

describe('startCore with several server-workers', () => {
  /**
   * Workers of one deployment: their own graphs, over the lock, the store and
   * the signal they share. Each has the runner's own way of running the phase
   * (`SharedStartupPhase`, which is all of the runner that is about several
   * workers) around a phase the test supplies.
   */
  function deployment(runOnce: (worker: string) => Promise<void>) {
    const locks = new MemoryKeyedLock();
    const shared = new MemorySharedState();
    const hub = new MemorySignalHub();
    /**
     * `cutOff`: this worker's connection to the others is down. It shares the
     * lock and the store (the database is one) and hears nothing, on a hub of
     * its own, until that hub says announcements may have been missed.
     */
    const worker = (
      name: string,
      bootId: string | null = 'boot-1',
      more: {
        cutOff?: MemorySignalHub;
        now?: () => number;
        readsThrough?: (shared: ISharedState) => ISharedState;
        modeVersion?: () => number;
      } = {},
    ) => {
      const phase = new SharedStartupPhase({
        ...(more.modeVersion ? { modeVersion: more.modeVersion } : {}),
        state: { locks, shared: more.readsThrough?.(shared) ?? shared, signal: (more.cutOff ?? hub).join(name) },
        ...(bootId === null ? {} : { bootId }),
        ...(more.now ? { now: more.now } : {}),
        redact: (text) => text,
        classify: failureOf,
        survivable: bootMaySurvive,
      });
      const { core, retries } = bootable(() => Promise.resolve());
      const booting: BootableCore = {
        ...core,
        config: { workspacesRoot, ...(bootId === null ? {} : { bootId }) },
        kbStartupRunner: {
          ...core.kbStartupRunner,
          runAll: (opts = {}) => phase.run(() => runOnce(name), opts),
        } as BootableCore['kbStartupRunner'],
      };
      return { core: booting, phase, retries };
    };
    /** What the phase's record says now, read straight from the store the workers share. */
    const recorded = async (): Promise<string | undefined> =>
      (await shared.store<{ status: string }>({ name: 'startup-phase-state' }).get('knowledge-base'))?.status;
    return { worker, hub, recorded };
  }
  function twoWorkers(runOnce: (worker: string) => Promise<void>, bootId: string | null = 'boot-1') {
    const { worker } = deployment(runOnce);
    return { a: worker('a', bootId).core, b: worker('b', bootId).core, restarted: () => worker('a-again', bootId).core };
  }

  it('runs the startup phase once for the start: the first worker runs it, the others wait and skip it', async () => {
    const ran: string[] = [];
    let inside = 0;
    let most = 0;
    const { a, b, restarted } = twoWorkers(async (worker) => {
      inside += 1;
      most = Math.max(most, inside);
      await new Promise((r) => setTimeout(r, 30));
      ran.push(worker);
      inside -= 1;
    });
    await Promise.all([startCore(a), startCore(b)]);
    expect(ran).toHaveLength(1);
    expect(most).toBe(1);
    // A worker the supervisor starts again later belongs to the same start: nothing to do.
    await startCore(restarted());
    expect(ran).toHaveLength(1);
  });

  it('a new start of the deployment runs it again', async () => {
    const ran: string[] = [];
    const { worker } = deployment(async (name) => void ran.push(name));
    await startCore(worker('first-start', 'boot-1').core);
    await startCore(worker('second-start', 'boot-2').core);
    expect(ran).toEqual(['first-start', 'second-start']);
  });

  /**
   * Each worker dialing an unreachable host in turn made a start take as
   * many git timeouts as there are workers, and a rejected token was offered
   * to the host once per worker, which is how a token gets locked.
   */
  it('a phase that failed is not run again by the next worker of that start: it is gated on the same failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: string[] = [];
    const { worker } = deployment(async (name) => {
      ran.push(name);
      throw new ClassifiedFailure('git fetch failed: repository not found', gitFailure('not-found'));
    });
    const a = worker('a');
    const b = worker('b');
    await startCore(a.core);
    await startCore(b.core);
    expect(ran).toEqual(['a']);
    expect(a.core.startupRetry).not.toBeNull();
    expect(b.core.startupRetry).not.toBeNull();
    expect(b.phase.failure()).toBe('git fetch failed: repository not found');
    expect(b.phase.failureKind()).toEqual(gitFailure('not-found'));
  });

  it('a phase that failed in a way no boot survives stops every worker of that start, and is still run once', async () => {
    const ran: string[] = [];
    const { worker } = deployment(async (name) => {
      ran.push(name);
      throw new ClassifiedFailure('KB startup step "template-files" failed: the template is missing roles.yaml', {
        kind: 'step-failed',
        cause: 'The startup step "template-files" failed.',
      });
    });
    await expect(startCore(worker('a').core)).rejects.toThrow(/template-files/);
    await expect(startCore(worker('b').core)).rejects.toThrow(/template-files/);
    expect(ran).toEqual(['a']);
  });

  /**
   * The gap this closes: the admin's corrected token was saved through one
   * worker, whose run opened it, while the others stayed shut on the failure
   * each had met at boot.
   */
  it('a run that finishes clean on one worker clears the failure every other worker was gated on', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let reachable = false;
    const ran: string[] = [];
    const { worker, hub } = deployment(async (name) => {
      ran.push(name);
      if (!reachable) throw new ClassifiedFailure('git fetch failed: could not resolve host', gitFailure('unreachable'));
    });
    const a = worker('a');
    const b = worker('b');
    await startCore(a.core);
    await startCore(b.core);
    expect([a.phase.failure(), b.phase.failure()].every((f) => f !== null)).toBe(true);

    // The setup save, served by worker b: it runs the phase whatever the start's record says.
    reachable = true;
    await b.core.kbStartupRunner.runAll();
    await hub.settled();
    expect(b.phase.failure()).toBeNull();
    expect(a.phase.failure()).toBeNull();
    expect(a.phase.failureKind()).toBeNull();
    expect(ran).toEqual(['a', 'b']);
  });

  it('and a run that fails on one worker gates the others, which were open', async () => {
    let healthy = true;
    const { worker, hub } = deployment(async () => {
      if (!healthy) throw new ClassifiedFailure('git push failed: Authentication failed', gitFailure('credentials-rejected'));
    });
    const a = worker('a');
    const b = worker('b');
    await startCore(a.core);
    await startCore(b.core);
    expect(b.phase.failure()).toBeNull();

    // A save that moves the repository, served by worker a, and the new token is refused.
    healthy = false;
    await expect(a.core.kbStartupRunner.runAll()).rejects.toThrow(/Authentication failed/);
    await hub.settled();
    expect(b.phase.failure()).toBe('git push failed: Authentication failed');
    expect(b.phase.failureKind()).toEqual(gitFailure('credentials-rejected'));
  });

  it('while one worker runs the phase, the others know it is being run, and stop knowing when it ends', async () => {
    let finish: () => void = () => undefined;
    const { worker, hub } = deployment(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const a = worker('a');
    const b = worker('b');
    const running = a.core.kbStartupRunner.runAll();
    await vi.waitFor(() => expect(b.phase.runningElsewhere()).toBe(true));
    // Not said of the worker that runs it: it knows by its own run.
    expect(a.phase.runningElsewhere()).toBe(false);
    finish();
    await running;
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  /**
   * Every gated worker retries on its own timer. Two that come round together
   * must not both run the phase: the second waited for the first, and what
   * the first came to is its answer.
   */
  it('a retry that waited behind a run that finished clean does not run the phase again', async () => {
    const ran: string[] = [];
    const { worker } = deployment(async (name) => {
      ran.push(name);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const a = worker('a', null);
    const b = worker('b', null);
    await Promise.all([
      a.core.kbStartupRunner.runAll({ adoptRecent: true }),
      b.core.kbStartupRunner.runAll({ adoptRecent: true }),
    ]);
    expect(ran).toHaveLength(1);
    // A save is not a retry: it asks for a run with what was just saved, and gets one.
    await b.core.kbStartupRunner.runAll();
    expect(ran).toHaveLength(2);
  });

  /**
   * The supervisor starts a dead worker again, hours into a start. The last
   * run of the phase may then be a setup save's, not the boot's: it counts
   * for this start all the same. Running the phase again here would be
   * maintenance over a deployment the other workers are serving.
   */
  it('a worker started again after a setup save of the same start does not run the phase', async () => {
    const ran: string[] = [];
    const { worker } = deployment(async (name) => void ran.push(name));
    const a = worker('a');
    const b = worker('b');
    await startCore(a.core);
    await startCore(b.core);
    // A save, served by b, runs the phase with what was just saved.
    await b.core.kbStartupRunner.runAll();
    expect(ran).toEqual(['a', 'b']);

    await startCore(worker('a-started-again').core);
    expect(ran).toEqual(['a', 'b']);
    // The next start of the deployment runs it, as every start does.
    await startCore(worker('a-next-start', 'boot-2').core);
    expect(ran).toEqual(['a', 'b', 'a-next-start']);
  });

  it('a worker that missed the announcements reads what the last run came to', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let reachable = false;
    const { worker, hub } = deployment(async () => {
      if (!reachable) throw new ClassifiedFailure('git fetch failed: could not resolve host', gitFailure('unreachable'));
    });
    // b's connection to the others is down from the start.
    const bsOwn = new MemorySignalHub();
    const a = worker('a');
    const b = worker('b', 'boot-1', { cutOff: bsOwn });
    await startCore(a.core);
    await startCore(b.core);
    reachable = true;
    await a.core.kbStartupRunner.runAll();
    await hub.settled();
    await bsOwn.settled();
    // a is open; b heard nothing and still stands on the failure.
    expect(a.phase.failure()).toBeNull();
    expect(b.phase.failure()).not.toBeNull();
    // Its connection is back: it asks what it missed.
    bsOwn.gapAll();
    await vi.waitFor(() => expect(b.phase.failure()).toBeNull());
  });

  /**
   * A worker whose connection drops in the middle of its OWN run reads the
   * record back when it returns, and the record says `running`: its own. Taken
   * for a run elsewhere, nothing would ever end it (a run's result is
   * announced to the others, not to the worker that ran it), and that worker
   * would stay shut after a run that succeeded.
   */
  it('a worker that reads its own record back in the middle of its run does not take it for a run elsewhere', async () => {
    let finish: () => void = () => undefined;
    const { worker, hub } = deployment(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const a = worker('a');
    const b = worker('b');
    const running = a.core.kbStartupRunner.runAll();
    await vi.waitFor(() => expect(b.phase.runningElsewhere()).toBe(true));
    hub.gapAll();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(a.phase.runningElsewhere()).toBe(false);
    finish();
    await running;
    expect(a.phase.runningElsewhere()).toBe(false);
    await vi.waitFor(() => expect(b.phase.runningElsewhere()).toBe(false));
  });

  /**
   * A worker that may have missed announcements reads the record, and the
   * read takes a moment. A run that ends during that moment is told, and the
   * read then comes back saying `running`, which was true when it was made.
   * Left at that, the worker would be shut with nothing to open it. The
   * telling that arrived during the read makes it read once more.
   */
  it('a record read while a run ended is read once more, so the worker is not left shut', async () => {
    let finish: () => void = () => undefined;
    const { worker, hub } = deployment(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    // b's reads of the record are answered when the test says so, with what they found when they were made.
    let answer: (() => void) | undefined;
    let held = false;
    const slowReads = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'get' || !held) return (value as (...args: unknown[]) => unknown).bind(target);
            return async (key: string) => {
              const found = await target.get(key);
              await new Promise<void>((resolve) => {
                answer = resolve;
              });
              return found;
            };
          },
        });
      },
    });
    const a = worker('a');
    const b = worker('b', 'boot-1', { readsThrough: slowReads });
    const running = a.core.kbStartupRunner.runAll();
    await vi.waitFor(() => expect(b.phase.runningElsewhere()).toBe(true));
    // b asks what it missed; the read finds `running` and is not answered yet.
    held = true;
    hub.gapAll();
    // The read was made and is waiting: without that, this would prove nothing.
    await vi.waitFor(() => expect(answer).toBeDefined());
    held = false;
    // The run ends, and b is told while its read is still out.
    finish();
    await running;
    // Now the old read is answered: `running`. And then the record is read again.
    answer!();
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  /**
   * The same when the telling arrives late, twice or out of turn: it carries
   * nothing, so the worst it does is start a read of the record as it is.
   */
  it('a telling that arrives late or again starts a read of the record as it is, and cannot shut a worker on a run that is over', async () => {
    const { worker, hub } = deployment(() => Promise.resolve());
    // b's reads of the record are counted, with what each found.
    const found: Array<string | undefined> = [];
    const countedReads = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'get') return (value as (...args: unknown[]) => unknown).bind(target);
            return async (key: string) => {
              const record = (await target.get(key)) as { status?: string } | undefined;
              found.push(record?.status);
              return record;
            };
          },
        });
      },
    });
    const a = worker('a');
    // b hears nothing of the run itself: only the late tellings below reach it.
    const bsOwn = new MemorySignalHub();
    const b = worker('b', 'boot-1', { cutOff: bsOwn, readsThrough: countedReads });
    await a.core.kbStartupRunner.runAll();
    await hub.settled();
    await bsOwn.settled();
    expect(found).toEqual([]);
    // What was told when the run STARTED, arriving now, long after it ended; and again.
    const late = bsOwn.join('late');
    late.publish(STARTUP_PHASE_STATE, null);
    await bsOwn.settled();
    late.publish(STARTUP_PHASE_STATE, null);
    await bsOwn.settled();
    // Each started a read, and each read found the run finished: nothing in
    // the telling could say "running", because the telling says nothing.
    expect(found).toEqual(['ok', 'ok']);
    expect(b.phase.runningElsewhere()).toBe(false);
    expect(b.phase.failure()).toBeNull();
  });

  /**
   * A read of the record that began before this worker's own run ended may
   * be answered after it, with what the phase stood at then (another
   * worker's failure). The run's end is told to the others and not to
   * itself, so nothing else would make this worker read its own record: it
   * reads it itself, after the late one, and ends on what the phase stands
   * at now.
   */
  it('a failure read before this worker\'s own run, and answered after it, does not outlast the run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    let answer: (() => void) | undefined;
    let hold = false;
    let ranClean = false;
    const { worker, hub, recorded } = deployment(async () => {
      if (fail) throw new ClassifiedFailure('git fetch failed: could not resolve host', gitFailure('unreachable'));
      ranClean = true;
    });
    const slowReads = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'get' || !hold) return (value as (...args: unknown[]) => unknown).bind(target);
            return async (key: string) => {
              const record = await target.get(key);
              hold = false;
              await new Promise<void>((resolve) => (answer = resolve));
              return record;
            };
          },
        });
      },
    });
    const a = worker('a', null);
    const b = worker('b', null, { readsThrough: slowReads });
    // a's run fails; b starts reading that record, and the read is held.
    hold = true;
    await a.core.kbStartupRunner.runAll().catch(() => undefined);
    await vi.waitFor(() => expect(answer).toBeDefined());
    // b runs the phase itself, and it finishes clean.
    fail = false;
    const own = b.core.kbStartupRunner.runAll();
    // Until b's phase has run clean: the read that is still out is then a
    // read from before the end of b's run. (The end is recorded through the
    // same one queue as the reads, so it waits behind that read.)
    await vi.waitFor(() => expect(ranClean).toBe(true));
    // The old read is answered now: a's failure.
    answer!();
    await own;
    await hub.settled();
    expect(b.phase.failure()).toBeNull();
    expect(await recorded()).toBe('ok');
  });

  /**
   * A run that ended while the database could not take its record would
   * leave the record at `running`: every other worker shut on a run that is
   * over, with nothing to open them, and the worker that ran it told that a
   * run which finished had failed. The end is owed until it is recorded.
   */
  it('a run whose end could not be recorded still finished, and its end is recorded by the catch-up, which opens the others', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let down = false;
    const { worker, hub, recorded } = deployment(async () => {
      // The database goes away while the phase runs.
      down = true;
    });
    const failingUpdates = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const store = shared.store(declaration);
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'update') return (value as (...args: unknown[]) => unknown).bind(target);
            return async (...args: unknown[]) => {
              if (down) throw new Error('connection refused');
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
      },
    });
    const a = worker('a', null, { readsThrough: failingUpdates });
    const b = worker('b', null);
    // The run finishes clean, and says so to its caller, though the record could not be written.
    await expect(a.core.kbStartupRunner.runAll()).resolves.toBeUndefined();
    expect(a.phase.failure()).toBeNull();
    await hub.settled();
    expect(await recorded()).toBe('running');
    expect(b.phase.runningElsewhere()).toBe(true);
    // The database is back, and the catch-up comes round.
    down = false;
    hub.retryFollowed();
    await hub.settled();
    expect(await recorded()).toBe('ok');
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  /**
   * An end belongs to one run. The same worker may run the phase again while
   * the end of its earlier run is still owed, and a retry of that end may be
   * on its way when the new run has already said it is running. Written
   * over it, the retry would tell every other worker that a run still under
   * way is over.
   */
  it('the owed end of an earlier run is not written over a later run of the same worker', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let down = false;
    let hold: (() => void) | null = null;
    let second = false;
    const { worker, hub, recorded } = deployment(async () => {
      if (!second) {
        // The first run: the database goes away while it runs, so its end stays owed.
        down = true;
        return;
      }
      // The second run stays under way until the test lets it end.
      await new Promise<void>((resolve) => (hold = resolve));
    });
    // The retry of the owed end is held just before its write, and let go when the test says so.
    let retrying: (() => void) | undefined;
    let holdRetry = false;
    const store = (shared: ISharedState): ISharedState => ({
      counter: (declaration) => shared.counter(declaration),
      sweepExpired: () => shared.sweepExpired(),
      store: (declaration) => {
        const real = shared.store(declaration);
        return new Proxy(real, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'update') return (value as (...args: unknown[]) => unknown).bind(target);
            return async (...args: unknown[]) => {
              if (down) throw new Error('connection refused');
              if (holdRetry) {
                holdRetry = false;
                await new Promise<void>((resolve) => (retrying = resolve));
              }
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
      },
    });
    const a = worker('a', null, { readsThrough: store });
    const b = worker('b', null);
    await a.core.kbStartupRunner.runAll();
    await hub.settled();
    expect(await recorded()).toBe('running');
    // The database is back. The catch-up starts writing the first run's end, and is held there.
    down = false;
    holdRetry = true;
    hub.retryFollowed();
    await vi.waitFor(() => expect(retrying).toBeDefined());
    // Meanwhile the same worker runs the phase again, and that run is under way.
    second = true;
    const again = a.core.kbStartupRunner.runAll();
    await vi.waitFor(() => expect(hold).not.toBeNull());
    // Now the held retry of the FIRST run's end goes through.
    retrying!();
    await hub.settled();
    // It did not say the second run is over.
    expect(await recorded()).toBe('running');
    expect(b.phase.runningElsewhere()).toBe(true);
    hold!();
    await again;
    await hub.settled();
    expect(await recorded()).toBe('ok');
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  /** A token the host rejected is offered once, not once per worker that was waiting to retry. */
  it('a retry that waited behind a run that has just failed takes that failure over and does not run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: string[] = [];
    const { worker } = deployment(async (name) => {
      ran.push(name);
      await new Promise((resolve) => setTimeout(resolve, 30));
      throw new ClassifiedFailure('git push failed: Authentication failed', gitFailure('credentials-rejected'));
    });
    const a = worker('a', null);
    const b = worker('b', null);
    const both = await Promise.allSettled([
      a.core.kbStartupRunner.runAll({ adoptRecent: true }),
      b.core.kbStartupRunner.runAll({ adoptRecent: true }),
    ]);
    expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(ran).toHaveLength(1);
    expect(b.phase.failureKind()).toEqual(gitFailure('credentials-rejected'));
    expect(a.phase.failureKind()).toEqual(gitFailure('credentials-rejected'));
  });

  /**
   * A worker that takes a repository mode another one put in effect is shut
   * in the same turn, before the run that follows says it has started, and
   * until THAT run has spoken: the one stamped with the mode's number.
   */
  it('a worker that expects the run for a mode put in effect elsewhere is shut at once, until that run has ended', async () => {
    let finish: () => void = () => undefined;
    let modeOfA = 1;
    const { worker, hub } = deployment(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const a = worker('a', 'boot-1', { modeVersion: () => modeOfA });
    const b = worker('b');
    // The mode's second putting-in-effect, on a; b has taken it.
    modeOfA = 2;
    b.phase.expectRunFor(2);
    expect(b.phase.runningElsewhere()).toBe(true);
    const running = a.core.kbStartupRunner.runAll();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(b.phase.runningElsewhere()).toBe(true);
    finish();
    await running;
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  /**
   * The record there is when a worker starts expecting may be of the run
   * BEFORE the mode was put in effect, finished or still under way. Taken for
   * the run expected, it would open the worker onto the new repository before
   * the run that prepares its working copies has begun.
   */
  it('a finished run for an earlier mode does not end the wait; nor does one still under way, when it ends', async () => {
    let finish: (() => void) | null = null;
    let hold = false;
    let modeOfA = 1;
    const { worker, hub } = deployment(() =>
      hold ? new Promise<void>((resolve) => (finish = resolve)) : Promise.resolve(),
    );
    const a = worker('a', 'boot-1', { modeVersion: () => modeOfA });
    const b = worker('b');
    // A run for the first putting-in-effect, finished.
    await a.core.kbStartupRunner.runAll();
    await hub.settled();
    // The second is put in effect; b takes it and expects its run. The record is still the old run's.
    b.phase.expectRunFor(2);
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(true);
    // Another run for the FIRST (a retry that was already waiting), under way and then over: still shut.
    hold = true;
    const earlier = a.core.kbStartupRunner.runAll();
    await vi.waitFor(() => expect(finish).not.toBeNull());
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(true);
    finish!();
    await earlier;
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(true);
    // The run for the second: over, and the worker opens.
    hold = false;
    modeOfA = 2;
    await a.core.kbStartupRunner.runAll();
    await hub.settled();
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  /** The run expected may have ended before this worker knew to expect it: the record is read, and says so. */
  it('a run for the expected mode that is already over opens the worker as soon as its record is read', async () => {
    const { worker, hub } = deployment(() => Promise.resolve());
    const a = worker('a', 'boot-1', { modeVersion: () => 2 });
    // b hears nothing of a's run.
    const b = worker('b', 'boot-1', { cutOff: new MemorySignalHub() });
    await a.core.kbStartupRunner.runAll();
    await hub.settled();
    b.phase.expectRunFor(2);
    await vi.waitFor(() => expect(b.phase.runningElsewhere()).toBe(false));
  });

  /**
   * The worker that was expecting a run from another may end up running the
   * phase itself (the other died; a retry here got the lock). Its own run is
   * told to the others and not to itself, so it must not go on waiting for
   * a run that it has just done.
   */
  it('a worker that runs the phase itself stops expecting the run from another', async () => {
    let now = 1_000_000;
    const { worker } = deployment(() => Promise.resolve());
    const b = worker('b', 'boot-1', { now: () => now, modeVersion: () => 2 });
    b.phase.expectRunFor(2);
    expect(b.phase.runningElsewhere()).toBe(true);
    await b.core.kbStartupRunner.runAll();
    expect(b.phase.runningElsewhere()).toBe(false);
    now += 1;
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  it('and is not kept shut by a run that never comes', () => {
    let now = 1_000_000;
    const { worker } = deployment(async () => undefined);
    const b = worker('b', 'boot-1', { now: () => now });
    b.phase.expectRunFor(2);
    expect(b.phase.runningElsewhere()).toBe(true);
    now += 29_000;
    expect(b.phase.runningElsewhere()).toBe(true);
    now += 2_000;
    expect(b.phase.runningElsewhere()).toBe(false);
  });

  it('without a boot id (a deployment of one worker) the phase runs at every start, as it always did', async () => {
    const ran: string[] = [];
    const { a, b } = twoWorkers(async (worker) => void ran.push(worker), null);
    await startCore(a);
    await startCore(b);
    expect(ran).toEqual(['a', 'b']);
  });
});

describe('bootMaySurvive', () => {
  it('says yes to the remote being out of reach, whatever raised it', () => {
    expect(bootMaySurvive(new KbRemoteUnreachableError('could not be reached'))).toBe(true);
    expect(bootMaySurvive(new ClassifiedFailure('x', gitFailure('unreachable')))).toBe(true);
  });

  it('says yes to what the host answered about the repository or the credentials', () => {
    for (const kind of ['not-found', 'credentials-rejected', 'write-refused'] as const) {
      expect({ kind, survives: bootMaySurvive(new ClassifiedFailure('x', gitFailure(kind))) }).toEqual({
        kind,
        survives: true,
      });
    }
  });

  it('says no to everything else — those say the knowledge base would be written wrong', () => {
    expect(bootMaySurvive(new ClassifiedFailure('x', gitFailure('push-refused-by-policy')))).toBe(false);
    expect(bootMaySurvive(new ClassifiedFailure('x', gitFailure('unknown')))).toBe(false);
    expect(bootMaySurvive(new Error('a step threw'))).toBe(false);
  });
});
