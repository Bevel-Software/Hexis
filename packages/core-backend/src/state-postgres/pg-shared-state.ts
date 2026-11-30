import type {
  CounterWindow,
  ISharedCounter,
  ISharedState,
  ISharedStore,
  StoreDeclaration,
  StoreWriteOptions,
} from '../contracts/state/index.js';

/** The slice of a `pg.Pool` the stores use. */
export interface StatePool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  connect(): Promise<{
    query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
    release(err?: Error | boolean): void;
  }>;
}

const NAME = /^[a-z][a-z0-9-]*$/;
/** How long one write may take, its wait for the key included, before its connection is destroyed. */
const WRITE_MS = 30_000;

/**
 * The database's clock AS IT IS READ, not `now()`. `now()` is the moment the
 * transaction began, and a write here begins its transaction and THEN waits
 * for the key's lock: judged by `now()`, a record that ran out while the
 * write waited would still count as there (taken, kept from being replaced),
 * and a lifetime would be counted from before the wait.
 */
const CLOCK = 'clock_timestamp()';

/** `$n` as an expiry: null for no lifetime, else that many milliseconds from the database's clock. */
const expiry = (n: number): string =>
  `case when $${n}::bigint is null then null else ${CLOCK} + ($${n}::bigint * interval '1 millisecond') end`;

const LIVE = `(expires_at is null or expires_at > ${CLOCK})`;

/**
 * The shared stores in Postgres: one table (`shared_state`) for all of them,
 * a row per record. Lifetimes are judged by the database's clock on both
 * the write and the read, so two workers never disagree about whether a
 * record is still there. The pool's `search_path` already names the
 * knowledge base's schema, so each knowledge base has its own rows.
 */
export class PgSharedState implements ISharedState {
  constructor(
    private readonly pool: StatePool,
    private readonly opts: { /** How long one write may take, its wait for the key included. Default 30 s. */ writeMs?: number } = {},
  ) {}

  store<V>(declaration: StoreDeclaration<V>): ISharedStore<V> {
    return new PgStore<V>(this.pool, this.claim(declaration.name), this.opts.writeMs ?? WRITE_MS);
  }

  counter(declaration: StoreDeclaration<CounterWindow>): ISharedCounter {
    const store = this.claim(declaration.name);
    const pool = this.pool;
    // "Now", in epoch milliseconds, by the DATABASE's clock. A window is
    // opened, judged over and read by this one clock, whichever worker asks:
    // two workers whose own clocks differ would otherwise disagree about
    // when one shared window ends.
    const NOW_MS = `(extract(epoch from clock_timestamp()) * 1000)::bigint`;
    return {
      // One statement, so two workers counting at once both count. The
      // window's end travels in the value. A new window ends `windowMs` from
      // now, so "the old one is over" reads: it ended at or before the new
      // one's end less `windowMs`.
      async increment(key, windowMs) {
        const { rows } = await pool.query(
          `insert into shared_state (store, key, value, expires_at)
           select $1, $2, jsonb_build_object('count', 1, 'resetAt', t.at + $3::bigint),
                  to_timestamp((t.at + $3::bigint)::double precision / 1000)
             from (select ${NOW_MS} as at) t
           on conflict (store, key) do update set
             value = case
               when (shared_state.value->>'resetAt')::bigint <= (excluded.value->>'resetAt')::bigint - $3::bigint then excluded.value
               else jsonb_set(shared_state.value, '{count}', to_jsonb((shared_state.value->>'count')::int + 1))
             end,
             expires_at = case
               when (shared_state.value->>'resetAt')::bigint <= (excluded.value->>'resetAt')::bigint - $3::bigint then excluded.expires_at
               else shared_state.expires_at
             end,
             updated_at = now()
           returning value`,
          [store, key, windowMs],
        );
        return rows[0]!.value as CounterWindow;
      },
      async peek(key) {
        const { rows } = await pool.query(
          `select value from shared_state where store = $1 and key = $2 and (value->>'resetAt')::bigint > ${NOW_MS}`,
          [store, key],
        );
        return rows[0]?.value as CounterWindow | undefined;
      },
      async reset(key) {
        await pool.query('delete from shared_state where store = $1 and key = $2', [store, key]);
      },
    };
  }

