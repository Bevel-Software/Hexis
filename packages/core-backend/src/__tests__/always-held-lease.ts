import type { ILease } from '../contracts/state/index.js';

/**
 * Test support: a lease that is always held and never lost, for a test that
 * runs a `once` job on a job runner of its own.
 */
export class AlwaysHeldLease implements ILease {
  readonly held = true;
  onGained(listener: () => void): () => void {
    void listener;
    return () => undefined;
  }
  onLost(listener: () => void): () => void {
    void listener;
    return () => undefined;
  }
}
