import { branchLabel, inSameRepository, siblingBranch } from './branch-label';
import { pathBelowKbDir, spaceHolding, type ReachableSpace } from './space-location';
import type { SpaceApp, SpaceSummary } from '../services/spaces.api';
import { SPACE_APP_ROOT as APP_ROOTS } from '../../../shared/space-app-roots';

/** A personal space, as far as an address needs it. */
export type PersonalSpace = Pick<SpaceSummary, 'id' | 'app' | 'name'>;

/**
 * The address of a file in the browser. It names the file's space:
 *
 *   /knowledge/<Space>/<path in the space>
 *   /skills-and-tools/<Space>/<path in the space>
 *
 * A file that has an id is named by it, as the one segment after its space:
 *
 *   /knowledge/<Space>/<id>
 *
 * That is its canonical address, and the form a link by id opens. An id is
 * unique in the deployment, so the address still finds the file after it
 * moved. Only the server knows which file an id is: this module says what
 * an id address looks like, and `useAddressedFile` asks the server.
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
export const SPACE_APP_ROOT: Record<SpaceApp, string> = APP_ROOTS;
/** The query parameter that names the draft a person is in. */
export const DRAFT_PARAM = 'draft';

/**
 * What an id looks like as a segment of an address: lowercase letters,
 * digits, hyphens and underscores. A file's name has a dot or a capital far
 * more often than not, so the two rarely look alike. Where they do (a file
 * or folder at a space's root named like an id), the id is asked first.
 */
const ID_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]*$/;

/** Whether a path inside a space may be an id: one segment, in the id's spelling. */
export function isIdSegment(inside: string): boolean {
  return ID_SEGMENT_RE.test(inside);
}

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
  /** The person's own personal spaces. They are on no branch and have an address of their own (`personal-space-address.ts`). */
  personal: readonly PersonalSpace[];
  /** The folder of a workspace that holds the repository: the first segment of a workspace path. */
  kbDirName: string;
  /** The page of a node in no space, from how a file writes it (`Nodes/ticket/login-slow`). Only a distribution has such pages. */
  outside?: (path: string) => string | null;
}

/**
 * What the page knows now. The folder name arrives with the server's
 * configuration before anything draws. The spaces arrive once a person is
 * signed in, and the shell draws no route before their first answer.
 */
let current: SpaceAddresses = { spaces: [], personal: [], kbDirName: 'knowledge-base' };

