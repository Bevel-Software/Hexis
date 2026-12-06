import { crc32 } from 'node:zlib';
import pg from 'pg';
import type { Database } from './connection.js';

/**
 * Postgres advisory locks — the one mechanism by which two Hexis processes
 * agree that only one of them may do a thing at a time.
 *
 * WHY THIS EXISTS. Hexis is single-replica by design (see the notes in
 * `event-bus.ts` and `pending-commits.worker.ts`), but
 * nothing enforces it, and the deployment topology guarantees an overlap on
 * every redeploy: the reverse-proxy deployments this project targets start the
 * replacement container while the outgoing one is still running — which is
 * exactly why `docker-compose.yml` publishes no fixed host port. For the
 * length of that window two processes share one database and one set of
 * volumes.
 *
 * Drizzle's Postgres migrator takes no lock of its own. It reads the newest
 * applied migration, then opens a transaction and applies everything newer, so
 * two boots read the same watermark and both apply. With an unguarded
 * migration (0002 onward are plain DDL) the second boot fails on an
 * already-applied `ALTER TABLE` and the container crash-loops; with a guarded
 * one it instead writes a second ledger row for the same migration. A lock
 * around the runner removes both outcomes, which is what every migration tool
 * that is not drizzle does.
 *
 * WHY A TRANSACTION RATHER THAN A SESSION LOCK. `pg_advisory_lock` is
 * session-scoped: it belongs to the connection that took it and is released by
 * `pg_advisory_unlock` or by the session ending. Taken through the pool that is
 * a trap — the connection carrying the lock returns to the pool still holding
 * it, and the unlock may run on whichever connection the pool hands out next.
 * `pg_advisory_xact_lock` is held until the transaction ends, so the `rollback`
 * below releases it whatever happened inside, and a connection that dies
 * releases it by dying. The same `rollback` reverts the transaction-local
 * `lock_timeout`, so nothing about this connection is different when it goes
 * back to the pool.
 *
 * The lock is held on its OWN connection while `fn` runs on others. That is
 * deliberate and sufficient: the lock excludes other PROCESSES, and it does not
 * need to be the connection doing the work.
 *
 * WHY IT DOES NOT WAIT FOREVER. A boot blocked indefinitely behind a wedged
 * lock holder is worse than a boot that fails: the container's restart policy
 * is a working retry, and a failed boot is visible. `lock_timeout` bounds the
 * wait and surfaces a named error.
 *
 * The one caveat worth knowing: the lock connection sits idle in a transaction
 * for as long as `fn` runs. A server configured with
 * `idle_in_transaction_session_timeout` shorter than a migration run would kill
 * it and drop the lock. The default is disabled, and migrations here run in
 * seconds.
 */

/**
 * The first argument to every `pg_advisory_*` call below: a namespace shared by
 * every lock this application takes, so that an advisory lock belonging to
 * something else on the same database cannot collide with one of ours by
 * choosing the same number. `HEXI` read as ASCII bytes — stable, inside
 * `int4`, and recognisable in `pg_locks` when someone is working out who holds
 * what.
 */
const LOCK_NAMESPACE = 0x48455849;

/**
 * The locks this application takes, one constant per concern. A new entry is a
 * new claim that two processes must not do something simultaneously, so it
 * belongs here beside the others rather than as a number at a call site.
 */
export const AdvisoryLock = {
  /**
   * Serializes every schema migration across processes — core's and a
   * distribution's alike, under ONE lock: the enterprise migrations reference
   * core's tables, so two boots overlapping with one lock each could still
   * run core's DDL while the other ran enterprise's over it.
   */
  Migrations: 1,
  /**
   * Held by the ONE process allowed to drain the commit queue — see
   * {@link AdvisoryLease}. Row-level `SKIP LOCKED` already stops two workers
   * claiming the same row; it does nothing about two workers running git in
   * the same working tree on a shared volume, which is what this excludes.
   */
  CommitWorker: 3,
  /**
   * Held SHARED by every server process for as long as it runs — see
   * {@link ProcessPresence}. A process that can also take it exclusively is
   * the only one running over this knowledge base's database and volumes.
   */
  ServerPresence: 4,
} as const;

export type AdvisoryLockId = (typeof AdvisoryLock)[keyof typeof AdvisoryLock];

