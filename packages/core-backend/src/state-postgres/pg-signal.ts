import { randomBytes } from 'node:crypto';
import type { ISharedStore, ISignal } from '../contracts/state/index.js';
import { logger } from '../shared/logging.js';
import { LoopTimeLimitError, withinLoopTime } from '../shared/loop-time-limit.js';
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
/** How many sends, parks and fetches given up on may still be out before nothing further is started. */
const MAX_UNANSWERED_IO = 4;
/** How many workers' latest signal numbers are kept: far more than a deployment has at once. */
const MAX_WORKERS_HEARD = 1_000;

type Envelope =
  /**
   * A published signal. `p` is the payload, or `r` the key it is parked
   * under. `n` counts worker `w`'s signals: each is one more than the last.
   * `at` is when it was published, by the publisher's clock (epoch ms).
   */
  | { w: string; t: string; n?: number; at?: number; p?: unknown; r?: string }
  /** A question for whichever worker can answer. */
  | { w: string; ask: string; id: string; q: unknown }
  /** An answer, for worker `to`. */
  | { w: string; re: string; to: string; a: unknown }
  /**
   * Signals of worker `w` may be missing or late: what is kept from them is
   * stale. `n`: the highest number among the signals it gave up on.
   */
  | { w: string; gap: true; n?: number };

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
  /** How many workers' latest signal numbers are kept. Default 1,000. */
  maxWorkersHeard?: number;
  /**
   * How long after it was published a signal is still delivered. Default: 30
   * s, or three times `ioMs` when that is longer. The workers' clocks must
   * agree to well within it; past it every signal is treated as missed,
   * which is correct and slow.
   */
  staleMs?: number;
  /** Test seam: this worker's clock. */
  now?: () => number;
}

/**
 * Carries the in-process signal to the other server-workers and back, over
 * Postgres `NOTIFY`.
 *
 * ORDER. One worker's signals reach every other worker in the order they
 * were published: they leave through one queue, one notification at a time.
 * Signals of different workers interleave as the database commits them.
 * This holds while the database takes each notification within the time one
 * is waited for (`ioMs`). A send given up on is not cancelled (there is no
 * handle to cancel it by), so it may still arrive, after the ones sent
 * behind it; the others are told so (see LOSS).
 *
 * LOSS. `NOTIFY` is not stored: a worker whose listening connection was down
 * misses what was sent meanwhile. The session reports the reconnect and this
 * tells every listener that keeps state fed by signals to treat it as stale
 * (`ISignal.onGap`). A signal that cannot be SENT (the pool is down, or does
 * not answer in time) is logged and given up on, and the next notification
 * that does leave tells the other workers that signals of this worker may be
 * missing or late: they treat what they keep as stale, as after a reconnect.
 *
 * TIME. The waits here (`ioMs`, `stopFlushMs`) are spent in ticks of the
 * event loop (`withinLoopTime`), so they run on the clock while the loop
 * turns, and a stretch the loop is held for spends one tick of them.
 */
