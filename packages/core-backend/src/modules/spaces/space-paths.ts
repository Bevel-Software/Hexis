import { PRIMARY_REPOSITORY_KEY, branchRefFor, gitBranchOf, partsOfBranchRef } from '../../shared/workspace-id.js';
import { SpaceRefusedError } from './space-names.js';
import type { SpaceApp, SpaceKind } from './spaces.contract.js';

/**
 * Space paths, and the repository paths behind them.
 *
 * People and agents address a file as `<Space>/<folders>/<file>` on a branch.
 * Behind that, a file lives at a path of ONE repository, on a branch of that
 * repository (a branch reference, `shared/workspace-id.ts`). This is the one
 * place the two are told apart: {@link resolveSpacePath} on the way in, and
 * {@link spacePathOf} on the way out. Pure: what the spaces are, and which
 * branch is whose default, are given.
 *
 * THE FIRST REPOSITORY HAS PATHS OUTSIDE ANY SPACE. Until everything that is
 * not a space's content has left git, its root still holds files the
 * platform reads by path (`roles.yaml`, `Agents/`, …). So a path whose first
 * part names no space is a path of the first repository, as it always was,
 * and a path of the first repository that is in no space is answered as it
 * is. The first spaces are named after their folders, so their paths are the
 * same on both sides.
 */

/** A space as the resolver needs it: its name, and the folder of which repository it is. */
export interface SpaceView {
  readonly id: string;
  readonly app: SpaceApp;
  readonly name: string;
  readonly kind: SpaceKind;
  /** Whose space a personal space is, by user id; null for any other space. Absent reads as null. */
  readonly ownerUserId?: string | null;
  /** The key of the repository the space's files live in; null for a space kept in the database only. */
  readonly repositoryKey: string | null;
  /** The folder of that repository that is the space; `''` is the whole repository. */
  readonly folder: string;
  readonly formerNames: readonly string[];
}

/** What a default branch is, per repository: the part of the knowledge-base context the resolver reads. */
export interface DefaultBranches {
  /** The default branch of the repository a deployment had before spaces, as a reference: the name people mean by "the default branch". `''` on a deployment with no such repository. */
  readonly defaultBranch: string;
  /** The plain name people mean by "the default branch", whatever repositories the deployment has. */
  readonly defaultBranchName?: string;
  /** The default branch of the repository with this key, as a branch reference; `''` when unknown. */
  defaultBranchOfRepository(repositoryKey: string): string;
}

/** Where a space path leads. */
export interface SpaceAddress {
  /** The space the path is in; null for the root alone, where the spaces are listed. */
  readonly space: SpaceView | null;
  /** The repository the file lives in; null for a space kept in the database only. */
  readonly repositoryKey: string | null;
  /** The branch of that repository, as a branch reference. For a database-only space: the branch as it was given. */
  readonly branch: string;
  /** The path from the repository's root (from the space's root, for a database-only space); `''` is the root itself. */
  readonly path: string;
  /** Whether the space was found by a name it used to have. */
  readonly viaFormerName: boolean;
}

const join = (folder: string, rest: string): string => (folder === '' ? rest : rest === '' ? folder : `${folder}/${rest}`);

/** The live space named by the first part of a path: by the name it has now, else by one it had. Names compare without case. */
function spaceNamed(spaces: readonly SpaceView[], name: string): { space: SpaceView; viaFormerName: boolean } | null {
  const wanted = name.toLowerCase();
  const current = spaces.find((space) => space.name.toLowerCase() === wanted);
  if (current) return { space: current, viaFormerName: false };
  const former = spaces.find((space) => space.formerNames.some((old) => old.toLowerCase() === wanted));
  return former ? { space: former, viaFormerName: true } : null;
}