/**
 * The second integer of a lock: the lock id, folded with the knowledge base
 * it belongs to. A process serving several knowledge bases from one database
 * runs several commit workers and several migration runs, and each must
 * exclude only its own kind: the migrations lock of tenant A has nothing to
 * say to tenant B's. An empty `tenantKey` is the single-tenant deployment
 * and keeps the ids that were always used, so a redeploy's outgoing process
 * on the older build still contends for the same lock.
 *
 * `crc32` for a stable 32-bit spread of the key; XOR keeps every value
 * inside `int4`. Two tenants whose keys collide serialise against each other
 * and nothing worse: an over-locking, never an under-locking.
 */
export function advisoryLockKey(lock: AdvisoryLockId, tenantKey = ''): number {
  return tenantKey ? lock ^ crc32(tenantKey) : lock;
}

/** How long to wait for the lock before giving up and failing the boot. */
const DEFAULT_WAIT_MS = 60_000;

/** Postgres raises this when `lock_timeout` expires while waiting for a lock. */
const LOCK_NOT_AVAILABLE = '55P03';

function isLockTimeout(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === LOCK_NOT_AVAILABLE
  );
}

/** A statement the database did not answer in time: the connection is presumed wedged. */
export class WireTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireTimeoutError';
  }
}

/** `work`, or a {@link WireTimeoutError} naming `what` once `ms` have passed without an answer. */
async function bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WireTimeoutError(`Timed out after ${ms}ms ${what} — the database did not answer.`)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The name of a lock, for an error message a human has to act on. */
function lockName(lock: AdvisoryLockId): string {
  const entry = Object.entries(AdvisoryLock).find(([, value]) => value === lock);
  return entry ? entry[0] : String(lock);
}

/**
 * Run `fn` while holding the advisory lock `lock`, waiting up to `waitMs` for
 * it. The lock is released however `fn` ends, and the connection carrying it
 * goes back to the pool in the state it arrived in.
 *
 * Throws without running `fn` when the lock cannot be taken in time — the
 * caller is expected to let that fail the boot.
 */
export async function withAdvisoryLock<T>(
  db: Database,
  lock: AdvisoryLockId,
  fn: () => Promise<T>,
  opts: { waitMs?: number; tenantKey?: string } = {},
): Promise<T> {
  const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS;
  const key = advisoryLockKey(lock, opts.tenantKey);
  const client = await db.$client.connect();
  // A statement that did not answer in time is STILL RUNNING on this
  // connection — `bounded` gives up waiting, it cannot take the statement
  // back — and every later statement on it, the rollback included, queues
  // behind it. So a connection that wedged is remembered here and destroyed
  // in the `finally` instead of being rolled back: ending its session is
  // what releases whatever it held, and nothing waits on it again.
  let wedged: Error | null = null;
  const onWire = async <R>(work: Promise<R>, what: string): Promise<R> => {
    try {
      return await bounded(work, waitMs, what);
    } catch (err) {
      if (err instanceof WireTimeoutError) wedged = err;
      throw err;
    }
  };
  try {
    // `lock_timeout` bounds the wait for the lock, once it is set. The two
    // statements before it run on a connection that may be half-dead — the
    // socket open, the server gone — and would otherwise wait forever, with
    // the boot behind them. So they carry a deadline of their own, and a
    // connection that cannot answer them fails the boot as loudly as one that
    // cannot take the lock.
    await onWire(client.query('begin'), 'beginning the lock transaction');
    try {
      // `set_config` rather than `SET LOCAL`, which cannot take a bind
      // parameter. `true` makes the setting transaction-local, so the
      // `rollback` below reverts it.
      await onWire(client.query("select set_config('lock_timeout', $1, true)", [String(waitMs)]), 'setting lock_timeout');
      await client.query('select pg_advisory_xact_lock($1, $2)', [LOCK_NAMESPACE, key]);
    } catch (err) {
      if (isLockTimeout(err)) {
        throw new Error(
          `Timed out after ${waitMs}ms waiting for the ${lockName(lock)} advisory lock. ` +
            'Another process is holding it — usually the outgoing container of a redeploy, ' +
            'in which case starting again succeeds once it exits.',
          { cause: err },
        );
      }
      throw err;
    }
    return await fn();
  } finally {
    if (wedged) {
      // Not rolled back: a rollback would queue behind the statement that
      // never answered, and the boot would hang on it after all. Destroyed
      // — `release(err)` ends the session — which is what lets go of
      // whatever the connection held.
      client.release(wedged);
    } else {
      // Ends the transaction, which releases the lock and reverts
      // `lock_timeout`. A connection that cannot be rolled back is destroyed
      // rather than returned to the pool: ending its session is what releases
      // the lock, and a connection in an unknown transaction state is no use
      // to anyone else.
      let rollbackError: Error | undefined;
      try {
        await client.query('rollback');
      } catch (err) {
        rollbackError = err instanceof Error ? err : new Error(String(err));
      }
      client.release(rollbackError);
    }
  }
}

