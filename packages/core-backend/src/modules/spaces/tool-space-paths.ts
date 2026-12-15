import { partsOfBranchRef } from '../../shared/workspace-id.js';
import type { ISpaceDirectory } from './space-directory.js';
import { SpaceRefusedError } from './space-names.js';

/**
 * Space paths at the edge of the agent tools.
 *
 * An agent names a file as `<kbDirName>/<Space>/<rest>` on a branch. A tool's
 * handler works on a workspace: one branch of one repository, and a path
 * from that repository's root. {@link toWorkspaceArgs} turns the first into
 * the second before a handler runs, and the `outward` it answers turns the
 * paths a handler reports back into what the agent would pass.
 *
 * For the first spaces nothing changes on the way: they are named after
 * their folders, so both forms are the same text.
 */

/** The tool inputs that carry a workspace path (`kb-fs/repo-path.ts` normalises the same ones). */
const PATH_INPUTS = ['path', 'src', 'dest', 'destination'] as const;

/**
 * The keys under which a tool's answer names workspace paths. For a call
 * that ran in a space's own repository, the text under these keys is turned
 * back into the path the caller would pass (`withOutwardPaths`). Only a
 * value that starts with the repository folder's name and lies in a space
 * is changed, and a file's content is under none of these.
 */
export const ANSWERED_PATH_KEYS: ReadonlySet<string> = new Set([
  'path',
  'paths',
  'src',
  'dest',
  'destination',
  'file',
  'files',
  'folder',
  'from',
  'to',
  'written',
  'created',
  'deleted',
  'moved',
  'skipped',
  'extracted',
]);

/** The inputs of the version-control tools that name a branch. */
const BRANCH_INPUTS = ['branch', 'sourceBranch', 'targetBranch', 'base', 'head', 'from', 'source', 'target'] as const;

const COMMIT_SHA = /^[0-9a-f]{40}$/i;

/**
 * `args` with every branch it names taken in the repository of the space
 * `args.space` (D112): a tool that takes no path takes the space. A branch
 * of another repository is refused; a commit is left as it is. Without a
 * space, `args` as they came.
 */
export function withBranchesInSpace(
  directory: Pick<ISpaceDirectory, 'resolve'>,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const space = args.space;
  if (typeof space !== 'string' || space === '') return args;
  const out: Record<string, unknown> = { ...args };
  for (const key of BRANCH_INPUTS) {
    const given = out[key];
    if (typeof given !== 'string' || given === '' || COMMIT_SHA.test(given)) continue;
    const address = directory.resolve(given, space);
    if (address.space === null || address.repositoryKey === null) {
      throw new SpaceRefusedError(`"${space}" is not a space whose files are kept in a repository.`, 400, 'space-not-reachable');
    }
    out[key] = address.branch;
  }
  return out;
}

export interface WorkspaceArgs {
  /** The arguments as a handler takes them: the branch of the repository, and paths from its root. */
  readonly args: Record<string, unknown>;
  /** The branch the call runs on, as a branch reference; null when the call named none. */
  readonly branch: string | null;
  /**
   * The path an agent would pass for the workspace path `path` of that
   * branch. A path no space holds, in a repository that is all spaces, is
   * answered as it came.
   */
  readonly outward: (path: string) => string;
  /**
   * The other way, for a path the call did not pass (one a page's link
   * names): the workspace path of a path written by its space, when that
   * space is in the repository the call runs in. Any other path as it came.
   */
  readonly inward: (path: string) => string;
  /**
   * A refusal the handler threw, naming each path as the caller passed it:
   * the handler knows only the path from the repository's root, and an agent
   * that reads that one in a message tries it next.
   */
  readonly refusal: (err: unknown) => unknown;
  /** A sentence of an answer (`SENTENCE_KEYS`), with the paths it quotes turned the same way. */
  readonly said: (text: string) => string;
  /** Nothing was changed: every path leads where it reads. */
  readonly same: boolean;
}

/** The keys under which an answer or a refusal says a sentence that may quote a path. */
export const SENTENCE_KEYS: ReadonlySet<string> = new Set(['message', 'reason']);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface ToWorkspaceArgsOptions {
  /** A value that is no workspace path (a tmp ref), passed on as written. */
  readonly skip?: (value: string) => boolean;
  /** The handler names paths in its refusals without the repository folder too (the history tools). */
  readonly bareNames?: boolean;
}

