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

/** `$n` as an expiry: null for no lifetime, else that many milliseconds from the database's now. */
const expiry = (n: number): string =>
  `case when $${n}::bigint is null then null else now() + ($${n}::bigint * interval '1 millisecond') end`;

const LIVE = '(expires_at is null or expires_at > now())';

/**
 * The shared stores in Postgres: one table (`shared_state`) for all of them,
 * a row per record. Lifetimes are judged by the database's clock on both
 * the write and the read, so two workers never disagree about whether a
 * record is still there. The pool's `search_path` already names the
 * knowledge base's schema, so each knowledge base has its own rows.
 */
export class PgSharedState implements ISharedState {
  private readonly names = new Set<string>();

  constructor(
    private readonly pool: StatePool,
    private readonly now: () => number = Date.now,
  ) {}

  store<V>(declaration: StoreDeclaration<V>): ISharedStore<V> {
    return new PgStore<V>(this.pool, this.claim(declaration.name));
  }

  counter(declaration: StoreDeclaration<CounterWindow>): ISharedCounter {
    const store = this.claim(declaration.name);
    const pool = this.pool;
    const now = this.now;
    return {
      // One statement, so two workers counting at once both count. The
      // window's end travels in the value and is judged against the caller's
      // clock, passed in: the same clock that set it.
      async increment(key, windowMs) {
        const at = now();
        const { rows } = await pool.query(
          `insert into shared_state (store, key, value, expires_at)
           values ($1, $2, jsonb_build_object('count', 1, 'resetAt', $3::bigint), to_timestamp($3::double precision / 1000))
           on conflict (store, key) do update set
             value = case
               when (shared_state.value->>'resetAt')::bigint <= $4::bigint then excluded.value
               else jsonb_set(shared_state.value, '{count}', to_jsonb((shared_state.value->>'count')::int + 1))
             end,
             expires_at = case
               when (shared_state.value->>'resetAt')::bigint <= $4::bigint then excluded.expires_at
               else shared_state.expires_at
             end,
             updated_at = now()
           returning value`,
          [store, key, at + windowMs, at],
        );
        return rows[0]!.value as CounterWindow;
      },
      async peek(key) {
        const { rows } = await pool.query('select value from shared_state where store = $1 and key = $2', [store, key]);
        const window = rows[0]?.value as CounterWindow | undefined;
        return window && window.resetAt > now() ? window : undefined;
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

  /** The names of the stores asked for, for the state register. */
  declared(): string[] {
    return [...this.names].sort();
  }

  private claim(name: string): string {
    if (!NAME.test(name)) throw new Error(`A shared store's name is lowercase words and dashes; got "${name}"`);
    this.names.add(name);
    return name;
  }
}

class PgStore<V> implements ISharedStore<V> {
  constructor(
    private readonly pool: StatePool,
    private readonly store: string,
  ) {}

  async get(key: string): Promise<V | undefined> {
    const { rows } = await this.pool.query(`select value from shared_state where store = $1 and key = $2 and ${LIVE}`, [
      this.store,
      key,
    ]);
    return rows[0]?.value as V | undefined;
  }

  async set(key: string, value: V, opts?: StoreWriteOptions): Promise<void> {
    await this.pool.query(
      `insert into shared_state (store, key, value, expires_at) values ($1, $2, $3::jsonb, ${expiry(4)})
       on conflict (store, key) do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now()`,
      [this.store, key, JSON.stringify(value), opts?.ttlMs ?? null],
    );
  }

  async setIfAbsent(key: string, value: V, opts?: StoreWriteOptions): Promise<boolean> {
    // An expired row is absent: the conflict branch replaces it, and only it.
    const { rowCount } = await this.pool.query(
      `insert into shared_state (store, key, value, expires_at) values ($1, $2, $3::jsonb, ${expiry(4)})
       on conflict (store, key) do update set value = excluded.value, expires_at = excluded.expires_at, updated_at = now()
         where shared_state.expires_at is not null and shared_state.expires_at <= now()`,
      [this.store, key, JSON.stringify(value), opts?.ttlMs ?? null],
    );
    return (rowCount ?? 0) > 0;
  }

  async delete(key: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      `delete from shared_state where store = $1 and key = $2 returning ${LIVE} as live`,
      [this.store, key],
    );
    return rows[0]?.live === true;
  }

  async take(key: string): Promise<V | undefined> {
    const { rows } = await this.pool.query(
      `delete from shared_state where store = $1 and key = $2 returning value, ${LIVE} as live`,
      [this.store, key],
    );
    return rows[0]?.live === true ? (rows[0].value as V) : undefined;
  }

  async update(key: string, change: (current: V | undefined) => V | undefined, opts?: StoreWriteOptions): Promise<V | undefined> {
    const client = await this.pool.connect();
    let failed: Error | undefined;
    try {
      await client.query('begin');
      // A lock on the key itself, held to the end of the transaction: it
      // orders writers of a key that has no row yet, which `for update`
      // cannot (there is nothing to lock).
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`shared_state:${this.store}:${key}`]);
      const { rows } = await client.query(`select value from shared_state where store = $1 and key = $2 and ${LIVE}`, [
        this.store,
        key,
      ]);
      const next = change(rows[0]?.value as V | undefined);
      if (next === undefined) {
        await client.query('delete from shared_state where store = $1 and key = $2', [this.store, key]);
      } else {
        // A live record keeps the lifetime it had unless a new one is given;
        // an expired row is absent, so what replaces it starts afresh.
        await client.query(
          `insert into shared_state (store, key, value, expires_at) values ($1, $2, $3::jsonb, ${expiry(4)})
           on conflict (store, key) do update set
             value = excluded.value,
             expires_at = case
               when $4::bigint is null and (shared_state.expires_at is null or shared_state.expires_at > now())
                 then shared_state.expires_at
               else excluded.expires_at
             end,
             updated_at = now()`,
          [this.store, key, JSON.stringify(next), opts?.ttlMs ?? null],
        );
      }
      await client.query('commit');
      return next;
    } catch (err) {
      failed = err instanceof Error ? err : new Error(String(err));
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      // A connection whose transaction failed goes back only if the rollback
      // could run; `release(err)` destroys it otherwise.
      client.release(failed && /connection|terminat/i.test(failed.message) ? failed : undefined);
    }
  }

  async entries(): Promise<Array<[string, V]>> {
    const { rows } = await this.pool.query(`select key, value from shared_state where store = $1 and ${LIVE} order by key`, [
      this.store,
    ]);
    return rows.map((row) => [row.key as string, row.value as V]);
  }
}
