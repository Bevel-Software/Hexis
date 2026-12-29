import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import {
  GIT_TOKEN_ENV,
  GitRunError,
  NO_GIT_CREDENTIALS,
  redactGitToken,
  type GitCredentials,
  type GitRepositories,
  type GitRunOptions,
  type GitRunResult,
  type IGitRunner,
} from '../../../shared/git.contract.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { PRIMARY_REPOSITORY_KEY } from '../../../shared/workspace-id.js';
import { repositoryKeyOfDir } from '../../../shared/repository-dirs.js';
import { logger } from '../../../shared/logging.js';
import { credentialHelperValue, sharedCheckoutFlock } from '../../kb-fs/index.js';

const log = logger('git-runner');

/**
 * What git says when it had no credential to offer, or offered one the host
 * threw out. Both happen before a byte of the transfer moves, so a command
 * that failed this way did nothing, and running it again is safe for every
 * subcommand — fetch, push, ls-remote and clone alike.
 */
const REFUSED_CREDENTIAL_RE = /could not read (?:Username|Password) for|terminal prompts disabled|Authentication failed for/i;

/** Whether this failure is git being refused a credential (see {@link REFUSED_CREDENTIAL_RE}). */
export function isCredentialRefusal(err: unknown): boolean {
  if (!(err instanceof GitRunError) || err.timedOut) return false;
  return REFUSED_CREDENTIAL_RE.test(`${err.stderr ?? ''}\n${err.message}`);
}

/**
 * The deadline every git call carries unless its caller says otherwise.
 *
 * Generous on purpose. The job of this number is not to make slow operations
 * fail fast — a first clone of a large knowledge base over a slow link is
 * legitimately minutes of work, and a deadline that cuts it off turns a working
 * deployment into a broken one. Its job is to put a ceiling on the case where
 * git will never return at all, so that the failure is a failure rather than a
 * workspace that has silently stopped committing. Two minutes is well past any
 * operation this codebase performs on a healthy remote, and far short of
 * forever.
 *
 * `GIT_TIMEOUT_MS` raises or lowers it for a deployment whose git host is
 * legitimately slower than that.
 */
export const DEFAULT_GIT_TIMEOUT_MS = 120_000;

/**
 * How long each stage of stopping a child is given before the next one.
 *
 * SIGTERM is a request, and git's network transports have been known to sit in
 * an uninterruptible read and ignore it.
 */
const KILL_GRACE_MS = 5_000;

/**
 * Bytes of stdout one invocation may produce before it is cut off. The
 * largest any converted site asked for: `ls-remote --heads` on a remote with
 * very many branches, and `ls-tree -r` over a large tree, both silently lose
 * lines at a smaller ceiling.
 */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * The environment every invocation runs under, laid OVER whatever the caller
 * supplied so that none of it can be unset per call. Only what is safe for
 * EVERY caller belongs here. `GIT_LITERAL_PATHSPECS` does not: it is the
 * version-control service's answer to raw user paths, and the startup runner spells
 * its literal paths with `:(literal)` magic, which that setting would disable
 * — so each of them sets its own, per call.
 *
 * `LC_ALL=C` / `LANG=C` force git's human-readable output (including stderr)
 * to stable, English, locale-independent text. Callers that classify errors by
 * message — `readFileAtRef` distinguishing a "path does not exist in <ref>"
 * absence from a hard failure — would otherwise misread a translated message
 * on a non-English host and fail OPEN.
 *
 * `GIT_TERMINAL_PROMPT=0` makes a credential prompt fail instead of wait. A
 * server process has no terminal for git to ask at; before the deadline
 * existed a prompt hung the call forever, and with it a prompt still burns the
 * whole deadline to learn what an immediate refusal says at once.
 */
const FIXED_ENV = {
  LC_ALL: 'C',
  LANG: 'C',
  GIT_TERMINAL_PROMPT: '0',
} as const;

/**
 * Git refusing because a checkout's index lock is there (`Unable to create
 * '<git dir>/index.lock': File exists.`), followed by advice to remove the
 * file by hand. Neither the path on the server nor the advice is anything the
 * caller can act on, and trying again works: the file is either a live
 * command's, gone when it ends, or a leftover the next holder of the
 * checkout's lock removes once no git command is running in the checkout.
 * Only the index lock: no other lock file git keeps is removed by anyone, so
 * for those "try again" would not be true, and git's own words reach the
 * caller as before.
 */