const stripPrefix = (path: string, kbDirName: string): string | null =>
  path === kbDirName ? '' : path.startsWith(`${kbDirName}/`) ? path.slice(kbDirName.length + 1) : null;

const withPrefix = (path: string, kbDirName: string): string => (path === '' ? kbDirName : `${kbDirName}/${path}`);

/**
 * The arguments of a tool call as its handler takes them. `args` carries
 * workspace paths already (`normalizePathArgs` ran): each starts with
 * `kbDirName`. Refuses a call whose paths lead into two repositories: a
 * workspace is one branch of one repository.
 */
export function toWorkspaceArgs(
  directory: Pick<ISpaceDirectory, 'resolve' | 'spacePathOf'>,
  kbDirName: string,
  args: Record<string, unknown>,
  options: ToWorkspaceArgsOptions = {},
): WorkspaceArgs {
  const given = typeof args.branch === 'string' && args.branch !== '' ? args.branch : null;
  const untouched: WorkspaceArgs = { args, branch: given, outward: (path) => path, inward: (path) => path, said: (text) => text, refusal: (err) => err, same: true };
  if (given === null) return untouched;

  let branch: string | null = null;
  let changed = false;
  /** Each path the handler takes that differs from the one the caller passed, by the handler's. */
  const passedAs = new Map<string, string>();
  const inward = (value: unknown): unknown => {
    if (typeof value !== 'string' || value === '' || options.skip?.(value)) return value;
    const spacePath = stripPrefix(value, kbDirName);
    if (spacePath === null) return value;
    const address = directory.resolve(given, spacePath);
    // A space kept in the database only has no workspace: its files are not reached through these tools yet.
    if (address.repositoryKey === null) {
      throw new SpaceRefusedError(`The space "${address.space?.name ?? ''}" cannot be reached through this tool yet.`, 400, 'space-not-reachable');
    }
    if (branch !== null && address.branch !== branch) {
      throw new SpaceRefusedError(
        'These paths are in spaces of two different repositories. One call works in the spaces of one repository.',
        400,
        'space-branch-mismatch',
      );
    }
    branch = address.branch;
    const workspacePath = withPrefix(address.path, kbDirName);
    if (workspacePath !== value) {
      changed = true;
      passedAs.set(workspacePath, value);
    }
    return workspacePath;
  };

  const out: Record<string, unknown> = { ...args };
  for (const key of PATH_INPUTS) if (key in out) out[key] = inward(out[key]);
  if (Array.isArray(out.files)) {
    out.files = out.files.map((file: unknown) =>
      file && typeof file === 'object' && 'path' in file
        ? { ...(file as Record<string, unknown>), path: inward((file as Record<string, unknown>).path) }
        : file,
    );
  }

  const ran: string = branch ?? given;
  if (ran !== given) changed = true;
  out.branch = ran;
  const repositoryKey = partsOfBranchRef(ran).repositoryKey;
  const outward = (path: string): string => {
    const repositoryPath = stripPrefix(path, kbDirName);
    if (repositoryPath === null) return path;
    const spacePath = directory.spacePathOf(repositoryKey, repositoryPath);
    return spacePath === null ? path : withPrefix(spacePath, kbDirName);
  };
  // The history tools name a path without the repository folder in front
  // (`"Pricing.md"`): for them that form is turned too, quoted in a sentence
  // and as a whole field, the path passed or one below it.
  const bare = new Map<string, string>();
  if (options.bareNames) {
    for (const [handlers, passed] of passedAs) {
      const inRepository = stripPrefix(handlers, kbDirName);
      const asPassed = stripPrefix(passed, kbDirName);
      if (inRepository && asPassed && inRepository !== asPassed) bare.set(inRepository, asPassed);
    }
  }
  const bareLongestFirst = [...bare.keys()].sort((a, b) => b.length - a.length);
  const outwardEither = (path: string): string => {
    if (stripPrefix(path, kbDirName) !== null) return outward(path);
    const under = bareLongestFirst.find((p) => path === p || path.startsWith(`${p}/`));
    return under === undefined ? path : `${bare.get(under)!}${path.slice(under.length)}`;
  };
  // A sentence with every path in it as the caller would pass it. One pass,
  // so nothing is turned twice: a quoted workspace path (also a folder above
  // or below the ones passed), then a passed path as the handler took it,
  // longest first because a folder's path starts its files' paths, then,
  // where the handler names paths bare, a quoted bare one.
  const longestFirst = [...passedAs.keys()].sort((a, b) => b.length - a.length);
  const named = new RegExp(
    [
      `(?<=")${escaped(kbDirName)}(?:/[^"]*)?(?=")`,
      ...longestFirst.map(escaped),
      ...bareLongestFirst.map((path) => `(?<=")${escaped(path)}(?=["/])`),
    ].join('|'),
    'g',
  );
  const said = (text: string): string => text.replace(named, (path) => passedAs.get(path) ?? bare.get(path) ?? outward(path));
  const refusal = (err: unknown): unknown => {
    if (!(err instanceof Error)) return err;
    err.message = said(err.message);
    // A tool's refusal carries its fields as `details`, a domain refusal as `payload`.
    const carrier = err as { details?: unknown; payload?: unknown };
    const turned = (fields: unknown): unknown =>
      fields && typeof fields === 'object'
        ? withOutwardPaths(withOutwardPaths(fields, ANSWERED_PATH_KEYS, outwardEither), SENTENCE_KEYS, said)
        : fields;
    carrier.details = turned(carrier.details);
    carrier.payload = turned(carrier.payload);
    return err;
  };
  const inwardPath = (path: string): string => {
    const spacePath = stripPrefix(path, kbDirName);
    if (!spacePath) return path;
    try {
      const address = directory.resolve(ran, spacePath);
      return address.space !== null && address.repositoryKey === repositoryKey ? withPrefix(address.path, kbDirName) : path;
    } catch {
      return path;
    }
  };
  return { args: out, branch: ran, outward, inward: inwardPath, said, refusal, same: !changed };
}

