import fs from 'node:fs/promises';
import { WORKSPACE_TMP_DIR } from '../workspace-tmp.js';
import { removeEmptyDirs } from '../empty-dirs.js';
import { containedOpPath } from './op-path.js';
import path from 'node:path';
import { logger } from '../../../shared/logging.js';

// `startupLog` rather than `log`: `retryUntilMaintained` takes a `log`
// callback of its own, and a module logger of the same name would be
// shadowed exactly where it is meant to be the default.
const startupLog = logger('kb-startup');
import { branchForWorkspaceId, branchRefFor, gitBranchOf, repositoryKeyOfBranch, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { KbBranch, OnServerStart, ServerStartContext } from './on-server-start.js';
import { BOT_EMAIL, BOT_NAME, git, lsRemoteHeads, stampIdentity, withTempDir } from './kb-git.js';
import { StoreTree, type StoreObjects } from './store-tree.js';
import type { StartupFs } from './startup-fs.js';
import { GitRunError, type IGitRunner } from '../../../shared/git.contract.js';
import {
  ClassifiedFailure,
  classifyGitFailure,
  failureOf,
  gitFailure,
  type GitFailure,
  type GitFailureKind,
} from '../../../shared/git-failure.js';
import { redactSecret, urlQuerySecrets } from '../../../shared/redact-secret.js';
import { normalizeRepositoryAddress, sameRepository, assertValidBranchName, readGitfile } from '../../kb-fs/index.js';
import { setAsideClone, setAsideRepository, setAsideRootFor, setAsideStamp } from '../set-aside-clone.js';
import { workingCopyShape, type WorkingCopyShape } from '../kb-repository.js';
import type { FetchOptions, IKbRepository } from '../kb-repository.contract.js';
import type { IKbRepositories } from '../kb-repositories.js';
import { fetchInstant } from '../fetch-instant.js';
import { SharedStartupPhase, type PhaseRunOptions, type SharedStartupPhaseState } from './shared-startup-phase.js';

/**
 * The KB startup phase: run every registered {@link OnServerStart} step, in
 * order, against lazily-cloned branch handles, then land one commit per
 * dirty branch. Invoked at the deployment's two quiet moments — boot (before
 * routes mount) and first-time setup completion (the app is gated shut until
 * then) — and never again while the process serves.
 *
 * Fully fail-closed: any failure this phase cannot DECLARE (an unhandled
 * step throw, an unreachable remote, a clone that will not come down, a
 * refused write) throws out of `runAll`. The boot stops on it unless the
 * host ANSWERED about the repository or the credentials, in which case it
 * comes up gated instead — see `bootMaySurvive`. The container's
 * restart policy is the retry — each attempt at boot time on quiet trees —
 * so an environmental failure converges without a human the moment the
 * environment returns. The one carve-out: a push rejected because a
 * concurrent replica won rolls back and continues; the winner already landed
 * the same idempotent changes, and stopping the loser would make every
 * multi-replica deploy flappy by design.
 *
 * `KB_SAFE_BOOT=1` is the break-glass demotion: on the first failure the
 * phase resets every uncommitted tree, abandons the rest of the phase, and
 * lets the server boot UNMAINTAINED so an admin can get in and rescue —
 * loudly, at boot and in the log, because an env var outlives the emergency.
 */

export interface KbStartupRunnerOptions {
  /**
   * How git is run — see `shared/git.contract.ts`. It carries the credentials
   * every command of the phase authenticates with, and the token the phase
   * scrubs from every message it throws or logs.
   */
  gitRunner: IGitRunner;
  /**
   * The deployment's state services, by which several server-workers run the
   * phase one at a time and all know what its last run came to (see
   * `shared-startup-phase.ts`). Absent, the runner keeps that to itself, as
   * one process always did.
   */
  state?: SharedStartupPhaseState;
  /** The start of the deployment this server-worker belongs to, when it is one of several. */
  bootId?: string;
  kbRepoUrl: () => string;
  /**
   * The lock on a checkout, the one the git layer takes for every git command
   * that writes a checkout's index. The phase takes it too around its own
   * index writes (bringing a working copy up to its remote, its commit, its
   * rollback): on a redeploy the outgoing process may still be committing to
   * the same checkouts, and the lock's holder clears what a dead git process
   * left there, which is only safe if no index writer runs outside it.
   * Absent (a suite), the phase takes none.
   */
  checkouts?: { run<T>(key: string, fn: () => Promise<T>): Promise<T> };
  workspacesRoot: string;
  /**
   * Where this repository's folder was in a release before every repository
   * followed one folder rule (`formerRepositoryDirFor`). A folder still
   * there is moved to where the repository is now, at the start of the
   * phase. Absent: nothing is moved.
   */
  formerRepositoryDir?: string;
  /**
   * Where a working copy of a repository that is no longer the configured one
   * is moved to, under a folder named for the moment it happened — see
   * `reconcileClonesWithConfiguredRepository`. THE SAME VALUE THE WORKSPACE
   * SERVICE IS GIVEN.
   *
   * Why, in one place: `setAsideRootFor` in `set-aside-clone.ts`.
   */
  setAsideRoot?: string;
  kbDirName: string;
  defaultBranch: () => string;
  protectedBranches: () => readonly string[];
  /** The ordered step chain — core's steps plus whatever the distribution appends. */
  steps: readonly OnServerStart[];
  /**
   * Called with the workspace id of each working copy the phase is ABOUT TO
   * set aside for being a clone of another repository, and awaited first.
   * Whatever is still queued to be committed into that copy was written
   * against the repository that was left, so it must be held back before a
   * fresh clone of another repository appears at the same path.
   *
   * A PRECONDITION, so a failure here STOPS THE PHASE with the copy still
   * where it was. Carrying on would clone the replacement with the queue
   * untouched, and the worker would then commit those bytes into a
   * repository they were never meant for. Stopped before anything moved, the
   * next run finds the same copy and asks again. Optional: a minimal graph
   * has no queue.
   */
  beforeCloneSetAside?: (workspaceId: string) => Promise<void>;
  /**
   * Called with the workspace id of each working copy the phase SET ASIDE for
   * being a clone of another repository. The workspace service keeps a
   * branch→directory cache and adopts whatever is on disk, so on a RUNNING
   * server (the save that moves the deployment to another repository) the
   * copy would otherwise stay in that cache as a path to nothing. Optional:
   * at boot nothing has been cached yet.
   *
   * Never throws into the phase: a listener that fails must not stop a boot.
   */
  onCloneDiscarded?: (workspaceId: string) => void | Promise<void>;
  /**
   * Called with the workspace id of each working copy the phase CLONED fresh.
   * A clone has just downloaded every ref, which is a successful fetch by any
   * measure — but the git layer keeps its own per-workspace record of the last
   * fetch and whether it worked, and the one that drove the replacement is a
   * FAILED fetch of the repository that is gone. Left standing, a strict
   * branch listing inside that record's TTL refuses the new clone's refs as
   * unproven, having never touched it.
   *
   * The ordinary path already says this (`WorkspaceService`'s cloned
   * listener); the phase clones with git directly, so it has to say it itself.
   *
   * Never throws into the phase, for the same reason as above.
   */
  onCloneCreated?: (workspaceId: string) => void;
  /**
   * Called once this server-worker has run the phase, whether it finished or
   * failed. The phase moves checkouts with git directly (a reset to the
   * remote, a migration's commit and its rollback) and reports none of it,
   * so whoever remembers something of a checkout's files drops it here.
   * Never throws into the phase.
   */
  onCheckoutsTouched?: () => void;
  /**
   * How long nothing may have been written to an unfinished clone before it
   * is taken for abandoned and set aside. A clone that is still running looks
   * the same on disk, so this is what tells the two apart. Defaults to a
   * minute; a suite passes a short one.
   */
  unfinishedCloneQuietMs?: number;
  /**
   * The knowledge base's one repository, every branch workspace a worktree of
   * it — THE SAME INSTANCE THE WORKSPACE SERVICE IS GIVEN (see
   * `kb-repository.ts`). Built by the composition root, never here.
   */
  repository: IKbRepository;
  /**
   * Every repository of the deployment, {@link repository} first, and the
   * default branch of each by its key (as a branch reference; `''` when not
   * known). Given both, each repository beside the first is made on disk and
   * its default branch given a working copy, after the phase and whenever
   * {@link KbStartupRunner.prepareOtherRepositories} is called. The phase
   * itself (the seed, the steps, the conversions) is the first repository's.
   */
  repositories?: IKbRepositories;
  defaultBranchOfRepository?: (repositoryKey: string) => string;
  /**
   * The disk the steps were given (see `startup-fs.ts`). Given, a draft that
   * has no working copy is read from the repository and its changes are
   * committed from there: the phase makes no checkout for it. Absent, every
   * branch is checked out to be read, as before.
   */
  startupFs?: StartupFs;
  /**
   * The repository's objects for one run, as the drafts it serves from the
   * repository read them (`GitStoreObjects` in production), given the
   * repository's folder. Built by the composition root, never here; read
   * from only together with `startupFs`.
   */
  storeObjects?: (repositoryDir: string) => StoreObjects;
  /** A draft's working copy from an earlier release went (`foldInDraftWorkingCopies`): the workspace service forgets it. */
  onDraftWorkingCopyRemoved?: (workspaceId: string) => void;
  /** Whether the change queue holds an entry not committed yet for a default branch's workspace: its working copy is the runner's then. */
  changesWaitFor?: (workspaceId: string) => Promise<boolean>;
}

const UNFINISHED_CLONE_QUIET_MS = 60_000;
/** The floor `kb-git.ts` gives a startup git command, a clone included. */
const LONGEST_CLONE_MS = 600_000;
/**
 * How many times one working copy is read before the start gives up on it.
 * A pass ends by acting or by finding the path changed; a path that changes
 * on every one of these is being worked on by something that will not stop.
 */
const PASSES_OVER_ONE_WORKING_COPY = 4;
/**
 * How recent a fetch of the repository the phase takes as current. Every
 * branch it visits is a worktree of the one repository, so one fetch serves
 * them all; a boot that visits 142 branches fetches once, not 142 times.
 */
const STARTUP_FETCH_WINDOW_MS = 30_000;

/** Whether `git clone` or `git worktree add` failed because its destination already held something, having written nothing. */
function refusedAnOccupiedFolder(err: unknown): boolean {
  return err instanceof Error && /already exists and is not an empty directory|' already exists$/m.test(err.message);
}

/**
 * When anything under `dir` was last written, as a time in milliseconds. Now,
 * for a folder that cannot be read: "could not tell" counts as still in use.
 */
async function newestChangeUnder(dir: string): Promise<number> {
  let newest = 0;
  try {
    newest = (await fs.stat(dir)).mtimeMs;
    for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
      const stat = await fs.stat(path.join(entry.parentPath, entry.name)).catch(() => null);
      if (stat && stat.mtimeMs > newest) newest = stat.mtimeMs;
    }
  } catch {
    return Date.now();
  }
  return newest;
}

/**
 * The remote could not be reached or refused us: a host that is down, a DNS
 * name that does not resolve, a token that was rotated. Told apart from every
 * other way the phase can fail because it is the one that says nothing about
 * the knowledge base — what we would write is not known to be wrong, we
 * simply cannot get there right now — and so the one a boot may survive:
 * the deployment comes up gated and unmaintained, and tries again.
 *
 * A {@link ClassifiedFailure} that keeps the classification the remote
 * contact already produced when it has one — `credentials-rejected`,
 * `not-found` — and is `unreachable` only when nothing more specific is
 * known. The setup screen shows the remediation for THAT kind, the same one a
 * setup-time connection test shows for the same token: a rotated token reads
 * as "the host rejected the credentials", not as a network the server cannot
 * reach, and the retry loop is not left re-dialing a host that will never
 * accept it.
 */
export class KbRemoteUnreachableError extends ClassifiedFailure {
  constructor(message: string, opts?: { cause?: unknown }) {
    super(
      message,
      opts?.cause instanceof ClassifiedFailure ? opts.cause.failure : gitFailure('unreachable'),
      opts,
    );
    this.name = 'KbRemoteUnreachableError';
  }
}

