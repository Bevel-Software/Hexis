import fs from 'node:fs/promises';
import path from 'node:path';
import { isAbsence } from '../../shared/fs.contract.js';
import type { ILogger } from '../../shared/logger.contract.js';

/**
 * Where a checkout's git directory is, read from its `.git` without spawning
 * git — the one resolver every reader of a worktree's own files uses.
 *
 * A full clone's `.git` is the git directory itself. A worktree's `.git` is a
 * FILE (`gitdir: <path>`) naming its folder in the repository, resolved
 * against the file's own folder as git does.
 */

/**
 * The folder a gitfile (`gitdir: <path>`) names; null when the file is absent,
 * is a folder, or says nothing of the kind. Any other read error propagates:
 * a `.git` that could not be read has not been shown to be anything.
 */
export async function readGitfile(gitfile: string): Promise<string | null> {
  let text: string;
  try {
    text = await fs.readFile(gitfile, 'utf-8');
  } catch (err) {
    if (isAbsence(err) || (err as NodeJS.ErrnoException).code === 'EISDIR') return null;
    throw err;
  }
  // Exactly what git reads (setup.c, `read_gitfile_gently`): the whole file
  // is `gitdir: ` and a path, with nothing after the path but line ends. A
  // second line, other spacing before the path, or anything after it is no
  // gitfile to git, so it names no folder here either.
  const m = /^gitdir: ([^\r\n]+?)[\r\n]*$/.exec(text);
  if (!m) return null;
  return path.resolve(path.dirname(gitfile), m[1]!);
}

/**
 * The git directory of the checkout at `checkoutDir`: its `.git` folder, or
 * the folder its `.git` file names. Null when there is no `.git`, or a `.git`
 * file that names no folder. Errors other than absence propagate.
 */
export async function gitDirOf(checkoutDir: string): Promise<string | null> {
  const dotGit = path.join(checkoutDir, '.git');
  let stat;
  try {
    stat = await fs.stat(dotGit);
  } catch (err) {
    if (isAbsence(err)) return null;
    throw err;
  }
  if (stat.isDirectory()) return dotGit;
  if (!stat.isFile()) return null;
  return readGitfile(dotGit);
}

/**
 * What a checkout's lock does, once granted exclusively, before its holder's
 * work: remove the `index.lock` a git process left in that checkout's git
 * directory when it died (a container stopped, a server-worker killed, a
 * deadline's SIGKILL). Git never removes such a file itself, and every later
 * command that writes the index refuses at once while it is there.
 *
 * Safe only because of WHO calls it: the holder of the checkout's lock, which
 * every platform command that writes that checkout's index runs under, and
 * which no other holder shares. Holding it is what says no git command of the
 * platform is writing that index now, so the file is a leftover. The one
 * writer outside it, `git worktree add` making the checkout, marks the
 * worktree `locked` as `initializing` while it works, and such a worktree is
 * left alone. Read-only
 * commands do not take the file at all (`GIT_OPTIONAL_LOCKS=0`, set on every
 * command the runner starts). No age test: see the ticket's decision 4.
 *
 * `checkoutOf` names the checkout a lock key stands for, or null when the key
 * names none this can touch; a checkout with no `.git` holds nothing to
 * remove. Never throws: a file that could not be looked at or removed is left
 * for git, whose own refusal then reaches the caller, as it did before.
 */
export function leftoverIndexLockRemover(opts: {
  checkoutOf: (key: string) => string | null;
  log: Pick<ILogger, 'info' | 'warn'>;
}): (key: string) => Promise<void> {
  return async (key) => {
    const checkout = opts.checkoutOf(key);
    if (checkout === null) return;
    try {
      const gitDir = await gitDirOf(checkout);
      if (gitDir === null) return;
      // A worktree git is still making (`worktree add`, run under the
      // checkout's SETUP lock, not this one) is marked `locked` with the
      // reason `initializing` until its first checkout is written: that
      // index.lock is live. Any other reason is a lock someone set with
      // `git worktree lock` on a finished checkout, and its leftover goes.
      if ((await readMarker(path.join(gitDir, 'locked'))) === WORKTREE_BEING_MADE) return;
      await fs.unlink(path.join(gitDir, 'index.lock'));
    } catch (err) {
      if (isAbsence(err)) return;
      opts.log.warn('could not remove a leftover index.lock; git will report it', {
        checkout: key,
        error: (err as NodeJS.ErrnoException).code ?? String(err),
      });
      return;
    }
    opts.log.info('removed an index.lock left by a git process that is no longer running', { checkout: key });
  };
}

/**
 * The reason `git worktree add` writes into a worktree's `locked` file while
 * it makes it, unless asked to keep it locked (then the reason is the
 * caller's, or `added with --lock`). Untranslated: the runner sets `LC_ALL=C`.
 */
const WORKTREE_BEING_MADE = 'initializing';

/** A marker file's text, trimmed, or null when there is none. */
async function readMarker(file: string): Promise<string | null> {
  try {
    return (await fs.readFile(file, 'utf8')).trim();
  } catch (err) {
    if (isAbsence(err)) return null;
    throw err;
  }
}

/**
 * The checkout a workspace id names: `<workspacesRoot>/<id>/<kbDirName>`, or
 * null for an id that is not one folder directly under the root (`..`, a
 * separator, empty), which names no checkout this may touch.
 */
export function checkoutUnderRoot(workspacesRoot: string, kbDirName: string): (workspaceId: string) => string | null {
  const root = path.resolve(workspacesRoot);
  return (workspaceId) => {
    const dir = path.resolve(root, workspaceId);
    if (path.dirname(dir) !== root || path.basename(dir) !== workspaceId) return null;
    return path.join(dir, kbDirName);
  };
}
