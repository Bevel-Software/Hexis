import { refAtCommit } from '../../../shared/ref-at-commit.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { logger } from '../../../shared/logging.js';
import type {
  AppliedChangeRef,
  AppliedMergeResult,
  AuthUser,
  BranchCounts,
  BranchInfo,
  ChangedPathPair,
  CommitAttribution,
  ConflictedFile,
  IGitService,
  MergeIntoBranchOutcome,
  MergeResolution,
  ReservedPushOps,
  RemoteSyncPullResult,
  PrFileStatus,
  PullRequestFile,
  ShareChangesRequest,
  WorkingTreeStatus,
} from '@bevel-software/platform-shared';
import { isFolderPlaceholder, isOwnBranch } from '@bevel-software/platform-shared';
import { mergeCommitMessageNames } from './merge-commit.js';
import type { FetchOptions, WorkspaceService } from '../../workspace/index.js';
import type { VersionControlHooks, CommitValidationContext } from '../version-control-hooks.js';
import { SourceHeadMovedError } from '../source-head-moved-error.js';
import type { IAccessControl } from '../../access/index.js';
import { AccessDeniedError, PushAccessRefusedError } from '../../access-model/index.js';
import { canonicalEmail } from '../../../shared/email-identity.js';
import { madeByTrailer, withMadeBy } from '../made-by.js';
import { MirrorDoesNotHoldError, type DraftMirror } from '../draft-mirror.js';

/**
 * `name` as a branch of the repository `within` is in. A name given bare
 * beside a branch of another repository is a branch of that repository: a
 * person types `alice/fix`, not the reference. A name that says a different
 * repository is refused, since a branch is never made across two.
 */
export function branchInRepositoryOf(within: string, name: string): string {
  const own = repositoryKeyOfBranch(within);
  const given = partsOfBranchRef(name);
  if (given.repositoryKey === own) return name;
  if (given.repositoryKey === '') return branchRefFor(own, name);
  throw new VersionControlValidationError(`"${name}" is in another repository than "${within}".`, { kind: 'cross-repository', branch: name });
}

/** What the git service asks of a repository's draft mirror. */
type DraftsMirror = Pick<DraftMirror, 'advance' | 'isAhead' | 'exclusions' | 'heal' | 'forget' | 'flush' | 'aroundFetch'>;
import { ORIGIN_FETCH_REFSPEC, WorkspaceIdMutex, type WorkspaceMutex, assertInsideRepo, cloneTrackingConfigArgs, fetchEveryBranchArgs, isAccessFile, readRefSha } from '../../kb-fs/index.js';
import { isAbsence } from '../../../shared/fs.contract.js';
import { utf8Text } from '../../../shared/utf8-text.js';
import { lstatOrNull } from '../../../shared/rename-no-replace.js';
import { linkedAncestor } from '../../../shared/no-link-below.js';
import {
  assertValidBranchName,
  assertValidRelativePath,
} from '../../kb-fs/index.js';
import type { KbContext } from '../../../shared/kb-context.js';
import {
  AppliedChangeMismatchError,
  BranchAuthorshipError,
  BranchDeleteRefusedError,
  VersionControlDomainError,
  VersionControlValidationError,
  ProtectedBranchError,
  PullRebaseConflictError,
  RemoteBranchGoneError,
  VersionNotOnBranchError,
  isMissingRemoteBranchFailure,
} from '../../../shared/domain-errors.js';
import {
  GitRunError,
  redactGitToken,
  type GitCredentials,
  type GitRunOptions,
  type GitRunResult,
  type IGitRunner,
} from '../../../shared/git.contract.js';
import { NodeGitRunner } from './node-git-runner.js';
import { commitInStore, entryInTree, mergeInStore, settleInTree, type StoreConflict, type StoreSettlement } from './store-merge.js';
import { catFileBatchBytes } from '../../../shared/cat-file-batch.js';
import { printable } from '../../../shared/printable.js';
import { branchForWorkspaceId, branchRefFor, gitBranchOf, partsOfBranchRef, repositoryKeyOfBranch } from '../../../shared/workspace-id.js';
import { repositoryKeyOfDir } from '../../../shared/repository-dirs.js';
import { sanitizeError } from '../sanitize-error.js';

const log = logger('git');
const crLog = logger('cr');


/**
 * Fallback committer identity. Every version-control commit overrides the author via
 * `--author=…` so the real human shows up in `git log`; this is just the
 * committer git records need. Mirrors the value `WorkspaceService` stamps on
 * each clone — set again where an operation must not depend on that ambient
 * config (e.g. the merge below).
 */
const BOT_NAME = 'Bevel Workflow';
const BOT_EMAIL = 'bevel-workflow@bevel.software';

/** How many files' patches one `git diff` of a change request answers. */
const PATCH_BATCH_FILES = 50;

/** How many change requests one git process is asked about: their commits are arguments, and Windows takes 32,767 characters of them. */
const PAIRS_PER_READ = 200;

/** What `GitService.changedEntriesByCommits` remembers the diff of two commits under. */
const commitPairKey = (baseSha: string, headSha: string): string => `${baseSha}\0${headSha}`;

/**
 * Git parses `--author="Name <email>"` by scanning for the last `<` and `>` and
 * taking everything before the `<` as the name. Stray angle brackets, newlines, or
 * carriage returns in either field break that parser or let a caller forge a
 * different author line. Reject rather than try to escape.
 */
/**
 * Parse the NUL-delimited output of `git status --porcelain=v1 -z` into a
 * deduplicated list of paths the next commit would include. For a rename /
 * copy entry the record spans two NUL-separated fields (new-path, old-path);
 * we keep the new path and discard the old one.
 */
export function parsePorcelainZ(stdout: string): string[] {
  return parsePorcelainZDetailed(stdout).paths;
}

/**
 * Like {@link parsePorcelainZ}, but also reports each rename/copy entry's
 * OLD path (keyed by the new path). A pathspec-scoped commit needs the old
 * path too: committing only the new path of a staged rename records an ADD
 * and leaves the deletion of the old path behind — the rename becomes two
 * files.
 */
export function parsePorcelainZDetailed(stdout: string): {
  paths: string[];
  renameOldByNew: Map<string, string>;
} {
  const tokens = stdout.split('\0').filter((t) => t.length > 0);
  const paths = new Set<string>();
  const renameOldByNew = new Map<string, string>();
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    // Every entry is "XY <path>" — 2 status chars, a space, then the path.
    if (token.length < 4) { i++; continue; }
    const x = token[0];
    const y = token[1];
    const newPath = token.slice(3);
    paths.add(newPath);
    // Rename or copy in either the index or worktree position carries an
    // extra NUL-separated old-path field.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const oldPath = tokens[i + 1];
      if (oldPath) renameOldByNew.set(newPath, oldPath);
      i += 2;
    } else {
      i += 1;
    }
  }
  return { paths: Array.from(paths), renameOldByNew };
}

/**
 * Default commit subject used when a caller (typically `LockingFilesystem`'s
 * auto-commit on lock release) doesn't supply one. Must stay within the 200-
 * char subject limit enforced just below — deep KB paths can themselves exceed
 * 200 chars, so a naive `Update <path>` would trip the validator and the
 * release would propagate the error back to the agent's tool call. Fall back
 * to the basename, then hard-truncate as a last resort.
 */
function buildDefaultCommitSummary(repoRelativePath: string): string {
  const full = `Update ${repoRelativePath}`;
  if (full.length <= 200) return full;
  const basename = repoRelativePath.split('/').pop() ?? repoRelativePath;
  const basenameSummary = `Update ${basename}`;
  if (basenameSummary.length <= 200) return basenameSummary;
  return basenameSummary.slice(0, 199) + '…';
}

function assertValidAuthor(user: AuthUser): void {
  if (!user.name || !user.email) {
    throw new VersionControlValidationError('commit author name and email are required');
  }
  if (/[\r\n<>]/.test(user.name)) {
    throw new VersionControlValidationError('commit author name contains invalid characters');
  }
  if (/[\r\n<>\s]/.test(user.email) || !/^[^@\s]+@[^@\s]+$/.test(user.email)) {
    throw new VersionControlValidationError('commit author email is not a valid address');
  }
}

/**
 * Cheap binary heuristic. Git's own `diff` treats a file as binary if it sees a
 * NUL byte in the first ~8KB, and the same rule works here: text files don't
 * contain NULs, binary formats almost always do early in the file.
 */
function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  return sample.indexOf(0) !== -1;
}

/**
 * Matches `git diff`'s output for adding a new binary file — the UI just
 * echoes the patch text, so this header renders as a neutral "can't preview"
 * notice without needing special-case rendering in DiffView.
 */
function synthesizeBinaryAddDiff(relativePath: string): string {
  return [
    `diff --git a/${relativePath} b/${relativePath}`,
    'new file mode 100644',
    `Binary files /dev/null and b/${relativePath} differ`,
    '',
  ].join('\n');
}

/**
 * Produce a unified diff resembling `git diff --no-index /dev/null <path>` output
 * so the UI can render an untracked file as "all added" using the same DiffView
 * it uses for committed changes. No mode detection — new files get 100644.
 */
function synthesizeNewFileDiff(relativePath: string, contents: string): string {
  const header = [
    `diff --git a/${relativePath} b/${relativePath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relativePath}`,
  ].join('\n');

  if (contents === '') return `${header}\n`;

  const endsWithNewline = contents.endsWith('\n');
  // Drop the trailing empty string `split` introduces when the file ends with a newline
  // so the line count matches what git itself would report in the hunk header.
  const body = endsWithNewline ? contents.slice(0, -1) : contents;
  const lines = body.split('\n');
  const hunk = `@@ -0,0 +1,${lines.length} @@`;
  const bodyText = lines.map((l) => `+${l}`).join('\n');
  const trailer = endsWithNewline ? '' : '\n\\ No newline at end of file';
  return `${header}\n${hunk}\n${bodyText}${trailer}\n`;
}

/** Mirror of {@link synthesizeBinaryAddDiff} for the removed direction. */
function synthesizeBinaryRemoveDiff(relativePath: string): string {
  return [
    `diff --git a/${relativePath} b/${relativePath}`,
    'deleted file mode 100644',
    `Binary files a/${relativePath} and /dev/null differ`,
    '',
  ].join('\n');
}

/** Mirror of {@link synthesizeNewFileDiff} for when the working-tree file sits on the "from" side. */
function synthesizeDeletedFileDiff(relativePath: string, contents: string): string {
  const header = [
    `diff --git a/${relativePath} b/${relativePath}`,
    'deleted file mode 100644',
    `--- a/${relativePath}`,
    '+++ /dev/null',
  ].join('\n');

  if (contents === '') return `${header}\n`;

  const endsWithNewline = contents.endsWith('\n');
  const body = endsWithNewline ? contents.slice(0, -1) : contents;
  const lines = body.split('\n');
  const hunk = `@@ -1,${lines.length} +0,0 @@`;
  const bodyText = lines.map((l) => `-${l}`).join('\n');
  const trailer = endsWithNewline ? '' : '\n\\ No newline at end of file';
  return `${header}\n${hunk}\n${bodyText}${trailer}\n`;
}

/**
 * Synthesize a diff for an untracked working-tree file when the current branch
 * is one side of a branch-vs-branch comparison. `direction` says which side the
 * working tree sits on: 'added' = working tree is the "to" side (all `+`),
 * 'removed' = working tree is the "from" side (all `-`).
 */
async function synthesizeUntrackedSideDiff(
  cwd: string,
  relativePath: string,
  direction: 'added' | 'removed',
): Promise<string> {
  try {
    const buf = await fs.readFile(path.join(cwd, relativePath));
    if (looksBinary(buf)) {
      return direction === 'added'
        ? synthesizeBinaryAddDiff(relativePath)
        : synthesizeBinaryRemoveDiff(relativePath);
    }
    const text = buf.toString('utf8');
    return direction === 'added'
      ? synthesizeNewFileDiff(relativePath, text)
      : synthesizeDeletedFileDiff(relativePath, text);
  } catch (err) {
    if (isAbsence(err)) return '';
    throw err;
  }
}

/**
 * `stat` for the stray check: false only when nothing can be there — the
 * disk's own definition of absence. Permission and I/O failures propagate:
 * treating them as "absent" would let an unreadable stray pass as committed.
 */
async function existsForCommitCheck(absolutePath: string): Promise<boolean> {
  try {
    await fs.stat(absolutePath);
    return true;
  } catch (err) {
    if (isAbsence(err)) return false;
    throw err;
  }
}

/**
 * The trailer paragraph a BOT's commit carries (`Made-by: <person>`), so
 * the change names the person behind the bot beside the bot as its author;
 * nothing for a person's own commit.
 */
function madeByArgs(madeBy: { name: string; email: string } | undefined): string[] {
  const trailer = madeByTrailer(madeBy);
  return trailer ? ['-m', trailer] : [];
}

/**
 * The deployment's live accounts, as the protected-branch push gate asks for
 * them. The gate asks first whether the user who authored an unpushed commit
 * may write what it changed; an author who is not a live account — an address
 * nobody owns, or an account that was switched off, whose old grants vouch
 * for nothing — is never asked, and the commit is held to the PUSHER's access
 * alone, so it is never let through unchecked.
 *
 * The one question is `AuthService.findActiveAccountsByEmail`, and the port
 * has its shape so the composition root hands the auth service over as it
 * is: which accounts are live is answered there, in one place. A lookup that
 * fails rejects, and the push fails with it: an unanswered question is never
 * read as "unknown author".
 */
export interface CommitAuthorDirectory {
  /** The live accounts among `emails`, keyed by canonical address; switched-off and unknown addresses are left out. */
  findActiveAccountsByEmail(emails: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
}

/** One commit the next push would publish: who authored it, and the files it changed. */
interface UnpushedCommit {
  authorEmail: string;
  paths: string[];
}

/**
 * Parse `git log -z --name-only --format=%x00%H%x00%ae`. With `-z` git prints
 * every file name raw and NUL-terminated (no quoting, no octal escapes, so a
 * name with an umlaut is its real path), and each record opens with the
 * format's own NUL. A file name is never empty, so an empty field always
 * opens a record: `""`, the sha, the author, then the files up to the next
 * empty field (the first carrying the newline git puts after the header).
 * Output of any other shape throws: a gate that guessed at a listing it could
 * not read would check fewer files than the push publishes.
 */
function parseUnpushedLog(stdout: string): UnpushedCommit[] {
  const fields = stdout.split('\0');
  const commits: UnpushedCommit[] = [];
  let i = 0;
  // Trailing NULs (after the last file, or after an empty commit's header)
  // leave empty fields at the end: nothing follows them.
  const end = (() => {
    let e = fields.length;
    while (e > 0 && fields[e - 1] === '') e--;
    return e;
  })();
  while (i < end) {
    if (fields[i] !== '' || i + 2 >= fields.length || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(fields[i + 1])) {
      throw new Error('the unpushed commits could not be listed: git log answered in an unexpected shape');
    }
    const commit: UnpushedCommit = { authorEmail: fields[i + 2], paths: [] };
    i += 3;
    for (let first = true; i < end && fields[i] !== ''; i++, first = false) {
      const name = first && fields[i].startsWith('\n') ? fields[i].slice(1) : fields[i];
      if (name !== '') commit.paths.push(name);
    }
    commits.push(commit);
  }
  return commits;
}

/** A branch with no checkout, and the one commit it is read at (`GitService.refsPlace`). */
type OwnBranch = { branch: string; commit: string };

export class GitService implements IGitService {
  // Per-workspace fetch state, kept OUTSIDE the workspace mutex on purpose.
  // `git fetch` only writes `refs/remotes/origin/*` and packs new objects —
  // it doesn't touch HEAD, the index, or the working tree, so it's safe to
  // run alongside checkout/status/commit. Holding the mutex during a network
  // round-trip used to park every other git op behind a slow origin (the
  // worst case for branch-switching UX).
  private readonly fetchLocks = new Map<string, Promise<void>>();
  private readonly lastImplicitFetchAt = new Map<string, number>();
  /** Whether the last implicit fetch per workspace SUCCEEDED — see `fetchOriginIfStale`. */
  private readonly lastImplicitFetchOk = new Map<string, boolean>();
  private static readonly IMPLICIT_FETCH_TTL_MS = 5_000;

  /**
   * A change request's changed entries, keyed by the two commits its diff
   * was read between. Two commits never change, and neither does the
   * merge-base between them, so the three-dot diff of a pair is a fact: a
   * push moves a tip, the pair changes, the old entry is simply never asked
   * for again. No TTL, no invalidation.
   *
   * This is what a change-request listing was paying git for on every read:
   * one `diff` per open request, polled every minute and refetched on every
   * event, where nothing had moved. Now git is asked once per pair, which is
   * once per push. Keyed by commits alone, not by workspace: every clone of
   * the knowledge base holds the same objects, so the answer is the same in
   * all of them. Bounded FIFO; the bound only caps memory.
   */
  private readonly changedEntriesByCommits = new Map<string, NameStatusEntry[]>();
  /** Diffs being read right now, so concurrent misses on one pair share one `git diff`. */
  private readonly changedEntriesInFlight = new Map<string, Promise<NameStatusEntry[]>>();
  private static readonly CHANGED_ENTRIES_MAX = 4096;

  constructor(
    private readonly workspaceService: WorkspaceService,
    /**
     * Version-control lifecycle hooks. This service only consults the ADVISORY
     * `commitValidation` hooks (registered by the enterprise kb module in the
     * composition root — the constructor-injected `IKbValidator` this
     * replaced). No hooks registered = no commit-time validation, which is
     * safe because validation is advisory and never blocks a commit.
     */
    private readonly hooks: VersionControlHooks,
    private readonly kb: KbContext,
    // Keyed by the CANONICAL workspace id: a route's Express-decoded `:id`
    // (`alice/feature`) and a tool's `alice%2Ffeature` name one clone, and
    // must take one reservation.
    private readonly mutex: WorkspaceMutex = new WorkspaceIdMutex(),
    private readonly accessControl: IAccessControl | null = null,
    /**
     * How git is actually run — see `shared/git.contract.ts`. The composition
     * root passes the one runner, carrying the deployment's configured
     * deadline; the default here is the same runner on its default deadline,
     * so a directly constructed service (every suite in this module) still has
     * one rather than none.
     */
    private readonly gitRunner: IGitRunner = new NodeGitRunner(),
    /**
     * Matches an unpushed commit's author to a platform user for the
     * protected-branch push gate (see `CommitAuthorDirectory`). Absent, no
     * author is matched and every unpushed commit is held to the pusher's
     * access; the composition root wires the user store.
     */
    private readonly commitAuthors: CommitAuthorDirectory | null = null,
  ) {}

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  /**
   * Every commit this service lands is reported here, once, to the hooks the
   * composition root registered (`VersionControlHooks.onCommitLanded`): a
   * single-file commit, a batch, a merge. Paths go out workspace-relative, as
   * the notifier's contract has them. The hooks run isolated, so a reactor can
   * neither fail nor unwind the commit it hears of. This is the ONE place a
   * commit is announced from — a new way of committing reports here or it is
   * not announced at all, which a test pins.
   */
  /**
   * A commit landed elsewhere in the git layer, announced as this service
   * announces its own (`landed`): a draft's bundle of saves held in the
   * database (`DraftBundler`), one commit per person, as that person.
   */
  reportBundleLanded(workspaceId: string, branch: string, user: AuthUser, repoRelativePaths: readonly string[]): void {
    this.landed(workspaceId, branch, user, repoRelativePaths);
  }

  private landed(workspaceId: string, branch: string, user: AuthUser, repoRelativePaths: readonly string[]): void {
    this.hooks.commitLanded({
      workspaceId,
      branch,
      paths: repoRelativePaths.map((p) => `${this.kbDirName}/${p}`),
      byUser: user,
    });
  }

