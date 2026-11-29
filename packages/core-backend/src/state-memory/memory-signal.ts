import { randomBytes } from 'node:crypto';
import type {
  AskTopic,
  ISignal,
  SignalAudience,
  SignalListener,
  SignalOrigin,
  SignalTopic,
} from '../contracts/state/index.js';
import { callFireAndForget } from '../shared/fire-and-forget.js';
import { logger } from '../shared/logging.js';

const log = logger('signal');

/** A fresh worker id: unique per process start. `slot` is the supervisor's number for the worker, when there is one. */
export function newWorkerId(slot?: string | number): string {
  const nonce = randomBytes(4).toString('hex');
  return slot === undefined || slot === '' ? `w-${nonce}` : `w${slot}-${nonce}`;
}

/** What a transport carries to the other workers for a published signal. */
export interface OutgoingSignal {
  topic: string;
  payload: unknown;
}

export interface MemorySignalOptions {
  workerId?: string;
  /**
   * Carries a published signal to the other workers. Absent: this worker is
   * the only one, and publishing ends with its own listeners.
   */
  relay?: (signal: OutgoingSignal) => void;
  /** Asks the other workers a question no responder here answered. Absent: nobody else to ask. */
  askOthers?: (topic: string, question: unknown, timeoutMs: number) => Promise<unknown>;
  /**
   * Refuse a payload that does not survive JSON, where it is published. On
   * in tests, so a payload that would arrive different on another worker
   * fails in the suite of the code that publishes it.
   */
  verifyPayloads?: boolean;
}

interface Subscription {
  audience: SignalAudience;
  listener: SignalListener<unknown>;
}

const DEFAULT_ASK_TIMEOUT_MS = 2_000;
/** What a question's time limit resolves to, told apart from every answer. */
const OUT_OF_TIME: unique symbol = Symbol('out-of-time');

/**
 * The signal inside one process: listeners run where the signal is
 * published. On its own it is the whole signal for a deployment of one
 * worker. An implementation that spans workers builds on it: it passes
 * `relay` and `askOthers`, and hands what arrives from the others to
 * {@link receive}, {@link answerLocally} and {@link gap}.
 */
export class MemorySignal implements ISignal {
  readonly workerId: string;
  private readonly subscriptions = new Map<string, Set<Subscription>>();
  private readonly gapListeners = new Set<() => void>();
  private readonly responders = new Map<string, Set<(question: unknown) => unknown>>();

  constructor(private readonly opts: MemorySignalOptions = {}) {
    this.workerId = opts.workerId ?? newWorkerId();
  }

  publish<T>(topic: SignalTopic<T>, payload: T): void {
    if (this.opts.verifyPayloads) assertPlainJson(topic.name, payload);
    this.deliver(topic.name, payload, { workerId: this.workerId, local: true });
    if (!this.opts.relay) return;
    try {
      this.opts.relay({ topic: topic.name, payload });
    } catch (err) {
      log.error(`could not send the "${topic.name}" signal to the other workers:`, { err });
    }
  }

  on<T>(topic: SignalTopic<T>, audience: SignalAudience, listener: SignalListener<T>): () => void {
    const subscription: Subscription = { audience, listener: listener as SignalListener<unknown> };
    const set = this.subscriptions.get(topic.name) ?? new Set<Subscription>();
    set.add(subscription);
    this.subscriptions.set(topic.name, set);
    return () => {
      set.delete(subscription);
      if (set.size === 0 && this.subscriptions.get(topic.name) === set) this.subscriptions.delete(topic.name);
    };
  }

  onGap(listener: () => void): () => void {
    this.gapListeners.add(listener);
    return () => this.gapListeners.delete(listener);
  }

  async ask<Q, A>(topic: AskTopic<Q, A>, question: Q, opts: { timeoutMs?: number } = {}): Promise<A | undefined> {
    // ONE time limit for the whole question, kept HERE: this worker's own
    // responders are under it, and so are the other workers, whatever carries
    // the question to them. A responder that never answers, here or there,
    // would otherwise hold the asker for ever, whatever limit it gave.
    const timeoutMs = opts.timeoutMs ?? DEFAULT_ASK_TIMEOUT_MS;
    // By a clock that only goes forward: the wall clock can be set back in
    // the middle of a question, and the time left would then come out longer
    // than the limit.
    const startedAt = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outOfTime = new Promise<typeof OUT_OF_TIME>((resolve) => {
      timer = setTimeout(() => resolve(OUT_OF_TIME), timeoutMs);
    });
    const asked = (async (): Promise<unknown> => {
      const local = await this.answerLocally(topic.name, question);
      if (local !== undefined || !this.opts.askOthers) return local;
      // What is left of the limit is all the carrier is told it has.
      const left = timeoutMs - (performance.now() - startedAt);
      if (left <= 0) return undefined;
      try {
        return await this.opts.askOthers(topic.name, question, left);
      } catch (err) {
        log.warn(`asking the other workers "${topic.name}" failed:`, { err });
        return undefined;
      }
    })();
    try {
      const answer = await Promise.race([asked, outOfTime]);
      return answer === OUT_OF_TIME ? undefined : (answer as A | undefined);
    } finally {
      clearTimeout(timer);
    }
  }

