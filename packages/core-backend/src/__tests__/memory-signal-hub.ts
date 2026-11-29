import { MemorySignal } from '../state-memory/index.js';

/**
 * Test support: several {@link MemorySignal}s joined as the workers of one
 * deployment, in one process. What a suite uses to show that a change made
 * on one worker reaches the others, without a database. Delivery to the
 * others is asynchronous, as it is across real workers; {@link settled}
 * waits for it.
 *
 * Built on what a signal offers any carrier (`relay`, `askOthers`, `receive`,
 * `answerLocally`, `gap`), the same way the Postgres carrier is.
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
      askOthers: async (topic, question) => {
        const wire = JSON.stringify(question ?? null);
        for (const other of this.workers) {
          if (other === worker) continue;
          const answer = await other.answerLocally(topic, JSON.parse(wire));
          if (answer !== undefined) return JSON.parse(JSON.stringify(answer));
        }
        return undefined;
      },
    });
    this.workers.push(worker);
    return worker;
  }

  /** Resolves once every signal published so far has reached every worker. */
  async settled(): Promise<void> {
    let seen: Promise<void> | null = null;
    while (seen !== this.pending) {
      seen = this.pending;
      await seen;
    }
  }

  /** Tell every worker it may have missed signals. */
  gapAll(): void {
    for (const worker of this.workers) worker.gap();
  }
}
