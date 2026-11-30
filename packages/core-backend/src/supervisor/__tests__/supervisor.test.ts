import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  envWithFile,
  runSupervisor,
  schedulingPolicyFromEnv,
  workerSizingFromEnv,
  workersFromEnv,
  type ClusterLike,
  type WorkerLike,
} from '../index.js';

/** A stand-in for `node:cluster`: workers are records, and the test decides when one listens or exits. */
class FakeCluster implements ClusterLike {
  readonly forked: Array<FakeWorker> = [];
  private exitListeners: Array<(worker: WorkerLike, code: number | null, signal: string | null) => void> = [];
  private listeningListeners: Array<(worker: WorkerLike) => void> = [];

  fork(env?: NodeJS.ProcessEnv): WorkerLike {
    const worker = new FakeWorker(this.forked.length + 1, env ?? {}, (w, code, signal) => {
      for (const listener of this.exitListeners) listener(w, code, signal);
    });
    this.forked.push(worker);
    return worker;
  }

  on(event: 'exit' | 'listening', listener: never): unknown {
    if (event === 'exit') this.exitListeners.push(listener);
    else this.listeningListeners.push(listener);
    return this;
  }

  listen(worker: FakeWorker): void {
    for (const listener of this.listeningListeners) listener(worker);
  }

  alive(): FakeWorker[] {
    return this.forked.filter((w) => !w.isDead());
  }
}

class FakeWorker implements WorkerLike {
  private dead = false;
  readonly signals: string[] = [];
  /** A worker that ignores SIGTERM, for the kill-after-grace case. */
  stubborn = false;
  readonly process: WorkerLike['process'];

  constructor(
    readonly id: number,
    readonly env: NodeJS.ProcessEnv,
    private readonly exited: (worker: WorkerLike, code: number | null, signal: string | null) => void,
  ) {
    this.process = {
      pid: 1000 + id,
      kill: (signal = 'SIGTERM') => {
        this.signals.push(signal);
        if (signal === 'SIGKILL' || !this.stubborn) this.exit(0, signal);
        return true;
      },
    };
  }

  isDead(): boolean {
    return this.dead;
  }

  exit(code: number | null, signal: string | null = null): void {
    if (this.dead) return;
    this.dead = true;
    this.exited(this, code, signal);
  }
}

/** A process the test signals by hand, and whose exit is recorded. */
function fakeProcess() {
  const handlers = new Map<string, () => void>();
  const exits: number[] = [];
  return {
    on: (event: string, handler: () => void) => void handlers.set(event, handler),
    exit: (code: number) => void exits.push(code),
    signal: (name: string) => handlers.get(name)?.(),
    exits,
  };
}

/** A clock and timers the test advances. */
function fakeTime() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id: unknown) => void timers.delete(id as number),
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}

const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

function supervise(workers: number, more: Partial<Parameters<typeof runSupervisor>[0]> = {}) {
  const cluster = new FakeCluster();
  const proc = fakeProcess();
  const time = fakeTime();
  runSupervisor({
    workers,
    cluster,
    process: proc as never,
    log: quietLog,
    now: time.now,
    setTimeout: time.setTimeout,
    clearTimeout: time.clearTimeout,
    ...more,
  });
  return { cluster, proc, time };
}

