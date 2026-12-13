import { logger } from '../../../shared/logging.js';
import { openTree, type OpenedTree, type ReleasedPlaces, type SkillsSpace, type TreeOpener } from '../../spaces/index.js';
import type { Discovery, PluginSource } from './plugin-source.js';

const log = logger('plugins');

/** One Skills & Tools space, opened on its default branch, with the plugins found in it. */
export interface SpacePlugins {
  space: SkillsSpace;
  tree: OpenedTree;
  /** Paths are from the repository's root; `space.outward` turns one into a catalogue path. */
  discovery: Discovery;
}

/**
 * The released plugins of every Skills & Tools space, by space name. One
 * reader for every catalogue (tools, plugin links, plugin index), so they
 * agree on what a space holds.
 *
 * A space that cannot be opened is left out and `complete` is false: the
 * caller serves what it has and does not keep it, so the space is tried
 * again by the next read (a repository made a moment ago is opened on this
 * server shortly after its space is listed).
 */
export async function discoverInSpaces(deps: {
  source: PluginSource;
  workspace: TreeOpener;
  places: Pick<ReleasedPlaces, 'skillsSpaces'>;
}): Promise<{ found: SpacePlugins[]; complete: boolean }> {
  const found: SpacePlugins[] = [];
  let complete = true;
  for (const space of deps.places.skillsSpaces()) {
    try {
      const tree = await openTree(deps.workspace, space.branch);
      const discovery = await deps.source.discover(tree.repoDir, {
        folder: space.space.folder,
        ...(tree.store ? { files: tree.store } : {}),
      });
      found.push({ space, tree, discovery });
    } catch (err) {
      complete = false;
      log.warn(`the space "${space.space.name}" could not be read and is left out:`, { err });
    }
  }
  return { found, complete };
}
