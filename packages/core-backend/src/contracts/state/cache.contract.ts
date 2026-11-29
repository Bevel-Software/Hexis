import type { SignalTopic } from './signal.contract.js';

/**
 * A worker's cache: something a server-worker remembers to avoid reading it
 * again, declared together with what makes it stale.
 *
 * Each worker has its own copy. That is safe only when every change that
 * makes the copy wrong reaches every worker, so a cache names the signals
 * that drop it, and which entries each one drops. A cache dropped by a plain
 * function call is dropped on the worker that made the call and stays stale
 * on the others.
 *
 * What a cache gets for free: it is dropped whole when the worker may have
 * missed signals, a value fetched across a drop is not stored, and it never
 * rebuilds on a signal, only when something next reads it.
 */

/** What one signal does to a cache. */
export interface CacheDropRule<T = never> {
  readonly topic: SignalTopic<T>;
  /**
   * The keys this signal makes stale, `'all'` for the whole cache, or an
   * empty list for none. Without it every signal on the topic drops the
   * whole cache.
   */
  readonly keys?: (payload: T) => readonly string[] | 'all';
}

export interface CacheDeclaration {
  /** Unique in the deployment. Lowercase words and dashes. */
  readonly name: string;
  /** An entry older than this reads as absent. Without it entries live until dropped. */
  readonly ttlMs?: number;
  /** Keep at most this many entries, dropping the least recently used. Without it the cache is unbounded: say why at the declaration. */
  readonly maxEntries?: number;
  /**
   * The signals that drop it. An empty list is a statement: nothing that
   * happens on another worker can make an entry wrong (it is keyed by a
   * commit, or only its lifetime bounds it).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a list of rules over different payloads
  readonly dropOn: ReadonlyArray<CacheDropRule<any>>;
}

/** Taken before a fetch and handed back with its result, so a result fetched across a drop is not stored. */
export type CacheToken = number;

export interface IWorkerCache<V> {
  get(key: string): V | undefined;
  /** Take a token BEFORE starting the fetch whose result you will {@link set}. */
  begin(): CacheToken;
  /** Store a value fetched under `token`. Discarded when anything was dropped since the token was taken. */
  set(key: string, value: V, token: CacheToken): void;
  /**
   * The cached value, or `load()`'s, stored under the rules above. Callers
   * asking for the same key while one load runs share that load.
   */
  getOrLoad(key: string, load: () => Promise<V>): Promise<V>;
  /** Drop one entry on THIS worker. For the worker's own knowledge that an entry is wrong; a change others must hear about is a signal. */
  drop(key: string): void;
  /** Drop every entry on this worker. */
  dropAll(): void;
  /** How many entries it holds. */
  readonly size: number;
}

export interface ICaches {
  create<V>(declaration: CacheDeclaration): IWorkerCache<V>;
  /** Every cache created, for the state register. */
  declared(): ReadonlyArray<{ name: string; ttlMs?: number; maxEntries?: number; dropOn: readonly string[] }>;
}