const INDEX_LOCK_EXISTS = /Unable to create '[^']*[/\\]index\.lock': File exists/;

/**
 * Stop a git command and everything it spawned.
 *
 * KILLING THE GIT PROCESS IS NOT ENOUGH, and this is the whole reason this
 * helper exists rather than a plain `child.kill()`. For anything touching a
 * remote, git is a launcher: it spawns `git-remote-http`, which spawns curl, or
 * a credential helper, and hands them the same stdio pipes. Node resolves an
 * `execFile` when those PIPES close, not when the process it started exits — so
 * signalling only the parent leaves the helper holding the pipes open and the
 * `await` waiting exactly as long as it would have anyway. Measured: a
 * one-second deadline on an `ls-remote` to an unroutable address returned after
 * twenty-one seconds, which is the helper's own connect timeout and not ours.
 *
 * So the signal goes to the whole tree. On POSIX that is the process group,
 * which `detached: true` below makes this child the leader of — hence the
 * negative pid. On Windows there are no process groups to signal and no
 * SIGTERM a transport helper would honour, so `taskkill /T` walks the tree and
 * `/F` ends it.
 */
function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;

  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    // taskkill failing is not actionable here — the child is either already
    // gone (the common case, and taskkill says so with a non-zero exit) or
    // unkillable, and the abandonment backstop covers the second.
    killer.on('error', () => undefined);
    return;
  }

  // Signalled even once git itself has exited: the group outlives its leader
  // for as long as a helper it spawned lives, and a helper still holding the
  // pipes is exactly the case the second stage exists for. This is only ever
  // called while the call is still waiting, so something in the group holds
  // a pipe open and the group is still the one the pid names.
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone, or it vanished between the liveness check
    // above and the signal. Either way there is nothing left to stop.
  }
}

/** What a finished command produced, as bytes; `run` decodes. */
interface Captured {
  stdout: Buffer;
  stderr: Buffer;
}

/**
 * A failed command, in the shape `execFile` gives one — the shape the rest of
 * this class, and every caller reading exit codes and stderr, was written to.
 */
interface CommandFailure extends Error {
  code?: number | string;
  signal?: NodeJS.Signals | null;
  stdout?: Buffer;
  stderr?: Buffer;
}

/**
 * Spawn git and capture what it writes, the way `execFile` would — with one
 * difference that is the whole point: the child is spawned through `spawn`,
 * which honours `detached`, where `execFile` builds its own option set and
 * silently drops it. Without `detached` the child is not a process-group
 * leader on POSIX, the group signal in `killTree` finds no group, and the
 * deadline only ends the wait through the abandonment backstop, ten seconds
 * late, with the transport helper still running.
 *
 * Like `execFile`: settles on `close` (every pipe closed AND the child gone),
 * rejects a non-zero exit with `Command failed: …` plus stderr and the exit
 * code on `code`, rejects a spawn failure with the system error (`ENOENT` on a
 * missing git — a string `code`, which is how callers tell "git never ran"
 * from "git said no"), and cuts off a child whose output passes `maxBuffer`.
 */
/**
 * `shown` is what a failure message names — the caller's arguments, without the runner's own `-c` pairs. `under` is
 * the program and arguments git is started through (the checkout's flock), or null for git itself.
 */
