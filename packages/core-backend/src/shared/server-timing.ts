import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import { logger } from './logging.js';
import { diagnostics } from './diagnostics/registry.js';

const log = logger('server-timing');

/**
 * Where a request's time goes, step by step, so a slow page load can be
 * read off the response (`Server-Timing`) or the log instead of guessed.
 *
 * The middleware opens one timer per request in an `AsyncLocalStorage`. A
 * step deep in a service reports into whichever timer is current through
 * {@link timed}. Outside a request (workers, boot, tests) there is no timer
 * and {@link timed} only runs the step.
 *
 * Steps overlap: a request that awaits two scans side by side records both,
 * so the per-step sums can exceed `total`. Each step carries its count for
 * that reason.
 */

/** The step names a service reports; the header carries exactly these. */
export type TimingStep = 'model' | 'catalog' | 'fetch' | 'cr-diffs' | 'resolver' | 'db';

class RequestTimer {
  readonly startedAt = performance.now();
  readonly steps = new Map<TimingStep, { ms: number; count: number }>();

  add(step: TimingStep, ms: number): void {
    const entry = this.steps.get(step);
    if (entry) {
      entry.ms += ms;
      entry.count++;
    } else {
      this.steps.set(step, { ms, count: 1 });
    }
  }

  totalMs(): number {
    return performance.now() - this.startedAt;
  }
}

const current = new AsyncLocalStorage<RequestTimer>();

/** Run `fn` and add its duration to the current request's `step`, if any. */
export async function timed<T>(step: TimingStep, fn: () => Promise<T>): Promise<T> {
  const timer = current.getStore();
  if (!timer) return fn();
  const start = performance.now();
  try {
    return await fn();
  } finally {
    timer.add(step, performance.now() - start);
  }
}

/** {@link timed} for a synchronous step. */
export function timedSync<T>(step: TimingStep, fn: () => T): T {
  const timer = current.getStore();
  if (!timer) return fn();
  const start = performance.now();
  try {
    return fn();
  } finally {
    timer.add(step, performance.now() - start);
  }
}

/** `SERVER_TIMING=on` turns the response header on. Anything else leaves it off. */
export function serverTimingHeaderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SERVER_TIMING?.trim().toLowerCase() === 'on';
}

function headerValue(timer: RequestTimer): string {
  const parts: string[] = [];
  for (const [step, { ms, count }] of timer.steps) {
    parts.push(`${step};dur=${ms.toFixed(1)}${count > 1 ? `;desc="x${count}"` : ''}`);
  }
  parts.push(`total;dur=${timer.totalMs().toFixed(1)}`);
  return parts.join(', ');
}

export interface ServerTimingOptions {
  /** Write the `Server-Timing` header. Off by default: it shows internal step names to every client. */
  readonly header: boolean;
  /** Log a request slower than this, with its steps, at `info`. */
  readonly slowMs?: number;
}

const DEFAULT_SLOW_MS = 1_000;

/**
 * The matched route pattern, never the URL: `/api/plugins/:id`, not
 * `/api/plugins/7?token=…`. A request no route matches (a static asset, a
 * 404) gets the fixed label `(unmatched)`: the log cannot attribute asset
 * slowness to one file.
 */
function routePattern(req: Parameters<RequestHandler>[0]): string {
  const route = (req.route as { path?: unknown } | undefined)?.path;
  if (route === undefined) return '(unmatched)';
  return `${req.baseUrl}${typeof route === 'string' ? route : String(route)}`;
}

/**
 * Opens the per-request timer. The header is written just before the
 * response head goes out (so a `304` carries it too); the slow-request line
 * is written once the response finished. A streamed response (the event
 * stream) has no meaningful duration and is never logged.
 */
export function createServerTimingMiddleware(opts: ServerTimingOptions): RequestHandler {
  const slowMs = opts.slowMs ?? DEFAULT_SLOW_MS;
  return (req, res, next) => {
    const timer = new RequestTimer();
    // A response that streams (the event stream) is open for as long as the
    // client stays. It is not "in flight" for the diagnostics and has no
    // meaningful duration, so it leaves the registry when its head goes out.
    let streaming = false;
    let endTrack: ((outcome: { status: number; slow: boolean }) => void) | null = diagnostics.trackRequest({
      method: req.method,
      route: () => routePattern(req),
      userId: () => (typeof req.userId === 'string' ? req.userId : null),
      startedAt: timer.startedAt,
      steps: () => timer.steps.entries(),
    });
    const writeHead = res.writeHead;
    res.writeHead = function (this: typeof res, ...args: unknown[]) {
      if (!this.headersSent) {
        if (opts.header) this.setHeader('Server-Timing', headerValue(timer));
        if (String(this.getHeader('Content-Type') ?? '').startsWith('text/event-stream')) {
          streaming = true;
          endTrack?.({ status: 0, slow: false });
          endTrack = null;
        }
      }
      return (writeHead as (...a: unknown[]) => typeof res).apply(this, args);
    } as typeof res.writeHead;
    // `close` fires on a finished response and on one the client dropped.
    res.once('close', () => {
      endTrack?.({ status: res.statusCode, slow: !streaming && timer.totalMs() >= slowMs });
      endTrack = null;
    });
    res.on('finish', () => {
      const total = timer.totalMs();
      if (total < slowMs) return;
      if (String(res.getHeader('Content-Type') ?? '').startsWith('text/event-stream')) return;
      const steps: Record<string, number> = {};
      for (const [step, { ms }] of timer.steps) steps[step] = Math.round(ms);
      log.info('slow request', {
        method: req.method,
        route: routePattern(req),
        status: res.statusCode,
        totalMs: Math.round(total),
        steps,
      });
    });
    current.run(timer, next);
  };
}
