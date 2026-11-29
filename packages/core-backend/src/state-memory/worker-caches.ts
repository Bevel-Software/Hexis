import type {
  CacheDeclaration,
  CacheToken,
  ICaches,
  ISignal,
  IWorkerCache,
} from '../contracts/state/index.js';

const NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The caches of one server-worker. Each lives in this worker's memory and
 * is dropped by the signals its declaration names, whichever worker
 * published them, and whole when this worker may have missed some. The same
 * class serves a deployment of one worker and of several: what differs is
 * the signal it is given.
 */
export class WorkerCaches implements ICaches {
  private readonly made = new Map<string, { declaration: CacheDeclaration; cache: WorkerCache<unknown> }>();

  constructor(
    private readonly signal: ISignal,
    private readonly now: () => number = Date.now,
  ) {}

  create<V>(declaration: CacheDeclaration): IWorkerCache<V> {
    if (!NAME.test(declaration.name)) {
      throw new Error(`A cache's name is lowercase words and dashes; got "${declaration.name}"`);
    }
    if (this.made.has(declaration.name)) {
      throw new Error(`Two caches are named "${declaration.name}"; a cache's name is unique in the deployment`);
    }
    const cache = new WorkerCache<V>(declaration, this.now);
    for (const rule of declaration.dropOn) {
      this.signal.on(rule.topic, 'every-worker', (payload) => {
        const keys = rule.keys ? rule.keys(payload as never) : 'all';
        if (keys === 'all') cache.dropAll();
        else for (const key of keys) cache.drop(key);
      });
    }
    this.signal.onGap(() => cache.dropAll());
    this.made.set(declaration.name, { declaration, cache: cache as WorkerCache<unknown> });
    return cache;
  }

  declared(): ReadonlyArray<{ name: string; ttlMs?: number; maxEntries?: number; dropOn: readonly string[] }> {
    return [...this.made.values()]
      .map(({ declaration }) => ({
        name: declaration.name,
        ...(declaration.ttlMs === undefined ? {} : { ttlMs: declaration.ttlMs }),
        ...(declaration.maxEntries === undefined ? {} : { maxEntries: declaration.maxEntries }),
        dropOn: declaration.dropOn.map((rule) => rule.topic.name).sort(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

class WorkerCache<V> implements IWorkerCache<V> {
  /** Insertion order is recency order: a read moves its entry to the end. */
  private readonly entries = new Map<string, { at: number; value: V }>();
  private readonly loading = new Map<string, Promise<V>>();
  /** Bumped by every drop. A value fetched under an older number is not stored. */
  private generation = 0;

  constructor(
    private readonly declaration: CacheDeclaration,
    private readonly now: () => number,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.declaration.ttlMs !== undefined && this.now() - entry.at >= this.declaration.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    if (this.declaration.maxEntries !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry.value;
  }

  begin(): CacheToken {
    return this.generation;
  }

  set(key: string, value: V, token: CacheToken): void {
    if (token !== this.generation) return;
    this.entries.delete(key);
    this.entries.set(key, { at: this.now(), value });
    const max = this.declaration.maxEntries;
    if (max !== undefined) {
      while (this.entries.size > max) {
        const oldest = this.entries.keys().next();
        if (oldest.done) break;
        this.entries.delete(oldest.value);
      }
    }
  }

  getOrLoad(key: string, load: () => Promise<V>): Promise<V> {
    const cached = this.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const running = this.loading.get(key);
    if (running) return running;
    const token = this.begin();
    const loading = load()
      .then((value) => {
        this.set(key, value, token);
        return value;
      })
      .finally(() => {
        if (this.loading.get(key) === loading) this.loading.delete(key);
      });
    this.loading.set(key, loading);
    return loading;
  }

  drop(key: string): void {
    // Any drop moves the generation: a fetch in flight for another key may
    // have read what this drop is about, and one counter cannot tell.
    this.generation++;
    this.entries.delete(key);
    // Every load in flight, for the same reason: none of them will be kept
    // (the generation moved), so none may be joined by a caller who arrives
    // after this drop and is owed a value read after it.
    this.loading.clear();
  }

  dropAll(): void {
    this.generation++;
    this.entries.clear();
    this.loading.clear();
  }
}