  /**
   * The files the commit at HEAD changed, repo-relative, read from the commit
   * itself rather than from the status listing that preceded it: every file
   * of a new folder (status shows the folder), both ends of a rename (status
   * shows one entry). A read that fails must not lose the report, so callers
   * fall back to what they knew before the commit.
   */
  private async committedPaths(cwd: string): Promise<string[]> {
    const { stdout } = await this.git(cwd, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', 'HEAD']);
    return stdout.split('\0').filter(Boolean);
  }

  /**
   * The credentials the runner authenticates with — for the services above
   * this one that scrub a message git or the host echoed a token into.
   */
  get credentials(): GitCredentials {
    return this.gitRunner.credentials;
  }

  /** Every token a message is scrubbed of: each repository has one of its own. */
  get tokens(): Array<string | null> {
    return this.gitRunner.tokens?.() ?? [this.gitRunner.credentials.token()];
  }

  /**
   * "Does the pending-commits queue hold rows for this workspace?" — used by
   * `statusInternal` to tell an expected dirty tree (queued saves still
   * draining) from a genuinely orphaned one. Injected as a narrow probe via
   * setter (not constructor) because the queue service is constructed after
   * this one in the composition root; `null` (e.g. in tests) keeps the old
   * always-warn behavior.
   */
  private expectedDirtProbe: ((workspaceId: string) => Promise<boolean>) | null = null;

  setExpectedDirtProbe(probe: (workspaceId: string) => Promise<boolean>): void {
    this.expectedDirtProbe = probe;
  }

  /**
   * Late-bound by the composition root: notified with the branch names every
   * `listBranches` returns. A listing is the one moment the platform sees
   * origin's set of branches, and the workspace layer needs that memory to
   * tell a branch that was deleted from a name that never existed — see
   * `WorkspaceService.noteBranchesListed`.
   */
  private onBranchesListed: ((names: string[]) => void) | null = null;

  setBranchesListedListener(listener: (names: string[]) => void): void {
    this.onBranchesListed = listener;
  }

  /**
   * Mark a workspace as freshly fetched. Called by `WorkspaceService` right
   * after a branch's clone is created — `git clone` already downloaded every
   * ref, so the first `listBranches` can skip the redundant implicit
   * `git fetch` (see `fetchOriginIfStale`).
   */
  noteWorkspaceFetched(workspaceId: string): void {
    this.lastImplicitFetchAt.set(workspaceId, Date.now());
    // A fresh clone IS a successful fetch. Without this, a workspace
    // recreated after some earlier failed fetch inherits the stale `false`
    // under the same id, and a strict listBranches inside the TTL window
    // refuses a list that is in fact provably fresh.
    this.lastImplicitFetchOk.set(workspaceId, true);
  }

  /**
   * The most recent attempt any workspace made to reach the remote, and
   * whether it succeeded — for the readiness answer. Null before the first
   * attempt of this process's life. Read off the per-workspace fetch record
   * above rather than kept separately, so it cannot disagree with it.
   */
  lastRemoteContact(): { at: number; ok: boolean } | null {
    // The repository's fetches are every worktree's; the per-workspace record
    // is a full clone's.
    let latest: { at: number; ok: boolean } | null = this.workspaceService.repository?.lastContact() ?? null;
    for (const [workspaceId, at] of this.lastImplicitFetchAt) {
      if (latest === null || at > latest.at) {
        latest = { at, ok: this.lastImplicitFetchOk.get(workspaceId) ?? false };
      }
    }
    return latest;
  }

  /**
   * Run the registered ADVISORY commit-validation hooks at a commit site.
   * Preserves the semantics of the injected validator this replaced: a
   * `mustFix` report is logged (via `formatWarning`) but never blocks, and a
   * hook that throws is caught and logged — we'd rather land the commit than
   * refuse the save because a validator crashed. Each hook gets its own
   * try/catch so one crashing hook can't silence another.
   */
  private async runCommitValidationHooks(
    ctx: CommitValidationContext,
    formatWarning: (report: { mustFix: unknown[] }) => string,
  ): Promise<void> {
    for (const hook of this.hooks.commitValidationHooks()) {
      try {
        const report = await hook(ctx);
        if (report && report.mustFix.length > 0) {
          log.warn(formatWarning(report));
        }
      } catch (validatorErr) {
        // Validator failure is non-fatal — advisory only.
        log.warn('validator crashed (advisory only, ignoring):', { err: validatorErr });
      }
    }
  }

  /**
   * Resolve write permission for a list of repo-relative paths against the
   * access tree at a specific ref. Throws `AccessDeniedError` for the first
   * path the caller lacks `write` on, with the eligible-roles + users
   * payload attached so the frontend can render a useful refusal message.
   *
   * Callers pass `HEAD`, for the commit and revert gates. The access service
   * answers it from the branch's rules as they stand now, which every write
   * that went through the platform's own gate has reached: a write is
   * judged before its bytes land, on the rules as they were, so a user
   * The rules are the same on every branch, so no branch is named.
   *
   * `accessControl` is optional on the constructor so existing tests that
   * don't exercise these paths can keep their stub WorkspaceService — when
   * it's null we skip the check entirely (legacy behaviour, only the
   * branch-name guards remain). Production wires it up via composition root.
   */
  private async assertCanWrite(
    workspaceId: string,
    userEmail: string,
    paths: string[],
  ): Promise<void> {
    if (!this.accessControl || paths.length === 0) return;
    const result = await this.accessControl.canWriteBatch(workspaceId, userEmail, paths);
    for (const p of paths) {
      if (!result.get(p)) {
        const eligible = await this.accessControl.eligibleWriters(workspaceId, p);
        throw new AccessDeniedError({
          path: p,
          eligibleRoles: eligible.roles,
          eligibleUsers: eligible.users,
        });
      }
    }
  }

  async status(workspaceId: string): Promise<WorkingTreeStatus> {
    return this.mutex.run(workspaceId, () => this.statusInternal(workspaceId));
  }

  async listBranches(
    workspaceId: string,
    opts: { freshFetch?: boolean; strictFetch?: boolean } = {},
  ): Promise<BranchInfo[]> {
    // A branch read from the repository: the listing is the repository's
    // refs, as a worktree's are, and its own branch is named by the workspace.
    const store = await this.storePlaceOf(workspaceId);
    const cwd = store ? store.gitDir : await this.repoDir(workspaceId);
    // Run the fetch BEFORE entering the mutex so a slow origin can't block
    // local-only git ops (checkout/status) on this workspace. The fetch has
    // its own per-workspace lock + TTL, so concurrent listBranches callers
    // share a single in-flight fetch instead of stacking up. `freshFetch`
    // bypasses the TTL — used for user-initiated refreshes (opening the branch
    // selector) so a draft another workspace just deleted is pruned right away
    // instead of lingering up to one TTL window.
    const fresh = store
      ? await store.fetch({
          maxAgeMs: GitService.IMPLICIT_FETCH_TTL_MS,
          failureBackoffMs: GitService.IMPLICIT_FETCH_TTL_MS,
          force: opts.freshFetch,
        })
      : await this.fetchOriginIfStale(cwd, workspaceId, opts.freshFetch);
    // `strictFetch` is for callers that USE the list to prove absence — the
    // deleted-branch sweep closes change requests on it. The degrade-to-stale
    // behaviour below is right for a UI listing (stale branches beat a 500),
    // and exactly wrong for an absence proof: a clone that last fetched
    // before a branch was created reports it missing. Such a caller gets a
    // thrown error instead of a list it must not trust.
    if (opts.strictFetch && !fresh) {
      throw new Error(
        'the fetch from origin failed, so the branch list cannot prove absence — refusing to serve a stale list to a strict caller',
      );
    }
    return this.mutex.run(workspaceId, async () => {
      // Union local heads with origin's remote-tracking refs: a fresh per-user
      // clone only has one local head (HEAD's default), so without this we'd hide
      // target-company-state and every draft pushed by another user.
      //
      // The workspace is a worktree of the one repository, which holds every
      // OTHER worktree's local branch too. Those are not this workspace's: a
      // clone never had them. A local head checked out in another worktree
      // is read as that branch's remote-tracking ref alone (and not at all
      // once origin no longer has it), so a branch deleted on origin is not
      // kept alive by its own worktree's local ref — the orphan sweep reads
      // this list. A branch is checked out in at most one worktree, so "not
      // this one's HEAD" is "another's".
      const { stdout } = await this.git(cwd, [
        'for-each-ref',
        '--format=%(refname:short)%09%(refname)%09%(worktreepath)',
        'refs/heads',
        'refs/remotes/origin',
      ]);
      // Git names its branches by its own names: each leaves this listing as
      // a reference, which is what the workspace's own branch is compared as.
      const checkedOut = store
        ? ''
        : (
            await this.git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then(
              (r) => r.stdout,
              () => '',
            )
          ).trim();
      const ownBranch = store ? store.branch : checkedOut === '' ? '' : this.refIn(cwd, checkedOut);

      type Row = { shortName: string; hasLocal: boolean; hasRemote: boolean };
      const buckets = new Map<string, Row>();
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const tab = trimmed.indexOf('\t');
        if (tab < 0) continue;
        const rawShort = trimmed.slice(0, tab);
        const [ref = '', worktreePath = ''] = trimmed.slice(tab + 1).split('\t');
        if (!rawShort || !ref) continue;
        // Skip symbolic refs up-front. Different git versions report
        // `refs/remotes/origin/HEAD` as either `origin` (older) or `origin/HEAD`
        // (modern) for `refname:short`, and a literal `HEAD` ref can also
        // appear under `refs/heads/` in pathological repos.
        if (rawShort === 'HEAD' || rawShort === 'origin' || rawShort === 'origin/HEAD') continue;

        const isLocal = ref.startsWith('refs/heads/');
        const gitName = isLocal ? rawShort : rawShort.replace(/^origin\//, '');
        if (!gitName) continue;
        // Final guard: the strip above turns `origin/HEAD` into `HEAD`. Even
        // if a future git version lands us here, don't bucket it as a branch.
        if (gitName === 'HEAD') continue;
        const shortName = this.refIn(cwd, gitName);
        if (isLocal && worktreePath !== '' && shortName !== ownBranch) continue;

        const existing = buckets.get(shortName);
        if (!existing) {
          buckets.set(shortName, {
            shortName,
            hasLocal: isLocal,
            hasRemote: !isLocal,
          });
          continue;
        }
        if (isLocal && !existing.hasLocal) {
          existing.hasLocal = true;
        } else if (!isLocal) {
          existing.hasRemote = true;
        }
      }

      // A branch read from the repository has no local head yet; its checkout
      // would have one, and the listing puts local heads first.
      const own = store ? buckets.get(store.branch) : undefined;
      if (own) own.hasLocal = true;
      const rows = Array.from(buckets.values()).sort((a, b) => {
        if (a.hasLocal !== b.hasLocal) return a.hasLocal ? -1 : 1;
        return a.shortName.localeCompare(b.shortName);
      });

      // No git per branch: commit counts are not part of a listing (they cost
      // one to three `rev-list` spawns a branch, over every branch the
      // repository has). The one branch that wants them asks `branchCounts`.
      const infos: BranchInfo[] = rows.map((row) => ({
        name: row.shortName,
        isProtected: this.kb.isProtectedBranch(row.shortName),
        hasRemote: row.hasRemote,
      }));
      // Every name this listing showed — origin's refs and the local heads
      // alike, since a branch checked out here is one the platform has
      // plainly heard of. A listener that misbehaves must not turn a good
      // listing into a failed one.
      try {
        this.onBranchesListed?.(infos.map((info) => info.name));
      } catch (err) {
        log.error(`branches-listed listener failed for workspace ${workspaceId}:`, {
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      return infos;
    });
  }

  async branchCounts(workspaceId: string): Promise<BranchCounts> {
    return this.mutex.run(workspaceId, async () => {
      // A branch read from the repository: what its checkout, made now at its
      // upstream's tip, would answer (its local head against that upstream).
      const store = await this.storePlaceOf(workspaceId);
      if (store) {
        const tip = `refs/remotes/origin/${store.branch}`;
        return (await this.tryAheadBehind(store.gitDir, tip, tip)) ?? { ahead: null, behind: null };
      }
      const cwd = await this.repoDir(workspaceId);
      const branch = branchForWorkspaceId(workspaceId);
      // The workspace's own branch is its local head while it is checked out;
      // otherwise only origin's ref names it — as a listing would read it.
      const checkedOut = (
        await this.git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then(
          (r) => r.stdout,
          () => '',
        )
      ).trim();
      const ownBranch = checkedOut === '' ? '' : this.refIn(cwd, checkedOut);
      return ownBranch === branch
        ? this.aheadBehindForBranch(cwd, branch, `refs/heads/${branch}`, true)
        : this.aheadBehindForBranch(cwd, branch, `refs/remotes/origin/${branch}`, false);
    });
  }

  /**
   * Run `git fetch --prune origin` outside the workspace mutex, with a short
   * TTL so back-to-back callers (mount + dropdown-open + 30s poll) coalesce
   * onto a single in-flight fetch instead of each waiting their turn behind
   * the network round-trip. Failures (offline, bad auth, no remote) are
   * logged and swallowed so the branch list still serves stale local data
   * instead of returning 500 — the RETURN VALUE says whether the refs are
   * provably fresh (`true`: this call fetched, or shared a fetch, that
   * succeeded; also `true` on a TTL skip, whose window a recent success
   * opened). Callers that need proof (strict listing) read it.
   *
   * Safe to keep outside the mutex: fetch only writes remote-tracking refs
   * and the object store, neither of which checkout/status/commit touch.
   */
  private async fetchOriginIfStale(
    cwd: string,
    workspaceId: string,
    force = false,
  ): Promise<boolean> {
    // A worktree's remote-tracking refs are the repository's: ONE fetch for
    // every workspace, throttled, joined and reserved there. The per-workspace
    // record below is for a full clone from an earlier release, which fetches
    // on its own until the boot phase converts it.
    const repository = (await this.workspaceService.repositoryOfCheckout?.(cwd)) ?? null;
    if (repository) {
      return repository.fetch({
        maxAgeMs: GitService.IMPLICIT_FETCH_TTL_MS,
        // A host that is down is not asked again by every poll inside the
        // window, as the per-workspace record below stamps a failure too.
        failureBackoffMs: GitService.IMPLICIT_FETCH_TTL_MS,
        force,
      });
    }
    const last = this.lastImplicitFetchAt.get(workspaceId) ?? 0;
    if (!force && Date.now() - last < GitService.IMPLICIT_FETCH_TTL_MS) {
      return this.lastImplicitFetchOk.get(workspaceId) ?? true;
    }

    const inFlight = this.fetchLocks.get(workspaceId);
    if (inFlight) {
      // Another caller is already fetching for this workspace — share its
      // result rather than firing a redundant network round-trip. Awaiting
      // the same promise also means subsequent listBranches calls see the
      // newly fetched refs.
      await inFlight;
      return this.lastImplicitFetchOk.get(workspaceId) ?? false;
    }

    const runFetch = async (): Promise<void> => {
      try {
        // http.lowSpeedLimit/Time abort the fetch if the transfer stalls below
        // 1KB/s for 10 seconds — prevents a hung origin from parking us
        // forever and starving the TTL refresh.
        const mirror = this.mirrorIn(cwd);
        const fetchNow = async () =>
          this.git(cwd, [
            '-c', 'http.lowSpeedLimit=1000',
            '-c', 'http.lowSpeedTime=10',
            // This driver runs OUTSIDE the workspace mutex (see the caller), so
            // it may only run the safe implicit-fetch shape — see
            // `SAFE_IMPLICIT_FETCH_ARGS` in `clone-config.ts` for the rationale.
            // Drafts ahead of the remote in the shared repository are left alone.
            ...fetchEveryBranchArgs((await mirror?.exclusions()) ?? []),
          ]);
        // Beside the mirror: never while a draft is being marked ahead.
        await (mirror ? mirror.aroundFetch(fetchNow) : fetchNow()).finally(() => mirror?.heal().catch(() => undefined));
        this.lastImplicitFetchAt.set(workspaceId, Date.now());
        this.lastImplicitFetchOk.set(workspaceId, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn(`implicit fetch failed for workspace ${workspaceId}: ${msg}`);
        // Stamp the TTL on failure too so a hard-down origin doesn't make
        // every subsequent listBranches retry the (still-failing) fetch and
        // pile up 10s timeouts. Stale local refs are better than spinning.
        this.lastImplicitFetchAt.set(workspaceId, Date.now());
        this.lastImplicitFetchOk.set(workspaceId, false);
      }
    };
    const p = runFetch();
    this.fetchLocks.set(workspaceId, p);
    try {
      await p;
      return this.lastImplicitFetchOk.get(workspaceId) ?? false;
    } finally {
      // Drop the lock once the fetch settles so the next caller past the TTL
      // can spawn a fresh one. Compare-and-delete in case a future race
      // somehow swapped a different promise in.
      if (this.fetchLocks.get(workspaceId) === p) {
        this.fetchLocks.delete(workspaceId);
      }
    }
  }

  async createBranch(
    workspaceId: string,
    givenName: string,
    givenBase?: string,
  ): Promise<BranchInfo> {
    // A branch is made in the repository of the workspace it is made from.
    const within = branchForWorkspaceId(workspaceId);
    const name = branchInRepositoryOf(within, givenName);
    const fromBase = givenBase ? branchInRepositoryOf(within, givenBase) : undefined;
    assertValidBranchName(name);
    if (this.kb.isProtectedBranch(name)) {
      throw new ProtectedBranchError(name, 'creating a protected branch');
    }
    if (fromBase) assertValidBranchName(fromBase);

    const mirror = this.mirrorOf(name);
    return this.mutex.run(workspaceId, async () => {
      // A workspace with no checkout is branched from in the repository, at
      // its published tip (or `fromBase`'s), with no checkout made of it.
      const { cwd: repoCwd, own } = await this.refsPlace(workspaceId);
      if (own) {
        const tip = fromBase
          ? (
              await this.git(repoCwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${fromBase}^{commit}`]).catch((err: unknown) => {
                // Not published (exit 1, nothing said): the name is read as the repository has it.
                // A deadline or a repository failure is said, never branched past from an older ref.
                if (err instanceof GitRunError && !err.timedOut && err.exitCode === 1 && (err.stderr ?? '').trim() === '') {
                  return this.git(repoCwd, ['rev-parse', '--verify', `${fromBase}^{commit}`]);
                }
                throw err;
              })
            ).stdout.trim()
          : own.commit;
        if (mirror) {
          // Made here, and pushed by the mirror: a name already taken is refused as the remote refuses it.
          await this.refuseNameTakenOnRemote(repoCwd, name);
          if (!(await mirror.advance(name, null, tip))) {
            throw new VersionControlValidationError(`A branch named "${name}" already exists.`, { kind: 'branch-exists', branch: name });
          }
          return { name, isProtected: false, hasRemote: true };
        }
        await this.git(repoCwd, ['push', 'origin', `${tip}:refs/heads/${name}`]);
        await this.git(repoCwd, ['update-ref', `refs/remotes/origin/${name}`, tip]);
        return { name, isProtected: false, hasRemote: true };
      }
      const cwd = await this.repoDir(workspaceId);
      if (mirror) {
        // Made in the shared repository at the commit git would branch from,
        // and pushed by the mirror: no local head is made here to drop again,
        // and nothing waits on the remote. A working copy that is a clone of
        // its own (its commits are not in the shared repository) pushes below.
        const from = fromBase
          ? await this.revParseOrNull(cwd, `refs/heads/${fromBase}^{commit}`).then((local) => local ?? this.revParseOrNull(cwd, `refs/remotes/origin/${fromBase}^{commit}`))
          : await this.revParseOrNull(cwd, 'HEAD^{commit}');
        if (from === null) throw new VersionControlValidationError(`unknown branch: ${fromBase ?? 'HEAD'}`);
        try {
          await this.refuseNameTakenOnRemote(cwd, name);
          if (!(await mirror.advance(name, null, from))) {
            throw new VersionControlValidationError(`A branch named "${name}" already exists.`, { kind: 'branch-exists', branch: name });
          }
          return { name, isProtected: false, hasRemote: true };
        } catch (err) {
          if (!(err instanceof MirrorDoesNotHoldError)) throw err;
        }
      }
      // With no fromBase, git branches from HEAD — i.e. whichever branch the
      // user has currently checked out.
      const args = fromBase ? ['branch', name, fromBase] : ['branch', name];
      await this.git(cwd, args);
      // Publish to origin immediately. The per-branch workspace bootstrap
      // (`WorkspaceService.getOrCreateForBranch`) shells out to
      // `git clone -b <name>` against origin — without this push the next
      // navigation to the new draft's URL fails with
      // "Remote branch <name> not found in upstream origin". Roll the local
      // ref back on failure so a retry isn't blocked by "branch already exists".
      // No `-u`: the local head is dropped right below, and its upstream with it.
      try {
        await this.git(cwd, ['push', 'origin', name]);
      } catch (err) {
        await this.git(cwd, ['branch', '-D', name]).catch(() => undefined);
        throw err;
      }
      // Drop the now-vestigial local head. Under the per-branch workspace model
      // this clone's identity is its OWN branch; the new draft lives in its own
      // workspace (cloned from origin on first navigation), so this clone never
      // checks `name` out again. Leaving a local `refs/heads/<name>` here means
      // that when the draft is later deleted from a DIFFERENT workspace (which
      // removes it from origin and from that clone), this clone's local head
      // survives `fetch --prune` — `prune` only drops remote-tracking refs — and
      // the draft resurfaces in the picker as a phantom orphan that "won't
      // delete". Removing it now keeps the draft as a pure remote-tracking ref,
      // which prune cleans up like any other. The push already published it to
      // origin, so the BranchInfo below still reports `hasRemote: true`.
      await this.git(cwd, ['branch', '-D', name]).catch(() => undefined);
      // `isCurrent` removed from BranchInfo with the per-branch workspace
      // migration — the workspace's identity IS the current branch, so
      // consumers derive it from the workspaceId. No need to call
      // `currentBranch(cwd)` here anymore either.
      return {
        name,
        isProtected: false,
        hasRemote: true,
      };
    });
  }

  // `switchBranch` removed. Under the per-branch workspace model
  // (`workspaces/<encodeURIComponent(branch)>/`) the active branch IS the
  // workspace's identity — there is no "check out a different branch on this
  // workspace's clone" operation. Switching branches in the UI navigates to
  // a different workspace; the destination workspace's clone is already on
  // its branch by construction (`WorkspaceService.getOrCreateForBranch`).
  //
  // Two consequences:
  //   - The legacy `DirtyWorkingTreeError` gate this method used to throw
  //     can no longer surface as a user-facing 409.
  //   - The diff-backup reseed that used to fire here is unnecessary: a
  //     fresh per-branch workspace gets its backup seeded by the workspace
  //     bootstrap path, not by a branch switch on an existing one.

  /**
   * Delete a branch, here and on origin. Answers the tip it had — origin's
   * when origin had it, else the local head's; null when neither existed —
   * so the caller can say which commit a restore would start from.
   *
   * `expectTip`, when given, is the tip the caller's checks were made
   * against: the remote delete is then leased on it, and a branch that moved
   * since (a colleague pushed) is refused by the host rather than deleted
   * with work nobody looked at.
   */
  async deleteBranch(
    workspaceId: string,
    name: string,
    user: AuthUser,
    opts: { onlyIfNoRemote?: boolean; systemCleanup?: boolean; expectTip?: string } = {},
  ): Promise<{ lastCommit: string | null }> {
    assertValidBranchName(name);
    if (this.kb.isProtectedBranch(name)) {
      throw new ProtectedBranchError(name, 'deleting a protected branch');
    }
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const current = await this.currentBranch(cwd);
      if (current === name) {
        throw new VersionControlValidationError(
          `Cannot delete "${name}" while it's the checked-out branch.`,
        );
      }

      if (opts.systemCleanup) {
        // Internal post-merge retirement (never reachable from a route): the
        // merge that emptied this branch was itself authorized, so no
        // authorship check — the protected-branch and checked-out guards
        // above still hold.
      } else if (opts.onlyIfNoRemote) {
        // Legacy orphan-cleanup path (PR merged + remote head pruned). Skip
        // the authorship check — callers prune any orphan they encounter,
        // not just their own — but keep the "refuse if origin still has the
        // ref" safety: a present remote means the branch is still live.
        if (await this.refExists(cwd, `refs/remotes/origin/${name}`)) {
          throw new VersionControlValidationError(
            `Branch "${name}" still exists on origin — refusing to auto-prune.`,
          );
        }
      } else if (!(await this.mayDeleteBranch(workspaceId, name, user))) {
        throw new BranchAuthorshipError(name);
      }

      // Remote delete FIRST. Skip in `onlyIfNoRemote` mode (the contract is
      // local-only cleanup) and skip when origin has no such branch. Origin
      // is asked, not this clone's remote-tracking ref: a branch pushed from
      // another clone since the last fetch has no tracking ref here, and
      // trusting the cache would delete it locally while it lives on.
      // A refusal by the host — or a host that cannot be asked — fails the
      // whole delete: the local branch is untouched, so nothing is
      // half-deleted and the person can try again. Deleting locally first
      // would leave a branch that vanished here but lives on the remote —
      // and, unlike a refused write, a deleted branch has no later push to
      // reconcile it.
      let remoteTip: string | null = null;
      if (!opts.onlyIfNoRemote) {
        try {
          // A draft ahead of the remote here: what the remote holds of it is
          // older than the tip the caller read, so the delete there is held
          // to the remote's own tip. Its marks go only once the remote's
          // branch is gone (or was never there): a delete that fails leaves
          // the draft ahead, and still pushed later.
          const mirror = this.mirrorOf(name);
          const ahead = mirror !== null && (await mirror.isAhead(name));
          remoteTip = await this.originBranchTip(cwd, name);
          if (remoteTip !== null) {
            const expect = ahead ? remoteTip : opts.expectTip;
            const lease = expect ? [`--force-with-lease=refs/heads/${name}:${expect}`] : [];
            await this.git(cwd, ['push', ...lease, 'origin', '--delete', name]);
          }
          if (ahead) {
            await mirror!.forget(name);
            await this.git(cwd, ['update-ref', '-d', `refs/remotes/origin/${name}`]).catch(() => undefined);
          }
        } catch (err) {
          const detail = sanitizeError(err);
          log.warn(`the repository host refused to delete branch "${name}"; leaving it in place:`, { detail });
          throw new BranchDeleteRefusedError(name, detail);
        }
      }

      // Local delete. `-D` force-deletes even if the branch isn't "fully
      // merged" from git's POV — squash-merged PRs leave a local branch whose
      // commits don't appear on origin/<base> verbatim, but the changes are
      // in fact merged. Force is the right default for our workflow.
      //
      // Skip when no local ref exists — the picker can surface branches that
      // exist only as `refs/remotes/origin/<name>` (the user hasn't worked on
      // them locally), and "discard from origin" must still work for those.
      let localTip: string | null = null;
      if (await this.refExists(cwd, `refs/heads/${name}`)) {
        localTip = await this.revParseOrNull(cwd, `refs/heads/${name}`);
        await this.git(cwd, ['branch', '-D', name]).catch((err: unknown) => {
          // In a repository of worktrees the branch's local ref is shared, and
          // git keeps it while the branch's own workspace has it checked out.
          // Removing that workspace — which the caller does next — takes the
          // worktree and the ref with it.
          if (/checked out at|used by worktree/i.test(err instanceof Error ? err.message : String(err))) return;
          throw err;
        });
      }
      return { lastCommit: remoteTip ?? localTip };
    });
  }

  /**
   * The author-or-Admin rule for deleting `name`. The branch's author (per
   * the `<email-localpart>/...` naming convention — see `isBranchAuthoredBy`)
   * can always delete their own draft. Admins (`IAccessControl.isAdmin`)
   * can additionally clean up anyone's branch, including
   * unprefixed CLI branches like `fix/...` that have no recognisable author.
   *
   * Authorship is read by `isOwnBranch`, the one predicate the branch
   * switcher's delete button reads too. Two conventions make a branch
   * theirs: `<localpart>/…` drafts, and their `suggestions/<who>-<id8>/…`
   * prefix, which holds the Knowledge bundle the propose flow files (a user
   * resetting THEIR OWN bundle is deleting their own branch) and the drafts
   * of a person whose address has no usable localpart.
   */
  async mayDeleteBranch(_workspaceId: string, name: string, user: AuthUser): Promise<boolean> {
    // Authorship is in the branch's own name, not in which repository it is in.
    if (isOwnBranch(gitBranchOf(name), { email: user.email, id: user.id })) return true;
    return this.accessControl ? await this.accessControl.isAdmin(user.email) : false;
  }

  /**
   * Where `name` stands in this clone, read from its refs as the last fetch
   * left them (the caller fetches first): whether it exists on origin or as a
   * local head, its tip (origin's when it has one), and how many commits on
   * it — on either ref — are not on `defaultBranch`.
   *
   * The default branch is read from origin's ref, falling back to the local
   * head on a clone whose default was never pushed. A default that resolves
   * on neither throws: a count against nothing would call every commit
   * unmerged, or none.
   */
  async branchState(
    workspaceId: string,
    name: string,
    defaultBranch: string,
  ): Promise<{ exists: boolean; lastCommit: string | null; unmergedCommits: number }> {
    assertValidBranchName(name);
    assertValidBranchName(defaultBranch);
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const remote = await this.revParseOrNull(cwd, `refs/remotes/origin/${name}`);
      const local = await this.revParseOrNull(cwd, `refs/heads/${name}`);
      if (remote === null && local === null) return { exists: false, lastCommit: null, unmergedCommits: 0 };
      const base =
        (await this.revParseOrNull(cwd, `refs/remotes/origin/${defaultBranch}`)) ??
        (await this.revParseOrNull(cwd, `refs/heads/${defaultBranch}`));
      if (base === null) {
        throw new Error(`the default branch "${defaultBranch}" does not resolve in this clone`);
      }
      const tips = [remote, local].filter((sha): sha is string => sha !== null);
      const { stdout } = await this.git(cwd, ['rev-list', '--count', ...tips, `^${base}`]);
      return { exists: true, lastCommit: remote ?? local, unmergedCommits: Number(stdout.trim()) || 0 };
    });
  }

  /**
   * Whether commit `ancestor` is contained in commit `descendant`. Exit 1 is
   * git's "no"; anything else — a commit this clone does not have — throws,
   * so a caller deciding to delete on a yes never gets one by accident.
   */
  async isAncestor(workspaceId: string, ancestor: string, descendant: string): Promise<boolean> {
    const sha = /^[0-9a-f]{4,64}$/i;
    if (!sha.test(ancestor) || !sha.test(descendant)) throw new Error('isAncestor takes commit ids');
    return this.mutex.run(workspaceId, async () => this.isAncestorUnlocked(await this.repoDir(workspaceId), ancestor, descendant));
  }

  /** `isAncestor`'s body, for a caller that already holds the workspace's reservation. */
  private async isAncestorUnlocked(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
    try {
      await this.git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant]);
      return true;
    } catch (err) {
      if (err instanceof GitRunError && !err.timedOut && err.exitCode === 1) return false;
      throw err;
    }
  }

  /**
   * True iff the given ref (e.g. `refs/heads/foo`, `refs/remotes/origin/foo`)
   * exists in this workspace's clone. Wraps `git show-ref --verify --quiet`
   * — exits 0 when the ref is present, 1 with no stderr when it's missing.
   * Any other exit code / stderr means a real failure and is rethrown so
   * "ref not found" can't silently mask filesystem / repo corruption.
   *
   * `this.git()` wraps execFile failures and stores the original exit code on
   * `wrapped.exitCode` (not `.code`) — check the wrapped property name, or
   * the "ref not found" path silently becomes "rethrow every show-ref error".
   */
  private async refExists(cwd: string, ref: string): Promise<boolean> {
    try {
      await this.git(cwd, ['show-ref', '--verify', '--quiet', ref]);
      return true;
    } catch (err) {
      const exitCode = (err as { exitCode?: number })?.exitCode;
      const stderr = (err as { stderr?: string })?.stderr ?? '';
      const refNotFound = exitCode === 1 && stderr.trim() === '';
      if (refNotFound) return false;
      throw err;
    }
  }

  // `forkCurrentToDraft` removed: under the per-branch workspace model, every
  // branch IS its own workspace by construction. The "stuck on protected
  // branch with dirty edits" escape hatch this method implemented can no
  // longer occur — save=share auto-commits each write, and the user can
  // never end up with uncommitted work that needs to be carried onto a new
  // draft. Creating a draft is just `createBranch` + URL navigation to the
  // new branch's workspace.

  // `discardChanges` removed: under save=share, the working tree is never
  // dirty by design — every write goes through `LockingFilesystem`, which
  // auto-commits on lock release. There's nothing to discard. The method
  // was only meaningful when users could accumulate uncommitted edits
  // between explicit save actions.

  async commit(
    workspaceId: string,
    user: AuthUser,
    req: ShareChangesRequest,
  ): Promise<CommitAttribution> {
    const subject = req.summary?.trim();
    if (!subject) throw new VersionControlValidationError('commit summary is required');
    if (subject.length > 200) {
      throw new VersionControlValidationError('commit summary must be ≤ 200 characters');
    }
    if (subject.includes('\n')) {
      throw new VersionControlValidationError('commit summary must be a single line');
    }
    assertValidAuthor(user);

    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const branch = await this.currentBranch(cwd);

      // One-change-per-file invariant from PLAN.md: each commit must touch
      // exactly one path. Empty folders are represented via `.gitkeep`, so
      // "creating a folder" is also one file. We compute the touched set
      // unconditionally (the protected-branch gate below reuses it) and
      // refuse anything other than exactly one path before any access
      // check runs — keeps the error message stable across permission
      // outcomes.
      const { stdout: porcelain } = await this.git(cwd, [
        'status', '--porcelain=v1', '-z',
      ]);
      const touched = parsePorcelainZ(porcelain);
      if (touched.length === 0) {
        throw new VersionControlValidationError('No pending changes to commit', {
          kind: 'no-pending-changes',
        });
      }
      if (touched.length > 1) {
        throw new VersionControlValidationError(
          `Each change must affect exactly one file. ${touched.length} files are currently pending: ${touched.join(', ')}. Commit them one at a time.`,
          { kind: 'too-many-files-dirty', paths: touched },
        );
      }

      // Gate by access-control rules — but ONLY on protected branches.
      // Feature/draft branches are free-for-all: anyone can commit anything
      // because nothing canonical changes until a CR merges, and the CR's
      // approval gate (`origin/<base>` access tree) is the real security
      // boundary. Without this guard, the standard "fork to draft then
      // propose" workflow would 403 for non-admins — they can't write
      // protected, can't write the draft they forked from it either.
      if (this.kb.isProtectedBranch(branch)) {
        // Gate against the access tree as it exists at HEAD — the pre-commit
        // state. Reading from the working tree would let the user broaden
        // their own access by editing access.md alongside the change they're
        // trying to push through.
        await this.assertCanWrite(workspaceId, user.email, touched);
      }

      // Validation is **advisory**, not a gate. We still run the registered
      // commit-validation hooks (the report surfaces in logs + can drive UI
      // warnings later), but a `mustFix` result no longer blocks the commit —
      // the user's right to save their work shouldn't depend on the rest of
      // the KB being clean.
      await this.runCommitValidationHooks(
        { workspaceId, branch, paths: touched },
        (report) =>
          `[git] commit on workspace=${workspaceId} branch=${branch} landing with ${report.mustFix.length} unresolved KB validator issue(s); the editor surfaces them but commit is no longer blocked.`,
      );

      await this.git(cwd, ['add', '-A']);

      const args = [
        'commit',
        `--author=${user.name} <${user.email}>`,
        '-m',
        subject,
      ];
      if (req.description && req.description.trim()) {
        args.push('-m', req.description.trim());
      }
      args.push(...madeByArgs(user.madeBy));
      await this.git(cwd, args);
      // The commit exists from here on: reported now, before the attribution
      // read, which can fail without unmaking it — with the files the commit
      // holds, or the status listing if even that read fails.
      this.landed(workspaceId, branch, user, await this.committedPaths(cwd).catch(() => touched));

      const { stdout } = await this.git(cwd, [
        'log',
        '-1',
        '--pretty=format:%H%x00%an%x00%ae%x00%s%x00%aI',
      ]);
      const [sha, authorName, authorEmail, subj, committedAt] = stdout.split('\x00');


      return {
        sha: sha?.trim() ?? '',
        authorName: authorName ?? '',
        authorEmail: authorEmail ?? '',
        subject: subj ?? subject,
        committedAt: committedAt?.trim() ?? new Date().toISOString(),
      };
    });
  }

