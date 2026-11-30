import type { Followed, ISharedState, ISignal } from '../contracts/state/index.js';

/**
 * SOMETHING ONE SERVER-WORKER APPLIES TO ITS RUNNING GRAPH, APPLIED ON ALL
 * OF THEM: the way the deployment has its repository, the branch model, the
 * folder names.
 *
 * Each worker has a graph of its own, and the save that applies such a value
 * is served by one of them. Told to the others as a signal that CARRIED the
 * value, it could arrive late, after a newer one from another worker, and
 * put the old value back; or not arrive, and never be made good.
 *
 * So what was applied is ONE RECORD, where every worker reads it, and a
 * signal that says only that the record changed:
 *
 *   - The worker that applies a value writes the record ({@link applied}).
 *     Every write of it goes through the record's lock, so the database puts
 *     the writes in an order and numbers them: of two saves on two workers,
 *     one is the later for every worker, and no worker's clock is asked.
 *   - Every other worker reads the record when it is told the record
 *     changed, when it may have missed being told, and until the read
 *     succeeds (`ISignal.follow`). It applies a value only from a record
 *     later than the one it has. A telling that arrives late, twice, or
 *     after a newer one therefore changes nothing: the read it starts finds
 *     the record as it is.
 *
 * What a worker STARTS with is not this record but its own configuration, as
 * it always was. The record's number is noted before that configuration is
 * read ({@link begin}), and whatever is applied after that is taken when the
 * worker starts following ({@link follow}).
 */
export class AppliedEverywhere<T> {
  /** The number of the record this worker's value is from, or was last seen at. */
  private known = 0;
  /** A value this worker applied and has not yet written to the record. */
  private unwritten: { value: T } | null = null;
  /** Whether what the others apply is taken yet: from {@link follow} on. */
  private taking = false;
  /**
   * The ONE queue everything here goes through, from the start: a write of
   * this worker's value and a read of another's are never two at once, and
   * two writes of this worker's leave in the order they were applied.
   */
  private readonly followed: Followed;

  /**
   * @param name What is applied, as the name of its record and of its signal: lowercase words and dashes.
   * @param take Apply a value another worker applied; `version` is its record's number. Must not throw for a value it will not apply: a throw is a read that failed, and is made again.
   */
  constructor(
    private readonly state: { shared: ISharedState; signal: ISignal },
    private readonly name: string,
    private readonly take: (value: T, version: number) => void,
  ) {
    this.followed = state.signal.follow({ name }, () => this.catchUp());
  }

  /** The number of the record this worker's value is from. For whoever stamps work with what it was done under. */
  get version(): number {
    return this.known;
  }

  /**
   * Note which applying is the latest so far. Called BEFORE the worker reads
   * the configuration it starts with: whatever is applied from here on is
   * either in what it reads or taken at {@link follow}.
   */
  async begin(): Promise<void> {
    this.known = (await this.record().get(KEY))?.v ?? 0;
  }

  /**
   * Start taking what the others apply. Resolves once whatever was applied
   * since {@link begin} has been taken. (Before this, a telling is heard and
   * nothing is taken: what `take` applies it to may not exist yet.)
   */
  async follow(): Promise<void> {
    this.taking = true;
    await this.followed.read();
  }

  /**
   * This worker applied `value`: write it where the others read it, and tell
   * them. Resolves once it is written, with {@link version} its number.
   * Rejects when it could not be written; it then stays owed, and is written
   * with the next catch-up, without being asked again.
   */
  async applied(value: T): Promise<void> {
    this.unwritten = { value };
    await this.followed.read();
  }

  private record() {
    return this.state.shared.store<{ value: T; v: number }>({ name: this.name });
  }

  /** Bring the record and this worker's value together. One at a time: only ever run through {@link followed}. */
  private async catchUp(): Promise<void> {
    for (let owed = this.unwritten; owed; owed = this.unwritten) {
      const written = await this.record().update(KEY, (current) => ({ value: owed.value, v: (current?.v ?? 0) + 1 }));
      // Unless a later one was applied here while this one was written.
      if (this.unwritten === owed) this.unwritten = null;
      this.known = written!.v;
      this.state.signal.publish({ name: this.name }, null);
      if (!this.unwritten) return;
    }
    if (!this.taking) return;
    const latest = await this.record().get(KEY);
    // A value this worker applied while that read was out is the later one,
    // though the record does not say so yet: what was read is not put over
    // it. It is written by the run that `applied` queued behind this one.
    if (this.unwritten) return;
    if (!latest || latest.v <= this.known) return;
    // Known only once it has been taken: a `take` that throws is a read that
    // failed, and the value must still be there to take when it is made again.
    this.take(latest.value, latest.v);
    this.known = latest.v;
  }
}

/** One knowledge base per graph, so one key. */
const KEY = 'knowledge-base';