/**
 * The failure kinds a boot may survive GATED rather than stop on: the remote
 * ANSWERED (or could not be reached at all), and what it said is about the
 * repository or the credentials — not about what this deployment would write.
 *
 * All four are fixed by an operator somewhere other than this process: the
 * host comes back, the repository is created or the token is granted access
 * to it, a rotated token is entered on the setup screen. Refusing to boot
 * over any of them takes away the very screen the fix is entered on — which
 * is what happened on 2026-09-28, when a replaced repository answered
 * `not found` inside a step and the container crash-looped.
 *
 * Every OTHER failure still stops the boot: it means a step or the template
 * would write something wrong, and booting over that is worse than not
 * booting at all.
 */
const GATED_BOOT_KINDS: ReadonlySet<GitFailureKind> = new Set([
  'unreachable',
  'not-found',
  'credentials-rejected',
  'write-refused',
]);

/**
 * Whether the boot may come up GATED on this failure instead of stopping.
 *
 * {@link KbRemoteUnreachableError} says so by its type — it is raised where
 * the remote is first contacted, before any step. A failure raised INSIDE the
 * phase says so by its classification: the same fetch that stops a boot when
 * it is the first contact must not stop one when a step happened to make it.
 */
export function bootMaySurvive(err: unknown): boolean {
  if (err instanceof KbRemoteUnreachableError) return true;
  return err instanceof ClassifiedFailure && GATED_BOOT_KINDS.has(err.failure.kind);
}

export interface RetryOptions {
  /** First wait before trying again. Default 30s. */
  initialDelayMs?: number;
  /** The wait doubles up to this. Default 10 minutes. */
  maxDelayMs?: number;
  /** Test seam — defaults to `setTimeout` wrapped as a promise, unref'd. */
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export class KbStartupRunner {
  private readonly repository: IKbRepository;
  /**
   * Branches deleted on the remote after the phase listed them: the
   * repository's fetch (`--prune`) took their `origin/<branch>` away. Their
   * worktrees are left as they are, and the phase commits and pushes nothing
   * to them — a push would bring a deleted branch back.
   */
  private readonly goneFromRemote = new Set<string>();
  /**
   * When this run listed the remote's branches. A fetch that started before
   * it may lack a deletion the listing already saw, so only a fetch since
   * counts as current for the branches the run opens (`fetchedSince`).
   */
  private listedAt = 0;

  constructor(private readonly opts: KbStartupRunnerOptions) {
    this.repository = opts.repository;
    this.phase = new SharedStartupPhase({
      state: opts.state,
      bootId: opts.bootId,
      redact: (text) => this.redact(text),
      classify: failureOf,
      survivable: bootMaySurvive,
    });
  }

  /**
   * The repository a branch's working copy is a worktree of: the one its
   * reference names. Every branch the phase itself visits is the first
   * repository's; another one's is asked for only when its default branch is
   * given a working copy ({@link prepareOtherRepositories}).
   */
  private repositoryOf(branch: string): IKbRepository {
    return this.opts.repositories?.ofBranch(branch) ?? this.repository;
  }

  /** The repositories beside the first that this server-worker has seen made, with a working copy of their default branch. */
  // eslint-disable-next-line bevel/no-worker-local-state -- spares this worker asking again for what is on the shared disk; a worker that has not seen one made looks at the disk, and finds it made
  private readonly otherRepositoriesPrepared = new Set<string>();
  /** The preparation in progress on this worker: a second caller's follows it. */
  private preparingOthers: Promise<void> = Promise.resolve();

  /**
   * For each repository beside the first: make sure it is on disk, and that
   * its default branch has a working copy, made or brought up to the remote
   * as the first repository's default branch's is. One that fails (its remote
   * cannot be reached, its default branch is not there) is logged and tried
   * again at the next call; it never fails the caller, the boot, or the first
   * repository's phase.
   *
   * `onlyNew` leaves alone the ones this worker has already seen made: for a
   * repository that appears while the server runs, when the others' working
   * copies are in use and must not be moved under whoever works in them.
   */
  prepareOtherRepositories(opts: { onlyNew?: boolean } = {}): Promise<void> {
    const next = this.preparingOthers.then(async () => {
      // Never beside the phase, which may be setting working copies aside.
      await this.inFlight?.catch(() => undefined);
      await this.prepareOthersOnce(opts.onlyNew === true);
    });
    this.preparingOthers = next.catch(() => undefined);
    return this.preparingOthers;
  }

  private async prepareOthersOnce(onlyNew: boolean): Promise<void> {
    const { repositories, defaultBranchOfRepository } = this.opts;
    if (!repositories || !defaultBranchOfRepository) return;
    // Whether or not the deployment has a repository from before spaces: a new one has none, and its spaces' repositories are these.
    const others = repositories.all().filter((repository) => repository !== this.repository);
    for (const key of [...this.otherRepositoriesPrepared]) {
      // One that was removed and is added again is new again.
      if (!others.some((repository) => repository.key === key)) this.otherRepositoriesPrepared.delete(key);
    }
    for (const repository of others) {
      if (onlyNew && this.otherRepositoriesPrepared.has(repository.key)) continue;
      try {
        const branch = defaultBranchOfRepository(repository.key);
        if (!branch) throw new Error('its default branch is not known');
        await repository.ensure();
        await this.startIfEmpty(repository, branch);
        await this.ensureClone(branch);
        // Its collection, once per start as the first repository's (never throws). Not for one added to a server that is serving.
        if (!onlyNew) await repository.maintain();
        this.otherRepositoriesPrepared.add(repository.key);
        startupLog.info(`repository "${repository.key}": ready, with a working copy of its default branch "${branch}".`);
      } catch (err) {
        this.otherRepositoriesPrepared.delete(repository.key);
        startupLog.error(`repository "${repository.key}" could not be prepared; the rest of the deployment is not affected, and it is tried again later:`, {
          detail: this.redact(err instanceof Error ? err.message : String(err)),
        });
      }
    }
  }

  /**
   * A repository on a host that has no branch at all, as one just made there,
   * gets its default branch with one empty commit, as an empty first
   * repository does ({@link ensureRemote}). One that has other branches and
   * not this one is left as it is: opening it says so.
   */
  private async startIfEmpty(repository: IKbRepository, branch: string): Promise<void> {
    const run = async (args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv } = {}) =>
      (await this.opts.gitRunner.run(repository.dir, args, opts)).stdout.trim();
    const name = gitBranchOf(branch);
    const known = await run(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes/origin', 'refs/heads']);
    const isEmpty = async () => (await run(['ls-remote', '--heads', 'origin'])) === '';
    if (known !== '' || !(await isEmpty())) return;
    const commit = await run(['commit-tree', await run(['mktree'], { input: '' }), '-m', 'Start the repository'], {
      env: { GIT_AUTHOR_NAME: BOT_NAME, GIT_AUTHOR_EMAIL: BOT_EMAIL, GIT_COMMITTER_NAME: BOT_NAME, GIT_COMMITTER_EMAIL: BOT_EMAIL },
    });
    await run(['push', '--quiet', 'origin', `${commit}:refs/heads/${name}`]).catch(async (err: unknown) => {
      // Somebody else started it in the same moment: theirs is the first commit.
      if (await isEmpty()) throw err;
    });
    await repository.fetch({ maxAgeMs: 0 });
    startupLog.info(`repository "${repository.key}" was empty: started its default branch "${branch}".`);
  }

  /** The run in progress on THIS worker, so two invokers share one rather than racing clones. */
  private inFlight: Promise<void> | null = null;
  /**
   * What the phase's last run came to, on whichever server-worker it ran, and
   * the one-at-a-time across them. Why the last run failed (redacted, null
   * after a run that finished) and the same failure classified are read from
   * it.
   */
  private readonly phase: SharedStartupPhase;
  private get failure(): string | null {
    return this.phase.failure();
  }
  private get failureKind(): GitFailure | null {
    return this.phase.failureKind();
  }
  /** The phase's last attempt to reach the remote — for the readiness answer. */
  private remoteContact: { at: number; ok: boolean } | null = null;

  /**
   * {@link redactSecret} plus the token in effect, which may never have reached
   * the environment. Tokens, URL userinfo and URL query strings go — and the
   * configured remote's own query values (a presigned remote's credential) are
   * named as secrets too, so they are scrubbed even where git's text carries
   * them without the URL around them.
   */
  private redact(text: string): string {
    // Every repository's token: the other repositories are brought up here too.
    const tokens = this.opts.gitRunner.tokens?.() ?? [this.opts.gitRunner.credentials.token()];
    return redactSecret(text, [...tokens, ...urlQuerySecrets(this.opts.kbRepoUrl())]);
  }

  /**
   * When this runner last tried the remote and whether it answered. The
   * phase's `ls-remote` is often the FIRST contact a boot makes, and on a
   * gated deployment the only one, so a readiness answer that read only the
   * workspace layer's fetches would call an unreachable remote "ok".
   */
  lastRemoteContact(): { at: number; ok: boolean } | null {
    return this.remoteContact;
  }

  /**
   * Why the most recent run failed, or null when the last run finished — the
   * gate reads this so a boot that survived an unreachable remote keeps the
   * deployment shut until a later run succeeds, exactly as a failed
   * setup-time run does.
   */
  lastFailure(): string | null {
    return this.failure;
  }

  /** The most recent failure in the terms an admin can act on; null when the last run finished. */
  lastFailureKind(): GitFailure | null {
    return this.failureKind;
  }

  /**
   * Run the whole phase. Throws to stop the boot; returns normally when the
   * KB is fully maintained (or safe boot abandoned the phase, loudly).
   *
   * One run at a time: a second caller — the setup save while a background
   * retry is under way, or the reverse — joins the run in progress rather
   * than starting another over the same clones.
   */
  runAll(opts: PhaseRunOptions = {}): Promise<void> {
    this.inFlight ??= this.phase
      .run(
        () =>
          this.runAllOnce().finally(() => {
            try {
              this.opts.onCheckoutsTouched?.();
            } catch (err) {
              startupLog.warn('could not announce that the phase touched the checkouts:', {
                detail: this.redact(err instanceof Error ? err.message : String(err)),
              });
            }
          }),
        opts,
      )
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /**
   * Whether ANOTHER server-worker is running the phase right now. The gate
   * reads it: the app stays shut on every worker while one of them is
   * setting the knowledge base up.
   */
  runningElsewhere(): boolean {
    return this.phase.runningElsewhere();
  }

  /**
   * Keep running the phase until it finishes, for a boot that survived an
   * unreachable remote. Safe to run while the process serves, because the
   * deployment is GATED for as long as `lastFailure` stands: no session can
   * be holding a working clone the phase would race. Doubles the wait up to a
   * ceiling — a host that is down for an hour is asked every ten minutes,
   * not every thirty seconds — and stops on the first success, or on a
   * failure that is NOT the remote being unreachable: that one says the
   * knowledge base itself is wrong, and asking again will not change it.
   * The timer never holds the process open.
   */
  retryUntilMaintained(opts: RetryOptions = {}): { stop(): void } {
    const initial = opts.initialDelayMs ?? 30_000;
    const max = opts.maxDelayMs ?? 10 * 60_000;
    const log = opts.log ?? ((message: string) => startupLog.warn(message));
    const sleep =
      opts.sleep ??
      ((ms: number) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms).unref();
        }));
    let stopped = false;

    // A rejected token is not worth asking again with: the host answers the
    // same until the token changes, and the setup save that changes it runs
    // the phase itself — while re-dialing with a dead token is what gets it
    // rate-limited or locked. Such a boot still survives (the deployment
    // comes up gated, showing that failure); it just is not re-dialed on a
    // timer. Everything else the boot survived IS asked again: a host that
    // could not be reached comes back, and a repository that was "not found"
    // appears when it is created or when the token is granted access to it —
    // neither needs a settings change on this side.
    const worthRetrying = () => this.failureKind?.kind !== 'credentials-rejected';
    const stopOnStanding = () => {
      log(
        `the retry stopped on a failure that asking again cannot change — ` +
          `saving the setup form retries once it is fixed: ${this.failure ?? 'unknown failure'}`,
      );
    };

