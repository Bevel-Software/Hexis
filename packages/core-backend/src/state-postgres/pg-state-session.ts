import { createHash } from 'node:crypto';
import pg from 'pg';
import { logger } from '../shared/logging.js';

const log = logger('state-session');

/** Whether a statement's failure is the server's own answer (it names a severity), as opposed to no answer at all. */
function answeredByServer(err: unknown): boolean {
  return typeof err === 'object' && err !== null && typeof (err as { severity?: unknown }).severity === 'string';
}

/** The slice of a `pg.Client` the session uses, so a suite can hand in a double. */
export interface SessionClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
  on(event: 'error' | 'end', listener: (...args: unknown[]) => void): unknown;
  on(event: 'notification', listener: (message: { channel: string; payload?: string }) => void): unknown;
}

export interface PgStateSessionOptions {
  /** Opens the connection. Default: a `pg.Client` on `connectionString`. */
  connect?: () => Promise<SessionClient>;
  connectionString?: string;
  /** Bound on the connect and on each statement. Default 10 s. */
  timeoutMs?: number;
  /** How long to wait before connecting again after a drop, doubling up to `maxRetryMs`. Default 250 ms and 5 s. */
  retryMs?: number;
  maxRetryMs?: number;
  /**
   * How often the connection is asked whether it is still there. A worker
   * that only listens sends nothing, and a peer that vanished without a word
   * (a failover, a dropped route) is otherwise noticed hours later, with the
   * worker deaf meanwhile. Default 15 s; 0 turns it off.
   */
  heartbeatMs?: number;
  /** How long a lost connection is given to end before the next is opened regardless. Default 2 s. */
  endWaitMs?: number;
  /** Test seam. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * ONE connection a server-worker keeps for the things a pooled connection
 * cannot do: hear notifications (`LISTEN` belongs to a connection) and hold
 * session-level advisory locks (which belong to the connection that took
 * them, and so cannot ride a pool: the unlock would run on whichever
 * connection the pool handed out next).
 *
 * Statements run one at a time, in call order, which is what a `pg.Client`
 * does with them anyway.
 *
 * LOSS IS A FIRST-CLASS EVENT. When the connection ends without being
 * closed, every lock it held is gone and notifications sent meanwhile are
 * missed. `onLost` tells the holders the moment it happens; the session then
 * connects again on its own, listens to the same channels, and `onRestored`
 * tells whoever must treat what they heard so far as incomplete.
 */
export class PgStateSession {
  private client: SessionClient | null = null;
  private connecting: Promise<SessionClient> | null = null;
  private closed = false;
  /** Bumped on every loss, so work begun on a connection can tell it is gone. */
  private epoch = 0;
  private heartbeat: NodeJS.Timeout | undefined;
  /** Resolves once the connection that was last lost has ended, or after a moment. */
  private lostEnded: Promise<void> = Promise.resolve();
  private readonly channels = new Map<string, Set<(payload: string) => void>>();
  private readonly lostListeners = new Set<() => void>();
  private readonly restoredListeners = new Set<() => void>();

  constructor(private readonly opts: PgStateSessionOptions) {}

  /** Counts the connections this session has lost. A lock taken at one count is gone at the next. */
  get connectionEpoch(): number {
    return this.epoch;
  }

  /** Connect now, so the first statement does not pay for it. A failure is retried by the next use. */
  async start(): Promise<void> {
    await this.ready();
  }

  /** Run one statement on the session's connection, connecting first if need be. */
  async query(text: string, values?: unknown[]): Promise<Array<Record<string, unknown>>> {
    const client = await this.ready();
    try {
      const { rows } = await client.query(text, values);
      return rows;
    } catch (err) {
      // A failure the SERVER answered with (it has a severity) leaves the
      // connection as it was: the statement did not run. Any other (the
      // statement's time ran out, the socket broke) leaves it unknown whether
      // the statement ran: an advisory lock asked for may be granted a moment
      // later, on a connection whose caller has been told it failed, and
      // nobody would ever give it back. Such a connection is retired: ended,
      // which releases whatever it holds, and reported lost like any other.
      if (!answeredByServer(err)) this.markLost(client);
      throw err;
    }
  }

  /**
   * Hear every notification on `channel`. The session listens for as long as
   * it lives, across reconnects. Answers the unsubscribe.
   */
  async listen(channel: string, handler: (payload: string) => void): Promise<() => void> {
    assertChannel(channel);
    let handlers = this.channels.get(channel);
    const first = !handlers;
    if (!handlers) {
      handlers = new Set();
      this.channels.set(channel, handlers);
    }
    handlers.add(handler);
    if (first) {
      try {
        await this.query(`listen ${channel}`);
      } catch (err) {
        // Nothing is listened to: leave no trace of the attempt. Kept, the
        // entry would make the next caller skip its own LISTEN, and its
        // handler would hear nothing until the connection was made again.
        handlers.delete(handler);
        if (handlers.size === 0 && this.channels.get(channel) === handlers) this.channels.delete(channel);
        throw err;
      }
    }
    return () => {
      handlers.delete(handler);
    };
  }

  /** Called when the connection drops: what it held is gone. Answers the unsubscribe. */
  onLost(listener: () => void): () => void {
    this.lostListeners.add(listener);
    return () => this.lostListeners.delete(listener);
  }

  /** Called when a connection is back after a loss, listening again. Answers the unsubscribe. */
  onRestored(listener: () => void): () => void {
    this.restoredListeners.add(listener);
    return () => this.restoredListeners.delete(listener);
  }

