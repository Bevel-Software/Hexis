import { MemorySignal } from '../state-memory/index.js';

/**
 * Test support: several {@link MemorySignal}s joined as the workers of one
 * deployment, in one process. What a suite uses to show that a change made
 * on one worker reaches the others, without a database. Delivery to the
 * others is asynchronous, as it is across real workers; {@link settled}
 * waits for it.
 *
 * Built on what a signal offers any carrier (`relay`, `receive`, `gap`), the
 * same way the Postgres carrier is.
 */
export class MemorySignalHub {
  private readonly workers: MemorySignal[] = [];
  private pending: Promise<void> = Promise.resolve();

  /** A new worker on the hub. */
  join(workerId?: string): MemorySignal {
    const worker: MemorySignal = new MemorySignal({
      workerId,
      verifyPayloads: true,
      relay: ({ topic, payload }) => {
        const wire = JSON.stringify(payload ?? null);
        this.pending = this.pending.then(async () => {
          await Promise.resolve();
          for (const other of this.workers) other.receive(topic, JSON.parse(wire), worker.workerId);
        });
      },
    });
    // The hub sees every read a worker's followed copy makes, by standing
    // between the worker and whoever follows through it: so `settled` can
    // wait for them without the signal offering anything for tests.
    const follow = worker.follow.bind(worker);
    worker.follow = (topic, reread) =>
      follow(topic, () => {
        const reading = Promise.resolve()
          .then(reread)
          .finally(() => this.reading.delete(reading));
        this.reading.add(reading);
        return reading;
      });
    this.workers.push(worker);
    return worker;
  }

  /** The reads of followed copies under way, on any worker. */
  private readonly reading = new Set<Promise<void>>();

  /**
   * Resolves once every signal published so far has reached every worker,
   * and what the workers follow (`ISignal.follow`) has been read. A read may
   * publish in turn, and a delivery starts a read a moment later, so both
   * are waited for until a whole turn passes with nothing left of either.
   */
  async settled(): Promise<void> {
    for (;;) {
      const seen = this.pending;
      await seen;
      await Promise.allSettled([...this.reading]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (seen === this.pending && this.reading.size === 0) return;
    }
  }

  /** Read again what each worker follows and could not read: what the worker's catch-up job does on its timer. */
  retryFollowed(): void {
    for (const worker of this.workers) worker.retryFollowed();
  }

  /** Tell every worker it may have missed signals. */
  gapAll(): void {
    for (const worker of this.workers) worker.gap();
  }
}
