/**
 * The shared signal: how something that happened on one server-worker
 * reaches the others.
 *
 * Several identical server-workers serve one deployment. A file saved on one
 * of them changes what all of them must answer, so every piece of state a
 * worker keeps for itself (a cache, the browser streams it holds) hears about
 * changes through this, never through a function call that only reaches the
 * worker it was made on.
 *
 * A listener says WHO must hear a topic when it subscribes:
 *
 *   - `every-worker`: each worker runs the listener, whichever worker
 *     published. What a cache and a browser stream want.
 *   - `origin-worker`: only the worker that published runs it. What a
 *     reaction with an effect wants (a repair that writes a file, a mail):
 *     run on every worker it would happen once per worker.
 *
 * On the publishing worker both kinds run before `publish` returns, in
 * subscription order, so a request that changed something reads its own
 * change on the way out. Other workers hear it soon after (milliseconds);
 * a request that lands on one of them in that window may still be answered
 * from before the change, as it would be if it had arrived a moment earlier.
 *
 * A payload crosses a process boundary, so it is plain JSON: no class
 * instance, no Date, no function, no undefined that must survive.
 */

/** A named kind of signal and the shape of its payload. Data only: declare one as a constant beside the code that publishes it. */
export interface SignalTopic<T> {
  readonly name: string;
  /** Never set. Carries the payload type. */
  readonly __payload?: T;
}

/** A question one worker asks and whichever worker can answer it does. Data only, like {@link SignalTopic}. */
export interface AskTopic<Q, A> {
  readonly name: string;
  /** Never set. Carry the question and answer types. */
  readonly __question?: Q;
  readonly __answer?: A;
}

export type SignalAudience = 'every-worker' | 'origin-worker';

/** Where a signal a listener receives was published. */
export interface SignalOrigin {
  /** The publishing worker's id. */
  readonly workerId: string;
  /** Whether that is this worker. */
  readonly local: boolean;
}

export type SignalListener<T> = (payload: T, origin: SignalOrigin) => void | Promise<void>;

/**
 * A copy this worker keeps of something the workers share, kept current (see
 * {@link ISignal.follow}).
 */
export interface Followed {
  /**
   * Resolve once a read that began after this call has succeeded. Waits for
   * a read under way first, so two never run at once; callers that ask
   * together share one read. Rejects when that read fails; the copy is then
   * also owed a read, which is made again without being asked.
   *
   * After {@link stop} it resolves without a read having been made: the copy
   * is no longer kept, and whoever stopped it is shutting down.
   */
  read(): Promise<void>;
  /** Stop following: nothing more is read, and a `read()` waiting for one resolves once the read under way has ended. */
  stop(): void;
}

export interface ISignal {
  /** This worker's id: unique per process start, so two runs of the same worker slot never share one. */
  readonly workerId: string;

  /**
   * Tell every worker. Listeners on this worker have run when this returns
   * (a promise one answers is not awaited); other workers hear it afterwards.
   * A listener that fails, or a database that cannot carry the signal, is
   * logged and never thrown to the publisher. One thing is thrown, and only
   * under test: a payload that is not plain JSON, which would not arrive at
   * another worker as it was sent. That is a fault in the publishing code,
   * and the suite is where it should stop.
   */
  publish<T>(topic: SignalTopic<T>, payload: T): void;

  /** Listen to a topic. Answers the unsubscribe. */
  on<T>(topic: SignalTopic<T>, audience: SignalAudience, listener: SignalListener<T>): () => void;

  /**
   * Called when this worker may have missed signals from the others (its
   * connection to them dropped and came back). Whoever keeps state fed by
   * signals treats everything it holds as stale: a cache drops all of it, a
   * browser stream is told to refetch. Answers the unsubscribe.
   */
  onGap(listener: () => void): () => void;

  /**
   * Keep a copy of something the workers share current. THE way a worker
   * holds state that another worker can change and that it cannot simply
   * drop: the truth is stored where every worker reads it (a shared store,
   * a table), `topic` is published by whoever changed it, and `reread` reads
   * the truth and puts it in this worker's copy.
   *
   * `reread` runs when another worker publishes `topic`, when signals may
   * have been missed ({@link onGap}), and, when it failed, again until it
   * succeeds. One at a time: a reason to read that arrives during a read
   * makes it read once more afterwards, so the copy is never left older
   * than the last reason. Nothing is read for this worker's own publish: it
   * wrote the truth and has it.
   *
   * The topic's payload is not handed to `reread`, and must not be needed:
   * a signal can arrive late, twice, or after a newer one, and a copy made
   * from what the signal carried would be set back by it. A copy made by
   * reading cannot be: every read is of the truth as it is then.
   */
  follow<T>(topic: SignalTopic<T>, reread: () => Promise<void>): Followed;

  /**
   * Ask the worker that can answer. Tries this worker's own responder first;
   * when it has none, or it answers undefined, asks the others and takes the
   * first answer. Undefined when nobody answered within the time limit
   * (default 2 s).
   */
  ask<Q, A>(topic: AskTopic<Q, A>, question: Q, opts?: { timeoutMs?: number }): Promise<A | undefined>;

  /**
   * Answer questions on a topic. A responder answers undefined for a
   * question that is not its to answer (the browser stream it names is held
   * by another worker). Answers the unsubscribe.
   */
  answer<Q, A>(topic: AskTopic<Q, A>, responder: (question: Q) => A | undefined | Promise<A | undefined>): () => void;
}
