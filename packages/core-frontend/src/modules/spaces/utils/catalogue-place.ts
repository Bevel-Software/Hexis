import { currentSpaceAddresses } from './space-address';
import type { ReachableSpace } from './space-location';

/**
 * Where a catalogue path is kept.
 *
 * The Skills & Tools catalogues name an item by `<Space name>/<path inside
 * the space>`: the path an agent passes to the file tools. The item is read
 * on its space's default branch, at its path from the repository's root.
 */
export interface CataloguePlace {
  /** The space's default branch. */
  branch: string;
  /** The path on that branch, from the repository's root, without the folder the workspace keeps it in. */
  path: string;
}

/** The catalogue path prefix of a space: its name. */
export function cataloguePrefixOf(space: Pick<ReachableSpace, 'name'>): string {
  return space.name;
}

/**
 * A catalogue path as the workspace's file routes take it: the workspace id
 * of its space's default branch, and `<kb folder>/<path in the repository>`.
 * Null when no space holds it.
 */
export function catalogueFileOf(
  cataloguePath: string,
  kbDirName: string,
): { branch: string; workspaceId: string; workspacePath: string } | null {
  const place = cataloguePlaceOf(cataloguePath);
  if (!place) return null;
  return {
    branch: place.branch,
    workspaceId: encodeURIComponent(place.branch),
    workspacePath: place.path ? `${kbDirName}/${place.path}` : kbDirName,
  };
}

/**
 * A catalogue path that lies in the person's own personal Skills & Tools
 * space: the space, and the path inside it. Null for every other path. Such
 * an item is on no branch: it is read, saved and removed through the
 * space's own routes, and shown on the personal space's page.
 */
export function personalCataloguePlaceOf(cataloguePath: string): { spaceId: string; inside: string } | null {
  for (const space of currentSpaceAddresses().personal) {
    if (space.app !== 'skills') continue;
    if (cataloguePath === space.name) return { spaceId: space.id, inside: '' };
    if (cataloguePath.startsWith(`${space.name}/`)) return { spaceId: space.id, inside: cataloguePath.slice(space.name.length + 1) };
  }
  return null;
}

/**
 * Where a catalogue path is kept, or null when no space holds it.
 * The spaces are the ones an address can name (`configureSpaceAddresses`):
 * one list, said by the provider that loads them.
 */
export function cataloguePlaceOf(cataloguePath: string): CataloguePlace | null {
  for (const space of currentSpaceAddresses().spaces) {
    if (space.app !== 'skills') continue;
    const prefix = cataloguePrefixOf(space);
    if (cataloguePath !== prefix && !cataloguePath.startsWith(`${prefix}/`)) continue;
    const inside = cataloguePath.slice(prefix.length + 1);
    return { branch: space.defaultBranch, path: [space.folder, inside].filter(Boolean).join('/') };
  }
  return null;
}