/** Say what is known now. Builders are called while drawing, so they read this and take no list. */
export function configureSpaceAddresses(next: Partial<SpaceAddresses>): void {
  const kbDirName = next.kbDirName || current.kbDirName;
  const spaces = next.spaces ?? current.spaces;
  const personal = next.personal ?? current.personal;
  const outside = 'outside' in next ? next.outside : current.outside;
  if (kbDirName === current.kbDirName && spaces === current.spaces && personal === current.personal && outside === current.outside) return;
  current = { spaces, personal, kbDirName, ...(outside ? { outside } : {}) };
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
 * A file as people and agents name it, by its space: `<kb folder>/<Space>/<path
 * in the space>`. It is what Copy path gives and how a link to a file in
 * another space is written (D31). Null when the file is in no space.
 */
export function spacePathOf(branch: string, workspaceRelativePath: string, known: SpaceAddresses = current): string | null {
  const repositoryPath = pathBelowKbDir(workspaceRelativePath, known.kbDirName);
  if (repositoryPath === null || !known.kbDirName) return null;
  const space = spaceHolding(known.spaces, branch, repositoryPath);
  if (!space) return null;
  const inside = space.folder === '' ? repositoryPath : repositoryPath.slice(space.folder.length + 1);
  return [known.kbDirName, space.name, inside].filter(Boolean).join('/');
}

/**
 * The file a path written by its space names, for a reader that fetches
 * bytes and opens no address (a picture): the branch to read it on and its
 * workspace path there. The branch is the space's default, or `near` when
 * that is a branch of the same repository. Null when the first part below
 * the kb folder names no space.
 */
export function fileOfSpacePath(
  workspaceRelativePath: string,
  near: string | null,
  known: SpaceAddresses = current,
): { branch: string; workspacePath: string } | null {
  const below = pathBelowKbDir(workspaceRelativePath, known.kbDirName);
  if (!below || !known.kbDirName) return null;
  const [name, ...inside] = below.split('/');
  const space = known.spaces.find((candidate) => candidate.name === name);
  if (!space) return null;
  const branch = near !== null && inSameRepository(space.defaultBranch, near) ? near : space.defaultBranch;
  return { branch, workspacePath: [known.kbDirName, space.folder, ...inside].filter(Boolean).join('/') };
}

/**
 * The address of a file named by its space (see `spacePathOf`): the space
 * the first part below the kb folder names, on its repository's default
 * branch (D31). `near` is the branch the reader is on, kept when it is a
 * draft of that same repository. Null when that part names no space: the
 * path is then one of the repository the reader is in.
 */
export function addressOfSpacePath(workspaceRelativePath: string, near: string | null, known: SpaceAddresses = current): string | null {
  const below = pathBelowKbDir(workspaceRelativePath, known.kbDirName);
  if (!below) return null;
  const [name, ...inside] = below.split('/');
  const space = known.spaces.find((candidate) => candidate.name === name);
  if (!space || !addressable(space)) return null;
  const branch = near !== null && inSameRepository(space.defaultBranch, near) ? near : space.defaultBranch;
  return addressInSpace(space, inside.join('/'), branch);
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
 * The address that opens a file by its id, `/<app>/<Space>/<id>`, for an id
 * read on `branch`. A caller that knows the file's space says it. A link
 * written as an id does not: it stands on `near` when that space is in the
 * branch's repository (the space the link was written in), and else on the
 * first space of that repository. Whoever opens the address is put on the
 * right space if this one is not it. Null when no space is in the repository.
 */
export function nodeAddressOf(
  branch: string,
  id: string,
  near: ReachableSpace | null = null,
  known: SpaceAddresses = current,
): string | null {
  const space =
    near && addressable(near) && inSameRepository(near.defaultBranch, branch) ? near : spaceOfRepository(branch, known);
  return space ? addressInSpace(space, id, branch) : null;
}

/**
 * One branch to ask in each repository the spaces are kept in: its default
 * branch. An id is unique in the deployment, and the server answers for one
 * repository at a time, so finding an id anywhere means asking each.
 */
export function defaultBranchOfEachRepository(known: SpaceAddresses = current): string[] {
  const branches: string[] = [];
  for (const space of known.spaces) {
    if (!branches.some((branch) => inSameRepository(branch, space.defaultBranch))) branches.push(space.defaultBranch);
  }
  return branches;
}

/**
 * The default branch of the repository `branch` is in: the branch its
 * spaces are read on, the one a draft there starts from and is proposed
 * into. No repository is the deployment's own: each has its default. `''`
 * when `branch` is not given or no space is kept in its repository.
 */
export function defaultBranchNear(branch: string | null | undefined, known: SpaceAddresses = current): string {
  if (!branch) return '';
  return known.spaces.find((space) => inSameRepository(space.defaultBranch, branch))?.defaultBranch ?? '';
}

/** Whether `branch` is the default branch of its own repository. */
export function isDefaultBranchOfItsRepository(branch: string | null | undefined, known: SpaceAddresses = current): boolean {
  return !!branch && defaultBranchNear(branch, known) === branch;
}

/**
 * A default branch to ask when nothing says which repository is meant (a
 * question the server answers the same from any of them): the first
 * space's. `''` on a deployment with no space yet.
 */
export function anyDefaultBranch(known: SpaceAddresses = current): string {
  return known.spaces[0]?.defaultBranch ?? '';
}

/**
 * The id a link from before spaces names, or null. People copied links as
 * `<branch>/<id>` (given here like {@link addressOfOldLink}'s `rest`): one
 * segment after the branch, in the id's spelling.
 */
export function idOfOldLink(rest: string): string | null {
  const segments = rest.split('/').filter(Boolean).map(decode);
  return segments.length === 2 && isIdSegment(segments[1]!) ? segments[1]! : null;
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
  const [branch, kbDir, top, ...inside] = rest.split('/').filter(Boolean).map(decode);
  if (kbDir !== known.kbDirName || !top) return null;
  // A space named first, as a link to another space is written (D31) and as
  // the first spaces are named: that reading comes first.
  const space = known.spaces.find((s) => s.name.toLowerCase() === top.toLowerCase());
  if (space && addressable(space)) return `${addressInSpace(space, inside.join('/'))}${search}${hash}`;
  // Otherwise a path from the root of the repository the branch is of: how
  // an embedded page names the file a relative link leads to, since it
  // knows no spaces. The space is the one that holds the path there.
  const held = spaceAddressOf(branch!, [kbDir, top, ...inside].join('/'), known);
  if (held === null) return null;
  // On a draft the address has a query already: the link's own joins it.
  const query = held.includes('?') && search.startsWith('?') ? `&${search.slice(1)}` : search;
  return `${held}${query}${hash}`;
}
