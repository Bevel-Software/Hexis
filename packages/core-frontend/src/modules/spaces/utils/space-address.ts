import { branchLabel, inSameRepository, siblingBranch } from './branch-label';
import { pathBelowKbDir, spaceHolding, type ReachableSpace } from './space-location';
import type { SpaceApp } from '../services/spaces.api';

/**
 * The address of a file in the browser. It names the file's space:
 *
 *   /knowledge/<Space>/<path in the space>
 *   /skills-and-tools/<Space>/<path in the space>
 *
 * `/knowledge/<Space>` alone is the space with no file open. `?draft=<name>`
 * is there only while a person is in a draft, and says the branch by the
 * name a person knows it by. A file that is in no space has no address.
 *
 * The server's file routes take something else: a branch, and a path from
 * the workspace's root (`<kb folder>/<path in the repository>`). A space is a
 * folder of one repository, read on that repository's default branch, so
 * the two say the same thing once the spaces are known. This module is the
 * one place that turns either into the other. The routes, the builders and
 * the links inside pages all go through it.
 */

/** Where each app is mounted. A space's address starts with its app's. */
export const SPACE_APP_ROOT: Record<SpaceApp, string> = { knowledge: '/knowledge', skills: '/skills-and-tools' };
/** The query parameter that names the draft a person is in. */
export const DRAFT_PARAM = 'draft';
/**
 * The query parameter that names a page by its id, on the root of a space:
 * `/knowledge/<Space>?node=<id>`. A link written as an id cannot know the
 * page's path, so it names the id and the space it was written in. Whoever
 * opens it is sent on to the page's own address.
 */
export const NODE_PARAM = 'node';

/**
 * The first segments Skills & Tools uses for its own pages. An address that
 * starts with one of them, spelled exactly so, is that page. The spaces a
 * deployment starts with are called `Skills` and `Plugins`, so the spelling
 * is what tells `/skills-and-tools/plugins/sales` (the page of a plugin)
 * from `/skills-and-tools/Plugins/sales/mcp.json` (a file of the space).
 * A page added to `LibraryRoutes` needs its first segment here.
 */
const SKILLS_OWN_SEGMENTS = new Set(['teams', 'welcome', 'owned', 'yours', 'plugins', 'tools', 'skills', 'connect']);

export interface SpaceAddresses {
  /** The spaces a person may open. */
  spaces: readonly ReachableSpace[];
  /** The folder of a workspace that holds the repository: the first segment of a workspace path. */
  kbDirName: string;
}

/**
 * What the page knows now. The folder name arrives with the server's
 * configuration before anything draws. The spaces arrive once a person is
 * signed in, and the shell draws no route before their first answer.
 */
let current: SpaceAddresses = { spaces: [], kbDirName: 'knowledge-base' };

/** Say what is known now. Builders are called while drawing, so they read this and take no list. */
export function configureSpaceAddresses(next: Partial<SpaceAddresses>): void {
  const kbDirName = next.kbDirName || current.kbDirName;
  const spaces = next.spaces ?? current.spaces;
  if (kbDirName === current.kbDirName && spaces === current.spaces) return;
  current = { spaces, kbDirName };
}

export function currentSpaceAddresses(): SpaceAddresses {
  return current;
}

