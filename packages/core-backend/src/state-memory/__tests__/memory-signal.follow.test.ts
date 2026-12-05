import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemorySignalHub } from '../../__tests__/memory-signal-hub.js';
import type { SignalTopic } from '../../contracts/state/index.js';

/**
 * `ISignal.follow`: a copy one worker keeps of something the workers share,
 * read again whenever it may be behind. The truth here is a plain variable
 * the test changes; `a` changes it and says so, `b` follows.
 */
const CHANGED: SignalTopic<null> = { name: 'test-truth-changed' };

function deployment() {
  const hub = new MemorySignalHub();
  const a = hub.join('a');
  const b = hub.join('b');
  return { hub, a, b };
}

describe('ISignal.follow', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads again when another worker says it changed, and not for this worker\'s own saying so', async () => {
    const { hub, a, b } = deployment();
    let reads = 0;
    b.follow(CHANGED, async () => void reads++);
    a.publish(CHANGED, null);
    await hub.settled();
    expect(reads).toBe(1);
    // The worker that changed it has it already.
    b.publish(CHANGED, null);
    await hub.settled();
    expect(reads).toBe(1);
  });

  it('reads again when signals may have been missed', async () => {
    const { hub, b } = deployment();
    let reads = 0;
    b.follow(CHANGED, async () => void reads++);
    hub.gapAll();
    await hub.settled();
    expect(reads).toBe(1);
  });

  /**
   * Two reads at once could be answered in either order, and the older put
   * over the newer. So there is one at a time; and a reason to read that
   * arrives during a read is not lost: it is read once more afterwards,
   * however many reasons arrived.
   */
  it('never reads twice at once, and reads once more after a read that a change arrived during', async () => {
    const { hub, a, b } = deployment();
    let inFlight = 0;
    let most = 0;
    let reads = 0;
    let truth = 0;
    let copy = -1;
    b.follow(CHANGED, async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      reads++;
      const read = truth;
      await new Promise((resolve) => setTimeout(resolve, 20));
      copy = read;
      inFlight--;
    });
    for (truth = 1; truth <= 5; truth++) {
      a.publish(CHANGED, null);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    truth = 5;
    await hub.settled();
    expect(most).toBe(1);
    // The copy is of the truth as it was after the last change, not an earlier one.
    expect(copy).toBe(5);
    // And not one read per telling.
    expect(reads).toBeLessThan(5);
  });

  /**
   * The telling is spent by the read it started. A read that fails leaves
   * the copy known to be behind with nothing to say so again, so it is made
   * again by `retryFollowed`, which a running worker calls on a timer (one
   * job for everything that follows), until it succeeds; and not after that.
   */
  it('a read that failed is made again by the retry until it succeeds, and then no more', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { hub, a, b } = deployment();
    let failures = 2;
    let reads = 0;
    b.follow(CHANGED, async () => {
      reads++;
      if (failures > 0) {
        failures--;
        throw new Error('connection refused');
      }
    });
    a.publish(CHANGED, null);
    await hub.settled();
    expect(reads).toBe(1);
    // Nothing owed on a worker whose reads all succeeded: a retry reads nothing there.
    a.retryFollowed();
    b.retryFollowed();
    await hub.settled();
    expect(reads).toBe(2);
    b.retryFollowed();
    await hub.settled();
    expect(reads).toBe(3);
    b.retryFollowed();
    await hub.settled();
    expect(reads).toBe(3);
  });

  it('a reread that throws at once, without a promise, is a read that failed like any other', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { hub, a, b } = deployment();
    let reads = 0;
    let fail = true;
    b.follow(CHANGED, (() => {
      reads++;
      if (fail) throw new Error('thrown at once');
      return Promise.resolve();
    }) as () => Promise<void>);
    a.publish(CHANGED, null);
    await hub.settled();
    fail = false;
    b.retryFollowed();
    await hub.settled();
    expect(reads).toBe(2);
  });

  describe('read()', () => {
    it('resolves once a read that began after the call has succeeded, and rejects when that read fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { hub, b } = deployment();
      let fail = false;
      let reads = 0;
      const followed = b.follow(CHANGED, async () => {
        reads++;
        if (fail) throw new Error('connection refused');
      });
      await followed.read();
      expect(reads).toBe(1);
      fail = true;
      await expect(followed.read()).rejects.toThrow('connection refused');
      // And it is owed: made again without being asked.
      fail = false;
      b.retryFollowed();
      await hub.settled();
      expect(reads).toBe(3);
    });

    it('waits for the read under way and then reads, so a caller never gets a read from before it asked', async () => {
      const { hub, a, b } = deployment();
      let truth = 'old';
      let copy = '';
      let inFlight = 0;
      let most = 0;
      const followed = b.follow(CHANGED, async () => {
        inFlight++;
        most = Math.max(most, inFlight);
        const read = truth;
        await new Promise((resolve) => setTimeout(resolve, 20));
        copy = read;
        inFlight--;
      });
      a.publish(CHANGED, null);
      await new Promise((resolve) => setTimeout(resolve, 5));
      // A read is out, of the old truth. The truth changes; two callers ask.
      truth = 'new';
      await Promise.all([followed.read(), followed.read()]);
      expect(copy).toBe('new');
      expect(most).toBe(1);
      await hub.settled();
    });
  });

  /** Many callers that ask together are owed a read that began after they asked, and one such read serves them all. */
  it('callers that ask together share one read, not one each', async () => {
    const { hub, b } = deployment();
    let reads = 0;
    const followed = b.follow(CHANGED, async () => {
      reads++;
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    // One read is out when ten callers ask.
    const first = followed.read();
    await new Promise((resolve) => setTimeout(resolve, 2));
    await Promise.all(Array.from({ length: 10 }, () => followed.read()));
    await first;
    await hub.settled();
    // The one that was out, and one after it for all ten.
    expect(reads).toBe(2);
  });

  it('a read that fails fails every caller that was waiting on it', async () => {
    const { hub, b } = deployment();
    const followed = b.follow(CHANGED, async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw new Error('connection refused');
    });
    const outcomes = await Promise.allSettled([followed.read(), followed.read(), followed.read()]);
    expect(outcomes.map((o) => o.status)).toEqual(['rejected', 'rejected', 'rejected']);
    await hub.settled();
  });

  it('a stopped copy reads nothing more, and stopping the signal waits for the reads under way', async () => {
    const { hub, a, b } = deployment();
    let reads = 0;
    let finished = 0;
    const followed = b.follow(CHANGED, async () => {
      reads++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      finished++;
    });
    a.publish(CHANGED, null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(reads).toBe(1);
    await b.stopFollowing();
    // The read under way was let finish.
    expect(finished).toBe(1);
    a.publish(CHANGED, null);
    hub.gapAll();
    b.retryFollowed();
    await followed.read();
    await hub.settled();
    expect(reads).toBe(1);
  });
});