export class PgSignal {
  private readonly channel: string;
  private readonly queue: Envelope[] = [];
  private flushing: Promise<void> | null = null;
  /** A signal was given up on: the next notification that leaves says so to the others. */
  private owesGap = false;
  /** Sends, parks and fetches given up on whose query has not ended yet (see `io`). */
  private unansweredIo = 0;
  /** How many signals this worker has published; each carries its number. */
  private sent = 0;
  /** The highest number among the signals this worker gave up on sending. */
  private gaveUpThrough = 0;
  /** The number of the latest signal heard from each other worker (see `onNotification`). */
  private readonly heardFrom = new Map<string, number>();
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
    this.now = opts.now ?? Date.now;
    // Three times what a send is waited for: well past any notification that
    // was not given up on, and room for the workers' clocks to differ.
    this.staleMs = opts.staleMs ?? Math.max(3 * this.ioMs, 30_000);
  }

  private readonly now: () => number;
  private readonly staleMs: number;

  private readonly ioMs: number;
  private readonly stopFlushMs: number;

  /** What `MemorySignal` is given as `relay`. */
  readonly relay = (signal: { topic: string; payload: unknown }): void => {
    this.send({ w: this.local.workerId, t: signal.topic, n: ++this.sent, at: this.now(), p: signal.payload ?? null });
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
   * Stop hearing, and wait for what is queued to leave, within `stopFlushMs`
   * (spent in ticks of the event loop, see TIME above): what follows this in a worker's stop is the closing of its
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

  /**
   * One send, park or fetch, waited for within `ioMs`. Giving up on it does
   * not end its query, which goes on holding a connection of the pool until
   * the database answers or the connection dies. So what was given up on is
   * counted until it does end, and while {@link MAX_UNANSWERED_IO} of them
   * are out nothing further is started: it fails at once, like a database
   * that is down. A database that answers nothing is not handed the pool,
   * one signal at a time.
   */
  private io<T>(start: () => Promise<T>): Promise<T> {
    if (this.unansweredIo >= MAX_UNANSWERED_IO) {
      return Promise.reject(new Error('earlier sends or fetches of signals are still unanswered by the database'));
    }
    const work = start();
    let givenUp = false;
    void work
      .catch(() => undefined)
      .then(() => {
        if (givenUp) this.unansweredIo--;
      });
    return withinLoopTime(work, this.ioMs).catch((err: unknown) => {
      if (err instanceof LoopTimeLimitError) {
        givenUp = true;
        this.unansweredIo++;
      }
      throw err;
    });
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
      // Ahead of the signals it leaves with: the others treat what they keep
      // as stale first, then hear these.
      const saysGap = this.owesGap;
      if (saysGap) {
        const wire = JSON.stringify({ w: this.local.workerId, gap: true, n: this.gaveUpThrough } satisfies Envelope);
        batch.push(wire);
        bytes += Buffer.byteLength(wire) + 1;
      }
      /** The highest number among the signals in this batch. */
      let batchThrough = 0;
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
        const left = this.queue.shift();
        if (left && 't' in left && left.n !== undefined) batchThrough = Math.max(batchThrough, left.n);
      }
      // (A signal given up on while this batch was built, one that could not
      // be parked, is said with the batch after: with the next signal.)
      if (batch.length === 0) continue;
      const signals = batch.length - (saysGap ? 1 : 0);
      try {
        await this.io(() => this.pool.query('select pg_notify($1, $2)', [this.channel, `[${batch.join(',')}]`]));
        if (saysGap) this.owesGap = false;
      } catch (err) {
        // Given up on, not cancelled: the database may still take it, after
        // what is sent next. The next notification that leaves says so.
        this.owesGap = true;
        this.gaveUpThrough = Math.max(this.gaveUpThrough, batchThrough);
        log.error(
          `could not send ${signals} signal(s) to the other workers in time; they are given up on, and may be missing or arrive late:`,
          { err },
        );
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
      await this.io(() => this.opts.parked.set(key, envelope.p ?? null, { ttlMs: PARKED_TTL_MS }));
    } catch (err) {
      this.owesGap = true;
      this.gaveUpThrough = Math.max(this.gaveUpThrough, envelope.n ?? 0);
      log.error(`could not park the payload of a "${envelope.t}" signal; it is dropped:`, { err });
      return null;
    }
    return JSON.stringify({ w: envelope.w, t: envelope.t, n: envelope.n, at: envelope.at, r: key });
  }

  /** The latest signal number known of worker `w` is at least `n`. */
  private noteHeard(w: string, n: number): void {
    const heard = this.heardFrom.get(w) ?? 0;
    // Kept in the order they were last heard from, so the one let go of when
    // there are too many is the worker silent for longest: one that
    // restarted (a worker has a new id at every start) long enough ago that
    // nothing of it can still be on its way. The others keep their numbers.
    this.heardFrom.delete(w);
    this.heardFrom.set(w, Math.max(heard, n));
    if (this.heardFrom.size > (this.opts.maxWorkersHeard ?? MAX_WORKERS_HEARD)) {
      const silentLongest = this.heardFrom.keys().next().value;
      if (silentLongest !== undefined) this.heardFrom.delete(silentLongest);
    }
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
      if ('gap' in envelope) {
        // The signals given up on are numbered up to `n`: none of them is
        // delivered if it still arrives, whatever else has been heard from
        // that worker since (a question or an answer carries no number).
        if (envelope.n !== undefined) this.noteHeard(envelope.w, envelope.n);
        // In its place among the arrivals: before the signals that came with it.
        this.arrivals = this.arrivals.then(() => this.local.gap());
      } else if ('t' in envelope) {
        // A signal older than one already heard from its worker is one that
        // was given up on there and has arrived late, behind those sent
        // after it. The others were told to treat what they keep as stale
        // and have read things again since: what this one says is from
        // before that, and acting on it now would put the old back.
        if (envelope.n !== undefined) {
          if (envelope.n <= (this.heardFrom.get(envelope.w) ?? 0)) {
            log.warn(`a "${envelope.t}" signal arrived after later ones of the same worker and is not delivered`);
            continue;
          }
          this.noteHeard(envelope.w, envelope.n);
        }
        // And one that was long on its way, with nothing of its worker heard
        // since to tell it by, may be behind what ANOTHER worker has said
        // meanwhile. A notification arrives within milliseconds; one that
        // took longer than a send is waited for was given up on by its
        // sender. Not delivered: what is kept is treated as stale instead,
        // and read again as it is now.
        if (envelope.at !== undefined && this.now() - envelope.at > this.staleMs) {
          log.warn(`a "${envelope.t}" signal was ${Math.round((this.now() - envelope.at) / 1000)}s on its way and is not delivered; treating it as missed`);
          this.arrivals = this.arrivals.then(() => this.local.gap());
          continue;
        }
        void this.onSignal(envelope);
      } else if ('ask' in envelope) void this.onAsk(envelope);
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
          // Waited for within `ioMs` (see TIME above): arrivals are delivered in
          // order, so a fetch that is never answered would hold back every
          // signal after it, for the life of the process. Out of time it is
          // a signal missed, like one whose fetch failed.
          const key = envelope.r;
          payload = await this.io(() => this.opts.parked.get(key));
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