describe('the supervisor', () => {
  it('starts every worker with its slot, the worker count and one boot id for all of them', () => {
    const { cluster } = supervise(3);
    expect(cluster.forked.map((w) => w.env.SERVER_WORKER_SLOT)).toEqual(['1', '2', '3']);
    expect(new Set(cluster.forked.map((w) => w.env.SERVER_WORKERS))).toEqual(new Set(['3']));
    const bootIds = new Set(cluster.forked.map((w) => w.env.SERVER_BOOT_ID));
    expect(bootIds.size).toBe(1);
    expect([...bootIds][0]).toMatch(/^[0-9a-f]{16}$/);
  });

  it('starts another worker in the slot of one that dies, with the same boot id', () => {
    const { cluster, time } = supervise(2);
    for (const worker of cluster.forked) cluster.listen(worker);
    time.advance(60_000);
    cluster.forked[0]!.exit(1);
    time.advance(1_000);
    expect(cluster.forked).toHaveLength(3);
    const replacement = cluster.forked[2]!;
    expect(replacement.env.SERVER_WORKER_SLOT).toBe('1');
    expect(replacement.env.SERVER_BOOT_ID).toBe(cluster.forked[0]!.env.SERVER_BOOT_ID);
    // The other worker was left alone, and nothing more was started.
    expect(cluster.forked[1]!.isDead()).toBe(false);
    cluster.listen(replacement);
    time.advance(60_000);
    expect(cluster.forked).toHaveLength(3);
  });

  it('gives up, stops the others and exits non-zero when workers keep failing to start', async () => {
    const { cluster, proc, time } = supervise(2, { maxFailedStarts: 3 });
    cluster.listen(cluster.forked[1]!);
    // Worker 1 dies at start, again and again; worker 2 is fine but has just started too.
    for (let attempt = 0; attempt < 3; attempt++) {
      const failing = cluster.forked.filter((w) => w.env.SERVER_WORKER_SLOT === '1').at(-1)!;
      failing.exit(1);
      // Long enough for the next attempt to be started, short enough that it has not lived long.
      time.advance(5_000);
    }
    expect(proc.exits).toEqual([1]);
    expect(cluster.alive()).toEqual([]);
  });

  /**
   * Listening is not a good start yet. A worker that opens its port and dies
   * a moment later (a fault in the first request, in a job's first run) is
   * the same crash loop as one that dies before listening, and the supervisor
   * must give up on it the same way.
   */
  it('counts a worker that listened and died at once as a failed start', () => {
    const { cluster, proc, time } = supervise(1, { maxFailedStarts: 2 });
    cluster.forked[0]!.exit(1);
    time.advance(2_000);
    cluster.listen(cluster.forked[1]!);
    cluster.forked[1]!.exit(1);
    time.advance(2_000);
    expect(proc.exits).toEqual([1]);
  });

  it('a worker that lived long enough resets the count of failed starts', () => {
    const { cluster, proc, time } = supervise(1, { maxFailedStarts: 2, minUptimeMs: 30_000 });
    cluster.forked[0]!.exit(1);
    time.advance(2_000);
    cluster.listen(cluster.forked[1]!);
    time.advance(60_000);
    cluster.forked[1]!.exit(1);
    time.advance(2_000);
    cluster.forked[2]!.exit(1);
    time.advance(5_000);
    // One failed start since the long life, not two: still trying.
    expect(proc.exits).toEqual([]);
    expect(cluster.forked).toHaveLength(4);
  });

  /**
   * A worker replaced in a rolling restart is told to stop and is no longer
   * the worker of its slot. If it does not stop, a stop of the deployment has
   * to reach it all the same: left out, it outlived the supervisor.
   */
  it('a stop also reaches a replaced worker that has not gone yet, and kills it when the grace runs out', async () => {
    const { cluster, proc, time } = supervise(1, { shutdownGraceMs: 5_000 });
    const old = cluster.forked[0] as FakeWorker;
    old.stubborn = true;
    cluster.listen(old);
    proc.signal('SIGHUP');
    cluster.listen(cluster.forked[1]!);
    await Promise.resolve();
    await Promise.resolve();
    expect(old.signals).toEqual(['SIGTERM']);
    expect(old.isDead()).toBe(false);

    proc.signal('SIGTERM');
    time.advance(4_000);
    // The replacement has gone; the supervisor waits for the old one.
    expect(proc.exits).toEqual([]);
    time.advance(2_000);
    expect(old.signals).toEqual(['SIGTERM', 'SIGTERM', 'SIGKILL']);
    expect(proc.exits).toEqual([0]);
    expect(cluster.alive()).toEqual([]);
  });

  it('on SIGTERM tells every worker to stop, starts none again, and exits zero once they have gone', async () => {
    const { cluster, proc, time } = supervise(3);
    for (const worker of cluster.forked) cluster.listen(worker);
    proc.signal('SIGTERM');
    expect(cluster.forked.map((w) => w.signals)).toEqual([['SIGTERM'], ['SIGTERM'], ['SIGTERM']]);
    time.advance(100);
    expect(proc.exits).toEqual([0]);
    time.advance(60_000);
    expect(cluster.forked).toHaveLength(3);
  });

  it('kills a worker that has not stopped when the grace runs out', () => {
    const { cluster, proc, time } = supervise(2, { shutdownGraceMs: 5_000 });
    cluster.forked[0]!.stubborn = true;
    proc.signal('SIGINT');
    time.advance(4_000);
    expect(proc.exits).toEqual([]);
    time.advance(2_000);
    expect(cluster.forked[0]!.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(proc.exits).toEqual([0]);
  });

  it('on SIGHUP replaces the workers one at a time, each replacement listening before the old one is stopped', async () => {
    const { cluster, proc } = supervise(2);
    const [first, second] = cluster.forked as [FakeWorker, FakeWorker];
    cluster.listen(first);
    cluster.listen(second);
    proc.signal('SIGHUP');
    // Slot 1's replacement is started; nothing is stopped until it listens.
    expect(cluster.forked).toHaveLength(3);
    expect(first.isDead()).toBe(false);
    cluster.listen(cluster.forked[2]!);
    await Promise.resolve();
    await Promise.resolve();
    expect(first.signals).toEqual(['SIGTERM']);
    expect(second.isDead()).toBe(false);
    // Then slot 2.
    expect(cluster.forked).toHaveLength(4);
    expect(cluster.forked[3]!.env.SERVER_WORKER_SLOT).toBe('2');
    cluster.listen(cluster.forked[3]!);
    await Promise.resolve();
    await Promise.resolve();
    expect(second.signals).toEqual(['SIGTERM']);
    // The old workers' exits were expected: nothing was started in their place.
    expect(cluster.forked).toHaveLength(4);
    expect(proc.exits).toEqual([]);
  });

  /**
   * A worker told to go in a rolling restart is only ASKED. One whose own
   * shutdown stalls would stay for as long as the supervisor lives, with its
   * database connections and whatever it had leased: no stop of the
   * deployment is coming to end it. The supervisor bounds every worker it
   * retires, in a restart as in a stop.
   */
  it('kills a replaced worker that has not stopped when the grace runs out, and leaves the others alone', async () => {
    const { cluster, proc, time } = supervise(1, { shutdownGraceMs: 5_000 });
    const old = cluster.forked[0] as FakeWorker;
    old.stubborn = true;
    cluster.listen(old);
    proc.signal('SIGHUP');
    const replacement = cluster.forked[1] as FakeWorker;
    cluster.listen(replacement);
    await Promise.resolve();
    await Promise.resolve();
    expect(old.signals).toEqual(['SIGTERM']);

    time.advance(4_000);
    expect(old.isDead()).toBe(false);
    time.advance(2_000);
    expect(old.signals).toEqual(['SIGTERM', 'SIGKILL']);
    // Its exit was expected: nothing is started in its place, the replacement serves on, and the supervisor stays.
    time.advance(60_000);
    expect(cluster.alive()).toEqual([replacement]);
    expect(replacement.signals).toEqual([]);
    expect(cluster.forked).toHaveLength(2);
    expect(proc.exits).toEqual([]);
  });

  it('kills a replacement that never listened and will not stop, and keeps the old worker serving', async () => {
    const { cluster, proc, time } = supervise(1, { restartWaitMs: 10_000, shutdownGraceMs: 5_000 });
    const old = cluster.forked[0] as FakeWorker;
    cluster.listen(old);
    proc.signal('SIGHUP');
    const replacement = cluster.forked[1] as FakeWorker;
    replacement.stubborn = true;
    // It never listens: the restart gives up on it.
    time.advance(10_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(replacement.signals).toEqual(['SIGTERM']);
    expect(replacement.isDead()).toBe(false);

    time.advance(5_000);
    expect(replacement.signals).toEqual(['SIGTERM', 'SIGKILL']);
    time.advance(60_000);
    expect(cluster.alive()).toEqual([old]);
    expect(old.signals).toEqual([]);
    expect(cluster.forked).toHaveLength(2);
    expect(proc.exits).toEqual([]);
  });

  it('retires a replacement that never listened when the old worker has gone meanwhile, and starts another in the slot', async () => {
    const { cluster, proc, time } = supervise(1, { restartWaitMs: 10_000, shutdownGraceMs: 5_000 });
    const old = cluster.forked[0] as FakeWorker;
    cluster.listen(old);
    proc.signal('SIGHUP');
    const replacement = cluster.forked[1] as FakeWorker;
    replacement.stubborn = true;
    // The old worker dies while its replacement is still starting.
    old.exit(1);
    time.advance(10_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(replacement.signals).toEqual(['SIGTERM']);
    time.advance(5_000);
    expect(replacement.signals).toEqual(['SIGTERM', 'SIGKILL']);
    // Its exit is a failed start: the slot gets another worker.
    time.advance(5_000);
    expect(cluster.forked).toHaveLength(3);
    expect(cluster.forked[2]!.env.SERVER_WORKER_SLOT).toBe('1');
    expect(cluster.alive()).toEqual([cluster.forked[2]]);
    expect(proc.exits).toEqual([]);
  });

  it('keeps the old worker serving when its replacement cannot start', async () => {
    const { cluster, proc, time } = supervise(1);
    const old = cluster.forked[0]!;
    cluster.listen(old);
    proc.signal('SIGHUP');
    cluster.forked[1]!.exit(1);
    await Promise.resolve();
    await Promise.resolve();
    time.advance(60_000);
    expect(old.isDead()).toBe(false);
    expect(old.signals).toEqual([]);
    expect(cluster.alive()).toEqual([old]);
  });
});

describe('workersFromEnv', () => {
  it('defaults to one worker keeping its state in memory', () => {
    expect(workersFromEnv({})).toEqual({ workers: 1, stateBackend: 'memory' });
  });

  it('shares state through Postgres as soon as there is more than one worker', () => {
    expect(workersFromEnv({ SERVER_WORKERS: '4' })).toEqual({ workers: 4, stateBackend: 'postgres' });
  });

  it('lets one worker run on Postgres state, and refuses several on memory', () => {
    expect(workersFromEnv({ SERVER_WORKERS: '1', STATE_BACKEND: 'postgres' })).toEqual({ workers: 1, stateBackend: 'postgres' });
    expect(() => workersFromEnv({ SERVER_WORKERS: '2', STATE_BACKEND: 'memory' })).toThrow(/cannot be used/);
  });

  it('refuses a worker count or a backend it does not know', () => {
    for (const bad of ['0', '-1', '1.5', 'many', '65']) {
      expect(() => workersFromEnv({ SERVER_WORKERS: bad })).toThrow(/SERVER_WORKERS/);
    }
    expect(() => workersFromEnv({ STATE_BACKEND: 'redis' })).toThrow(/STATE_BACKEND/);
  });
});

/**
 * The process's entry decides between supervisor and server-worker before
 * the application, and its loading of the `.env` file, is loaded. A worker
 * count written only in that file must still start that many workers.
 */
describe('envWithFile', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'env-file-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('a worker count written only in the file is the count the entry reads', async () => {
    const file = join(dir, '.env');
    await writeFile(file, '# the deployment\nSERVER_WORKERS=4\nOTHER="quoted value"\n');
    expect(workersFromEnv(envWithFile(file, {}))).toEqual({ workers: 4, stateBackend: 'postgres' });
  });

  it('the environment wins over the file, as when the application loads it', async () => {
    const file = join(dir, '.env');
    await writeFile(file, 'SERVER_WORKERS=4\n');
    expect(workersFromEnv(envWithFile(file, { SERVER_WORKERS: '2' })).workers).toBe(2);
  });

  it('reads a file an editor saved with a byte-order mark as the same file', async () => {
    const file = join(dir, '.env');
    await writeFile(file, `${String.fromCharCode(0xfeff)}SERVER_WORKERS=4\n`);
    expect(workersFromEnv(envWithFile(file, {})).workers).toBe(4);
  });

  it('carries who accepts a connection too, when the file names it', async () => {
    const file = join(dir, '.env');
    await writeFile(file, 'NODE_CLUSTER_SCHED_POLICY=rr\n');
    expect(schedulingPolicyFromEnv(envWithFile(file, {}))).toBe('rr');
    expect(schedulingPolicyFromEnv(envWithFile(join(dir, 'absent.env'), {}))).toBe('none');
    expect(schedulingPolicyFromEnv({ NODE_CLUSTER_SCHED_POLICY: 'none' })).toBe('none');
  });

  it('writes nothing to the environment it is given, and a missing file changes nothing', async () => {
    const env = { SERVER_WORKERS: '3' };
    const file = join(dir, '.env');
    await writeFile(file, 'STATE_BACKEND=postgres\n');
    expect(envWithFile(file, env).STATE_BACKEND).toBe('postgres');
    expect(env).toEqual({ SERVER_WORKERS: '3' });
    expect(envWithFile(join(dir, 'absent.env'), env)).toBe(env);
  });
});