  async sweepExpired(): Promise<number> {
    const { rowCount } = await this.pool.query('delete from shared_state where expires_at is not null and expires_at <= now()');
    return rowCount ?? 0;
  }

  private claim(name: string): string {
    if (!NAME.test(name)) throw new Error(`A shared store's name is lowercase words and dashes; got "${name}"`);
    return name;
  }
}

/** Whether a statement's failure is the server's own answer (it names a severity), as opposed to no answer at all. */
function answeredByServer(err: unknown): boolean {
  return typeof err === 'object' && err !== null && typeof (err as { severity?: unknown }).severity === 'string';
}

class PgStore<V> implements ISharedStore<V> {
  constructor(
    private readonly pool: StatePool,
    private readonly store: string,
    private readonly writeMs: number,
  ) {}

  async get(key: string): Promise<V | undefined> {
    const { rows } = await this.pool.query(`select value from shared_state where store = $1 and key = $2 and ${LIVE}`, [
      this.store,
      key,
    ]);
    return rows[0]?.value as V | undefined;
  }

  /**
   * Run `work` as the ONLY WRITER of `key`, in one transaction.
   *
   * Every write of a key goes through here, the single-statement ones too.
   * `update` reads a record, decides, and writes; a `set`, a `delete` or a
   * `take` that slipped between its read and its write would be undone by
   * that write (a taken record written back, a newer value replaced by one
   * computed from the older). So they all take the same lock on the key: an
   * advisory one, held to the end of the transaction, because a key with no
   * row yet has no row to lock.
   */
  private async writing<T>(key: string, work: (client: Awaited<ReturnType<StatePool['connect']>>) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    // Set when the connection can no longer be trusted: the rollback itself
    // failed, a statement was not answered by the server, or the write ran
    // out of time. Nobody knows what state its session is in.
    let broken: Error | undefined;
    // The whole write, the wait for the key included, within `writeMs`. A
    // statement that is never answered would otherwise keep this connection
    // out of the pool, and the key's lock taken, for as long as the server
    // keeps the session. Out of time, the connection is destroyed there and
    // then (which ends its transaction and gives the key back) and the write
    // has failed; whatever its statement brings later goes nowhere.
    let timer: NodeJS.Timeout | undefined;
    let destroyed = false;
    const outOfTime = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        destroyed = true;
        const err = new Error(`a write to the shared state was not finished within ${this.writeMs / 1000}s`);
        client.release(err);
        reject(err);
      }, this.writeMs);
      timer.unref?.();
    });
    // The statements of this write, so that a failure of one of them can be
    // told from a failure of the work itself (a change that refuses, by
    // throwing, is the caller's own answer and leaves the session sound).
    let unanswered: unknown;
    const session: typeof client = {
      query: async (text, values) => {
        try {
          return await client.query(text, values);
        } catch (err) {
          if (!answeredByServer(err)) unanswered = err;
          throw err;
        }
      },
      release: (err) => client.release(err),
    };
    const write = (async (): Promise<T> => {
      try {
        await session.query('begin');
        await session.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`shared_state:${this.store}:${key}`]);
        const result = await work(session);
        await session.query('commit');
        return result;
      } catch (err) {
        if (destroyed) throw err;
        if (unanswered !== undefined) {
          // A statement failed and not with the server's own answer (the
          // socket broke, the client gave up): whether it ran is unknown,
          // and so is the session. Not rolled back on it, and not returned
          // to the pool.
          broken = unanswered instanceof Error ? unanswered : new Error(String(unanswered));
          throw err;
        }
        try {
          await client.query('rollback');
        } catch (rollbackErr) {
          broken = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
        }
        throw err;
      } finally {
        // Back to the pool when the rollback ran (or nothing failed);
        // `release(err)` destroys the connection otherwise. One destroyed
        // for running out of time has been released already.
        if (!destroyed) client.release(broken);
      }
    })();
    // The write may fail after the wait has ended: said to nobody then.
    write.catch(() => undefined);
    try {
      return await Promise.race([write, outOfTime]);
    } finally {
      clearTimeout(timer);
    }
  }

  async set(key: string, value: V, opts?: StoreWriteOptions): Promise<void> {
    await this.writing(key, (client) =>
      client.query(
        `insert into shared_state (store, key, value, expires_at) values ($1, $2, $3::jsonb, ${expiry(4)})
         on conflict (store, key) do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now()`,
        [this.store, key, JSON.stringify(value), opts?.ttlMs ?? null],
      ),
    );
  }

  async setIfAbsent(key: string, value: V, opts?: StoreWriteOptions): Promise<boolean> {
    // An expired row is absent: the conflict branch replaces it, and only it.
    const { rowCount } = await this.writing(key, (client) =>
      client.query(
        `insert into shared_state (store, key, value, expires_at) values ($1, $2, $3::jsonb, ${expiry(4)})
         on conflict (store, key) do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now()
           where shared_state.expires_at is not null and shared_state.expires_at <= ${CLOCK}`,
        [this.store, key, JSON.stringify(value), opts?.ttlMs ?? null],
      ),
    );
    return (rowCount ?? 0) > 0;
  }

  async delete(key: string): Promise<boolean> {
    const { rows } = await this.writing(key, (client) =>
      client.query(`delete from shared_state where store = $1 and key = $2 returning ${LIVE} as live`, [this.store, key]),
    );
    return rows[0]?.live === true;
  }

  async take(key: string): Promise<V | undefined> {
    const { rows } = await this.writing(key, (client) =>
      client.query(`delete from shared_state where store = $1 and key = $2 returning value, ${LIVE} as live`, [this.store, key]),
    );
    return rows[0]?.live === true ? (rows[0].value as V) : undefined;
  }

  async update(key: string, change: (current: V | undefined) => V | undefined, opts?: StoreWriteOptions): Promise<V | undefined> {
    return this.writing(key, async (client) => {
      // The end the record has is read WITH it, as text so that it goes back
      // exactly as it was.
      const { rows } = await client.query(
        `select value, expires_at::text as ends from shared_state where store = $1 and key = $2 and ${LIVE}`,
        [this.store, key],
      );
      const wasThere = rows.length > 0;
      const next = change(rows[0]?.value as V | undefined);
      if (next === undefined) {
        await client.query('delete from shared_state where store = $1 and key = $2', [this.store, key]);
      } else {
        // A record that was there keeps the lifetime it had unless a new one
        // is given; an expired row is absent, so what replaces it starts
        // afresh. Both "was there" and "the lifetime it had" are what the
        // read above saw, and neither is asked of the row again here. The
        // key's lock keeps other WRITERS of the key out, but the row itself
        // can go meanwhile: it may run out between the read and this write,
        // and the sweep of expired rows (which takes no key's lock) may then
        // delete it. Written with the end it was read with, the record comes
        // back as what it is, one whose time has passed, and never as one
        // with no end.
        await client.query(
          `insert into shared_state (store, key, value, expires_at)
           values ($1, $2, $3::jsonb,
             case when $4::bigint is null and $5::boolean then $6::timestamptz else ${expiry(4)} end)
           on conflict (store, key) do update set
             value = excluded.value,
             expires_at = excluded.expires_at,
             updated_at = now()`,
          [this.store, key, JSON.stringify(next), opts?.ttlMs ?? null, wasThere, (rows[0]?.ends as string | undefined) ?? null],
        );
      }
      return next;
    });
  }

  async entries(): Promise<Array<[string, V]>> {
    const { rows } = await this.pool.query(`select key, value from shared_state where store = $1 and ${LIVE} order by key`, [
      this.store,
    ]);
    return rows.map((row) => [row.key as string, row.value as V]);
  }
}
