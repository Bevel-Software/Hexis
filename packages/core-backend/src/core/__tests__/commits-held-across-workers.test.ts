import { describe, it, expect } from 'vitest';
import {
  CommitsNotHeldError,
  commitsHeldAcrossWorkers,
  holdCommitWorkerLease,
  holdable,
  type LeasedWorker,
} from '../lifecycle.js';
import type { AdvisoryLease } from '../../modules/database/advisory-lock.js';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';

/**
 * STOPPING EVERY COMMIT, ON WHICHEVER SERVER-WORKER IT WOULD RUN.
 *
 * Moving the deployment to another repository sets working copies aside and
 * clones them again, and no queued commit may be written meanwhile. With one
 * process, stopping its own commit worker did that. With several, the worker
 * that is asked to move is usually not the one draining the queue, and
 * stopping its own (idle) commit worker stopped nothing.
 *
 * These run the real lease loop, the real hold and the real signal between
 * two workers; only the database lock (one holder at a time) and the commit
 * worker itself are stand-ins.
 */

/** The one lock in the database: at most one worker's lease holds it. */
function databaseLock() {
  let holder: string | null = null;
  const history: string[] = [];
  const leaseOf = (name: string): AdvisoryLease =>
    ({
      get held() {
        return holder === name;
      },
      onLost() {},
      async tryAcquire() {
        if (holder === name) return true;
        if (holder !== null) return false;
        holder = name;
        history.push(`${name} takes`);
        return true;
      },
      async release() {
        if (holder !== name) return;
        holder = null;
        history.push(`${name} releases`);
      },
    }) as unknown as AdvisoryLease;
  return { leaseOf, history, holder: () => holder };
}

/** A commit worker whose stop can be held open, as a commit in flight holds it. */
function commitWorker(name: string, log: string[]) {
  let running = false;
  let commitInFlight: Promise<void> | null = null;
  let finishCommit: (() => void) | null = null;
  const worker: LeasedWorker = {
    start() {
      running = true;
      log.push(`${name} drains`);
    },
    async stop() {
      if (!running) return;
      if (commitInFlight) await commitInFlight;
      running = false;
      log.push(`${name} stopped`);
    },
  };
  return {
    worker,
    running: () => running,
    /** A commit starts and does not end until the returned function is called. */
    beginCommit() {
      commitInFlight = new Promise<void>((resolve) => {
        finishCommit = resolve;
      });
      return () => {
        commitInFlight = null;
        finishCommit?.();
      };
    },
  };
}

const waitFor = async (what: () => boolean, ms = 2000): Promise<void> => {
  const startedAt = Date.now();
  while (!what()) {
    if (Date.now() - startedAt > ms) throw new Error('waited too long');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

function deployment(opts: { hearEachOther?: boolean; waitMs?: number } = {}) {
  const lock = databaseLock();
  const hub = new MemorySignalHub();
  const log: string[] = [];
  const make = (name: string) => {
    // A worker that does not hear the others has a hub of its own.
    const signal = (opts.hearEachOther === false ? new MemorySignalHub() : hub).join(name);
    const commits = commitWorker(name, log);
    const leased = holdable(commits.worker);
    const loop = holdCommitWorkerLease(lock.leaseOf(name), leased, {
      retryMs: 20,
      takeRetryMs: 5,
      log: () => undefined,
    });
    const whileCommitsHeld = commitsHeldAcrossWorkers({
      worker: leased,
      lease: () => loop,
      signal,
      waitMs: opts.waitMs ?? 2000,
      standBackMs: 200,
      askEveryMs: 50,
    });
    return { name, commits, loop, whileCommitsHeld };
  };
  return { lock, log, make };
}

describe('holding every commit still across server-workers', () => {
  it('the worker that asks takes the lease over, after the commit in flight elsewhere has finished', async () => {
    const d = deployment();
    const a = d.make('a');
    await waitFor(() => a.loop.held);
    const b = d.make('b');
    expect(a.commits.running()).toBe(true);

    // A commit is being written by the worker that drains.
    const finishCommit = a.commits.beginCommit();

    let working = false;
    let finishWork: () => void = () => undefined;
    const held = b.whileCommitsHeld(async () => {
      working = true;
      // What the move may rely on: nobody is draining, and nobody else can.
      expect(a.commits.running()).toBe(false);
      expect(b.commits.running()).toBe(false);
      expect(d.lock.holder()).toBe('b');
      await new Promise<void>((resolve) => {
        finishWork = resolve;
      });
      return 'moved';
    });

    // Not while that commit is still being written.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(working).toBe(false);
    expect(d.lock.holder()).toBe('a');

    finishCommit();
    await waitFor(() => working);
    expect(d.log).toEqual(['a drains', 'a stopped']);

    // For as long as the work takes, the lease stays where it is and nothing drains.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(d.lock.holder()).toBe('b');
    expect(a.commits.running()).toBe(false);
    expect(b.commits.running()).toBe(false);

    finishWork();
    await expect(held).resolves.toBe('moved');
    // Afterwards the worker that holds the lease drains: the one that asked.
    expect(b.commits.running()).toBe(true);
    expect(a.commits.running()).toBe(false);
    expect(d.lock.history).toEqual(['a takes', 'a releases', 'b takes']);

    await Promise.all([a.loop.stop(), b.loop.stop()]);
  });

  it('the worker that already drains just stops its own commit worker, and asks nobody', async () => {
    const d = deployment();
    const a = d.make('a');
    await waitFor(() => a.loop.held);
    const b = d.make('b');

    const answer = await a.whileCommitsHeld(async () => {
      expect(a.commits.running()).toBe(false);
      expect(d.lock.holder()).toBe('a');
      return 1;
    });
    expect(answer).toBe(1);
    expect(a.commits.running()).toBe(true);
    expect(d.lock.history).toEqual(['a takes']);

    await Promise.all([a.loop.stop(), b.loop.stop()]);
  });

  it('a third worker does not take the lease from under the one that asked', async () => {
    const d = deployment();
    const a = d.make('a');
    await waitFor(() => a.loop.held);
    const b = d.make('b');
    const c = d.make('c');

    await b.whileCommitsHeld(async () => {
      expect(d.lock.holder()).toBe('b');
    });
    expect(d.lock.history).toEqual(['a takes', 'a releases', 'b takes']);
    expect(c.commits.running()).toBe(false);

    await Promise.all([a.loop.stop(), b.loop.stop(), c.loop.stop()]);
  });

  it('work that throws ends the hold all the same, and the worker that asked drains', async () => {
    const d = deployment();
    const a = d.make('a');
    await waitFor(() => a.loop.held);
    const b = d.make('b');

    await expect(
      b.whileCommitsHeld(async () => {
        throw new Error('the clone failed');
      }),
    ).rejects.toThrow('the clone failed');
    expect(b.commits.running()).toBe(true);

    await Promise.all([a.loop.stop(), b.loop.stop()]);
  });

  it('is refused, with nothing done, when the process that drains never hands over', async () => {
    // The other process does not hear this one: an outgoing container on a
    // redeploy of a deployment whose state is in memory.
    const d = deployment({ hearEachOther: false, waitMs: 150 });
    const a = d.make('a');
    await waitFor(() => a.loop.held);
    const b = d.make('b');

    let ran = false;
    await expect(
      b.whileCommitsHeld(async () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(CommitsNotHeldError);
    expect(ran).toBe(false);
    expect(a.commits.running()).toBe(true);
    expect(d.lock.holder()).toBe('a');

    await Promise.all([a.loop.stop(), b.loop.stop()]);
  });
});