/**
 * The branch of the repository `repositoryKey` that `branch` means.
 *
 * `branch` is what a caller named: a branch reference, or a plain name. A
 * plain name is a branch of the space's own repository. The deployment's
 * default branch, by reference or by its plain name, means that repository's
 * default branch, whatever it is called there: "the default branch" is one
 * thing to a person, in every space. Any other reference to ANOTHER
 * repository cannot be meant: a draft belongs to one repository.
 */
export function branchInRepository(branch: string, repositoryKey: string, defaults: DefaultBranches): string {
  const given = partsOfBranchRef(branch);
  if (given.repositoryKey === repositoryKey) return branch;
  // What people call the default branch: the name it has in the repository
  // the deployment had before spaces, or, with no such repository, the name
  // a repository Hexis keeps gives it.
  const name = defaults.defaultBranch ? gitBranchOf(defaults.defaultBranch) : (defaults.defaultBranchName ?? '');
  const meansDefault = branch === defaults.defaultBranch || (given.repositoryKey === '' && name !== '' && branch === name);
  if (meansDefault) {
    const own = defaults.defaultBranchOfRepository(repositoryKey);
    if (own) return own;
  } else if (given.repositoryKey !== '') {
    throw new SpaceRefusedError(
      'That branch belongs to another space. A draft holds changes to the spaces of one repository only.',
      400,
      'space-branch-mismatch',
    );
  }
  return branchRefFor(repositoryKey, given.branch);
}

/**
 * Where the space path `path` leads on `branch`. `path` is `<Space>/<rest>`
 * with forward slashes and no leading slash, already checked for `.` and
 * `..` by the caller; `''` is the root, which is in the first repository.
 */
export function resolveSpacePath(
  spaces: readonly SpaceView[],
  defaults: DefaultBranches,
  branch: string,
  path: string,
): SpaceAddress {
  const slash = path.indexOf('/');
  const first = slash < 0 ? path : path.slice(0, slash);
  const rest = slash < 0 ? '' : path.slice(slash + 1);
  const found = first === '' ? null : spaceNamed(spaces, first);

  if (!found && first !== '') {
    // Every file is in a space: a path that starts with no space's name leads nowhere.
    throw new SpaceRefusedError(
      `There is no space named "${first}". A path starts with the name of a space; list the root to see the spaces.`,
      404,
      'space-not-found',
    );
  }
  if (!found) {
    // The root, where the spaces are listed, whichever branch the call names.
    // It is no place of any repository; a call that lists it runs where a
    // deployment's oldest repository is, and its answer is the spaces
    // (`spacesAtRoot` in the workspace tools).
    return { space: null, repositoryKey: PRIMARY_REPOSITORY_KEY, branch: defaults.defaultBranch, path: '', viaFormerName: false };
  }

  const { space, viaFormerName } = found;
  if (space.repositoryKey === null) return { space, repositoryKey: null, branch, path: rest, viaFormerName };
  return {
    space,
    repositoryKey: space.repositoryKey,
    branch: branchInRepository(branch, space.repositoryKey, defaults),
    path: join(space.folder, rest),
    viaFormerName,
  };
}

/** The space of the repository `repositoryKey` that holds the repository path `path`, if one does. */
export function spaceHolding(spaces: readonly SpaceView[], repositoryKey: string, path: string): SpaceView | null {
  let best: SpaceView | null = null;
  for (const space of spaces) {
    if (space.repositoryKey !== repositoryKey) continue;
    const inside = space.folder === '' || path === space.folder || path.startsWith(`${space.folder}/`);
    if (inside && (best === null || space.folder.length > best.folder.length)) best = space;
  }
  return best;
}

/**
 * The space path of the repository path `path` of the repository
 * `repositoryKey`: `<Space>/<rest>`. A path in no space is not addressable:
 * null.
 */
export function spacePathOf(spaces: readonly SpaceView[], repositoryKey: string, path: string): string | null {
  const space = spaceHolding(spaces, repositoryKey, path);
  if (!space) return null;
  const rest = space.folder === '' ? path : path === space.folder ? '' : path.slice(space.folder.length + 1);
  return join(space.name, rest);
}
