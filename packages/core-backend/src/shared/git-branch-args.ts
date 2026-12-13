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
 * What is left alone, because it is not a branch and could hold the same
 * characters by chance:
 *
 *  - everything after a bare `--` (paths),
 *  - the value of an option that takes free text (`-m`, `-F`, `--author`, …),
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

/** Options that come before the subcommand and take a value of their own. */
const GLOBAL_OPTIONS_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

/** The subcommand of a git argument list: the first argument that is neither a global option nor its value. */
function subcommandOf(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return null;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `args` with the references of the repository `repositoryKey` turned into
 * git branch names. For the first repository, whose references are git names
 * already, and for a key that is none, the arguments are answered as they
 * came.
 */
export function gitArgsWithBranchNames(repositoryKey: string, args: readonly string[]): string[] {
  if (repositoryKey === PRIMARY_REPOSITORY_KEY || !isRepositoryKey(repositoryKey)) return [...args];
  const prefix = new RegExp(`(^|[/:.^=+])~${escapeRegExp(repositoryKey)}~`, 'g');
  const refspecs = REFSPEC_SUBCOMMANDS.has(subcommandOf(args) ?? '');
  const out: string[] = [];
  let paths = false;
  let freeText = false;
  for (const arg of args) {
    if (paths || freeText) {
      out.push(arg);
      freeText = false;
      continue;
    }
    if (arg === '--') {
      paths = true;
      out.push(arg);
      continue;
    }
    if (FREE_TEXT_OPTIONS.has(arg)) {
      freeText = true;
      out.push(arg);
      continue;
    }
    if (!arg.includes('~')) {
      out.push(arg);
      continue;
    }
    // `<revision>:<path>` keeps its path. An option's value (`--x=<revision>:<path>`)
    // is split the same way: the first `:` after the `=`.
    const colon = refspecs ? -1 : arg.indexOf(':');
    if (colon < 0) {
      out.push(arg.replace(prefix, '$1'));
    } else {
      out.push(arg.slice(0, colon).replace(prefix, '$1') + arg.slice(colon));
    }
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
