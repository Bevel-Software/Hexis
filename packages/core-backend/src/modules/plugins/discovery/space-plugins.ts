import { logger } from '../../../shared/logging.js';
import { openTree, type OpenedTree, type ReleasedPlaces, type SkillsSpaceElsewhere, type TreeOpener } from '../../spaces/index.js';
import type { Discovery, PluginSource } from './plugin-source.js';

const log = logger('plugins');

/** One Skills & Tools space kept outside the first repository, opened on its default branch, with the plugins found in it. */
export interface SpacePlugins {
  elsewhere: SkillsSpaceElsewhere;
  tree: OpenedTree;
  /** Paths are from the repository's root; `elsewhere.outward` turns one into a catalogue path. */
  discovery: Discovery;
}

/**
 * The released plugins of every Skills & Tools space kept outside the first
 * repository, by space name. One reader for the three catalogues (tools,
 * plugin links, plugin index), so they agree on what such a space holds.
 *
 * A space that cannot be opened is left out and `complete` is false: the
 * caller serves what it has and does not keep it, so the space is tried
 * again by the next read (a repository made a moment ago is opened on this
 * server shortly after its space is listed).
 */
export async function discoverInSpacesElsewhere(deps: {
  source: PluginSource;
  workspace: TreeOpener;
  places: Pick<ReleasedPlaces, 'skillsSpacesElsewhere'>;
}): Promise<{ found: SpacePlugins[]; complete: boolean }> {
  const found: SpacePlugins[] = [];
  let complete = true;
  for (const elsewhere of deps.places.skillsSpacesElsewhere()) {
    try {
      const tree = await openTree(deps.workspace, elsewhere.branch);
      const discovery = await deps.source.discover(tree.repoDir, {
        folder: elsewhere.space.folder,
        ...(tree.store ? { files: tree.store } : {}),
      });
      found.push({ elsewhere, tree, discovery });
    } catch (err) {
      complete = false;
      log.warn(`the space "${elsewhere.space.name}" could not be read and is left out:`, { err });
    }
  }
  return { found, complete };
}
