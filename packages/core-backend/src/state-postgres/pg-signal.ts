import { randomBytes } from 'node:crypto';
import type { ISharedStore, ISignal } from '../contracts/state/index.js';
import { logger } from '../shared/logging.js';
import { withinLoopTime } from '../shared/loop-time-limit.js';
import { tenantChannel, type PgStateSession } from './pg-state-session.js';

const log = logger('signal');

/**
 * What the in-process signal offers an implementation that spans workers
 * (see `MemorySignal`): local delivery of what arrives from the others.
 * Declared structurally, so this module depends on no implementation.
 */
export interface LocalSignal extends ISignal {
  receive(topic: string, payload: unknown, fromWorkerId: string): void;
  answerLocally(topic: string, question: unknown): Promise<unknown>;
  gap(): void;
}

/** Sends one notification. The pool's `query`, in production. */
export interface NotifyPool {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

/**
 * Postgres refuses a notification payload of 8000 bytes or more. Envelopes
 * are batched up to this size; one that is larger on its own is parked in a
 * shared store and sent as a reference.
 */
const MAX_NOTIFY_BYTES = 7_000;
/** How long a parked payload waits to be fetched by every worker. */
const PARKED_TTL_MS = 5 * 60_000;
/** How long one send, park or fetch is waited for before it is counted as failed. */
const IO_MS = 10_000;
/** How long a stop waits for what is queued to leave. */
const STOP_FLUSH_MS = 5_000;

type Envelope =
  /** A published signal. `p` is the payload, or `r` the key it is parked under. */
  | { w: string; t: string; p?: unknown; r?: string }
  /** A question for whichever worker can answer. */
  | { w: string; ask: string; id: string; q: unknown }
  /** An answer, for worker `to`. */
  | { w: string; re: string; to: string; a: unknown };

/**
 * The channel one knowledge base's workers talk on. Everything heard on it
 * is delivered, so it must be this knowledge base's alone: see `tenantChannel`.
 */
export function signalChannel(tenantKey: string): string {
  return tenantChannel('hexis_signal', tenantKey);
}

export interface PgSignalOptions {
  tenantKey?: string;
  /** Where payloads too large for a notification are parked. */
  parked: ISharedStore<unknown>;
  /** How long one send, park or fetch is waited for. Default 10 s. */
  ioMs?: number;
  /** How long a stop waits for the queue to leave. Default 5 s. */
  stopFlushMs?: number;
}

/**
 * Carries the in-process signal to the other server-workers and back, over
 * Postgres `NOTIFY`.
 *
 * ORDER. One worker's signals reach every other worker in the order they
 * were published: they leave through one queue, one notification at a time.
 * Signals of different workers interleave as the database commits them.
 *
 * LOSS. `NOTIFY` is not stored: a worker whose listening connection was down
 * misses what was sent meanwhile. The session reports the reconnect and this
 * tells every listener that keeps state fed by signals to treat it as stale
 * (`ISignal.onGap`). A signal that cannot be SENT (the pool is down) is
 * logged and dropped; the caches it would have dropped fall back on their
 * own lifetimes.
 */
export class PgSignal {
  private readonly channel: string;
  private readonly queue: Envelope[] = [];
  private flushing: Promise<void> | null = null;
  private readonly waiting = new Map<string, (answer: unknown) => void>();
  private stopListening: (() => void) | null = null;
  private stopRestored: (() => void) | null = null;

  constructor(
    private readonly local: LocalSignal,
    private readonly session: PgStateSession,
    private readonly pool: NotifyPool,
    private readonly opts: PgSignalOptions,
  ) {
    this.channel = signalChannel(opts.tenantKey ?? '');
    this.ioMs = opts.ioMs ?? IO_MS;
    this.stopFlushMs = opts.stopFlushMs ?? STOP_FLUSH_MS;
  }

  private readonly ioMs: number;
  private readonly stopFlushMs: number;

  /** What `MemorySignal` is given as `relay`. */
  readonly relay = (signal: { topic: string; payload: unknown }): void => {
    this.send({ w: this.local.workerId, t: signal.topic, p: signal.payload ?? null });
  };

