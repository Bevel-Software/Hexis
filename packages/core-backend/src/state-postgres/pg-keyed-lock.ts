import { createHash } from 'node:crypto';
import {
  LOCK_REFUSED,
  LockWaitTimeoutError,
  type IKeyedLock,
  type LockKind,
  type LockOptions,
  type LockRefused,
} from '../contracts/state/index.js';
import { logger } from '../shared/logging.js';
import { tenantChannel, type PgStateSession } from './pg-state-session.js';

const log = logger('lock');

const DEFAULT_WAIT_MS = 10 * 60_000;
/** How soon a waiter asks again when no release was announced: first, and at most. */
const FIRST_POLL_MS = 15;
const MAX_POLL_MS = 250;
/** A waiter says it is waiting at most this often per key. */
const WANT_EVERY_MS = 500;
/** How many announcements may be with the database, unanswered, before no further one is sent. */
const MAX_ANNOUNCEMENTS_OUT = 4;
/** How long another worker's "I am waiting for this key" is believed without being repeated. */
const WANT_BELIEVED_MS = 2_000;
/** After releasing a key another worker waits for, this worker's next caller stands back this long. */
const YIELD_MS = 30;

/** The channel one knowledge base's workers announce lock waits and releases on. */
export function lockChannel(tenantKey: string): string {
  return tenantChannel('hexis_lock', tenantKey);
}

/**
 * The key Postgres locks: the first eight bytes of a SHA-256 over the
 * knowledge base, the kind and the key, as a signed 64-bit number. Two
 * different keys landing on one number would only wait for each other.
 */
export function lockId(tenantKey: string, name: string): string {
  return createHash('sha256').update(`${tenantKey}\u0000${name}`).digest().readBigInt64BE(0).toString();
}

export interface PgKeyedLockOptions {
  tenantKey?: string;
  workerId: string;
  /** Sends the announcements. The pool's `query`, in production. */
  notify: { query(text: string, values?: unknown[]): Promise<unknown> };
  /** Test seams. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The keyed lock across server-workers: Postgres session-level advisory
 * locks, taken INSIDE the in-process lock.
 *
 * WHY INSIDE. The in-process lock queues this worker's own callers, in
 * order, and admits one per key. Only that one talks to Postgres, so a
 * worker holds at most one database lock per key and never competes with
 * itself, and a thousand callers queued on a busy checkout are a thousand
 * promises, not a thousand connections.
 *
 * WHY ONE CONNECTION. A session-level lock belongs to the connection that
 * took it. Every lock of this worker is taken on the worker's one state
 * session, with `pg_try_advisory_lock`, which never blocks the connection:
 * a lock that is not free is asked for again, at once when its holder
 * announces the release and on a short timer regardless.
 *
 * FAIRNESS BETWEEN WORKERS. A waiter announces that it is waiting. The
 * holder's worker, on release, announces the release and keeps its own next
 * caller back for a moment, so a busy worker cannot hand a key from one of
 * its callers to the next for ever while another worker waits. While a
 * worker is known to be waiting for a key exclusively, shared requests for
 * it are refused everywhere, which is what lets the exclusive caller in.
 *
 * LOSS. If the state session drops, every lock taken on it is released by
 * Postgres while the work under it may still be running. That work is not
 * interrupted (git cannot be abandoned midway without leaving a checkout
 * worse); the loss is logged with the keys concerned. It happens when the
 * database or the network fails, not in normal running.
 */
export class PgKeyedLock implements IKeyedLock {
  private readonly tenantKey: string;
  private readonly channel: string;
  /** Lock ids this worker holds on the session, with what they are, for the loss report. */
  private readonly holding = new Map<string, string>();
  /** Lock id → when another worker last said it is waiting for it. */
  private readonly wanted = new Map<string, number>();
  /** Lock id → callers here waiting for a release announcement. */
  private readonly releaseWaiters = new Map<string, Set<() => void>>();
  /** Lock id → do not ask again before this time (the stand-back after a contended release). */
  private readonly standBackUntil = new Map<string, number>();
  private readonly lastWantSent = new Map<string, number>();
  /** Announcements sent and not yet answered by the database (see `announce`). */
  private announcementsOut = 0;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private started: Promise<void> | null = null;

