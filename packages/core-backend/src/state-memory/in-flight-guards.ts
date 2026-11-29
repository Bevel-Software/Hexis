import type { IInFlight, IInFlightGuards } from '../contracts/state/index.js';

/** The in-flight guards of one server-worker. See the contract for what a guard is and is not. */
export class InFlightGuards implements IInFlightGuards {
  private readonly names = new Set<string>();

  create(name: string): IInFlight {
    if (this.names.has(name)) {
      throw new Error(`Two in-flight guards are named "${name}"; a guard's name is unique in the deployment`);
    }
    this.names.add(name);
    return new InFlight();
  }

  declared(): readonly string[] {
    return [...this.names].sort();
  }
}

class InFlight implements IInFlight {
  private readonly running = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const existing = this.running.get(key);
    if (existing) return existing as Promise<T>;
    let started: Promise<T>;
    try {
      started = work();
    } catch (err) {
      return Promise.reject(err);
    }
    const tracked = started.finally(() => {
      if (this.running.get(key) === tracked) this.running.delete(key);
    });
    this.running.set(key, tracked);
    return tracked;
  }

  has(key: string): boolean {
    return this.running.has(key);
  }
}
