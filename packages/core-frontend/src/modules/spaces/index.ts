/**
 * Spaces' public surface: what other modules may use without reaching into
 * the module's files. A space is a named collection of content in one app
 * (Knowledge, or Skills & Tools).
 *
 * Components are not here: a module's index never re-exports components.
 * Import them by file (`modules/spaces/components/...`).
 */
export {
  SpaceRefusal,
  createSpace,
  listConnectedRepositories,
  listSpaces,
  removeSpace,
  syncSpace,
  updateSpace,
} from './services/spaces.api';
export type {
  ConnectedRepositories,
  ConnectedRepository,
  CreateSpaceRequest,
  SpaceSourceChange,
  SpaceApp,
  SpaceCrMirror,
  SpaceMirror,
  SpaceSummary,
  SpaceSyncDirection,
  SpacesList,
  UpdateSpaceRequest,
} from './services/spaces.api';
export { SpacesContext, useSpaces, type SpacesState } from './state/spaces-context';
export { SPACE_SETTINGS_PARAM, spaceSettingsIdOf, useSpaceSettingsLink, type SpaceSettingsLink } from './hooks/useSpaceSettingsLink';
export {
  branchLabel,
  inSameRepository,
  isFirstRepositoryBranch,
  repositoryOfBranch,
  siblingBranch,
} from './utils/branch-label';
export { cataloguePlaceOf, cataloguePrefixOf, spaceOfCataloguePath, type CataloguePlace } from './utils/catalogue-place';
export {
  defaultBranchOfRepository,
  folderHolds,
  isInFirstRepository,
  isReachable,
  pathBelowKbDir,
  spaceHolding,
  spaceRootPath,
  spacesOfApp,
  type ReachableSpace,
} from './utils/space-location';