    void (async () => {
      let delay = initial;
      if (this.failure !== null && !worthRetrying()) return stopOnStanding();
      while (!stopped) {
        await sleep(delay);
        // Another caller — the setup save — may have finished the phase while
        // this loop slept. The deployment is open then, sessions may hold
        // clones, and one more run here would be maintenance over live work.
        if (stopped || this.failure === null) return;
        // Or it may have FAILED the phase with a rejected token while this
        // loop slept: the standing failure is then one a retry cannot change,
        // and dialing it again is what gets the token rate-limited.
        if (!worthRetrying()) return stopOnStanding();
        try {
          // Every gated worker runs this loop. Whichever comes first runs the
          // phase; one that waited behind a run that finished clean takes
          // that as its answer instead of running it again.
          await this.runAll({ adoptRecent: true });
          log('the remote is reachable again and the knowledge base is maintained — the deployment is open.');
          return;
        } catch (err) {
          // Stopped by either: a failure that is no longer the remote at all
          // (the knowledge base itself is wrong — asking again will not change
          // it), or a remote answer that a retry cannot change (see above).
          if (!bootMaySurvive(err) || !worthRetrying()) return stopOnStanding();
          delay = Math.min(delay * 2, max);
          log(`remote still unreachable; trying again in ${Math.round(delay / 1000)}s`);
        }
      }
    })();