function spawnGit(
  args: string[],
  shown: string[],
  options: SpawnOptions & { maxBuffer: number; stdoutLimit?: number },
  under: string[] | null = null,
): {
  promise: Promise<Captured>;
  child: ChildProcess;
} {
  const { stdoutLimit, ...spawnOptions } = options;
  const [file, ...argv] = under === null ? ['git', ...args] : [...under, 'git', ...args];
  const child = spawn(file!, argv, { ...spawnOptions, stdio: ['pipe', 'pipe', 'pipe'] });
  const promise = new Promise<Captured>((resolve, reject) => {
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    let failed: CommandFailure | null = null;
    // Set once stdout holds `stdoutLimit` bytes: git is stopped, and the run
    // answers with those bytes, however it ends.
    let cut = false;
    const fail = (error: CommandFailure) => {
      failed ??= error;
    };
    // One ceiling per stream, as execFile has it: stderr chatter on a large
    // `ls-tree -r` must not eat into the stdout the ceiling was sized for.
    const collect = (into: Buffer[], stream: 'stdout' | 'stderr') => {
      let total = 0;
      return (chunk: Buffer) => {
        if (cut) return;
        if (stream === 'stdout' && stdoutLimit !== undefined && total + chunk.length >= stdoutLimit) {
          into.push(chunk.subarray(0, stdoutLimit - total));
          total = stdoutLimit;
          cut = true;
          killTree(child, 'SIGKILL');
          return;
        }
        total += chunk.length;
        if (total > options.maxBuffer) {
          const error: CommandFailure = new RangeError(`${stream} maxBuffer length exceeded`);
          error.code = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
          fail(error);
          killTree(child, 'SIGKILL');
          return;
        }
        into.push(chunk);
      };
    };
    child.stdout?.on('data', collect(out, 'stdout'));
    child.stderr?.on('data', collect(errOut, 'stderr'));
    child.on('error', (error: CommandFailure) => {
      fail(error);
      // A spawn failure fires `error` and may never fire `close`.
      if (child.pid === undefined) reject(error);
    });
    child.on('close', (code, signal) => {
      const stdout = Buffer.concat(out);
      const stderr = Buffer.concat(errOut);
      if (cut && !failed) {
        // Stopped on purpose, with what was asked for in hand: the exit is ours, not a failure.
        resolve({ stdout, stderr });
        return;
      }
      if (failed) {
        failed.stdout = stdout;
        failed.stderr = stderr;
        reject(failed);
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const error: CommandFailure = new Error(`Command failed: git ${shown.join(' ')}\n${stderr.toString()}`);
      error.code = code ?? undefined;
      error.signal = signal;
      error.stdout = stdout;
      error.stderr = stderr;
      reject(error);
    });
  });
  return { promise, child };
}

/**
 * The one place this application spawns a git command and waits for its result.
 *
 * See `shared/git.contract.ts` for what this port is and is not responsible
 * for. In short: it runs what it is told, where it is told, under a deadline —
 * and it does not decide whether running it there was safe, which is the
 * `WorkspaceMutex`'s job and stays the caller's to have done.
 */
export class NodeGitRunner implements IGitRunner {
  constructor(
    readonly defaultTimeoutMs: number = DEFAULT_GIT_TIMEOUT_MS,
    /**
     * What every call authenticates with. The token goes into the CHILD's
     * environment only (see {@link childEnv}); a runner built without one
     * runs git unauthenticated, which is what a directly constructed service
     * in a test gets.
     */
    readonly credentials: GitCredentials = NO_GIT_CREDENTIALS,
    /**
     * The other repositories of the deployment, when it has any: see
     * {@link GitRepositories}. `credentials` above stays the first
     * repository's.
     */
    private readonly repositories: GitRepositories | null = null,
  ) {}

  /** The repository a command run in `cwd` is for, and what it authenticates with. */
  private repositoryOf(cwd: string): { key: string; credentials: GitCredentials } {
    const key = this.repositories?.keyOfDir(cwd) ?? repositoryKeyOfDir(cwd);
    if (key === PRIMARY_REPOSITORY_KEY || !this.repositories) return { key, credentials: this.credentials };
    return { key, credentials: this.repositories.credentialsOf(key) };
  }

  credentialsIn(cwd: string): GitCredentials {
    return this.repositoryOf(cwd).credentials;
  }

  tokens(): Array<string | null> {
    const others = this.repositories?.keys?.() ?? [];
    return [this.credentials.token(), ...others.map((key) => this.repositories!.credentialsOf(key).token())];
  }

  /**
   * The environment one invocation runs under. The token in effect goes in
   * under {@link GIT_TOKEN_ENV}, and a stale one this process inherited from
   * its own environment goes OUT: a server hosting several knowledge bases
   * must never let one knowledge base's git call find another's token, or an
   * operator's, lying in `process.env`. A caller's per-call entry still wins
   * over the provider's (the setup probe runs with the token it is checking,
   * not the one in effect), and the fixed entries win over everything.
   */
  private childEnv(credentials: GitCredentials, overrides: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env[GIT_TOKEN_ENV];
    const token = credentials.token();
    if (token) env[GIT_TOKEN_ENV] = token;
    return { ...env, ...overrides, ...FIXED_ENV };
  }

  /**
   * The credential helper, for THIS invocation, when a token is in hand: the
   * same inline snippet the clones carry in their config, which reads the
   * token from the child's environment. Given to every call so that a clone
   * whose config lost its helper — unstamped while the deployment briefly
   * had no token, created by a build that authenticated only its own clone,
   * or touched by hand — still authenticates: the server's calls never
   * depend on what a `.git/config` on disk happens to say. Nothing for a
   * runner without a token, and nothing when the username cannot be made
   * into a helper (the stamp refuses the same one, and says so).
   */
  private helperArgs(credentials: GitCredentials): string[] {
    if (!credentials.token()) return [];
    try {
      const helper = credentialHelperValue(credentials);
      return helper ? ['-c', `credential.helper=${helper}`] : [];
    } catch {
      return [];
    }
  }

  run(cwd: string, args: string[], opts: GitRunOptions & { encoding: 'buffer' }): Promise<GitRunResult<Buffer>>;
  run(cwd: string, args: string[], opts?: GitRunOptions & { encoding?: 'utf8' }): Promise<GitRunResult>;
  async run(cwd: string, given: string[], opts: GitRunOptions = {}): Promise<GitRunResult<string | Buffer>> {
    // The folder says which repository the command is for. Its credential is
    // the one the command carries, and git is given git's own names for the
    // branches of that repository (see `git-branch-args.ts`).
    const { key, credentials } = this.repositoryOf(cwd);
    const args = gitArgsWithBranchNames(key, given);
    // A credential that expires is renewed before it is read. Renewing is
    // the credential's own business and its failure is not this call's:
    // plenty of git never leaves the disk, and a call that does is told by
    // the host what the token in hand is worth.
    await credentials.prepare?.().catch(() => undefined);
    try {
      return await this.attempt(cwd, args, opts, credentials);
    } catch (err) {
      if (!isCredentialRefusal(err)) throw err;
      // A credential the CALLER laid over the provider's (the setup probe
      // checking a token it was given) is the caller's to judge: nothing
      // here can replace it, so the refusal is the answer.
      if (opts.env?.[GIT_TOKEN_ENV] !== undefined) throw err;
      // Refused a credential: the token in hand was dead, or there was none
      // to hand over. Tell the provider so — it drops what the host refused
      // and asks for another, past whatever it remembers about a recent
      // failure — and run the command once more ONLY with a credential that
      // is not the one just refused. The same token again would only be
      // refused again, and a renewal that failed leaves none.
      const subcommand = subcommandOf(args);
      const refused = credentials.token();
      const renewal = await credentials.prepare?.({ refused: true }).then(
        () => null,
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      const renewed = credentials.token();
      if (!renewed || renewed === refused) {
        log.warn(
          `git ${subcommand} was refused a credential, and no other token could be had to run it again` +
            (renewal ? `: ${redactGitToken(renewal, refused)}` : ''),
        );
        throw err;
      }
      log.warn(`git ${subcommand} was refused a credential; the token was renewed and the command runs again`);
      return await this.attempt(cwd, args, opts, credentials);
    }
  }

  private async attempt(
    cwd: string,
    args: string[],
    opts: GitRunOptions,
    credentials: GitCredentials,
  ): Promise<GitRunResult<string | Buffer>> {
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const timers: NodeJS.Timeout[] = [];
    let timedOut = false;

    try {
      // The helper rides the invocation, not the error text: a failure
      // message names the command the caller asked for.
      //
      // In a checkout, git runs holding the checkout's flock, shared: for as
      // long as it and anything it starts live, no other process removes
      // the checkout's `index.lock` as a leftover (`leftoverIndexLockRemover`).
      const under = await sharedCheckoutFlock(cwd);
      const { promise: pending, child } = spawnGit([...this.helperArgs(credentials), ...args], args, {
        cwd,
        env: this.childEnv(credentials, opts.env),
        maxBuffer: MAX_OUTPUT_BYTES,
        stdoutLimit: opts.stdoutLimit,
        // Makes the child a process-group leader so that `killTree` can signal
        // the transport helpers it spawns, not just git itself. Not on Windows,
        // where `detached` means "new console window" rather than "new process
        // group", and where `taskkill /T` walks the tree without it.
        detached: process.platform !== 'win32',
        windowsHide: true,
      }, under);

      // Abandonment, as a promise that loses every race it is not needed for.
      // It is the backstop for a tree that outlived even a forced kill: at that
      // point the child is not ours to wait for, and continuing to wait is the
      // hang this class exists to prevent.
      let abandon: (reason: Error) => void = () => undefined;
      const abandoned = new Promise<never>((_, reject) => {
        abandon = reject;
      });

      // The deadline is kept here rather than handed to `execFile`'s own
      // `timeout` option, which signals only the immediate child once and then
      // goes on waiting for pipes that a surviving helper still holds.
      timers.push(
        setTimeout(() => {
          timedOut = true;
          killTree(child, 'SIGTERM');
          timers.push(
            setTimeout(() => {
              killTree(child, 'SIGKILL');
              timers.push(setTimeout(() => abandon(new Error('child outlived SIGKILL')), KILL_GRACE_MS));
            }, KILL_GRACE_MS),
          );
        }, timeoutMs),
      );

      if (opts.input !== undefined && child.stdin) {
        // A dying git can close stdin mid-write; the promise still rejects with
        // the exit code, which is the error worth surfacing.
        child.stdin.on('error', () => undefined);
        child.stdin.write(opts.input);
        child.stdin.end();
      }

      const { stdout, stderr } = await Promise.race([pending, abandoned]);
      return {
        stdout: opts.encoding === 'buffer' ? stdout : stdout.toString('utf8'),
        stderr: stderr.toString('utf8'),
      };
    } catch (err) {
      const subcommand = subcommandOf(args);

      if (timedOut) {
        throw new GitRunError(
          `git ${subcommand} timed out after ${timeoutMs}ms and was killed. ` +
            'The remote or the local repository stopped responding.',
          { timedOut: true },
        );
      }

      const original = err as { code?: unknown; stderr?: unknown; stdout?: unknown };
      const written = Buffer.isBuffer(original.stdout) && original.stdout.length > 0 ? original.stdout.toString('utf8') : undefined;
      const message = err instanceof Error ? err.message : String(err);
      const stderr =
        typeof original.stderr === 'string'
          ? original.stderr
          : Buffer.isBuffer(original.stderr)
            ? original.stderr.toString()
            : undefined;
      // Scrubbed with the token THIS runner handed the child, and the one a
      // caller laid over it for the call: both can be echoed back by git.
      const secrets = [credentials.token(), opts.env?.[GIT_TOKEN_ENV]];
      const scrub = (text: string): string => secrets.reduce<string>((out, token) => redactGitToken(out, token), text);
      const exitCode = typeof original.code === 'number' ? original.code : undefined;
      if (INDEX_LOCK_EXISTS.test(`${stderr ?? ''}\n${message}`)) {
        // The whole text, path included, stays in the server's log; the
        // caller is told what happened and that it may try again. Its 500
        // says these words are written for the caller, so a surface answers
        // them rather than its fixed sentence for a failure of ours.
        log.warn(`git ${subcommand} found an index.lock in ${cwd}`, { detail: scrub(stderr ?? message) });
        const busy =
          `git ${subcommand} failed: another git operation was using this working copy, ` +
          'so the change could not be made. It may be tried again.';
        throw Object.assign(new GitRunError(busy, { exitCode, stderr: busy }), { status: 500 });
      }
      throw new GitRunError(`git ${subcommand} failed: ${scrub(message)}`, {
        exitCode,
        stderr: stderr === undefined ? undefined : scrub(stderr),
        ...(written === undefined ? {} : { stdout: scrub(written) }),
      });
    } finally {
      // Every timer is cleared on every path. The later ones in particular
      // would otherwise hold the event loop open for their full grace period
      // after a call that has already returned.
      for (const timer of timers) clearTimeout(timer);
    }
  }
}

/**
 * Name the git subcommand that failed, skipping any leading `-c key=value`
 * pairs so the message reads `git fetch failed` rather than `git -c failed`.
 */
function subcommandOf(args: string[]): string {
  let i = 0;
  while (i < args.length && args[i] === '-c') i += 2;
  return args[i] ?? args[0] ?? 'git';
}
