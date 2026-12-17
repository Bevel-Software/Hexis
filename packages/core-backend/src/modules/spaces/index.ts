/**
 * The spaces of a deployment: named collections of content, each a folder
 * of a repository or kept in the database only. Consumers depend on
 * `ISpaceStore`; the composition root builds the `DbSpaceStore`.
 */
export type { CreateSpaceInput, ISpaceStore, SpaceApp, SpaceByName, SpaceKind, SpaceRecord } from './spaces.contract.js';
export { RESERVED_SPACE_NAME, SpaceRefusedError, spaceFolderProblem, spaceFoldersOverlap, spaceNameProblem } from './space-names.js';
export { DbSpaceStore } from './space.store.js';
// Space paths (`<Space>/<rest>` on a branch) and the repository paths behind them.
export {
  branchInRepository,
  resolveSpacePath,
  spaceHolding,
  spacePathOf,
  type DefaultBranches,
  type SpaceAddress,
  type SpaceView,
} from './space-paths.js';
// The spaces as every request reads them, the same on every server-worker.
export { SpaceDirectory, type ISpaceDirectory, type SpaceDirectoryOptions } from './space-directory.js';
// Making, changing and removing spaces, and the repositories behind them.
export {
  SpacesService,
  type CreateSpaceRequest,
  type SpaceConnectionCheck,
  type SpaceSummary,
  type SpacesServiceDeps,
  type UpdateSpaceRequest,
} from './spaces.service.js';
export { createSpacesRoutes, type SpacesRoutesDeps } from './spaces.routes.js';
export { registerSpacesTools, type SpacesToolsDeps } from './spaces.tools.js';
export { createNodeIdRoutes, type NodeIdRoutesDeps } from './node-id.routes.js';
export { SPACE_SYNC_EVERY_MS, SpaceSync, type SpaceSyncDeps } from './space-sync.js';
export { ensureManagedSpaceRepository, type ManagedSpaceAuthor } from './managed-space-repository.js';
// Changing where an existing space keeps its content, and what becomes of a removed space and its repository.
export { SpaceSourceChange, type SpaceSourceChangeDeps, type SpaceSourceRequest } from './space-source-change.js';
export { SPACE_BIN_EVERY_MS, SPACE_BIN_KEEPS_MS, SpaceBin, type SpaceBinDeps } from './space-bin.js';
export { personalSpaceErasure, type PersonalSpaceErasureDeps } from './personal-space-erasure.js';
export { RepositoryFolders, type IRepositoryFolders, type RepositoryFoldersOptions } from './repository-folders.js';
export { DbRepositoryWork, type IRepositoryWork, type RepositoryWork } from './repository-work.js';
// Where released content is kept and judged, for the Skills & Tools catalogues.
export {
  ReleasedPlaces,
  openTree,
  type CataloguePlaces,
  type OpenedTree,
  type ReleasedPlace,
  type SkillsSpace,
  type StoreTreeFiles,
  type TreeOpener,
} from './released-places.js';
// Space paths at the edge of the agent tools: in before a handler runs, out in what it reports.
export {
  ANSWERED_PATH_KEYS,
  SENTENCE_KEYS,
  toWorkspaceArgs,
  withBranchesInSpace,
  withChangedFilesBySpace,
  withOutwardPaths,
  type ToWorkspaceArgsOptions,
  type WorkspaceArgs,
} from './tool-space-paths.js';
