import type { SpaceApp, SpaceSummary } from '../services/spaces.api';
import { inSameRepository } from './branch-label';

/** A space whose files can be read: it has a branch to read them on. */
export type ReachableSpace = SpaceSummary & { defaultBranch: string };

/** Whether the space can be opened. One whose branch is not known yet cannot, and is not listed. */
export function isReachable(space: SpaceSummary): space is ReachableSpace {
  return typeof space.defaultBranch === 'string' && space.defaultBranch !== '';
}

/** Whether this person may change the space's settings: a personal space its owner, any other whoever manages spaces. */
export function mayChangeSpace(space: Pick<SpaceSummary, 'kind' | 'owned'>, mayManage: boolean): boolean {
  return space.kind === 'personal' ? space.owned : mayManage;
}

/** The spaces of one app, in the order the server gave them. */
export function spacesOfApp(spaces: readonly ReachableSpace[], app: SpaceApp): ReachableSpace[] {
  return spaces.filter((space) => space.app === app);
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

/** `path` without its leading `<kbDirName>/`: the path the server and a space's folder speak. Null when outside. */
export function pathBelowKbDir(workspacePath: string | null, kbDirName: string | null): string | null {
  if (workspacePath === null || !kbDirName) return null;
  if (workspacePath === kbDirName) return '';
  return workspacePath.startsWith(`${kbDirName}/`) ? workspacePath.slice(kbDirName.length + 1) : null;
}
