/**
 * The lease: which ONE server-worker does the work that must not be done
 * twice at once (draining the commit queue, the timed sweeps, the upkeep at
 * start).
 *
 * Every worker asks for it; one holds it. When the holder stops or dies,
 * another takes it within seconds. A domain module never sees the lease: it
 * declares a job as `once` (see `job.contract.ts`) and the server-worker
 * runs that job only while it holds this.
 */
export interface ILease {
  /** Whether this worker holds the lease right now. */
  readonly held: boolean;
  /** Called each time this worker takes the lease. Answers the unsubscribe. */
  onGained(listener: () => void): () => void;
  /**
   * Called when this worker stops holding it: lost (the connection that held
   * it dropped) or given up. `held` is already false. Answers the unsubscribe.
   */
  onLost(listener: () => void): () => void;
}