    return {
      stop() {
        stopped = true;
      },
    };
  }

  private async runAllOnce(): Promise<void> {
    // An empty default branch IS the unconfigured model (see `KbContext`).
    if (!this.opts.defaultBranch()) {
      startupLog.info('branch model not configured yet — phase skipped until setup completes.');
      return;
    }
    // A branch model without a repository URL is a PARTIALLY set-up deployment
    // (the two can arrive on different saves, and a restart can land between
    // them). There is nothing to maintain yet, and running anyway would
    // `ls-remote ''` — a boot that fails forever while the setup screen it
    // needs stays unreachable. The setup-completion invocation catches up the
    // moment the URL exists.
    if (this.opts.kbRepoUrl().trim() === '') {
      startupLog.info('KB repository URL not configured yet — phase skipped until setup completes.');
      return;
    }
    const safeBoot = process.env.KB_SAFE_BOOT === '1';
    if (safeBoot) {
      startupLog.warn(
        'KB_SAFE_BOOT=1 — failures will abandon maintenance instead of stopping the boot. ' +
          'Remove the variable once the rescue is done.',
      );
    }

    const phaseStart = Date.now();
    const handles = new Map<string, PhaseBranch>();
    // The repository's objects, read once for every draft this run serves from it
    // (none without the factory: every draft is then checked out, as before).
    const objects = this.opts.storeObjects?.(this.repository.dir) ?? null;
    // ONE safe-boot boundary around the whole phase — remote preparation, the
    // step loop, AND the finalize commits. Rescue mode must be able to reset
    // and boot whichever of them fails; a boundary around the step loop alone
    // would let an ensureRemote or finalize failure stop the very boot
    // KB_SAFE_BOOT exists to allow.
    try {
      // A URL carrying userinfo (`https://user:token@host/…`) is operator
      // error, and fail-closed means THROWING, not skipping: the embedded
      // credential would ride into argv on every git invocation and be
      // visible in process listings. Checked INSIDE the boundary so
      // KB_SAFE_BOOT can still bring the server up over a persisted bad URL
      // — the rescue never invokes git. (The message never quotes the URL.)
      if (/\/\/[^/]*@/.test(this.opts.kbRepoUrl())) {
        throw new Error(
          'The KB repository URL embeds credentials (user:token@host), which would be visible in ' +
            'process listings. Remove them from the URL and configure the token via the setup ' +
            'screen or GITHUB_TOKEN instead.',
        );
      }
      // What a previous run found deleted may have been pushed again since:
      // each run asks afresh.
      this.goneFromRemote.clear();
      this.listedAt = fetchInstant();
      // Before the remote is asked: it needs none, and a server that starts
      // with the remote down must still find its checkouts where it looks.
      // The repository's own folder first: everything after asks it.
      await this.moveRepositoryFolder();
      await this.qualifyCheckoutFolders();
      const heads = await this.ensureRemote();
      // AFTER the remote answered: the configured address is known to be a
      // repository we can reach, so a clone of a different one is stale, not
      // a casualty of a typo in the address.
      await this.reconcileClonesWithConfiguredRepository();
      // Full clones from a release before worktrees become worktrees of the
      // one repository — after the address check, so a clone of another
      // repository is set aside rather than imported.
      await this.convertLegacyClones();
      // A draft has no working copy: what an earlier release left of them is
      // folded into the repository, before anything reads a draft.
      await this.foldInDraftWorkingCopies();
      const ctx = this.buildContext(heads, handles, objects);

      for (const step of this.opts.steps) {
        const started = Date.now();
        const result = await step.run(ctx).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          const raw = `KB startup step "${step.name}" failed: ${msg}`;
          // A git failure inside the step was classified where git's words were
          // still whole; anything else is read here, before the scrub.
          const failure = err instanceof ClassifiedFailure ? err.failure : classifyGitFailure(raw);
          throw new ClassifiedFailure(this.redact(raw), failure, { cause: err });
        });
        const took = `${((Date.now() - started) / 1000).toFixed(1)}s`;
        if (result.outcome === 'stopBoot') {
          // Redacted like every other exit: the message reaches the log.
          const raw = `KB startup step "${step.name}" stopped the boot: ${result.message}`;
          throw new ClassifiedFailure(this.redact(raw), classifyGitFailure(raw));
        }
        if (result.outcome === 'skipped') {
          startupLog.warn(`${step.name}: skipped — ${result.reason} (${took})`);
          for (const h of handles.values()) h.discardBuffer();
          continue;
        }
        // Counted before applying — applyBuffer drains the buffers.
        let changes = 0;
        let branches = 0;
        for (const h of handles.values()) {
          const n = h.pendingOpCount();
          if (n > 0) {
            changes += n;
            branches++;
          }
        }
        const scope =
          changes === 0
            ? 'no changes'
            : `${changes} change${changes === 1 ? '' : 's'} on ${branches} branch${branches === 1 ? '' : 'es'}`;
        if (result.outcome === 'partial') {
          startupLog.warn(`${step.name}: partial — ${result.reason} (${scope}, ${took})`);
        } else {
          // One line per step even when nothing happened: a silent phase and a
          // step that never ran look identical from the boot log otherwise.
          startupLog.info(`${step.name}: ok — ${scope} (${took})`);
        }
        for (const h of handles.values()) await h.applyBuffer();
      }

      for (const h of handles.values()) {
        await this.inCheckout(h.name, () => this.finalize(h));
      }
      // The repository's garbage collection, once per boot, with every
      // branch's work landed and nothing served yet: automatic collection is
      // off on the repository, where a commit in one worktree would collect
      // beside every other worktree's work.
      await this.repository.maintain();
    } catch (err) {
      // Every exit carries a scrubbed message: the port scrubs only what the
      // environment holds, and a token saved on the setup screen is the one
      // this runner alone knows about. The classification rides along, read
      // from text no scrub had touched.
      const msg = this.redact(err instanceof Error ? err.message : String(err));
      if (!safeBoot) {
        // An unreachable remote keeps its own type: it is the one failure a
        // boot survives, and the callers tell it apart by that type.
        if (err instanceof KbRemoteUnreachableError) throw err;
        throw new ClassifiedFailure(msg, failureOf(err), { cause: err });
      }
      startupLog.error('SAFE BOOT: abandoning the phase after a failure — the KB is UNMAINTAINED this run.', {
        detail: msg,
      });
      // Reset only DIRTY handles — ones an apply at least began on (the mark
      // is set before the first op, so a mid-apply failure is covered). A
      // clone a step merely read must NOT be swept: sweeping it would disturb
      // pre-existing state in a surviving working clone that no op ever
      // touched. Each reset targets the handle's recorded pre-phase sha, so
      // even a created-but-unpushed finalize commit is rolled back.
      for (const h of handles.values()) await this.inCheckout(h.name, () => h.resetUncommitted()).catch(() => {});
      return;
    } finally {
      // The drafts served from the repository are read through the steps'
      // disk no more: a later run reads them afresh.
      for (const h of handles.values()) if (h instanceof StoreBranchHandle) h.release();
    }
    // The first repository is maintained. The others are made and given a
    // working copy of their default branch; none of them can fail the run.
    await this.prepareOthersOnce(false);
    startupLog.info(`phase complete (${((Date.now() - phaseStart) / 1000).toFixed(1)}s).`);
  }

  /**
   * Remote preparation — runner machinery, not a step, because every remote
   * failure mode here is the runner's to own: an EMPTY remote gets the full
   * seed commit pushed to every protected branch; missing protected refs are
   * created from the best base. Returns the remote's head names (post-seed).
   */
  private async ensureRemote(): Promise<Set<string>> {
    const url = this.opts.kbRepoUrl();
    // The first question asked of the remote, and the one that answers
    // "can we get there at all". Everything after it — seeding, pushing —
    // fails for reasons of ours; this fails for reasons of the host's.
    let heads: Set<string>;
    try {
      heads = await lsRemoteHeads(this.opts.gitRunner, url, this.repository.key);
      this.remoteContact = { at: Date.now(), ok: true };
    } catch (err) {
      // Git that never ran — no executable, a spawn refused — is a fact about
      // this host, not the remote, and retrying the remote would not change
      // it: that failure stops the boot with its own words. What git itself
      // reported (an exit) or a deadline is the remote's answer, and survivable.
      // The port's error is the classified failure's cause (see `kb-git.ts`).
      const run = err instanceof ClassifiedFailure ? err.cause : err;
      if (run instanceof GitRunError && run.exitCode === undefined && !run.timedOut) throw err;
      this.remoteContact = { at: Date.now(), ok: false };
      throw new KbRemoteUnreachableError(
        `The knowledge-base remote could not be reached: ${this.redact(
          err instanceof Error ? err.message : String(err),
        )}`,
        { cause: err },
      );
    }
    const protectedBranches = this.opts.protectedBranches();
    const defaultBranch = this.opts.defaultBranch();

    if (heads.size === 0) {
      const seededByOther = await withTempDir(async (dir) => {
        // Git's own names from here on: a branch reference names its repository too.
        await git(this.opts.gitRunner, dir, ['init', '-b', gitBranchOf(defaultBranch)]);
        await stampIdentity(this.opts.gitRunner, dir);
        // An empty repository gets its default branch, and no file: a
        // repository holds what its spaces hold.
        await git(this.opts.gitRunner, dir, ['commit', '--allow-empty', '-m', 'Start the repository']);
        for (const b of protectedBranches) {
          if (b !== defaultBranch) await git(this.opts.gitRunner, dir, ['branch', gitBranchOf(b)]);
        }
        await git(this.opts.gitRunner, dir, ['remote', 'add', 'origin', url]);
        try {
          await git(this.opts.gitRunner, dir, ['push', '-u', 'origin', ...protectedBranches.map(gitBranchOf)]);
          return null;
        } catch (err) {
          // Two replicas racing to seed the same empty remote: both saw it
          // empty, one push landed first, the loser's is rejected. ONE re-read
          // decides — if every protected branch now exists, the loser accepts
          // the winner's work; anything less is a real push failure and
          // rethrows. Ref EXISTENCE is deliberately the whole test — content
          // identity is not required, because the steps that follow enforce
          // the required scaffolding on every protected branch regardless of
          // who seeded. A foreign seed is just an "existing remote"
          // discovered late, the same contract as a repo populated before
          // boot.
          const reread = await lsRemoteHeads(this.opts.gitRunner, url, this.repository.key);
          if (protectedBranches.every((b) => reread.has(b))) return reread;
          throw err;
        }
      });
      if (seededByOther) {
        startupLog.info(
          'seed push rejected — another replica seeded the remote first; continuing with its branches.',
        );
        return seededByOther;
      }
      startupLog.info(`seeded empty KB remote with branches: ${protectedBranches.join(', ')}`);
      return new Set(protectedBranches);
    }

    const base = heads.has(defaultBranch)
      ? defaultBranch
      : (protectedBranches.find((b) => heads.has(b)) ?? [...heads].sort()[0]!);
    for (const b of protectedBranches) {
      if (heads.has(b)) continue;
      await withTempDir(async (dir) => {
        await git(this.opts.gitRunner, dir, ['clone', '--depth', '1', '-b', gitBranchOf(base), url, 'seed']);
        await git(this.opts.gitRunner, path.join(dir, 'seed'), ['push', 'origin', `HEAD:refs/heads/${gitBranchOf(b)}`]);
      });
      heads.add(b);
      startupLog.info(`created missing protected branch "${b}" from "${base}"`);
    }
    return heads;
  }

  private buildContext(heads: Set<string>, handles: Map<string, PhaseBranch>, objects: StoreObjects | null): ServerStartContext {
    const protectedSet = new Set(this.opts.protectedBranches());
    const handleFor = (branch: string): PhaseBranch => {
      let h = handles.get(branch);
      if (!h) {
        h = new BranchHandle(
          branch,
          protectedSet.has(branch),
          () => this.ensureClone(branch),
          this.opts.gitRunner,
        );
        handles.set(branch, h);
      }
      return h;
    };
    // A draft is served from the repository (see `startupFs`): a boot reads
    // it there and never checks it out, whatever an earlier release left at
    // its path (a working copy `foldInDraftWorkingCopies` could not push
    // stays there, and is not read). Protected branches keep their
    // checkouts: they are the ones a running server works in.
    const draftFor = async (branch: string): Promise<PhaseBranch> => {
      const known = handles.get(branch);
      if (known) return known;
      const startupFs = this.opts.startupFs;
      if (!startupFs || !objects) return handleFor(branch);
      const h = new StoreBranchHandle(branch, startupFs, () => this.openStoreTree(branch, objects));
      handles.set(branch, h);
      return h;
    };
    return {
      defaultBranch: async () => handleFor(this.opts.defaultBranch()),
      protectedBranches: async () => this.opts.protectedBranches().map(handleFor),
      allBranches: async () => {
        const out: PhaseBranch[] = [];
        for (const branch of [...heads].sort()) out.push(protectedSet.has(branch) ? handleFor(branch) : await draftFor(branch));
        return out;
      },
    };
  }

  /**
   * A draft has no working copy: it is read from the repository, and a write
   * to it is a save the bundler commits. A deployment from before that still
   * has one working copy per draft it ever opened. Each start folds what is
   * left of them into the repository and removes them:
   *  - a file in it that no commit holds is committed, as the platform's;
   *  - a commit the remote does not have is pushed to the draft's branch;
   *  - then the working copy goes. Files git ignores go with it: no commit
   *    would ever have held them.
   * Only a worktree of this repository is touched (a full clone, a broken
   * worktree or anything else at the path is left for the paths that know
   * it). A default branch keeps its working copy; what it holds beyond its
   * commits is committed and pushed the same way. One that cannot be folded in (the
   * remote refused the push, or could not be reached) stays on disk and is
   * tried again at the next start: its draft is read from the repository
   * meanwhile, without what only the working copy holds.
   */
  private async foldInDraftWorkingCopies(): Promise<void> {
    const protectedSet = new Set(this.opts.protectedBranches());
    const entries = await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true }).catch(() => []);
    let removed = 0;
    const kept: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      let branch: string;
      try {
        branch = branchForWorkspaceId(entry.name);
      } catch {
        continue;
      }
      if (repositoryKeyOfBranch(branch) !== this.repository.key) continue;
      const checkout = path.join(this.opts.workspacesRoot, entry.name, this.opts.kbDirName);
      if ((await workingCopyShape(checkout)) !== 'worktree') continue;
      if (protectedSet.has(branch)) {
        // A default branch keeps its working copy. Files an earlier release
        // saved into it and never committed (its commit queue is gone) are
        // committed and pushed here, so the nodes read them from git. Not
        // while the change queue holds an entry for it: the runner is then
        // in the middle of writing that entry's files, and commits them itself.
        try {
          if (!(await this.opts.changesWaitFor?.(entry.name))) await this.foldIn(branch, checkout);
        } catch (err) {
          startupLog.warn(
            `what the working copy of "${gitBranchOf(branch)}" holds beyond its commits could not be committed and pushed; the next start tries again: ` +
              this.redact(err instanceof Error ? err.message : String(err)),
          );
        }
        continue;
      }
      try {
        await this.foldIn(branch, checkout);
        await this.repository.removeWorktree(checkout, branch);
        this.opts.onDraftWorkingCopyRemoved?.(entry.name);
        removed++;
        // The workspace's folder too, when the checkout was all it held: one
        // that still holds staged files (its `tmp/`) keeps them, and itself.
        // The tmp sweeper leaves `tmp/` (and its owners' folders) in place
        // when it empties them, so empty folders under it go first.
        const workspaceDir = path.join(this.opts.workspacesRoot, entry.name);
        // The one empty-folder sweep (`removeEmptyDirs`: never through a link, never into `.git`). One
        // that cannot finish keeps the folder: the checkout is already gone, and the start goes on.
        await removeEmptyDirs(path.join(workspaceDir, WORKSPACE_TMP_DIR)).catch(() => undefined);
        await fs.rmdir(workspaceDir).catch(() => undefined);
      } catch (err) {
        kept.push(`${gitBranchOf(branch)} (${this.redact(err instanceof Error ? err.message : String(err))})`);
      }
    }
    if (removed > 0) startupLog.info(`folded ${removed} draft working cop${removed === 1 ? 'y' : 'ies'} into the repository; a draft is read from the repository.`);
    if (kept.length > 0) {
      startupLog.warn(
        `${kept.length} draft working cop${kept.length === 1 ? 'y' : 'ies'} could not be folded into the repository and will be tried again at the next start. ` +
          `Until then the draft is read without what only its working copy holds: ${kept.join('; ')}`,
      );
    }
  }

  /** Everything the working copy of `branch` holds and the remote does not, on the remote; throws when it cannot get there. */
  private async foldIn(branch: string, checkout: string): Promise<void> {
    const runner = this.opts.gitRunner;
    const name = gitBranchOf(branch);
    if ((await git(runner, checkout, ['status', '--porcelain=v1', '--untracked-files=all'])).trim() !== '') {
      const env = {
        GIT_AUTHOR_NAME: BOT_NAME,
        GIT_AUTHOR_EMAIL: BOT_EMAIL,
        GIT_COMMITTER_NAME: BOT_NAME,
        GIT_COMMITTER_EMAIL: BOT_EMAIL,
      };
      await git(runner, checkout, ['add', '-A'], { env });
      await git(runner, checkout, ['commit', '-m', 'Keep the changes saved before the upgrade'], { env });
    }
    const local = (await git(runner, checkout, ['rev-parse', 'HEAD'])).trim();
    // Pushed only when the working copy holds a commit no branch of the host
    // has. One that holds nothing of its own is not pushed: a draft merged
    // and then deleted on the host would come back.
    const onRemote =
      (await git(runner, checkout, ['for-each-ref', '--count=1', '--contains', local, 'refs/remotes/origin'])).trim() !== '';
    if (!onRemote) await git(runner, checkout, ['push', 'origin', `${local}:refs/heads/${name}`]);
  }

  /**
   * A draft as the repository holds it, at its remote-tracking tip after the
   * phase's one fetch: what the draft's checkout would have been made at. A
   * draft deleted on the remote since it was listed has no tip, and is served
   * empty, its changes never committed (as a checkout of one is left alone).
   */
  private async openStoreTree(branch: string, objects: StoreObjects): Promise<StoreTree> {
    const repoDir = this.repository.dir;
    const root = path.join(this.opts.workspacesRoot, STORE_ROOT_NAME, workspaceIdForBranch(branch), this.opts.kbDirName);
    if (!(await this.repository.fetch(this.fetchWindow()))) {
      const raw = `git fetch origin failed: ${String(this.repository.lastFetchFailure() ?? 'unknown failure')}`;
      throw new ClassifiedFailure(this.redact(raw), classifyGitFailure(raw));
    }
    if (!(await this.hasRemoteBranch(repoDir, branch))) {
      this.goneFromRemote.add(branch);
      startupLog.warn(`branch "${branch}" was deleted on the remote during this start: nothing is changed on it`);
      return new StoreTree(root, null, null, objects);
    }
    this.goneFromRemote.delete(branch);
    const [commit, tree] = (
      await git(this.opts.gitRunner, repoDir, ['rev-parse', `refs/remotes/origin/${branch}^{commit}`, `refs/remotes/origin/${branch}^{tree}`])
    )
      .trim()
      .split('\n')
      .map((line) => line.trim());
    return new StoreTree(root, commit!, tree!, objects);
  }

  /**
   * Bring every working copy on disk into line with the configured
   * repository, WITHOUT DELETING ANYTHING.
   *
   * A clone fetches and pushes through the address stored in its own
   * `remote.origin.url`, which nothing updates when the configured address
   * changes. After an operator replaced the repository (2026-09-28: the old
   * one deleted, a new one saved on the setup screen) every surviving clone
   * kept asking the old address: Save and Retry failed, and the restart
   * stopped the boot on `repository … not found`, taking the setup screen
   * with it.
   *
   * A clone whose address differs from the configured one is one of two
   * things, and the histories say which:
   *
   *  - THE SAME REPOSITORY AT A NEW ADDRESS — moved, renamed, mirrored. The
   *    one change the setup screen tells an admin to make ("only change this
   *    if the same repository was moved or renamed"). Its history is on the
   *    configured remote, so the clone is pointed at the new address and
   *    kept, unpushed commits included: they are pushed where they belonged
   *    all along.
   *  - ANOTHER REPOSITORY. Re-pointing it would push one repository's
   *    commits into the other, so it cannot stay where the workspace service
   *    would adopt it. It is MOVED to {@link KbStartupRunnerOptions.setAsideRoot}
   *    and the log says where. Never removed: when the old repository is gone
   *    — as it was that day — these clones are the last copy of the
   *    knowledge base that exists, and the unpushed work in them exists
   *    nowhere else at all.
   *
   * Every clone under the workspaces root, not only the branches this phase
   * touches: the workspace service adopts whatever it finds there. A clone
   * whose address cannot be read is left where it is — "could not tell" is
   * no reason to move someone's work. One that cannot be set aside stops the
   * boot with the reason: leaving it would fail the boot a step later with
   * git's words about a repository nobody configured.
   */
  private async reconcileClonesWithConfiguredRepository(): Promise<void> {
    const configured = this.opts.kbRepoUrl();
    // One folder per run, so what was set aside together stays together.
    const stamp = setAsideStamp();
    const setAsideRoot = setAsideRootFor(this.opts.workspacesRoot, this.opts.setAsideRoot);
    // The repository first: its address is every worktree's. Even with no
    // workspaces root — the repository lives outside it, and a worktree added
    // later would fetch from whatever address it holds.
    //
    // The root is read BEFORE anything moves, and only an absent root counts
    // as "no workspaces": one that cannot be read (a permission or I/O error)
    // stops the phase, rather than letting the repository move without the
    // worktrees it could not see.
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      entries = []; // no workspaces yet
    }
    await this.reconcileRepositoryWithConfigured(configured, path.join(setAsideRoot, stamp));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const repoDir = path.join(this.opts.workspacesRoot, entry.name, this.opts.kbDirName);
      // A full clone only: a worktree reads the repository's address, and went
      // (or stayed) with it above.
      const hasGit = await fs.stat(path.join(repoDir, '.git')).then((s) => s.isDirectory(), () => false);
      if (!hasGit) continue;
      let origin: string;
      try {
        origin = (await git(this.opts.gitRunner, repoDir, ['config', '--get', 'remote.origin.url'])).trim();
      } catch {
        continue;
      }
      if (origin === '' || sameRepository(origin, configured)) continue;
      // The normalized form carries no userinfo, and the scrub covers the rest.
      const was = this.redact(normalizeRepositoryAddress(origin));
      if (await this.sharesHistoryWithConfigured(repoDir, configured)) {
        await git(this.opts.gitRunner, repoDir, ['remote', 'set-url', 'origin', configured]);
        startupLog.warn(
          `working copy "${entry.name}" was cloned from ${was}, whose history the configured repository holds: ` +
            'the same repository at a new address. Pointed at the configured address and kept, unpushed work included.',
        );
        continue;
      }
      const kept = path.join(setAsideRoot, stamp, entry.name);
      // First, and allowed to stop the phase: see `beforeCloneSetAside`. The
      // directory name IS the workspace id (`workspaceIdForBranch`).
      await this.opts.beforeCloneSetAside?.(entry.name);
      await setAsideClone(repoDir, kept);
      startupLog.warn(
        `working copy "${entry.name}" is a clone of another repository (${was}). Set aside at ${kept}; nothing was ` +
          'deleted, and it will be cloned fresh from the configured one. Work that was never pushed is in that ' +
          'folder: `git log` there shows it, and `git push <address> <branch>` from there sends it to a repository.',
      );
      // Setting it aside already removed it from the workspaces root, so the
      // cached handle the workspace service holds for it now points at
      // nothing.
      await this.announceDiscarded(entry.name);
    }
  }
  /**
   * The repository's half of {@link reconcileClonesWithConfiguredRepository}.
   * The address is the repository's, shared by every worktree, so it is
   * decided once: the same repository at a new address is re-pointed and
   * kept; another repository is set aside TOGETHER WITH EVERY WORKTREE OF IT,
   * into `dest` — a worktree's commits live in the repository, so neither is
   * of use without the other. Nothing is deleted.
   */
  private async reconcileRepositoryWithConfigured(configured: string, dest: string): Promise<void> {
    // Read and probed as itself (reads, and a probe fetch into a throwaway
    // ref, which git locks); the one write, the re-pointing, is made by
    // `setOriginUrl` as the repository's administrator. The phase runs before
    // anything is served, so nothing opens a branch between the two.
    const verdict = await (
      async (): Promise<{ was: string } | 'keep' | 'repointed'> => {
        const origin = await this.repository.originUrl();
        if (origin === null || sameRepository(origin, configured)) return 'keep';
        const was = this.redact(normalizeRepositoryAddress(origin));
        // Any commit of ours will do: a common ancestor of one is a common
        // ancestor of the repository's history.
        const ours = (
          await git(this.opts.gitRunner, this.repository.dir, [
            'for-each-ref', '--count=1', '--format=%(objectname)', 'refs/heads', 'refs/remotes/origin',
          ]).catch(() => '')
        ).trim();
        if (ours !== '' && (await this.sharesHistoryWithConfigured(this.repository.dir, configured, ours))) {
          await this.repository.setOriginUrl(configured);
          startupLog.warn(
            `the knowledge-base repository was fetched from ${was}, whose history the configured repository ` +
              'holds: the same repository at a new address. Pointed at the configured address and kept, with ' +
              'every worktree and their unpushed work.',
          );
          return 'repointed';
        }
        return { was };
      }
    )();
    if (typeof verdict === 'string') return;
    const { was } = verdict;
    // Every worktree's work leaves first, and may stop the phase: see
    // `beforeCloneSetAside`.
    const worktreeIds: string[] = [];
    for (const entry of await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.opts.workspacesRoot, entry.name, this.opts.kbDirName);
      if (await fs.stat(path.join(dir, '.git')).then((s) => s.isFile(), () => false)) worktreeIds.push(entry.name);
    }
    for (const id of worktreeIds) await this.opts.beforeCloneSetAside?.(id);
    const moved = await setAsideRepository(this.repository, this.opts.workspacesRoot, this.opts.kbDirName, dest);
    startupLog.warn(
      `the knowledge-base repository is of another repository (${was}). It and its ${moved.length} worktree(s) were ` +
        `set aside together at ${dest}; nothing was deleted, and a fresh repository is made from the configured ` +
        'one. Work that was never pushed is in that folder: `git log` in a worktree there shows it.',
    );
    for (const id of moved) await this.announceDiscarded(id);
  }

  /**
   * Convert every full clone under the workspaces root — what a release before
   * worktrees left there — into a worktree of the one repository, ONE AT A
   * TIME, without losing a commit:
   *
   *  1. the clone's branch tip is imported into the repository as the branch's
   *     local ref (`git fetch <clone> +refs/heads/<b>:refs/heads/<b>`), so
   *     commits the remote lacks are in the repository before anything moves,
   *     and with it every stash entry and other local ref the clone holds,
   *     under `refs/kb-converted/<workspace id>/`;
   *  2. the clone is moved aside, beside where it was (one rename);
   *  3. the worktree is added at the imported tip, and checked to be there;
   *  4. the files git ignores in the clone, in no commit, are copied into it;
   *  5. the clone is renamed `.<kb>.converted`: the one step that says the
   *     copy is complete, taken before the worktree is used, so a clone left
   *     behind after it is never copied from again (it would overwrite edits
   *     made since); a rename that fails undoes the conversion;
   *  6. only then is the clone removed. A removal that fails leaves the
   *     `.converted` folder, which the next boot removes and nothing reads.
   *
   * A clone that cannot be converted — unreadable objects, uncommitted changes
   * that are not anybody's to discard, a branch it is not on — is put back
   * where it was and keeps working as a clone; the branch is logged, and the
   * next boot tries again. One clone never stops the phase.
   *
   * A conversion a crash cut short is finished or undone first: the moved
   * clone's ignored files are copied and it is removed when its worktree is
   * in place (its tip was imported before it moved, and the worktree was not
   * used yet: the rename of step 5 comes first), and put back when it is not.
   */
  /**
   * The repository's folder follows the rule every repository's does
   * (`repositoryDirOf`): a folder still where a release before that kept it
   * is moved, and each checkout that names the old place is told the new one
   * (`git worktree repair`).
   *
   * Safe to run again, and after a crash between the two halves: the move is
   * made only while the old folder is there and the new one is not, and the
   * repair is asked for every checkout that still names the old place,
   * whichever start moved the folder. With both folders there nothing is
   * touched: said in the log, for a person to look at.
   */
  private async moveRepositoryFolder(): Promise<void> {
    const from = this.opts.formerRepositoryDir;
    const to = this.repository.dir;
    if (!from || path.resolve(from) === path.resolve(to)) return;
    const there = (dir: string): Promise<boolean> => fs.stat(dir).then(() => true, () => false);
    if (await there(from)) {
      if (await there(to)) {
        startupLog.warn(`the repository folder "${from}" was not moved: "${to}" is already there.`);
        return;
      }
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
      // The folder it was alone in, when it is empty now.
      await fs.rmdir(path.dirname(from)).catch(() => undefined);
      startupLog.info(`moved the repository folder to "${to}".`);
    }
    if (!(await there(to))) return;
    const inOldPlace = (dir: string): boolean => {
      const rel = path.relative(path.resolve(from), dir);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const checkouts: string[] = [];
    for (const entry of await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const checkout = path.join(this.opts.workspacesRoot, entry.name, this.opts.kbDirName);
      const named = await readGitfile(path.join(checkout, '.git')).catch(() => null);
      if (named !== null && inOldPlace(named)) checkouts.push(checkout);
    }
    if (checkouts.length === 0) return;
    await git(this.opts.gitRunner, to, ['worktree', 'repair', ...checkouts]);
    startupLog.info(`told ${checkouts.length} checkout(s) where the repository is now.`);
  }

  /**
   * The disk half of migration `0028_spaces_and_nodes`: a checkout
   * folder is named by its workspace id, and an id written before every
   * branch named its repository has no `~<key>~` in front. Each such folder
   * is renamed to the id it has now, and the repository is told where its
   * worktrees went (`git worktree repair`).
   *
   * Safe to run again: a folder already renamed is not looked at, and the
   * repair is asked for every checkout of this repository at each start that
   * renamed one. A folder whose new name is taken stays, named in the log.
   */
  private async qualifyCheckoutFolders(): Promise<void> {
    const entries = await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true }).catch(() => []);
    const prefix = branchRefFor(this.repository.key, '');
    let renamed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('~')) continue;
      // Only a folder named as a workspace id of a branch: anything else is not ours.
      const branch = branchForWorkspaceId(entry.name);
      try {
        if (workspaceIdForBranch(branch) !== entry.name) continue;
        assertValidBranchName(branch);
      } catch {
        continue;
      }
      const from = path.join(this.opts.workspacesRoot, entry.name);
      const to = path.join(this.opts.workspacesRoot, `${prefix}${entry.name}`);
      if (await fs.stat(to).then(() => true, () => false)) {
        startupLog.warn(`the checkout folder "${entry.name}" was not renamed: "${prefix}${entry.name}" is already there.`);
        continue;
      }
      await fs.rename(from, to);
      renamed += 1;
    }
    if (renamed === 0) return;
    const checkouts: string[] = [];
    for (const entry of await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      const checkout = path.join(this.opts.workspacesRoot, entry.name, this.opts.kbDirName);
      if ((await workingCopyShape(checkout).catch(() => 'none')) === 'worktree') checkouts.push(checkout);
    }
    if (checkouts.length > 0) await git(this.opts.gitRunner, this.repository.dir, ['worktree', 'repair', ...checkouts]);
    startupLog.info(`renamed ${renamed} checkout folder(s) to name their repository.`);
  }

  private async convertLegacyClones(): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(this.opts.workspacesRoot, { withFileTypes: true });
    } catch {
      return;
    }
    let converted = 0;
    const kept: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const workspaceDir = path.join(this.opts.workspacesRoot, entry.name);
      const repoDir = path.join(workspaceDir, this.opts.kbDirName);
      const aside = path.join(workspaceDir, `.${this.opts.kbDirName}.converting`);
      const convertedClone = path.join(workspaceDir, `.${this.opts.kbDirName}.converted`);
      await this.removeConvertedClone(branchForWorkspaceId(entry.name), convertedClone);
      try {
        await this.finishInterruptedConversion(repoDir, aside, convertedClone);
      } catch (err) {
        // Both folders stay as they are; the next start looks again.
        kept.push(branchForWorkspaceId(entry.name));
        startupLog.warn(
          `an interrupted conversion of the "${branchForWorkspaceId(entry.name)}" working copy could not be finished (` +
            `${this.redact(err instanceof Error ? err.message : String(err))}). The moved clone is kept as it is, and the next start tries again.`,
        );
        continue;
      }
      const branch = branchForWorkspaceId(entry.name);
      let shape: WorkingCopyShape;
      try {
        shape = await workingCopyShape(repoDir);
      } catch (err) {
        // A `.git` that could not be read has shown nothing: left as it is,
        // named, and looked at again by the next start.
        kept.push(branch);
        startupLog.warn(
          `the "${branch}" working copy could not be inspected for conversion (` +
            `${this.redact(err instanceof Error ? err.message : String(err))}). It is left as it is, and the next start tries again.`,
        );
        continue;
      }
      if (shape !== 'clone') continue;
      try {
        if (workspaceIdForBranch(branch) !== entry.name) continue;
        assertValidBranchName(branch);
      } catch {
        continue;
      }
      // A clone with no commit on its branch is an unfinished one, which the
      // branch's own pass sets aside: there is no tip to import.
      const tip = await git(this.opts.gitRunner, repoDir, [
        'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`,
      ]).catch(() => 'unreadable');
      if (tip.trim() === '') continue;
      try {
        await this.convertOneClone(branch, repoDir, aside, convertedClone);
        converted++;
      } catch (err) {
        kept.push(branch);
        startupLog.warn(
          `the "${branch}" working copy is still a full clone: it could not be converted to a worktree (` +
            `${this.redact(err instanceof Error ? err.message : String(err))}). It keeps working as a clone, ` +
            'nothing in it was changed, and the next start tries again.',
        );
      }
    }
    if (converted > 0 || kept.length > 0) {
      startupLog.info(
        `converted ${converted} full clone(s) to worktrees of the knowledge-base repository` +
          (kept.length > 0 ? `; ${kept.length} left as they are, to be tried again at the next start (${kept.join(', ')})` : '') +
          '.',
      );
    }
  }

  private async convertOneClone(branch: string, repoDir: string, aside: string, converted: string): Promise<void> {
    const onBranch = (await git(this.opts.gitRunner, repoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim();
    // Git answers its own name for the branch.
    if (onBranch !== gitBranchOf(branch)) throw new Error(`it is on "${onBranch}", not on its own branch`);
    // Uncommitted work is in the working tree, not in a commit the import can
    // carry; the clone keeps it, and is converted once it is committed.
    const dirty = (await git(this.opts.gitRunner, repoDir, ['status', '--porcelain=v1'])).trim();
    if (dirty !== '') throw new Error('it has uncommitted changes');
    const tip = await this.repository.importBranch(repoDir, branch);
    await this.importLocalRefs(repoDir, branch);
    await fs.rename(repoDir, aside);
    try {
      await this.repository.addWorktree(branch, repoDir, { allowLocalOnly: true, keepLocalTip: true });
      const head = (await git(this.opts.gitRunner, repoDir, ['rev-parse', 'HEAD'])).trim();
      if (head !== tip) throw new Error(`the worktree came up at ${head}, not at the clone's tip ${tip}`);
      await this.copyIgnoredFiles(aside, repoDir);
      await fs.rename(aside, converted);
    } catch (err) {
      await this.undoConversion(repoDir, aside);
      throw err;
    }
    await this.removeConvertedClone(branch, converted);
  }

  /**
   * The clone's stash and its other local refs, into the repository before
   * the clone goes (see `KbRepository.importLocalRefs`), and said where.
   */
  private async importLocalRefs(cloneDir: string, branch: string): Promise<void> {
    const kept = await this.repository.importLocalRefs(cloneDir, branch, workspaceIdForBranch(branch));
    if (kept.length === 0) return;
    startupLog.info(
      `the "${branch}" clone's stash and other local refs are kept in the knowledge-base repository (${kept.length}): ` +
        `${kept.join(', ')}. \`git log <ref>\` in its worktree shows each.`,
    );
  }

  /** Undone: the worktree goes, the clone comes back exactly as it was. */
  private async undoConversion(repoDir: string, aside: string): Promise<void> {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => undefined);
    await this.repository.prune().catch(() => undefined);
    await fs.rename(aside, repoDir);
  }

  /**
   * Remove a converted clone: its commits and ignored files are in the
   * worktree already. One that cannot be removed is said and left; the next
   * boot tries again, and nothing ever copies from it.
   */
  private async removeConvertedClone(branch: string, converted: string): Promise<void> {
    await fs.rm(converted, { recursive: true, force: true }).catch((err: unknown) => {
      startupLog.warn(
        `the converted clone of "${branch}" could not be removed (` +
          `${this.redact(err instanceof Error ? err.message : String(err))}). Nothing reads it; the next start tries again.`,
      );
    });
  }

  /**
   * Copy the files git ignores in the clone at `from` into the worktree at
   * `to`: they are in no commit the import carried, yet they are the
   * clone's. Copied, not moved, so an undo puts the clone back whole; and
   * over whatever is there, so a copy a crash cut short (a partial file) is
   * made whole again before the clone goes.
   */
  private async copyIgnoredFiles(from: string, to: string): Promise<void> {
    const ignored = (
      await git(this.opts.gitRunner, from, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
    )
      .split('\0')
      .map((rel) => rel.replace(/\/$/, ''))
      .filter(Boolean);
    for (const rel of ignored) {
      await fs.mkdir(path.dirname(path.join(to, rel)), { recursive: true });
      await fs.cp(path.join(from, rel), path.join(to, rel), { recursive: true, force: true, verbatimSymlinks: true });
    }
  }

  /** See {@link convertLegacyClones}: a conversion a crash cut short. */
  private async finishInterruptedConversion(repoDir: string, aside: string, converted: string): Promise<void> {
    if (!(await fs.access(aside).then(() => true, () => false))) return;
    // Only a checkout shown to be no worktree is removed: a link that could
    // not be read has shown nothing, and the error leaves both folders alone.
    if ((await workingCopyShape(repoDir)) === 'worktree') {
      // Not used since it was added: the clone is still `.converting`, so
      // the copy is finished (over a partial one) as the conversion would
      // have, and undone when it cannot be.
      try {
        // Imported before the clone moved; again, in case that was by a
        // release that imported its branch only.
        await this.importLocalRefs(aside, branchForWorkspaceId(path.basename(path.dirname(repoDir))));
        await this.copyIgnoredFiles(aside, repoDir);
        await fs.rename(aside, converted);
      } catch (err) {
        await this.undoConversion(repoDir, aside);
        throw err;
      }
      await this.removeConvertedClone(branchForWorkspaceId(path.basename(path.dirname(repoDir))), converted);
      return;
    }
    await fs.rm(repoDir, { recursive: true, force: true });
    await this.repository.prune().catch(() => undefined);
    await fs.rename(aside, repoDir);
  }


  /**
   * Whether the configured repository holds history this clone has too —
   * asked of git, not guessed from the two addresses. The configured
   * remote's branches are fetched under a namespace of their own and the
   * clone's HEAD is tested for a common ancestor with any of them.
   *
   * "Could not tell" answers false: a fetch that fails, a clone with no
   * commit to compare. False sets the clone aside, which loses nothing, where
   * a wrong true would push a stranger's commits into the configured
   * repository.
   */
  private async sharesHistoryWithConfigured(repoDir: string, configured: string, ours = 'HEAD'): Promise<boolean> {
    const probe = 'refs/hexis-probe';
    let theirs: string[] = [];
    try {
      await git(this.opts.gitRunner, repoDir, ['fetch', '--no-tags', '--quiet', configured, `+refs/heads/*:${probe}/*`]);
      theirs = (await git(this.opts.gitRunner, repoDir, ['for-each-ref', '--format=%(refname)', `${probe}/`]))
        .split('\n')
        .map((ref) => ref.trim())
        .filter(Boolean);
      if (theirs.length === 0) return false;
      // One question for all of them: a common ancestor of HEAD and ANY of
      // their branches is a common ancestor of HEAD and their merge. Capped,
      // so a remote with thousands of branches cannot outgrow a command line.
      await git(this.opts.gitRunner, repoDir, ['merge-base', ours, ...theirs.slice(0, 200)]);
      return true;
    } catch {
      return false;
    } finally {
      // The probe leaves nothing behind in a clone that stays in use.
      for (const ref of theirs) {
        await git(this.opts.gitRunner, repoDir, ['update-ref', '-d', ref]).catch(() => undefined);
      }
    }
  }

  /**
   * Move a working copy out of the workspaces root, whole. A rename where
   * the two folders share a volume; a copy and then a removal where they do
   * not (the backups root is a volume of its own in the shipped compose
   * files), with the original removed only once the copy is complete.
   */

  /**
   * The branch's working copy at the runtime layout
   * (`<workspacesRoot>/<id>/<kbDirName>`), so the workspace service finds it
   * on disk afterwards. A surviving clone is fast-forwarded to origin when
   * that is a pure fast-forward; a clone that is AHEAD (a crash before push
   * left committed work) is left alone — maintenance lands on top and the
   * push either carries both or rejects and rolls back, and the pending-
   * commit recovery owns that work, not this phase.
   */
  private async ensureClone(branch: string): Promise<string> {
    try {
      return await this.cloneOrUpdate(branch);
    } catch (err) {
      // One branch's working copy is what failed, and every boot visits all
      // of them: said here, so the log names the one to look at. The kind of
      // failure git's words were read as is kept, since the setup screen and
      // the degraded start decide by it.
      // The setup screen shows this sentence: the branch by its git name.
      const message = `the working copy of branch "${gitBranchOf(branch)}" could not be prepared: ${err instanceof Error ? err.message : String(err)}`;
      throw new ClassifiedFailure(message, failureOf(err), { cause: err });
    }
  }

  /**
   * Decided from what is at the path NOW, and decided again after anything
   * that waited. This phase is not the only thing that touches a working
   * copy: on a running server a branch being opened clones into the same
   * path, and on a redeploy two processes share the volume for a few seconds.
   * So nothing here acts on an answer it read before a wait. Each pass reads
   * the path once and does one thing about it; a pass that found the path
   * changed under it does nothing and lets the next one read it again.
   */
  private async cloneOrUpdate(branch: string): Promise<string> {
    const workspaceDir = path.join(this.opts.workspacesRoot, workspaceIdForBranch(branch));
    const repoDir = path.join(workspaceDir, this.opts.kbDirName);
    for (let pass = 1; ; pass++) {
      // A worktree whose link to the repository is broken has a `.git` and is
      // no working copy: it is set aside as an unfinished clone is, below.
      // Read under the checkout's lock the update takes, so the update acts
      // on what is there after the wait for it.
      const read = await this.inCheckout(branch, async (): Promise<{ updated: string } | { shape: WorkingCopyShape }> => {
        const shape = await workingCopyShape(repoDir);
        if ((shape === 'worktree' || shape === 'clone') && (await this.hasCommit(repoDir))) {
          return { updated: await this.updateClone(branch, repoDir, shape === 'worktree') };
        }
        return { shape };
      });
      if ('updated' in read) return read.updated;
      const hasGit = read.shape !== 'none';
      if (pass > PASSES_OVER_ONE_WORKING_COPY) {
        throw new Error('it kept changing while this start was preparing it; something else is working on it');
      }
      if (hasGit) {
        await this.setAsideUnfinishedClone(workspaceIdForBranch(branch), repoDir);
        continue;
      }
      try {
        return await this.cloneFresh(branch, workspaceDir, repoDir);
      } catch (err) {
        // Git refuses to clone into a folder that already holds something,
        // and writes nothing when it does. If that is what happened, somebody
        // else put a clone here between the look above and this one: theirs
        // is read on the next pass. Any other failure is this clone's own.
        if (!refusedAnOccupiedFolder(err)) throw err;
      }
    }
  }

  /**
   * A `.git` WITH NO COMMIT IS NOT A CLONE. It is what a clone leaves when it
   * is cut short (the process stopped, the disk filled), and it is found
   * again on every start: nothing can fast-forward a branch that has no
   * commit, so the boot failed on it for good, and one such folder kept the
   * whole deployment from starting.
   *
   * It holds no commit, so no committed work of anyone's. It may still hold
   * files somebody put there, so it is MOVED, never deleted, to where every
   * other set-aside working copy goes. The caller clones again.
   *
   * It is also exactly what a clone that is STILL RUNNING looks like: git
   * makes `.git` first and a commit appears only at the end. So it is left
   * alone until nothing has been written to it for a while, and read once
   * more after every wait. Returns having moved it, or having found nothing
   * of the kind left to move.
   */
  private async setAsideUnfinishedClone(id: string, repoDir: string): Promise<void> {
    if (!(await this.waitUntilNothingWritesTo(repoDir))) return;
    await this.opts.beforeCloneSetAside?.(id);
    // The hook above may have waited. What is here now decides.
    if (!(await this.isUnfinishedClone(repoDir))) return;
    const kept = path.join(setAsideRootFor(this.opts.workspacesRoot, this.opts.setAsideRoot), setAsideStamp(), id);
    try {
      await setAsideClone(repoDir, kept);
    } catch (err) {
      // Taken away by somebody else in the instant since it was read: there
      // is nothing left to move, which is not a reason to stop the start.
      // Only a move this call made is logged and announced.
      if (await fs.access(repoDir).then(() => true, () => false)) throw err;
      await fs.rmdir(path.dirname(kept)).catch(() => undefined);
      return;
    }
    startupLog.warn(
      `working copy "${id}" has a git folder and no commit: a clone that was never finished. ` +
        `Set aside at ${kept}; nothing was deleted, and it is cloned again now.`,
    );
    await this.announceDiscarded(id);
  }

  private async isUnfinishedClone(repoDir: string): Promise<boolean> {
    const shape = await workingCopyShape(repoDir);
    if (shape === 'broken') return true;
    return shape !== 'none' && !(await this.hasCommit(repoDir));
  }

  /**
   * Wait until nothing under the unfinished clone's `.git` has been written
   * for {@link KbStartupRunnerOptions.unfinishedCloneQuietMs}. True when it is
   * then still an unfinished clone; false when it finished or went away
   * meanwhile, so there is nothing to set aside.
   *
   * A running clone that has written nothing for that long (a remote still
   * counting objects on a very large repository) is not told apart from an
   * abandoned one. Bounded by the longest a clone may run plus the quiet
   * time: past that, whatever is writing is not a clone.
   */
  private async waitUntilNothingWritesTo(repoDir: string): Promise<boolean> {
    const quietMs = this.opts.unfinishedCloneQuietMs ?? UNFINISHED_CLONE_QUIET_MS;
    const giveUpAt = Date.now() + Math.max(this.opts.gitRunner.defaultTimeoutMs, LONGEST_CLONE_MS) + quietMs;
    for (;;) {
      if (!(await this.isUnfinishedClone(repoDir))) return false;
      // A clone writes under its `.git` folder; a worktree being added
      // writes its checkout, its `.git` being a file.
      const dotGit = path.join(repoDir, '.git');
      const watched = (await fs.stat(dotGit).then((s) => s.isDirectory(), () => false)) ? dotGit : repoDir;
      const lastWrite = await newestChangeUnder(watched);
      const quietFor = Date.now() - lastWrite;
      if (quietFor >= quietMs) return true;
      if (Date.now() > giveUpAt) throw new Error('an unfinished clone at its path is still being written to');
      await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(quietMs - quietFor, 25), 1_000)));
    }
  }

  /**
   * Tell the rest of the process a working copy was set aside. The listener
   * releases, a second time, the work queued against the copy that went;
   * skipped, those rows would be committed into the clone that replaces it.
   * So it is tried twice before the failure is only logged. Never throws
   * into the phase: a listener that fails must not stop a boot.
   */
  private async announceDiscarded(id: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.opts.onCloneDiscarded?.(id);
        return;
      } catch (err) {
        if (attempt < 2) continue;
        startupLog.warn(`could not finish setting the working copy "${id}" aside:`, {
          detail: this.redact(err instanceof Error ? err.message : String(err)),
        });
        return;
      }
    }
  }

  private async cloneFresh(branch: string, workspaceDir: string, repoDir: string): Promise<string> {
    await fs.mkdir(workspaceDir, { recursive: true });
    // Only what cannot be a working copy is cleared out of the way: a folder
    // that gained a `.git` since the caller looked is somebody's, and git
    // refuses it below rather than this removing it.
    if (!(await fs.access(path.join(repoDir, '.git')).then(() => true, () => false))) {
      await fs.rm(repoDir, { recursive: true, force: true });
    }
    // A worktree of the one repository, which is made (and fetched) by the
    // first branch that needs it: no history is copied per branch. The
    // repository carries the identity, the long-paths setting and the
    // credential helper for every worktree.
    // The phase opens every branch: the repository's one fetch in the window
    // brought them all, so each add reads it instead of asking the remote
    // for its branch again. A fetch that failed leaves the add to ask.
    const repository = this.repositoryOf(branch);
    await repository.fetch(this.fetchWindow());
    await repository.addWorktree(branch, repoDir, { fetchedSince: this.fetchedSince() });
    try {
      this.opts.onCloneCreated?.(workspaceIdForBranch(branch));
    } catch (err) {
      startupLog.warn(`could not announce the fresh working copy for "${branch}":`, {
        detail: this.redact(err instanceof Error ? err.message : String(err)),
      });
    }
    return repoDir;
  }

  /**
   * The earliest a fetch of the repository may have started and still count
   * for this run: never before its listing, never older than the window. An
   * instant, so the repository compares it when it gets the reservation and
   * time spent waiting for it does not age the fetch out.
   */
  private fetchedSince(): number {
    return Math.max(this.listedAt, Date.now() - STARTUP_FETCH_WINDOW_MS);
  }

  private fetchWindow(): FetchOptions {
    return { maxAgeMs: STARTUP_FETCH_WINDOW_MS, fetchedSince: this.fetchedSince() };
  }

  /** `fn` holding the checkout lock of `branch` (see `checkouts`), as one reservation. */
  private inCheckout<T>(branch: string, fn: () => Promise<T>): Promise<T> {
    return this.opts.checkouts ? this.opts.checkouts.run(workspaceIdForBranch(branch), fn) : fn();
  }

  private async updateClone(branch: string, repoDir: string, worktree = false): Promise<string> {
    if (worktree) {
      // ONE fetch for every worktree the phase visits, within the window: the
      // repository's. The phase is fail-closed, so a failed fetch stops it
      // with git's words, as the clone's own fetch did.
      const repository = this.repositoryOf(branch);
      if (!(await repository.fetch(this.fetchWindow()))) {
        const raw = `git fetch origin failed: ${String(repository.lastFetchFailure() ?? 'unknown failure')}`;
        throw new ClassifiedFailure(this.redact(raw), classifyGitFailure(raw));
      }
      // The branch was listed before the fetch and deleted on the remote
      // since: nothing to move the worktree to. Its commits stay where they
      // are, reachable from its branch, as any other branch's do.
      if (!(await this.hasRemoteBranch(repoDir, branch))) {
        this.goneFromRemote.add(branch);
        startupLog.warn(`branch "${branch}" was deleted on the remote during this start: its working copy is left as it is`);
        return repoDir;
      }
      this.goneFromRemote.delete(branch);
    } else {
      await git(this.opts.gitRunner, repoDir, ['fetch', 'origin', branch]);
    }
    const local = (await git(this.opts.gitRunner, repoDir, ['rev-parse', 'HEAD'])).trim();
    const remote = (await git(this.opts.gitRunner, repoDir, ['rev-parse', `origin/${branch}`])).trim();
    if (local !== remote) {
      const mergeBase = (await git(this.opts.gitRunner, repoDir, ['merge-base', 'HEAD', `origin/${branch}`])).trim();
      if (mergeBase === local) {
        await git(this.opts.gitRunner, repoDir, ['reset', '--hard', `origin/${branch}`]);
      }
      // Ahead or diverged: committed-but-unpushed work lives here; not ours to discard.
    }
    return repoDir;
  }

  /**
   * Whether the repository's remote-tracking ref for `branch` exists. False
   * only when git answered that it does not (`--verify --quiet`, exit 1);
   * any other failure is thrown.
   */
  private async hasRemoteBranch(repoDir: string, branch: string): Promise<boolean> {
    try {
      await git(this.opts.gitRunner, repoDir, ['rev-parse', '--quiet', '--verify', `refs/remotes/origin/${branch}^{commit}`]);
      return true;
    } catch (err) {
      const ran = err instanceof Error ? err.cause : undefined;
      if (ran instanceof GitRunError && !ran.timedOut && ran.exitCode === 1) return false;
      throw err;
    }
  }

  /**
   * Whether the repository at `repoDir` has a commit checked out. False for a
   * clone that was cut short.
   *
   * False ONLY when git itself answered that there is none: with `--quiet
   * --verify` that is exit status 1 and nothing else. A git that timed out,
   * could not be started, or could not read the repository has not said the
   * working copy is empty, and "could not tell" is no reason to move
   * someone's work: that failure is thrown, and stops the start with the
   * branch named.
   */
  private async hasCommit(repoDir: string): Promise<boolean> {
    try {
      await git(this.opts.gitRunner, repoDir, ['rev-parse', '--quiet', '--verify', 'HEAD^{commit}']);
      return true;
    } catch (err) {
      const ran = err instanceof Error ? err.cause : undefined;
      if (ran instanceof GitRunError && !ran.timedOut && ran.exitCode === 1) return false;
      throw err;
    }
  }

  /** One commit per dirty branch; push; the replica carve-out on rejection. */
  private async finalize(h: PhaseBranch): Promise<void> {
    if (h instanceof StoreBranchHandle) return this.finalizeFromStore(h);
    if (!h.dirty) return;
    if (this.goneFromRemote.has(h.name)) {
      startupLog.warn(`${h.name}: deleted on the remote during this start; the phase's changes are not committed or pushed`);
      return;
    }
    const repoDir = await h.repoDir();
    // A worktree's identity is the repository's, stamped when it was made; a
    // config write from here would contend with every other worktree's.
    if ((await workingCopyShape(repoDir)) !== 'worktree') await stampIdentity(this.opts.gitRunner, repoDir);
    // Drop any PRE-EXISTING index state first (a crashed tool may have left
    // edits staged): `git commit` publishes the whole index, and the phase
    // must commit exactly its own staged set. The edits stay in the working
    // tree, unstaged and unpublished — preserved, not adopted.
    await git(this.opts.gitRunner, repoDir, ['reset', '-q']);
    // Stage ONLY the paths the phase's ops touched — sources and targets both
    // (a move's `from` and a remove's path stage as deletions; `add -A -- <path>`
    // handles a deleted path, `-f` handles one a branch `.gitignore` matches).
    // Deliberately NOT `add -A` on the whole tree: pre-existing uncommitted
    // dirt in a reused clone is not this phase's work — it stays out of the
    // phase's commit and remains in the tree, untouched.
    //
    // A pathspec matching nothing is an error, so a path is included only when
    // it exists on disk OR git knows it (`ls-files` non-empty — a tracked path
    // whose deletion must be staged). A path failing both was never tracked
    // and no longer exists: nothing to stage.
    const touched: string[] = [];
    for (const rel of h.appliedPaths()) {
      const onDisk = await fs.access(path.join(repoDir, rel)).then(() => true, () => false);
      if (!onDisk) {
        const known = (await git(this.opts.gitRunner, repoDir, ['ls-files', '--', `:(literal)${rel}`])).trim();
        if (known === '') continue;
      }
      touched.push(rel);
    }
    // `:(literal)` — these are file paths, not pathspecs; chunked so a large
    // migration cannot overflow the platform's argv limit.
    for (let i = 0; i < touched.length; i += 100) {
      await git(this.opts.gitRunner, repoDir, [
        'add',
        '-A',
        '-f',
        '--',
        ...touched.slice(i, i + 100).map((rel) => `:(literal)${rel}`),
      ]);
    }
    // Exit 0 = nothing staged: the ops converged to no byte changes. (An
    // errored diff reads as "something staged"; a genuinely broken repo then
    // fails loudly at commit rather than being silently skipped here.)
    const nothingStaged = await git(this.opts.gitRunner, repoDir, ['diff', '--cached', '--quiet']).then(
      () => true,
      () => false,
    );
    if (nothingStaged) return;
    // The commit this phase is about to add, remembered so the rollback below
    // can undo exactly it — and ONLY it. Resetting to origin/<name> instead
    // would also nuke a pre-existing committed-but-unpushed (AHEAD) commit
    // that ensureClone deliberately preserved.
    const preCommit = (await git(this.opts.gitRunner, repoDir, ['rev-parse', 'HEAD'])).trim();
    await git(this.opts.gitRunner, repoDir, ['commit', '-m', h.commitMessage()]);
    try {
      await git(this.opts.gitRunner, repoDir, ['push', 'origin', `HEAD:refs/heads/${h.name}`]);
      startupLog.info(`${h.name}: ${h.commitSubject()}`);
      // Committed AND pushed: nothing of the phase remains uncommitted here,
      // so a LATER branch's failure under KB_SAFE_BOOT must not rewind this
      // clone to its pre-phase sha — that would leave it behind what origin
      // already holds.
      h.dirty = false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // The carve-out is ONLY for a push the remote refused as stale — a
      // concurrent replica won the race, and its pass made the same idempotent
      // changes. Git spells that refusal `! [rejected] … (non-fast-forward)`
      // or `… (fetch first)`; the regex matches exactly those two markers.
      // Deliberately NOT the generic `failed to push some refs` / `[rejected]`
      // trailers: a pre-receive hook decline (branch protection on the KB
      // repo, say) prints those too, and that is a policy refusal every boot
      // would hit — it re-throws like auth or network failures (stopping the
      // boot, or demoted to abandon under KB_SAFE_BOOT like every failure).
      if (!/non-fast-forward|fetch first/i.test(msg)) {
        throw err;
      }
      startupLog.warn(`${h.name}: push rejected (concurrent replica?) — rolling back local commit.`, {
        detail: this.redact(msg),
      });
      await git(this.opts.gitRunner, repoDir, ['reset', '--hard', preCommit]).catch(() => {});
    }
  }

  /**
   * The commit of a draft served from the repository, made with no checkout:
   * the changed files go into the repository as objects, a scratch index is
   * the draft's tip with them laid over it, and the commit of that index,
   * whose parent is the tip, is pushed to the draft. Nothing local moves
   * before the push lands, so a push the remote refuses leaves nothing to
   * roll back. Same message, committer and refusal rules as a checkout's
   * commit.
   */
  private async finalizeFromStore(h: StoreBranchHandle): Promise<void> {
    if (!h.dirty) return;
    if (this.goneFromRemote.has(h.name)) {
      startupLog.warn(`${h.name}: deleted on the remote during this start; the phase's changes are not committed or pushed`);
      return;
    }
    const tree = await h.tree();
    const base = tree.commit;
    if (base === null) return;
    const repoDir = this.repository.dir;
    const runner = this.opts.gitRunner;
    const changes = await tree.changes();
    if (changes.length === 0) return;
    await withTempDir(async (dir) => {
      // The bytes the ops wrote, as objects of the repository: hashed from
      // files, so content that is not text goes in exactly as it was.
      const written = changes.filter((c): c is Extract<typeof c, { content: Buffer | null }> => !('deleted' in c) && c.content !== null);
      const paths = written.map((_, i) => path.join(dir, `written-${i}`));
      for (let i = 0; i < written.length; i++) await fs.writeFile(paths[i]!, written[i]!.content!);
      const ids =
        written.length === 0
          ? []
          : (await git(runner, repoDir, ['hash-object', '-w', '--stdin-paths'], { input: `${paths.join('\n')}\n` })).trim().split('\n');
      const objectOf = new Map(written.map((c, i) => [c.path, ids[i]!.trim()]));
      // A path written back to the bytes it held changed nothing.
      const lines: string[] = [];
      const none = '0'.repeat(base.length);
      for (const c of changes) {
        if ('deleted' in c) {
          lines.push(`0 ${none}\t${c.path}`);
          continue;
        }
        const id = c.id ?? objectOf.get(c.path)!;
        if (c.before && c.before.id === id && c.before.mode === c.mode) continue;
        lines.push(`${c.mode} ${id}\t${c.path}`);
      }
      if (lines.length === 0) return;
      const env = {
        GIT_INDEX_FILE: path.join(dir, 'index'),
        GIT_AUTHOR_NAME: BOT_NAME,
        GIT_AUTHOR_EMAIL: BOT_EMAIL,
        GIT_COMMITTER_NAME: BOT_NAME,
        GIT_COMMITTER_EMAIL: BOT_EMAIL,
      };
      await git(runner, repoDir, ['read-tree', base], { env });
      await git(runner, repoDir, ['update-index', '-z', '--index-info'], { env, input: `${lines.join('\0')}\0` });
      const newTree = (await git(runner, repoDir, ['write-tree'], { env })).trim();
      // Tidied as `git commit -m` tidies a message (`stripspace`), so the commit says what a checkout's would.
      const message = await git(runner, repoDir, ['stripspace'], { input: h.commitMessage() });
      const commit = (await git(runner, repoDir, ['commit-tree', newTree, '-p', base, '-F', '-'], { env, input: message })).trim();
      try {
        await git(runner, repoDir, ['push', 'origin', `${commit}:refs/heads/${h.name}`]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // The carve-out a checkout's commit has, for the same reason: a
        // concurrent replica won the race with the same idempotent changes.
        if (!/non-fast-forward|fetch first/i.test(msg)) throw err;
        startupLog.warn(`${h.name}: push rejected (concurrent replica?) — the phase's commit is dropped.`, { detail: this.redact(msg) });
        return;
      }
      startupLog.info(`${h.name}: ${h.commitSubject()}`);
      h.dirty = false;
      // What the remote now holds, so a checkout made of the draft later in
      // this process starts at it. The next fetch says the same; failing to
      // say it now loses nothing.
      await git(runner, repoDir, ['update-ref', `refs/remotes/origin/${h.name}`, commit, base]).catch(() => undefined);
    });
  }
}

