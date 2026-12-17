/**
 * The repositories of a deployment: which exist, where each lives and how
 * the last exchange with its remote went. Consumers depend on
 * `IRepositoryStore`; the composition root builds the `DbRepositoryStore`.
 */
export type {
  CreateRepositoryInput,
  FirstRepositoryFacts,
  IRepositoryStore,
  RepositoryCrMirror,
  RepositoryPatch,
  RepositoryRecord,
  RepositorySource,
  RepositorySyncDirection,
  RepositorySyncErrorKind,
  RepositorySyncOutcome,
} from './repositories.contract.js';
export { RepositoryRefusedError, assertRepositoryKey, isFirstRepository } from './repository-key.js';
export { DbRepositoryStore } from './repository.store.js';
// The repositories beside the first, as a running server reads them: without waiting, the same on every server-worker.
export {
  RepositoryRegistry,
  gitUsernameForUrl,
  type IRepositoryRegistry,
  type RepositoryRegistryOptions,
} from './repository-registry.js';
