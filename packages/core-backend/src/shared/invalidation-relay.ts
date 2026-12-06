import type { ISignal, SignalTopic } from '../contracts/state/index.js';

/**
 * Carries "what you remember of this is stale" from the server-worker where
 * something changed to the others.
 *
 * A service that remembers something (a parsed model, a catalogue) drops it
 * when a write makes it wrong. That drop is a function call, so it reaches
 * the copy on the worker the write happened on and no other. A service that
 * owns such a memory gives it one of these: its own `invalidate` drops its
 * copy and then {@link announce}s, and every other worker's instance drops
 * its copy on hearing it. When a worker may have missed announcements, it
 * drops everything.
 *
 * Without a signal (a suite, a single worker) announcing does nothing, and
 * the service behaves as it did.
 */
export class InvalidationRelay<K> {
  /**
   * @param topic What this memory's announcements are called. One topic per memory.
   * @param dropLocal Drop this worker's copy of what `key` names. Must NOT announce: it runs on hearing an announcement.
   * @param dropAll Drop this worker's whole copy.
   */
  constructor(
    private readonly signal: ISignal | undefined,
    private readonly topic: SignalTopic<K>,
    dropLocal: (key: K) => void,
    dropAll: () => void,
  ) {
    signal?.on(topic, 'every-worker', (key, origin) => {
      // The announcing worker dropped its own copy before it announced.
      if (!origin.local) dropLocal(key);
    });
    signal?.onGap(dropAll);
  }

  /** Tell the other workers to drop their copy of what `key` names. The caller has dropped its own. */
  announce(key: K): void {
    this.signal?.publish(this.topic, key);
  }
}