/**
 * The folder no draft served from the repository is ever at: the root its
 * paths are named under, below the workspaces root, so a step's paths look as
 * they always have. It starts with a dot, which no branch's workspace id can.
 */
const STORE_ROOT_NAME = '.kb-startup-store';


type BufferedOp =
  | { kind: 'write'; path: string; content: string | Uint8Array }
  | { kind: 'move'; from: string; to: string }
  | { kind: 'remove'; path: string };

/**
 * What every {@link KbBranch} the phase hands out keeps: the op buffer and the
 * notes. Ops AND notes accumulate while a step runs; the RUNNER applies both
 * (`applyBuffer`) on `ok`/`partial` and drops both (`discardBuffer`) on
 * `skipped` — a skipped step's notes must never decorate a commit made of
 * other steps' changes. Applied ops mark the handle dirty; kept notes
 * accumulate across steps into one commit. Where the ops land is the
 * subclass's: a checkout (`BranchHandle`) or a tree read from the repository
 * (`StoreBranchHandle`).
 */
abstract class BufferedBranch implements KbBranch {
  constructor(
    readonly name: string,
    readonly isProtected: boolean,
  ) {}

  protected buffer: BufferedOp[] = [];
  /** The CURRENT step's notes — kept or discarded with its ops. */
  private noteBuffer: string[] = [];
  /** Notes of applied steps, in order — the commit message's material. */
  private notes: string[] = [];
  dirty = false;

