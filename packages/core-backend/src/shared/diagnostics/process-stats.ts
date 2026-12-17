import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';

/**
 * Process numbers: event-loop delay and CPU use over 5 s and 60 s.
 *
 * The owner calls {@link ProcessStats.tick} every 5 s. Each tick folds the
 * loop-delay histogram into one 5 s bucket and stores one
 * `process.cpuUsage()` sample. The loop-delay histogram is read into a plain
 * record and reset. No histogram is added to another one (Node 22 rejects
 * that for an event-loop histogram). Twelve buckets give the 60 s window. A
 * tick costs a few histogram calls and one `cpuUsage` read. No file, no git,
 * no network.
 */

const BUCKETS = 12;
const NS_PER_MS = 1e6;

export interface LoopDelay {
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface ProcessSnapshot {
  uptimeS: number;
  cpuPercent: { last5s: number; last60s: number };
  memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
  eventLoopDelay: { last5s: LoopDelay; last60s: LoopDelay };
}

const ms = (ns: number): number => Math.round((ns / NS_PER_MS) * 10) / 10;

/** One closed bucket, in ns. */
interface Bucket {
  count: number;
  p50: number;
  p99: number;
  max: number;
}

const EMPTY: Bucket = { count: 0, p50: 0, p99: 0, max: 0 };

function read(h: IntervalHistogram): Bucket {
  if (h.count === 0) return EMPTY;
  return { count: h.count, p50: h.percentile(50), p99: h.percentile(99), max: h.max };
}

function summarize(b: Bucket): LoopDelay {
  return { p50Ms: ms(b.p50), p99Ms: ms(b.p99), maxMs: ms(b.max) };
}

/**
 * The 60 s figure from several buckets. The result is an approximation:
 * max is exact, p99 is the highest bucket p99 (an upper bound of the true
 * p99), p50 is the count-weighted mean of the bucket medians.
 */
function combine(list: Bucket[]): Bucket {
  let count = 0;
  let p50 = 0;
  let p99 = 0;
  let max = 0;
  for (const b of list) {
    if (b.count === 0) continue;
    count += b.count;
    p50 += b.p50 * b.count;
    p99 = Math.max(p99, b.p99);
    max = Math.max(max, b.max);
  }
  return count === 0 ? EMPTY : { count, p50: p50 / count, p99, max };
}

export class ProcessStats {
  private readonly delay: IntervalHistogram;
  private readonly buckets: Bucket[] = [];
  private readonly cpu: Array<{ at: number; micros: number }> = [];
  private started = false;

  constructor(
    private readonly clock: () => number = () => globalThis.performance.now(),
    private readonly cpuUsage: () => NodeJS.CpuUsage = () => process.cpuUsage(),
  ) {
    this.delay = monitorEventLoopDelay({ resolution: 10 });
  }

  start(): void {
    if (this.started) return;
    // A run after a stop starts empty, so old buckets and samples cannot
    // come back as current numbers.
    this.buckets.length = 0;
    this.cpu.length = 0;
    this.delay.reset();
    this.started = true;
    this.delay.enable();
    this.takeCpu();
  }

  stop(): void {
    this.started = false;
    this.delay.disable();
  }

  private takeCpu(): void {
    const u = this.cpuUsage();
    this.cpu.push({ at: this.clock(), micros: u.user + u.system });
    if (this.cpu.length > BUCKETS + 1) this.cpu.shift();
  }

  /** Close the current 5 s bucket. The timer calls this; tests may too. */
  tick(): void {
    const bucket = read(this.delay);
    this.delay.reset();
    this.buckets.push(bucket);
    if (this.buckets.length > BUCKETS) this.buckets.shift();
    this.takeCpu();
  }

  /** The loop-delay p99 of the last closed 5 s bucket, in ms. */
  lastBucketP99Ms(): number {
    const last = this.buckets[this.buckets.length - 1];
    return last ? summarize(last).p99Ms : 0;
  }

  private cpuPercent(windowMs: number): number {
    const newest = this.cpu[this.cpu.length - 1];
    if (!newest) return 0;
    let oldest = newest;
    for (const s of this.cpu) {
      if (newest.at - s.at <= windowMs + 500) {
        oldest = s;
        break;
      }
    }
    // A late tick can leave no sample in the window. Fall back to the
    // previous sample, so a busy interval still shows its load.
    if (oldest === newest && this.cpu.length > 1) {
      oldest = this.cpu[this.cpu.length - 2] as { at: number; micros: number };
    }
    const wall = (newest.at - oldest.at) * 1000;
    if (wall <= 0) return 0;
    return Math.round(((newest.micros - oldest.micros) / wall) * 1000) / 10;
  }

  snapshot(): ProcessSnapshot {
    // The still-open bucket counts too, so the numbers are never up to 5 s old.
    // With the open bucket in, 11 closed buckets keep the 60 s window at 60 s.
    const open = read(this.delay);
    const merged = combine([...this.buckets.slice(-(BUCKETS - 1)), open]);
    const last5 = open.count > 0 ? open : (this.buckets[this.buckets.length - 1] ?? EMPTY);
    const mem = process.memoryUsage();
    return {
      uptimeS: Math.round(process.uptime()),
      cpuPercent: { last5s: this.cpuPercent(5_000), last60s: this.cpuPercent(60_000) },
      memory: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, heapTotalBytes: mem.heapTotal },
      eventLoopDelay: { last5s: summarize(last5), last60s: summarize(merged) },
    };
  }
}
