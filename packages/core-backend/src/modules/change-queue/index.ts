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
// Brings git in step with the nodes: commits each queued change, in order.
export { CHANGE_RUNNER_EVERY_MS, ChangeRunner, type ChangeRunnerDeps } from './change-runner.js';
export { mergeTexts } from './merge-texts.js';