  abstract repoDir(): Promise<string>;
  /** Apply a step's ops, in declaration order. */
  protected abstract applyOps(ops: BufferedOp[]): Promise<void>;
  /** Discard everything the phase did to the branch (safe boot's abandonment). */
  abstract resetUncommitted(): Promise<void>;

  write(p: string, content: string | Uint8Array): void {
    this.buffer.push({ kind: 'write', path: p, content });
  }
  move(from: string, to: string): void {
    this.buffer.push({ kind: 'move', from, to });
  }
  remove(p: string): void {
    this.buffer.push({ kind: 'remove', path: p });
  }
  note(line: string): void {
    this.noteBuffer.push(line);
  }

  discardBuffer(): void {
    this.buffer = [];
    this.noteBuffer = [];
  }

  async applyBuffer(): Promise<void> {
    // The step's notes are kept even when it declared no ops — an advisory
    // note (e.g. "both roots exist, merge by hand") surfaces in a commit only
    // if a later step dirties the branch, exactly as before.
    if (this.noteBuffer.length > 0) {
      this.notes.push(...this.noteBuffer);
      this.noteBuffer = [];
    }
    if (this.buffer.length === 0) return;
    const ops = this.buffer;
    this.buffer = [];
    await this.applyOps(ops);
  }

  /** Ops declared by the current step and not yet applied — log material. */
  pendingOpCount(): number {
    return this.buffer.length;
  }

