import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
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
 * THE CHECKOUT'S FLOCK: how any process tells whether a git command is
 * running in a checkout, for exactly as long as one is.
 *
 * Every git command the runner starts at a checkout's folder runs under
 * `flock(1)` holding a SHARED lock on that checkout's git directory
 * ({@link sharedCheckoutFlock}); a leftover `index.lock` is removed only by a
 * process holding it EXCLUSIVELY ({@link leftoverIndexLockRemover}). The lock
 * belongs to the open file, which git and everything git starts inherit, and
 * the kernel lets go of it when the last of them exits, however it exits. So
 * it lasts as long as the git command, not as long as the server process
 * that started it, its database session or its shutdown; and it reaches
 * every process and container that shares the volume on the same host.
 *
 * Taken on `<git dir>/.`: given a path that does not exist, flock(1) creates
 * a file there, and `.` under a folder that is gone names nothing it can
 * create. Short options only, which BusyBox's flock reads too.
 */
const FLOCK = 'flock';

/** How long a removal waits for the git commands running in the checkout to end. */
const REMOVAL_WAIT_SECONDS = 5;

/** The ceiling on a removal's own process: its wait, and then some. */
const REMOVAL_DEADLINE_MS = (REMOVAL_WAIT_SECONDS + 10) * 1000;

let flockFound: boolean | undefined;

/**
 * Whether `flock` can be started here, looked up once on this process's
 * PATH. Linux hosts have it (util-linux, part of every Debian image); macOS
 * and Windows do not, and there git runs without it and no leftover is
 * removed, as before this existed.
 */
function flockOnHost(): boolean {
  flockFound ??= (process.env.PATH ?? '')
    .split(path.delimiter)
    .some((dir) => dir !== '' && isExecutable(path.join(dir, FLOCK)));
  return flockFound;
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const lockTarget = (gitDir: string): string => `${gitDir}${path.sep}.`;

/**
 * What a git command run at `cwd` is started under: `flock` holding the
 * shared lock of the checkout whose folder `cwd` is, as the program and its
 * arguments to put before `git`. Null where `cwd` is no checkout's folder (a
 * bare repository, a folder inside a checkout), or the host has no `flock`.
 */
export async function sharedCheckoutFlock(cwd: string): Promise<string[] | null> {
  if (!flockOnHost()) return null;
  const gitDir = await gitDirOf(cwd).catch(() => null);
  if (gitDir === null) return null;
  // A `.git` file naming a folder that is gone: git says what is wrong.
  if (!(await fs.stat(gitDir).then((st) => st.isDirectory(), () => false))) return null;
  return [FLOCK, '-s', lockTarget(gitDir)];
}

/**
 * What a checkout's lock does, once granted exclusively, before its holder's
 * work: remove the `index.lock` a git process left in that checkout's git
 * directory when it died (a container stopped, a server-worker killed, a
 * deadline's SIGKILL). Git never removes such a file itself, and every later
 * command that writes the index refuses at once while it is there.
 *
 * Removed only under the checkout's flock, held exclusively: that is what
 * shows no git command the runner started at the checkout's folder is
 * running, in this process or any other, so the file is a leftover. The wait
 * for the commands that are running is a few seconds; past it the file
 * stays, git refuses as it did, and the next holder looks again. The one
 * writer of the platform's that the flock does not see, `git worktree add`
 * making the checkout, marks the worktree `locked` as `initializing` while it
 * works, and such a worktree is left alone. No age test: see the ticket's
 * decision 4.
 *
 * What the flock cannot see, and so this does not cover: git a person runs
 * by hand in the checkout; a server of a version from before the flock,
 * running beside this one over the same volume (the upgrade notes say to
 * stop it first); a volume shared between machines over a file system that
 * does not pass locks between them.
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
    let gitDir: string | null;
    let indexLock: string;
    try {
      gitDir = await gitDirOf(checkout);
      if (gitDir === null) return;
      // A worktree git is still making (`worktree add`, run under the
      // checkout's SETUP lock, not this one) is marked `locked` with the
      // reason `initializing` until its first checkout is written: that
      // index.lock is live. Any other reason is a lock someone set with
      // `git worktree lock` on a finished checkout, and its leftover goes.
      if ((await readMarker(path.join(gitDir, 'locked'))) === WORKTREE_BEING_MADE) return;
      indexLock = path.join(gitDir, 'index.lock');
      // Looked for first: the usual case is that there is none, and that
      // case does not owe a process started to find out.
      await fs.lstat(indexLock);
    } catch (err) {
      if (isAbsence(err)) return;
      opts.log.warn('could not look for a leftover index.lock; git will report one', {
        checkout: key,
        error: (err as NodeJS.ErrnoException).code ?? String(err),
      });
      return;
    }
    if (!flockOnHost()) {
      opts.log.warn('left an index.lock in place: this host has no flock, so a git command still using it cannot be ruled out', {
        checkout: key,
      });
      return;
    }
    // `rm` without `-f`: it succeeds only if it removed the file, so a file a
    // finishing git took away meanwhile is not reported as removed.
    if ((await exitCodeOf(FLOCK, ['-x', '-w', String(REMOVAL_WAIT_SECONDS), lockTarget(gitDir), 'rm', '--', indexLock])) === 0) {
      opts.log.info('removed an index.lock left by a git process that is no longer running', { checkout: key });
      return;
    }
    if (await fs.lstat(indexLock).then(() => true, (err: unknown) => !isAbsence(err))) {
      opts.log.warn('left an index.lock in place: a git command is still running in this checkout, or the file could not be removed; git will report it', {
        checkout: key,
      });
    }
  };
}

/**
 * Run a program to its end with no input or output, and answer its exit code;
 * null when it could not be started or was stopped. Past the deadline its
 * whole process group is killed, not the program alone: what `flock` runs
 * holds the lock it inherited, and outliving `flock` it would keep it.
 */
function exitCodeOf(file: string, args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'ignore', detached: true, windowsHide: true });
    const deadline = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }, REMOVAL_DEADLINE_MS);
    child.on('error', () => {
      clearTimeout(deadline);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(deadline);
      resolve(code);
    });
  });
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