  /**
   * Commit a single path — bypasses the one-file-per-change guard in
   * `commit()` because the caller has already scoped the change to one
   * path (typically the lock-release flow, where the lock itself
   * guarantees the file is the only one whose edits this user owns).
   *
   * `git add <path>` then `git commit` — other dirty paths in the working
   * tree are left alone. Validation + protected-branch access gating still
   * run, since `path` could itself be an `access.md`.
   *
   * Returns `null` when the path has nothing to commit (no diff against
   * HEAD, not untracked) — keeps lock-release idempotent on "I opened the
   * editor but didn't actually change anything" flows.
   */
  /**
   * Reset the file's working-tree state to HEAD — used when a write
   * partially completed but the surrounding flow can't commit it
   * (validator was advisory so this is rare, but op-throws + push-
   * blocked-by-access-control still hit this path). Tracked files
   * `git checkout HEAD --` reverts to the committed content; untracked
   * files (a half-written new file) are deleted outright. Either way
   * the working tree returns to a clean state so the next acquirer
   * doesn't inherit half-finished bytes.
   *
   * Idempotent: a path that's already clean stays clean. Missing paths
   * are silently ignored.
   */
  async discardPath(workspaceId: string, relativePath: string): Promise<void> {
    assertValidRelativePath(relativePath);
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      // Tracked-at-HEAD? `ls-files --error-unmatch` returns 0 if so.
      let trackedAtHead = false;
      try {
        await this.git(cwd, ['ls-files', '--error-unmatch', '--', repoRelativePath]);
        trackedAtHead = true;
      } catch {
        trackedAtHead = false;
      }
      if (trackedAtHead) {
        await this.git(cwd, ['checkout', 'HEAD', '--', repoRelativePath]).catch((err) => {
          log.warn(`discardPath checkout failed for "${repoRelativePath}":`, { err });
        });
      } else {
        // Untracked new file — remove from working tree.
        const fileAbs = path.join(cwd, repoRelativePath);
        await fs.rm(fileAbs, { force: true }).catch((err) => {
          log.warn(`discardPath rm failed for "${repoRelativePath}":`, { err });
        });
      }
    });
  }

  async commitFile(
    workspaceId: string,
    user: AuthUser,
    relativePath: string,
    summary?: string,
    skipValidator?: boolean,
  ): Promise<CommitAttribution | null> {
    assertValidRelativePath(relativePath);
    assertValidAuthor(user);
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () =>
      this.commitFileUnlocked(
        workspaceId,
        await this.repoDir(workspaceId),
        user,
        relativePath,
        repoRelativePath,
        summary,
        skipValidator,
      ),
    );
  }

  /** `commitFile`'s body, for a caller that already holds the workspace's reservation. */
  private async commitFileUnlocked(
    workspaceId: string,
    cwd: string,
    user: AuthUser,
    relativePath: string,
    repoRelativePath: string,
    summary?: string,
    skipValidator?: boolean,
  ): Promise<CommitAttribution | null> {
    {
      const branch = await this.currentBranch(cwd);

      // Path-scoped status — is this specific file dirty? `--porcelain` on
      // a single path returns empty when there's nothing to commit.
      const { stdout: scoped } = await this.git(cwd, [
        'status', '--porcelain=v1', '--', repoRelativePath,
      ]);
      if (!scoped.trim()) {
        await this.assertNoBytesBesideRepo(workspaceId, cwd, relativePath, repoRelativePath);
        return null;
      }
      // Read now, while HEAD still holds the bytes this commit replaces.
      const contentEdit = this.contentEditOf(scoped);

      // **No access check at commit time.** Per the "disk is the source of
      // truth" rule, by the time content is on disk it must not be rejected.
      // The permission check that used to live here now runs at lock
      // acquisition (see `VersionControlService.acquireLock`'s
      // `assertCanWriteAtPath`), so a user can't even start editing a file
      // they lack write permission on — they never reach this commit. The
      // legacy gate could destroy a user's edits when access changed
      // mid-session; lock-time gating eliminates that destructive window.
      //
      // `GitService.commit` (the multi-file variant called by the agent's
      // `commit_change` tool) still gates at commit time because it's used
      // for files dirtied OUTSIDE the LockingFilesystem (e.g. agent
      // manual-merge resolution), where no acquireLock ran.

      // Validation is advisory; see `commit()` above for full rationale.
      // `skipValidator` is set by callers that commit content which was
      // already validated when it was first written — notably the reject
      // flow, which re-commits a pre-agent baseline. Running the validator
      // there is pure latency (it parses the whole KB and regenerates
      // `diagram.md`) for a result that's neither enforced nor surfaced.
      if (!skipValidator) {
        await this.runCommitValidationHooks(
          { workspaceId, branch, paths: [repoRelativePath] },
          (report) =>
            `[git] commitFile on workspace=${workspaceId} branch=${branch} path=${repoRelativePath} landing with ${report.mustFix.length} unresolved KB validator issue(s); commit is no longer blocked.`,
        );
      }

      await this.git(cwd, ['add', '--', repoRelativePath]);

      const subject = summary?.trim() || buildDefaultCommitSummary(repoRelativePath);
      if (subject.length > 200) {
        throw new VersionControlValidationError('commit summary must be ≤ 200 characters');
      }
      if (subject.includes('\n')) {
        throw new VersionControlValidationError('commit summary must be a single line');
      }

      // Committed WITH the pathspec, as a scoped `commitChanges` is: it records
      // this one path, so an entry something else left staged neither rides
      // along under this user's name nor makes `contentEdit` (told from this
      // path's status alone) describe a commit that holds more.
      await this.git(cwd, [
        'commit',
        `--author=${user.name} <${user.email}>`,
        '-m', subject,
        ...madeByArgs(user.madeBy),
        '--', repoRelativePath,
      ]);
      // The commit exists from here on: reported now, before the attribution
      // read, which can fail without unmaking it — with the files the commit
      // holds (the one path, as it was staged), or that path if the read fails.
      this.landed(workspaceId, branch, user, await this.committedPaths(cwd).catch(() => [repoRelativePath]));

      const { stdout } = await this.git(cwd, [
        'log',
        '-1',
        '--pretty=format:%H%x00%an%x00%ae%x00%s%x00%aI',
      ]);
      const [sha, authorName, authorEmail, subj, committedAt] = stdout.split('\x00');
      return {
        sha: sha?.trim() ?? '',
        authorName: authorName ?? '',
        authorEmail: authorEmail ?? '',
        subject: subj ?? subject,
        committedAt: committedAt?.trim() ?? new Date().toISOString(),
        ...(contentEdit ? { contentEdit } : {}),
      };
    }
  }

  /**
   * Whether the one-path change `git status` just reported (`porcelain`, its
   * `--porcelain=v1` answer for the path) is an edit of a file that was
   * already there: the fact `CommitAttribution.contentEdit` carries. Told
   * from the status code alone, so it costs no process: a tracked file
   * modified, with nothing added (`A`, `??`), removed (`D`), renamed (`R`) or
   * turned into another kind of entry (`T`). Anything else, or more than one
   * line, answers `undefined`.
   */
  private contentEditOf(porcelain: string): true | undefined {
    const lines = porcelain.split('\n').filter((l) => l.trim());
    return lines.length === 1 && /^(?: M|M |MM)$/.test(lines[0]!.slice(0, 2)) ? true : undefined;
  }

  /**
   * Atomic multi-file commit — commits the caller's batch as ONE commit
   * attributed to `user`, then returns its attribution (or null when nothing
   * in scope is dirty — idempotent re-apply). The multi-file sibling of
   * `commit()`, WITHOUT the one-file-per-change guard — the caller has
   * assembled + written + validated a batch (bulk node upload; the lock-aware
   * saves and admin roster writes via `LockingFilesystem` /
   * `AdminLockedCommits`).
   *
   * `onlyPaths` (workspace-relative) scopes staging + commit to the caller's
   * own files via git pathspecs: on the shared per-branch workspace other
   * paths may be dirty from a concurrent save whose commit is still queued,
   * and sweeping them in would land them under this caller's author/summary.
   * Omitted → the whole dirty set (`git add -A`), for flows that own the
   * workspace.
   *
   * Deliberately does NOT write file content itself — disk writes are the
   * caller's job. This is the git layer: it only stages + commits what is
   * already on disk. Caller pushes separately (mirrors `commitFile` + `push`).
   */
  async commitChanges(
    workspaceId: string,
    user: AuthUser,
    summary: string,
    onlyPaths?: string[],
  ): Promise<CommitAttribution | null> {
    return this.commitBatch(workspaceId, user, summary, onlyPaths, true);
  }

  /**
   * Commit the `access.md` files the platform itself wrote into the working
   * tree, as one commit, with no write gate: they are generated from the
   * access rules, and no person's write rule covers them. Only paths named
   * `access.md` are taken; anything else is refused before git is asked, so
   * this never carries other content past the gate. The one caller is the
   * access mirror. No route and no tool reaches it.
   */
  async commitAccessFiles(workspaceId: string, author: AuthUser, summary: string, paths: string[]): Promise<CommitAttribution | null> {
    const other = paths.find((p) => !isAccessFile(p));
    if (other !== undefined) throw new VersionControlValidationError(`"${other}" is not an access.md: only those are committed by the platform itself`);
    return this.commitBatch(workspaceId, author, summary, paths, false);
  }

  /**
   * Commit what a change-queue entry put into the working tree, as one
   * commit, with no write gate: the change was already made to the nodes,
   * by a caller that had asked the write rule, and git follows (build note
   * 22). The one caller is the change runner. A path may name a folder
   * (an entry removes or moves one as one item): it stands for every file
   * below it.
   *
   * `write` puts the files there. It runs under the same hold of the
   * checkout as the commit, and is given the branch's last commit (null when
   * it has none), so what it decided from that commit is still so. When it
   * throws, nothing is committed.
   */
  async commitQueuedChange(
    workspaceId: string,
    author: AuthUser,
    summary: string,
    paths: string[],
    write?: (head: string | null) => Promise<void>,
  ): Promise<CommitAttribution | null> {
    return this.commitBatch(workspaceId, author, summary, paths, false, true, write);
  }

  /** `commitChanges`'s body. `gated` false leaves out the protected-branch write gate (see {@link commitAccessFiles}). */
  private async commitBatch(
    workspaceId: string,
    user: AuthUser,
    summary: string,
    onlyPaths: string[] | undefined,
    gated: boolean,
    /** A path of `onlyPaths` may be a folder, holding every file below it. */
    foldersInScope = false,
    /** Puts the files into the checkout, under the hold the commit is made in (see {@link commitQueuedChange}). */
    write?: (head: string | null) => Promise<void>,
  ): Promise<CommitAttribution | null> {
    assertValidAuthor(user);
    const subject = summary?.trim();
    if (!subject) throw new VersionControlValidationError('commit summary is required');
    if (subject.length > 200) throw new VersionControlValidationError('commit summary must be ≤ 200 characters');
    if (subject.includes('\n')) throw new VersionControlValidationError('commit summary must be a single line');

    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const branch = await this.currentBranch(cwd);
      if (write) await write(await this.revParseOrNull(cwd, 'HEAD^{commit}'));

      // Nothing dirty → no-op (idempotent). Compute touched BEFORE `git add` so
      // the protected-branch gate sees the same path set `commit()` would.
      // `--untracked-files=all` lists every untracked FILE individually —
      // without it a brand-new directory shows as one `?? dir/` entry, so a
      // scoped batch creating files under a new folder would match nothing
      // against `onlyPaths` and silently no-op.
      const { stdout: porcelain } = await this.git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
      const detailed = parsePorcelainZDetailed(porcelain);
      let touched = detailed.paths;
      // Scope to the caller's own paths (see the interface doc): other files
      // may be dirty from a concurrent same-branch save whose commit is still
      // queued — sweeping them in would land them under this caller's
      // author/summary, and gate the commit on paths the caller never touched.
      // An in-scope RENAME keeps its old path too: a pathspec naming only the
      // new path records an add and strands the deletion of the old one.
      if (onlyPaths) {
        const scope = new Set(onlyPaths.map((p) => this.stripRepoPrefix(p)));
        const inScope = (p: string): boolean => {
          if (!foldersInScope) return scope.has(p);
          for (let at = p.length; at > 0; at = p.lastIndexOf('/', at - 1)) if (scope.has(p.slice(0, at))) return true;
          return false;
        };
        touched = touched.filter(inScope);
        for (const p of touched.slice()) {
          const oldPath = detailed.renameOldByNew.get(p);
          if (oldPath && !touched.includes(oldPath)) touched.push(oldPath);
        }
      }
      if (touched.length === 0) return null;

      // Protected-branch access gate (defence in depth — callers already gate at
      // lock-acquire / upload-mint, but this primitive is generic). Gate every
      // touched path against the access tree at HEAD, like `commit()`.
      if (gated && this.kb.isProtectedBranch(branch)) {
        await this.assertCanWrite(workspaceId, user.email, touched);
      }

      // Scoped → stage the batch (a brand-new file must be `add`ed before a
      // pathspec commit will know it), then commit WITH the pathspec: it
      // records exactly those paths, so neither other dirty files nor an
      // unrelated entry someone left staged can ride along.
      //
      // Both stages feed the pathspecs over STDIN (`--pathspec-from-file=-`,
      // NUL-separated) instead of argv: a several-hundred-file batch of long
      // KB paths would otherwise blow Windows' ~32K command-line limit. The
      // add is ONE spawn for the whole batch; only when git reports the ONE
      // expected miss — a fully-staged deletion (or the old half of a rename)
      // has nothing left in the worktree to match, which fails the entire
      // batched add — do we fall back to per-path adds with the same
      // tolerance, in argv-safe chunks of one path per spawn.
      if (onlyPaths) {
        const pathspecInput = touched.join('\0');
        const pathspecArgs = ['--pathspec-from-file=-', '--pathspec-file-nul'];
        const isExpectedMiss = (err: unknown): boolean => {
          // (LC_ALL=C pins the message to English.)
          const e = err as Error & { stderr?: string };
          return /did not match any files/.test(`${e.stderr ?? ''}\n${e.message}`);
        };
        try {
          await this.git(cwd, ['add', '-A', ...pathspecArgs], { input: pathspecInput });
        } catch (err) {
          // Any other add failure — index.lock contention, I/O — must abort:
          // committing without staging would record stale index content as
          // this caller's change.
          if (!isExpectedMiss(err)) throw err;
          for (const p of touched) {
            try {
              await this.git(cwd, ['add', '-A', '--', p]);
            } catch (perPathErr) {
              if (!isExpectedMiss(perPathErr)) throw perPathErr;
            }
          }
        }
        await this.git(
          cwd,
          ['commit', `--author=${user.name} <${user.email}>`, '-m', subject, ...madeByArgs(user.madeBy), ...pathspecArgs],
          { input: pathspecInput },
        );
      } else {
        await this.git(cwd, ['add', '-A']);
        await this.git(cwd, ['commit', `--author=${user.name} <${user.email}>`, '-m', subject, ...madeByArgs(user.madeBy)]);
      }

      // CONTRACT: past this point the commit EXISTS, so this method must not
      // throw — callers (writeAndCommitLocked) treat a throw as "nothing was
      // committed" and restore their pre-edit bytes, which here would publish
      // a compensating revert of a commit that DID land. The attribution read
      // is best-effort; on failure fall back to what we already know.
      // The commit exists: report it, with the files it holds — both ends of a
      // rename, every file of a new folder — or the scoped status listing if
      // that read fails. Neither the read nor the hooks can throw here.
      this.landed(workspaceId, branch, user, await this.committedPaths(cwd).catch(() => touched));
      let sha = '';
      let authorName = user.name;
      let authorEmail = user.email;
      let subj = subject;
      let committedAt = '';
      try {
        const { stdout } = await this.git(cwd, [
          'log', '-1', '--pretty=format:%H%x00%an%x00%ae%x00%s%x00%aI',
        ]);
        [sha, authorName, authorEmail, subj, committedAt] = stdout.split('\x00');
      } catch {
        // The commit landed; only its attribution read failed. Give the sha
        // one simpler second chance — callers use it as the commit id, and an
        // empty sha would make a landed change unidentifiable downstream.
        try {
          const { stdout } = await this.git(cwd, ['rev-parse', 'HEAD']);
          sha = stdout;
        } catch { /* keep the fallback attribution */ }
      }
      return {
        sha: sha?.trim() ?? '',
        authorName: authorName ?? '',
        authorEmail: authorEmail ?? '',
        subject: subj ?? subject,
        committedAt: committedAt?.trim() || new Date().toISOString(),
      };
    });
  }

  async push(
    workspaceId: string,
    user: AuthUser,
    opts?: { systemAuthorized?: boolean },
  ): Promise<void> {
    return this.mutex.run(workspaceId, async () =>
      this.pushUnlocked(workspaceId, await this.repoDir(workspaceId), user, opts),
    );
  }

  /** `push`'s body, for a caller that already holds the workspace's reservation. */
  private async pushUnlocked(
    workspaceId: string,
    cwd: string,
    user: AuthUser,
    opts?: { systemAuthorized?: boolean },
  ): Promise<void> {
    {
      const branch = await this.currentBranch(cwd);

      // Access gate fires only when pushing to a protected branch. Pushing
      // a feature/draft branch to its same-named remote can't change
      // canonical state — the PR merge gate (`origin/<base>` access tree)
      // is the real security boundary. Skipping the check here lets non-
      // admins push their drafts freely so they can propose changes via
      // PR. Gate against `origin/<branch>` — the published state — for
      // protected pushes; that's defence-in-depth against local rebases or
      // `commit-tree` shenanigans that might bypass the commit-time gate.
      // `systemAuthorized` skips the gate for flows whose ENDPOINT is the
      // authorization — plugin provisioning commits an access.md into a
      // folder that does not exist at origin yet, which this gate can only
      // ever read as "write: Admin". The provisioning service has already
      // decided the write is legitimate (unused name, exclusive create);
      // gating it here again just refuses every non-admin the product
      // promised a plugin to.
      if (this.kb.isProtectedBranch(branch) && !opts?.systemAuthorized) {
        await this.assertUnpushedCommitsMayLand(workspaceId, cwd, branch, user);
      }

      // No `-u`: it writes the upstream into the config during the push, and
      // a worktree's config is the repository's, shared by every workspace —
      // git refuses a second writer of it rather than waiting. The upstream is
      // stamped after the push instead, as one short write made as the
      // repository's administrator (see `git`).
      await this.git(cwd, ['push', 'origin', branch]);
      // The stamp is maintenance after a push that LANDED: a config the
      // repository's administrator could not write just now (a lock held by
      // another worktree's stamp) does not make the branch unpublished, and
      // reporting it as a refused push would hand a published commit to
      // recovery. Logged; the next push stamps it.
      try {
        await this.git(cwd, ['config', '--replace-all', `branch.${branch}.remote`, 'origin']);
        await this.git(cwd, ['config', '--replace-all', `branch.${branch}.merge`, `refs/heads/${branch}`]);
      } catch (err) {
        log.warn(`"${branch}" is pushed; its tracking config could not be stamped after the push:`, {
          detail: redactGitToken(err instanceof Error ? err.message : String(err), this.tokens),
        });
      }
    }
  }

  // `forcePush` method removed. The version-control layer no longer auto-force-pushes
  // as a recovery — when the cooperative `pull --rebase` + retry can't
  // reconcile, we throw `PushNeedsAgentResolutionError` and hand off to the
  // agent. The agent has git + gh CLI access and can choose to run a raw
  // `git push --force-with-lease` itself when it has determined that's the
  // correct call (i.e. it semantically merged + force-pushed, or determined
  // the displacing commits were spurious). Removing the wrapper method
  // prevents accidental reintroduction as an "easy fallback" — force-push
  // belongs in the agent's tool surface (raw CLI), not the system's
  // automatic-recovery path.

  /**
   * Attempt a local merge of `origin/<targetBranch>` into the currently-
   * checked-out branch. Used by the version-control module to auto-merge target →
   * source when a change request is opened or refreshed (PLAN §1).
   *
   * Two outcomes:
   *   - `{ kind: 'clean', alreadyUpToDate }` — merge succeeded, possibly as a
   *     no-op (`alreadyUpToDate: true`) or with a new merge commit attributed
   *     to `user` with a descriptive subject + body so reviewers can see why
   *     the merge landed without inspecting the diff.
   *   - `{ kind: 'conflicts', paths }` — `git merge` reported conflicts. The
   *     merge is aborted to leave the working tree clean before returning
   *     the conflicting paths so the caller can route to the agent for
   *     resolution.
   *
   * Requires the source branch to already be checked out and the working
   * tree clean — both refused with structured errors before any git op runs.
   */
  async mergeFromOrigin(
    workspaceId: string,
    sourceBranch: string,
    targetBranch: string,
    user: AuthUser,
  ): Promise<
    | { kind: 'clean'; alreadyUpToDate: boolean }
    | { kind: 'conflicts'; paths: string[] }
  > {
    assertValidBranchName(sourceBranch);
    assertValidBranchName(targetBranch);
    assertValidAuthor(user);
    // The one merge protocol (`mergeRefIntoCheckout`), asked for what the
    // auto-merge needs: no resolutions, the conflicted paths alone, no
    // publish. Under the per-branch workspace model the workspace IS the
    // source branch, so the checked-out guard is not asked for; nor is the
    // dirty-tree one — save=share keeps the tree clean before an auto-merge,
    // and a dirty one is an upstream bug `statusInternal` already logs.
    return this.mutex.run(workspaceId, async () => {
      const merge = {
        subject: `Refresh ${gitBranchOf(sourceBranch)} from ${gitBranchOf(targetBranch)}`,
        body:
          `Workflow auto-merge: incorporates the latest ${gitBranchOf(targetBranch)} into ${gitBranchOf(sourceBranch)} ` +
          `as part of opening or refreshing a change request. ` +
          `Conflicts (if any) would have been surfaced to the caller before this commit landed; ` +
          `none were detected, so the merge applied cleanly.`,
        resolutions: new Map<string, MergeResolution>(),
        describeConflicts: false,
      };
      // A draft with no checkout is merged in the repository, and published by the merge itself.
      const place = await this.refsPlace(workspaceId);
      const outcome = place.own
        ? await this.mergeRefInStore(workspaceId, place.cwd, place.own.commit, sourceBranch, targetBranch, user, merge)
        : await this.mergeRefIntoCheckout(workspaceId, await this.repoDir(workspaceId), sourceBranch, targetBranch, user, { ...merge, guardCheckout: false });
      if (outcome.kind === 'conflicts') return { kind: 'conflicts' as const, paths: outcome.unresolved };
      return { kind: 'clean' as const, alreadyUpToDate: outcome.kind === 'nothing-to-merge' };
    });
  }

  /** The most of one side of a conflicted file that travels in an answer; past it the side is read by the caller instead. */
  private static readonly CONFLICT_SIDE_MAX_CHARS = 200_000;

  async mergeIntoBranch(
    workspaceId: string,
    branch: string,
    fromBranch: string,
    user: AuthUser,
    opts: {
      subject: string;
      body: string;
      resolutions?: MergeResolution[];
      publish?: (ops: ReservedPushOps) => Promise<void>;
      authorizeResolutions?: (merge: { ours: string; theirs: string }) => Promise<void>;
    },
  ): Promise<MergeIntoBranchOutcome> {
    assertValidBranchName(branch);
    assertValidBranchName(fromBranch);
    assertValidAuthor(user);
    if (/\n\s*\n/.test(opts.subject)) {
      throw new VersionControlValidationError('merge commit subject must be a single paragraph');
    }
    // Every resolution names a repository path; which of them are conflicted
    // is only known inside the merge, where they are matched exactly.
    const resolutions = new Map<string, MergeResolution>();
    // A resolution writes a file on the branch: it is somebody's to
    // authorize, and a caller that brings none writes nothing (closed).
    if ((opts.resolutions?.length ?? 0) > 0 && typeof opts.authorizeResolutions !== 'function') {
      throw new Error('mergeIntoBranch: resolutions need an `authorizeResolutions` to be asked inside the merge');
    }
    for (const r of opts.resolutions ?? []) {
      assertValidRelativePath(r.path);
      const p = this.stripRepoPrefix(r.path);
      const ways = [r.content !== undefined, r.choose !== undefined].filter(Boolean).length;
      if (ways !== 1) {
        throw new VersionControlValidationError(`resolution for "${p}": give either \`content\` or \`choose\`, not ${ways === 0 ? 'neither' : 'both'}`);
      }
      if (r.choose !== undefined && !['ours', 'theirs', 'delete'].includes(r.choose)) {
        throw new VersionControlValidationError(`resolution for "${p}": \`choose\` is \`ours\`, \`theirs\` or \`delete\``);
      }
      if (resolutions.has(p)) throw new VersionControlValidationError(`"${p}" is resolved twice`);
      resolutions.set(p, { ...r, path: p });
    }
    return this.mutex.run(workspaceId, async () => {
      // A draft with no checkout is merged in the repository. Its merge is
      // published by the merge itself (there is no local commit for a push
      // policy to carry), so `publish` is the checkout's alone.
      const place = await this.refsPlace(workspaceId);
      if (place.own) {
        return this.mergeRefInStore(workspaceId, place.cwd, place.own.commit, branch, fromBranch, user, {
          subject: opts.subject,
          body: opts.body,
          resolutions,
          describeConflicts: true,
          authorizeResolutions: opts.authorizeResolutions,
        });
      }
      return this.mergeRefIntoCheckout(workspaceId, await this.repoDir(workspaceId), branch, fromBranch, user, {
        subject: opts.subject,
        body: opts.body,
        resolutions,
        guardCheckout: true,
        describeConflicts: true,
        publish: opts.publish,
        authorizeResolutions: opts.authorizeResolutions,
      });
    });
  }

  /**
   * THE merge of `origin/<fromBranch>` into the checkout at `cwd` — what
   * `mergeFromOrigin` (the change-request auto-merge) and `mergeIntoBranch`
   * (the agent's update) both run. The caller holds the workspace's
   * reservation. `--no-commit --no-ff`, so the commit is authored as `user`
   * and the record of what was merged is never fast-forwarded past.
   *
   * The checkout is never left mid-merge, whatever happens: every exit after
   * `git merge` has started — a conflict described, a resolution refused or
   * failed, a commit or a publish that failed — runs `merge --abort` first,
   * and an abort that itself fails is reported, never swallowed, because a
   * checkout stuck in a merge is what breaks the commit worker and every
   * later operation on the branch.
   *
   * `publish` runs over the merge commit inside this same reservation, so no
   * save or sync can land between the commit and its push; it is the
   * caller's push policy (the version-control service's `pushWithRecovery`: one replay onto
   * the moved branch with the merge kept, `--rebase-merges`, then the typed
   * hand-off) over this checkout's own unlocked moves.
   */
  private async mergeRefIntoCheckout(
    workspaceId: string,
    cwd: string,
    branch: string,
    fromBranch: string,
    user: AuthUser,
    opts: {
      subject: string;
      body: string;
      resolutions: Map<string, MergeResolution>;
      /** Refuse a checkout that is not on `branch`, or holds uncommitted edits. */
      guardCheckout: boolean;
      /** Carry every conflicted file's sides in the answer; else the paths alone. */
      describeConflicts: boolean;
      /** Run over the merge commit inside the reservation, with the pushes it may make. */
      publish?: (ops: ReservedPushOps) => Promise<void>;
      /**
       * Decide whether the caller may settle the paths the resolutions name,
       * given the two commits the merge is actually between — asked INSIDE
       * the reservation, after the fetch and BEFORE the merge touches the
       * checkout: the source rules read are those of the commit being
       * merged, not of a tracking ref from before it moved, and the
       * checkout's are the branch's own commit (`ours`), clean — never a
       * tree mid-merge, where a rule file's conflict markers or merged
       * content would decide. Throwing refuses before anything is written.
       */
      authorizeResolutions?: (merge: { ours: string; theirs: string }) => Promise<void>;
    },
  ): Promise<MergeIntoBranchOutcome> {
    const theirsRef = `refs/remotes/origin/${fromBranch}`;
    if (opts.guardCheckout) {
      const checkedOut = await this.currentBranch(cwd);
      if (checkedOut !== branch) {
        throw new VersionControlValidationError(`the workspace is on "${checkedOut}", not on "${branch}"`);
      }
      // A merge rewrites tracked files. Edits still on their way to a commit
      // (a save the worker has not landed) would be swept into the merge
      // commit under this user's name, or lost under the merge's version.
      const { stdout: dirty } = await this.git(cwd, ['status', '--porcelain=v1', '-z']);
      if (parsePorcelainZ(dirty).length > 0) {
        throw new VersionControlDomainError(
          `"${branch}" has edits that are not committed yet. Try again once they are saved.`,
          409,
          { kind: 'branch-busy', branch },
        );
      }
    }
    // `git merge`/`git commit` need a committer identity (see `mergeChangeRequest`).
    await this.git(cwd, ['config', 'user.name', BOT_NAME]);
    await this.git(cwd, ['config', 'user.email', BOT_EMAIL]);
    // The published tip, explicitly: a bare `fetch origin <branch>` updates
    // the tracking ref only as far as `remote.origin.fetch` allows, and a
    // stale ref would hide exactly the conflicts this merge exists to surface.
    await this.fetchPublishedTip(cwd, fromBranch, theirsRef);
    const ours = (await this.git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    // The COMMIT the merge is of, from here on — never the ref it was read
    // from: the repository's refs are shared by every worktree and moved by
    // every fetch (the timer's sync, another workspace's merge), so what is
    // authorized, merged, described and recorded is this one sha.
    const theirs = (await this.git(cwd, ['rev-parse', theirsRef])).stdout.trim();
    // Resolutions are authorized here, on the clean checkout at `ours` with
    // `theirs` fetched, before the merge changes a single file. Which of
    // them are conflicted is matched after the merge; a stray one is refused.
    if (opts.resolutions.size > 0 && opts.authorizeResolutions) await opts.authorizeResolutions({ ours, theirs });
    // A merge with nothing to settle leaves no resolution a place to go: one
    // supplied anyway names a path that is not conflicted, and is refused as
    // such rather than dropped on the floor behind a published merge.
    const noConflictsFor = (): VersionControlValidationError =>
      new VersionControlValidationError(
        `nothing conflicted, so nothing is resolved here: ${[...opts.resolutions.keys()].join(', ')}.`,
        { kind: 'not-conflicted', paths: [...opts.resolutions.keys()] },
      );
    // Nothing to merge is a question of ANCESTRY, not of content: a source
    // the branch already reaches is merged; one it does not reach is merged
    // in even when the two trees are identical, so the branch records that
    // it holds the source's history and stops reading as behind it.
    if (await this.isAncestorUnlocked(cwd, theirs, ours)) {
      if (opts.resolutions.size > 0) throw noConflictsFor();
      return { kind: 'nothing-to-merge', sha: ours, from: fromBranch };
    }

    try {
      await this.git(cwd, ['merge', '--no-commit', '--no-ff', theirs]);
    } catch (err) {
      // A conflict, or another failure: either way the merge may be on disk
      // from here on, and every exit below undoes it.
      return this.settleMerge(workspaceId, cwd, async () => {
        const conflicted = await this.conflictedPaths(cwd);
        if (conflicted.length === 0) {
          throw new Error(
            `git merge failed without detectable conflicts: ${redactGitToken(
              err instanceof Error ? err.message : String(err),
              this.tokens,
            )}`,
          );
        }
        const stray = [...opts.resolutions.keys()].filter((p) => !conflicted.includes(p));
        if (stray.length > 0) {
          // Only a conflicted path is written by a resolution: anything else
          // is an ordinary write, which goes through the file tools and their
          // locks. Refused whole, before any resolution is applied — naming
          // the caller's own paths only, never the conflicted set (which the
          // caller is told of, cut to what they may read, by the answer).
          throw new VersionControlValidationError(
            `not conflicted, so not resolved here: ${stray.join(', ')}.`,
            { kind: 'not-conflicted', paths: stray },
          );
        }
        const unresolved = conflicted.filter((p) => !opts.resolutions.has(p));
        if (unresolved.length > 0) {
          // Described while the merge is on disk — the three stages and the
          // marked-up working copy exist only then — and undone (by
          // `settleMerge`) before the answer leaves the reservation.
          const mergeBase = await this.git(cwd, ['merge-base', ours, theirs])
            .then((r) => r.stdout.trim() || null)
            .catch(() => null);
          const files: ConflictedFile[] = [];
          if (opts.describeConflicts) for (const p of conflicted) files.push(await this.describeConflict(cwd, p));
          return { done: false, outcome: { kind: 'conflicts', from: fromBranch, mergeBase, ours, theirs, files, unresolved } };
        }
        for (const p of conflicted) await this.applyResolution(cwd, opts.resolutions.get(p)!);
        const still = await this.conflictedPaths(cwd);
        if (still.length > 0) throw new Error(`still conflicted after the resolutions were applied: ${still.join(', ')}`);
        return {
          done: true,
          outcome: await this.commitMerge(workspaceId, cwd, branch, fromBranch, user, opts, conflicted),
        };
      });
    }
    // A clean merge: committed whatever it staged — an empty diff (the two
    // sides made the same change) is still the source's history joined.
    return this.settleMerge(workspaceId, cwd, async () => {
      if (opts.resolutions.size > 0) throw noConflictsFor();
      return { done: true, outcome: await this.commitMerge(workspaceId, cwd, branch, fromBranch, user, opts, []) };
    });
  }


  /**
   * THE merge of `origin/<fromBranch>` into a draft that has NO checkout,
   * made in the repository (`store-merge.ts`): the protocol of
   * {@link mergeRefIntoCheckout}, step for step, with nothing on a disk.
   * `ours` is the draft's published tip, which is all of it: its saves are
   * made its commits before any merge (the caller waits for them, as it waits
   * for a checkout's queued commits).
   *
   * A conflict is described from what git says each side holds; nothing is
   * left to undo, since nothing was started. Resolutions are laid into the
   * merged tree. The commit is published at once, to the draft's branch and
   * only if the branch still stands where the merge was made: a draft that
   * moved meanwhile is answered `branch-busy`, with nothing merged, and the
   * caller asks again. There is no commit left "saved locally": a draft with
   * no checkout has no local.
   */
  private async mergeRefInStore(
    workspaceId: string,
    cwd: string,
    ours: string,
    branch: string,
    fromBranch: string,
    user: AuthUser,
    opts: {
      subject: string;
      body: string;
      resolutions: Map<string, MergeResolution>;
      describeConflicts: boolean;
      authorizeResolutions?: (merge: { ours: string; theirs: string }) => Promise<void>;
    },
  ): Promise<MergeIntoBranchOutcome> {
    const theirsRef = `refs/remotes/origin/${fromBranch}`;
    // The published tip, explicitly, as the checkout's merge fetches it.
    await this.fetchPublishedTip(cwd, fromBranch, theirsRef);
    const theirs = (await this.git(cwd, ['rev-parse', theirsRef])).stdout.trim();
    if (opts.resolutions.size > 0 && opts.authorizeResolutions) await opts.authorizeResolutions({ ours, theirs });
    const noConflictsFor = (): VersionControlValidationError =>
      new VersionControlValidationError(
        `nothing conflicted, so nothing is resolved here: ${[...opts.resolutions.keys()].join(', ')}.`,
        { kind: 'not-conflicted', paths: [...opts.resolutions.keys()] },
      );
    if (await this.isAncestorUnlocked(cwd, theirs, ours)) {
      if (opts.resolutions.size > 0) throw noConflictsFor();
      return { kind: 'nothing-to-merge', sha: ours, from: fromBranch };
    }
    const merged = await mergeInStore(this.gitRunner, cwd, ours, theirs);
    const conflicted = merged.conflicts.map((c) => c.path);
    let tree = merged.tree;
    if (conflicted.length === 0) {
      if (opts.resolutions.size > 0) throw noConflictsFor();
    } else {
      const stray = [...opts.resolutions.keys()].filter((p) => !conflicted.includes(p));
      if (stray.length > 0) {
        throw new VersionControlValidationError(`not conflicted, so not resolved here: ${stray.join(', ')}.`, { kind: 'not-conflicted', paths: stray });
      }
      const unresolved = conflicted.filter((p) => !opts.resolutions.has(p));
      if (unresolved.length > 0) {
        const mergeBase = await this.git(cwd, ['merge-base', ours, theirs])
          .then((r) => r.stdout.trim() || null)
          .catch(() => null);
        const files: ConflictedFile[] = [];
        if (opts.describeConflicts) for (const c of merged.conflicts) files.push(await this.describeStoreConflict(cwd, merged.tree, ours, c));
        return { kind: 'conflicts', from: fromBranch, mergeBase, ours, theirs, files, unresolved };
      }
      const settlements: StoreSettlement[] = [];
      for (const c of merged.conflicts) settlements.push(await this.storeSettlementOf(cwd, c, opts.resolutions.get(c.path)!));
      tree = await settleInTree(this.gitRunner, cwd, merged.tree, settlements);
    }
    const sha = await commitInStore(
      this.gitRunner,
      cwd,
      tree,
      [ours, theirs],
      { author: { name: user.name, email: user.email }, committer: { name: BOT_NAME, email: BOT_EMAIL } },
      withMadeBy(`${opts.subject}\n\n${opts.body}\n`, user.madeBy),
    );
    // Published only onto the tip the merge was made on: the remote refuses
    // it when the draft moved meanwhile, and nothing is merged.
    const busy = (): VersionControlDomainError =>
      new VersionControlDomainError(`"${branch}" changed while it was being merged. Nothing was merged; try again.`, 409, { kind: 'branch-busy', branch });
    const mirror = this.mirrorOf(branch);
    if (mirror) {
      // Moved here, only from the tip the merge was made on, and pushed by the mirror.
      if (!(await mirror.advance(branch, ours, sha))) throw busy();
    } else {
      try {
        await this.git(cwd, ['push', `--force-with-lease=refs/heads/${branch}:${ours}`, 'origin', `${sha}:refs/heads/${branch}`]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!GitService.MOVED_TIP_REFUSAL.test(msg)) throw err;
        throw busy();
      }
      // What the remote now holds, so every read of the draft is at it; the next fetch says the same.
      await this.noteDraftTip(cwd, branch, sha, ours);
    }
    const { stdout: changed } = await this.git(cwd, ['diff-tree', '-r', '--name-only', '--no-renames', '-z', ours, sha]);
    this.landed(workspaceId, branch, user, changed.split('\0').filter(Boolean));
    return { kind: 'merged', sha, from: fromBranch, resolvedPaths: conflicted };
  }

  /**
   * A push refused because the branch is no longer at the commit the push was
   * made on: the lease's own refusal, or a plain non-fast-forward. Git names
   * each in brackets after the ref. A refusal of the host's own (a protected
   * branch, a hook that declined) is not one, and is passed on as it is.
   */
  private static readonly MOVED_TIP_REFUSAL = /\((?:stale info|non-fast-forward|fetch first)\)/i;

  /**
   * After a publish made in the repository: the draft's remote-tracking ref
   * says what the remote now holds, so every read and the next merge are at
   * it. When it is no longer at the old tip (a fetch moved it meanwhile), the
   * branch is fetched instead of written over. A failure of that too is
   * logged: the ref then trails the remote until the next fetch, and a commit
   * made on the old tip meanwhile is refused by the lease, never published.
   */
  private async noteDraftTip(cwd: string, branch: string, sha: string, from: string): Promise<void> {
    const ref = `refs/remotes/origin/${branch}`;
    try {
      await this.git(cwd, ['update-ref', ref, sha, from]);
    } catch {
      await this.git(cwd, ['fetch', '--no-write-fetch-head', 'origin', `+refs/heads/${branch}:${ref}`]).catch((err: unknown) => {
        log.warn(`the published tip of "${branch}" could not be noted here; the next fetch notes it:`, { err });
      });
    }
  }

  /** One conflicted path of a merge in the repository, as {@link describeConflict} answers one of a merge on disk. */
  private async describeStoreConflict(cwd: string, mergedTree: string, oursCommit: string, c: StoreConflict): Promise<ConflictedFile> {
    const truncated: NonNullable<ConflictedFile['truncated']> = [];
    const text = async (name: 'base' | 'ours' | 'theirs' | 'merged', side: { mode: string; id: string } | null): Promise<string | null> => {
      if (side === null) return null;
      // A link is not followed, on either side or in the merged file: it is read at the commit instead.
      if (side.mode === '120000') {
        truncated.push(name);
        return null;
      }
      const bytes = (await this.gitRunner.run(cwd, ['cat-file', 'blob', side.id], { encoding: 'buffer' })).stdout;
      return this.carriedText(bytes, () => truncated.push(name));
    };
    const base = await text('base', c.base);
    const ours = await text('ours', c.ours);
    const theirs = await text('theirs', c.theirs);
    // What a checkout would hold of the file mid-merge: git's markers, or one
    // side whole. A checkout names the draft's side `HEAD` in its markers; the
    // repository's merge names it by its commit, so it is named as a checkout names it.
    const marked = await text('merged', await entryInTree(this.gitRunner, cwd, mergedTree, c.path));
    const merged = marked === null ? null : marked.split(`<<<<<<< ${oursCommit}\n`).join('<<<<<<< HEAD\n');
    return { path: c.path, base, ours, theirs, merged, ...(truncated.length > 0 ? { truncated } : {}) };
  }

  /** How one conflicted path is settled in the merged tree, as {@link applyResolution} settles one on disk. */
  private async storeSettlementOf(cwd: string, c: StoreConflict, r: MergeResolution): Promise<StoreSettlement> {
    if (r.content !== undefined) {
      const { stdout } = await this.gitRunner.run(cwd, ['hash-object', '-w', '--stdin'], { input: r.content });
      // A path that was a link on a side is written as a file, never through the link.
      const mode = [c.ours?.mode, c.theirs?.mode].find((m) => m !== undefined && m !== '120000') ?? '100644';
      return { path: c.path, mode, id: stdout.trim() };
    }
    if (r.choose === 'delete') return { path: c.path, remove: true };
    // `ours`/`theirs`: that side's file as it is, byte for byte; a side with no file there removes it.
    const side = r.choose === 'ours' ? c.ours : c.theirs;
    return side === null ? { path: c.path, remove: true } : { path: c.path, mode: side.mode, id: side.id };
  }

  /**
   * Whether the workspace's branch has no checkout: what it holds is its
   * published tip, and a change to it is made in the repository
   * ({@link restorePathsInStore}, the store merges).
   */
  async hasNoCheckout(workspaceId: string): Promise<boolean> {
    return (await this.refsPlace(workspaceId)).own !== null;
  }

  /**
   * On a draft with NO checkout: make each of `paths` what the commit
   * `fromRef` holds there (a file it does not hold is removed), as ONE
   * commit by `user` on the draft's published tip, published at once.
   * `fromRef` is one commit for every path, or says the commit of each
   * (files of one draft that go back to different commits, still in one
   * commit: published whole or not at all). What
   * a checkout does with `restorePathFromRef`, a commit and a push: taking
   * a file out of a change request.
   *
   * Answers the commit, or null when the draft already holds every path as
   * `fromRef` does (nothing to commit). Published only onto the tip it was
   * made on: a draft that moved meanwhile is answered `branch-busy`, with
   * nothing changed.
   */
  async restorePathsInStore(
    workspaceId: string,
    fromRef: string | ((repoRelativePath: string) => string),
    repoRelativePaths: readonly string[],
    user: AuthUser,
    message: string,
  ): Promise<string | null> {
    assertValidAuthor(user);
    for (const p of repoRelativePaths) assertValidRelativePath(p);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, own } = await this.refsPlace(workspaceId);
      if (!own) throw new Error(`restorePathsInStore: ${workspaceId} has a checkout; its files are restored there`);
      const ours = own.commit;
      const refOf = typeof fromRef === 'string' ? () => fromRef : fromRef;
      const commits = new Map<string, string>();
      const commitOf = async (ref: string): Promise<string> => {
        let commit = commits.get(ref);
        if (commit === undefined) {
          commit = (await this.git(cwd, ['rev-parse', '--verify', `${ref}^{commit}`])).stdout.trim();
          commits.set(ref, commit);
        }
        return commit;
      };
      const settlements: StoreSettlement[] = [];
      for (const p of repoRelativePaths) {
        const there = await entryInTree(this.gitRunner, cwd, await commitOf(refOf(p)), p);
        settlements.push(there === null ? { path: p, remove: true } : { path: p, mode: there.mode, id: there.id });
      }
      const before = (await this.git(cwd, ['rev-parse', `${ours}^{tree}`])).stdout.trim();
      const tree = await settleInTree(this.gitRunner, cwd, before, settlements);
      if (tree === before) return null;
      const sha = await commitInStore(
        this.gitRunner,
        cwd,
        tree,
        [ours],
        { author: { name: user.name, email: user.email }, committer: { name: BOT_NAME, email: BOT_EMAIL } },
        withMadeBy(message, user.madeBy),
      );
      const busy = (): VersionControlDomainError =>
        new VersionControlDomainError(`"${own.branch}" changed while this was being saved. Nothing was changed; try again.`, 409, { kind: 'branch-busy', branch: own.branch });
      const mirror = this.mirrorOf(own.branch);
      if (mirror) {
        if (!(await mirror.advance(own.branch, ours, sha))) throw busy();
      } else {
        try {
          await this.git(cwd, ['push', `--force-with-lease=refs/heads/${own.branch}:${ours}`, 'origin', `${sha}:refs/heads/${own.branch}`]);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!GitService.MOVED_TIP_REFUSAL.test(msg)) throw err;
          throw busy();
        }
        await this.noteDraftTip(cwd, own.branch, sha, ours);
      }
      this.landed(workspaceId, own.branch, user, [...repoRelativePaths]);
      return sha;
    });
  }

  /**
   * Whether `origin/<fromBranch>` would merge into the draft `branch`
   * without a conflict, asked with nothing merged: the conflicted paths
   * (none for a clean merge). For a draft with no checkout only, whose
   * published tip is all of it. What opening a change request asks, so the
   * draft does not move for it.
   */
  async conflictsOfMergeInStore(workspaceId: string, fromBranch: string): Promise<string[]> {
    assertValidBranchName(fromBranch);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, own: store } = await this.refsPlace(workspaceId);
      if (!store) throw new Error(`conflictsOfMergeInStore: ${workspaceId} has a checkout; its merge is made there`);
      const theirsRef = `refs/remotes/origin/${fromBranch}`;
      await this.fetchPublishedTip(cwd, fromBranch, theirsRef);
      const theirs = (await this.git(cwd, ['rev-parse', theirsRef])).stdout.trim();
      if (await this.isAncestorUnlocked(cwd, theirs, store.commit)) return [];
      return (await mergeInStore(this.gitRunner, cwd, store.commit, theirs)).conflicts.map((c) => c.path);
    });
  }

  /**
   * Run `work` while a merge may be on disk, and leave none: an answer with
   * `done: false` (a conflict described, nothing to merge) is aborted before
   * it is returned, and a failure anywhere in `work` is aborted before it is
   * rethrown. A commit that landed (`done: true`) needs no abort. An abort
   * that fails while a merge is still in progress is the one thing never
   * swallowed: it is reported with the failure it followed.
   */
  private async settleMerge(
    workspaceId: string,
    cwd: string,
    work: () => Promise<{ done: boolean; outcome: MergeIntoBranchOutcome }>,
  ): Promise<MergeIntoBranchOutcome> {
    let result: { done: boolean; outcome: MergeIntoBranchOutcome };
    try {
      result = await work();
    } catch (err) {
      await this.abortMerge(workspaceId, cwd, err);
      throw err;
    }
    if (!result.done) await this.abortMerge(workspaceId, cwd);
    return result.outcome;
  }

  /**
   * `git merge --abort`, and proof that nothing is left: a failed abort with
   * no `MERGE_HEAD` is the benign "no merge to abort"; one that leaves
   * `MERGE_HEAD` behind is thrown (wrapping `after`, the failure that led
   * here, when there is one), because the checkout is now stuck.
   *
   * The branch's access model is dropped either way: the merge's bytes were
   * on disk and are taken off it (or left there) with nothing reported, and
   * a model built meanwhile would keep rules of a merge that never landed.
   */
  private async abortMerge(workspaceId: string, cwd: string, after?: unknown): Promise<void> {
    try {
      await this.git(cwd, ['merge', '--abort']);
      return;
    } catch (abortErr) {
      const merging = await this.refExists(cwd, 'MERGE_HEAD').catch(() => true);
      if (!merging) return;
      const detail = redactGitToken(abortErr instanceof Error ? abortErr.message : String(abortErr), this.tokens);
      log.error(`a merge in ${cwd} could not be undone; the checkout is left mid-merge:`, { detail });
      const lead = after === undefined ? 'the merge could not be undone' : `${after instanceof Error ? after.message : String(after)}; and the merge could not be undone`;
      throw new Error(`${lead}: ${detail}`, { cause: after ?? abortErr });
    }
  }

  /** The merge commit, as `user`, and its publish when asked for. The caller settles a failure. */
  private async commitMerge(
    workspaceId: string,
    cwd: string,
    branch: string,
    fromBranch: string,
    user: AuthUser,
    opts: { subject: string; body: string; publish?: (ops: ReservedPushOps) => Promise<void> },
    resolvedPaths: string[],
  ): Promise<MergeIntoBranchOutcome> {
    // What this merge brings onto the branch: the index holds the merged tree.
    // NUL-delimited and with renames as a delete plus an add, so every path is
    // named verbatim, both ends of a rename included.
    const { stdout: merged } = await this.git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z']);
    await this.git(cwd, ['commit', `--author=${user.name} <${user.email}>`, '-m', opts.subject, '-m', opts.body, ...madeByArgs(user.madeBy)]);
    this.landed(workspaceId, branch, user, merged.split('\0').filter(Boolean));
    // The publish runs here, inside the reservation the merge was made in,
    // over this checkout's own push and pull-rebase (the merge kept as a
    // merge) — the caller's policy, the git layer's moves. Whatever it
    // throws leaves the merge commit on the branch locally; a replay that
    // conflicts aborts itself (`rebaseOntoRemote`), so the checkout is clean.
    if (opts.publish) {
      await opts.publish({
        push: () => this.pushUnlocked(workspaceId, cwd, user),
        pullRebase: () => this.pullUnlocked(workspaceId, cwd, { preserveMerges: true }),
      });
    }
    // Read AFTER the publish: a push the host rejected is retried with the
    // local commits replayed onto the moved branch, which gives the merge
    // commit a new id — the one that is now the published tip.
    const sha = (await this.git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    return { kind: 'merged', sha, from: fromBranch, resolvedPaths };
  }

  /**
   * One conflicted path as the merge on disk has it: the three index stages
   * (base, ours, theirs) and the working copy with git's markers. A side that
   * is not there (a delete on that side) is null; one that is not text or too
   * large to carry is left out and marked, for the caller to read at the
   * commit instead. Read while the merge is on disk — the stages exist only
   * then.
   */
  private async describeConflict(cwd: string, repoRelativePath: string): Promise<ConflictedFile> {
    const truncated: NonNullable<ConflictedFile['truncated']> = [];
    const side = async (name: 'base' | 'ours' | 'theirs', stage: 1 | 2 | 3): Promise<string | null> => {
      let bytes: Buffer;
      try {
        bytes = (await this.gitRunner.run(cwd, ['show', `:${stage}:${repoRelativePath}`], { encoding: 'buffer' })).stdout;
      } catch (err) {
        // ONLY a stage git says is not there is a side that has no file (that
        // side deleted it; the base never had it). Anything else — a deadline,
        // a repository failure — is not "deleted", and reporting it as such
        // would have a resolver drop a file over a hiccup.
        const msg = (err as { stderr?: string }).stderr ?? (err instanceof Error ? err.message : String(err));
        if (/is in the index, but not at stage|does not exist in|exists on disk, but not in|invalid object name/i.test(msg)) return null;
        throw err;
      }
      return this.carriedText(bytes, () => truncated.push(name));
    };
    const base = await side('base', 1);
    const ours = await side('ours', 2);
    const theirs = await side('theirs', 3);
    let merged: string | null = null;
    // The working copy is read from disk, so it is read only where that
    // stays inside the checkout: a link (the path itself, or a folder on
    // the way to it) is never followed — the side is left out instead.
    const file = path.join(cwd, repoRelativePath);
    const leaf = await lstatOrNull(file);
    if (leaf?.isSymbolicLink() || (await linkedAncestor(cwd, path.dirname(file))) !== null) {
      truncated.push('merged');
    } else {
      try {
        merged = this.carriedText(await fs.readFile(file), () => truncated.push('merged'));
      } catch (err) {
        if (!isAbsence(err)) throw err;
      }
    }
    return { path: repoRelativePath, base, ours, theirs, merged, ...(truncated.length > 0 ? { truncated } : {}) };
  }

  /**
   * `bytes` as text when they are text by the one rule every reader applies
   * (`utf8Text`: no NUL, valid UTF-8, BOM kept) and small enough to carry;
   * else null, and `left` is told.
   */
  private carriedText(bytes: Buffer, left: () => void): string | null {
    const text = bytes.length > GitService.CONFLICT_SIDE_MAX_CHARS ? null : utf8Text(bytes);
    if (text === null) left();
    return text;
  }

  /**
   * Settle one conflicted path on disk and in the index, as the resolution
   * says. `r.path` is one the merge itself listed as conflicted (matched
   * exactly by the caller), so it is a path git owns inside the checkout.
   * A side kept whole is restored by git from its index stage, byte for
   * byte — never through a text decoding — so a binary file survives it.
   */
  private async applyResolution(cwd: string, r: MergeResolution): Promise<void> {
    const file = path.join(cwd, r.path);
    // Written and removed where that stays inside the checkout: a folder on
    // the way that is a link is refused, and a path that is itself a link is
    // replaced as a path (the link removed first), never written through.
    if ((await linkedAncestor(cwd, path.dirname(file))) !== null) {
      throw new VersionControlValidationError(`"${r.path}" is reached through a link, so it is not resolved here`);
    }
    if (r.content !== undefined) {
      if ((await lstatOrNull(file))?.isSymbolicLink()) await fs.unlink(file);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, r.content, 'utf-8');
      await this.git(cwd, ['add', '--', r.path]);
      return;
    }
    if (r.choose === 'delete') {
      // `rm` removes a link itself, never what it points at.
      await fs.rm(file, { force: true });
      await this.git(cwd, ['add', '-A', '--', r.path]);
      return;
    }
    // `ours`/`theirs`: git checks that side's stage out as it is. A side with
    // no stage (deleted there) is "does not have our/their version": the
    // file goes.
    try {
      await this.git(cwd, ['checkout', r.choose === 'ours' ? '--ours' : '--theirs', '--', r.path]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/does not have (our|their) version/i.test(msg)) throw err;
      await fs.rm(file, { force: true });
    }
    await this.git(cwd, ['add', '-A', '--', r.path]);
  }

  async readFileAtBranch(
    workspaceId: string,
    relativePath: string,
    branch: string,
    authorize?: (commits: string[]) => Promise<void>,
  ): Promise<{ sha: string; ref: string; content: string | null }> {
    assertValidRelativePath(relativePath);
    assertValidBranchName(branch);
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, own } = await this.refsPlace(workspaceId);
      // The PUBLISHED tip: what the branch's own workspace holds and has not
      // shared is nobody else's to read, so `origin/<branch>` comes first and
      // the local head serves only a branch origin does not have.
      const { ref, sha } = await this.resolvePublishedBranch(cwd, branch, own);
      // The caller's verdict, at every commit the branch resolves to here
      // (the served one first), BEFORE anything is said about the path at
      // it: a refusal that names what the path is (a folder) is an answer
      // about content the caller may not read.
      if (authorize) await authorize(await this.branchCommits(cwd, branch, sha, own));
      // Per file, as every history read: a folder's content at a commit is
      // every child's, which the per-file gate never checked.
      await this.assertNotTreeAtRef(cwd, sha, repoRelativePath, relativePath);
      return { sha, ref, content: await this.readFileAtRef(workspaceId, sha, repoRelativePath) };
    });
  }

  /**
   * Merge a change request locally and publish it to the target branch — the
   * provider-agnostic replacement for `gh pr merge`. Runs in the *base* branch's
   * workspace: reset to the published base tip, merge the source's published
   * tip as a `--no-ff` commit authored by the human triggerer, and push.
   *
   * Serialized per base workspace via the mutex, with a bounded retry: if the
   * push is rejected because the base advanced (a concurrent merge), we reset to
   * the new base and re-merge on top of it. Conflicts are deterministic — they
   * return immediately (no retry) so the caller can route into resolution.
   *
   * Returns the state the target is left at (`sha`) together with the merge
   * commit this change request owns (`mergeCommit`, null when there is none), or
   * the conflicting paths.
   */
  async mergeChangeRequest(
    baseWorkspaceId: string,
    sourceBranch: string,
    targetBranch: string,
    commit: { subject: string; body: string },
    user: AuthUser,
    opts: {
      /**
       * Refuse before touching the clone when the target's working tree holds
       * edits that are not published yet. A change request's merge runs in a
       * repo-global clone where nothing but a previous attempt can be dirty;
       * this method is also the agent `merge_branch` path, which runs in the
       * TARGET BRANCH'S OWN workspace — the one the file tools read and write.
       * There the `reset --hard` below would silently destroy a save.
       *
       * Checked HERE, inside the reservation, and not by the caller: a save
       * landing between a caller's check and this reset is exactly the window
       * that has to be closed.
       */
      requireCleanTarget?: boolean;
      /**
       * Decide whether `user` may land this merge, given the target commit it
       * is actually built on (`sha`), the source commit it merges
       * (`sourceSha`) and every path it writes. Throwing refuses, and
       * refuses before anything is committed or pushed.
       *
       * Also here rather than in the caller, and for the same reason: the
       * caller's workspace `HEAD` can be behind origin (a best-effort pull
       * that failed leaves it there), so authorizing against it would read
       * roles that the commit being published has already changed. The fetch
       * below is what makes the ref current, and a fetch that fails throws
       * instead of falling back to the stale one.
       */
      authorize?: (target: { sha: string; sourceSha: string; changedPaths: string[] }) => Promise<void>;
      /**
       * The change request this merge applies, when it is one (the agent
       * `merge_branch` path merges no request and leaves it unset).
       *
       * It is what lets the "nothing to merge" case tell apart a request that
       * never had anything to land from one whose merge commit an EARLIER
       * attempt already pushed — see {@link ownMergeCommitOn}. Without it the
       * second is indistinguishable from the first, and finalizing it would
       * forget the only commit its files can be read from.
       */
      appliedChangeNumber?: number;
      /** The request's stored title, so a merge commit in the old message format is recognised too. */
      appliedChangeTitle?: string;
      /**
       * The source commit the caller's approval gate judged. When given, the
       * merge lands that commit or nothing: if the published source is at any
       * other commit once the fetch below has run, it refuses with
       * {@link SourceHeadMovedError} before anything is merged or pushed, and
       * leaves the clone on the published target with nothing uncommitted.
       *
       * Compared HERE, inside the reservation, and not by the caller: the
       * caller read the head before it asked the gate, and a push landing
       * between that reading and this fetch would otherwise be merged on the
       * strength of approvals given to the commit before it.
       */
      expectedSourceHead?: string;
    } = {},
  ): Promise<AppliedMergeResult> {
    assertValidBranchName(sourceBranch);
    assertValidBranchName(targetBranch);
    assertValidAuthor(user);
    // The same single-line rule `commit` applies, and for a sharper reason here:
    // `git commit -m` takes the first PARAGRAPH of this string as the subject, so
    // a blank line inside it would silently push everything after the break into
    // the body — including the `(#N)` an applied request is read back by.
    // `mergeCommitSubject` already flattens the title it builds from; this is the
    // guard that keeps any other caller from reintroducing the break.
    if (/\n\s*\n/.test(commit.subject)) {
      throw new VersionControlValidationError('merge commit subject must be a single paragraph');
    }
    const MAX_ATTEMPTS = 3;
    return this.mutex.run(baseWorkspaceId, () => this.inMergeDir(baseWorkspaceId, async (cwd, detached) => {
      // `git merge`/`git commit` need a committer identity. Prod clones are
      // stamped by WorkspaceService, but stamp here too so the merge never
      // depends on that ambient config (it would fail "Committer identity
      // unknown" on a clone that lacks it).
      await this.git(cwd, ['config', 'user.name', BOT_NAME]);
      await this.git(cwd, ['config', 'user.email', BOT_EMAIL]);
      if (opts.requireCleanTarget) {
        const { stdout: dirty } = await this.git(cwd, ['status', '--porcelain=v1', '-z']);
        const unpushed = await this.hasUnpushedCommitsAt(cwd);
        if (parsePorcelainZ(dirty).length > 0 || unpushed) {
          throw new VersionControlDomainError(
            `"${targetBranch}" has edits that are not shared yet. Try the merge again once they are saved.`,
            409,
            { kind: 'merge-target-busy', targetBranch },
          );
        }
      }
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        // Explicit destination refspecs, because the two `origin/<branch>`
        // reads below MUST see the tips this fetch just retrieved. A bare
        // `fetch origin <branch>` only updates `refs/remotes/origin/<branch>`
        // *opportunistically* — via whatever `remote.origin.fetch` happens to
        // say — and this PR exists because that refspec drifts. Narrowed (or
        // dropped) it leaves `origin/<source>` stale, so the merge below lands
        // an old source tip on the base and every push attempt burns against
        // the same stale ref. Naming the destinations removes the dependency
        // on ambient config; both branches are `assertValidBranchName`-checked
        // at the top of this method.
        //
        // `--no-write-fetch-head`: a multi-ref fetch writes one for-merge
        // FETCH_HEAD entry PER ref — the exact shape that kills a concurrent
        // `git pull` in this clone (see `pull`). Only the `origin/<branch>`
        // refs below are read.
        // A source that is ahead of the remote here (a draft the mirror has
        // not pushed yet) is pushed first: this merge lands on the remote at
        // once, and must be of the source's newest commit, which the fetch
        // below would otherwise write the remote's older one over.
        const mirror = this.mirrorOf(sourceBranch);
        if (mirror && (await mirror.isAhead(sourceBranch))) await mirror.flush(sourceBranch);
        await this.fetchPublished(cwd, [targetBranch, sourceBranch]);
        // Match the published base tip exactly. Protected base branches never
        // carry local commits (save=share + no direct commits), so this only
        // discards a prior attempt's state, never real work.
        // A draft target is merged detached, in a working copy made for this
        // merge alone: the draft is its published tip, never a local head.
        await this.git(cwd, detached ? ['checkout', '--detach', `origin/${targetBranch}`] : ['checkout', targetBranch]);
        // The clone may be behind the published tip, and a retry discards the
        // merge an earlier attempt could not push: the reset reports the move
        // from whatever the clone held (that merge's bytes were reported when
        // they landed in the tree, below), so the target's access model holds
        // the tree this merge is built on.
        await this.resetHard(cwd, `origin/${targetBranch}`);
        // The source commit this attempt merges, read once from the ref the
        // fetch above just wrote and named by its id from here on. The ref
        // itself can move again under this reservation: `resolvePrShas`
        // fetches into a clone before it takes the clone's turn. So the paths
        // `authorize` judges and the commit merged are one commit, and it is
        // the commit a caller's `expectedSourceHead` was compared with.
        //
        // After the reset above, so a refusal on a LATER attempt leaves the
        // clone on the published target too: the attempt before it committed
        // a merge whose push was rejected, and that commit is gone by here.
        const { stdout: sourceTipOut } = await this.git(cwd, ['rev-parse', `origin/${sourceBranch}`]);
        const sourceTip = sourceTipOut.trim();
        if (opts.expectedSourceHead !== undefined && sourceTip !== opts.expectedSourceHead) {
          throw new SourceHeadMovedError(sourceBranch);
        }

        if (opts.authorize) {
          // The tip this attempt merges into, and the paths it writes against
          // that tip. Re-read every attempt: a retry happens BECAUSE the
          // target moved, which can move its roles and its file set too.
          const { stdout: targetSha } = await this.git(cwd, ['rev-parse', `origin/${targetBranch}`]);
          // And the source commit this attempt merges, so a caller that read
          // the request at one head can refuse when the source moved since.
          const { stdout: sourceSha } = await this.git(cwd, ['rev-parse', `origin/${sourceBranch}`]);
          const changedPaths = await this.prChangedPathsAt(
            cwd,
            `origin/${targetBranch}`,
            sourceTip,
            { forAccessCheck: true },
          );
          await opts.authorize({ sha: targetSha.trim(), sourceSha: sourceSha.trim(), changedPaths });
        }

        // `--no-commit --no-ff` so we author the merge commit as the human and
        // never fast-forward past the merge record.
        try {
          await this.git(cwd, ['merge', '--no-commit', '--no-ff', sourceTip]);
        } catch (err) {
          const paths = await this.conflictedPaths(cwd);
          await this.git(cwd, ['merge', '--abort']).catch(() => undefined);
          if (paths.length > 0) return { kind: 'conflicts' as const, paths };
          // Not a conflict — surface the underlying git error so the real cause
          // (e.g. missing identity, unrelated histories) is diagnosable.
          throw new Error(
            `git merge failed without detectable conflicts: ${redactGitToken(
              err instanceof Error ? err.message : String(err),
              this.tokens,
            )}`,
          );
        }

        // Nothing staged ⇒ the target already contains the source. The target tip
        // is the "merged" state; report it without an empty commit — but NOT as
        // this request's own merge commit. It is whatever landed on the target
        // last, usually another request's merge commit, and a reader that took it
        // for this request's would answer with that other request's files under
        // this number (cubic P1 on #347).
        //
        // There are two ways to arrive here, and they differ in exactly one
        // thing: whether this request has a merge commit on the target already.
        // An EMPTY request never had anything to land and has none. A request
        // whose previous attempt pushed its merge commit and then failed to
        // finalize the row (a transient database fault between the push and the
        // update) has one, and it is the only place its file list survives — so
        // it is looked for rather than assumed absent (cubic P2 on #347).
        // NUL-delimited and with renames as a delete plus an add, so every path
        // the merge touches is named verbatim, both ends of a rename included.
        const { stdout: staged } = await this.git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z']);
        if (staged === '') {
          const { stdout: sha } = await this.git(cwd, ['rev-parse', 'HEAD']);
          await this.git(cwd, ['merge', '--abort']).catch(() => undefined);
          const own =
            opts.appliedChangeNumber === undefined
              ? null
              : await this.ownMergeCommitOn(cwd, `origin/${targetBranch}`, opts.appliedChangeNumber, opts.appliedChangeTitle);
          return { kind: 'merged' as const, sha: sha.trim(), mergeCommit: own };
        }
        // The merged bytes are in the target's tree from here, whatever
        // follows: a failed commit, a refused push, a push that fails for
        // another reason. Reported now, so the target's access model holds the
        // tree as it is; the reset of a later attempt or a later pull reports
        // their removal like any other move.
        const mergedPaths = staged.split('\0').filter(Boolean);

        await this.git(cwd, [
          'commit',
          `--author=${user.name} <${user.email}>`,
          '-m', commit.subject,
          '-m', commit.body,
          ...madeByArgs(user.madeBy),
        ]);
        const { stdout: sha } = await this.git(cwd, ['rev-parse', 'HEAD']);

        try {
          await this.git(cwd, ['push', 'origin', `HEAD:refs/heads/${targetBranch}`]);
          // This merge commit is provisional until its push lands: a rejected
          // push resets the checkout and the next attempt commits anew. So it
          // is reported here, once, for the attempt that landed on the target.
          this.landed(baseWorkspaceId, targetBranch, user, mergedPaths);
          // A commit of this request's own, with the subject the reader verifies.
          return { kind: 'merged' as const, sha: sha.trim(), mergeCommit: sha.trim() };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // Base moved under us — reset to the new tip and re-merge next loop.
          if (/non-fast-forward|\[rejected\]|fetch first/i.test(msg) && attempt < MAX_ATTEMPTS) continue;
          throw err;
        }
      }
      throw new Error(
        `merge push to "${targetBranch}" kept being rejected after ${MAX_ATTEMPTS} attempts (base moving concurrently)`,
      );
    }));
  }

  /**
   * Where a change request's merge runs: the target's working copy, or, for
   * a draft target (which has none), a working copy made in the system's
   * temporary folder for this one merge and removed after it.
   */
  private async inMergeDir<T>(workspaceId: string, merge: (cwd: string, detached: boolean) => Promise<T>): Promise<T> {
    const place = await this.refsPlace(workspaceId);
    if (!place.own) return merge(await this.repoDir(workspaceId), false);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-merge-'));
    try {
      await this.git(place.cwd, ['worktree', 'add', '--detach', '--force', dir, place.own.commit]);
      return await merge(dir, true);
    } finally {
      await this.git(place.cwd, ['worktree', 'remove', '--force', dir]).catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      await this.git(place.cwd, ['worktree', 'prune']).catch(() => undefined);
    }
  }

  /**
   * The merge commit change request `number` OWNS on `targetBranch`, or null when
   * the target carries none. Asks the published target only — no source branch,
   * no working tree, nothing merged, nothing written.
   *
   * This is the same question {@link mergeChangeRequest} answers for itself when
   * it finds nothing to merge, asked WITHOUT attempting a merge at all. The
   * merge path cannot be the only way to ask it: a request whose merge commit
   * was pushed by an attempt that then failed to record the row has an empty
   * diff against the target, so the approval gate refuses the retry ("no file
   * changes to approve") BEFORE any merge runs, and the recovery inside the
   * merge never gets its turn (cubic P2 on #347). The gate asks here instead.
   *
   * The target ref is refreshed first, because the attempt that pushed the
   * commit may have run in another process or another clone — and a fetch that
   * FAILS answers null without looking, which is the only safe answer: what the
   * caller does with a commit is record it as this request's published state, so
   * a decision taken on a stale tracking ref could finalize a request with a
   * commit the published branch no longer carries, and a clone that has no
   * tracking ref at all would turn the gate's clean refusal into a git error
   * (cubic P1 on #347). No authority, no answer; the caller then refuses exactly
   * as it did before this method existed.
   */
  async appliedMergeCommitOnTarget(
    baseWorkspaceId: string,
    targetBranch: string,
    number: number,
    title?: string,
  ): Promise<string | null> {
    assertValidBranchName(targetBranch);
    const cwd = await this.refsCwd(baseWorkspaceId);
    // The fetch runs outside the workspace mutex, the way the implicit and
    // per-request fetches do (see `fetchLocks`, `fetchPrRefs`): it writes only
    // `refs/remotes/origin/*` and new objects, never HEAD, the index or the
    // working tree, so nothing it does needs serializing against a checkout or
    // a commit, and holding the mutex through a network round trip would park
    // every other git op behind the origin. (`mergeChangeRequest` fetches under
    // the mutex for a reason this method lacks: its fetch is one step of a
    // merge whose working tree must not move between the fetch and the push.)
    // The read that follows is a local one, and takes the mutex like
    // `appliedChangeShas` does.
    const refreshed = await this.fetchPublished(cwd, [targetBranch]).then(() => true, () => false);
    if (!refreshed) {
      log.warn(
        `could not refresh "${targetBranch}" to look for change request #${number}'s merge commit, ` +
          'so it is reported as owning none.',
      );
      return null;
    }
    return this.mutex.run(baseWorkspaceId, () => this.ownMergeCommitOn(cwd, `origin/${targetBranch}`, number, title));
  }

  /**
   * The newest merge commit reachable from `targetRef` that is change request
   * `number`'s OWN, or null if the target carries none.
   *
   * Asked when a merge finds nothing to merge, to tell "this request never had
   * anything to land" apart from "a previous attempt already landed it". The
   * second happens when the push succeeded and the row update did not — the
   * merge commit is on the target, and if this attempt then records no sha the
   * request becomes permanently fileless, readable by its author alone, with the
   * commit that holds its files still sitting there unreferenced (cubic P2 on
   * #347).
   *
   * The two conditions are the reader's own (`appliedChangeShas`): a merge
   * commit, whose subject names this number. Deciding it here with the same
   * predicate means the writer records only what the reader will accept. The
   * walk is bounded by `--grep` (the number, as a fixed string), which is the
   * whole of the target's history for commits mentioning the number — and not
   * by a count: a fixed count of newer merges once hid a stuck request's commit
   * from the probe on a busy target, and a request that could no longer be
   * finalized is worse than a log walk. The message check then confirms a
   * body-only mention is not the request's own. Never on an ordinary merge:
   * the two callers are the empty-merge case here and
   * {@link appliedMergeCommitOnTarget}, which the approval gate asks before it
   * refuses a retry that has nothing left to merge.
   *
   * `title` lets the old message format be recognised — see
   * {@link mergeCommitMessageNames}.
   */
  private async ownMergeCommitOn(
    cwd: string,
    targetRef: string,
    number: number,
    title?: string,
  ): Promise<string | null> {
    // The whole message per commit. Records are NUL-separated (`-z`), the one
    // byte a commit message cannot hold, and the sha is the record's first
    // line: nothing a title may contain can split a record or a line early.
    const { stdout } = await this.git(cwd, [
      'log', '-z', '--merges', '--fixed-strings', `--grep=(#${number})`,
      '--format=%H%n%B', targetRef,
    ]);
    for (const record of stdout.split('\0')) {
      const newline = record.indexOf('\n');
      const sha = (newline === -1 ? record : record.slice(0, newline)).trim();
      if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
      const message = newline === -1 ? '' : record.slice(newline + 1);
      if (mergeCommitMessageNames(message, number, title)) return sha;
    }
    return null;
  }

  /** Conflicted paths from a half-done merge, parsed from porcelain status. */
  private async conflictedPaths(cwd: string): Promise<string[]> {
    const { stdout } = await this.git(cwd, ['status', '--porcelain=v1']);
    const paths: string[] = [];
    for (const line of stdout.split('\n')) {
      if (/^(UU|AA|DD|AU|UA|DU|UD) /.test(line)) paths.push(line.slice(3));
    }
    return paths;
  }

  /**
   * The commits that exist locally but not on the upstream ref — exactly what
   * the next `push` would publish — each with its author and the files it
   * changed, by their real paths (see `parseUnpushedLog`). Falls back to
   * "every commit not reachable from any remote ref" when there's no upstream
   * yet (first push).
   *
   * Walked along the first parent, with a merge's changes taken against its
   * first parent: a merge brings in another branch's commits, and what it
   * publishes is what its merger chose to bring in, so the merge, by its
   * merger, answers for them. Walking into the merged branch instead would
   * hold a draft's authors to the protected branch's rules, which a merge
   * through review exists to spare them.
   *
   * `--no-renames`: with rename detection `--name-only` prints a moved file
   * under its new path alone, and the path it was removed from would go
   * unchecked. A move is a removal there and an addition here, and both are
   * listed.
   */
  private async unpushedCommits(cwd: string): Promise<UnpushedCommit[]> {
    let range: string[];
    try {
      await this.git(cwd, ['rev-parse', '--verify', '--quiet', '@{u}']);
      range = ['@{u}..HEAD'];
    } catch {
      range = ['HEAD', '--not', '--remotes'];
    }
    const { stdout } = await this.git(cwd, [
      'log', '-z', '-m', '--first-parent', '--no-renames', '--name-only', '--format=%x00%H%x00%ae', ...range,
    ]);
    return parseUnpushedLog(stdout);
  }

  /**
   * The paths of `paths` that `email` may not write, in the order given.
   */
  private async unwritable(workspaceId: string, email: string, paths: string[]): Promise<string[]> {
    if (!this.accessControl || paths.length === 0) return [];
    const result = await this.accessControl.canWriteBatch(workspaceId, email, paths);
    return paths.filter((p) => !result.get(p));
  }

  /**
   * The protected-branch push gate. A file an unpushed commit changed may
   * land when the user who authored the commit may write it, or the pusher
   * may:
   *
   *   - the author, so a push that carries a colleague's earlier commits
   *     (stranded by a failed push of theirs) lands when THEY could write
   *     what they changed, whatever the pusher's own access to those files;
   *   - the pusher, so a commit nobody else can vouch for (its author lost
   *     the right since, or never had it) does not block the branch for
   *     everyone: a person who may write the file themselves shares it by
   *     pushing, as they could by saving it.
   *
   * The pusher's own commits, and a commit whose author the platform cannot
   * match to a user, are held to the pusher's access alone. Access is
   * resolved at `origin/<branch>`, the published state, as before.
   *
   * A refusal is a `PushAccessRefusedError`: the platform refused, not the
   * repository host, and it names the file and its writers when the pusher
   * may read that file.
   */
  private async assertUnpushedCommitsMayLand(
    workspaceId: string,
    cwd: string,
    branch: string,
    user: AuthUser,
  ): Promise<void> {
    if (!this.accessControl) return;
    // The published commit, by its id. The NAME `origin/<branch>` is answered
    // from the branch as it is now, which holds the very commits this push
    // carries: a rule change among them would vouch for its own push. The
    // remote's refs are refreshed first, as the access service does before
    // it reads a ref at its commit (best-effort: a push over a tip the
    // remote has moved past is refused by the remote itself). A branch not
    // published yet has no rules in force, as it always has.
    try {
      await this.workspaceService.ensureRemotesFetched(workspaceId);
    } catch {
      // Best-effort: the ref as this clone holds it answers.
    }
    const ref = await this.revParseOrNull(cwd, `refs/remotes/origin/${branch}^{commit}`);
    if (ref === null) return;
    const pusher = canonicalEmail(user.email);
    const matched = new Map<string, boolean>();
    // Keyed by the canonical address of whoever a commit is judged as, so
    // one person's commits under two spellings are one check.
    const judged = new Map<string, { email: string; paths: Set<string> }>();
    for (const commit of await this.unpushedCommits(cwd)) {
      if (commit.paths.length === 0) continue;
      const author = canonicalEmail(commit.authorEmail);
      let email = user.email;
      if (author !== '' && author !== pusher) {
        let isUser = matched.get(author);
        if (isUser === undefined) {
          isUser = this.commitAuthors
            ? (await this.commitAuthors.findActiveAccountsByEmail([commit.authorEmail])).size > 0
            : false;
          matched.set(author, isUser);
        }
        if (isUser) email = commit.authorEmail;
      }
      const key = canonicalEmail(email);
      const entry = judged.get(key) ?? { email, paths: new Set<string>() };
      // An `access.md` is not judged: the platform writes it from the access
      // rules, it decides nobody's access, and no person's write rule covers
      // it. Judged, a commit of the platform's that a failed push left here
      // would refuse the next person's push.
      for (const p of commit.paths) if (!isAccessFile(p)) entry.paths.add(p);
      judged.set(key, entry);
    }
    for (const [key, { email, paths }] of judged) {
      let refusedPaths = await this.unwritable(workspaceId, email, [...paths]);
      // What a colleague may not write, the pusher may still carry when they
      // may write it themselves.
      if (key !== pusher) refusedPaths = await this.unwritable(workspaceId, user.email, refusedPaths);
      if (refusedPaths.length === 0) continue;
      const refused = refusedPaths[0];
      const eligible = await this.accessControl.eligibleWriters(workspaceId, refused);
      // Named only to a pusher who may read it: the commit may be someone
      // else's, on a file the pusher cannot see.
      const readable = await this.accessControl.canRead(workspaceId, user.email, refused);
      throw new PushAccessRefusedError(
        branch,
        { path: refused, eligibleRoles: eligible.roles, eligibleUsers: eligible.users },
        readable,
      );
    }
  }


  async fetch(workspaceId: string): Promise<void> {
    return this.mutex.run(workspaceId, async () => {
      // The remote-tracking refs are the repository's: fetched there for a branch with no checkout.
      const cwd = await this.refsCwd(workspaceId);
      // `--no-write-fetch-head`: callers want the remote-tracking refs, not
      // FETCH_HEAD, and leaving that shared file alone keeps this fetch from
      // steering a concurrent refresh in the same clone (see `pull`).
      const mirror = this.mirrorIn(cwd);
      if (!mirror) {
        await this.git(cwd, ['fetch', '--no-write-fetch-head', 'origin']);
        return;
      }
      // With drafts mirrored, a fetch of every branch leaves alone the ones
      // that are ahead here, and never runs while one is being marked ahead:
      // a worktree's fetch writes the same remote-tracking refs the shared
      // repository reads its drafts at, and the remote's older tip would be
      // written over a draft's commits that are not pushed yet.
      await mirror
        .aroundFetch(async () => {
          const leave = await mirror.exclusions();
          await this.git(cwd, ['fetch', '--no-write-fetch-head', 'origin', ...(leave.length > 0 ? [ORIGIN_FETCH_REFSPEC, ...leave] : [])]);
        })
        .finally(() => mirror.heal().catch(() => undefined));
    });
  }

  /**
   * Collapse the clone's drifted tracking config back to one fetch refspec and
   * one upstream ref, then refresh `refs/remotes/origin/<branch>` through an
   * explicit refspec — never touching the shared `FETCH_HEAD`. Returns the ref
   * the caller should operate on.
   *
   * Both halves matter, and neither is sufficient alone:
   *
   * - The self-heal. A multi-valued `branch.<name>.merge` makes every bare
   *   fetch in this clone write more than one *for-merge* FETCH_HEAD entry,
   *   which is the ammunition behind the failure below; a duplicated
   *   `remote.origin.fetch` refspec is the same class of drift (see
   *   `clone-config.ts`). `--replace-all` collapses either back to the single
   *   value the clone was created with. Best effort — the fetch names its refs
   *   explicitly, so a failure here is harmless.
   *
   * - Never reading or writing `FETCH_HEAD`. `git pull` is a two-step
   *   operation — fetch, then read the rebase target out of `.git/FETCH_HEAD`
   *   — and `FETCH_HEAD` is a single mutable file shared by every git process
   *   in the clone. This service is not the only writer: `fetchOriginIfStale`
   *   (outside the workspace mutex, see `listBranches`) and
   *   `WorkspaceService.ensureRemotesFetched` (outside it entirely, driven by
   *   the CR-list poll) both run bare `git fetch --prune origin`, and a bare
   *   fetch writes one for-merge entry per `branch.<name>.merge` value. Let one
   *   of those land in the window between the pull's own fetch and its read, on
   *   a clone whose merge config has drifted to two values, and pull sees two
   *   merge heads and dies with "Cannot rebase onto multiple branches" — the
   *   reported failure. (Measured: ~40% of refreshes with one concurrent fetch
   *   loop. The drifted config alone never breaks it — an explicit
   *   `pull --rebase origin <branch>` survives every drift shape on its own.)
   *
   * So: fetch with an explicit destination refspec, which updates
   * `refs/remotes/origin/<branch>` regardless of any `remote.origin.fetch`
   * drift, and let the caller name that ref. `--no-write-fetch-head` (git
   * 2.29+, asserted at boot by `git-version.ts`) keeps this refresh from
   * perturbing anyone else's `FETCH_HEAD` in turn. Nothing here reads shared
   * mutable state, so no concurrent git process can steer or break it.
   *
   * Shared by every refresh path, so they can't drift apart — which is
   * precisely the failure class this guards against.
   */
  private async refreshRemoteBranchRef(cwd: string, branch: string): Promise<string> {
    for (const args of cloneTrackingConfigArgs(branch)) {
      await this.git(cwd, args).catch(() => undefined);
    }
    await this.fetchPublished(cwd, [branch]);
    return `refs/remotes/origin/${branch}`;
  }

  /** A commit-free tree, for diffing against a HEAD that did not exist yet. */
  private static readonly EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

  /**
   * The checked-out branch by its symbolic ref, which an UNBORN HEAD (a clone
   * of an empty upstream) still has — `rev-parse --abbrev-ref HEAD` does not
   * resolve there, so the tolerant tree reads below would never be reached.
   */
  private async checkedOutBranch(cwd: string): Promise<string> {
    const { stdout } = await this.git(cwd, ['symbolic-ref', '--short', 'HEAD']);
    return this.refIn(cwd, stdout.trim());
  }

  /**
   * Whether origin still has `branch`. `ls-remote --exit-code` answers with
   * exit status 2 for "no such ref" — the one failure that is a fact about the
   * branch rather than about reaching the host, which propagates.
   */
  async remoteBranchExists(workspaceId: string, branch: string): Promise<boolean> {
    assertValidBranchName(branch);
    // A draft ahead of the remote here exists, whatever the remote has heard of it yet.
    if (await this.mirrorOf(branch)?.isAhead(branch)) return true;
    // Asked of the remote, from wherever the workspace's refs are: no checkout is made to ask.
    return this.originHasBranch(await this.refsCwd(workspaceId), branch);
  }

  /**
   * Before a draft is made here to be pushed later: refuse a name the remote
   * already has a branch of that this repository has not fetched yet. Without
   * it the later push would find that branch and merge the new draft into
   * it. The remote is asked for the one name. A remote that cannot be asked
   * does not stop the draft being made (the mirror is what lets drafts go on
   * while it is away): a clash found later is merged, as any commit pushed
   * to a draft elsewhere is.
   */
  private async refuseNameTakenOnRemote(cwd: string, name: string): Promise<void> {
    const taken = await this.originHasBranch(cwd, name).catch((err: unknown) => {
      log.warn(`the remote could not be asked whether it has a branch "${name}"; the draft is made all the same:`, { detail: sanitizeError(err) });
      return false;
    });
    if (taken) throw new VersionControlValidationError(`A branch named "${name}" already exists.`, { kind: 'branch-exists', branch: name });
  }

  /**
   * Bring `refs/remotes/origin/<branch>` to what the remote holds of
   * `branch`, for a merge that must be of its published tip. Not for a draft
   * that is ahead of the remote here (see `DraftMirror`): its tip in this
   * repository IS its newest, and the fetch would write the remote's older
   * one over it.
   */
  private async fetchPublishedTip(cwd: string, branch: string, ref: string): Promise<void> {
    if (await this.mirrorOf(branch)?.isAhead(branch)) return;
    await this.git(cwd, ['fetch', '--no-write-fetch-head', 'origin', `+refs/heads/${branch}:${ref}`]);
  }

  /**
   * One fetch that brings `refs/remotes/origin/<branch>` to the remote's tip
   * for each of `branches`, written explicitly (see `mergeChangeRequest` for
   * why). A draft that is ahead of the remote here is left out, as in
   * {@link fetchPublishedTip}; with every branch left out nothing is fetched.
   */
  private async fetchPublished(cwd: string, branches: readonly string[]): Promise<void> {
    const refspecs: string[] = [];
    for (const branch of branches) {
      if (await this.mirrorOf(branch)?.isAhead(branch)) continue;
      refspecs.push(`+refs/heads/${branch}:refs/remotes/origin/${branch}`);
    }
    if (refspecs.length === 0) return;
    await this.git(cwd, ['fetch', '--no-write-fetch-head', 'origin', ...refspecs]);
  }

  /** Origin's tip of `branch`, asked of origin itself; null when it has no such branch. */
  private async originBranchTip(cwd: string, branch: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(cwd, ['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`]);
      return /^([0-9a-f]+)\s/.exec(stdout)?.[1] ?? null;
    } catch (err) {
      if ((err as { exitCode?: number }).exitCode === 2) return null;
      throw err;
    }
  }

  private async originHasBranch(cwd: string, branch: string): Promise<boolean> {
    try {
      await this.git(cwd, ['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`]);
      return true;
    } catch (err) {
      if ((err as { exitCode?: number }).exitCode === 2) return false;
      throw err;
    }
  }

  /** Whether origin has ANY branch — an empty repository has none. */
  private async remoteHasAnyBranch(cwd: string): Promise<boolean> {
    const { stdout } = await this.git(cwd, ['ls-remote', '--heads', 'origin']);
    return stdout.trim().length > 0;
  }

  /**
   * `git rev-parse --verify --quiet`: the commit `rev` names, or null when
   * the rev is ABSENT (an unborn HEAD, a ref nobody made) — and nothing
   * else. Git says "absent" with exit 1 and an empty stderr; a lookup that
   * fails any other way (a corrupt repository, a deadline) throws, because
   * every caller reads null as a fact about the repository — "unborn",
   * "no such tip", "nothing to authorize at" — and a failure dressed as that
   * fact would make a sync reset an unborn clone or a verdict list lose a
   * commit.
   */
  private async revParseOrNull(cwd: string, rev: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(cwd, ['rev-parse', '--verify', '--quiet', rev]);
      return stdout.trim() || null;
    } catch (err) {
      if (err instanceof GitRunError && !err.timedOut && err.exitCode === 1 && (err.stderr ?? '').trim() === '') return null;
      throw err;
    }
  }

  /**
   * Refresh `refs/remotes/origin/<branch>` for a sync, naming the one failure
   * that is not "origin unreachable": the branch no longer exists there.
   */
  private async refreshRemoteBranchRefForSync(cwd: string, branch: string): Promise<string> {
    try {
      return await this.refreshRemoteBranchRef(cwd, branch);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingRemoteBranchFailure(msg)) throw new RemoteBranchGoneError(branch);
      throw err;
    }
  }

  /**
   * Rebase the checked-out branch onto `remoteRef`, turning a content
   * conflict into the typed error the version-control layer queues recovery for.
   * Shared by `pull` and `syncFromRemote` so the two cannot drift.
   *
   * Reported to the branch's access model here, for both: the move of the
   * head when the rebase lands, and "something changed" when it fails. A
   * failed rebase can leave the head moved (the edits it set aside did not
   * go back on) and takes those edits out of the tree, so the model is built
   * again at its next question.
   *
   * `before` is the head the caller read before the rebase; the head after
   * it is returned.
   */
  private async rebaseOntoRemote(
    workspaceId: string,
    cwd: string,
    branch: string,
    remoteRef: string,
    before: string | null,
    opts: { preserveMerges?: boolean } = {},
  ): Promise<string | null> {
    await this.rebaseOnto(cwd, branch, remoteRef, opts);
    return this.revParseOrNull(cwd, 'HEAD');
  }

  /** {@link rebaseOntoRemote}'s git work, unreported. */
  private async rebaseOnto(
    cwd: string,
    branch: string,
    remoteRef: string,
    opts: { preserveMerges?: boolean } = {},
  ): Promise<void> {
    // An UNBORN HEAD (a clone of an upstream that was empty when cloned) has
    // no commit to replay and `git rebase` refuses to start from it, so the
    // branch is moved to the remote commit instead. That is only safe while
    // the index is EMPTY: files staged in an unborn clone are tracked, and a
    // hard reset would destroy them where the normal path autostashes — and
    // `git stash` cannot run without an initial commit. So a non-empty index
    // is refused as a conflict, naming the staged paths, and takes the same
    // recovery path a rebase conflict does; nothing on disk is touched.
    if ((await this.revParseOrNull(cwd, 'HEAD')) === null) {
      // `-z`: NUL-delimited and unquoted. Line output quotes a path with a
      // non-ASCII or control character ("Entw\303\274rfe.md"), and that
      // spelling would name a file that does not exist to whoever recovers.
      const { stdout: stagedOut } = await this.git(cwd, ['ls-files', '--cached', '-z']);
      const staged = stagedOut.split('\0').filter(Boolean);
      if (staged.length > 0) {
        throw new PullRebaseConflictError(
          branch,
          staged,
          'The clone has files staged before its first commit; they cannot be replayed onto the remote branch automatically.',
        );
      }
      await this.git(cwd, ['reset', '--hard', remoteRef]);
      return;
    }
    try {
      // `--autostash` is load-bearing for the cooperative push recovery.
      // Under save=share the working tree is *supposed* to stay clean, but
      // in practice it can carry modified tracked artifacts (e.g. the
      // validator regenerates a dashboard HTML on every commit) that the
      // single-file commit didn't pick up. A rebase without it aborts
      // outright on those — "cannot rebase: You have unstaged
      // changes" — which is exactly the failure that strands a diverged
      // branch in an unrecoverable loop (the retry push stays non-fast-
      // forward forever). Autostash stashes those modifications, rebases
      // the local commits onto origin, then reapplies them, so the retry
      // push can fast-forward. Untracked files don't block rebase and are
      // left untouched.
      // `--rebase-merges` is what keeps an unpushed MERGE a merge. Plain
      // rebase replays `--no-merges upstream..HEAD`, which turns a merge
      // commit the clone holds but origin has not seen into cherry-picks of
      // the commits it merged — the merged branch stops being a parent, so
      // "does the published head contain the target's head" answers no
      // however many times the update runs. The change-request update and
      // every push's cooperative recovery ask for it (a merge a refused push
      // stranded rides along with the branch's next push); with no merge
      // among the local commits the two spellings produce the same history.
      await this.git(cwd, [
        'rebase',
        '--autostash',
        ...(opts.preserveMerges ? ['--rebase-merges'] : []),
        remoteRef,
      ]);
    } catch (err) {
      // Capture the contested paths BEFORE the abort wipes the rebase
      // state — `--diff-filter=U` lists exactly the files whose replay
      // conflicted. Best-effort: an empty list just means this wasn't a
      // content conflict (or the probe itself failed) and the raw error
      // is surfaced unchanged.
      let conflictedPaths: string[] = [];
      try {
        const { stdout } = await this.git(cwd, ['diff', '--name-only', '--diff-filter=U']);
        conflictedPaths = stdout.split('\n').map((s) => s.trim()).filter(Boolean);
      } catch {
        // fall through with an empty list
      }
      // A failed rebase leaves the repo in a "REBASE_HEAD" / detached-apply state,
      // which makes every subsequent git command behave unexpectedly. Return the
      // working tree to a clean state before surfacing the original error.
      let abortSucceeded = true;
      await this.git(cwd, ['rebase', '--abort']).catch(() => {
        abortSucceeded = false;
      });
      if (abortSucceeded && conflictedPaths.length > 0) {
        // Typed so the version-control layer can queue background recovery — this
        // divergence never resolves on its own (every retry pull hits the
        // same conflict) and the unpushed local commits are someone's saved
        // content stuck violating save=share.
        //
        // Gated on the abort succeeding: a failed abort means either no
        // rebase was ever active (the unmerged paths pre-date this pull —
        // some earlier operation left the index broken) or the clone is in
        // a state git itself can't unwind. Queueing recovery there would
        // point the worker's commitFile at a repo mid-conflict, risking a
        // commit full of conflict markers — surface the raw error instead
        // and leave diagnosis to a human.
        throw new PullRebaseConflictError(
          branch,
          conflictedPaths,
          err instanceof Error ? err.message : String(err),
        );
      }
      throw err;
    }
    // `--autostash` reapplies the stashed edits AFTER the rebase, and when that
    // reapply conflicts git exits 0: the clone is left with an unmerged index,
    // the edits kept in `stash@{0}`, and nothing above has thrown. Read the
    // index rather than the exit status. The rebase itself landed, so the
    // branch is at the remote commit; resetting to it drops only the
    // half-applied stash (still in the stash list) and lets the conflict
    // travel the same typed path a rebase conflict does.
    const { stdout: unmergedOut } = await this.git(cwd, ['diff', '--name-only', '--diff-filter=U']);
    const unmerged = unmergedOut.split('\n').map((l) => l.trim()).filter(Boolean);
    if (unmerged.length > 0) {
      await this.git(cwd, ['reset', '--hard', 'HEAD']);
      throw new PullRebaseConflictError(
        branch,
        unmerged,
        'Reapplying the autostashed working-tree edits conflicted; the edits are kept in git stash.',
      );
    }
  }

  /**
   * Repo-relative paths whose content differs between two commits. Rename-
   * aware: a renamed file reports both its old and new path, so a viewer
   * holding the OLD path learns it is gone. Caller holds the mutex.
   */
  private async changedPathsBetween(cwd: string, fromSha: string, toSha: string): Promise<string[]> {
    const { stdout } = await this.git(cwd, [
      'diff', '--name-status', '-M', '--no-color', '-z', fromSha, toSha,
    ]);
    const fields = stdout.split('\0');
    const paths = new Set<string>();
    for (let i = 0; i < fields.length; ) {
      const status = fields[i];
      if (!status) break;
      if (status.startsWith('R') || status.startsWith('C')) {
        if (fields[i + 1]) paths.add(fields[i + 1]);
        if (fields[i + 2]) paths.add(fields[i + 2]);
        i += 3;
      } else {
        if (fields[i + 1]) paths.add(fields[i + 1]);
        i += 2;
      }
    }
    return [...paths];
  }

  async syncFromRemote(workspaceId: string): Promise<RemoteSyncPullResult> {
    // ONE mutex section for everything the sync reports about this clone.
    // Bracketing `pull` with separate HEAD reads and a diff took the hold
    // four times, and a save landing between any two of them was announced
    // back to its author as a "Git sync" change with the wrong sha.
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const branch = await this.checkedOutBranch(cwd);
      const before = await this.revParseOrNull(cwd, 'HEAD');
      const treeBefore = (await this.revParseOrNull(cwd, 'HEAD^{tree}')) ?? '';
      let remoteRef: string;
      try {
        remoteRef = await this.refreshRemoteBranchRefForSync(cwd, branch);
      } catch (err) {
        // An unborn clone whose branch origin does not have either: on a FRESH
        // deployment (origin has no branch at all) nobody has pushed yet —
        // nothing to sync, nothing to retire. But an origin that does have
        // branches and lacks this one has had this branch created and deleted
        // since the clone was made, and the clone is as stale as any other.
        if (err instanceof RemoteBranchGoneError && before === null && !(await this.remoteHasAnyBranch(cwd))) {
          return { before: null, after: null, treeChanged: false, changedPaths: [] };
        }
        throw err;
      }
      // `preserveMerges` here too: this sync runs on a timer, so it is the
      // pull most likely to reach a branch while a merge a refused open or
      // update left local is still waiting for its push. A plain rebase would
      // flatten that merge before the push ever ran, and the branch would be
      // "behind" its target again however many times it was updated.
      const after = await this.rebaseOntoRemote(workspaceId, cwd, branch, remoteRef, before, { preserveMerges: true });
      const treeAfter = (await this.revParseOrNull(cwd, 'HEAD^{tree}')) ?? '';
      const treeChanged = treeAfter !== treeBefore;
      const changedPaths =
        treeChanged && after
          ? await this.changedPathsBetween(cwd, before ?? GitService.EMPTY_TREE_SHA, after)
          : [];
      return { before, after, treeChanged, changedPaths };
    });
  }

  async pull(
    workspaceId: string,
    opts: { preserveMerges?: boolean } = {},
  ): Promise<{ treeChanged: boolean }> {
    return this.mutex.run(workspaceId, async () => this.pullUnlocked(workspaceId, await this.repoDir(workspaceId), opts));
  }

  /** `pull`'s body, for a caller that already holds the workspace's reservation. */
  private async pullUnlocked(
    workspaceId: string,
    cwd: string,
    opts: { preserveMerges?: boolean } = {},
  ): Promise<{ treeChanged: boolean }> {
    const branch = await this.checkedOutBranch(cwd);
    // For `treeChanged` (see IGitService.pull): TREE ids, not commit ids —
    // a pull that lands only content-identical commits (an empty commit)
    // must not read as a content change. Tolerant of an unborn HEAD (a
    // clone of an empty upstream): "" before + a tree after correctly
    // reads as changed, "" both sides as not.
    const treeBefore = (await this.revParseOrNull(cwd, 'HEAD^{tree}')) ?? '';
    // Refresh WITHOUT `git pull`, and without touching `FETCH_HEAD` — see
    // `refreshRemoteBranchRef` for why both halves are load-bearing.
    const remoteRef = await this.refreshRemoteBranchRef(cwd, branch);
    const headBefore = await this.revParseOrNull(cwd, 'HEAD');
    await this.rebaseOntoRemote(workspaceId, cwd, branch, remoteRef, headBefore, opts);
    const treeAfter = (await this.revParseOrNull(cwd, 'HEAD^{tree}')) ?? '';
    return { treeChanged: treeAfter !== treeBefore };
  }

  /**
   * Does the checked-out branch carry commits its remote-tracking ref
   * doesn't reach? Purely local (`rev-list` against
   * `refs/remotes/origin/<branch>` — no network), so a stale tracking ref
   * can only over-report: commits that were in fact already pushed make
   * this return true, and the follow-up push is a harmless no-op. A
   * missing tracking ref (branch never pushed) counts as unpushed — that
   * IS unshared work.
   *
   * Used by the pending-commits worker's no-op arm: a clean tree does NOT
   * mean "nothing to share" when a prior best-effort push (the autosave
   * path) failed and left the committed change stranded locally.
   *
   * Serialized under the workspace mutex: a pull-rebase in flight moves HEAD
   * through states where the local commits are momentarily unreachable, and
   * an unserialized read there answers "nothing unpushed" about work that is
   * about to be replayed — callers use this as a publication PROOF, so it may
   * only ever see settled states.
   */
  async hasUnpushedCommits(workspaceId: string): Promise<boolean> {
    return this.mutex.run(workspaceId, async () => this.hasUnpushedCommitsAt(await this.repoDir(workspaceId)));
  }

  /**
   * Take the commits a default branch's working copy holds beyond the host
   * off it: they conflict with what the host has, so they will never push.
   * What they changed is put on the branch `draft` (a git branch name, new
   * on the host) as ONE commit on top of the host's: each file they touched,
   * as they left it. So the draft differs from the branch by exactly those
   * files, and a change request from it can be opened and merged like any
   * other. Then the working copy goes back to the host's commit. Nothing is
   * lost: the draft holds every file as it was saved.
   *
   * Answers who made the newest of the commits, for the change request that
   * brings them back, or null when the working copy holds none of its own.
   */
  async setUnpushedAside(workspaceId: string, branch: string, draft: string): Promise<{ name: string; email: string } | null> {
    assertValidBranchName(branch);
    assertValidBranchName(draft);
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const host = `refs/remotes/origin/${branch}`;
      const { stdout: ahead } = await this.git(cwd, ['rev-list', '--count', `${host}..HEAD`]);
      if (Number(ahead.trim()) === 0) return null;
      const { stdout: by } = await this.git(cwd, ['log', '-1', '--format=%an%x00%ae', 'HEAD']);
      const [name = '', email = ''] = by.trim().split('\0');
      const local = (await this.git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
      const base = (await this.git(cwd, ['merge-base', host, local])).stdout.trim();
      // What the commits changed since they left the host's history, renames as a removal and an addition.
      const { stdout: changedOut } = await this.git(cwd, ['diff', '--name-status', '--no-renames', '-z', base, local]);
      const parts = changedOut.split('\0').filter(Boolean);
      const kept: string[] = [];
      const removed: string[] = [];
      for (let i = 0; i + 1 < parts.length; i += 2) (parts[i] === 'D' ? removed : kept).push(parts[i + 1]!);
      // Built beside the working copy, in a folder made for it, on top of the host's commit.
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-conflict-'));
      try {
        await this.git(cwd, ['worktree', 'add', '--detach', '--force', dir, host]);
        await this.git(dir, ['config', 'user.name', BOT_NAME]);
        await this.git(dir, ['config', 'user.email', BOT_EMAIL]);
        if (kept.length > 0) await this.git(dir, ['checkout', local, '--', ...kept]);
        if (removed.length > 0) await this.git(dir, ['rm', '-q', '--ignore-unmatch', '--', ...removed]);
        await this.git(dir, ['add', '-A']);
        await this.git(dir, [
          'commit',
          '--allow-empty',
          `--author=${name || BOT_NAME} <${email || BOT_EMAIL}>`,
          '-m',
          `Changes that could not be merged into ${branch}`,
        ]);
        // The draft first: only once the host holds the change does the working copy let go of its commits.
        await this.git(dir, ['push', 'origin', `HEAD:refs/heads/${draft}`]);
      } finally {
        await this.git(cwd, ['worktree', 'remove', '--force', dir]).catch(() => undefined);
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        await this.git(cwd, ['worktree', 'prune']).catch(() => undefined);
      }
      await this.resetHard(cwd, host);
      return { name, email };
    });
  }

  /**
   * Of `paths` (workspace-relative, as a save names them), the ones this
   * clone of `branch` may still hold something of that the shared repository
   * lacks: the working copy differs from HEAD there (an ignored or untracked
   * file counts; a file absent from both does not), or HEAD's version of it
   * is not what `origin/<branch>` holds while HEAD is not on `origin/<branch>`
   * either. A path that names something beside the clone, and finds bytes
   * there, counts too, as does a path that is not a valid relative path.
   *
   * Publication PROOF for the caller, so it never answers on a guess: the
   * branch is fetched first, everything runs in ONE reservation of the
   * workspace (no commit or push can land between the reads), and anything
   * that cannot be asked — the remote unreachable, the branch not checked
   * out here or not on the remote, a git failure — throws.
   */
  async unpublishedPaths(
    workspaceId: string,
    branch: string,
    paths: readonly string[],
  ): Promise<Set<string>> {
    assertValidBranchName(branch);
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const checkedOut = await this.currentBranch(cwd);
      if (checkedOut !== branch) {
        throw new Error(`workspace "${workspaceId}" has "${checkedOut}" checked out, not "${branch}"`);
      }
      const remoteRef = await this.refreshRemoteBranchRef(cwd, branch);
      const { stdout: status } = await this.git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']);
      // A folder git reports whole (an ignored one) ends in `/`: it covers every path under it. A staged
      // rename's OLD path is a change too (gone from the working copy, still in HEAD).
      const { paths: changed, renameOldByNew } = parsePorcelainZDetailed(status);
      const dirty = [...changed, ...renameOldByNew.values()];
      const isDirty = (p: string) => dirty.some((d) => d === p || (d.endsWith('/') && p.startsWith(d)));
      const head = (await this.git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])).stdout.trim();
      const remote = (await this.git(cwd, ['rev-parse', '--verify', `${remoteRef}^{commit}`])).stdout.trim();
      const changedSincePush = (await this.isAncestorUnlocked(cwd, head, remote))
        ? new Set<string>()
        : new Set((await this.git(cwd, ['diff', '--no-renames', '-z', '--name-only', head, remote])).stdout.split('\0'));
      const workspaceDir = await this.workspaceService.getWorkspacePath(workspaceId);
      const unpublished = new Set<string>();
      for (const p of paths) {
        const repoRelative = path.posix.normalize(this.stripRepoPrefix(p));
        try {
          assertValidRelativePath(p);
          assertValidRelativePath(repoRelative);
        } catch {
          unpublished.add(p);
          continue;
        }
        const beside = p === this.stripRepoPrefix(p) && (await existsForCommitCheck(path.join(workspaceDir, p)));
        if (beside || isDirty(repoRelative) || changedSincePush.has(repoRelative)) unpublished.add(p);
      }
      return unpublished;
    });
  }

  /**
   * `hasUnpushedCommits` without the workspace reservation — for a caller that
   * already holds one (`mergeChangeRequest`, which has to ask inside the same
   * reservation as the reset that would discard the answer). Fails closed: a
   * question that cannot be answered counts as "yes, unpushed".
   */
  private async hasUnpushedCommitsAt(cwd: string): Promise<boolean> {
    const branch = await this.currentBranch(cwd);
    try {
      const { stdout } = await this.git(cwd, [
        'rev-list', '--count', `refs/remotes/origin/${branch}..HEAD`,
      ]);
      return Number(stdout.trim()) > 0;
    } catch {
      return true;
    }
  }

  /**
   * Revert paths in several workspaces and publish the result as ONE git
   * operation. Every workspace involved is reserved together (`runAll`), and
   * reading each HEAD, restoring and committing every path, pushing each
   * branch and — when a step fails — undoing, all happen inside that single
   * reservation: no other git operation on those workspaces can land between
   * the HEAD an undo returns to and the commits it undoes.
   *
   * - Each workspace's HEAD is read first; one that can't be read throws
   *   before anything changes.
   * - Every path in every workspace is restored from its `ref` and committed
   *   (`subject`) before anything is pushed. A failed restore or commit
   *   undoes all of them and rethrows: nothing is pushed.
   * - Branches are then pushed in order. A failed push undoes that workspace
   *   and every later one and is reported in `failed`; the earlier pushes
   *   stand, since a remote can't be un-pushed.
   *
   * An undo never rewrites history: each touched path is restored from the
   * HEAD recorded at the start and committed (`undoSubject`), so unpushed work
   * the checkout already had stays exactly as it was. Each path is undone on
   * its own, so one that fails doesn't leave the rest reverted.
   */
  async revertPathsAndPush(
    user: AuthUser,
    plans: {
      workspaceId: string;
      paths: { path: string; ref: string; subject: string; undoSubject: string }[];
    }[],
  ): Promise<{ pushed: string[]; failed: { workspaceId: string; error: unknown } | null }> {
    assertValidAuthor(user);
    for (const plan of plans) for (const entry of plan.paths) assertValidRelativePath(entry.path);
    return this.mutex.runAll(
      plans.map((plan) => plan.workspaceId),
      async () => {
        const steps: {
          workspaceId: string;
          cwd: string;
          head: string;
          paths: (typeof plans)[number]['paths'];
        }[] = [];
        for (const plan of plans) {
          const cwd = await this.repoDir(plan.workspaceId);
          const { stdout } = await this.git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
          steps.push({ workspaceId: plan.workspaceId, cwd, head: stdout.trim(), paths: plan.paths });
        }
        const undo = async (unpushed: typeof steps) => {
          for (const step of unpushed) {
            for (const entry of step.paths) {
              try {
                await this.restorePathUnlocked(step.cwd, step.head, entry.path);
                await this.commitFileUnlocked(
                  step.workspaceId,
                  step.cwd,
                  user,
                  entry.path,
                  entry.path,
                  entry.undoSubject,
                  true, // skipValidator — this puts back the checkout's own version
                );
              } catch (err) {
                log.warn(
                  `undo of ${printable(entry.path)} failed in workspace ${printable(step.workspaceId)}: ${printable(sanitizeError(err))}`,
                );
              }
            }
          }
        };
        try {
          for (const step of steps) {
            for (const entry of step.paths) {
              await this.restorePathUnlocked(step.cwd, entry.ref, entry.path);
              await this.commitFileUnlocked(
                step.workspaceId,
                step.cwd,
                user,
                entry.path,
                entry.path,
                entry.subject,
                true, // skipValidator — this restores an already-validated version
              );
            }
          }
        } catch (err) {
          await undo(steps);
          throw err;
        }
        const pushed: string[] = [];
        for (const [i, step] of steps.entries()) {
          try {
            await this.pushUnlocked(step.workspaceId, step.cwd, user);
          } catch (error) {
            await undo(steps.slice(i));
            return { pushed, failed: { workspaceId: step.workspaceId, error } };
          }
          pushed.push(step.workspaceId);
        }
        return { pushed, failed: null };
      },
    );
  }


  /**
   * `git reset --hard <ref>`, reported to the branch's access model: the
   * paths whose bytes no commit held (taken back by the reset) and the move
   * of the head. Every hard reset that moves a workspace's head goes through
   * here. Caller holds the mutex.
   */
  private async resetHard(cwd: string, ref: string): Promise<void> {
    await this.git(cwd, ['reset', '--hard', ref]);
  }

  async resolveForkBase(workspaceId: string, branch: string): Promise<string | null> {
    assertValidBranchName(branch);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, own } = await this.refsPlace(workspaceId);
      // A branch with no checkout is its one commit, never a local head the repository may still hold.
      const tip = own?.branch === branch ? own.commit : branch;
      let best: { base: string; ahead: number } | null = null;
      // The protected branches of the branch's own repository.
      for (const p of this.protectedIn(cwd)) {
        if (p === branch) continue;
        const res = await this.tryAheadBehind(cwd, tip, `origin/${p}`);
        if (res && (best === null || res.ahead < best.ahead)) {
          best = { base: p, ahead: res.ahead };
        }
      }
      return best?.base ?? null;
    });
  }

  /**
   * Count commits on `branch` that aren't on `baseBranch`. Identical to the
   * "ahead" half of `tryAheadBehind` but exposed as a public method because
   * background callers (the routine runner) need to gate "open a CR or
   * clean the branch up?" on it. Returns 0 when either ref can't be
   * resolved — a missing branch can't possibly be ahead of anything, and
   * misreporting as `> 0` would block legitimate cleanup.
   */
  async countCommitsAhead(
    workspaceId: string,
    branch: string,
    baseBranch: string,
  ): Promise<number> {
    assertValidBranchName(branch);
    assertValidBranchName(baseBranch);
    if (branch === baseBranch) return 0;
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      // Compare against the *remote* base — the routine flow pushes commits
      // to origin as they're made, and matching here against the same ref the
      // CR creator uses (`origin/<base>`) keeps the two readings consistent.
      const res = await this.tryAheadBehind(cwd, branch, `origin/${baseBranch}`);
      return res?.ahead ?? 0;
    });
  }

  /**
   * Whether `head` and `origin/<base>` have any common ancestor. False when
   * `head` is an orphan branch or was created from an unrelated history —
   * GitHub refuses PRs in that state with a `no history in common` error,
   * so PR creation pre-flights this and hands off to the agent on false.
   */
  async haveSharedHistory(
    workspaceId: string,
    base: string,
    head: string,
  ): Promise<boolean> {
    assertValidBranchName(base);
    assertValidBranchName(head);
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      try {
        const { stdout } = await this.git(cwd, [
          'merge-base',
          `origin/${base}`,
          head,
        ]);
        return stdout.trim().length > 0;
      } catch (err) {
        // git merge-base exits 1 specifically for "no common ancestor" — the
        // very condition this method tests for. Any other failure (exit 128
        // for invalid args / corrupt repo, ENOENT for missing git binary,
        // etc.) is an infra problem that must bubble up rather than silently
        // masquerade as "no shared history".
        const exitCode = (err as { exitCode?: number }).exitCode;
        if (exitCode === 1) return false;
        throw err;
      }
    });
  }

  async diffStat(workspaceId: string, base?: string): Promise<string[]> {
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      if (base) assertValidBranchName(base.replace(/^origin\//, ''));
      const against = base ?? '@{upstream}';
      try {
        // `git diff <ref>` (no dots) compares <ref> to the working tree, so
        // this counts uncommitted + committed changes that would land if the
        // caller committed and pushed right now — that's what the share
        // dialog previews. For PR creation the working tree is already clean
        // (the push just ran), so the answer matches the old three-dot form.
        const { stdout } = await this.git(cwd, ['diff', '--name-only', against]);
        return stdout.split('\n').map((l) => l.trim()).filter(Boolean);
      } catch {
        // No upstream / unknown base — nothing to diff against.
        return [];
      }
    });
  }

  async pendingChanges(workspaceId: string): Promise<string[]> {
    return this.mutex.run(workspaceId, async () => {
      // A branch with no checkout has no working tree, so nothing waits in one.
      if ((await this.refsPlace(workspaceId)).own) return [];
      const cwd = await this.repoDir(workspaceId);
      const { stdout } = await this.git(cwd, ['status', '--porcelain=v1', '-z']);
      return parsePorcelainZ(stdout);
    });
  }

  /**
   * Repo-relative paths of every VCS-tracked file (NUL-delimited, so paths with
   * spaces or bracketed prefixes survive intact). Untracked / ignored files are
   * excluded — the caller gets exactly the working tree's committed contents.
   */
  async listTrackedFiles(workspaceId: string): Promise<string[]> {
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const { stdout } = await this.git(cwd, ['ls-files', '-z']);
      return stdout.split('\0').filter(Boolean);
    });
  }

  async logForFile(
    workspaceId: string,
    relativePath: string,
    limit = 20,
  ): Promise<CommitAttribution[]> {
    assertValidRelativePath(relativePath);
    const max = Math.max(1, Math.min(limit, 100));
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, head } = await this.historyPlace(workspaceId);
      // Same per-file rule as the diff endpoints: `git log -- <dir>` lists
      // every child's commits, and even metadata (subjects, authors, when)
      // is history the per-file gate never authorized for the children. A
      // HEAD check alone is not enough — a directory deleted before HEAD is
      // absent NOW and still traversed by the log — so the proof comes from
      // what the log itself TOUCHED: `--name-only` lists the paths behind
      // each listed commit, and any name that is not exactly the requested
      // path means the pathspec matched a tree somewhere in the range.
      await this.assertNotTreeAtRef(cwd, head, repoRelativePath, relativePath);
      const { stdout } = await this.git(cwd, [
        'log',
        `--max-count=${max}`,
        '--name-only',
        '--pretty=format:%x01%H%x00%an%x00%ae%x00%s%x00%aI',
        // A branch read from the repository: its own commit, never the repository's HEAD.
        ...(head === 'HEAD' ? [] : [head]),
        '--',
        repoRelativePath,
      ]);
      for (const chunk of stdout.split('\u0001')) {
        const lines = chunk.split('\n');
        for (const nameLine of lines.slice(1)) {
          // No trim: a tracked name CAN begin or end with whitespace, and
          // trimming it here would reject that valid file as a directory.
          // Only the genuinely empty separator lines are skipped.
          const touched = nameLine.endsWith('\r') ? nameLine.slice(0, -1) : nameLine;
          if (touched && touched !== repoRelativePath) {
            throw new VersionControlValidationError(
              `"${relativePath}" is a directory at that point in history — history is served per file`,
            );
          }
        }
      }
      return stdout
        .split('\u0001')
        .join('')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        // `--name-only` interleaves the touched path under each commit line;
        // only the field lines carry the NUL separators.
        .filter((line) => line.includes('\x00'))
        .map((line): CommitAttribution => {
          const [sha, authorName, authorEmail, subject, committedAt] = line.split('\x00');
          return {
            sha: sha ?? '',
            authorName: authorName ?? '',
            authorEmail: authorEmail ?? '',
            subject: subject ?? '',
            committedAt: committedAt ?? '',
          };
        });
    });
  }

  async diffFileAtCommit(
    workspaceId: string,
    relativePath: string,
    sha: string,
  ): Promise<string> {
    assertValidRelativePath(relativePath);
    if (!/^[a-f0-9]{7,40}$/i.test(sha)) {
      throw new VersionControlValidationError('invalid commit sha');
    }
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, head } = await this.historyPlace(workspaceId);
      // Branch-scoped, like the bytes route: a patch is a past version too,
      // and leaving this route open would let a sha refused there be read
      // here instead.
      await this.assertOnBranchHistory(cwd, sha, head);
      // BOTH sides: at a commit that DELETES a directory the path is absent
      // at `sha` but a tree at `sha^` — and the diff of that deletion is
      // every child's content, exactly what the per-file gate never checked.
      await this.assertNotTreeAtRef(cwd, sha, repoRelativePath, relativePath);
      await this.assertNotTreeAtRef(cwd, `${sha}^`, repoRelativePath, relativePath);
      try {
        const { stdout } = await this.git(cwd, [
          'show',
          // Patch only, no commit header — and not for looks: whether `show`
          // prints the header for a commit the pathspec does not touch is
          // git-version-dependent (older gits simplified the commit away,
          // newer ones print the header over an empty diff). Suppressing the
          // format makes "commit didn't touch the file" mean an EMPTY string
          // on every git. The metadata the header carried already reaches the
          // history view via `logForFile`.
          '--format=',
          sha,
          '--',
          repoRelativePath,
        ]);
        return stdout;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Failed to execute git show for "${relativePath}" at "${sha}": ${msg}`,
          { cause: err },
        );
      }
    });
  }

  /**
   * Full file contents on both sides of one commit: `baseline` is the file at
   * `<sha>^` (the parent), `current` at `<sha>`. Null means the file is absent
   * at that ref — added files have `baseline: null`, deleted files
   * `current: null`. A root commit (no parent) also yields `baseline: null`.
   * Feeds the rendered-markdown history view, which needs before/after text
   * rather than the patch `diffFileAtCommit` returns.
   */
  async fileContentsAtCommit(
    workspaceId: string,
    relativePath: string,
    sha: string,
  ): Promise<{ baseline: string | null; current: string | null }> {
    assertValidRelativePath(relativePath);
    if (!/^[a-f0-9]{7,40}$/i.test(sha)) {
      throw new VersionControlValidationError('invalid commit sha');
    }
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, head } = await this.historyPlace(workspaceId);
      // Same branch rule as the patch and the bytes: this route serves the
      // FULL text of both sides, so it is the most generous of the three and
      // the least safe one to leave ungated.
      await this.assertOnBranchHistory(cwd, sha, head);
      await this.assertNotTreeAtRef(cwd, sha, repoRelativePath, relativePath);
      await this.assertNotTreeAtRef(cwd, `${sha}^`, repoRelativePath, relativePath);
      const current = await this.showAtRefIn(cwd, sha, repoRelativePath);
      let baseline: string | null;
      try {
        baseline = await this.showAtRefIn(cwd, `${sha}^`, repoRelativePath);
      } catch (err) {
        // `readFileAtRef` maps "path absent at ref" to null but propagates an
        // unresolvable ref. `<sha>^` on a root commit is exactly that (git
        // reports it as "invalid object name '<sha>^'", or "unknown/bad
        // revision" in other codepaths), and it legitimately means "no parent
        // side" — fold it into null. Anything else stays fatal.
        const stderr =
          (err as { stderr?: string }).stderr ?? (err instanceof Error ? err.message : String(err));
        if (/invalid object name|unknown revision|bad revision/i.test(stderr)) baseline = null;
        else throw err;
      }
      return { baseline, current };
    });
  }

  async diffFileBetweenBranches(
    workspaceId: string,
    relativePath: string,
    fromBranch: string,
    toBranch: string,
    authorize?: (sides: { from: string[]; to: string[] }) => Promise<void>,
  ): Promise<{ diff: string; from: string; to: string }> {
    assertValidRelativePath(relativePath);
    assertValidBranchName(fromBranch);
    assertValidBranchName(toBranch);
    if (fromBranch === toBranch) {
      throw new VersionControlValidationError('from and to branches must differ');
    }
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const { cwd, own } = await this.refsPlace(workspaceId);
      // Each side's COMMIT, read once here and diffed from here on: what the
      // caller authorizes the answer at. The ref is a name a fetch may move.
      const fromRef = (await this.git(cwd, ['rev-parse', await this.resolveBranchRef(cwd, fromBranch, own)])).stdout.trim();
      const toRef = (await this.git(cwd, ['rev-parse', await this.resolveBranchRef(cwd, toBranch, own)])).stdout.trim();
      const pinned = (diff: string): { diff: string; from: string; to: string } => ({ diff, from: fromRef, to: toRef });
      // The caller's verdict at every commit each side resolves to here (the
      // served one first) BEFORE anything is said about the path at either:
      // a refusal that names what the path is there (a folder) is an answer
      // about content the caller may not read.
      if (authorize) {
        await authorize({
          from: await this.branchCommits(cwd, fromBranch, fromRef, own),
          to: await this.branchCommits(cwd, toBranch, toRef, own),
        });
      }
      await this.assertNotTreeAtRef(cwd, fromRef, repoRelativePath, relativePath);
      await this.assertNotTreeAtRef(cwd, toRef, repoRelativePath, relativePath);
      // When one side is the currently-checked-out branch, diff against the
      // working tree instead of the branch's HEAD commit. Otherwise saves
      // that haven't been committed yet (which is the normal state in the
      // share-changes flow) are invisible — the user just edited the file
      // and would see "identical" if we always compared committed states.
      // A branch with no checkout is still the current one, but has no
      // working tree: a checkout made now would hold its commit, clean, so
      // its commit stands in for the working tree below (`worktree`), in the
      // same diff, and nothing is untracked.
      const current = own ? own.branch : await this.currentBranch(cwd);
      const worktree = own ? [own.commit] : [];
      const isToCurrent = toBranch === current;
      const isFromCurrent = fromBranch === current;
      // `git diff <ref> -- <path>` ignores untracked working-tree files, so a
      // brand-new file (created on disk but never committed) renders as
      // identical between branches. When the current branch is one side and
      // the path is untracked locally, synthesize an added/removed diff —
      // same pattern diffFileWorking uses for HEAD-vs-working-tree.
      if (
        !own &&
        isToCurrent !== isFromCurrent &&
        (await this.isPathUntracked(cwd, repoRelativePath))
      ) {
        return pinned(await synthesizeUntrackedSideDiff(cwd, repoRelativePath, isToCurrent ? 'added' : 'removed'));
      }
      const args = ['diff', '--no-color'];
      if (isToCurrent && !isFromCurrent) {
        // `git diff <ref>` compares ref → working tree, with the working
        // tree's contents shown as `+`. That's exactly the +/- direction
        // we want when "to" is the current branch.
        args.push(fromRef, ...worktree);
      } else if (isFromCurrent && !isToCurrent) {
        // Reverse so the +/- direction matches "from current → to ref":
        // ref's contents show as `+`, working tree shows as `-`.
        args.push('-R', toRef, ...worktree);
      } else {
        // Neither side is the current branch — pure commit-vs-commit.
        // Two-dot, not three-dot: three-dot would be merge-base semantics
        // (PR-style) which would hide changes on the from-side since the
        // fork point — wrong for "compare these two versions right now".
        args.push(fromRef, toRef);
      }
      args.push('--', repoRelativePath);
      try {
        const { stdout } = await this.git(cwd, args);
        return pinned(stdout);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Failed to diff "${relativePath}" between "${fromBranch}" and "${toBranch}": ${msg}`,
          { cause: err },
        );
      }
    });
  }

  /**
   * Head/base commit SHAs for a change request, computed locally — no provider
   * API. `head` is the source branch tip, `base` the target branch tip, both
   * resolved on `origin/*` after a fetch so a force-push is reflected. These are
   * what approvals pin against and what the diff range is built from.
   *
   * `fetch: false` is for a caller that has just made sure the clone is recent
   * (`ensureRemotesFetched`) and only shows the request: the branches are read
   * as the clone has them, and fetched only when it does not know one.
   */
  async resolvePrShas(
    workspaceId: string,
    baseBranch: string,
    headBranch: string,
    opts: { fetch?: boolean } = {},
  ): Promise<{ baseSha: string; headSha: string }> {
    assertValidBranchName(baseBranch);
    assertValidBranchName(headBranch);
    // Fetch (a network round-trip) BEFORE taking the mutex so a slow origin can't
    // block unrelated local git ops on this workspace; the lock guards only the
    // local ref resolution below.
    const cwd = await this.refsCwd(workspaceId);
    const known = opts.fetch === false ? await this.publishedPrCommits(cwd, baseBranch, headBranch) : null;
    if (known) return { baseSha: known.base, headSha: known.head };
    await this.fetchPrRefs(cwd, baseBranch, headBranch);
    return this.mutex.run(workspaceId, async () => {
      const { base, head } = await this.publishedPrEnds(cwd, baseBranch, headBranch);
      return { baseSha: base, headSha: head };
    });
  }

  /**
   * The changed-file list for a change request, computed locally via three-dot
   * (merge-base) diff — the same semantics a GitHub PR shows. Replaces the
   * `gh api …/pulls/:n/files` call so any git host works.
   *
   * `--name-status` + `--numstat` (both rename-aware via `-M`) drive the file
   * list, statuses, and +/- counts; per-file patches are generated for up to
   * `patchCap` files (default 400) — beyond that `patch` is left undefined,
   * exactly like the old API's binary/oversized files (the UI renders those with
   * no inline diff). Patch generation is skipped for binary files; `patchCap: 0`
   * skips it entirely. One git subprocess reads {@link PATCH_BATCH_FILES} of them.
   *
   * `at` pins the diff to two commits the caller has ALREADY resolved (the
   * change-request detail resolves its SHAs first, which fetches both refs):
   * no fetch, no ref resolution, and the file list is computed from exactly
   * the commits the caller pins its head SHA to, so a fetch that lands in
   * between cannot make the two disagree. Never pass SHAs from a path that
   * has not just resolved them: the diff would describe a stale head.
   */
  async changedFilesForPr(
    workspaceId: string,
    baseBranch: string,
    headBranch: string,
    opts: { patchCap?: number; at?: { baseSha: string; headSha: string } } = {},
  ): Promise<PullRequestFile[]> {
    assertValidBranchName(baseBranch);
    assertValidBranchName(headBranch);
    if (opts.at) {
      for (const sha of [opts.at.baseSha, opts.at.headSha]) {
        if (!/^[0-9a-f]{40,64}$/.test(sha)) {
          throw new VersionControlValidationError(`invalid commit sha: ${sha}`);
        }
      }
    }
    const patchCap = opts.patchCap ?? 400;
    // Fetch outside the mutex (network round-trip) so origin latency can't hold
    // the workspace lock; the lock guards only the local diff work below.
    const cwd = await this.refsCwd(workspaceId);
    if (!opts.at) await this.fetchPrRefs(cwd, baseBranch, headBranch);
    return this.mutex.run(workspaceId, async () => {
      const baseRef = opts.at ? opts.at.baseSha : await this.resolvePublishedBranchRef(cwd, baseBranch);
      const headRef = opts.at ? opts.at.headSha : await this.resolvePublishedBranchRef(cwd, headBranch);
      // three-dot = changes on head since merge-base
      return this.prFilesForRange(cwd, `${baseRef}...${headRef}`, patchCap);
    });
  }

  /**
   * The changed-file list over one already-decided diff `range`, with the
   * statuses, the +/- counts and up to `patchCap` patches — everything
   * `changedFilesForPr` does once it knows which two commits it is comparing.
   *
   * Separated from the ref resolution because a change request has a second
   * diff that means exactly the same thing and resolves nothing: the one a
   * MERGE COMMIT holds, read against its first parent. Both must filter
   * the folder placeholder the same way and zip the two
   * `--name-status` / `--numstat` lists by the same index, or a merged request
   * would answer a different file list from the one it answered while open.
   *
   * The caller holds the workspace reservation; this takes none.
   */
  private async prFilesForRange(
    cwd: string,
    range: string,
    patchCap: number,
  ): Promise<PullRequestFile[]> {
    const [{ stdout: nameStatusOut }, { stdout: numstatOut }] = await Promise.all([
      this.git(cwd, ['diff', '-M', '-z', '--name-status', range]),
      this.git(cwd, ['diff', '-M', '-z', '--numstat', range]),
    ]);
    let statuses = parseNameStatusZ(nameStatusOut);
    let counts = parseNumstatZ(numstatOut);
    // The empty-folder placeholder is filtered out: it is never
    // content, so it is not a file to review or approve. Both lists are
    // filtered IN STEP so the index-zip below stays aligned. It still merges
    // with the rest, and `changedPathsForPr` keeps it, so a request that
    // only creates a folder is not mistaken for an empty one and closed.
    // An empty file deleted as its folder gets the (equally empty)
    // placeholder reads to `-M` as a RENAME onto it; the real side of such
    // a pair is first made the plain removal (or addition) it is, so
    // dropping the placeholder never drops the file with it.
    statuses = statuses.map(withoutPlaceholderRename);
    if (statuses.some((s) => isFolderPlaceholder(s.path))) {
      const keep = statuses.map((s) => !isFolderPlaceholder(s.path));
      statuses = statuses.filter((_, i) => keep[i]);
      if (counts.length === keep.length) counts = counts.filter((_, i) => keep[i]);
    }

    // `--name-status` and `--numstat` enumerate the same files in the same
    // order (same `-M` over the same range), so we zip by index. If the two
    // ever disagree in length, the index alignment is unsafe — fall back to
    // zeroed counts (statuses/paths stay correct) rather than pin the wrong
    // +/- to a file.
    const aligned = counts.length === statuses.length;
    if (!aligned) {
      crLog.warn(
        `diff name-status/numstat length mismatch (${statuses.length} vs ${counts.length}) ` +
          `for ${range} — reporting file list without +/- counts`,
      );
    }

    const files: PullRequestFile[] = statuses.map((s, i) => {
      const c = (aligned ? counts[i] : undefined) ?? { additions: 0, deletions: 0, isBinary: false };
      return {
        path: s.path,
        previousPath: s.previousPath,
        status: s.status,
        additions: c.additions,
        deletions: c.deletions,
        patch: undefined,
        isBinary: c.isBinary,
        sha: '',
        rawUrl: '',
      };
    });

    // Generate per-file patches for the first `patchCap` non-binary files.
    const withPatch = files.filter((f) => !f.isBinary).slice(0, Math.max(0, patchCap));
    for (let start = 0; start < withPatch.length; start += PATCH_BATCH_FILES) {
      const batch = withPatch.slice(start, start + PATCH_BATCH_FILES);
      const patches = await this.filePatchesForPr(cwd, range, batch);
      for (const [i, f] of batch.entries()) {
        f.patch = patches ? patches[i] : await this.filePatchForPr(cwd, range, f);
      }
    }
    return files;
  }

  /**
   * The FIRST PARENT of a commit, resolved — the other end of the diff one
   * commit introduced, and the check that this clone holds the commit at all.
   *
   * This is how an applied change request is read back. Its source branch is
   * retired, so there are no two branch refs left to diff; what is left is the
   * merge commit the row records, whose first parent is the target as it stood
   * before the merge and whose tree is the target with the change in it. The
   * diff between the two is precisely what the request applied — and it is
   * immutable, which the branch pair never was.
   *
   * First-parent and TWO dots, both deliberately. A three-dot diff would be
   * read from the merge base of the two parents, i.e. it would re-report the
   * source branch's whole history rather than what landed. `^1` is the target
   * side for a merge commit, and for a squashed or fast-forwarded commit it is
   * simply the commit before — the same answer either way.
   *
   * Throws `VersionControlValidationError` whenever the recorded commit cannot be
   * PROVEN to be this request's own merge commit — see
   * {@link appliedChangeShas}. Every caller reads that as "the file set could
   * not be resolved" and falls back to its own fail-closed answer, which is what
   * a clone that has not fetched the merge yet must get: no files, never
   * somebody else's.
   */
  private async appliedEnds(
    cwd: string,
    applied: AppliedChangeRef,
  ): Promise<{ baseSha: string; headSha: string }> {
    const { mergeSha, number } = applied;
    if (!/^[0-9a-f]{40,64}$/.test(mergeSha)) {
      throw new VersionControlValidationError(`invalid commit sha: ${mergeSha}`);
    }
    const revParse = async (rev: string): Promise<string | null> => {
      try {
        // One question, both answers: `--verify --quiet` prints what it resolved
        // and exits 1 if there is nothing to resolve.
        const { stdout } = await this.git(cwd, ['rev-parse', '--verify', '--quiet', rev]);
        return stdout.trim();
      } catch (err) {
        // Exit 1 under --quiet is git's own "no such object": this clone does
        // not have the commit, or the commit has no such parent. Anything else
        // (a deadline, a broken repository) is the caller's to see.
        if (err instanceof GitRunError && !err.timedOut && err.exitCode === 1) return null;
        throw err;
      }
    };
    // Two refusals, told apart for the caller's sake. A commit this clone does
    // NOT HOLD is a passing state — the next fetch may bring it — and is
    // reported as plain validation failure, to be asked again. A commit the
    // clone holds that is NOT THIS REQUEST'S merge commit (no second parent,
    // or a message that does not name the request) never becomes it, and is
    // reported as a mismatch the caller may remember.
    if (!(await revParse(`${mergeSha}^{commit}`))) {
      throw new VersionControlValidationError(
        `commit ${mergeSha} is not in this clone, so change request #${number} cannot be read from it yet`,
      );
    }
    // The SECOND parent first, because its absence is the whole P1: a merge
    // `--no-ff` always has one, and a commit that does not is not a merge this
    // request made.
    const headSha = await revParse(`${mergeSha}^2^{commit}`);
    if (!headSha) {
      throw new AppliedChangeMismatchError(
        `commit ${mergeSha} is not a merge commit, so it cannot be change request #${number}'s`,
      );
    }
    const baseSha = await revParse(`${mergeSha}^1^{commit}`);
    if (!baseSha) {
      throw new AppliedChangeMismatchError(`no first parent for commit ${mergeSha}`);
    }
    const { stdout: message } = await this.git(cwd, ['log', '-1', '--format=%B', mergeSha]);
    if (!mergeCommitMessageNames(message, number, applied.title)) {
      throw new AppliedChangeMismatchError(
        `commit ${mergeSha} is not the merge commit of change request #${number}`,
      );
    }
    return { baseSha, headSha };
  }

  /**
   * The two commits an APPLIED change request spanned, recovered from the merge
   * commit its row records: the target as it stood before the merge (`^1`) and
   * the source tip that was merged (`^2`).
   *
   * These are what the detail of a merged request reports as its `baseSha` and
   * `headSha`, and the `headSha` matters beyond being informative: an approval
   * row stores the source head it was given against, and the detail calls an
   * approval stale when that sha is not the detail's `headSha`. Answering the
   * merge commit itself there would report every approval a merged request ever
   * collected as stale, and every file of it as unapproved — the opposite of
   * what happened.
   *
   * ## Why the commit is VERIFIED rather than taken
   *
   * `merged_sha` is not reliably a commit this request created. When the target
   * already contains the source there is nothing to merge, so
   * `mergeChangeRequest` writes no commit and reports the TARGET TIP as the
   * merged state — and in a deployment that lands everything through change
   * requests, that tip is usually ANOTHER request's merge commit. Reading "the
   * recorded commit's own change" then answers with somebody else's files under
   * this request's number: the request looks like it changed files it never
   * touched, and becomes visible to whoever may read THOSE (cubic P1 on #347).
   *
   * So three things must hold, and all three are cheap:
   *
   *   1. the commit is in this clone,
   *   2. it has a SECOND parent — `mergeChangeRequest` merges `--no-ff`, so
   *      every merge commit it writes has one, and a commit that has none was
   *      not written by a merge,
   *   3. its subject names THIS request — see `merge-commit.ts`.
   *
   * Anything else fails closed: no files, so author-only, rather than a file
   * list that belongs to another change. The write side no longer records a
   * no-op merge's sha at all, so for rows written from now on all three hold by
   * construction; the verification is what protects the rows written before it.
   */
  async appliedChangeShas(
    workspaceId: string,
    applied: AppliedChangeRef,
  ): Promise<{ baseSha: string; headSha: string }> {
    const cwd = await this.refsCwd(workspaceId);
    return this.mutex.run(workspaceId, async () => this.appliedEnds(cwd, applied));
  }

  /**
   * The changed-file list an APPLIED change request landed, read from its merge
   * commit against that commit's first parent, and shaped the way
   * `changedFilesForPr` shapes a branch pair — how an applied request is read
   * back, since its source branch is retired and the merge commit is what is
   * left of it.
   *
   * TWO dots, from the first parent. A three-dot diff would be read from the
   * merge base of the merge commit's two parents, i.e. it would re-report the
   * source branch's whole history instead of what landed on the target.
   *
   * Verified, not assumed — see {@link appliedChangeShas}. No fetch: the commit
   * is in this clone or this rejects.
   */
  async changedFilesOfAppliedChange(
    workspaceId: string,
    applied: AppliedChangeRef,
    opts: { patchCap?: number } = {},
  ): Promise<PullRequestFile[]> {
    const cwd = await this.refsCwd(workspaceId);
    return this.mutex.run(workspaceId, async () => {
      const { baseSha } = await this.appliedEnds(cwd, applied);
      return this.prFilesForRange(cwd, `${baseSha}..${applied.mergeSha}`, opts.patchCap ?? 400);
    });
  }

  /**
   * The same applied change as the two path views a change-request SUMMARY needs
   * — the flat touched-path list and the rename-aware pairs — out of one
   * `git diff`, exactly as {@link changedPathsAndPairsForPr} does for a branch
   * pair. Same verification and same no-fetch contract.
   */
  async changedPathsAndPairsOfAppliedChange(
    workspaceId: string,
    applied: AppliedChangeRef,
  ): Promise<{ paths: string[]; pairs: ChangedPathPair[] }> {
    const cwd = await this.repoDir(workspaceId);
    return this.mutex.run(workspaceId, async () => {
      const { baseSha } = await this.appliedEnds(cwd, applied);
      const entries = await this.prChangedEntriesForRange(
        cwd,
        `${baseSha}..${applied.mergeSha}`,
      );
      return { paths: flattenChangedPaths(entries, {}), pairs: changedPathPairs(entries) };
    });
  }

  /**
   * Just the repo-relative paths changed by a change request (three-dot), no
   * patches — the cheap version used to build CR-list summaries and owner
   * routing. `changedFilesForPr` is the full version with statuses + diffs.
   *
   * `fetch: false` skips the per-request ref fetch, for a caller that has
   * ALREADY refreshed the clone's remote-tracking refs — which is the whole
   * clone in one round trip, against one per request here. A CR list is
   * exactly that caller: at five open requests the per-request fetch was
   * measured at ~0.55s each, and the list is re-read on every proposal and
   * every 60s poll. Only pass it when a fetch of the clone really has just
   * happened; the refs are otherwise as old as the last one, and the diff
   * would describe a stale head.
   *
   * It is a skip, not a promise never to fetch: a branch this clone has
   * never heard of is fetched anyway. That case is not a stale diff, it is
   * NO diff — an empty touched-path set, which is a change request missing
   * from its own author's tree. Two local `rev-parse`s are worth not being
   * that.
   */
  async changedPathsForPr(
    workspaceId: string,
    baseBranch: string,
    headBranch: string,
    opts: {
      fetch?: boolean;
      /**
       * Every path the change WRITES, for authorizing it rather than
       * describing it: BOTH sides of every rename. A rename writes the
       * old path too — it deletes it — so an access check that saw only the
       * new name would clear a caller who cannot touch what the merge removes.
       */
      forAccessCheck?: boolean;
    } = {},
  ): Promise<string[]> {
    assertValidBranchName(baseBranch);
    assertValidBranchName(headBranch);
    // Fetch outside the mutex (network round-trip) so origin latency can't hold
    // the workspace lock; the lock guards only the local diff below. Both
    // ends are published tips, which the repository answers alike for a
    // branch with no checkout (`refsPlace`).
    const { cwd } = await this.refsPlace(workspaceId);
    // The skip decision and the diff are ONE reading of the refs, not two.
    // Both are resolved here, to COMMITS, and the commits are what the diff
    // below runs on — the same pinning `changedFilesForPr`'s `at` does. A
    // concurrent `fetch --prune origin` (`ensureRemotesFetched` and
    // `fetchPrRefs` both run outside this mutex, deliberately) can drop a
    // remote-tracking ref between the two, and re-resolving inside the mutex
    // would then throw `VersionControlValidationError` — which `touchedPathsFor`
    // swallows into an empty touched-path set, i.e. exactly the change
    // request missing from its own author's tree that the skip is guarded
    // against. The commits stay readable whatever happens to the ref names.
    const pinned =
      opts.fetch === false ? await this.publishedPrCommits(cwd, baseBranch, headBranch) : null;
    // What is remembered needs no turn at the workspace: a merge holds it
    // through its push, and a list would wait behind every merge for nothing.
    const known = pinned && this.changedEntriesByCommits.get(commitPairKey(pinned.base, pinned.head));
    if (known) return flattenChangedPaths(known, opts);
    if (!pinned) {
      await this.fetchPrRefs(cwd, baseBranch, headBranch);
    }
    return this.mutex.run(workspaceId, async () => {
      const at = pinned ?? (await this.publishedPrEnds(cwd, baseBranch, headBranch));
      return flattenChangedPaths(await this.prChangedEntriesBetweenCommits(cwd, at.base, at.head), opts);
    });
  }

  /**
   * Every path a change request's merge WRITES, between the two commits a
   * caller already holds (a detail's `baseSha` and `headSha`): the
   * authorizing set (`forAccessCheck`) — both sides of
   * every rename — so a reader judging "may this be applied" asks about
   * exactly the paths the merge's own check will. Read through
   * `prChangedEntriesBetweenCommits`, which memoizes per pair of commits: a
   * second reading of the same pair runs no second `git diff`, while the
   * detail's displayed file list (`changedFilesForPr`) runs a diff of its own.
   * Both ends must be FULL object names (40 hex characters, or 64 in a
   * SHA-256 repository): they are the memo's key, and an abbreviation would
   * key one pair of commits two ways.
   */
  async writtenPathsBetweenCommits(workspaceId: string, baseSha: string, headSha: string): Promise<string[]> {
    for (const sha of [baseSha, headSha]) {
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
        throw new VersionControlValidationError(`invalid commit sha: ${sha}`);
      }
    }
    const cwd = await this.repoDir(workspaceId);
    return this.mutex.run(workspaceId, async () =>
      flattenChangedPaths(await this.prChangedEntriesBetweenCommits(cwd, baseSha, headSha), { forAccessCheck: true }),
    );
  }

  /**
   * The shaping behind `changedPathsForPr`, without its workspace
   * reservation: the caller must already hold one. `mergeChangeRequest` reads
   * the same set inside its OWN reservation, where re-entering this one would
   * deadlock — and where the refs are the ones the merge is actually built on.
   */
  private async prChangedPathsAt(
    cwd: string,
    baseRef: string,
    headRef: string,
    opts: { forAccessCheck?: boolean } = {},
  ): Promise<string[]> {
    return flattenChangedPaths(await this.prChangedEntriesAt(cwd, baseRef, headRef), opts);
  }

  /**
   * The same diff, left as parsed ENTRIES: each changed file with the path it
   * came from when git detected a rename.
   *
   * The flat path list cannot express that pairing, and a caller deciding what
   * someone may READ needs it. A file renamed out of a folder the caller cannot
   * open is readable under neither of its names — the diff of a rename shows
   * the old side's content — and a flat list that offers both paths unlabelled
   * cannot say which new file the closed old path belongs to. `forAccessCheck`
   * solves the write side of this by taking the union; a read gate needs the
   * pairing itself.
   */
  private async prChangedEntriesAt(
    cwd: string,
    baseRef: string,
    headRef: string,
  ): Promise<NameStatusEntry[]> {
    return this.prChangedEntriesForRange(cwd, `${baseRef}...${headRef}`);
  }

  /**
   * The same parsed entries over an already-decided `range`, so a merge
   * commit's own diff ({@link firstParentRange}) is read by the same parser as a
   * change request's branch pair.
   */
  private async prChangedEntriesForRange(
    cwd: string,
    range: string,
  ): Promise<NameStatusEntry[]> {
    const { stdout } = await this.git(cwd, ['diff', '-M', '-z', '--name-status', range]);
    return parseNameStatusZ(stdout);
  }

  /**
   * One diff, both views of it: the flat touched-path list every existing
   * caller reads, and the rename-aware pairs a read gate needs. The change-
   * request summary builder wants both, and must not pay for two `git diff`s
   * to get them — it is on the list path that is polled every 60s.
   */
  async changedPathsAndPairsForPr(
    workspaceId: string,
    baseBranch: string,
    headBranch: string,
    opts: { fetch?: boolean } = {},
  ): Promise<{ paths: string[]; pairs: ChangedPathPair[] }> {
    assertValidBranchName(baseBranch);
    assertValidBranchName(headBranch);
    const cwd = await this.refsCwd(workspaceId);
    // Same ref pinning and the same fetch skip as `changedPathsForPr`, for the
    // same reasons spelled out there.
    const pinned =
      opts.fetch === false ? await this.publishedPrCommits(cwd, baseBranch, headBranch) : null;
    const answer = (entries: NameStatusEntry[]) => ({ paths: flattenChangedPaths(entries, {}), pairs: changedPathPairs(entries) });
    // Answered without a turn at the workspace, as `changedPathsForPr` does.
    const known = pinned && this.changedEntriesByCommits.get(commitPairKey(pinned.base, pinned.head));
    if (known) return answer(known);
    if (!pinned) {
      await this.fetchPrRefs(cwd, baseBranch, headBranch);
    }
    return this.mutex.run(workspaceId, async () => {
      const at = pinned ?? (await this.publishedPrEnds(cwd, baseBranch, headBranch));
      return answer(await this.prChangedEntriesBetweenCommits(cwd, at.base, at.head));
    });
  }

  /**
   * See {@link IGitService.readChangedPathsTogether}. When the target moves,
   * every open request is a new pair of commits: one `git diff` each, one
   * after another under the workspace's reservation, kept merges waiting for
   * seconds. Here one process finds the fork points and one reads the diffs.
   * Commits alone are read, so no reservation is taken.
   */
  async readChangedPathsTogether(
    workspaceId: string,
    requests: ReadonlyArray<{ baseBranch: string; headBranch: string }>,
  ): Promise<void> {
    const cwd = await this.refsCwd(workspaceId);
    const unread = new Map<string, { base: string; head: string }>();
    for (const { baseBranch, headBranch } of requests) {
      assertValidBranchName(baseBranch);
      assertValidBranchName(headBranch);
      const at = await this.publishedPrCommits(cwd, baseBranch, headBranch);
      if (!at) continue;
      const key = commitPairKey(at.base, at.head);
      if (!this.changedEntriesByCommits.has(key)) unread.set(key, at);
    }
    const pairs = [...unread.values()];
    for (let i = 0; i < pairs.length; i += PAIRS_PER_READ) {
      const group = pairs.slice(i, i + PAIRS_PER_READ);
      // For each `base...head`: the head, the base, and a `^` line per fork point.
      const { stdout: forks } = await this.git(cwd, ['rev-parse', ...group.map(({ base, head }) => `${base}...${head}`)]);
      const lines = forks.split('\n').filter(Boolean);
      const forked: Array<{ base: string; head: string; fork: string }> = [];
      let at = 0;
      for (const { base, head } of group) {
        if (lines[at] !== head || lines[at + 1] !== base) throw new Error('git rev-parse did not answer the pairs it was asked');
        at += 2;
        // The first is the one `git diff base...head` reads from. None: no shared history, and no diff.
        if (lines[at]?.startsWith('^')) forked.push({ base, head, fork: lines[at]!.slice(1) });
        while (lines[at]?.startsWith('^')) at += 1;
      }
      if (forked.length === 0) continue;
      // `<head> <fork>` is the head compared with the fork as if that were its parent; `--always` names a head with no change too.
      const { stdout } = await this.git(cwd, ['diff-tree', '--stdin', '--always', '-r', '-M', '-z', '--name-status'], {
        input: forked.map(({ head, fork }) => `${head} ${fork}\n`).join(''),
      });
      const read = parseDiffTreesZ(stdout);
      if (read.length !== forked.length || read.some(({ commit }, n) => commit !== forked[n]!.head)) {
        throw new Error('git diff-tree did not answer the commits it was asked');
      }
      read.forEach(({ entries }, n) => this.rememberChangedEntries(commitPairKey(forked[n]!.base, forked[n]!.head), entries));
    }
  }

  private rememberChangedEntries(key: string, entries: NameStatusEntry[]): void {
    if (this.changedEntriesByCommits.size >= GitService.CHANGED_ENTRIES_MAX) {
      const oldest = this.changedEntriesByCommits.keys().next().value;
      if (oldest !== undefined) this.changedEntriesByCommits.delete(oldest);
    }
    this.changedEntriesByCommits.set(key, entries);
  }

  /**
   * {@link prChangedEntriesAt} for a pair of COMMITS, read once per pair
   * (see `changedEntriesByCommits`). The caller holds the reservation, as for
   * `prChangedEntriesAt`.
   */
  private async prChangedEntriesBetweenCommits(
    cwd: string,
    baseSha: string,
    headSha: string,
  ): Promise<NameStatusEntry[]> {
    const key = commitPairKey(baseSha, headSha);
    const known = this.changedEntriesByCommits.get(key);
    if (known) return known;
    let pending = this.changedEntriesInFlight.get(key);
    if (!pending) {
      pending = this.prChangedEntriesAt(cwd, baseSha, headSha)
        .then((entries) => {
          this.rememberChangedEntries(key, entries);
          return entries;
        })
        .finally(() => {
          if (this.changedEntriesInFlight.get(key) === pending) this.changedEntriesInFlight.delete(key);
        });
      // Same bound as the memo: evicting an in-flight entry costs at most one
      // redundant diff for that pair, never a lost answer.
      if (this.changedEntriesInFlight.size >= GitService.CHANGED_ENTRIES_MAX) {
        const oldest = this.changedEntriesInFlight.keys().next().value;
        if (oldest !== undefined) this.changedEntriesInFlight.delete(oldest);
      }
      this.changedEntriesInFlight.set(key, pending);
    }
    return pending;
  }

  /**
   * The merge-base commit of a change request's two branches (their origin
   * refs), or null when they share no history. This is the "before" the CR's
   * three-dot diff is read against — the ref a per-file revert restores from,
   * so the reverted file drops OUT of that same diff.
   */
  async mergeBaseForPr(
    workspaceId: string,
    baseBranch: string,
    headBranch: string,
  ): Promise<string | null> {
    assertValidBranchName(baseBranch);
    assertValidBranchName(headBranch);
    const cwd = await this.refsCwd(workspaceId);
    await this.fetchPrRefs(cwd, baseBranch, headBranch);
    return this.mutex.run(workspaceId, async () => {
      const baseRef = await this.resolvePublishedBranchRef(cwd, baseBranch);
      const headRef = await this.resolvePublishedBranchRef(cwd, headBranch);
      try {
        const { stdout } = await this.git(cwd, ['merge-base', baseRef, headRef]);
        return stdout.trim() || null;
      } catch (err) {
        // Exit 1 is git's specific "no common ancestor" answer; anything else
        // is an infra failure that must not masquerade as it.
        if ((err as { exitCode?: number }).exitCode === 1) return null;
        throw err;
      }
    });
  }

  /**
   * Where a change request forked from its target, and whether the target has
   * moved on since — for the two commits a detail read has ALREADY resolved
   * (no fetch, no ref resolution, same contract as `changedFilesForPr`'s `at`).
   *
   * `mergeBaseSha` is the "before" every file in the request is read against,
   * so an edit made on the target after the proposal never shows as something
   * the proposal deletes. `behind` is true when the target holds commits the
   * proposal does not (`head..base` is non-empty) — the proposal needs
   * updating before its diff and its eventual merge describe the same text.
   * No shared history: `mergeBaseSha: null`, and `behind` stays honest (the
   * target certainly has commits the proposal lacks).
   */
  async forkPointForPr(
    workspaceId: string,
    at: { baseSha: string; headSha: string },
  ): Promise<{ mergeBaseSha: string | null; behind: boolean }> {
    for (const sha of [at.baseSha, at.headSha]) {
      if (!/^[0-9a-f]{40,64}$/.test(sha)) {
        throw new VersionControlValidationError(`invalid commit sha: ${sha}`);
      }
    }
    const cwd = await this.refsCwd(workspaceId);
    return this.mutex.run(workspaceId, async () => {
      let mergeBaseSha: string | null = null;
      try {
        const { stdout } = await this.git(cwd, ['merge-base', at.baseSha, at.headSha]);
        mergeBaseSha = stdout.trim() || null;
      } catch (err) {
        // Exit 1 is git's "no common ancestor"; anything else is infra.
        if ((err as { exitCode?: number }).exitCode !== 1) throw err;
      }
      const { stdout: count } = await this.git(cwd, [
        'rev-list', '--count', `${at.headSha}..${at.baseSha}`,
      ]);
      return { mergeBaseSha, behind: Number.parseInt(count.trim(), 10) > 0 };
    });
  }

  /**
   * Every repo-relative path whose content differs between two commits on a
   * change request's own branch — what an update from the target actually
   * CHANGED about the proposal.
   *
   * Two-dot, because that is the question: not "what does this request
   * propose" (three-dot, against the target) but "what did the merge move
   * under the reviewers who already approved". `--no-renames` is what makes
   * the answer the conservative one: git detects renames BY DEFAULT
   * (`diff.renames` has been on since 2.9) and then reports only the new
   * path, which would leave an approval on the path a merge renamed AWAY
   * reading as untouched. Switched off, a rename reports as the old path
   * removed and the new one added, so an approval on either side is correctly
   * read as touched — a path that appears here loses its approval, and only a
   * path that does not appear keeps it.
   */
  async pathsChangedBetween(
    workspaceId: string,
    fromSha: string,
    toSha: string,
  ): Promise<string[]> {
    for (const sha of [fromSha, toSha]) {
      if (!/^[0-9a-f]{40,64}$/.test(sha)) {
        throw new VersionControlValidationError(`invalid commit sha: ${sha}`);
      }
    }
    return this.namesChanged(workspaceId, fromSha, toSha);
  }

  /**
   * Every repo-relative path a commit changed against its FIRST parent. For a
   * merge commit that is what the merge brought into the branch it landed on:
   * the paths a page open on that branch has to read again. Rename-blind, as
   * `pathsChangedBetween` is, so a file the merge renamed away is reported too.
   */
  async pathsChangedByCommit(workspaceId: string, sha: string): Promise<string[]> {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) {
      throw new VersionControlValidationError(`invalid commit sha: ${sha}`);
    }
    return this.namesChanged(workspaceId, `${sha}^1`, sha);
  }

  private async namesChanged(workspaceId: string, from: string, to: string): Promise<string[]> {
    const cwd = await this.refsCwd(workspaceId);
    return this.mutex.run(workspaceId, async () => {
      const { stdout } = await this.git(cwd, ['diff', '--no-renames', '-z', '--name-only', from, to]);
      // `-z` terminates each name with NUL, so the trailing field is empty —
      // and a tracked name may legally carry leading or trailing spaces, so
      // nothing is trimmed here.
      return [...new Set(stdout.split('\0').filter((name) => name !== ''))];
    });
  }

  /**
   * One file as it stood at a change request's fork point — the "before" side
   * of the request dialog's diff. `sha` must be a commit on the target
   * branch's published history (`origin/<baseBranch>`); anything else is
   * refused, so this can never become a read of an arbitrary commit. `null`
   * means the path did not exist at the fork point (the request adds it).
   */
  async readFileAtForkPoint(
    workspaceId: string,
    baseBranch: string,
    sha: string,
    relativePath: string,
  ): Promise<string | null> {
    assertValidBranchName(baseBranch);
    assertValidRelativePath(relativePath);
    if (!/^[0-9a-f]{40,64}$/.test(sha)) {
      throw new VersionControlValidationError(`invalid commit sha: ${sha}`);
    }
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      const cwd = await this.repoDir(workspaceId);
      const baseRef = await this.resolvePublishedBranchRef(cwd, baseBranch);
      try {
        await this.git(cwd, ['merge-base', '--is-ancestor', sha, baseRef]);
      } catch (err) {
        if ((err as { exitCode?: number }).exitCode === 1) {
          throw new VersionControlDomainError(
            `That commit is not part of "${baseBranch}" — it is not this request's fork point.`,
            404,
          );
        }
        throw err;
      }
      await this.assertNotTreeAtRef(cwd, sha, repoRelativePath, relativePath);
      return this.readFileAtRef(workspaceId, sha, repoRelativePath);
    });
  }

  /**
   * Whether `repoRelativePath` exists (as a file or tree) at `ref`. ONLY
   * git's own "that path is not at this ref" answer is false; an unresolvable
   * ref, a timeout, a locked or corrupt repository PROPAGATE — a revert that
   * read one of those as "absent" would decide wrongly what to restore.
   */
  async pathExistsAtRef(workspaceId: string, ref: string, repoRelativePath: string): Promise<boolean> {
    assertValidRelativePath(repoRelativePath);
    return this.mutex.run(workspaceId, async () => {
      // A commit or a published ref, asked of wherever the workspace's refs are.
      const cwd = await this.refsCwd(workspaceId);
      try {
        await this.git(cwd, ['cat-file', '-e', `${ref}:${repoRelativePath}`]);
        return true;
      } catch (err) {
        const stderr =
          (err as { stderr?: string }).stderr ?? (err instanceof Error ? err.message : String(err));
        if (/does not exist in|exists on disk, but not in/.test(stderr)) return false;
        throw err;
      }
    });
  }

  /**
   * Restore one path in the working tree (and index) to its content at `ref`;
   * a path ABSENT at `ref` is deleted — the revert of an added file is its
   * removal. Byte-exact via git itself (`checkout <ref> -- <path>`), never a
   * read-as-string round-trip that would mangle binary files. The caller owns
   * committing the result (see `commitFile`).
   */
  async restorePathFromRef(
    workspaceId: string,
    ref: string,
    repoRelativePath: string,
  ): Promise<void> {
    assertValidRelativePath(repoRelativePath);
    return this.mutex.run(workspaceId, async () =>
      this.restorePathUnlocked(await this.repoDir(workspaceId), ref, repoRelativePath),
    );
  }

  /** `restorePathFromRef`'s body, for a caller that already holds the workspace's reservation. */
  private async restorePathUnlocked(cwd: string, ref: string, repoRelativePath: string): Promise<void> {
    {
      let existsAtRef = true;
      try {
        await this.git(cwd, ['cat-file', '-e', `${ref}:${repoRelativePath}`]);
      } catch {
        existsAtRef = false;
      }
      if (existsAtRef) {
        await this.git(cwd, ['checkout', ref, '--', repoRelativePath]);
      } else {
        // First re-align the INDEX with HEAD for this path. A previous failed
        // attempt (the git-rm era of this method) can have left a staged
        // deletion — index entry gone — and `git add` can only stage a
        // deletion for a path the index still tracks. No-op on a clean tree.
        await this.git(cwd, ['reset', '-q', 'HEAD', '--', repoRelativePath]);
        // Then delete from the WORKING TREE only, never `git rm`: the
        // follow-up `commitFile` stages via `git add -- <path>`, and dropping
        // the index entry too made that add match nothing — the whole revert
        // failed with "pathspec did not match any files". A tracked file
        // missing from disk is exactly what `git add` records as deleted.
        await fs.rm(path.join(cwd, repoRelativePath), { force: true });
      }
    }
  }

  /** Fetch the two branches a CR spans so origin refs reflect the latest push. */
  private async fetchPrRefs(cwd: string, baseBranch: string, headBranch: string): Promise<void> {
    // Best-effort: a branch may be local-only (rare) or origin briefly
    // unreachable; `resolveBranchRef` still falls back to whatever is local.
    // `--no-write-fetch-head` — this runs on the CR-detail path (polled around
    // every merge) and only the `origin/<branch>` refs are read; writing two
    // for-merge FETCH_HEAD entries here can break a concurrent refresh in the
    // same clone (see `pull`).
    //
    // Explicit destination refspecs for the same reason as `mergeChangeRequest`:
    // "reflect the latest push" is exactly what a drifted `remote.origin.fetch`
    // silently stops delivering, and the CR diff would then be computed against
    // a stale head. Every caller `assertValidBranchName`s both branches.
    await this.fetchPublished(cwd, [baseBranch, headBranch]).then(
      () => void this.prFetchFailureLoggedAt.delete(cwd),
      (err: unknown) => this.notePrFetchFailure(cwd, err),
    );
  }

  /**
   * When each working copy's change-request fetch failure was last logged.
   * Holds only the working copies that are failing NOW: an entry goes the
   * moment that copy reaches the remote again, so the table never outgrows the
   * clones that cannot fetch, however many come and go over a process's life.
   */
  private readonly prFetchFailureLoggedAt = new Map<string, number>();

  /**
   * Say WHY a change request's branches could not be fetched, when the reason
   * is not the one that is expected.
   *
   * The fetch stays best-effort, so the caller goes on to resolve the refs
   * from whatever the clone already has. One failure is ordinary and says
   * nothing: a branch that is gone from the remote, which is what a retired
   * source branch looks like. Every OTHER failure is the working copy being
   * unable to reach the remote at all — a credential it does not have, a host
   * that does not answer — and swallowed, it resurfaced one step later as
   * `unknown branch` for a branch that was sitting on the remote the whole
   * time. A deployment logged that for every open change request on every
   * list, and nothing in the log said the fetch had been refused.
   *
   * Logged once a minute per working copy at most: the list asks once per open
   * request, and the reason is the same for all of them.
   */
  private notePrFetchFailure(cwd: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    if (isMissingRemoteBranchFailure(message)) {
      // The remote answered, and said the branch is not there: this working
      // copy reaches it, so whatever was logged about it before is over.
      this.prFetchFailureLoggedAt.delete(cwd);
      return;
    }
    const now = Date.now();
    if (now - (this.prFetchFailureLoggedAt.get(cwd) ?? 0) < 60_000) return;
    this.prFetchFailureLoggedAt.set(cwd, now);
    log.warn(
      `could not fetch change-request branches in the working copy "${path.basename(path.dirname(cwd))}": ` +
        'a branch it has not seen will be reported as unknown, though it may be on the remote.',
      { detail: redactGitToken(message, this.tokens) },
    );
  }

  /**
   * The patches {@link filePatchForPr} answers for each of `files`, in their
   * order, from ONE `git diff`. The same output lists the files it compared
   * (`--raw`), and null is answered unless that list is exactly `files`, one
   * patch each: git pairing a rename otherwise, a file that changed its type
   * (two patches) or a path another one matches. The caller then asks file by file.
   */
  private async filePatchesForPr(
    cwd: string,
    range: string,
    files: readonly PullRequestFile[],
  ): Promise<string[] | null> {
    const paths = files.flatMap((f) => (f.previousPath && f.previousPath !== f.path ? [f.previousPath, f.path] : [f.path]));
    let out: string;
    try {
      ({ stdout: out } = await this.git(cwd, ['diff', '-M', '-z', '--raw', '-p', '--no-color', range, '--', ...paths]));
    } catch {
      // Together they may be too much for one read; each alone may not be.
      return null;
    }
    // The list ends with an empty record, and the patches follow.
    const listEnd = out.indexOf('\0\0');
    if (listEnd < 0) return null;
    const listed = parseNameStatusZ(
      out
        .slice(0, listEnd)
        .split('\0')
        .map((token) => token.replace(/^:\d+ \d+ [0-9a-f.]+ [0-9a-f.]+ /, ''))
        .join('\0'),
    );
    // Every line of a file's content is prefixed in a patch, so only a file's header starts this way.
    const patches = out.slice(listEnd + 2).split(/\n(?=diff --git )/);
    if (listed.length !== files.length || patches.length !== files.length) return null;
    const same = files.every((f, i) => {
      const entry = listed[i]!;
      return entry.path === f.path && entry.previousPath === f.previousPath && entry.status === f.status;
    });
    if (!same) return null;
    // The split took the line end of every patch but the last.
    return patches.map((patch, i) => (i < patches.length - 1 ? `${patch}\n` : patch));
  }

  /** Unified-diff patch for one file across the CR range (rename-aware). */
  private async filePatchForPr(
    cwd: string,
    range: string,
    file: PullRequestFile,
  ): Promise<string | undefined> {
    // For a rename, pass both endpoints so `-M` renders it as a rename patch;
    // otherwise the single (destination, or base-side for deletes) path.
    const pathspec =
      file.previousPath && file.previousPath !== file.path
        ? ['--', file.previousPath, file.path]
        : ['--', file.path];
    try {
      const { stdout } = await this.git(cwd, ['diff', '-M', '--no-color', range, ...pathspec]);
      return stdout.length > 0 ? stdout : undefined;
    } catch {
      // A patch failure is cosmetic — the file still shows in the list.
      return undefined;
    }
  }

  // `workingStatus` + `diffFileWorking` removed: both reported the dirty
  // state of a workspace's working tree, which under save=share is always
  // empty. The frontend used these to render a "pending uncommitted edits"
  // panel and per-file diff — neither has a meaningful state to show
  // anymore. `diffFileBetweenBranches` + `diffFileAtCommit` still cover
  // the meaningful diff cases (cross-branch comparisons and history).

  /**
   * Strip the `knowledge-base/` prefix from a workspace-relative path so
   * it lines up with where git actually runs (`cwd = repoDir`, i.e. inside
   * `knowledge-base/`). The frontend stores `openFilePath` as a
   * workspace-relative path including that prefix because the file viewer
   * reads/writes through `WorkspaceService.readFile`, which resolves from
   * the workspace root. Git pathspecs, on the other hand, are resolved from
   * cwd — so without this normalization `git diff -- knowledge-base/X`
   * silently looks for `knowledge-base/knowledge-base/X` and returns
   * nothing, which the UI renders as "identical".
   *
   * No-op for paths already repo-relative (the agent tools and tests pass
   * those directly).
   */
  private stripRepoPrefix(relativePath: string): string {
    return relativePath.startsWith(`${this.kbDirName}/`)
      ? relativePath.slice(this.kbDirName.length + 1)
      : relativePath;
  }

  /**
   * The COMMITS both of a change request's branches point at in this clone
   * already, or null when either is unknown to it — the question behind
   * `changedPathsForPr`'s `fetch: false`, answered with the resolution itself
   * so the caller diffs precisely what it decided on. Only git's own "no such
   * ref" answers null; every other failure is the caller's to see, and
   * treating it as "not here" would spend a network fetch on a clone that is
   * broken for some other reason.
   */
  private async publishedPrCommits(
    cwd: string,
    baseBranch: string,
    headBranch: string,
  ): Promise<{ base: string; head: string } | null> {
    try {
      return await this.publishedPrEnds(cwd, baseBranch, headBranch);
    } catch (err) {
      if (err instanceof VersionControlValidationError) return null;
      throw err;
    }
  }

  /** The two commits a change request is read between, each resolved as {@link resolvePublishedBranch} does. */
  private async publishedPrEnds(
    cwd: string,
    baseBranch: string,
    headBranch: string,
  ): Promise<{ base: string; head: string }> {
    const base = (await this.resolvePublishedBranch(cwd, baseBranch)).sha;
    const head = (await this.resolvePublishedBranch(cwd, headBranch)).sha;
    return { base, head };
  }

  /**
   * `resolveBranchRef` with the preference reversed: the PUBLISHED ref
   * (`origin/<branch>`, just fetched by `fetchPrRefs`) before the local head.
   * A change request is a pair of published branches, and a clone's local
   * copy of the OTHER branch is whatever it was when the clone last touched
   * it — in a proposal's own workspace the local target is typically the
   * target as of the fork. Reading that made every request look up to date
   * and diffed it against a stale target. A local-only branch still resolves.
   */
  private async resolvePublishedBranchRef(cwd: string, branch: string): Promise<string> {
    return (await this.resolvePublishedBranch(cwd, branch)).ref;
  }

  /**
   * {@link resolvePublishedBranchRef} with the commit it resolved to — the
   * `rev-parse` that verifies the ref already prints it, so pinning a diff to
   * the commit costs nothing over naming the ref.
   */
  private async resolvePublishedBranch(
    cwd: string,
    branch: string,
    own?: OwnBranch | null,
  ): Promise<{ ref: string; sha: string }> {
    // A branch with no checkout is its one commit (`refsPlace`).
    if (own?.branch === branch) return { ref: `refs/remotes/origin/${branch}`, sha: own.commit };
    for (const prefix of ['refs/remotes/origin/', 'refs/heads/']) {
      const ref = `${prefix}${branch}`;
      // The ref file first (`readRefSha`): no process, same answer, same
      // freshness. Git is asked only for what the files cannot decide — a
      // missing ref is decided by the files and the loop moves on; an
      // unreadable one is git's to answer, as the authority.
      // The files are named by git's own name for the branch: nothing
      // converts a reference on the way to a file, as the runner does for git.
      const fromFiles = await readRefSha(cwd, `${prefix}${gitBranchOf(branch)}`);
      if (fromFiles === 'missing') continue;
      if (fromFiles !== 'unreadable') return { ref, sha: fromFiles.sha };
      try {
        const { stdout } = await this.git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
        return { ref, sha: stdout.trim() };
      } catch (err) {
        // Only git's own "no such ref" (exit 1 under --quiet) moves on to the
        // next candidate. A deadline or any other failure is not that answer:
        // skipping past it would pick the stale local copy, or call a real
        // branch unknown.
        if (!(err instanceof GitRunError) || err.timedOut || err.exitCode !== 1) throw err;
      }
    }
    throw new VersionControlValidationError(`unknown branch: ${branch}`);
  }

  /**
   * Every commit `branch` resolves to in this repository — its local head
   * and its published tip (`origin/<branch>`), whichever resolve, deduped,
   * `served` first. What a caller's read verdict is asked at: content of
   * another branch is served from one of them, and a grant at the served one
   * must not outrun a denial at the other (a draft's unshared commits may
   * carry rules its published tip does not, and the other way round) — the
   * rule the compare route always applied to both refs, pinned to commits.
   */
  private async branchCommits(cwd: string, branch: string, served: string, own?: OwnBranch | null): Promise<string[]> {
    const commits = [served];
    // A branch with no checkout is its one commit (`refsPlace`), never a stale local head.
    if (own?.branch === branch) return own.commit === served ? commits : [served, own.commit];
    for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
      // Null is ABSENT and nothing else (`revParseOrNull`): a lookup that
      // fails otherwise throws, so this list never quietly loses a commit.
      const sha = await this.revParseOrNull(cwd, ref);
      if (sha && !commits.includes(sha)) commits.push(sha);
    }
    return commits;
  }

  /**
   * Resolve a branch name to a concrete ref the local clone knows about.
   * Tries the local head first, falls back to the matching remote-tracking
   * ref. The workspace clone fetches all remotes on creation, so protected
   * branches are reachable through `origin/` even when the user has never
   * personally checked them out.
   */
  private async resolveBranchRef(cwd: string, branch: string, own?: OwnBranch | null): Promise<string> {
    // A branch with no checkout is its one commit (`refsPlace`).
    if (own?.branch === branch) return own.commit;
    for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
      try {
        await this.git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
        return ref;
      } catch {
        // Try the next candidate.
      }
    }
    throw new VersionControlValidationError(`unknown branch: ${branch}`);
  }

  // ── internals ──────────────────────────────────────────────────────────

  private readsFromStore = false;

  /**
   * From here on, the status and the branch list of a branch read from the
   * repository with no checkout (`WorkspaceService.readPlaceOf`, which must
   * be on too) are answered with no checkout made. Off, both make it, as
   * before.
   */
  readCheckoutlessFromStore(): void {
    this.readsFromStore = true;
  }

  private mirrorOfBranch: ((branchRef: string) => DraftsMirror) | null = null;

  /**
   * A draft with no checkout is moved in the shared repository and pushed to
   * the remote after, by `mirror`, where it was pushed inside each operation
   * (a merge, a file put back, its making, its deleting). Off, each pushes
   * as before. Each repository has its own mirror: given a resolver, the one
   * of a branch's repository is asked.
   */
  mirrorDraftsWith(mirror: DraftsMirror | ((branchRef: string) => DraftsMirror)): void {
    this.mirrorOfBranch = typeof mirror === 'function' ? mirror : () => mirror;
  }

  /** The mirror of the repository `branch` is in, or null when drafts are not mirrored. */
  private mirrorOf(branch: string): DraftsMirror | null {
    return this.mirrorOfBranch ? this.mirrorOfBranch(branch) : null;
  }

  /** The mirror of the repository the folder `cwd` belongs to. */
  private mirrorIn(cwd: string): DraftsMirror | null {
    return this.mirrorOf(this.refIn(cwd, 'HEAD'));
  }

  /**
   * For a branch read from the repository with no checkout: its name, where
   * git runs for it (the repository, whose `HEAD` is never read for it) and
   * the repository's fetch. Null when its checkout is read.
   */
  private async storePlaceOf(
    workspaceId: string,
  ): Promise<{ branch: string; gitDir: string; fetch: (opts: FetchOptions) => Promise<boolean> } | null> {
    if (!this.readsFromStore) return null;
    const place = await this.workspaceService.readPlaceOf(workspaceId);
    return place.store ? { branch: branchForWorkspaceId(workspaceId), gitDir: place.gitDir, fetch: place.store.fetch } : null;
  }

  /**
   * Where a file's history is read: the checkout at its `HEAD`, or, for a
   * branch read from the repository, the repository at the branch's commit
   * (the repository's own `HEAD` is the default branch's).
   */
  private async historyPlace(workspaceId: string): Promise<{ cwd: string; head: string }> {
    if (this.readsFromStore) {
      const place = await this.workspaceService.readPlaceOf(workspaceId);
      if (place.store) return { cwd: place.gitDir, head: place.store.tip };
    }
    return { cwd: await this.repoDir(workspaceId), head: 'HEAD' };
  }

  /**
   * Where a read that names branches runs: the checkout, or, for a branch
   * read from the repository with no checkout, the repository, with the
   * branch's own name answered by the commit every other read of it uses
   * (`readPlaceOf`): its published tip, where a checkout made now would
   * stand. Never a local head of it the repository may still hold from an
   * earlier checkout. Every other branch's refs are the repository's, alike
   * for every checkout.
   */
  private async refsPlace(workspaceId: string): Promise<{ cwd: string; own: OwnBranch | null }> {
    if (this.readsFromStore) {
      const place = await this.workspaceService.readPlaceOf(workspaceId);
      if (place.store) return { cwd: place.gitDir, own: { branch: branchForWorkspaceId(workspaceId), commit: place.store.tip } };
    }
    return { cwd: await this.repoDir(workspaceId), own: null };
  }

  /**
   * Where a read of PUBLISHED refs alone runs (a change request's commits,
   * its files, its fork point): the workspace's checkout, or, for a branch
   * with no checkout, the repository, whose remote-tracking refs are the same
   * ones every checkout reads. No checkout is made for it.
   */
  private async refsCwd(workspaceId: string): Promise<string> {
    return (await this.refsPlace(workspaceId)).cwd;
  }

  /**
   * Where a read "at `ref`" is asked: the checkout, or, for a branch read
   * from the repository, the repository with `ref` anchored to the branch's
   * commit (`refAtCommit`: `HEAD` and its steps are the branch's, any other
   * name is the repository's alike for every checkout). A name only a
   * checkout has is asked of the checkout, as before.
   */
  private async atRefPlace(workspaceId: string, ref: string): Promise<{ cwd: string; ref: string }> {
    if (this.readsFromStore) {
      const place = await this.workspaceService.readPlaceOf(workspaceId);
      if (place.store) {
        const anchored = refAtCommit(ref, place.store.tip);
        if (anchored !== null) return { cwd: place.gitDir, ref: anchored };
      }
    }
    return { cwd: await this.repoDir(workspaceId), ref };
  }

  private async statusInternal(workspaceId: string): Promise<WorkingTreeStatus> {
    // A branch read from the repository is read at its remote-tracking tip: a
    // checkout made now would stand there, clean, with origin no further on.
    const store = await this.storePlaceOf(workspaceId);
    if (store) return { branch: store.branch, hasUpstream: true, unmergedFromUpstream: false };
    const cwd = await this.repoDir(workspaceId);
    const branch = await this.currentBranch(cwd);
    // Defensive sanity check. Under save=share a dirty working tree has two
    // very different meanings:
    //   - Rows exist in `pending_commits` for this workspace → EXPECTED. The
    //     saves are on disk and their commits are still draining through the
    //     background worker (a bulk write can queue hundreds of rows, taking
    //     minutes). Not a bug — log quietly for observability.
    //   - No queued rows → files are dirty with nothing scheduled to commit
    //     them: an upstream bug (lock-release crashed mid-write, an external
    //     `git` invocation left state behind, etc.). Warn loudly.
    // Either way it's never surfaced to the user: the structured status no
    // longer carries an isDirty bit, which removes the only path by which a
    // transient working-tree blip used to leak into a user-facing 409.
    const porcelain = await this.git(cwd, ['status', '--porcelain=v1']);
    if (porcelain.stdout.trim().length > 0) {
      let queueExplainsIt = false;
      if (this.expectedDirtProbe) {
        try {
          queueExplainsIt = await this.expectedDirtProbe(workspaceId);
        } catch {
          // Probe failure (DB blip) must not break status — fall through to
          // the loud warning, which is the safe-side default.
        }
      }
      const dirtyList = porcelain.stdout.trim().replace(/\s+/g, ' ');
      if (queueExplainsIt) {
        log.info(
          `workspace=${workspaceId} branch=${branch} working tree is dirty while ` +
            `pending commits drain (expected — the background worker is catching up). ` +
            `Files: ${dirtyList}`,
        );
      } else {
        log.warn(
          `workspace=${workspaceId} branch=${branch} has a non-clean working ` +
            `tree under save=share with NO queued pending commits — this should never ` +
            `happen and likely indicates a missed lock-release commit. Files: ${dirtyList}`,
        );
      }
    }

    let hasUpstream = true;
    let unmergedFromUpstream = false;
    try {
      // We don't expose `unpushedCommits` anymore — under save=share every
      // commit is auto-pushed on lock release, so ahead is always 0. We only
      // care about "is origin ahead of us?" for the auto-pull driver.
      const behind = await this.git(cwd, ['rev-list', '--count', 'HEAD..@{u}']);
      unmergedFromUpstream = (parseInt(behind.stdout.trim(), 10) || 0) > 0;
    } catch {
      // Branch has never been published — nothing upstream to compare against.
      // Surfaces via `hasUpstream` so the UI can flag a never-shared draft.
      hasUpstream = false;
    }

    return { branch, hasUpstream, unmergedFromUpstream };
  }

  private async currentBranch(cwd: string): Promise<string> {
    const { stdout } = await this.git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const name = stdout.trim();
    // `HEAD` is git's answer for no branch at all, and no branch's name.
    return name === 'HEAD' ? name : this.refIn(cwd, name);
  }

  /**
   * The branch reference of the git branch `name` in the repository the
   * folder `cwd` belongs to. Git answers with its own names; everything above
   * this service, and every comparison in it, is in references.
   */
  private refIn(cwd: string, name: string): string {
    return branchRefFor(repositoryKeyOfDir(cwd), name);
  }

  /**
   * The protected branch of the repository the folder `cwd` belongs to, as a
   * reference: its default branch alone (when it is known).
   */
  private protectedIn(cwd: string): string[] {
    const own = this.kb.defaultBranchOfRepository(repositoryKeyOfDir(cwd));
    return own ? [own] : [];
  }

  /**
   * Ahead/behind of `ref` (a full ref like `refs/heads/foo` or
   * `refs/remotes/origin/foo`). When the branch exists locally (`hasLocal`),
   * prefer its configured upstream; otherwise — or when no upstream is set —
   * fall back to the nearest protected branch on origin, picking whichever
   * minimises "ahead" as a proxy for the fork point.
   */
  private async aheadBehindForBranch(
    cwd: string,
    shortName: string,
    ref: string,
    hasLocal: boolean,
  ): Promise<{ ahead: number | null; behind: number | null }> {
    if (hasLocal) {
      const upstream = await this.tryAheadBehind(cwd, ref, `${shortName}@{upstream}`);
      if (upstream) return upstream;
    }

    let best: { ahead: number; behind: number } | null = null;
    for (const p of this.protectedIn(cwd)) {
      if (p === shortName) continue;
      const res = await this.tryAheadBehind(cwd, ref, `refs/remotes/origin/${p}`);
      if (res && (best === null || res.ahead < best.ahead)) best = res;
    }
    return best ?? { ahead: null, behind: null };
  }

  private async tryAheadBehind(
    cwd: string,
    branch: string,
    base: string,
  ): Promise<{ ahead: number; behind: number } | null> {
    try {
      const { stdout } = await this.git(cwd, [
        'rev-list',
        '--left-right',
        '--count',
        `${base}...${branch}`,
      ]);
      const [behind, ahead] = stdout.trim().split(/\s+/).map((n) => parseInt(n, 10) || 0);
      return { ahead, behind };
    } catch {
      return null;
    }
  }

  /**
   * Read a repo-relative file's contents at an arbitrary git ref (a branch,
   * `origin/<branch>`, or a sha) WITHOUT checking it out. Returns `null` when
   * the path does not exist at that ref (mirrors the access resolver's
   * `showAtRef`) — the caller distinguishes "absent" from "present but empty".
   * Read-only: `git show <ref>:<path>` never mutates the working tree.
   */
  /**
   * Refuse a history pathspec that names a TREE at `ref`. The history
   * surfaces are per-file, and their read gate upstream checked exactly one
   * path — but `git show/diff -- <dir>` walks every child, and a directory
   * whose folder chain grants read can hold children whose own frontmatter
   * denies it. `git show <ref>:<dir>` even prints the tree listing. Absent
   * at the ref is fine (absent is not a tree — a deleted file's history is
   * still its own), and an unresolvable ref is left for the actual read to
   * report in its own words.
   */
  private async assertNotTreeAtRef(
    cwd: string,
    ref: string,
    repoRelativePath: string,
    displayPath: string,
  ): Promise<void> {
    let kind: string;
    try {
      const { stdout } = await this.git(cwd, ['cat-file', '-t', `${ref}:${repoRelativePath}`]);
      kind = stdout.trim();
    } catch (err) {
      // ONLY proven absence passes: the path missing at the ref, or the ref
      // itself unresolvable (a root commit's `^`), which the actual read
      // reports in its own words. Anything else — a locked repo, a corrupt
      // object, git failing to run — must not be read as "not a tree": a
      // guard that fails open on its own errors is not a guard.
      const msg = err instanceof Error ? err.message : String(err);
      if (
        /not a valid object name|invalid object name|does not exist in|unknown revision|bad revision|exists on disk, but not in/i.test(
          msg,
        )
      ) {
        return;
      }
      throw err;
    }
    if (kind === 'tree') {
      throw new VersionControlValidationError(
        `"${displayPath}" is a directory at that point in history — history is served per file`,
      );
    }
  }

  async readFileAtRef(
    workspaceId: string,
    ref: string,
    repoRelativePath: string,
  ): Promise<string | null> {
    const at = await this.atRefPlace(workspaceId, ref);
    return this.showAtRefIn(at.cwd, at.ref, repoRelativePath);
  }

  /** {@link readFileAtRef}, in a given repository folder (a checkout, or the repository for a branch with none). */
  private async showAtRefIn(cwd: string, ref: string, repoRelativePath: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(cwd, ['show', `${ref}:${repoRelativePath}`]);
      return stdout;
    } catch (err) {
      // ONLY "the path doesn't exist at this ref" maps to null. `git show
      // <ref>:<path>` reports that as `fatal: path '<p>' does not exist in
      // '<ref>'` (or `... exists on disk, but not in '<ref>'`). Any other
      // failure — an unresolvable ref, a corrupt object, a repo/IO error —
      // must PROPAGATE, not be misread as "absent": a caller that compares
      // base-vs-head content relies on the absent/present distinction being
      // truthful, so a swallowed error (both refs → null → "identical") would
      // fail OPEN. Fail closed instead.
      const stderr =
        (err as { stderr?: string }).stderr ?? (err instanceof Error ? err.message : String(err));
      if (/does not exist in|exists on disk, but not in/.test(stderr)) return null;
      throw err;
    }
  }

  /**
   * A repo-relative file's BYTES at an arbitrary git ref — the binary sibling
   * of {@link readFileAtRef}, with the blob's object id alongside them.
   *
   * `readFileAtRef` decodes stdout as UTF-8, which for a PNG or a PDF is not a
   * lossless round trip: every byte sequence that is not valid UTF-8 comes
   * back as U+FFFD and the file is ruined. A past version has to be delivered
   * byte for byte, so this reads through `cat-file --batch`, whose framing is
   * in BYTES (`<oid> <type> <size>\n<size bytes>\n`) rather than characters,
   * with the one reader of that protocol (`catFileBatchBytes`).
   *
   * One invocation, and absence is a PROTOCOL answer (`<spec> missing`) rather
   * than a parsed error message — which also covers `<sha>^` of a root commit,
   * where there is no "before" side at all. `null` therefore means exactly
   * "nothing is at that path on that side".
   *
   * The `oid` is the content's own hash, so it is what the HTTP route uses as
   * an ETag: cheaper than hashing the body again, and stable for a version
   * that by definition can never change.
   */
  private async blobAtRef(
    cwd: string,
    ref: string,
    repoRelativePath: string,
  ): Promise<{ bytes: Buffer; blobId: string } | null> {
    // The spec has to be ONE line: the path is refused a control character
    // twice over before it gets here (at the route's normaliser and again at
    // `assertValidRelativePath`), and the reader refuses one at the protocol —
    // `--batch` would otherwise read `<sha>:Docs/x.md\nzzz` as two object
    // names and answer about the first, under the gates of the second.
    const [outcome] = await catFileBatchBytes(this.gitRunner, cwd, [`${ref}:${repoRelativePath}`]);
    // A tree here would be the per-file gate bypassed, and `assertNotTreeAtRef`
    // is what refuses it before this runs; anything else non-blob (a tag, a
    // commit) is not a file either. Nothing to serve in either case.
    return outcome?.kind === 'blob' ? { bytes: outcome.bytes, blobId: outcome.objectId } : null;
  }

  /**
   * Refuse a sha that is not in the history of the branch this workspace has
   * checked out.
   *
   * A file's past is served per BRANCH: the history panel lists what `git log`
   * on this workspace's own branch touched, and every read of a past save has
   * to stay inside that list. Without this, a sha lifted from another branch —
   * or from a change request nobody approved — would be readable through the
   * workspace of a branch whose history never contained it, which is the
   * access rules of the viewed branch bypassed by a query parameter.
   *
   * `merge-base --is-ancestor` is the exact question, and a commit is its own
   * ancestor, so the branch head passes. Exit 1 is git's answer for "resolved,
   * and not an ancestor". An unresolvable object name — a made-up id — gets
   * the SAME refusal on purpose (see {@link VersionNotOnBranchError}), but only
   * when git's complaint NAMES that id; every other failure propagates, a
   * broken repository included. A guard that fails open on its own errors is
   * not a guard, and one that reports them as a refusal is worse than no
   * message at all.
   */
  private async assertOnBranchHistory(cwd: string, sha: string, head = 'HEAD'): Promise<void> {
    try {
      await this.git(cwd, ['merge-base', '--is-ancestor', sha, head]);
    } catch (err) {
      if (err instanceof GitRunError && !err.timedOut) {
        if (err.exitCode === 1) throw new VersionNotOnBranchError();
        const stderr = err.stderr ?? err.message;
        if (
          // The complaint has to be about THE SHA WE ASKED FOR. `HEAD` is the
          // other argument, and git spells its own failures the same way: a
          // repository with no commits answers "ambiguous argument 'HEAD'",
          // which is a broken workspace, not a version off the branch.
          // Refusing it as "not in this file's history" would hide an
          // infrastructure failure behind a sentence about access.
          stderr.toLowerCase().includes(sha.toLowerCase()) &&
          // git's wording for "I cannot resolve that" varies by subcommand and
          // by version — `merge-base` says "Not a valid commit name", others
          // "not a valid object name" / "unknown revision" — so every spelling
          // that means the same thing is listed rather than one guessed at.
          /not a valid (object|commit) name|no such commit|bad object|unknown revision|malformed object name|ambiguous argument/i.test(
            stderr,
          )
        ) {
          throw new VersionNotOnBranchError();
        }
      }
      throw err;
    }
  }

  /**
   * One file's BYTES at a save, exactly as they were — the `after` side of
   * `sha`, or the `before` side (`<sha>^`) for the save that deleted it.
   *
   * Every guard the text history surfaces apply, in the same order: the sha is
   * a sha, the save is on this branch, and the pathspec is not a directory at
   * that ref (a per-file gate upstream authorized one path, and a tree read
   * would hand over every child). `null` means the file was not there on the
   * side asked for.
   *
   * Runs inside the workspace's git turn — one turn for the whole read, so the
   * ancestry check and the bytes it authorizes cannot be separated by another
   * caller's checkout.
   */
  async fileBytesAtCommit(
    workspaceId: string,
    relativePath: string,
    sha: string,
    side: 'after' | 'before',
  ): Promise<{ bytes: Buffer; blobId: string } | null> {
    assertValidRelativePath(relativePath);
    if (!/^[a-f0-9]{7,40}$/i.test(sha)) {
      throw new VersionControlValidationError('invalid commit sha');
    }
    const repoRelativePath = this.stripRepoPrefix(relativePath);
    return this.mutex.run(workspaceId, async () => {
      // As the other history reads: the draft's commit for a branch read from the repository.
      const { cwd, head } = await this.historyPlace(workspaceId);
      await this.assertOnBranchHistory(cwd, sha, head);
      const ref = side === 'before' ? `${sha}^` : sha;
      await this.assertNotTreeAtRef(cwd, ref, repoRelativePath, relativePath);
      return this.blobAtRef(cwd, ref, repoRelativePath);
    });
  }

  /**
   * The commits on `ref` that touched `repoRelativePath`, newest first, at
   * most `limit` of them. What a skill's `version` is looked up through: each
   * commit is a copy of the file that may have declared a version. Renames are
   * not followed — a moved skill's earlier history is the old path's.
   */
  async pathHistory(
    workspaceId: string,
    ref: string,
    repoRelativePath: string,
    limit: number,
  ): Promise<string[]> {
    const at = await this.atRefPlace(workspaceId, ref);
    const { stdout } = await this.git(at.cwd, [
      'rev-list',
      `--max-count=${Math.max(1, Math.trunc(limit))}`,
      at.ref,
      '--',
      repoRelativePath,
    ]);
    return stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  }

  /**
   * Since where on HEAD's first-parent chain `repoRelativePath` has held what
   * `holds` asks of its content, without a break: the position (lower is
   * earlier) of the oldest commit in the unbroken run of the file's committed
   * versions, newest back, that satisfy `holds`. Null when the version on HEAD
   * does not: absent, deleted, or not committed yet. What decides which of two
   * people's personal tools keeps a secret namespace both claim: the one whose
   * file has DECLARED it longest, so a server added to an old `mcp.json`, or an
   * id edited into an old `.tool`, counts from that commit, not from the
   * file's. A version that stopped holding starts the run over, and so does a
   * move, with one exception: renames are not followed, as in `pathHistory`.
   * A position, not a commit date: two commits in the same second, or under a
   * clock that went back, keep their order; one commit is one position.
   *
   * The exception is a move from a path in `movedFrom`: the paths the caller
   * knows the platform itself may have moved the file from. When the commit
   * that put the file at `repoRelativePath` took the same content away from
   * exactly one of them, the file's versions go on at that path, from the
   * commit before. Content that differs, a path not taken away in that very
   * commit, or two that fit: no move, and the run starts at the file's own
   * first commit, as without `movedFrom`.
   *
   * First-parent: a change made on a draft reached HEAD when the draft was
   * merged (merges are `--no-ff`), not when the draft's own commit was made.
   * The path is literal (`git()` sets `GIT_LITERAL_PATHSPECS`), never a glob.
   *
   * Lock-free, like `pathHistory`: a read of history that a concurrent commit
   * can only extend, and a change committed a moment after this read is the
   * newer claim either way, which is what null already says.
   */
  async heldSince(
    workspaceId: string,
    repoRelativePath: string,
    holds: (content: string) => boolean,
    movedFrom: readonly string[] = [],
  ): Promise<number | null> {
    // The checkout, or the repository at the branch's commit for a branch read
    // with no checkout (`atRefPlace`), as `pathHistory` asks.
    const { cwd, ref: head } = await this.atRefPlace(workspaceId, 'HEAD');
    const touches = await this.touchesOf(cwd, head, repoRelativePath);
    // The file's first commit at this path, when no version before HEAD's was
    // missing: the only place a move can have put it here.
    const landing = touches.at(-1);
    if (landing && landing.blobId !== null && movedFrom.length > 0 && touches.every((t) => t.blobId !== null)) {
      const from = await this.takenAwayIn(cwd, landing.sha, landing.blobId, movedFrom);
      if (from !== null) touches.push(...(await this.touchesOf(cwd, `${landing.sha}^`, from)));
    }
    // The versions back to the newest one where the file was not there.
    const gap = touches.findIndex((t) => t.blobId === null);
    const run = gap < 0 ? touches : touches.slice(0, gap);
    if (run.length === 0) return null;
    // Every version in one process: a long-edited file costs a few git calls,
    // not one per edit.
    const versions = await catFileBatchBytes(this.gitRunner, cwd, run.map((t) => t.blobId as string));
    let since: string | null = null;
    for (const [k, { sha }] of run.entries()) {
      const version = versions[k];
      if (version?.kind !== 'blob') throw new Error(`git history of ${repoRelativePath} names a version at ${sha} that cannot be read`);
      if (!holds(version.bytes.toString('utf-8'))) break;
      since = sha;
    }
    if (since === null) return null;
    // That commit is on HEAD's first-parent chain, so its own first-parent
    // depth is its position on the chain.
    const { stdout: depth } = await this.git(cwd, ['rev-list', '--first-parent', '--count', since]);
    return Number(depth.trim());
  }

  /**
   * The commits on `from`'s first-parent chain that touched `repoRelativePath`,
   * newest first, each with the blob the file had after it, or null where the
   * commit left no file there.
   */
  private async touchesOf(
    cwd: string,
    from: string,
    repoRelativePath: string,
  ): Promise<{ sha: string; blobId: string | null }[]> {
    // Newest first: the newest commit that touched the file holds the version
    // at `from`. `--raw` names each version's blob from the commit's own tree
    // diff, so absence is git's TREE answer (a deletion's zero id), never the
    // object store's: a version whose blob cannot be read is a broken history
    // and throws, rather than reading as a claim that ended.
    const { stdout } = await this.git(cwd, [
      'log', '--first-parent', '--diff-merges=first-parent', '--no-renames', '--raw', '--no-abbrev',
      '--format=%H', from, '--', repoRelativePath,
    ]);
    const touches: { sha: string; blobId: string | null }[] = [];
    for (const line of stdout.split('\n')) {
      if (line.startsWith(':')) {
        // `:<old mode> <new mode> <old id> <new id> <status>\t<path>`: the path
        // is the literal one asked for. Only a regular file or a link holds
        // content; a deletion (mode 000000) and a submodule (160000) do not.
        const [, mode, , blobId] = line.slice(1).split(' ');
        const touch = touches.at(-1);
        if (touch) touch.blobId = mode === '100644' || mode === '100755' || mode === '120000' ? blobId ?? null : null;
      } else if (line.trim() !== '') {
        touches.push({ sha: line.trim(), blobId: null });
      }
    }
    return touches;
  }

  /**
   * The one path of `candidates` that commit `sha` took away (against its
   * first parent) while it held the blob `blobId`, or null when none or more
   * than one did. The commit's own diff and no other: `show` does not walk
   * back to an earlier commit that touched them, as `log` with a path would.
   * `-z`: a path comes back as itself, never C-quoted.
   */
  private async takenAwayIn(
    cwd: string,
    sha: string,
    blobId: string,
    candidates: readonly string[],
  ): Promise<string | null> {
    const { stdout } = await this.git(cwd, [
      'show', '--diff-merges=first-parent', '--no-renames', '--raw', '--no-abbrev', '-z',
      '--format=', sha, '--', ...candidates,
    ]);
    // `:<old mode> <new mode> <old id> <new id> D`, then the path, each NUL-ended.
    const fields = stdout.split('\0');
    const taken: string[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [, newMode, oldId] = fields[i]!.trim().replace(/^:/, '').split(' ');
      if (newMode === '000000' && oldId === blobId) taken.push(fields[i + 1]!);
    }
    return taken.length === 1 ? taken[0]! : null;
  }

  /**
   * Every file under `folder` at `ref`, repo-root-relative and in tree order.
   * A folder that does not exist at that ref lists nothing. NUL-delimited, so
   * a non-ASCII name comes back as itself rather than C-quoted, and one with
   * a leading or trailing space keeps it.
   */
  async listFilesAtRef(workspaceId: string, ref: string, folder: string): Promise<string[]> {
    const at = await this.atRefPlace(workspaceId, ref);
    const { stdout } = await this.git(at.cwd, ['ls-tree', '-r', '-z', '--name-only', at.ref, '--', folder]);
    return stdout.split('\0').filter((line) => line.length > 0);
  }

  /**
   * The commit `ref` names right now, or null when it names none (an unborn
   * `HEAD`, a ref that does not exist). A caller that reads several things
   * "at HEAD" pins the commit once with this and asks each read at that
   * commit, so a commit landing between the reads cannot hand it one
   * snapshot's files with another's rules.
   *
   * Null is ONLY "names no commit": `rev-parse --verify --quiet` says that
   * with exit status 1 and nothing on stderr. Any other failure — no
   * repository there, git itself failing, a deadline — is thrown, so a
   * caller cannot read a broken clone as an empty one.
   */
  async commitAtRef(workspaceId: string, ref: string): Promise<string | null> {
    const cwd = await this.repoDir(workspaceId);
    try {
      const { stdout } = await this.git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return stdout.trim() || null;
    } catch (err) {
      if (err instanceof GitRunError && !err.timedOut && err.exitCode === 1 && !(err.stderr ?? '').trim()) return null;
      throw err;
    }
  }

  /**
   * A clean `git status` for a path has two honest readings (already
   * committed; a queued re-apply of something that landed) and one dishonest
   * one: the bytes exist, but BESIDE the repository, because a caller wrote a
   * workspace-relative path without the `<kbDirName>/` prefix. Git never sees
   * that file, so returning null would report "nothing to commit" for a write
   * that silently never landed. Throw instead; the pending-commits ladder
   * escalates the row to a needs-attention notice rather than dropping it.
   *
   * The stray has to be PROVABLE, because some callers pass repo-relative
   * paths on purpose (the decline-revert flow): bytes at the
   * workspace-relative location AND nothing at
   * the same repo-relative location inside the clone. A clean, committed
   * file keeps its null even if something of that name sits beside the
   * clone, so an unrelated stray cannot abort a merge. Only ENOENT (or a
   * parent that is not a directory) means "absent"; any other stat failure
   * surfaces, so an unreadable stray is never reported as committed.
   */
  private async assertNoBytesBesideRepo(
    workspaceId: string,
    repoDir: string,
    relativePath: string,
    repoRelativePath: string,
  ): Promise<void> {
    if (relativePath !== repoRelativePath) return;
    const workspaceDir = await this.workspaceService.getWorkspacePath(workspaceId);
    if (!(await existsForCommitCheck(path.join(workspaceDir, relativePath)))) return;
    if (await existsForCommitCheck(path.join(repoDir, repoRelativePath))) return;
    assertInsideRepo(relativePath, this.kbDirName);
  }

  private async repoDir(workspaceId: string): Promise<string> {
    return path.join(await this.workspaceService.getWorkspacePath(workspaceId), this.kbDirName);
  }

  private async isPathUntracked(cwd: string, relativePath: string): Promise<boolean> {
    const { stdout } = await this.git(cwd, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      relativePath,
    ]);
    return stdout.trim().length > 0;
  }

  /**
   * Every git invocation this service makes goes through here, and from here
   * through the injected runner — which is what puts a deadline on it. The
   * environment, the buffer ceiling, the stdin handling and the error shape all
   * live in `NodeGitRunner` now; see `shared/git.contract.ts` for why.
   *
   * Errors arrive as `GitRunError`, which still carries `exitCode` and
   * `stderr`, so the callers that read those to tell an expected non-zero exit
   * from a real failure are unaffected.
   */
  private git(cwd: string, args: string[], opts?: Omit<GitRunOptions, 'encoding'>): Promise<GitRunResult> {
    const run = () => this.gitRunner.run(cwd, args, {
      ...opts,
      // `GIT_LITERAL_PATHSPECS=1` makes git treat every pathspec literally
      // instead of interpreting `[`, `]`, `*`, `?`, `!`, or `:(magic)` as glob
      // / magic syntax. KB files routinely arrive with bracketed prefixes like
      // `[Approved] foo.docx` or `[Updated 2025] bar.md`; the upload pipeline
      // (`writeFileBinary` + `releaseLock` + `commitFile`) passes the relative
      // path straight through to `git add` / `git checkout -- <path>`, which
      // would otherwise glob and either match the wrong file or no file at all.
      //
      // THIS service's setting, not the runner's: the startup runner spells its
      // literal paths as `:(literal)<path>`, which this variable would turn into
      // a search for a file literally named that.
      env: { GIT_LITERAL_PATHSPECS: '1', ...opts?.env },
    });
    // A write to the git config is a write to the ONE file every worktree of
    // the repository shares, which git refuses a second writer of rather than
    // waiting: it runs as the repository's administrator. Everything else —
    // a fetch, a commit, a branch delete — git serializes with its own locks,
    // as it does for any two worktrees of one repository.
    return writesSharedConfig(args) ? this.asRepositoryAdministrator(cwd, run) : run();
  }

  /** `run` as the repository's administrator when `cwd` is a worktree of it; as itself for a full clone. */
  private async asRepositoryAdministrator<T>(cwd: string, run: () => Promise<T>): Promise<T> {
    const repository = (await this.workspaceService.repositoryOfCheckout?.(cwd)) ?? null;
    return repository ? repository.exclusive(run) : run();
  }
}