  commitSubject(): string {
    return this.notes[0] ?? "Bring the knowledge base up to this build's expectations";
  }
  commitMessage(): string {
    if (this.notes.length <= 1) return this.commitSubject();
    return `${this.commitSubject()}\n\n${this.notes.slice(1).map((n) => `- ${n}`).join('\n')}`;
  }
}

/** The {@link KbBranch} of a branch read from its checkout: a lazy clone the ops are applied to. */
class BranchHandle extends BufferedBranch {
  constructor(
    name: string,
    isProtected: boolean,
    cloneOnce: () => Promise<string>,
    private readonly gitRunner: IGitRunner,
  ) {
    super(name, isProtected);
    this.clone = lazyOnce(async () => {
      const dir = await cloneOnce();
      // The rollback anchor, recorded ONCE as the clone materializes: a fresh
      // clone's HEAD, or a surviving clone's pre-phase state (post the
      // fast-forward ensureClone may have applied). For the empty-remote seed
      // the handle clones AFTER seeding, so HEAD is the seed commit — correct.
      // resetUncommitted resets to THIS sha rather than HEAD, so a finalize
      // commit that was created but failed to push rolls back too instead of
      // surviving as a stranded local commit no later boot would ever push.
      this.prePhaseSha = (await git(this.gitRunner, dir, ['rev-parse', 'HEAD'])).trim();
      return dir;
    });
  }