  answer<Q, A>(topic: AskTopic<Q, A>, responder: (question: Q) => A | undefined | Promise<A | undefined>): () => void {
    const set = this.responders.get(topic.name) ?? new Set<(question: unknown) => unknown>();
    const entry = responder as (question: unknown) => unknown;
    set.add(entry);
    this.responders.set(topic.name, set);
    return () => {
      set.delete(entry);
      if (set.size === 0 && this.responders.get(topic.name) === set) this.responders.delete(topic.name);
    };
  }

  /** A signal another worker published: run this worker's `every-worker` listeners. */
  receive(topic: string, payload: unknown, fromWorkerId: string): void {
    if (fromWorkerId === this.workerId) return;
    this.deliver(topic, payload, { workerId: fromWorkerId, local: false });
  }

  /** The first defined answer of this worker's responders to a question, or undefined. */
  async answerLocally(topic: string, question: unknown): Promise<unknown> {
    for (const responder of this.responders.get(topic) ?? []) {
      try {
        const answer = await responder(question);
        if (answer !== undefined) return answer;
      } catch (err) {
        log.error(`a responder for "${topic}" failed:`, { err });
      }
    }
    return undefined;
  }

  /** This worker may have missed signals: tell everyone who keeps state fed by them. */
  gap(): void {
    for (const listener of [...this.gapListeners]) {
      try {
        listener();
      } catch (err) {
        log.error('a signal-gap listener failed:', { err });
      }
    }
  }

  /** Topic name to the audiences listening, for the state register. */
  listening(): Array<{ topic: string; audience: SignalAudience; listeners: number }> {
    const rows: Array<{ topic: string; audience: SignalAudience; listeners: number }> = [];
    for (const [topic, set] of this.subscriptions) {
      for (const audience of ['every-worker', 'origin-worker'] as const) {
        const listeners = [...set].filter((s) => s.audience === audience).length;
        if (listeners > 0) rows.push({ topic, audience, listeners });
      }
    }
    return rows.sort((a, b) => a.topic.localeCompare(b.topic) || a.audience.localeCompare(b.audience));
  }

  private deliver(topic: string, payload: unknown, origin: SignalOrigin): void {
    for (const { audience, listener } of [...(this.subscriptions.get(topic) ?? [])]) {
      if (audience === 'origin-worker' && !origin.local) continue;
      callFireAndForget((p: unknown) => listener(p, origin), payload, log, `a listener of the "${topic}" signal failed:`);
    }
  }
}

function assertPlainJson(topic: string, payload: unknown): void {
  let copy: unknown;
  try {
    copy = payload === undefined ? undefined : JSON.parse(JSON.stringify(payload));
  } catch (err) {
    throw new Error(`The "${topic}" signal's payload is not plain JSON: ${String(err)}`);
  }
  if (!sameJson(payload, copy)) {
    throw new Error(
      `The "${topic}" signal's payload does not survive JSON (a Date, a class instance, a Map or an undefined ` +
        'that matters): another worker would receive something different.',
    );
  }
}

/** Deep equality as JSON sees values; a key holding undefined equals an absent key. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameJson(item === undefined ? null : item, b[i]));
  }
  const proto = Object.getPrototypeOf(a);
  if (proto !== Object.prototype && proto !== null) return false;
  const left = Object.entries(a as Record<string, unknown>).filter(([, v]) => v !== undefined);
  const right = b as Record<string, unknown>;
  return left.length === Object.keys(right).length && left.every(([k, v]) => sameJson(v, right[k]));
}

/**
 * Several {@link MemorySignal}s joined as the workers of one deployment, in
 * one process: what a suite uses to show that a change made on one worker
 * reaches the others, without a database. Delivery to the others is
 * asynchronous, as it is across real workers; {@link settled} waits for it.
 */
export class MemorySignalHub {
  private readonly workers: MemorySignal[] = [];
  private pending: Promise<void> = Promise.resolve();

  /** A new worker on the hub. */
  join(workerId?: string): MemorySignal {
    const worker: MemorySignal = new MemorySignal({
      workerId,
      verifyPayloads: true,
      relay: ({ topic, payload }) => {
        const wire = JSON.stringify(payload ?? null);
        this.pending = this.pending.then(async () => {
          await Promise.resolve();
          for (const other of this.workers) other.receive(topic, JSON.parse(wire), worker.workerId);
        });
      },
      askOthers: async (topic, question) => {
        const wire = JSON.stringify(question ?? null);
        for (const other of this.workers) {
          if (other === worker) continue;
          const answer = await other.answerLocally(topic, JSON.parse(wire));
          if (answer !== undefined) return JSON.parse(JSON.stringify(answer));
        }
        return undefined;
      },
    });
    this.workers.push(worker);
    return worker;
  }

  /** Resolves once every signal published so far has reached every worker. */
  async settled(): Promise<void> {
    let seen: Promise<void> | null = null;
    while (seen !== this.pending) {
      seen = this.pending;
      await seen;
    }
  }

  /** Tell every worker it may have missed signals. */
  gapAll(): void {
    for (const worker of this.workers) worker.gap();
  }
}