/** A place in a space, as an address names it. */
export interface SpaceLocation {
  space: ReachableSpace;
  /** The branch it is read on: the space's default branch, or the draft the address names. */
  branch: string;
  /** The path inside the space. `''` at the space's root, with no file open. */
  inside: string;
  /** The same place as the server's file routes take it: `<kb folder>/<path in the repository>`. */
  workspaceRelativePath: string;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const encodePath = (path: string): string => path.split('/').filter(Boolean).map(encodeURIComponent).join('/');

/** An address in three parts, without needing an origin. */
function parts(address: string): { pathname: string; search: string; hash: string } {
  const hashAt = address.indexOf('#');
  const hash = hashAt === -1 ? '' : address.slice(hashAt);
  const rest = hashAt === -1 ? address : address.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  return queryAt === -1 ? { pathname: rest, search: '', hash } : { pathname: rest.slice(0, queryAt), search: rest.slice(queryAt), hash };
}

/**
 * An address with one query parameter set, or dropped when `value` is null.
 * The rest of the query and the fragment stay as they were.
 */
export function withAddressParam(address: string, name: string, value: string | null): string {
  const { pathname, search, hash } = parts(address);
  const params = new URLSearchParams(search);
  if (value === null) params.delete(name);
  else params.set(name, value);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

/**
 * Whether a space can be named in an address. One whose name is exactly a
 * page of Skills & Tools cannot: the page keeps the address.
 */
function addressable(space: ReachableSpace): boolean {
  return !(space.app === 'skills' && SKILLS_OWN_SEGMENTS.has(space.name));
}

/**
 * The address of a place in a space the caller has in hand. `inside` is the
 * path inside the space, `''` for its root. `branch` is the branch to read
 * it on. On the space's default branch the address says no branch.
 */
export function addressInSpace(space: ReachableSpace, inside = '', branch: string = space.defaultBranch): string {
  const path = `${SPACE_APP_ROOT[space.app]}/${encodeURIComponent(space.name)}${inside ? `/${encodePath(inside)}` : ''}`;
  return branch === space.defaultBranch ? path : `${path}?${DRAFT_PARAM}=${encodeURIComponent(branchLabel(branch))}`;
}

/**
 * The address of a file the server names by branch and workspace path. Null
 * when the file is in no space, or in a space that cannot be named: such a
 * file has no address. An empty path is the branch with no file, which is
 * the root of a space that is the whole of its repository.
 */
export function spaceAddressOf(
  branch: string,
  workspaceRelativePath: string,
  known: SpaceAddresses = current,
): string | null {
  const repositoryPath = workspaceRelativePath === '' ? '' : pathBelowKbDir(workspaceRelativePath, known.kbDirName);
  if (repositoryPath === null) return null;
  const space = spaceHolding(known.spaces, branch, repositoryPath);
  if (!space || !addressable(space)) return null;
  const inside = space.folder === '' ? repositoryPath : repositoryPath.slice(space.folder.length + 1);
  return addressInSpace(space, inside, branch);
}

/**
 * The place an address names, from the path and the query the router holds
 * (the path still percent-encoded). Null when the address is no place in a
 * space: another page of the app, or a space this person cannot open. A
 * space is found by its name without telling case apart.
 */
export function parseSpaceAddress(
  pathname: string,
  search = '',
  known: SpaceAddresses = current,
): SpaceLocation | null {
  const app = (Object.keys(SPACE_APP_ROOT) as SpaceApp[]).find((a) => pathname.startsWith(`${SPACE_APP_ROOT[a]}/`));
  if (!app) return null;
  const [name, ...rest] = pathname.slice(SPACE_APP_ROOT[app].length).split('/').filter(Boolean).map(decode);
  if (!name) return null;
  // One of the app's own pages.
  if (app === 'skills' && SKILLS_OWN_SEGMENTS.has(name)) return null;
  const space = known.spaces.find((s) => s.app === app && s.name.toLowerCase() === name.toLowerCase());
  if (!space) return null;
  const draft = new URLSearchParams(search).get(DRAFT_PARAM);
  const inside = rest.join('/');
  return {
    space,
    branch: draft ? siblingBranch(space.defaultBranch, draft) : space.defaultBranch,
    inside,
    workspaceRelativePath: [known.kbDirName, space.folder, inside].filter(Boolean).join('/'),
  };
}

/** {@link parseSpaceAddress} for an address written out in one piece, such as a link in a page. Its fragment comes back beside the place. */
export function parseSpaceHref(
  href: string,
  known: SpaceAddresses = current,
): { location: SpaceLocation; hash: string } | null {
  const { pathname, search, hash } = parts(href);
  const location = parseSpaceAddress(pathname, search, known);
  return location ? { location, hash } : null;
}

/**
 * A space to stand on in the repository `branch` is in, for an address that
 * has a branch and no file: the first space of that repository, in the order
 * the server lists them. Null when the repository has no space.
 */
export function spaceOfRepository(branch: string, known: SpaceAddresses = current): ReachableSpace | null {
  return known.spaces.find((s) => addressable(s) && inSameRepository(s.defaultBranch, branch)) ?? null;
}

/**
 * The address that opens a page by its id (see {@link NODE_PARAM}), for an
 * id read on `branch`. It is put on `near` when that space is in the
 * branch's repository, and else on the first space of that repository. Null
 * when no space is in it.
 */
export function nodeAddressOf(
  branch: string,
  id: string,
  near: ReachableSpace | null = null,
  known: SpaceAddresses = current,
): string | null {
  const space = near && inSameRepository(near.defaultBranch, branch) ? near : spaceOfRepository(branch, known);
  return space ? withAddressParam(addressInSpace(space, '', branch), NODE_PARAM, id) : null;
}

/**
 * Where a link from before spaces leads now. Such a link named a branch and
 * a path from the workspace's root: `<branch>/<kb folder>/<TopFolder>/<rest>`
 * (given here without the prefix its route answers, still percent-encoded).
 * The first spaces of every deployment are named after the top folders they
 * stand for, so the link opens the space called `<TopFolder>`, on its
 * default branch, at `<rest>`. The query and the fragment are kept. Null for
 * anything else: no other old form is read.
 */
export function addressOfOldLink(
  rest: string,
  search = '',
  hash = '',
  known: SpaceAddresses = current,
): string | null {
  const [, kbDir, top, ...inside] = rest.split('/').filter(Boolean).map(decode);
  if (kbDir !== known.kbDirName || !top) return null;
  const space = known.spaces.find((s) => s.name.toLowerCase() === top.toLowerCase());
  if (!space || !addressable(space)) return null;
  return `${addressInSpace(space, inside.join('/'))}${search}${hash}`;
}