/**
 * `value` with every workspace path in it turned outward: the string values
 * under the keys in `pathKeys`, at any depth, in objects and lists. Nothing
 * else is read as a path: a file's content is never rewritten.
 */
export function withOutwardPaths<T>(value: T, pathKeys: ReadonlySet<string>, outward: (path: string) => string): T {
  const walk = (node: unknown, key: string | null): unknown => {
    if (typeof node === 'string') return key !== null && pathKeys.has(key) ? outward(node) : node;
    if (Array.isArray(node)) return node.map((item) => walk(item, key));
    // Plain objects only: a date, a buffer or a stream is passed on as it is.
    if (node && typeof node === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(node) as object | null)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v, k);
      return out;
    }
    return node;
  };
  return walk(value, null) as T;
}

/** The key under which a change request says, in sentences, what its merge waits for. */
const MERGE_REASON_KEYS: ReadonlySet<string> = new Set(['mergeBlockedReasons']);

/**
 * A change request's answer with its files named as the caller would pass
 * them to a file tool: by their space. A request holds paths of its
 * repository, and in a space that is the whole of its repository such a
 * path names no space. `branch` is any branch of the request's repository;
 * `pathKeys` are the keys the answer names a file under. The sentences that
 * say what the merge waits for name the same files, and are turned too:
 * for the files the answer names, and for `alsoNamed` when it lists none.
 * A path no space holds is left as it is.
 */
export function withChangedFilesBySpace<T>(
  directory: Pick<ISpaceDirectory, 'spacePathOf'>,
  branch: string,
  answer: T,
  pathKeys: ReadonlySet<string>,
  alsoNamed: readonly string[] = [],
): T {
  const { repositoryKey } = partsOfBranchRef(branch);
  const outward = (path: string): string => directory.spacePathOf(repositoryKey, path) ?? path;
  const named = new Set<string>(alsoNamed);
  withOutwardPaths(answer, pathKeys, (path) => {
    named.add(path);
    return path;
  });
  const turned = withOutwardPaths(answer, pathKeys, outward);
  if (named.size === 0) return turned;
  // Whole paths only, longest first: a file's path may end another's.
  const whole = new RegExp(
    [...named]
      .sort((a, b) => b.length - a.length)
      .map((path) => `(?<![\\w/.-])${escaped(path)}(?![\\w/-])`)
      .join('|'),
    'g',
  );
  return withOutwardPaths(turned, MERGE_REASON_KEYS, (text) => text.replace(whole, outward));
}
