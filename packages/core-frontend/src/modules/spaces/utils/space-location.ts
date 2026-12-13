import type { SpaceApp, SpaceSummary } from '../services/spaces.api';
import { inSameRepository, isFirstRepositoryBranch } from './branch-label';

/** A space whose files can be read: it has a branch to read them on. */
export type ReachableSpace = SpaceSummary & { defaultBranch: string };

/** Whether the space can be opened. A space with no repository cannot yet, and is not listed. */
export function isReachable(space: SpaceSummary): space is ReachableSpace {
  return space.source !== 'database' && typeof space.defaultBranch === 'string' && space.defaultBranch !== '';
}

/** The spaces of one app, in the order the server gave them. */
export function spacesOfApp(spaces: readonly ReachableSpace[], app: SpaceApp): ReachableSpace[] {
  return spaces.filter((space) => space.app === app);
}

/** Whether the space is in the repository the deployment was set up with. */
export function isInFirstRepository(space: ReachableSpace): boolean {
  return isFirstRepositoryBranch(space.defaultBranch);
}

/**
 * The space's root folder as the workspace names it: `<kbDirName>` for a
 * space that is everything on its branch, `<kbDirName>/<folder>` otherwise.
 */
export function spaceRootPath(space: Pick<SpaceSummary, 'folder'>, kbDirName: string): string {
  return space.folder ? `${kbDirName}/${space.folder}` : kbDirName;
}

/** Whether `path` (relative to the branch's root, no `kbDirName`) is the space's folder or inside it. */
export function folderHolds(folder: string, path: string): boolean {
  return folder === '' || path === folder || path.startsWith(`${folder}/`);
}

/**
 * The space a location is in: the one whose branch is in the same repository
 * as `branch` and whose folder holds `path` (relative to the branch's root).
 * When folders nest, the deepest one wins. Null when no space holds it.
 */
export function spaceHolding<T extends ReachableSpace>(
  spaces: readonly T[],
  branch: string | null,
  path: string,
): T | null {
  if (!branch) return null;
  let best: T | null = null;
  for (const space of spaces) {
    if (!inSameRepository(space.defaultBranch, branch)) continue;
    if (!folderHolds(space.folder, path)) continue;
    // With no path, only a space that is the whole branch is "here".
    if (path === '' && space.folder !== '') continue;
    if (!best || space.folder.length > best.folder.length) best = space;
  }
  return best;
}

/**
 * The default branch of the repository `branch` is in. For the repository
 * the deployment was set up with that is `firstDefault` (the deployment's
 * own default branch). For any other it is the branch its spaces are read
 * on. Drafts and change requests belong to a repository, so this is the
 * branch a draft there starts from and is proposed into.
 */
export function defaultBranchOfRepository(
  spaces: readonly ReachableSpace[],
  branch: string | null | undefined,
  firstDefault: string,
): string {
  if (!branch || isFirstRepositoryBranch(branch)) return firstDefault;
  return spaces.find((space) => inSameRepository(space.defaultBranch, branch))?.defaultBranch ?? firstDefault;
}

/** `path` without its leading `<kbDirName>/`: the path the server and a space's folder speak. Null when outside. */
export function pathBelowKbDir(workspacePath: string | null, kbDirName: string | null): string | null {
  if (workspacePath === null || !kbDirName) return null;
  if (workspacePath === kbDirName) return '';
  return workspacePath.startsWith(`${kbDirName}/`) ? workspacePath.slice(kbDirName.length + 1) : null;
}
