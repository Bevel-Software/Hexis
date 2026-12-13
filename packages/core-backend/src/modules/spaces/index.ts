/**
 * The spaces of a deployment: named collections of content, each a folder
 * of a repository or kept in the database only. Consumers depend on
 * `ISpaceStore`; the composition root builds the `DbSpaceStore`.
 */
export type { CreateSpaceInput, ISpaceStore, SpaceApp, SpaceByName, SpaceKind, SpaceRecord } from './spaces.contract.js';
export { RESERVED_SPACE_NAME, SpaceRefusedError, spaceFolderProblem, spaceFoldersOverlap, spaceNameProblem } from './space-names.js';
export { DbSpaceStore } from './space.store.js';
