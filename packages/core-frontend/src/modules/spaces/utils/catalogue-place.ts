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

/**
 * The spaces kept outside the first repository, as the page last loaded
 * them. Set by the provider that loads the spaces. A link built before the
 * first answer treats every path as the first repository's, which is what
 * every path was before spaces existed.
 */
let elsewhere: readonly ReachableSpace[] = [];

/** Say which spaces the deployment has. Called with each list the provider loads. */
export function configureCatalogueSpaces(spaces: readonly ReachableSpace[]): void {
  elsewhere = spaces.filter((space) => !isInFirstRepository(space));
}

/** The catalogue path prefix of a space kept outside the first repository: its name. */
export function cataloguePrefixOf(space: Pick<ReachableSpace, 'name'>): string {
  return space.name;
}

/** Where a catalogue path is kept, or null when it is the first repository's. */
export function cataloguePlaceOf(cataloguePath: string): CataloguePlace | null {
  for (const space of elsewhere) {
    const prefix = cataloguePrefixOf(space);
    if (cataloguePath !== prefix && !cataloguePath.startsWith(`${prefix}/`)) continue;
    const inside = cataloguePath.slice(prefix.length + 1);
    return { branch: space.defaultBranch, path: [space.folder, inside].filter(Boolean).join('/') };
  }
  return null;
}
