/**
 * The shared store: small records every server-worker reads and writes.
 *
 * For state a request leaves behind for a LATER request, which may land on
 * another worker: a pending upload, a one-time link, a counter of sign-in
 * attempts. A `Map` on a service holds such a record on one worker only;
 * the request that comes back for it is answered "not found" by the others.
 *
 * Values are plain JSON. A record may carry a lifetime, after which it reads
 * as absent.
 */

/** A named store and the shape of its values. Data only: declare one as a constant beside the code that owns it. */
export interface StoreDeclaration<V> {
  /** Unique in the deployment. Lowercase words and dashes. */
  readonly name: string;
  /** Never set. Carries the value type. */
  readonly __value?: V;
}

export interface StoreWriteOptions {
  /** How long the record lives. Without it the record stays until deleted. */
  ttlMs?: number;
}

export interface ISharedStore<V> {
  get(key: string): Promise<V | undefined>;
  set(key: string, value: V, opts?: StoreWriteOptions): Promise<void>;
  /** Write only when no live record holds the key. True when this call wrote it. */
  setIfAbsent(key: string, value: V, opts?: StoreWriteOptions): Promise<boolean>;
  /** True when a live record was removed. */
  delete(key: string): Promise<boolean>;
  /** Read and remove in one step: of two callers, one gets the record. */
  take(key: string): Promise<V | undefined>;
  /**
   * Read, change and write back as one step, with no other writer of this key
   * in between. `change` gets the live record (undefined when absent) and
   * answers the new one, or undefined to remove it. It may be called again
   * when the write lost a race, so it must not have effects of its own.
   * Answers what was written.
   *
   * A record that was there keeps the lifetime it had unless `opts.ttlMs`
   * gives it a new one; a record this call creates lives for `opts.ttlMs`,
   * or until deleted.
   */
  update(key: string, change: (current: V | undefined) => V | undefined, opts?: StoreWriteOptions): Promise<V | undefined>;
  /** Every live record. For a sweep or a listing, not a request path. */
  entries(): Promise<Array<[key: string, value: V]>>;
}

/** One window of a counter: how many were counted, and when the window ends. */
export interface CounterWindow {
  count: number;
  /** Epoch milliseconds. */
  resetAt: number;
}

/**
 * A counter per key over a fixed window, shared by every worker: "at most N
 * attempts per address per quarter hour".
 */
export interface ISharedCounter {
  /** Count one in the key's current window, opening a window of `windowMs` when there is none. Answers the window after counting. */
  increment(key: string, windowMs: number): Promise<CounterWindow>;
  /** The key's current window, without counting. Undefined when there is none. */
  peek(key: string): Promise<CounterWindow | undefined>;
  /** Forget the key's window. */
  reset(key: string): Promise<void>;
}

export interface ISharedState {
  store<V>(declaration: StoreDeclaration<V>): ISharedStore<V>;
  counter(declaration: StoreDeclaration<CounterWindow>): ISharedCounter;
  /** Remove records whose lifetime has passed. The server-worker runs it on a timer; reads never return an expired record either way. */
  sweepExpired(): Promise<number>;
}
