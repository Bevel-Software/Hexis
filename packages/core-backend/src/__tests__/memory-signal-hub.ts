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
      // Every other worker is asked at once and the first answer is taken,
      // as over the real carrier: one that never answers does not keep the
      // question from the one that can.
      askOthers: (topic, question) => {
        const wire = JSON.stringify(question ?? null);
        const others = this.workers.filter((other) => other !== worker);
        return new Promise<unknown>((resolve) => {
          let left = others.length;
          if (left === 0) resolve(undefined);
          for (const other of others) {
            void other
              .answerLocally(topic, JSON.parse(wire))
              .catch(() => undefined)
              .then((answer) => {
                if (answer !== undefined) resolve(JSON.parse(JSON.stringify(answer)));
                else if (--left === 0) resolve(undefined);
              });
          }
        });
      },
    });
    this.workers.push(worker);
    return worker;
  }

  /**
   * Resolves once every signal published so far has reached every worker,
   * and what the workers follow (`ISignal.follow`) has been read. A read may
   * publish in turn, so both are waited for until neither has anything left.
   */
  async settled(): Promise<void> {
    let seen: Promise<void> | null = null;
    while (seen !== this.pending) {
      seen = this.pending;
      await seen;
      await Promise.all(this.workers.map((worker) => worker.followedIdle()));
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