/** Map a git status letter (`git diff --name-status`) to the DTO's `PrFileStatus`. */
function mapGitStatus(letter: string): PrFileStatus {
  switch (letter[0]) {
    case 'A': return 'added';
    case 'D': return 'removed';
    case 'R': return 'renamed';
    case 'C': return 'copied';
    case 'T': return 'changed'; // type change (e.g. file ↔ symlink)
    case 'M':
    default: return 'modified';
  }
}

interface NameStatusEntry {
  status: PrFileStatus;
  path: string;
  previousPath?: string;
}

/**
 * Parse `git diff -M -z --name-status` output. NUL-separated tokens: each record
 * is `<statusLetter>\0<path>`, or for a rename/copy `<Rxxx|Cxxx>\0<old>\0<new>`.
 */
/**
 * The flat touched-path list of a parsed `--name-status` diff. Lifted out of
 * `prChangedPathsAt` unchanged, so the pair-returning reader can share one
 * diff with it rather than running a second.
 */
function flattenChangedPaths(
  entries: NameStatusEntry[],
  opts: { forAccessCheck?: boolean } = {},
): string[] {
  // Deduped: both sides of a rename can collide with another entry's path.
  return [
    ...new Set(
      entries
        // A rename onto or off the placeholder is a real file removed or
        // added (see `withoutPlaceholderRename`): both of its paths are
        // touched, or filtering the placeholder would lose the file.
        //
        // Authorizing the change needs both sides of EVERY rename, not just
        // the placeholder's: git reports a rename under its new name alone,
        // and the old name is a path the change deletes.
        .flatMap((s) =>
          s.previousPath &&
          (opts.forAccessCheck || isFolderPlaceholder(s.path) || isFolderPlaceholder(s.previousPath))
            ? [s.previousPath, s.path]
            : [s.path],
        ),
    ),
  ];
}

