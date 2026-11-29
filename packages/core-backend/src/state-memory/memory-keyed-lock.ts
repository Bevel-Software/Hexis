import { AsyncLocalStorage } from 'node:async_hooks';
import {
  LOCK_REFUSED,
  LockOrderError,
  LockWaitTimeoutError,
  type IKeyedLock,
  type LockKind,
  type LockOptions,
  type LockRefused,
} from '../contracts/state/index.js';
import { logger } from '../shared/logging.js';

const log = logger('lock');

/** Ten minutes: a net under a wedged holder, not a throttle. A busy checkout's queue is far shorter. */
export const DEFAULT_LOCK_WAIT_MS = 10 * 60_000;

export interface MemoryKeyedLockOptions {
  /**
   * What an out-of-order request does. `throw` (the default) refuses it with
   * a {@link LockOrderError}; `log` reports it once per pair of kinds and
   * lets the call through, for a deployment that would rather keep serving
   * while the report is acted on.
   */
  onOrderViolation?: 'throw' | 'log';
  /** Test seam. */
  setTimeout?: (fn: () => void, ms: number) => { unref?: () => void };
  clearTimeout?: (timer: unknown) => void;
}

interface KeyState {
  /** Tail of the exclusive holders and waiters. */
  tail: Promise<unknown>;
  /** Exclusive calls holding or waiting. While above zero, no shared holder is admitted. */
  exclusive: number;
  /** Shared holders running now. */
  shared: Set<Promise<unknown>>;
}

/** One lock a caller holds, as the order check sees it. */
interface HeldFrame {
  kind: string;
  rank: number;
  released: boolean;
}

/**
 * The keyed lock inside one process. On its own it is the whole lock for a
 * deployment of one worker; an implementation that spans workers runs its
 * own exclusion INSIDE this one's, so a worker never competes with itself
 * for the lock it shares with the others.
 *
 * Exclusive holders of a key run one after another in call order; several
 * keys are reserved in one synchronous step, so no caller is ever left
 * holding one key while waiting for another (see `WorkspaceMutex`, which
 * this replaces, for the reasoning).
 */
export class MemoryKeyedLock implements IKeyedLock {
  private readonly keys = new Map<string, KeyState>();
  private readonly held = new AsyncLocalStorage<readonly HeldFrame[]>();
  private readonly reported = new Set<string>();

  constructor(private readonly opts: MemoryKeyedLockOptions = {}) {}

  async run<T>(kind: LockKind, keys: readonly string[], fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
    const frame = this.enter(kind);
    const names = [...new Set(keys)].sort().map((key) => `${kind.name}:${key}`);
    if (names.length === 0) return this.held.run([...this.activeFrames(), frame], fn).finally(() => (frame.released = true));

    const states = names.map((name) => this.stateOf(name));
    // Reserved in ONE synchronous step: the tails are read and rewritten with
    // no await between, and `exclusive` goes up before anything is awaited,
    // so a shared caller arriving now is refused rather than slipping in.
    for (const state of states) state.exclusive++;
    const before = Promise.all(states.map((state) => state.tail.catch(() => undefined)));
    let abandoned = false;
    let started = false;
    const turn = before
      .then(() => Promise.allSettled(states.flatMap((state) => [...state.shared])))
      .then(() => {
        if (abandoned) return undefined as T;
        started = true;
        return this.held.run([...this.activeFrames(), frame], fn);
      });
    const settled = turn.then(
      () => undefined,
      () => undefined,
    );
    for (const state of states) state.tail = settled;
    void settled.then(() => {
      frame.released = true;
      names.forEach((name, i) => this.leave(name, states[i]!, settled));
    });

    const waitMs = opts.waitMs ?? kind.waitMs ?? DEFAULT_LOCK_WAIT_MS;
    const startedAt = Date.now();
    const set = this.opts.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
    const clear = this.opts.clearTimeout ?? ((timer: unknown) => clearTimeout(timer as NodeJS.Timeout));
    let timer: { unref?: () => void } | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = set(() => {
        if (started) return;
        abandoned = true;
        reject(new LockWaitTimeoutError(kind.name, keys, Date.now() - startedAt));
      }, waitMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([turn, timedOut]);
    } finally {
      clear(timer);
    }
  }

  async tryShared<T>(kind: LockKind, key: string, fn: () => Promise<T>): Promise<T | LockRefused> {
    const frame = this.enter(kind);
    const name = `${kind.name}:${key}`;
    const state = this.stateOf(name);
    if (state.exclusive > 0) {
      this.leave(name, state, null);
      return LOCK_REFUSED;
    }
    const running = this.held.run([...this.activeFrames(), frame], fn);
    const settled = running.then(
      () => undefined,
      () => undefined,
    );
    state.shared.add(settled);
    try {
      return await running;
    } finally {
      frame.released = true;
      state.shared.delete(settled);
      this.leave(name, state, null);
    }
  }

  /** How many keys are held or waited for right now. For tests and diagnostics. */
  get activeKeys(): number {
    return this.keys.size;
  }

  private stateOf(name: string): KeyState {
    let state = this.keys.get(name);
    if (!state) {
      state = { tail: Promise.resolve(), exclusive: 0, shared: new Set() };
      this.keys.set(name, state);
    }
    return state;
  }

  /** An exclusive call finished (`settled` is its tail) or a shared one did (`null`): forget the key once nothing uses it. */
  private leave(name: string, state: KeyState, settled: Promise<unknown> | null): void {
    if (settled) state.exclusive--;
    if (state.exclusive === 0 && state.shared.size === 0 && this.keys.get(name) === state) this.keys.delete(name);
  }

  private activeFrames(): HeldFrame[] {
    return (this.held.getStore() ?? []).filter((frame) => !frame.released);
  }

  /** The order check: a caller holding a lock may only ask for a kind of a higher rank. */
  private enter(kind: LockKind): HeldFrame {
    const blocking = this.activeFrames().find((frame) => frame.rank >= kind.rank);
    if (blocking) {
      if ((this.opts.onOrderViolation ?? 'throw') === 'throw') throw new LockOrderError(blocking.kind, kind.name);
      const pair = `${blocking.kind}>${kind.name}`;
      if (!this.reported.has(pair)) {
        this.reported.add(pair);
        log.error('lock order violated; this can deadlock and must be fixed:', {
          err: new LockOrderError(blocking.kind, kind.name),
        });
      }
    }
    return { kind: kind.name, rank: kind.rank, released: false };
  }
}
