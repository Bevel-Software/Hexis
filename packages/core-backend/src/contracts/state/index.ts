/**
 * The state contracts: the only ways a module keeps something that outlives
 * one request.
 *
 * Several identical server-workers serve one deployment, and any request
 * may land on any of them. A plain field on a service (`new Map()`, a
 * counter, a timer) exists once per worker, so whatever it holds is invisible
 * to the others. Each need has a contract here instead, and a module asks
 * for the one that matches what the state is:
 *
 * | The state is…                                             | Ask for            |
 * |-----------------------------------------------------------|--------------------|
 * | remembered to avoid reading something again               | a cache            |
 * | left by one request for a later one                       | a shared store     |
 * | a count per key over a time window                        | a shared counter   |
 * | "only one of these at a time"                             | a keyed lock       |
 * | "callers asking at the same moment share one run"         | an in-flight guard |
 * | work on a timer or at start                               | a job              |
 * | something other workers must hear about                   | a signal           |
 *
 * This folder holds interfaces and data only. `state-memory/` implements
 * them inside one process (tests, and a deployment that runs one worker);
 * `state-postgres/` implements them across workers. A module imports from
 * here and is handed an implementation by the server-worker's wiring.
 */
export type {
  AskTopic,
  ISignal,
  SignalAudience,
  SignalListener,
  SignalOrigin,
  SignalTopic,
} from './signal.contract.js';
export {
  LOCK_REFUSED,
  LockOrderError,
  LockWaitTimeoutError,
  type IKeyedLock,
  type LockKind,
  type LockOptions,
  type LockRefused,
} from './keyed-lock.contract.js';
export type {
  CounterWindow,
  ISharedCounter,
  ISharedState,
  ISharedStore,
  StoreDeclaration,
  StoreWriteOptions,
} from './shared-store.contract.js';
export type { ILease } from './lease.contract.js';
export type { IJobRunner, JobDeclaration } from './job.contract.js';
export type { CacheDeclaration, CacheDropRule, CacheToken, ICaches, IWorkerCache } from './cache.contract.js';
export type { IInFlight, IInFlightGuards } from './in-flight.contract.js';

import type { ICaches } from './cache.contract.js';
import type { IInFlightGuards } from './in-flight.contract.js';
import type { IJobRunner } from './job.contract.js';
import type { IKeyedLock } from './keyed-lock.contract.js';
import type { ILease } from './lease.contract.js';
import type { ISharedState } from './shared-store.contract.js';
import type { ISignal } from './signal.contract.js';

/** Everything the server-worker's wiring hands to the modules: one implementation per contract. */
export interface StateServices {
  readonly signal: ISignal;
  readonly locks: IKeyedLock;
  readonly shared: ISharedState;
  readonly lease: ILease;
  readonly jobs: IJobRunner;
  readonly caches: ICaches;
  readonly inFlight: IInFlightGuards;
}
