/**
 * What the application calls a branch names its repository too:
 * `~<repository key>~<git branch>`, for every repository alike (D105). Two
 * repositories of a deployment can each have a branch `main`.
 *
 * A reference cannot be confused with a git name: git allows no `~` in a
 * branch name. The whole string is what is stored and passed around. Two
 * things take it apart: whatever hands a branch to git, and whatever shows a
 * name to a person. The server and the app both do it here.
 */

const REPOSITORY_KEY_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** Whether `key` may name a repository: lowercase letters, digits and inner hyphens, at most 40 characters. */
export function isRepositoryKey(key: string): boolean {
  return REPOSITORY_KEY_RE.test(key);
}

/** A branch reference taken apart: the repository it is in, and its name in git. */
export interface BranchRefParts {
  repositoryKey: string;
  /** The branch's name as git knows it. */
  branch: string;
}

/**
 * A space kept in the database has no repository. It is its own home: its key
 * is `~<space id>`, which no repository's key can be, and it has one branch,
 * its default, written `~~<space id>`. So whatever is keyed by a branch or a
 * workspace holds such a space as it holds any other.
 */
const DATABASE_SPACE_REF_RE = /^~~([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The one branch of a space kept in the database. Also its workspace id: nothing in it needs encoding. */
export function databaseSpaceRef(spaceId: string): string {
  return `~~${spaceId}`;
}

/** The id of the space whose branch or workspace `ref` is, when that space is kept in the database; else null. */
export function databaseSpaceIdOf(ref: string): string | null {
  return DATABASE_SPACE_REF_RE.exec(ref)?.[1] ?? null;
}

/** The key of where a space's files are: its repository's, or the space's own when it is kept in the database. */
export function homeKeyOf(space: { readonly id: string; readonly repositoryKey: string | null }): string {
  return space.repositoryKey ?? `~${space.id}`;
}

/** The reference of the git branch `branch` in the repository `repositoryKey`: `~<key>~<name>`. */
export function branchRefFor(repositoryKey: string, branch: string): string {
  return `~${repositoryKey}~${branch}`;
}

/**
 * The repository and the git branch a reference names. Anything else (a bare
 * git name, or a `~` with no well-formed key after it) names no repository:
 * `repositoryKey` is `''`, the whole string is the branch, and the caller's
 * own lookup fails with its normal not-found path.
 */
export function partsOfBranchRef(ref: string): BranchRefParts {
  if (ref.startsWith('~')) {
    const spaceId = databaseSpaceIdOf(ref);
    // Its one branch is called what a new repository's is: a name to show, never one for git.
    if (spaceId !== null) return { repositoryKey: `~${spaceId}`, branch: 'main' };
    const end = ref.indexOf('~', 1);
    if (end > 0) {
      const repositoryKey = ref.slice(1, end);
      if (isRepositoryKey(repositoryKey)) return { repositoryKey, branch: ref.slice(end + 1) };
    }
  }
  return { repositoryKey: '', branch: ref };
}

// Only where a word starts: `report~2~final.md` is a file's name. No lookbehind, which older browsers cannot read.
const REF_PREFIX_IN_TEXT = /(^|[^A-Za-z0-9])~[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?~(?=[A-Za-z0-9])/g;

/**
 * `text` with every branch reference in it as a person names the branch: the
 * git name, with no repository part. For a sentence written for a person or
 * an agent (a refusal, a notice), never for a value code reads back.
 */
export function withPlainBranchNames(text: string): string {
  return text.includes('~') ? text.replace(REF_PREFIX_IN_TEXT, '$1') : text;
}

/** Whether `ref` is a branch reference: it names a repository. */
export function isBranchRef(ref: string): boolean {
  return partsOfBranchRef(ref).repositoryKey !== '';
}

/** The name git knows the referenced branch by: what every git command is given, and what a person is shown. */
export function gitBranchOf(ref: string): string {
  return partsOfBranchRef(ref).branch;
}

/** The key of the repository a branch reference is in; `''` for a plain name. */
export function repositoryKeyOfBranch(ref: string): string {
  return partsOfBranchRef(ref).repositoryKey;
}

/** The reference of the git branch `branch` in the same repository as `ref`. */
export function siblingBranchRef(ref: string, branch: string): string {
  return branchRefFor(repositoryKeyOfBranch(ref), branch);
}