describe('workerSizingFromEnv', () => {
  it('leaves one worker with what a single process has always had', () => {
    expect(workerSizingFromEnv({})).toEqual({ dbPoolMax: 10, extractionThreads: 4 });
  });

  /**
   * Postgres refuses connections past `max_connections`, 100 unless raised,
   * and every worker has a pool of its own plus two connections outside it.
   * So however many workers there are, their pools together stay within what
   * a default database gives.
   */
  it('keeps the pools of all workers together within a default database', () => {
    for (const workers of [2, 4, 8, 12, 16]) {
      const { dbPoolMax } = workerSizingFromEnv({ SERVER_WORKERS: String(workers) });
      expect(dbPoolMax).toBeLessThanOrEqual(10);
      expect(workers * (dbPoolMax + 2), `${workers} workers`).toBeLessThanOrEqual(100);
    }
    expect(workerSizingFromEnv({ SERVER_WORKERS: '8' }).dbPoolMax).toBe(10);
    expect(workerSizingFromEnv({ SERVER_WORKERS: '12' }).dbPoolMax).toBe(6);
    expect(workerSizingFromEnv({ SERVER_WORKERS: '16' }).dbPoolMax).toBe(4);
  });

  it('never starves a worker: past sixteen workers each keeps four, and the database limit is the operator’s to raise', () => {
    expect(workerSizingFromEnv({ SERVER_WORKERS: '64' }).dbPoolMax).toBe(4);
  });

  it('gives each of several workers fewer extraction threads', () => {
    expect(workerSizingFromEnv({ SERVER_WORKERS: '4' }).extractionThreads).toBe(2);
  });

  it('takes DB_POOL_MAX as the pool of each worker, and refuses one that is not a sensible number', () => {
    expect(workerSizingFromEnv({ SERVER_WORKERS: '16', DB_POOL_MAX: '20' }).dbPoolMax).toBe(20);
    for (const bad of ['0', '1', '2.5', 'lots', '501']) {
      expect(() => workerSizingFromEnv({ DB_POOL_MAX: bad })).toThrow(/DB_POOL_MAX/);
    }
  });
});