  private readonly clone: () => Promise<string>;
  /** HEAD as of clone time — the safe-boot rollback's anchor (see the constructor). */
  private prePhaseSha: string | null = null;
  /**
   * Repo-relative paths the ops touched — SOURCES and TARGETS both: writes
   * recorded BEFORE executing (a failed write can leave a partial file the
   * rollback must clean), move destinations AFTER (a failed rename leaves its
   * target untouched — see the note at the rename), and a move's `from` and a
   * remove's path unconditionally at apply time — finalize stages exactly
   * this set, and staging a deletion is what `add -A -- <path>` does.
   */
  private readonly applied = new Set<string>();

  repoDir(): Promise<string> {
    return this.clone();
  }

  /** Apply buffered ops in declaration order, each path contained to the clone. */
  protected async applyOps(ops: BufferedOp[]): Promise<void> {
    const repoDir = await this.repoDir();
    // Dirty from the FIRST op, not the last: a mid-apply failure must leave
    // the handle marked so the safe-boot rollback sweeps its partial writes.
    this.dirty = true;
    for (const op of ops) {
      if (op.kind === 'write') {
        this.applied.add(op.path);
        const abs = await containedPath(repoDir, op.path);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, op.content);
      } else if (op.kind === 'move') {
        // The SOURCE is recorded unconditionally: finalize must stage its
        // disappearance. (Harmless to the rollback — a tracked source is
        // restored by the reset, and `clean` never touches tracked paths.)
        this.applied.add(op.from);
        const from = await containedPath(repoDir, op.from);
        const to = await containedPath(repoDir, op.to);
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.rename(from, to);
        // Recorded AFTER the rename, unlike a write's pre-record: rename
        // cannot leave a partial destination (it either happened or errored
        // with the target untouched), and pre-recording would let the
        // rollback delete a pre-existing ignored file at an untouched target.
        this.applied.add(op.to);
      } else {
        // Recorded unconditionally, like a move's source: finalize must stage
        // the deletion of a removed tracked file.
        this.applied.add(op.path);
        const abs = await containedPath(repoDir, op.path);
        await fs.rm(abs, { force: true });
      }
    }
  }

  /**
   * Every path the applied ops touched — sources and targets. Finalize stages
   * exactly this set (force-added past any branch `.gitignore`); the safe-boot
   * rollback scopes its `clean` to it.
   */
  appliedPaths(): readonly string[] {
    return [...this.applied];
  }

  /**
   * Discard everything the phase did (safe boot's abandonment). Keyed on
   * `dirty`, which is set BEFORE the first op applies, so a mid-apply failure
   * is covered — while a clone a step only read is never swept.
   *
   * `reset --hard` targets the PRE-PHASE sha recorded at clone time, not
   * HEAD: a finalize commit that was created but failed to push must roll
   * back too, or it survives as a stranded local commit no later boot would
   * ever push. The reset restores everything tracked; the SCOPED
   * `clean -fdx -- <op paths>` then removes files the ops created (including
   * a partial write whose path a branch `.gitignore` happens to match). No
   * global `clean`: it would delete pre-existing untracked files in a
   * surviving working clone that the phase never touched.
   */
  async resetUncommitted(): Promise<void> {
    if (!this.dirty) return;
    const repoDir = await this.repoDir();
    await git(this.gitRunner, repoDir, ['reset', '--hard', this.prePhaseSha ?? 'HEAD']).catch(() => {});
    if (this.applied.size > 0) {
      // `:(literal)` — these are file paths, not pathspecs: a name that
      // happens to contain glob or magic characters must match itself only,
      // never broaden the cleanup.
      await git(this.gitRunner, repoDir, [
        'clean',
        '-fdx',
        '--',
        ...[...this.applied].map((rel) => `:(literal)${rel}`),
      ]).catch(() => {});
    }
  }
}

/**
 * The {@link KbBranch} of a draft read from the repository (see
 * `store-tree.ts`): `repoDir()` names a root no folder is at, reads below it
 * are answered from the tree through the steps' disk, and the ops are applied
 * to the tree in memory. Nothing is on disk, so there is nothing to roll back.
 */
class StoreBranchHandle extends BufferedBranch {
  private readonly opened: () => Promise<StoreTree>;
  private served: StoreTree | null = null;

  constructor(
    name: string,
    private readonly startupFs: StartupFs,
    open: () => Promise<StoreTree>,
  ) {
    super(name, false);
    this.opened = lazyOnce(async () => {
      const tree = await open();
      this.startupFs.serve(tree);
      this.served = tree;
      return tree;
    });
  }

  tree(): Promise<StoreTree> {
    return this.opened();
  }

  async repoDir(): Promise<string> {
    return (await this.tree()).root;
  }

  protected async applyOps(ops: BufferedOp[]): Promise<void> {
    const tree = await this.tree();
    this.dirty = true;
    for (const op of ops) {
      if (op.kind === 'write') await tree.write(op.path, op.content);
      else if (op.kind === 'move') await tree.move(op.from, op.to);
      else await tree.remove(op.path);
    }
  }

  /** The ops never left memory: the phase's commit was not made, and nothing is left to undo. */
  async resetUncommitted(): Promise<void> {}

  /** Reads below the tree's root are the disk's again. */
  release(): void {
    if (this.served) this.startupFs.release(this.served);
    this.served = null;
  }
}

/** A branch as the phase holds it: checked out, or read from the repository. */
type PhaseBranch = BranchHandle | StoreBranchHandle;

function lazyOnce<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => (p ??= fn());
}

/**
 * Resolve a repo-relative op path and refuse everything the write layer
 * refuses: absolute paths, `..` escapes, and any SYMLINK among the existing
 * components (a link is a second path to other content — the two can
 * disagree about what a write actually touched).
 */
async function containedPath(repoDir: string, rel: string): Promise<string> {
  // The one op-path rule (`containedOpPath`), probing the checkout on disk.
  const at = await containedOpPath(rel, async (prefix) => {
    const stat = await fs.lstat(path.join(repoDir, ...prefix.split('/'))).catch(() => null);
    return stat === null ? null : stat.isSymbolicLink() ? 'link' : 'other';
  });
  return path.join(repoDir, ...at.split('/'));
}
