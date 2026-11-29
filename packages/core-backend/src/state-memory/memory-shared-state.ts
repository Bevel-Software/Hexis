import type {
  CounterWindow,
  ISharedCounter,
  ISharedState,
  ISharedStore,
  StoreDeclaration,
  StoreWriteOptions,
} from '../contracts/state/index.js';

interface Row {
  /** The value as JSON text: what another worker would read back, and a copy nobody else holds a reference to. */
  json: string;
  /** Epoch milliseconds, or null for no lifetime. */
  expiresAt: number | null;
}

const NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The shared stores inside one process. Values are kept as JSON text, so a
 * value that would not survive the trip to a database fails here too, and a
 * caller never shares an object with the store.
 */
export class MemorySharedState implements ISharedState {
  private readonly stores = new Map<string, Map<string, Row>>();

  constructor(private readonly now: () => number = Date.now) {}

  store<V>(declaration: StoreDeclaration<V>): ISharedStore<V> {
    return new MemoryStore<V>(this.rowsOf(declaration.name), this.now);
  }

  counter(declaration: StoreDeclaration<CounterWindow>): ISharedCounter {
    const rows = this.rowsOf(declaration.name);
    const now = this.now;
    const live = (key: string): CounterWindow | undefined => {
      const row = rows.get(key);
      if (!row) return undefined;
      const window = JSON.parse(row.json) as CounterWindow;
      if (window.resetAt <= now()) {
        rows.delete(key);
        return undefined;
      }
      return window;
    };
    return {
      async increment(key, windowMs) {
        const current = live(key);
        const next: CounterWindow = current
          ? { count: current.count + 1, resetAt: current.resetAt }
          : { count: 1, resetAt: now() + windowMs };
        rows.set(key, { json: JSON.stringify(next), expiresAt: next.resetAt });
        return next;
      },
      async peek(key) {
        return live(key);
      },
      async reset(key) {
        rows.delete(key);
      },
    };
  }

  async sweepExpired(): Promise<number> {
    const now = this.now();
    let removed = 0;
    for (const rows of this.stores.values()) {
      for (const [key, row] of rows) {
        if (row.expiresAt !== null && row.expiresAt <= now) {
          rows.delete(key);
          removed++;
        }
      }
    }
    return removed;
  }

  /** The names of the stores asked for, for the state register. */
  declared(): string[] {
    return [...this.stores.keys()].sort();
  }

  private rowsOf(name: string): Map<string, Row> {
    if (!NAME.test(name)) throw new Error(`A shared store's name is lowercase words and dashes; got "${name}"`);
    let rows = this.stores.get(name);
    if (!rows) {
      rows = new Map();
      this.stores.set(name, rows);
    }
    return rows;
  }
}

class MemoryStore<V> implements ISharedStore<V> {
  constructor(
    private readonly rows: Map<string, Row>,
    private readonly now: () => number,
  ) {}

  private live(key: string): Row | undefined {
    const row = this.rows.get(key);
    if (!row) return undefined;
    if (row.expiresAt !== null && row.expiresAt <= this.now()) {
      this.rows.delete(key);
      return undefined;
    }
    return row;
  }

  private write(key: string, value: V, opts: StoreWriteOptions | undefined): void {
    const json = JSON.stringify(value) as string | undefined;
    // `undefined`, a function, a symbol: nothing to write down. Refused here,
    // where it is written, and not at the read that would fail to parse it.
    if (typeof json !== 'string') {
      throw new TypeError(`A shared record is plain JSON; "${key}" was given a value that cannot be written (${typeof value}).`);
    }
    this.rows.set(key, {
      json,
      expiresAt: opts?.ttlMs === undefined ? null : this.now() + opts.ttlMs,
    });
  }

  async get(key: string): Promise<V | undefined> {
    const row = this.live(key);
    return row ? (JSON.parse(row.json) as V) : undefined;
  }

  async set(key: string, value: V, opts?: StoreWriteOptions): Promise<void> {
    this.write(key, value, opts);
  }

  async setIfAbsent(key: string, value: V, opts?: StoreWriteOptions): Promise<boolean> {
    if (this.live(key)) return false;
    this.write(key, value, opts);
    return true;
  }

  async delete(key: string): Promise<boolean> {
    const had = this.live(key) !== undefined;
    this.rows.delete(key);
    return had;
  }

  async take(key: string): Promise<V | undefined> {
    const row = this.live(key);
    if (!row) return undefined;
    this.rows.delete(key);
    return JSON.parse(row.json) as V;
  }

  async update(key: string, change: (current: V | undefined) => V | undefined, opts?: StoreWriteOptions): Promise<V | undefined> {
    const row = this.live(key);
    const next = change(row ? (JSON.parse(row.json) as V) : undefined);
    if (next === undefined) {
      this.rows.delete(key);
      return undefined;
    }
    // A record that was there keeps its lifetime unless a new one is given.
    if (row && opts?.ttlMs === undefined) this.rows.set(key, { json: JSON.stringify(next), expiresAt: row.expiresAt });
    else this.write(key, next, opts);
    return next;
  }

  async entries(): Promise<Array<[string, V]>> {
    const out: Array<[string, V]> = [];
    for (const key of [...this.rows.keys()]) {
      const row = this.live(key);
      if (row) out.push([key, JSON.parse(row.json) as V]);
    }
    return out;
  }
}