  /** What `MemorySignal` is given as `askOthers`. */
  readonly askOthers = (topic: string, question: unknown, timeoutMs: number): Promise<unknown> => {
    const id = randomBytes(8).toString('hex');
    return new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve(undefined);
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(answer);
      });
      this.send({ w: this.local.workerId, ask: topic, id, q: question ?? null });
    });
  };

  /** Begin hearing the other workers. */
  async start(): Promise<void> {
    this.stopListening = await this.session.listen(this.channel, (payload) => this.onNotification(payload));
    this.stopRestored = this.session.onRestored(() => this.local.gap());
  }

  /**
   * Stop hearing, and wait for what is queued to leave, for no longer than
   * `stopFlushMs`: what follows this in a worker's stop is the closing of its
   * state connection, and a database that takes nothing must not keep that
   * from being reached. What has not left by then is dropped, as a signal
   * that cannot be sent always is.
   */
  async stop(): Promise<void> {
    this.stopListening?.();
    this.stopRestored?.();
    this.stopListening = this.stopRestored = null;
    try {
      await withinLoopTime(this.flushed(), this.stopFlushMs);
    } catch {
      const left = this.queue.splice(0).length;
      log.warn(`the signals still queued when the worker stopped were not sent in time${left > 0 ? ` (${left} dropped)` : ''}`);
    }
  }

  /** Resolves once everything published so far has been handed to the database. */
  async flushed(): Promise<void> {
    while (this.flushing) await this.flushing;
  }

  private send(envelope: Envelope): void {
    this.queue.push(envelope);
    this.kick();
  }

  /** One flush at a time: the queue leaves in the order it was filled. */
  private kick(): void {
    this.flushing ??= this.flush().finally(() => {
      this.flushing = null;
      if (this.queue.length > 0) this.kick();
    });
  }

  private async flush(): Promise<void> {
    // Yield once, so signals published in the same turn leave as one batch.
    await Promise.resolve();
    while (this.queue.length > 0) {
      const batch: string[] = [];
      let bytes = 2;
      while (this.queue.length > 0) {
        let wire: string;
        try {
          wire = JSON.stringify(this.queue[0]);
        } catch (err) {
          // A payload that cannot be written down (a cycle, a BigInt) can
          // never be sent. Dropped and said, so that it does not stand at the
          // head of the queue for ever and hold back every signal behind it.
          const unsendable = this.queue.shift();
          const what = unsendable && 't' in unsendable ? unsendable.t : unsendable && 'ask' in unsendable ? unsendable.ask : 'an answer';
          log.error(`a signal cannot be sent to the other workers and is dropped (${what}):`, { err });
          continue;
        }
        if (Buffer.byteLength(wire) > MAX_NOTIFY_BYTES - 2) {
          const parked = await this.park(this.queue[0]!);
          if (parked === null) {
            this.queue.shift();
            continue;
          }
          wire = parked;
        }
        const size = Buffer.byteLength(wire) + 1;
        if (batch.length > 0 && bytes + size > MAX_NOTIFY_BYTES) break;
        batch.push(wire);
        bytes += size;
        this.queue.shift();
      }
      if (batch.length === 0) continue;
      try {
        await withinLoopTime(this.pool.query('select pg_notify($1, $2)', [this.channel, `[${batch.join(',')}]`]), this.ioMs);
      } catch (err) {
        log.error(`could not send ${batch.length} signal(s) to the other workers; they are dropped:`, { err });
      }
    }
  }

  /** Park a signal's payload and answer the envelope that refers to it; null when it cannot be sent at all. */
  private async park(envelope: Envelope): Promise<string | null> {
    if (!('t' in envelope)) {
      log.error('a question or answer between workers is too large to send; it is dropped');
      return null;
    }
    const key = randomBytes(12).toString('hex');
    try {
      await withinLoopTime(this.opts.parked.set(key, envelope.p ?? null, { ttlMs: PARKED_TTL_MS }), this.ioMs);
    } catch (err) {
      log.error(`could not park the payload of a "${envelope.t}" signal; it is dropped:`, { err });
      return null;
    }
    return JSON.stringify({ w: envelope.w, t: envelope.t, r: key });
  }

  private onNotification(payload: string): void {
    let envelopes: Envelope[];
    try {
      envelopes = JSON.parse(payload) as Envelope[];
    } catch (err) {
      log.error('a notification from another worker could not be read:', { err });
      return;
    }
    for (const envelope of envelopes) {
      if (envelope.w === this.local.workerId) continue;
      if ('t' in envelope) void this.onSignal(envelope);
      else if ('ask' in envelope) void this.onAsk(envelope);
      else if ('re' in envelope && envelope.to === this.local.workerId) this.waiting.get(envelope.re)?.(envelope.a);
    }
  }

  /** Kept in arrival order: a parked payload's fetch must not let a later signal overtake it. */
  private arrivals: Promise<void> = Promise.resolve();

  private onSignal(envelope: { w: string; t: string; p?: unknown; r?: string }): Promise<void> {
    this.arrivals = this.arrivals.then(async () => {
      let payload = envelope.p;
      if (envelope.r !== undefined) {
        try {
          // Waited for no longer than `ioMs`: arrivals are delivered in
          // order, so a fetch that is never answered would hold back every
          // signal after it, for the life of the process. Out of time it is
          // a signal missed, like one whose fetch failed.
          payload = await withinLoopTime(this.opts.parked.get(envelope.r), this.ioMs);
        } catch (err) {
          log.error(`could not fetch the payload of a "${envelope.t}" signal; treating it as missed:`, { err });
          this.local.gap();
          return;
        }
        if (payload === undefined) {
          log.warn(`the payload of a "${envelope.t}" signal was gone before it was fetched; treating it as missed`);
          this.local.gap();
          return;
        }
      }
      this.local.receive(envelope.t, payload, envelope.w);
    });
    return this.arrivals;
  }

  private async onAsk(envelope: { w: string; ask: string; id: string; q: unknown }): Promise<void> {
    const answer = await this.local.answerLocally(envelope.ask, envelope.q);
    if (answer === undefined) return;
    this.send({ w: this.local.workerId, re: envelope.id, to: envelope.w, a: answer });
  }
}