  constructor(
    private readonly local: IKeyedLock,
    private readonly session: PgStateSession,
    private readonly opts: PgKeyedLockOptions,
  ) {
    this.tenantKey = opts.tenantKey ?? '';
    this.channel = lockChannel(this.tenantKey);
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    session.onLost(() => {
      if (this.holding.size === 0) return;
      log.error(
        'the state connection dropped while this worker held locks; another worker may now take them while the work under them is still running:',
        { locks: [...this.holding.values()] },
      );
      this.holding.clear();
    });
  }

  /** Begin hearing the other workers' announcements. Called once by the wiring; a lock used before it only polls. */
  start(): Promise<void> {
    this.started ??= this.session
      .listen(this.channel, (payload) => this.onAnnouncement(payload))
      .then(() => undefined);
    return this.started;
  }

  run<T>(kind: LockKind, keys: readonly string[], fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
    const waitMs = opts.waitMs ?? kind.waitMs ?? DEFAULT_WAIT_MS;
    return this.local.run(
      kind,
      keys,
      async () => {
        // Numeric order of the ids, the same on every worker: each key is
        // waited for while holding only keys that sort before it.
        const wanted = [...new Set(keys)]
          .map((key) => ({ name: `${kind.name}:${key}`, id: lockId(this.tenantKey, `${kind.name}:${key}`) }))
          .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
        // Each key with the connection it was taken on (the session's count
        // of connections lost so far): a lock belongs to that connection.
        const taken: Array<{ id: string; on: number }> = [];
        // Given back only where it is held: a key taken on a connection that
        // has since been lost went with it, and unlocking it on the next one
        // would be an unlock of a lock this session does not hold, announced
        // to the other workers as a release that never happened.
        const giveBack = async (): Promise<void> => {
          for (const { id, on } of taken.splice(0).reverse()) {
            if (on === this.session.connectionEpoch) await this.release(id, 'exclusive');
            else this.holding.delete(id);
          }
        };
        const deadline = this.now() + waitMs;
        const timeout = (): Error => new LockWaitTimeoutError(kind.name, keys, waitMs);
        try {
          for (;;) {
            // Every key of the set has to be held on ONE connection. If the
            // connection is lost while the set is being taken, the keys
            // taken so far went with it, and going on would run `fn` holding
            // only the later ones. So the set is taken again from the start.
            const epoch = this.session.connectionEpoch;
            for (const { name, id } of wanted) {
              if (taken.some((t) => t.id === id)) continue;
              taken.push({ id, on: await this.acquire(id, name, deadline, timeout) });
            }
            if (this.session.connectionEpoch === epoch) break;
            await giveBack();
            if (this.now() >= deadline) throw timeout();
          }
          return await fn();
        } finally {
          await giveBack();
        }
      },
      opts,
    );
  }

  tryShared<T>(kind: LockKind, key: string, fn: () => Promise<T>): Promise<T | LockRefused> {
    return this.local.tryShared<T | LockRefused>(kind, key, async () => {
      const name = `${kind.name}:${key}`;
      const id = lockId(this.tenantKey, name);
      // Another worker is waiting to take this key for itself: stand aside,
      // as a shared caller does on the worker where that wait is.
      if (this.isWanted(id)) return LOCK_REFUSED;
      const epoch = this.session.connectionEpoch;
      const rows = await this.session.query('select pg_try_advisory_lock_shared($1::bigint) as held', [id]);
      if (rows[0]?.held !== true) return LOCK_REFUSED;
      // Granted on a connection that has since been lost: the hold went with
      // it, and `fn` would run with nothing held. A shared request never
      // waits, so it is refused, as when the key is not free.
      if (this.session.connectionEpoch !== epoch) return LOCK_REFUSED;
      try {
        return await fn();
      } finally {
        // Given back only on the connection it was taken on (see `run`).
        if (this.session.connectionEpoch === epoch) await this.release(id, 'shared');
      }
    }) as Promise<T | LockRefused>;
  }