/**
 * The changed files of a diff as read-gate pairs: every file the request
 * proposes, carrying the path it was renamed from when it has one.
 *
 * Normalised and filtered EXACTLY as `changedFilesForPr` does it, through the
 * same `withoutPlaceholderRename` and the same two drops — because this is the
 * file set a change-request LIST decides visibility over and that one is the
 * file set its DETAIL decides over, and the two answering differently is how a
 * list comes to advertise a request its own detail refuses (or to hide one the
 * detail serves). Any future change to one filter belongs in both.
 */
function changedPathPairs(entries: NameStatusEntry[]): ChangedPathPair[] {
  const byPath = new Map<string, ChangedPathPair>();
  for (const raw of entries) {
    // A rename between a real file and the placeholder is a removal or an
    // addition of the real side; after this, the placeholder filter below
    // cannot take the file with it.
    const entry = withoutPlaceholderRename(raw);
    if (isFolderPlaceholder(entry.path)) continue;
    byPath.set(entry.path, {
      path: entry.path,
      ...(entry.previousPath ? { previousPath: entry.previousPath } : {}),
    });
  }
  return [...byPath.values()];
}

export function parseNameStatusZ(out: string): NameStatusEntry[] {
  const tokens = out.split('\0');
  const entries: NameStatusEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const raw = tokens[i];
    if (!raw) { i += 1; continue; } // trailing empty token after the final NUL
    const letter = raw[0];
    if (letter === 'R' || letter === 'C') {
      const previousPath = tokens[i + 1];
      const path = tokens[i + 2];
      if (path === undefined) break; // malformed tail — stop rather than throw
      entries.push({ status: mapGitStatus(letter), path, previousPath });
      i += 3;
    } else {
      const path = tokens[i + 1];
      if (path === undefined) break;
      entries.push({ status: mapGitStatus(letter), path });
      i += 2;
    }
  }
  return entries;
}

