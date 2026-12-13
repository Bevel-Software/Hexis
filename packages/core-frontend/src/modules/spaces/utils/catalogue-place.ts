import { currentSpaceAddresses } from './space-address';
import { isInFirstRepository, type ReachableSpace } from './space-location';

/**
 * Where a catalogue path is kept, when that is not the repository the
 * deployment was set up with.
 *
 * The Skills & Tools catalogues name an item of such a space by
 * `<Space name>/<path inside the space>`: the path an agent passes to the
 * file tools. The pages of the library read and write the first repository,
 * so an item kept elsewhere is opened as its file, on its own space's
 * branch, where reading and editing go to the right repository.
 */
export interface CataloguePlace {
  /** The space's default branch. */
  branch: string;
  /** The path on that branch, from the repository's root, without the folder the workspace keeps it in. */
  path: string;
}


/** The catalogue path prefix of a space kept outside the first repository: its name. */
export function cataloguePrefixOf(space: Pick<ReachableSpace, 'name'>): string {
  return space.name;
}

/**
 * Where a catalogue path is kept, or null when it is the first repository's.
 * The spaces are the ones an address can name (`configureSpaceAddresses`):
 * one list, said by the provider that loads them.
 */
export function cataloguePlaceOf(cataloguePath: string): CataloguePlace | null {
  for (const space of currentSpaceAddresses().spaces) {
    if (isInFirstRepository(space)) continue;
    const prefix = cataloguePrefixOf(space);
    if (cataloguePath !== prefix && !cataloguePath.startsWith(`${prefix}/`)) continue;
    const inside = cataloguePath.slice(prefix.length + 1);
    return { branch: space.defaultBranch, path: [space.folder, inside].filter(Boolean).join('/') };
  }
  return null;
}