  /** Take `id`, waiting until `deadline`. Answers the connection it is held on (the session's count of losses then). */
  private async acquire(id: string, name: string, deadline: number, timeout: () => Error): Promise<number> {
    let poll = FIRST_POLL_MS;
    let announced = false;
    for (;;) {
      const standBack = (this.standBackUntil.get(id) ?? 0) - this.now();
      if (standBack > 0) await this.sleep(Math.min(standBack, YIELD_MS));
      let held = false;
      const on = this.session.connectionEpoch;
      try {
        const rows = await this.session.query('select pg_try_advisory_lock($1::bigint) as held', [id]);
        // Granted on a connection that was lost before the answer was read:
        // the lock went with it, and is asked for again.
        held = rows[0]?.held === true && this.session.connectionEpoch === on;
      } catch (err) {
        // The session is down or reconnecting: the lock cannot be had now.
        if (this.now() >= deadline) throw timeout();
        log.warn(`could not ask for the lock "${name}"; trying again:`, { detail: err instanceof Error ? err.message : String(err) });
      }
      if (held) {
        this.holding.set(id, name);
        // The wait is over: shared callers elsewhere need not stand aside
        // for it any longer (the lock itself refuses them now).
        if (announced) this.announce(`got:${id}`);
        return on;
      }
      const remaining = deadline - this.now();
      if (remaining <= 0) throw timeout();
      this.announceWant(id);
      announced = true;
      await this.untilReleasedOr(id, Math.min(poll, remaining));
      poll = Math.min(MAX_POLL_MS, poll * 2);
    }
  }

  private async release(id: string, mode: 'exclusive' | 'shared'): Promise<void> {
    if (mode === 'exclusive') this.holding.delete(id);
    const contended = this.isWanted(id);
    try {
      await this.session.query(
        mode === 'exclusive' ? 'select pg_advisory_unlock($1::bigint)' : 'select pg_advisory_unlock_shared($1::bigint)',
        [id],
      );
    } catch (err) {
      // The session ending is what releases it then.
      log.warn('could not release a lock; it is released when the state connection ends:', {
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    if (!contended) return;
    // Someone else is waiting: let them have it before this worker's next
    // caller asks, and tell them now instead of at their next poll.
    this.standBackUntil.set(id, this.now() + YIELD_MS);
    this.announce(`free:${id}`);
  }

  private isWanted(id: string): boolean {
    const at = this.wanted.get(id);
    if (at === undefined) return false;
    if (this.now() - at > WANT_BELIEVED_MS) {
      this.wanted.delete(id);
      return false;
    }
    return true;
  }

  private announceWant(id: string): void {
    const last = this.lastWantSent.get(id) ?? 0;
    if (this.now() - last < WANT_EVERY_MS) return;
    this.lastWantSent.set(id, this.now());
    if (this.lastWantSent.size > 10_000) this.lastWantSent.clear();
    this.announce(`want:${id}`);
  }

  /**
   * Announcements are hints: a waiter that hears none still asks again at its
   * next poll. So while {@link MAX_ANNOUNCEMENTS_OUT} of them are with the
   * database and unanswered, a further one is not sent: under contention they
   * are made twice a second per key, and a database that answers nothing
   * would otherwise be handed the pool one announcement at a time.
   */
  private announce(message: string): void {
    if (this.announcementsOut >= MAX_ANNOUNCEMENTS_OUT) return;
    this.announcementsOut++;
    void this.opts.notify
      .query('select pg_notify($1, $2)', [this.channel, `${this.opts.workerId} ${message}`])
      .catch((err: unknown) => log.debug('a lock announcement could not be sent:', { err }))
      .finally(() => {
        this.announcementsOut--;
      });
  }

  private onAnnouncement(payload: string): void {
    const space = payload.indexOf(' ');
    const worker = payload.slice(0, space);
    if (worker === this.opts.workerId) return;
    const [verb, id] = payload.slice(space + 1).split(':');
    if (!id) return;
    if (verb === 'want') {
      this.wanted.set(id, this.now());
      if (this.wanted.size > 10_000) for (const key of [...this.wanted.keys()]) this.isWanted(key);
    } else if (verb === 'got') {
      this.wanted.delete(id);
    } else if (verb === 'free') {
      // A release elsewhere: whoever still waits says so again.
      this.wanted.delete(id);
      this.standBackUntil.delete(id);
      for (const wake of [...(this.releaseWaiters.get(id) ?? [])]) wake();
    }
  }

  /** Resolves when a release of `id` is announced, or after `ms`. */
  private untilReleasedOr(id: string, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const waiters = this.releaseWaiters.get(id) ?? new Set<() => void>();
      this.releaseWaiters.set(id, waiters);
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        waiters.delete(finish);
        if (waiters.size === 0 && this.releaseWaiters.get(id) === waiters) this.releaseWaiters.delete(id);
        resolve();
      };
      waiters.add(finish);
      void this.sleep(ms).then(finish);
    });
  }
}