/**
 * Parse `git diff-tree --stdin --always -z --name-status`: for each commit
 * asked, in order, its id and then its entries as {@link parseNameStatusZ}
 * reads them. A commit id stands where an entry's status would, and no
 * status looks like one, so a path never is taken for it.
 */
function parseDiffTreesZ(out: string): Array<{ commit: string; entries: NameStatusEntry[] }> {
  const tokens = out.split('\0');
  const read: Array<{ commit: string; entries: NameStatusEntry[] }> = [];
  for (let i = 0; i < tokens.length && tokens[i] !== ''; ) {
    const token = tokens[i]!;
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(token)) {
      read.push({ commit: token, entries: [] });
      i += 1;
      continue;
    }
    const length = /^[RC]/.test(token) ? 3 : 2;
    read.at(-1)?.entries.push(...parseNameStatusZ(tokens.slice(i, i + length).join('\0')));
    i += length;
  }
  return read;
}

/**
 * Undo a rename git detected between a real file and the empty-folder
 * placeholder. Deleting a folder's last file writes the placeholder, and
 * when that file was empty too, `-M` pairs the two as a 100% rename. The
 * pair is really a removal (or, the other way round, an addition) plus the
 * placeholder, which is never reviewed — so the entry becomes the real side
 * alone, and the caller's placeholder filter has nothing of it to drop.
 */
