import { createHmac } from 'node:crypto';
import type { ISharedCounter } from '../../contracts/state/index.js';

/**
 * Tiny fixed-window rate limiter for the password endpoints: brute-force
 * and scrypt-DoS protection, not traffic shaping.
 *
 * The count is kept in a shared counter (`contracts/state`), so the budget
 * is one budget across every server-worker: counted per worker, an attacker
 * would get the limit once per worker, and a limit of ten would be forty.
 *
 * A key is made from an address or an account (an IP, an IP with an email),
 * and the counter's rows are not sealed like the personal-data columns. So
 * what is stored is the key's HMAC under a secret of the deployment's: the
 * limiter only ever needs to find the same key again, never to read it back,
 * and without the secret a stored key cannot be turned back into an address
 * by trying every address (which a plain hash of an IPv4 address allows).
 */
export class FixedWindowRateLimiter {
  constructor(
    /** Attempts allowed per window per key. */
    private readonly max: number,
    private readonly windowMs: number,
    /** Where the counts are kept: a shared counter of this limiter's own. */
    private readonly counter: ISharedCounter,
    /** The deployment's secret the stored keys are made under. The same on every server-worker. */
    private readonly secret: string,
  ) {
    if (!secret) throw new Error('The rate limiter needs the secret its stored keys are made under.');
  }

  /**
   * Record one attempt for `key`; answers true when the attempt is ALLOWED
   * (the key is within its budget for the current window).
   */
  async consume(key: string): Promise<boolean> {
    const window = await this.counter.increment(this.stored(key), this.windowMs);
    return window.count <= this.max;
  }

  /**
   * Clear a key's window: called after a SUCCESSFUL login so legitimate
   * users who fumbled a few attempts aren't locked out of their next visit.
   */
  async reset(key: string): Promise<void> {
    await this.counter.reset(this.stored(key));
  }

  private stored(key: string): string {
    return createHmac('sha256', this.secret).update(key).digest('hex');
  }
}
