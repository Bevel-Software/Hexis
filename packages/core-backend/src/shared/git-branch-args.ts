import { PRIMARY_REPOSITORY_KEY, isRepositoryKey } from './workspace-id.js';

/**
 * Where a branch reference becomes a git branch name: in the arguments of a
 * git command, at the one place commands are run.
 *
 * The application names a branch of any repository but the first as
 * `~<repository key>~<git branch>` (`workspace-id.ts`). Git knows only the
 * git name, and the directory a command runs in already says which
 * repository it is for. So the runner takes the prefix of THAT repository out
 * of every argument that can carry a branch, and code above it passes
 * references around without telling them from names.
 *
 * ONLY THE ARGUMENTS. What a command reads from stdin (`update-ref --stdin`,
 * `cat-file --batch`, a pathspec file) is the caller's to spell with
 * `gitBranchOf`; a reference left in there is refused by git as a name it
 * cannot be, never read as another branch.
 *
 * What is left alone, because it is not a branch and could hold the same
 * characters by chance:
 *
 *  - a folder or an address: an argument, or the value of an `--option=`,
 *    that is an absolute path, starts with `./` or `../`, or holds `://`.
 *    A working copy's folder is named by its workspace id and so holds the
 *    very prefix this looks for;
 *  - the value of a global option (`-C <folder>`, `-c <setting>`);
 *  - the value of an option that takes free text (`-m`, `-F`, `--author`, …);
 *  - for the commands that take paths after a bare `--`, everything after it;
 *  - the path part of `<revision>:<path>`, for every command but the ones
 *    whose `a:b` is a refspec (`push`, `fetch`, `pull`).
 *
 * A prefix is only recognised where a name can start: at the start of the
 * argument, or after one of `/ : . ^ = +`. `HEAD~2`, `main~1^2` and the like
 * never match, since their `~` follows a name.
 */

/** Options whose NEXT argument is free text, never a branch. */
const FREE_TEXT_OPTIONS = new Set(['-m', '--message', '-F', '--file', '--author', '--grep', '--date', '-S', '-G', '--trailer']);

/** Subcommands whose `a:b` arguments are refspecs, both sides branches. */
const REFSPEC_SUBCOMMANDS = new Set(['push', 'fetch', 'pull']);

/**
 * Subcommands for which a bare `--` starts PATHS. For every other one
 * (`branch -D -- <name>`, `worktree add -- <folder> <name>`, `merge -- <name>`)
 * what follows it can still be a branch.
 */
const PATHS_AFTER_DASHES = new Set([
  'add', 'archive', 'blame', 'check-attr', 'check-ignore', 'checkout', 'clean', 'commit', 'diff', 'diff-files',
  'diff-index', 'diff-tree', 'format-patch', 'grep', 'log', 'ls-files', 'ls-tree', 'mv', 'reset', 'restore',
  'rev-list', 'rm', 'shortlog', 'show', 'stash', 'status', 'update-index', 'whatchanged',
]);

/** Options that come before the subcommand and take a value of their own. */
const GLOBAL_OPTIONS_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` is a folder or an address and so never a branch: absolute, relative to `.`, or a URL. */
function isPathOrAddress(text: string): boolean {
  return /^(?:[\\/]|[A-Za-z]:[\\/]|\.{1,2}[\\/])/.test(text) || text.includes('://');
}

/**
 * `args` with the references of the repository `repositoryKey` turned into
 * git branch names. For the first repository, whose references are git names
 * already, and for a key that is none, the arguments are answered as they
 * came.
 */
export function gitArgsWithBranchNames(repositoryKey: string, args: readonly string[]): string[] {
  if (repositoryKey === PRIMARY_REPOSITORY_KEY || !isRepositoryKey(repositoryKey)) return [...args];
  const prefix = new RegExp(`(^|[/:.^=+])~${escapeRegExp(repositoryKey)}~`, 'g');
  const out: string[] = [];
  let subcommand: string | null = null;
  let paths = false;
  let verbatimNext = false;
  for (const arg of args) {
    if (paths || verbatimNext) {
      out.push(arg);
      verbatimNext = false;
      continue;
    }
    if (subcommand === null) {
      // Before the subcommand: global options, and the values of those that take one.
      if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) verbatimNext = true;
      else if (!arg.startsWith('-')) subcommand = arg;
      out.push(arg);
      continue;
    }
    if (arg === '--') {
      paths = PATHS_AFTER_DASHES.has(subcommand);
      out.push(arg);
      continue;
    }
    if (FREE_TEXT_OPTIONS.has(arg)) {
      verbatimNext = true;
      out.push(arg);
      continue;
    }
    if (!arg.includes('~')) {
      out.push(arg);
      continue;
    }
    // `--option=<value>`: the value is judged, and converted, on its own.
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const head = equals < 0 ? '' : arg.slice(0, equals + 1);
    const value = equals < 0 ? arg : arg.slice(equals + 1);
    if (isPathOrAddress(value)) {
      out.push(arg);
      continue;
    }
    // `<revision>:<path>` keeps its path.
    const colon = REFSPEC_SUBCOMMANDS.has(subcommand) ? -1 : value.indexOf(':');
    const converted = colon < 0 ? value.replace(prefix, '$1') : value.slice(0, colon).replace(prefix, '$1') + value.slice(colon);
    out.push(head + converted);
  }
  return out;
}

/**
 * Whether a path segment could be read as the start of a branch reference:
 * `~<key>~…`. Such a file or folder name is refused where paths are
 * validated, so that no path a command is given without a `--` before it can
 * be mistaken for one.
 */
export function looksLikeBranchRefPrefix(segment: string): boolean {
  if (!segment.startsWith('~')) return false;
  const end = segment.indexOf('~', 1);
  return end > 0 && isRepositoryKey(segment.slice(1, end));
}
