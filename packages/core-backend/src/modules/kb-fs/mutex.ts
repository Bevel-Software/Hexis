import type { IKeyedLock, LockKind, LockOptions, LockRefused } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';
import { InProcessKeyedLock } from '../../shared/in-process-keyed-lock.js';
import { canonicalWorkspaceId } from '../../shared/workspace-id.js';

/**
 * Serializes async operations by key, for ONE kind of lock (see
 * `contracts/locks.ts`). Two `run(k, ...)` calls with the same key execute
 * sequentially in call order; different keys run independently.
 *
 * A handle, not the lock: the lock is the {@link IKeyedLock} it is given.
 * The server-worker's wiring gives every handle of a deployment the same
 * one, which is what makes a key exclusive across workers. Made with no
 * lock, a handle queues inside this process only: right for a suite, and a
 * private lock that the other workers cannot see anywhere else.
 */
export class WorkspaceMutex {
  private readonly locks: IKeyedLock;

  /**
   * @param kind Which lock of the deployment's order this handle takes. Default: the checkout lock, the
   *   kind this class was first written for and what a suite that passes nothing means.
   * @param locks The lock every worker shares. Default: one of this handle's own, inside this process.
   */
  constructor(
    protected readonly kind: LockKind = LOCKS.checkout,
    locks?: IKeyedLock,
  ) {
    this.locks = locks ?? new InProcessKeyedLock();
  }

  async run<T>(key: string, fn: () => Promise<T>, opts?: LockOptions): Promise<T> {
    return this.runAll([key], fn, opts);
  }

  /**
   * Reserve SEVERAL keys for one operation, atomically.
   *
   * Nesting `run(a, () => run(b, fn))` does NOT do this: between taking `a`
   * and taking `b` there is a gap in which another operation can take `b`,
   * finish, and release it, so an operation holding both keys can still be
   * interleaved with one holding just the second. For branch lifecycle that
   * gap is the whole bug: a change request being opened `Y -> X` would hold
   * one branch's key while the other was deleted out from under it.
   *
   * The lock takes the set as one request, so callers that do not nest need
   * no ordering discipline and cannot deadlock. Inside one process the whole
   * set is reserved in one step, and nothing is held while anything is
   * waited for. Across server-workers a key that another worker holds is
   * waited for while the keys before it are held; every worker asks for the
   * keys of a set in the same order, which is what keeps two such requests
   * from each holding what the other wants. NESTING two calls of the same kind is
   * the one way to reintroduce hold-and-wait. Under test the lock refuses it
   * (`LockOrderError`); in a deployment it reports it in the log and lets
   * the call through, so it is a fault to fix and not a guarantee to lean
   * on: hand the full key set to one `runAll` at the top.
   *
   * Duplicate keys collapse; the operation waits on each distinct key once.
   */
  async runAll<T>(keys: string[], fn: () => Promise<T>, opts?: LockOptions): Promise<T> {
    return this.locks.run(this.kind, keys, fn, opts);
  }

  /**
   * Run `fn` holding `key` together with any number of other shared holders,
   * unless a `run` holds the key or waits for it: then `fn` does not run and
   * the answer is `LOCK_REFUSED`. Never waits. A `run` on the key waits for
   * every shared holder to finish.
   */
  async tryShared<T>(key: string, fn: () => Promise<T>): Promise<T | LockRefused> {
    return this.locks.tryShared(this.kind, key, fn);
  }
}

/**
 * The lock on a CHECKOUT: one git operation at a time in one working copy.
 * Keys are workspace ids, taken in their canonical spelling: a route's
 * Express-decoded `:id` (`alice/feature`) and a tool's `alice%2Ffeature`
 * name the same clone and must queue on the same key, or a route's read
 * could run beside a tool's merge of the same checkout.
 * `canonicalWorkspaceId` collapses both to the encoded form every other
 * keyed store (the file locks, the pending commits) already uses.
 */
export class WorkspaceIdMutex extends WorkspaceMutex {
  /**
   * @param onGranted Run for each key, in its canonical spelling, once the exclusive hold on it is granted and
   *   before the holder's work: the deployment clears what a dead git process left in that checkout there
   *   (`leftoverIndexLockRemover`). Only for `run`/`runAll`: a shared holder is not alone in the checkout.
   */
  constructor(
    locks?: IKeyedLock,
    private readonly onGranted?: (key: string) => Promise<void>,
  ) {
    super(LOCKS.checkout, locks);
  }

  /** Exclusive holds this handle has been granted and that have not ended. */
  private holding = 0;
  private whenIdle: Array<() => void> = [];

  override async runAll<T>(keys: string[], fn: () => Promise<T>, opts?: LockOptions): Promise<T> {
    const canonical = keys.map(canonicalWorkspaceId);
    const onGranted = this.onGranted;
    return super.runAll(canonical, async () => {
      this.holding++;
      try {
        if (onGranted) for (const key of new Set(canonical)) await onGranted(key);
        return await fn();
      } finally {
        if (--this.holding === 0) for (const release of this.whenIdle.splice(0)) release();
      }
    }, opts);
  }

  /**
   * Resolves once no exclusive hold granted through this handle is still
   * running: at once when there is none. What must outlast every git command
   * of this process (its presence among the server processes) waits on this
   * before it goes, however long the last holder takes.
   */
  idle(): Promise<void> {
    if (this.holding === 0) return Promise.resolve();
    return new Promise((resolve) => this.whenIdle.push(resolve));
  }

  /** The same spelling as {@link runAll}, or a shared holder under one spelling would not be seen by a `run` under the other. */
  override async tryShared<T>(key: string, fn: () => Promise<T>): Promise<T | LockRefused> {
    return super.tryShared(canonicalWorkspaceId(key), fn);
  }
}
