/**
 * The keyed lock: one holder at a time per key, across every server-worker.
 *
 * Work that changes something shared on disk (git in one checkout, the
 * repository's configuration, one file's bytes) runs under a lock named by
 * the thing it changes. Other keys are not held up, and neither is anything
 * that only reads.
 *
 * HOW DEADLOCK IS KEPT OUT. Four rules, the first two checked by the lock
 * itself on every call:
 *
 *   1. Kinds have a fixed order ({@link LockKind.rank}). While holding a
 *      lock, a caller may only ask for a kind of a HIGHER rank. Asking for
 *      the same or a lower one is a bug in the caller, and what the lock does
 *      about it depends on where it runs. Under test it is refused
 *      ({@link LockOrderError}), so the suite finds it. In a deployment it is
 *      logged as an error and LET THROUGH: an out-of-order request deadlocks
 *      only if it meets its counterpart at the same moment, and refusing
 *      every such request would fail work that would have gone through.
 *      Rule 3 bounds the case where it does meet it. `tryShared` is outside
 *      this rule: it never waits, so it cannot be half of a deadlock.
 *   2. All keys of one kind are taken in ONE call. An operation that needs
 *      two branches passes both; the lock takes them in a fixed order, so
 *      nothing holds one while waiting for the other.
 *   3. Every wait has a time limit ({@link LockWaitTimeoutError}).
 *   4. Nothing holds a lock across a model call or a run: locks cover git
 *      work and short bookkeeping. This one is the caller's to keep.
 */

/** A kind of lock: what it protects, and where it sits in the order. Data only. */
export interface LockKind {
  /** Unique, and part of the key that is locked: `checkout`, `branch`, … */
  readonly name: string;
  /** Position in the lock order. A holder may only ask for a kind with a higher rank. */
  readonly rank: number;
  /** How long a caller waits for this kind before giving up. Default 10 minutes. */
  readonly waitMs?: number;
}

/** A caller asked for a lock out of order: it holds `holding` and asked for `asked`. A bug in the caller. */
export class LockOrderError extends Error {
  constructor(
    readonly holding: string,
    readonly asked: string,
  ) {
    super(
      `Lock order: asked for a "${asked}" lock while holding a "${holding}" lock. ` +
        'A holder may only ask for a kind with a higher rank, and all keys of one kind are taken in one call ' +
        '(see contracts/state/keyed-lock.contract.ts).',
    );
    this.name = 'LockOrderError';
  }
}

/** The lock was not free within the time limit. */
export class LockWaitTimeoutError extends Error {
  /** Read by the HTTP error mapper: the caller may try again. */
  readonly status = 503;
  constructor(
    readonly kind: string,
    readonly keys: readonly string[],
    readonly waitedMs: number,
  ) {
    // The keys are NOT in the message: it goes to the caller as the 503's
    // body, and a key can be a path on the server's disk or another
    // account's id. They are on the error, for the log.
    super(`Timed out after ${waitedMs}ms waiting for the ${kind} lock. Something else is holding it; try again.`);
    this.name = 'LockWaitTimeoutError';
  }
}

export interface LockOptions {
  /** Overrides the kind's wait limit for this call. */
  waitMs?: number;
}

/** What {@link IKeyedLock.tryShared} answers when the key is exclusively held or being waited for. */
export const LOCK_REFUSED: unique symbol = Symbol('lock-refused');
export type LockRefused = typeof LOCK_REFUSED;

export interface IKeyedLock {
  /**
   * Run `fn` as the only holder of every key in `keys`, across all workers.
   * Waits for the keys in arrival order on this worker. The lock is released
   * however `fn` ends.
   */
  run<T>(kind: LockKind, keys: readonly string[], fn: () => Promise<T>, opts?: LockOptions): Promise<T>;

  /**
   * Run `fn` holding `key` together with any number of other shared holders,
   * and with no exclusive one. Never waits: when a {@link run} holds the key,
   * or is waiting for it, the answer is {@link LOCK_REFUSED} and `fn` does
   * not run. An exclusive `run` on the key waits until every shared holder
   * has finished.
   *
   * For "many may do this, unless the thing is being taken away": saving
   * into a branch, against deleting it.
   */
  tryShared<T>(kind: LockKind, key: string, fn: () => Promise<T>): Promise<T | LockRefused>;
}
