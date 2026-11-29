/**
 * The in-flight guard: callers on ONE server-worker that ask for the same
 * work at the same moment share one run of it.
 *
 * It saves work; it excludes nothing. Two workers may each run the work at
 * once, so it fits only work that is safe to do twice (a read, an idempotent
 * fetch). Work that must not run twice at once takes a keyed lock.
 */
export interface IInFlight {
  /** `work()`'s result, shared with every caller that asks for `key` while it runs. */
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
  /** Whether `key` is running on this worker right now. */
  has(key: string): boolean;
}

export interface IInFlightGuards {
  /** A guard of its own key space, named for the state register. */
  create(name: string): IInFlight;
  declared(): readonly string[];
}