export function withoutPlaceholderRename(entry: NameStatusEntry): NameStatusEntry {
  const { previousPath } = entry;
  if (!previousPath || entry.status !== 'renamed') return entry;
  const toPlaceholder = isFolderPlaceholder(entry.path);
  const fromPlaceholder = isFolderPlaceholder(previousPath);
  if (toPlaceholder === fromPlaceholder) return entry;
  return toPlaceholder ? { status: 'removed', path: previousPath } : { status: 'added', path: entry.path };
}

interface NumstatEntry {
  additions: number;
  deletions: number;
  isBinary: boolean;
}

/**
 * Parse `git diff -M -z --numstat` output, in the SAME file order as
 * `--name-status` (both driven by `-M` over the same range). Each record is
 * `<add>\t<del>\t<path>` for a normal change, or `<add>\t<del>\t\0<old>\0<new>`
 * for a rename (empty path segment before the two NUL-separated names). Binary
 * files report `-` for both counts.
 */
export function parseNumstatZ(out: string): NumstatEntry[] {
  const tokens = out.split('\0');
  const entries: NumstatEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const raw = tokens[i];
    if (!raw) { i += 1; continue; }
    const m = raw.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!m) { i += 1; continue; }
    const isBinary = m[1] === '-' && m[2] === '-';
    const entry: NumstatEntry = {
      additions: m[1] === '-' ? 0 : Number(m[1]),
      deletions: m[2] === '-' ? 0 : Number(m[2]),
      isBinary,
    };
    if (m[3] === '') {
      // Rename: the two names follow as separate NUL-terminated tokens.
      i += 3;
    } else {
      i += 1;
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * Whether a git command WRITES the config — the one file every worktree of
 * the knowledge base's repository shares, which git refuses a second writer
 * of rather than waiting — and so must run as the repository's administrator
 * (`IKbRepository.exclusive`): a `config` that sets or unsets, a `remote`
 * change, a branch rename, delete or upstream change (its config section is
 * written, or removed with the branch), a push that sets the upstream. Reads
 * of the config are not writes. Nothing else is: the refs, `packed-refs` and
 * the object store are locked by git itself, and the worktree list is the
 * repository's own to serialize (`KbRepository`).
 *
 * Leading `-c key=value` / `-C dir` options are skipped to find the subcommand.
 */
function writesSharedConfig(args: readonly string[]): boolean {
  let i = 0;
  while (i < args.length && (args[i] === '-c' || args[i] === '-C')) i += 2;
  const sub = args[i];
  const rest = args.slice(i + 1);
  switch (sub) {
    case 'remote':
      return true;
    case 'config':
      return !rest.some((a) => /^(--get|--get-all|--get-regexp|--list|-l|--show-origin)$/.test(a));
    case 'branch':
      return rest.some((a) => /^(-d|-D|--delete|-m|-M|--move|-u|--set-upstream-to=.*|--unset-upstream)$/.test(a));
    case 'push':
      return rest.some((a) => a === '-u' || a === '--set-upstream');
    default:
      return false;
  }
}
