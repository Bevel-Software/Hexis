import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_INTERVAL_MS,
  DiagnosticsService,
  diagnosticsThresholdsFromEnv,
  type DiagnosticsThresholds,
} from '../diagnostics.service.js';
import { DiagnosticsRegistry } from '../../../shared/diagnostics/registry.js';
import { ProcessStats } from '../../../shared/diagnostics/process-stats.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger, LogFields } from '../../../shared/logger.contract.js';

const lines: Array<{ message: string; fields?: LogFields }> = [];
const capture: ILogger = {
  debug() {},
  info() {},
  warn: (message, fields) => void lines.push({ message, fields }),
  error() {},
  child: () => capture,
};
let restore: ILogger;
let registry: DiagnosticsRegistry;
let stats: ProcessStats;
let service: DiagnosticsService;
let loopP99 = 0;

function make(
  thresholds: DiagnosticsThresholds = { loopP99Ms: 200, slowRequestMs: 10_000 },
  commitWorkerHeld: (() => boolean) | null = () => false,
) {
  registry = new DiagnosticsRegistry(() => performance.now());
  stats = new ProcessStats();
  loopP99 = 0;
  vi.spyOn(stats, 'lastBucketP99Ms').mockImplementation(() => loopP99);
  vi.spyOn(stats, 'tick').mockImplementation(() => undefined);
  service = new DiagnosticsService({ registry, stats, thresholds, commitWorkerHeld: commitWorkerHeld ?? undefined });
  service.start();
}

function slowRequest(userId = 'u1') {
  registry.trackRequest({
    method: 'GET',
    route: () => '/api/plugins',
    userId: () => userId,
    startedAt: performance.now(),
    steps: () => [].values(),
  });
}

beforeEach(() => {
  lines.length = 0;
  restore = setLogger(capture);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date', 'performance'] });
});
afterEach(() => {
  service?.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setLogger(restore);
});

const diagLines = () => lines.filter((l) => l.message === 'diagnostics');

describe('overload monitor', () => {
  it('logs nothing while nothing is slow', () => {
    make();
    vi.advanceTimersByTime(60_000);
    expect(diagLines()).toHaveLength(0);
  });

  it('gives one line within 5 s of a request that passes the threshold', () => {
    make();
    slowRequest();
    vi.advanceTimersByTime(9_000);
    expect(diagLines()).toHaveLength(0); // check at 5 s: the request is 5 s old
    vi.advanceTimersByTime(CHECK_INTERVAL_MS); // check at 10 s: age 10 s, not above
    expect(diagLines()).toHaveLength(0);
    vi.advanceTimersByTime(CHECK_INTERVAL_MS); // check at 15 s: 15 s old
    expect(diagLines()).toHaveLength(1);
    expect(diagLines()[0]?.fields).toMatchObject({ overloaded: true, requestsInFlight: 1 });
  });

  it('logs at most one line every 5 s while overloaded', () => {
    make({ loopP99Ms: 200, slowRequestMs: 10_000 });
    loopP99 = 500;
    vi.advanceTimersByTime(30_000);
    expect(diagLines()).toHaveLength(6);
    vi.advanceTimersByTime(1);
    expect(diagLines()).toHaveLength(6);
  });

  it('fires on the loop delay and uses the threshold from the setting', () => {
    make({ loopP99Ms: 50, slowRequestMs: 10_000 });
    loopP99 = 60;
    vi.advanceTimersByTime(5_000);
    expect(diagLines()).toHaveLength(1);
    expect(diagLines()[0]?.fields).toMatchObject({ loopP99Ms5s: 60 });
  });

  it('does not fire at the threshold, only above it', () => {
    make();
    loopP99 = 200;
    vi.advanceTimersByTime(20_000);
    expect(diagLines()).toHaveLength(0);
  });

  it('stops 30 s after the last overloaded check', () => {
    make();
    loopP99 = 500;
    vi.advanceTimersByTime(5_000); // overloaded check at 5 s
    expect(diagLines()).toHaveLength(1);
    loopP99 = 0;
    vi.advanceTimersByTime(30_000); // tail: checks at 10 to 35 s still log
    expect(diagLines()).toHaveLength(7);
    vi.advanceTimersByTime(60_000); // no line after 35 s
    expect(diagLines()).toHaveLength(7);
  });

  it('starts again with a new overload after it stopped', () => {
    make();
    loopP99 = 500;
    vi.advanceTimersByTime(5_000);
    loopP99 = 0;
    vi.advanceTimersByTime(60_000);
    const before = diagLines().length;
    loopP99 = 500;
    vi.advanceTimersByTime(5_000);
    expect(diagLines()).toHaveLength(before + 1);
  });

  it('holds its timer without keeping the process alive', () => {
    make();
    // An unref'd timer reports hasRef() === false.
    const timer = (service as unknown as { timer: NodeJS.Timeout }).timer;
    expect(timer.hasRef()).toBe(false);
  });

  it('keeps commitWorkerHeld in the line when a lease reader is given', () => {
    make();
    loopP99 = 500;
    vi.advanceTimersByTime(5_000);
    expect(diagLines()).toHaveLength(1);
    expect(diagLines()[0]?.fields).toHaveProperty('commitWorkerHeld', false);
  });

  it('omits commitWorkerHeld from the line when no lease reader is given', () => {
    make(undefined, null);
    loopP99 = 500;
    vi.advanceTimersByTime(5_000);
    expect(diagLines()).toHaveLength(1);
    expect(diagLines()[0]?.fields).not.toHaveProperty('commitWorkerHeld');
  });

  it('puts no email, query string or path in the line', () => {
    make();
    loopP99 = 500;
    registry.trackGit('main/kb', ['add', '--', 'secret/a@b.com.md']);
    slowRequest('user-5');
    vi.advanceTimersByTime(5_000);
    const text = JSON.stringify(diagLines()[0]?.fields);
    expect(text).toContain('user-5');
    expect(text).not.toMatch(/@b\.com|secret\/|\?/);
  });
});

describe('thresholds', () => {
  it('reads both variables and falls back on a bad value', () => {
    expect(diagnosticsThresholdsFromEnv({})).toEqual({ loopP99Ms: 200, slowRequestMs: 10_000 });
    expect(diagnosticsThresholdsFromEnv({ DIAGNOSTICS_LOOP_P99_MS: '75', DIAGNOSTICS_SLOW_REQUEST_MS: '3000' })).toEqual({
      loopP99Ms: 75,
      slowRequestMs: 3000,
    });
    expect(diagnosticsThresholdsFromEnv({ DIAGNOSTICS_LOOP_P99_MS: 'x', DIAGNOSTICS_SLOW_REQUEST_MS: '-1' })).toEqual({
      loopP99Ms: 200,
      slowRequestMs: 10_000,
    });
  });
});
