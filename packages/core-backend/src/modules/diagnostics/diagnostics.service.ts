import { logger } from '../../shared/logging.js';
import { diagnostics as sharedRegistry, type DiagnosticsRegistry } from '../../shared/diagnostics/registry.js';
import { ProcessStats } from '../../shared/diagnostics/process-stats.js';

const log = logger('diagnostics');

export const DEFAULT_LOOP_P99_MS = 200;
export const DEFAULT_SLOW_REQUEST_MS = 10_000;
export const CHECK_INTERVAL_MS = 5_000;
/** The monitor keeps logging this long after its last overloaded check. */
export const OVERLOAD_TAIL_MS = 30_000;
/**
 * Timers fire a little early now and then. A line is held back only when the
 * last one is younger than this, so one tick of jitter does not drop a line.
 */
const MIN_LINE_GAP_MS = CHECK_INTERVAL_MS - 250;

export interface DiagnosticsThresholds {
  loopP99Ms: number;
  slowRequestMs: number;
}

function positive(raw: string | undefined, fallback: number): number {
  const n = Number(raw?.trim());
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** `DIAGNOSTICS_LOOP_P99_MS` and `DIAGNOSTICS_SLOW_REQUEST_MS`; anything that is not a positive number gives the default. */
export function diagnosticsThresholdsFromEnv(env: NodeJS.ProcessEnv = process.env): DiagnosticsThresholds {
  return {
    loopP99Ms: positive(env.DIAGNOSTICS_LOOP_P99_MS, DEFAULT_LOOP_P99_MS),
    slowRequestMs: positive(env.DIAGNOSTICS_SLOW_REQUEST_MS, DEFAULT_SLOW_REQUEST_MS),
  };
}

export interface DiagnosticsSnapshot {
  takenAt: string;
  process: ReturnType<ProcessStats['snapshot']>;
  git: {
    running: ReturnType<DiagnosticsRegistry['gitRunning']>;
    last60s: ReturnType<DiagnosticsRegistry['gitStats']>;
  };
  cacheBuilds: {
    inFlight: ReturnType<DiagnosticsRegistry['buildsInFlight']>;
    recent: ReturnType<DiagnosticsRegistry['recentBuilds']>;
  };
  requests: {
    inFlight: ReturnType<DiagnosticsRegistry['requestsInFlight']>;
    recentSlow: ReturnType<DiagnosticsRegistry['recentSlowRequests']>;
  };
  sseSessions: number;
  /** Present only when the service was given a commit-lease reader; a multi-tenant host's monitor is not. */
  commitWorkerLease?: { held: boolean };
}

export interface DiagnosticsServiceOptions {
  registry?: DiagnosticsRegistry;
  stats?: ProcessStats;
  thresholds?: DiagnosticsThresholds;
  /** Whether this process holds the commit-worker lease. */
  commitWorkerHeld?: () => boolean;
  now?: () => number;
}

/**
 * The live snapshot and the overload monitor. Both read only the in-memory
 * counters of {@link DiagnosticsRegistry} and {@link ProcessStats}.
 */
export class DiagnosticsService {
  private readonly registry: DiagnosticsRegistry;
  private readonly stats: ProcessStats;
  private readonly thresholds: DiagnosticsThresholds;
  private readonly commitWorkerHeld: (() => boolean) | null;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private lastOverloadAt: number | null = null;
  private lastLineAt: number | null = null;

  constructor(opts: DiagnosticsServiceOptions = {}) {
    this.registry = opts.registry ?? sharedRegistry;
    this.stats = opts.stats ?? new ProcessStats();
    this.thresholds = opts.thresholds ?? diagnosticsThresholdsFromEnv();
    this.commitWorkerHeld = opts.commitWorkerHeld ?? null;
    this.now = opts.now ?? (() => globalThis.performance.now());
  }

  /** Start the event-loop sampler and the 5 s check. The timer is unref'd. Idempotent. */
  start(): void {
    if (this.timer) return;
    this.stats.start();
    // eslint-disable-next-line bevel/no-worker-local-state -- this worker's own timer: it checks this worker's own event loop and requests
    this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stats.stop();
  }

  snapshot(): DiagnosticsSnapshot {
    return {
      takenAt: new Date().toISOString(),
      process: this.stats.snapshot(),
      git: { running: this.registry.gitRunning(), last60s: this.registry.gitStats() },
      cacheBuilds: { inFlight: this.registry.buildsInFlight(), recent: this.registry.recentBuilds() },
      requests: { inFlight: this.registry.requestsInFlight(), recentSlow: this.registry.recentSlowRequests() },
      sseSessions: this.registry.sseSessions(),
      ...(this.commitWorkerHeld ? { commitWorkerLease: { held: this.commitWorkerHeld() } } : {}),
    };
  }

  /**
   * One check. Overloaded when the loop p99 of the last 5 s is above the
   * threshold, or a request has been in flight longer than its threshold. An
   * overloaded check logs one line. The next checks keep logging for 30 s
   * after the last overloaded check, so the recovery shows, and then stop.
   * Never more than one line per 5 s.
   */
  check(): void {
    this.stats.tick();
    const at = this.now();
    const loopP99 = this.stats.lastBucketP99Ms();
    const oldestRequest = this.registry.oldestRequestAgeMs();
    const overloaded = loopP99 > this.thresholds.loopP99Ms || oldestRequest > this.thresholds.slowRequestMs;
    if (overloaded) this.lastOverloadAt = at;
    if (this.lastOverloadAt === null || at - this.lastOverloadAt > OVERLOAD_TAIL_MS) return;
    if (this.lastLineAt !== null && at - this.lastLineAt < MIN_LINE_GAP_MS) return;
    this.lastLineAt = at;
    log.warn('diagnostics', compact(this.snapshot(), overloaded, loopP99, oldestRequest));
  }
}

const TOP = 5;

/** The snapshot in one short log record: counts, and the oldest few entries. No user data beyond ids. */
function compact(snap: DiagnosticsSnapshot, overloaded: boolean, loopP99Ms: number, oldestRequestMs: number) {
  return {
    overloaded,
    loopP99Ms5s: loopP99Ms,
    oldestRequestMs,
    loopDelay60s: snap.process.eventLoopDelay.last60s,
    cpuPercent: snap.process.cpuPercent,
    rssBytes: snap.process.memory.rssBytes,
    heapUsedBytes: snap.process.memory.heapUsedBytes,
    gitRunning: snap.git.running.length,
    gitOldest: snap.git.running.slice(0, TOP).map((g) => `${g.subcommand}@${g.workspace}:${g.ageMs}ms`),
    git60s: snap.git.last60s.slice(0, TOP).map((g) => `${g.subcommand}x${g.count}:${g.totalMs}ms`),
    buildsInFlight: snap.cacheBuilds.inFlight.length,
    buildsOldest: snap.cacheBuilds.inFlight
      .slice(0, TOP)
      .map((b) => `${b.cache}@${b.workspaceId ?? '-'}:g${b.generation}:${b.ageMs}ms`),
    requestsInFlight: snap.requests.inFlight.length,
    requestsOldest: snap.requests.inFlight.slice(0, TOP).map((r) => ({
      req: `${r.method} ${r.route}`,
      userId: r.userId,
      ageMs: r.ageMs,
      steps: Object.fromEntries(Object.entries(r.steps).map(([k, v]) => [k, v.ms])),
    })),
    sseSessions: snap.sseSessions,
    ...(snap.commitWorkerLease ? { commitWorkerHeld: snap.commitWorkerLease.held } : {}),
  };
}

let shared: DiagnosticsService | null = null;

/**
 * The process-wide service. Created once; a second call (a second tenant
 * runtime in the same process) gets the first. The first caller's lease
 * reader wins.
 */
export function startSharedDiagnostics(opts: { commitWorkerHeld?: () => boolean } = {}): DiagnosticsService {
  if (!shared) {
    shared = new DiagnosticsService({ commitWorkerHeld: opts.commitWorkerHeld });
    shared.start();
  }
  return shared;
}

/** For tests. */
export function resetSharedDiagnostics(): void {
  shared?.stop();
  shared = null;
}
