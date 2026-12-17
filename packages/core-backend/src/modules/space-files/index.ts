/**
 * What a space holds on its default branch, and the one way to change it
 * (build note 22). Storage only; who may read or change a space is asked by
 * the caller.
 */
export {
  SPACE_FILE_MAX_BYTES,
  SpaceFiles,
  type ChangeBy,
  type SpaceFileWrite,
  type SpaceFilesDeps,
  type SpaceRepository,
  type WriteExpectation,
} from './space-files.js';
export { createSpaceFilesRoutes, type SpaceFilesRoutesDeps, type SpaceFilesSpace } from './space-files.routes.js';
