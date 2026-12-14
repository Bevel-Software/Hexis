/**
 * The files of a space kept in the database only: a personal space (D33).
 * Storage only; who may read or change a space is asked by the caller.
 */
export { SPACE_FILE_MAX_BYTES, SpaceFiles, type SpaceFileWrite, type SpaceFilesDeps } from './space-files.js';
export { createSpaceFilesRoutes, type SpaceFilesRoutesDeps, type SpaceFilesSpace } from './space-files.routes.js';