  /** End the session. Its locks are released by the connection ending. Idempotent. */
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.heartbeat);
    const client = this.client;
    this.client = null;
    const connecting = this.connecting;
    // Waited for no longer than a lost connection's end is: an `end` that is
    // never answered (the server is out of reach) must not hold up the stop
    // of the worker, whose pool is ended after this.
    const inTime = (ending: Promise<unknown> | undefined): Promise<void> =>
      new Promise<void>((resolve) => {
        if (!ending) return resolve();
        const timer = setTimeout(resolve, this.opts.endWaitMs ?? 2_000);
        timer.unref?.();
        void ending
          .catch(() => undefined)
          .then(() => {
            clearTimeout(timer);
            resolve();
          });
      });
    await inTime(client?.end());
    await inTime(connecting?.then((c) => c.end()));
  }

  private ready(): Promise<SessionClient> {
    if (this.closed) return Promise.reject(new Error('The state session is closed.'));
    if (this.client) return Promise.resolve(this.client);
    this.connecting ??= this.open().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async open(): Promise<SessionClient> {
    // After the connection that was lost has ended: while it lives on at the
    // server it holds this worker's locks, and the new one would be refused
    // its own keys.
    await this.lostEnded;
    const client = await (this.opts.connect ?? this.defaultConnect)();
    const lost = () => this.markLost(client);
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', (message) => {
      for (const handler of [...(this.channels.get(message.channel) ?? [])]) {
        try {
          handler(message.payload ?? '');
        } catch (err) {
          log.error(`a listener of "${message.channel}" failed:`, { err });
        }
      }
    });
    try {
      for (const channel of this.channels.keys()) await client.query(`listen ${channel}`);
    } catch (err) {
      await client.end().catch(() => undefined);
      throw err;
    }
    if (this.closed) {
      await client.end().catch(() => undefined);
      throw new Error('The state session is closed.');
    }
    this.client = client;
    const every = this.opts.heartbeatMs ?? 15_000;
    clearInterval(this.heartbeat);
    if (every > 0) {
      this.heartbeat = setInterval(() => {
        client.query('select 1').catch(() => {
          // Not answered in time, or refused: this connection is treated as
          // gone, and ended so the server lets go of what it held.
          void client.end().catch(() => undefined);
          this.markLost(client);
        });
      }, every);
      this.heartbeat.unref?.();
    }
    return client;
  }

  private markLost(client: SessionClient): void {
    if (this.client !== client) return;
    this.client = null;
    clearInterval(this.heartbeat);
    this.epoch++;
    // Ended here, whatever said it was lost: an `error` does not always mean
    // the server let the connection go, and a connection that lived on would
    // keep its advisory locks, held by a session nobody owns any more, while
    // this worker opens the next one and is refused its own keys for good.
    // The next connection is opened only once this one has ended (see
    // `open`), or after a moment if it never says so: a connection that is
    // already gone has nothing left to end.
    const ended = client.end().catch(() => undefined);
    const waited = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.opts.endWaitMs ?? 2_000);
      timer.unref?.();
      void ended.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.lostEnded = waited;
    if (this.closed) return;
    log.error('the state connection was lost: the locks it held are gone and signals may be missed until it is back');
    for (const listener of [...this.lostListeners]) {
      try {
        listener();
      } catch (err) {
        log.error('a state-session loss listener failed:', { err });
      }
    }
    void this.reconnect();
  }

  private async reconnect(): Promise<void> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.()));
    let wait = this.opts.retryMs ?? 250;
    const max = this.opts.maxRetryMs ?? 5_000;
    while (!this.closed && !this.client) {
      try {
        await this.ready();
      } catch (err) {
        log.warn('could not open the state connection again; trying again:', {
          detail: err instanceof Error ? err.message : String(err),
        });
        await sleep(wait);
        wait = Math.min(max, wait * 2);
      }
    }
    if (this.closed || !this.client) return;
    log.info('the state connection is back');
    for (const listener of [...this.restoredListeners]) {
      try {
        listener();
      } catch (err) {
        log.error('a state-session restore listener failed:', { err });
      }
    }
  }

  private readonly defaultConnect = async (): Promise<SessionClient> => {
    const timeout = this.opts.timeoutMs ?? 10_000;
    const client = new pg.Client({
      connectionString: this.opts.connectionString,
      connectionTimeoutMillis: timeout,
      query_timeout: timeout,
      // A dead peer is otherwise noticed only by the next statement, which
      // for a worker that only listens may be never.
      keepAlive: true,
      application_name: 'hexis-state',
    });
    await client.connect();
    return client as unknown as SessionClient;
  };
}

/**
 * The channel of one knowledge base, for one purpose. `tenantKey` is empty
 * for a single-tenant deployment, whose channel is the bare prefix.
 *
 * A channel name is an identifier of at most 63 characters, so the key
 * cannot go into it whole. What goes in is 160 bits of its SHA-256: two
 * knowledge bases in one database share a channel only if those collide,
 * which a short checksum would let happen by chance and this does not.
 */
export function tenantChannel(prefix: string, tenantKey: string): string {
  const channel = tenantKey
    ? `${prefix}_${createHash('sha256').update(tenantKey).digest('hex').slice(0, 40)}`
    : prefix;
  assertChannel(channel);
  return channel;
}

/** A channel name goes into `LISTEN` unquoted, so it is held to a plain identifier. */
export function assertChannel(channel: string): void {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(channel)) {
    throw new Error(`A notification channel is a lowercase identifier of at most 63 characters; got "${channel}"`);
  }
}
