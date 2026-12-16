import { cacheBuild, type CacheName } from './cache-build.js';

/**
 * The ONE tiny TTL cache for single-value catalog caches (tool manuals, skills):
 * hold a value for `ttlMs`, drop it on `invalidate()`, and share one load at a
 * time through `getOrLoad()`. Caches that need more (per-key entries, generation
 * guards: kb-graph, access-control) deliberately keep their own.
 */
export class TtlCache<T> {
  private entry: { at: number; value: T } | null = null;
  /**
   * Bumped by every `invalidate()`. A fetch carries the value this had when it
   * started, and `set` refuses a value whose fetch straddled a drop — see there.
   */
  private generation = 0;
  private inFlight: { generation: number; promise: Promise<T> } | null = null;

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
    private readonly workspaceId?: () => string | undefined,
  ) {}

  /** Read a fresh value without starting a load. */
  get(): T | null {
    if (this.entry && this.now() - this.entry.at < this.ttlMs) return this.entry.value;
    return null;
  }

  /** Return an expired value while one load refreshes it, unless the caller needs a fresh value. */
  getOrLoad(
    name: CacheName,
    loader: () => Promise<{ value: T; store: boolean }>,
    options?: { fresh?: boolean },
  ): Promise<T> {
    const cached = this.get();
    if (cached !== null) return Promise.resolve(cached);
    const stale = options?.fresh ? null : this.entry;
    if (this.inFlight?.generation === this.generation) {
      return stale ? Promise.resolve(stale.value) : this.inFlight.promise;
    }

    const token = this.begin();
    // Defer the loader until the shared promise is registered, including synchronous throws.
    const promise = cacheBuild({ cache: name, workspaceId: this.workspaceId?.(), generation: token },
      () => Promise.resolve().then(loader))
      .then(({ value, store }) => {
        if (store) this.set(value, token);
        return value;
      })
      .finally(() => {
        if (this.inFlight?.promise === promise) this.inFlight = null;
      });
    this.inFlight = { generation: token, promise };
    if (!stale) return promise;
    // cacheBuild logs the failure. No caller waits for this promise yet.
    void promise.catch(() => {});
    return Promise.resolve(stale.value);
  }

  /**
   * Take a token BEFORE starting the fetch whose result you will `set`.
   *
   * Every caller of this cache reads the disk across an `await`, and the whole
   * point of `invalidate()` is that it fires during exactly that window: the
   * merge pulls the new tree in while a catalog read that started on the old
   * one is still in flight. Without a token that late `set` wins, and the cache
   * holds the PRE-invalidation scan for a fresh full TTL — the drop silently
   * undone, and the staleness it existed to prevent restored.
   */
  begin(): number {
    return this.generation;
  }

  /**
   * Store a value fetched under `token`. Required, not optional: a caller that
   * could forget it is a caller that reintroduces the race above, and there are
   * few enough call sites to make the token cheap.
   *
   * A stale token means an `invalidate()` landed mid-fetch, so this value
   * describes a tree that is already gone: it is DISCARDED rather than stored.
   * The fetcher still returns it to its own caller — that read is merely as old
   * as the moment it started, which is true of any read — but the next caller
   * re-scans instead of inheriting it.
   */
  set(value: T, token: number): void {
    if (token !== this.generation) return;
    this.entry = { at: this.now(), value };
  }

  invalidate(): void {
    this.entry = null;
    this.inFlight = null;
    this.generation++;
  }
}