/** The slice of a `pg.Client` the lease uses — so a suite can hand in a double. */
export interface LeaseClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
  on(event: 'error' | 'end', listener: (...args: unknown[]) => void): unknown;
}

export interface AdvisoryLeaseOptions {
  /** The knowledge base this lease belongs to — see {@link advisoryLockKey}. Empty: the single-tenant ids. */
  tenantKey?: string;
  /** How the lease opens its connection. Default: a `pg.Client` on the pool's connection string. */
  connect?: () => Promise<LeaseClient>;
  /** Bound on the connect and on each query, so an unreachable or half-dead database fails rather than waits. Default 10s. */
  connectTimeoutMs?: number;
}

/**
 * A SESSION-scoped advisory lock held for as long as this process wants it:
 * the singleton lease. `tryAcquire` never waits — it answers whether this
 * process is the holder — and the lock lives on a connection of its own for
 * the process's lifetime, released by {@link release} or by that connection
 * ending, however it ends.
 *
 * WHY ITS OWN CONNECTION, AND WHY THAT IS FINE. A session lock belongs to the
 * connection that took it, so it cannot ride the pool (see the transaction
 * form above for what goes wrong when it does). This connection is therefore
 * opened once and kept, which is the one shape of resource the closing-owner
 * rule exempts when it is said out loud: its lifetime is intentionally the
 * process's. The owner that closes it is the shutdown sequence, through
 * `release`, and if the process dies without one the session dies with it
 * and Postgres releases the lock — which is exactly how the NEXT process gets
 * to take it.
 *
 * LOSS IS A FIRST-CLASS EVENT. A connection can drop (a database restart, a
 * network blip) while this process believes it holds the lease; from that
 * moment another process may hold it too. So the lease watches its connection
 * and tells its listeners the instant the holding session is gone, and
 * `held` flips false before any of them run — a holder that keeps working
 * after that call is the double-worker case this exists to prevent.
 */
export class AdvisoryLease {
  private client: LeaseClient | null = null;
  private heldFlag = false;
  private readonly lostListeners: Array<() => void> = [];

  constructor(
    private readonly db: Database,
    private readonly lock: AdvisoryLockId,
    private readonly opts: AdvisoryLeaseOptions = {},
  ) {}

  /** Whether this process holds the lease right now. */
  get held(): boolean {
    return this.heldFlag;
  }

  /** Called when the holding connection ends without {@link release} — the lease is gone. */
  onLost(listener: () => void): void {
    this.lostListeners.push(listener);
  }

  /**
   * Take the lease if nobody holds it. Returns at once either way: `true` and
   * this process is the holder from now on; `false` and nothing is held or
   * kept open.
   */
  async tryAcquire(): Promise<boolean> {
    if (this.heldFlag) return true;
    const client = await (this.opts.connect ?? this.defaultConnect)();
    // Watched BEFORE the lock is asked for — a `pg.Client` throws an 'error'
    // with no listener at the process — and bound to THIS client: a loss is
    // only a loss while this is the connection the lease is held on. Before
    // the grant below the client is not that connection, so a drop during
    // the query surfaces as the query's own rejection and nothing is marked
    // held; after a release or a later reacquisition it is not that
    // connection either, so a stale client's delayed 'end' cannot clear a
    // lease held on a healthy one.
    const lost = () => {
      if (this.client === client) this.markLost();
    };
    client.on('error', lost);
    client.on('end', lost);
    try {
      const { rows } = await client.query('select pg_try_advisory_lock($1, $2) as held', [
        LOCK_NAMESPACE,
        advisoryLockKey(this.lock, this.opts.tenantKey),
      ]);
      if (rows[0]?.held !== true) {
        await client.end().catch(() => undefined);
        return false;
      }
      this.client = client;
      this.heldFlag = true;
      return true;
    } catch (err) {
      await client.end().catch(() => undefined);
      throw err;
    }
  }

