/**
 * The queue of changes waiting to be applied, one per workspace. Consumers
 * depend on `IChangeQueue`; the composition root builds the `DbChangeQueue`.
 */
export type {
  ChangeAuthor,
  ChangeQueueEntry,
  ChangeQueueItem,
  ChangeQueueKind,
  ChangeQueueOperation,
  ChangeQueueStatus,
  EnqueueChangeInput,
  IChangeQueue,
} from './change-queue.contract.js';
export { DbChangeQueue } from './change-queue.store.js';