  /**
   * Give the lease up and close its connection. Idempotent, and safe to call
   * on a lease that was never taken or has already been lost.
   */
  async release(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.heldFlag = false;
    if (!client) return;
    try {
      await client.query('select pg_advisory_unlock($1, $2)', [
        LOCK_NAMESPACE,
        advisoryLockKey(this.lock, this.opts.tenantKey),
      ]);
    } catch {
      // Ending the session below releases the lock regardless.
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  private markLost(): void {
    if (!this.heldFlag) return;
    this.heldFlag = false;
    this.client = null;
    for (const listener of this.lostListeners) listener();
  }

  private readonly defaultConnect = async (): Promise<LeaseClient> => {
    const timeout = this.opts.connectTimeoutMs ?? 10_000;
    const client = new pg.Client({
      connectionString: this.db.$client.options.connectionString,
      connectionTimeoutMillis: timeout,
      // The same bound on each query: a connection that opened and then went
      // half-dead would otherwise hold `tryAcquire` open indefinitely, and
      // with it the loop that should be asking again in five seconds.
      query_timeout: timeout,
    });
    await client.connect();
    return client;
  };
}

/**
 * This process could not show itself present among the server processes
 * ({@link ProcessPresence.ensure}), so work that must be counted did not
 * start. The caller may try again: the session is asked for at every try.
 */
export class ServerPresenceError extends Error {
  /** Read by the HTTP error mapper: the caller may try again. */
  readonly status = 503;
  constructor() {
    super('The server lost its database session and could not make this change safely just now. Try again.');
    this.name = 'ServerPresenceError';
  }
}

/**
 * Whether this is the ONLY server process running over a knowledge base: the
 * proof a process needs before it does something that is safe only when no
 * other process is working on the shared volumes.
 *
 * WHY THIS EXISTS. A deployment of one server-worker keeps its locks inside
 * the process (`STATE_BACKEND=memory`), so they say nothing about the other
 * process every redeploy brings: the replacement container runs beside the
 * outgoing one until that one exits, both serving requests over one set of
 * checkouts. The commit-worker lease does not answer the question either. It
 * names the one process that drains the queue, and the process that does not
 * hold it still runs git for the requests it serves.
 *
 * HOW. Every process takes this lock SHARED on a session of its own when it
 * starts and keeps it until it stops ({@link start}). Shared holders do not
 * exclude each other, so any number of processes are present together. A
 * session's own locks never conflict with what it asks for next, so the
 * exclusive form of the same lock, asked for on that session without waiting,
 * is granted exactly when no OTHER session holds the shared one: when this
 * process is alone ({@link whileAlone}). While it is held, a process that is
 * starting waits at its own {@link start}, before it has run anything, for
 * the moment the work takes. A process that dies drops its session, and with
 * it its presence: nothing is left to expire or to clean up.
 *
 * The commit-worker lease is checked as well: an outgoing process of a build
 * from before this lock existed holds no presence, and it does hold that
 * lease until it exits.
 *
 * A SESSION THAT DIES UNDER A LIVING PROCESS (a database restart, a network
 * blip) takes the presence with it, and the others would count that process
 * out while it works on. Two things keep that from lasting. The process asks
 * to be present again the moment it learns of the loss. And nothing of it
 * that must be counted starts while it is not: the caller asks {@link ensure}
 * before each such piece of work (the deployment: before every hold of a
 * checkout's lock, so before every git command that writes an index), and
 * `ensure` answers only once this process is present, or rejects and the
 * work does not start. While another process is inside {@link whileAlone},
 * `ensure` waits with every other `start`.
 *
 * THE WINDOW THIS LEAVES OPEN is the lease's own (see `core/lifecycle.ts`),
 * narrowed to one piece of work: what was already running at the instant the
 * session died runs on unseen until it ends. Closing that would need every
 * git write to carry a token the volume checked, which a filesystem does not
 * do. The process answers "not alone" itself for as long as it is not
 * present.
 */
export class ProcessPresence {
  private client: LeaseClient | null = null;
  private stopped = false;
  /** The asking under way, so a loss and a caller of `ensure` share one session. */
  private starting: Promise<void> | null = null;

  constructor(
    private readonly db: Database,
    private readonly opts: AdvisoryLeaseOptions = {},
  ) {}

  /**
   * Be present: open the session and take the shared lock. Waits, for the
   * moment it takes, while another process is inside {@link whileAlone}.
   * Rejects when the database does not answer; nothing is held then.
   */
  async start(): Promise<void> {
    if (this.client || this.stopped) return;
    this.starting ??= this.open().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /**
   * Answer once this process is present, asking again first when its session
   * was lost. Rejects ({@link ServerPresenceError}) when it cannot be: the
   * database does not answer, or this presence was stopped. What must be
   * counted among the processes does not start then.
   */
  async ensure(): Promise<void> {
    if (this.client) return;
    try {
      await this.start();
    } catch {
      throw new ServerPresenceError();
    }
    if (!this.client) throw new ServerPresenceError();
  }

  private async open(): Promise<void> {
    const client = await (this.opts.connect ?? this.defaultConnect)();
    const lost = () => {
      if (this.client !== client) return;
      this.client = null;
      // Present again as soon as the database answers; `ensure` asks too, before any work that needs it.
      if (!this.stopped) void this.start().catch(() => undefined);
    };
    client.on('error', lost);
    client.on('end', lost);
    try {
      await client.query('select pg_advisory_lock_shared($1, $2)', [LOCK_NAMESPACE, this.key(AdvisoryLock.ServerPresence)]);
    } catch (err) {
      await client.end().catch(() => undefined);
      throw err;
    }
    if (this.stopped) {
      await client.end().catch(() => undefined);
      return;
    }
    this.client = client;
  }

  /**
   * Run `work` while this is shown to be the only server process, and answer
   * true; answer false, with `work` not run, when another process is present,
   * when one holds the commit-worker lease (`leaseHeldHere` says whether that
   * one is this process), or when it could not be asked. Never rejects for
   * the asking; what `work` throws propagates.
   */
  async whileAlone(work: () => Promise<void>, leaseHeldHere: () => boolean = () => false): Promise<boolean> {
    let client: LeaseClient | null;
    let alone = false;
    try {
      if (!this.client) await this.start();
      client = this.client;
      if (!client) return false;
      const presence = [LOCK_NAMESPACE, this.key(AdvisoryLock.ServerPresence)];
      const asked = await client.query('select pg_try_advisory_lock($1, $2) as held', presence);
      alone = asked.rows[0]?.held === true;
      if (!alone) return false;
      if (!leaseHeldHere()) {
        // Free, or held by a process this cannot see: one of a build that takes no presence.
        const lease = [LOCK_NAMESPACE, this.key(AdvisoryLock.CommitWorker)];
        const free = await client.query('select pg_try_advisory_lock($1, $2) as held', lease);
        if (free.rows[0]?.held !== true) return false;
        await client.query('select pg_advisory_unlock($1, $2)', lease);
      }
      // The session went while it was asked: the grant went with it.
      if (this.client !== client) return false;
    } catch {
      return false;
    } finally {
      if (!alone) await this.letGo();
    }
    try {
      await work();
      return true;
    } finally {
      await this.letGo();
    }
  }

  /** Stop being present and close the session. Idempotent. */
  async stop(): Promise<void> {
    this.stopped = true;
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }

  /**
   * Give back one exclusive hold, if this session has one. Asked whether or
   * not the grant was seen (an answer can be lost after the lock is given):
   * unlocking what is not held is a warning from Postgres and nothing else,
   * and the shared hold is a different lock mode that this does not touch.
   */
  private async letGo(): Promise<void> {
    await this.client
      ?.query('select pg_advisory_unlock($1, $2)', [LOCK_NAMESPACE, this.key(AdvisoryLock.ServerPresence)])
      .catch(() => undefined);
  }

  private key(lock: AdvisoryLockId): number {
    return advisoryLockKey(lock, this.opts.tenantKey);
  }

  private readonly defaultConnect = async (): Promise<LeaseClient> => {
    const timeout = this.opts.connectTimeoutMs ?? 10_000;
    const client = new pg.Client({
      connectionString: this.db.$client.options.connectionString,
      connectionTimeoutMillis: timeout,
      query_timeout: timeout,
    });
    await client.connect();
    return client;
  };
}
