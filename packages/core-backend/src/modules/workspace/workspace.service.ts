import fs from 'node:fs/promises';
import { statSync } from 'node:fs';
import { logger } from '../../shared/logging.js';

const log = logger('workspace');
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { AuthUser, IWorkspaceService, WorkspaceInfo, FileTreeEntry } from '@bevel-software/platform-shared';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  validateRelativePath,
  FOLDER_PLACEHOLDER,
  isFolderPlaceholder,
  entryExistsMessage,
  type ExistingEntryKind,
} from '@bevel-software/platform-shared';
import { IGNORE_FILENAME, isAbsence, type IFsProbe, type IgnoreRules, type ITreeWalker, type TreeWalkOptions } from '../../shared/fs.contract.js';
import { BevelIgnoreStack, PathHeldError, WorkspaceMutex, assertRepoRootNameFree, normalizeWorkspacePath, assertValidBranchName, normalizeRepositoryAddress, readRefSha, sameRepository } from '../kb-fs/index.js';
import type { IKeyedLock, ISignal, JobDeclaration } from '../../contracts/state/index.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import { LOCKS } from '../../contracts/locks.js';
import { MAX_UPLOAD_BYTES } from './upload-limits.js';
import {
  DestinationTakenError,
  inspectDestination,
  renameNoReplace,
} from '../../shared/rename-no-replace.js';
import { GitRunError, type IGitRunner } from '../../shared/git.contract.js';
import type { KbContext } from '../../shared/kb-context.js';
import { NodeGitRunner } from '../version-control/index.js';
import { assertWithinDirectory } from '../../shared/path-containment.js';
import {
  assertNoGitInternalsSegment,
  assertNotGitInternals,
  hasGitInternalsSegment,
} from '../../shared/git-internals.js';
import { planZipEntries, type ZipPlanLimits, type ZipPlanSkip } from './zip-entry-rules.js';
import { landingObstacle, type LandingObstacle } from './landing-obstacle.js';
import {
  GitInternalsError,
  PathNotFoundError,
  PathTraversalError,
  UnreadableArchiveError,
  VersionControlValidationError,
} from '../../shared/domain-errors.js';
import {
  PRIMARY_REPOSITORY_KEY,
  branchRefFor,
  databaseSpaceIdOf,
  workspaceIdForBranch,
  branchForWorkspaceId,
  canonicalWorkspaceId,
  gitBranchOf,
  repositoryKeyOfBranch,
  repositoryKeyOfWorkspaceId,
} from '../../shared/workspace-id.js';
import { repositoryKeyOfDir } from '../../shared/repository-dirs.js';
import { StoreTree, type StoreObjects } from './startup/store-tree.js';
import { StoreWorkspaceView } from './store-workspace-view.js';
import {
  STORED_FILE_ADDRESS_MAX_BYTES,
  StoredFileError,
  namingStored,
  storedFileText,
  type IncomingFile,
  type ObjectLinkAnswer,
  type StoredFile,
  type StoredFileKeeps,
  type StoredFileReads,
} from '../file-storage/index.js';
import { DefaultBranchTree, type WalkedSpace } from './default-branch-tree.js';
import type { FloatingReads } from './floating-reads.js';
import type { DraftStore } from './draft-store.js';
import type { DraftSearchFolders, DraftSearchPlace } from './draft-search.js';
import { StoreReadFilesystem } from './store-read-filesystem.js';
import { DraftWriter, EXECUTABLE_MODE, FILE_MODE, draftAuthorOf, type DraftAuthor, type DraftChange, type DraftWriteDeps } from './draft-writer.js';
import type { LocalFilesystem } from '@mastra/core/workspace';
import {
  BranchNotFoundError,
  PushNeedsAgentResolutionError,
  RemoteBranchGoneError,
  VersionControlDomainError,
  isMissingRemoteBranchFailure,
} from '../../shared/domain-errors.js';
import { redactSecret, urlQuerySecrets } from '../../shared/redact-secret.js';
import { setAsideClone, setAsideRepository, setAsideRootFor, setAsideStamp } from './set-aside-clone.js';
import { workingCopyShape } from './kb-repository.js';
import {
  readTmpRef,
  stageTmpRef,
  statTmpRef,
  sweepTmpFolder,
  TMP_MAX_AGE_MS,
  TMP_SWEEP_INTERVAL_MS,
  WORKSPACE_TMP_DIR,
  type TmpFileStat,
} from './workspace-tmp.js';
import type { FetchOptions, IKbRepository } from './kb-repository.contract.js';
import type { IKbRepositories } from './kb-repositories.js';
import { resolverOf, type PerBranch } from './per-repository.js';
import {
  cloneCredentialConfigArgs,
  credentialHelperValue,
  cloneTrackingConfigArgs,
  fetchEveryBranchArgs,
  type FetchBesideMirror,
} from '../kb-fs/index.js';
import type { IDiffService } from '../diff/index.js';

/** At most the first `n` bytes of the file at `absolutePath` on disk. */
async function headOnDisk(absolutePath: string, n: number): Promise<Buffer> {
  const handle = await fs.open(absolutePath, 'r');
  try {
    const chunk = Buffer.alloc(n);
    const { bytesRead } = await handle.read(chunk, 0, n, 0);
    return chunk.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** One held path turn: the settled tail of the nested mutations launched inside it. */
interface HeldTurn {
  tail: Promise<void>;
}

/**
 * Workspaces are per-branch, not per-user (PLAN §3). One on-disk clone per
 * branch name, shared by every user editing that branch — coordination of
 * concurrent edits lives in the file-lock service, not in giving each user
 * their own clone.
 *
 * Workspace identity is the URL-encoded branch name. The mapping is
 * deterministic: every caller (backend, frontend, agent) can compute the
 * workspace id from a branch name and vice versa without a DB round-trip.
 *
 * Directory layout on disk:
 *   <workspacesRoot>/
 *     <encodeURIComponent(branch)>/
 *       knowledge-base/           # a worktree of the KB repository, on <branch>
 *   <repository>/knowledge-base.git  # the one repository (see `kb-repository.ts`)
 *
 * Bootstrap is lazy: the first call to `getOrCreateForBranch(branch)` adds
 * the branch's worktree, which copies no history. Subsequent callers — whether
 * the same user or a different one — share the same directory and the same
 * git operations are serialised through the workspace mutex elsewhere in the
 * codebase.
 *
 * A checkout folder that is still a full CLONE (from a release before
 * worktrees, which the KB startup phase converts at boot) is served as it is
 * until it is converted: every method here accepts both shapes.
 */

export interface UnzipResult {
  /** Workspace-relative directory the archive was extracted into. */
  destination: string;
  /** Workspace-relative paths of files that were written. */
  extracted: string[];
  /** Entry names from the archive that were not extracted, with the reason (e.g. an invalid name, a size cap). macOS metadata is dropped without a report. */
  skipped: { path: string; reason: string }[];
}

/**
 * Where `unzipFile` lands an archive's files: `LockingFilesystem.writeFiles`,
 * which takes every path's lock before it writes a byte and commits the whole
 * set as one change. A lock another holds refuses the batch with nothing
 * written ({@link PathHeldError}). A lock the lock's own gates refuse is handed
 * to `refused`, which skips that entry or refuses the batch. A write or commit
 * that fails commits nothing, with one exception: a commit whose push needs
 * resolution (`PushNeedsAgentResolutionError`) has landed, and only its sharing
 * is pending.
 */
export interface ArchiveLanding {
  writeFiles(
    writes: { path: string; content: Buffer }[],
    summary: string,
    deletes?: string[],
    /** Run with every lock held, after the locks' gates and before any byte lands: the writes that may still land. */
    check?: (writes: readonly { path: string; content: Buffer }[]) => Promise<{ path: string; content: Buffer }[]>,
    refused?: (path: string, err: unknown) => void,
  ): Promise<unknown>;
}

/**
 * Makes the landing of one person's extraction on one workspace. The app's
 * unzip route is handed one by the composition root, which is where the
 * lock-aware filesystem behind it is constructed.
 */
export type ArchiveLandingFor = (workspaceId: string, branch: string, user: AuthUser) => Promise<ArchiveLanding>;

/**
 * An archive refused whole: nothing in it was written or committed, and no
 * lock taken for it is still held.
 *
 * Raised by an archive's judge ({@link ArchiveEntryJudge}) for an entry that
 * decides the archive rather than only itself: a file no archive may carry,
 * or one of the archive's own access rules that cannot land. `entry` is the
 * workspace path (or, when it has none, the name in the archive) of the entry
 * that decided it.
 */
export class ArchiveRefusedError extends VersionControlDomainError {
  readonly kind = 'archive-refused' as const;
  constructor(
    readonly entry: string,
    message: string,
    status: number,
  ) {
    super(message, status, { kind: 'archive-refused', entry });
    this.name = 'ArchiveRefusedError';
  }
}

/**
 * How one archive's entries are judged, by both doors that land an archive
 * (the agent `unzip` tool and the app's unzip route, through `unzipFile`) and
 * by `apply_file_upload`. An extraction first asks two questions, each
 * before anything on disk at its path is looked at:
 *
 *  - `archive`: may the caller read the archive at `wsPath`, asked by
 *    `unzipFile` before it reads a byte of it. Throwing refuses the
 *    extraction with what was thrown: nothing is written and no entry is
 *    named. (`apply_file_upload` lands the caller's own upload, which is no
 *    file of the knowledge base, and does not ask it.)
 *  - `destination`: may the caller change the folder at `wsPath` the archive
 *    extracts into, asked by `unzipFile` before the folder is probed.
 *    Throwing refuses the extraction as `archive` does. (`apply_file_upload`
 *    asks its destination its own way.)
 *
 * Then one judge answers three questions about an entry:
 *
 *  - `entry`: may it be landed at all, asked before anything is locked or
 *    written. Throwing skips the entry with the thrown message; throwing
 *    `ArchiveRefusedError` refuses the whole archive.
 *  - `refusedAtLock`: taking the entry's lock threw — the lock's own gates
 *    refused it, or the lock service failed — with nothing written yet.
 *    Returning skips the entry with `err`'s message; throwing refuses the
 *    whole archive with what was thrown.
 *  - `skipped`: what an entry that will not land, for any reason, means for
 *    the archive: the whole-archive refusal to raise, or null when only the
 *    entry is skipped. (An extraction drops macOS metadata entries without
 *    asking.) `wsPath` is where the entry would land, or null when
 *    its name gives it no place.
 */
export interface ArchiveEntryJudge {
  archive(wsPath: string): Promise<void>;
  destination(wsPath: string): Promise<void>;
  entry(wsPath: string, kind: 'file' | 'dir'): Promise<void>;
  refusedAtLock(wsPath: string, err: unknown): void;
  skipped(wsPath: string | null, entryName: string, why: unknown): ArchiveRefusedError | null;
}

/**
 * The 409 an extraction answers when another holds a lock its landing needs.
 * It carries `PathHeldError`'s payload, `{ kind: 'path-held', path }`, as the
 * write tools that pass that error on do; its sentence is the extraction's
 * own, saying nothing was extracted.
 */
function extractionHeldRefusal(err: PathHeldError): VersionControlDomainError {
  return new VersionControlDomainError(
    err.lapsed
      ? `The extraction could not confirm it still held the lock on "${err.path}", so nothing was extracted. Try again.`
      : `"${err.path}" is being edited by ${err.holderName ?? 'another user'}, so nothing was extracted. Try again once they are done.`,
    409,
    { kind: 'path-held', path: err.path },
  );
}

// What one archive may land as one commit: an extraction (`unzipFile`) and an
// apply (`apply_file_upload`) both hold every entry's bytes in memory until
// that commit, so the property that makes the landing atomic is the one that
// makes a zip bomb expensive. These bound what one archive may expand into;
// an entry past them is skipped with the reason, and nothing else changes.
export const ONE_COMMIT_MAX_ENTRIES = 5_000;
export const ONE_COMMIT_MAX_TOTAL_BYTES = 128 * 1024 * 1024; // 128 MB uncompressed
/** The caps above and the one on a single file, as both surfaces hand them to `planZipEntries`. */
export const ONE_COMMIT_LIMITS: ZipPlanLimits = {
  entries: ONE_COMMIT_MAX_ENTRIES,
  totalBytes: ONE_COMMIT_MAX_TOTAL_BYTES,
  entryBytes: 100 * 1024 * 1024, // 100 MB per file
};

/** The refusal `unzipFile` reports for an entry whose target meets a link or the git folder. */
function obstacleRefusal(obstacle: LandingObstacle): Error {
  return obstacle.kind === 'link' ? new PathTraversalError() : new GitInternalsError();
}

/** What `unzipFile` reports, as `skipped[].reason`, for an entry the planner skipped. */
function unzipSkipReason(step: ZipPlanSkip): string {
  switch (step.reason) {
    case 'too_many_entries':
      return `Archive exceeds ${ONE_COMMIT_LIMITS.entries} entries`;
    case 'invalid_name':
      return step.detail;
    case 'escapes_destination':
      return 'Path escapes destination';
    case 'link':
      return 'Entry is a symbolic link, not a file';
    case 'directory_is_a_file':
      return 'Directory entry is at the path of a file in the same archive';
    case 'entry_too_large':
      return `Entry exceeds ${ONE_COMMIT_LIMITS.entryBytes} byte per-file limit`;
    case 'total_too_large':
      return `Archive exceeds ${ONE_COMMIT_LIMITS.totalBytes} byte total uncompressed limit`;
    case 'unreadable':
      return `Entry could not be read: ${step.detail}`;
  }
}

// Folder-download cap. The whole zip is built in memory by adm-zip (no
// streaming) so the cap also bounds peak heap usage for one download.
export const ZIP_DOWNLOAD_MAX_BYTES = 500 * 1024 * 1024;

// How many files one agent download request may carry: a bound on the lists a
// request builds before anything is judged.
export const DOWNLOAD_MAX_FILES = 10_000;

/**
 * Which of a folder's files a zip may pack: handed every file the walk found
 * (repository-relative, POSIX separators), answers the set to include. The
 * route builds one from the caller's `read` and `download` verdicts — see
 * `createFolderZip` for why it is required.
 */
export type ZipEntryFilter = (repoRelativePaths: string[]) => Promise<ReadonlySet<string>>;

/**
 * Thrown by `createFolderZip` when the cumulative uncompressed bytes exceed
 * `ZIP_DOWNLOAD_MAX_BYTES`. Carries a 413-ready message; the route layer
 * checks `instanceof` and maps it accordingly.
 */
export class FolderTooLargeError extends Error {
  constructor(public readonly limitBytes: number) {
    super(`Folder exceeds the ${limitBytes}-byte download size limit`);
    this.name = 'FolderTooLargeError';
  }
}

/**
 * A rename or move would land on a name something else already has. 409, like
 * every other precondition the caller has to clear first: nothing was moved,
 * and the entry already there is untouched.
 *
 * Lives here rather than in `shared/domain-errors.ts` because the sentence is
 * built by `entryExistsMessage` and that file deliberately imports no VALUE
 * from `@bevel-software/platform-shared`, only a type. It still extends
 * `VersionControlDomainError`, so the routes' `sendError` maps it to 409 with
 * `{ kind: 'entry-exists', … }` without knowing this class exists.
 */
export class EntryExistsError extends VersionControlDomainError {
  readonly kind = 'entry-exists' as const;
  constructor(readonly entryKind: ExistingEntryKind, readonly destination: string) {
    super(entryExistsMessage(entryKind, destination), 409, {
      kind: 'entry-exists',
      entryKind,
      destination,
    });
    this.name = 'EntryExistsError';
  }
}

/** Redact the tokens the runner authenticates with (every repository's) from an error message. */
function redactError(err: unknown, tokens: ReadonlyArray<string | null>): string {
  const msg = err instanceof Error ? err.message : String(err);
  return tokens.reduce<string>((out, token) => (token ? out.replaceAll(token, '***') : out), msg);
}

const FETCH_CACHE_TTL_MS = 30_000;
/** How long a file tree is built before the worker's other requests get a turn. */
const TREE_TURN_MS = 20;

/**
 * The bytes a conditional write compares against. An absent file reads as the
 * empty string, so `expectedContent: ''` means "expect nothing there yet".
 *
 * A directory at the path is a client error, not a 500 with a raw OS message:
 * `GET /file` counts EISDIR as "no file at this path", so the editor that
 * opened empty on that 404 would otherwise be told its save failed for an
 * unexplained internal reason. Anything else (EACCES, EIO) is a real read
 * failure and propagates: an unreadable file must not pass for an empty one.
 */
async function readForConditionalWrite(absolutePath: string, relativePath: string): Promise<string> {
  try {
    return await fs.readFile(absolutePath, 'utf-8');
  } catch (err) {
    if (isAbsence(err)) return '';
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EISDIR') {
      const notAFile: Error & { status?: number } = new Error(
        `"${relativePath}" is a directory, not a file.`,
      );
      notAFile.status = 400;
      throw notAFile;
    }
    throw err;
  }
}

/**
 * The published library's path rule, refused as a TYPED 400.
 *
 * The library throws a bare `Error('Invalid path: …')` — it is shared with
 * the frontend and cannot carry a backend domain type — and the routes used
 * to recognise that by its message prefix. Converting it here, at the one
 * layer that calls it, is what lets the route layer read a status off a
 * class like it does for every other refusal.
 */
function assertValidPath(relativePath: string): void {
  const reason = validateRelativePath(relativePath);
  if (reason) throw new VersionControlValidationError(`Invalid path: ${reason}`);
}

/** A conditional write's refusal: the file changed since its writer read it (409). */
function staleConditionalWrite(relativePath: string): Error & { status?: number } {
  const stale: Error & { status?: number } = new Error(
    `"${relativePath}" changed since you opened it. Reload it and apply your edit again, ` +
      'so the other change is not overwritten.',
  );
  stale.status = 409;
  return stale;
}

/** A write to a path a folder is at (400), as a conditional write's read says it. */
function directoryNotFile(relativePath: string): Error & { status?: number } {
  const notAFile: Error & { status?: number } = new Error(`"${relativePath}" is a directory, not a file.`);
  notAFile.status = 400;
  return notAFile;
}

/** An exclusive create over what is there (409). */
function alreadyThere(relativePath: string): Error & { status?: number } {
  const conflict: Error & { status?: number } = new Error(`"${relativePath}" already exists.`);
  conflict.status = 409;
  return conflict;
}

/** Throw the conditional write's 409 unless the file still holds `expectedContent`. */
async function assertConditionalWriteMatches(
  absolutePath: string,
  relativePath: string,
  expectedContent: string,
): Promise<void> {
  const current = await readForConditionalWrite(absolutePath, relativePath);
  if (current === expectedContent) return;
  const stale: Error & { status?: number } = new Error(
    `"${relativePath}" changed since you opened it. Reload it and apply your edit again, ` +
      'so the other change is not overwritten.',
  );
  stale.status = 409;
  throw stale;
}

/**
 * Per-directory read filter for the file tree. Given a batch of
 * workspace-relative entry paths (e.g. `staging-repo/Product/Knowledge/x.md`),
 * returns a verdict map keyed by those paths (`path → readable`). Injected by
 * the route from the access service so `WorkspaceService` stays access-agnostic
 * (it gets a function, not the access module). See `modules/access-model/kb-read-filter.ts`.
 */
export type ReadTreeFilter = (wsRelPaths: string[]) => Promise<Map<string, boolean>>;

/** What a branch with no checkout is read from (`WorkspaceService.readPlaceOf`). */
/**
 * The nodes of the spaces, as the workspace service reads and changes a
 * default branch through them (`WorkspaceService.useDefaultBranchContent`).
 * Built by the composition root over the spaces and `SpaceFiles`.
 */
export interface DefaultBranchContent {
  /**
   * Where the workspace path is in a space, when the workspace is the default
   * branch of the space's repository; null for a draft and for a path in no space.
   */
  place(workspaceId: string, wsPath: string): DefaultBranchPlace | null;
  /** The file's text; `absent` when nothing is at the place; `not-text` when its node keeps no text (git holds its bytes). */
  read(place: DefaultBranchPlace): Promise<{ text: string } | 'absent' | 'not-text'>;
  /**
   * The bytes of the file at the place, text or not; `absent` when no file
   * is there; null when its node names no bytes (the working copy has them).
   */
  bytes(place: DefaultBranchPlace): Promise<Buffer | 'absent' | null>;
  /** The stored file the file at the place is, when its node names one the object storage holds; else null. */
  stored(place: DefaultBranchPlace): Promise<StoredFile | null>;
  /** Write a file whatever its bytes are: text as text, anything else kept in git (D29). Git follows. */
  writeBytes(place: DefaultBranchPlace, bytes: Uint8Array, author: DraftAuthor): Promise<void>;
  /** Make the folder at the place, and the folders it lies in; nothing when it is there. Git follows. */
  makeFolder(place: DefaultBranchPlace, author: DraftAuthor): Promise<void>;
  /** Move the file, or the folder with what is in it, to another place of the same space. Git follows. */
  move(from: DefaultBranchPlace, to: DefaultBranchPlace, author: DraftAuthor): Promise<void>;
  /**
   * Several changes to the place's space as one change and one commit
   * (D57): every change `make` makes there lands together or not at all.
   */
  together<T>(place: DefaultBranchPlace, author: DraftAuthor, message: string, make: () => Promise<T>): Promise<T>;
  /** What is at the place: a file, a folder (the space itself is one), or nothing. */
  kind(place: DefaultBranchPlace): Promise<'file' | 'dir' | null>;
  /**
   * Write the file. `exists` when `failIfExists` found a file; `stale` when
   * the file no longer holds `expectedContent`. Git follows.
   */
  write(
    place: DefaultBranchPlace,
    content: string,
    author: DraftAuthor,
    expect: { failIfExists?: boolean; expectedContent?: string },
  ): Promise<'written' | 'exists' | 'stale'>;
  /** Remove the file, or the folder with what is in it. Git follows. */
  remove(place: DefaultBranchPlace, author: DraftAuthor): Promise<void>;
  /** The permanent removal of the file there from the object storage, to run once the file is removed; null when the object storage does not hold it. */
  permanentRemoval(place: DefaultBranchPlace): Promise<(() => Promise<void>) | null>;
  /**
   * The spaces of the repository whose default branch the workspace is, each
   * with the folder it shows and its nodes; none for a draft.
   */
  spacesOf(workspaceId: string): readonly WalkedSpace[];
}

/** A place in a space: the space, and the path inside it. */
/** A file the file storage kept as it arrived, for the write that will name it (`WorkspaceService.incomingFileAt`). */
export interface KeptIncomingFile {
  readonly file: StoredFile;
  /** The file's address, as its one line: what the write is given as the file's content. */
  readonly line: Buffer;
  /** Run the write. Only inside it is the address taken as this file, and not refused as one a caller wrote. */
  naming<T>(write: () => Promise<T>): Promise<T>;
  /** Take the file out of the storage again: the write was refused, or failed. Nothing when the path names the file after all. */
  discard(): Promise<void>;
}

export interface DefaultBranchPlace {
  readonly spaceId: string;
  readonly path: string;
}

export interface StoreReadFiles extends IFsProbe, ITreeWalker {
  /** The bytes of a file below the repository folder: the file itself, for one the file storage holds. */
  readBytes(p: string): Promise<Buffer>;
  /** The bytes as the repository holds them: the address, for a file the file storage holds. What a save is made over. */
  keptBytes(p: string): Promise<Buffer>;
  /** At most the first `n` of {@link keptBytes}. */
  keptHead(p: string, n: number): Promise<Buffer>;
  /** At most the first `n` bytes of a file below the repository folder, never holding more of it. */
  readHead(p: string, n: number): Promise<Buffer>;
  /** `readHead` of many files below the repository folder, in order, read together: one git process for the small ones. */
  readHeads(paths: readonly string[], n: number): Promise<Buffer[]>;
  /** Whether a link the repository holds lies along `p` (the path itself included). */
  linkAlong(p: string): Promise<boolean>;
  /** Where `p` lands with every link along it followed, as the disk resolves it (`GitInternalsLinks`). */
  realPath(p: string): Promise<string | null | undefined>;
  /** The git mode of the file at `p` itself, links not followed; null when no file is there. */
  modeOf(p: string): Promise<string | null>;
}

/** Where a workspace is read by a reader that runs git itself (`WorkspaceService.readPlaceOf`). */
export interface WorkspaceReadPlace {
  /** The repository folder of the workspace: its checkout's path, whether or not a checkout is there. */
  readonly repoDir: string;
  /** Where git runs for it: the checkout, or the shared repository when there is none. */
  readonly gitDir: string;
  /**
   * For a branch with no checkout: the commit it is read at, its files, and
   * the repository's fetch (its remote-tracking refs are the repository's).
   * Null when the checkout is read.
   */
  readonly store: {
    /**
     * The commit the files are read at. For a draft read over the default
     * branch as it stands now (`readDraftsOverDefaultBranch`), a commit
     * made for reading (`FloatingReads`): never one of the draft's own.
     */
    readonly commit: string;
    /** The draft's own commit, its published tip: what its history, and every read that names it as a branch, starts from. */
    readonly tip: string;
    readonly files: StoreReadFiles;
    fetch(opts: FetchOptions): Promise<boolean>;
    /** Which saves `files` holds over the commit (their ids), '' for none: a cache of what was read keys on it beside the commit. */
    readonly savesKey: string;
  } | null;
}

/**
 * A draft's saves not in a commit yet, as the reads of a branch with no
 * checkout take them (`readCheckoutlessFromStore`): the version-control
 * module's `DraftSavesService` answers it, wired by the composition root.
 */
export interface DraftSaveRows {
  savesOf(
    workspaceId: string,
  ): Promise<ReadonlyArray<{ path: string; blobId: string | null; mode: string | null; saveId: string }>>;
}

/**
 * {@link DraftWriteDeps} as the workspace service is handed them, for the
 * drafts of every repository: the content store is per repository, the rest
 * is the deployment's.
 */
export type DraftWriteDepsPerBranch = Omit<DraftWriteDeps, 'store'> & { readonly store: PerBranch<DraftStore> };

/** The state contracts the workspace service is handed (see `contracts/state`). */
export interface WorkspaceState {
  /** The deployment's lock: checkout setup, per-file writes and folder structure changes. */
  locks?: IKeyedLock;
  /** The deployment's signal: a working copy taken away on one server-worker is forgotten by the others. */
  signal?: ISignal;
}

export class WorkspaceService implements IWorkspaceService {
  /** Maps branch → absolute directory path. Lazily populated. */
  private readonly branchDirs = new Map<string, string>();

  /**
   * In-flight bootstrap promises keyed by branch — concurrent callers for
   * the same branch share a single clone instead of racing to overwrite
   * each other's working tree.
   */
  private readonly inFlightBootstraps = new Map<string, Promise<void>>();

  /** Per-workspace-dir `git fetch origin` timestamp + in-flight tracker. */
  private readonly lastFetchAt = new Map<string, number>();
  /** Whether the last fetch per repo SUCCEEDED — read by strict callers of `ensureRemotesFetched`. */
  private readonly lastFetchOk = new Map<string, boolean>();
  private readonly inFlightFetches = new Map<string, Promise<void>>();
  /**
   * The folder structure changes in flight on THIS server-worker, keyed by
   * RESOLVED absolute folder path — see {@link withFolderTurn}.
   */
  // eslint-disable-next-line bevel/no-worker-local-state -- orders this worker's own folder turns by overlap; the other workers are held off by the folder-structure lock around them
  private readonly folderTurns = new Map<string, Promise<void>>();
  /** This worker's hold of each checkout's folder-structure lock, while it has folder turns in flight there. */
  // eslint-disable-next-line bevel/no-worker-local-state -- the bookkeeping of a lock this worker holds; what it shares with the others is the lock itself
  private readonly folderHolds = new Map<string, { users: number; entered: Promise<void>; leave: () => void }>();
  /**
   * The turns the CURRENT async context already holds. Taking one it holds
   * runs straight through instead of waiting for itself, which is what lets a
   * caller wrap a whole read-decide-write sequence in a turn and still call
   * the ordinary write inside it.
   */
  /**
   * The turns the current async context holds, each with the tail of the
   * nested mutations already launched inside it — so a re-entrant call never
   * waits for the outer turn (that would hang) while two nested calls on the
   * same path, launched side by side inside one turn, still run one at a
   * time. The map is inherited by every child context; the entry object is
   * shared, which is what makes siblings queue on one tail.
   */
  private readonly heldTurns = new AsyncLocalStorage<ReadonlyMap<string, HeldTurn>>();

  /**
   * Late-bound by the composition root — DiffService depends on
   * WorkspaceService for path resolution.
   */
  private diffService: IDiffService | null = null;

  /**
   * Late-bound by the composition root: notified with the workspace id
   * right after a branch's clone is created. The git layer uses this to
   * skip the otherwise-redundant implicit `git fetch` on the first
   * `listBranches` — a fresh clone has already downloaded every ref.
   */
  private onWorkspaceCloned: ((workspaceId: string) => void) | null = null;

  constructor(
    private readonly workspacesRoot: string,
    /**
     * The KB remote. A GETTER is read per-clone, so a repository supplied
     * through the setup screen takes effect without restarting the process; a
     * plain string is still accepted for callers that have nothing to vary.
     *
     * `kbDirName` stays a plain string on purpose — it is threaded into a
     * dozen other services at construction, so making it live only here would
     * buy an inconsistency rather than a feature.
     */
    kbRepoUrl: string | (() => string),
    /**
     * The checkout folder's name, which branch a caller lands on when naming
     * none (the first repository's default), and each repository's own
     * default branch.
     */
    private readonly kb: Pick<KbContext, 'kbDirName' | 'layout'> & Partial<Pick<KbContext, 'defaultBranchOf' | 'landingBranch'>>,
    private readonly disk: ITreeWalker,
    /**
     * How git is run — see `shared/git.contract.ts`. The composition root
     * passes the one runner carrying the deployment's deadline and the
     * credentials every clone authenticates with; the default is the same
     * runner on its default deadline and no token, for a directly
     * constructed service.
     */
    private readonly gitRunner: IGitRunner = new NodeGitRunner(),
    /**
     * Where a working copy of a repository that is no longer the configured
     * one is kept. THE SAME VALUE THE KB STARTUP PHASE IS GIVEN — what the two
     * of them move must end up in one place, and omitting it here falls back to
     * a directory that does not survive a deployment's next recreate.
     *
     * Why, in one place: `setAsideRootFor` in `set-aside-clone.ts`.
     */
    private readonly setAsideRoot: string | undefined,
    /**
     * What surrounds the setting aside of ONE working copy when a branch is
     * opened and its clone turns out to be of another repository: given the
     * workspace id and the move, it runs the move. The composition root
     * passes what the startup phase does around its own set-asides: the
     * commit worker held still, the copy's queued commits held back for a
     * person, the locks on its branch dropped. If it throws, the copy stays
     * where it was and the branch is refused with that reason. Absent, the
     * move runs as it is.
     */
    private readonly aroundSetAside: (workspaceId: string, move: () => Promise<void>) => Promise<void> = (
      _workspaceId,
      move,
    ) => move(),
    /**
     * The deployment's repositories. Every branch workspace is a worktree of
     * the one its branch reference names (`shared/workspace-id.ts`) — THE
     * SAME INSTANCES THE KB STARTUP PHASE AND THE GIT LAYER USE, so that one
     * fetch per repository serves them all and its reservation is one. Built
     * by the composition root, never here.
     */
    private readonly repositories: IKbRepositories,
    /**
     * What this service keeps beyond one request, as the deployment's state
     * contracts (`contracts/state`). The composition root passes the ones
     * every server-worker shares; absent (a harness), each is this object's
     * own and reaches no other worker.
     */
    state: WorkspaceState = {},
    /**
     * Where the files people stage are kept (`workspace-tmp.ts`): one folder
     * per person, outside every working copy. The composition root passes a
     * folder on a volume that outlives a redeploy; the default, for a
     * directly constructed service, is beside the workspaces root.
     */
    private readonly stagedFilesRoot: string = path.resolve(workspacesRoot, '..', 'staged-files'),
  ) {
    this.kbRepoUrl = typeof kbRepoUrl === 'function' ? kbRepoUrl : () => kbRepoUrl;
    this.checkoutSetup = new WorkspaceMutex(LOCKS.checkoutSetup, state.locks);
    this.fileTurns = new WorkspaceMutex(LOCKS.filePath, state.locks);
    this.folderStructure = new WorkspaceMutex(LOCKS.folderStructure, state.locks);
    this.checkoutGone = new InvalidationRelay<string>(
      state.signal,
      { name: 'workspace-checkout-gone' },
      (workspaceId) => this.forgetCloneLocal(workspaceId),
      // Word of a checkout that went may have been missed: forget every one,
      // and find each again on the disk when it is next asked for.
      () => {
        for (const branch of [...this.branchDirs.keys()]) this.forgetCloneLocal(workspaceIdForBranch(branch));
      },
    );
  }

  /**
   * The deployment's first repository: the one it had before it could hold
   * several. For what is asked of the deployment and not of a branch (when
   * the remote was last reached); whatever acts for a branch asks
   * `repositories.ofBranch`.
   */
  get repository(): IKbRepository {
    return this.repositories.primary;
  }

  /**
   * The configured address of `repository`. The first repository's is the one
   * this service was given, as it always was; any other's is its own.
   */
  /** Every token a message is scrubbed of: each repository authenticates with its own. */
  private tokens(): Array<string | null> {
    return this.gitRunner.tokens?.() ?? [this.gitRunner.credentials.token()];
  }

  private configuredUrlOf(repository: IKbRepository): string {
    return repository.key === PRIMARY_REPOSITORY_KEY ? this.kbRepoUrl() : repository.configuredUrl();
  }

  /**
   * The default branch of the repository `branch` is in, as a branch
   * reference. A context that knows one repository (a harness) answers its
   * one default branch for it, and none for any other.
   */
  private defaultBranchOf(branch: string): string {
    return this.kb.defaultBranchOf?.(branch) ?? '';
  }

  /** Whether `branch` is a draft: any branch but its repository's default. A draft has no working copy. */
  private isDraft(branch: string): boolean {
    return this.defaultBranchOf(branch) !== branch;
  }

  /** The repository's objects for workspaces read without a checkout, by branch; null until `readCheckoutlessFromStore`. */
  private storeObjects: ((branchRef: string) => StoreObjects) | null = null;
  /** The tree each checkout-less branch was last read at, kept while its tip does not move. */
  // eslint-disable-next-line bevel/no-worker-local-state -- a cache checked against the branch's tip on every read: a worker whose entry is behind makes a new one
  private readonly storeTrees = new Map<string, StoreTree>();
  /** What sits beside a repository folder in a workspace (`tmp/`): read from the disk. */
  private besideDisk: IFsProbe & ITreeWalker | null = null;
  /** A draft's saves not in a commit yet, read over its commit (`readCheckoutlessFromStore`). */
  private draftSaveRows: DraftSaveRows | null = null;
  /** What a person's writes to a draft with no checkout go through (`writeDraftsToStoreWith`). */
  private draftWriteDeps: DraftWriteDepsPerBranch | null = null;
  /** Make a draft's saves held in the database its commits now (`bundleSavesBeforeCheckoutWith`). */
  private bundleBeforeCheckout: ((workspaceId: string, branch: string) => Promise<void>) | null = null;

  /** Where a draft with no checkout is read while the default branch moves on (`readDraftsOverDefaultBranch`). */
  private floating: ((branchRef: string) => Pick<FloatingReads, 'at' | 'changes'>) | null = null;
  /** Where the files a draft reads differently from the default branch are kept to be searched (`searchDraftsIn`). */
  private searchFolders: DraftSearchFolders | null = null;

  /**
   * From here on, a draft with no checkout that is read over the default
   * branch (`readDraftsOverDefaultBranch`) is SEARCHED with none made
   * (`searchPlaceOf`): the default branch's folder for the files it reads
   * as the default branch has them, and `folders` for the rest.
   */
  searchDraftsIn(folders: DraftSearchFolders): void {
    this.searchFolders = folders;
  }

  /**
   * Where a search of the workspace runs when its branch is a draft with no
   * checkout, read over the default branch: see {@link DraftSearchPlace}.
   * The draft's own folder is brought to what the draft holds now first.
   * Null when the checkout is searched, as before: the branch has one, it is
   * the default branch, or drafts are not read or searched this way.
   */
  async searchPlaceOf(workspaceId: string): Promise<DraftSearchPlace | null> {
    const folders = this.searchFolders;
    const floating = this.floating;
    if (!folders || !floating || !this.storeObjects) return null;
    const branch = branchForWorkspaceId(workspaceId);
    // The default branch of the draft's own repository: the one it is read over.
    const defaultBranch = this.defaultBranchOf(branch);
    if (branch === defaultBranch) return null;
    const at = await this.storeViewOf(workspaceId);
    const commit = at?.view.commit;
    if (!at || !commit) return null;
    const main = await this.defaultBranchHead(branch);
    if (main === null) return null;
    const [files, differing, saves, mainDir] = await Promise.all([
      at.view.regularFiles(),
      floating(branch).changes(main, commit),
      this.draftSaveRows ? this.draftSaveRows.savesOf(workspaceId) : [],
      this.getWorkspacePath(workspaceIdForBranch(defaultBranch)).then((dir) => fs.realpath(dir)),
    ]);
    // What the draft reads differently from the default branch's commit: its
    // own changes, in a commit or saved since. Only those still files are kept.
    const own = new Map<string, string>();
    for (const p of [...differing.map((c) => c.path), ...saves.map((s) => s.path)]) {
      const id = files.get(p);
      if (id !== undefined) own.set(p, id);
    }
    const ownDir = await folders.sync(workspaceId, this.kbDirName, own, (paths) => at.view.contentOfMany(paths.map((p) => own.get(p)!)));
    return { workspaceDir: at.workspaceDir, mainDir, ownDir, kbDirName: this.kbDirName, files: [...files.keys()], own: new Set(own.keys()), read: at.view };
  }

  /**
   * From here on, a draft with no checkout is read OVER THE DEFAULT BRANCH AS
   * IT STANDS NOW: a file the draft did not change is the default branch's
   * of today, not of the day the draft left it (`FloatingReads`). The
   * draft's branch does not move for it. On together with the saves of such
   * a draft going to the store: before that, its first save made a checkout
   * at its own commit, and the draft would have gone back to old content.
   *
   * `floating` makes the commits a draft is read at in the draft's own
   * repository: asked with the draft's branch reference.
   */
  readDraftsOverDefaultBranch(floating: PerBranch<Pick<FloatingReads, 'at' | 'changes'>>): void {
    this.floating = resolverOf(floating);
  }

  /**
   * The default branch's commit as its checkout stands (its local head in
   * the repository every checkout is a worktree of), else its published tip;
   * null when the repository knows neither.
   *
   * Of the repository `ofBranch` is in: a draft is read over the default
   * branch of its own repository. Named none, the first repository's.
   */
  async defaultBranchHead(ofBranch?: string): Promise<string | null> {
    const defaultBranch = ofBranch === undefined ? this.landingBranch() : this.defaultBranchOf(ofBranch);
    // A repository whose default branch is not known has no commit to answer.
    if (!defaultBranch) return null;
    const repository = this.repositories.ofBranch(defaultBranch);
    // Read from the ref files and compared with git's output: git's own name, not the reference.
    const name = gitBranchOf(defaultBranch);
    const local = `refs/heads/${name}`;
    const published = `refs/remotes/origin/${name}`;
    // From the ref files, with no process: this is asked by every read of
    // every draft (see `storeViewOf` on what a process per read costs). Git
    // is asked only when the files cannot say.
    let fromFiles = true;
    for (const ref of [local, published]) {
      const read = await readRefSha(repository.dir, ref);
      if (read === 'unreadable') {
        fromFiles = false;
        break;
      }
      if (read !== 'missing') return read.sha;
    }
    if (fromFiles) return null;
    const out = (await this.gitRunner.run(repository.dir, ['for-each-ref', '--format=%(refname) %(objectname)', local, published])).stdout;
    const heads = new Map(out.split(/\r?\n/).filter(Boolean).map((line) => line.trim().split(' ') as [string, string]));
    return heads.get(local) ?? heads.get(published) ?? null;
  }

  /**
   * Before a checkout is made of a draft that holds saves in the database,
   * `bundle` makes them its commits (the bundler, wired by the composition
   * root), so the checkout holds them.
   */
  bundleSavesBeforeCheckoutWith(bundle: (workspaceId: string, branch: string) => Promise<void>): void {
    this.bundleBeforeCheckout = bundle;
  }
  /** Each branch's commit with its saves on it, kept until a save or a new commit changes them. */
  // eslint-disable-next-line bevel/no-worker-local-state -- a cache checked against the draft's saves (read from the database) on every read: a worker whose entry is behind builds a new one
  private readonly savedTrees = new Map<string, { base: StoreTree; saves: string; tree: StoreTree }>();

  /**
   * From here on, a workspace whose branch has no checkout is READ from the
   * repository, at its remote-tracking tip, instead of being checked out to
   * be read: listing its files, reading one, asking whether one is there,
   * reading every page. Writing still makes the checkout (`getOrCreateForBranch`),
   * and the workspace is read from that checkout from then on.
   *
   * `disk` reads what sits beside the repository folder (the staged files
   * under `tmp/`), as it does for a workspace with a checkout. `objects` is
   * the repository's objects as these reads take them, bounded in what it
   * remembers (`GitStoreObjects` over the repository of the branch that is
   * read, built by the composition root: asked with the branch reference).
   *
   * `saves`, when given, are the draft's saves not in a commit yet
   * (its entries of the change queue): every read of a branch with no checkout sees them over
   * its commit, as a read of a checkout sees a save before its commit.
   */
  readCheckoutlessFromStore(disk: IFsProbe & ITreeWalker, objects: PerBranch<StoreObjects>, saves?: DraftSaveRows): void {
    this.besideDisk = disk;
    this.storeObjects = resolverOf(objects);
    this.draftSaveRows = saves ?? null;
  }

  /**
   * Where a READ of the workspace is answered from: its checkout, made if it
   * is missing (as every read was answered before), or, when reads of
   * checkout-less branches are on and the branch has none, the repository
   * (`view`). The checkout decides whenever anything is at its path: one
   * being made, one whose link is broken, a clone of an earlier release.
   */
  private async readPlace(workspaceId: string): Promise<{ workspaceDir: string; view: StoreWorkspaceView | null }> {
    // A failure to tell (git, the disk) is the caller's, not a reason to make
    // a checkout: `storeViewOf` answers null only for what the checkout decides.
    const view = this.storeObjects ? await this.storeViewOf(workspaceId) : null;
    if (view) return view;
    return { workspaceDir: await this.resolveWorkspaceDir(workspaceId), view: null };
  }

  /**
   * Where a reader that runs git itself (the access check) reads a workspace:
   * its checkout, made if it is missing, or, when reads of checkout-less
   * branches are on and the branch has none, the repository at the branch's
   * remote-tracking tip. `repoDir` is the checkout's path either way, so a
   * path under it names the same file. For a branch with no checkout, git runs
   * in the repository (`gitDir`) and `store` holds the commit and the files:
   * never the repository's `HEAD`, which is the default branch's.
   */
  async readPlaceOf(workspaceId: string): Promise<WorkspaceReadPlace> {
    const { workspaceDir, view } = await this.readPlace(workspaceId);
    const commit = view?.commit;
    if (view && commit) {
      const repository = this.repositories.ofBranch(branchForWorkspaceId(workspaceId));
      return { repoDir: this.repoRoot(workspaceDir), gitDir: repository.dir, store: { commit, tip: view.tip ?? commit, files: view, fetch: (opts) => repository.fetch(opts), savesKey: view.savesKey } };
    }
    const checkoutDir = this.repoRoot(view ? await this.resolveWorkspaceDir(workspaceId) : workspaceDir);
    return { repoDir: checkoutDir, gitDir: checkoutDir, store: null };
  }

  /** When each commit read from the repository was made, for the dates its entries report. */
  // eslint-disable-next-line bevel/no-worker-local-state -- a cache by commit id: a commit's date never changes, and a miss asks git
  private readonly commitDates = new Map<string, Promise<Date>>();

  /**
   * The agent tools' read-only filesystem for a branch read from the
   * repository with no checkout (`StoreReadFilesystem`), or null when the
   * branch has a checkout, or is not read that way: the caller then takes the
   * checkout's filesystem, as before. Nothing is made on disk for it.
   */
  async readOnlyFilesystemFromStore(workspaceId: string): Promise<LocalFilesystem | null> {
    // A branch the checkout decides for is the caller's `getFilesystem`; a
    // failure to read the repository is said, not turned into a checkout.
    const view = this.storeObjects ? (await this.storeViewOf(workspaceId))?.view : null;
    const commit = view?.commit;
    if (!view || !commit) return null;
    let date = this.commitDates.get(commit);
    if (!date) {
      const repositoryDir = this.repositories.ofBranch(branchForWorkspaceId(workspaceId)).dir;
      date = this.gitRunner.run(repositoryDir, ['show', '-s', '--format=%cI', commit]).then((r) => new Date(r.stdout.trim()));
      date.catch(() => this.commitDates.delete(commit));
      this.commitDates.set(commit, date);
      if (this.commitDates.size > 1_024) this.commitDates.delete(this.commitDates.keys().next().value!);
    }
    return new StoreReadFilesystem(view, await date);
  }

  /**
   * Where a write to a branch with no checkout lands (`StoreLockingFilesystem`):
   * its workspace and repository folders, by path only (no folder is made),
   * and how to read the branch NOW, its commit with its saves, fresh for each
   * operation, so a write reads what the one before it saved. Null when the
   * branch's checkout decides (it has one, or reads from the repository are
   * off): such a write goes to the checkout, as before.
   */
  async storeWritePlaceOf(
    workspaceId: string,
  ): Promise<{ workspaceDir: string; repoDir: string; read: { files(): Promise<StoreReadFiles>; reader(): Promise<StoreReadFilesystem> } } | null> {
    const place = this.storeObjects ? await this.storeViewOf(workspaceId) : null;
    if (!place) return null;
    const now = async () => {
      const at = await this.readPlaceOf(workspaceId);
      if (!at.store) throw new Error(`the draft of ${workspaceId} has a checkout now; its write is refused, and goes to the checkout when tried again`);
      return at.store.files;
    };
    return {
      workspaceDir: place.workspaceDir,
      repoDir: this.repoRoot(place.workspaceDir),
      read: {
        files: now,
        reader: async () => {
          const reader = await this.readOnlyFilesystemFromStore(workspaceId);
          if (!reader) throw new Error(`the draft of ${workspaceId} has a checkout now; its write is refused, and goes to the checkout when tried again`);
          return reader as StoreReadFilesystem;
        },
      },
    };
  }

  /**
   * The workspace folder the git-folder guard follows links in
   * (`createGitInternalsRouteGuard`), or null for a branch read from the
   * repository with no checkout, which has none on disk. Anything else is
   * `getWorkspacePath`, which makes a missing checkout.
   */
  async checkoutDirToGuard(workspaceId: string): Promise<string | null> {
    const { workspaceDir, view } = await this.readPlace(workspaceId);
    return view ? null : workspaceDir;
  }

  /**
   * The git-folder guard's resolved check for a branch read from the
   * repository with no checkout (`checkoutDirToGuard` answered null): each of
   * `inputs` goes through the disk check's own rule (`assertNotGitInternals`:
   * every way a spelling can land, a backslash as a separator or a
   * character, a leading slash or climb dropped), with the links the
   * repository holds followed in place of the disk's, and once more with
   * the repository folder in front, as a route names a path inside it. It is
   * refused (`GitInternalsError`) when one leads into a git folder: the
   * repository's own, by a link that climbs out and back in too, or another
   * one outside it, judged on the target's path, as the disk check judges
   * it. A loop is no path into it, as on disk. Nothing to check for a branch that has a checkout:
   * the disk check covers it.
   */
  async assertStoreInputsNotGitInternals(workspaceId: string, inputs: readonly string[]): Promise<void> {
    const place = this.storeObjects ? await this.storeViewOf(workspaceId) : null;
    if (!place) return;
    // The view answers where the repository's links lead (`StoreWorkspaceView.realPath`).
    const { workspaceDir, view: links } = place;
    for (const input of inputs) {
      await assertNotGitInternals(workspaceDir, input, undefined, links);
      for (const spelling of new Set([input, input.replace(/\\/g, '/')])) {
        const anchored = spelling.replace(/^[\\/]+/, '').replace(/^(\.\.?[\\/])+/, '');
        if (anchored === this.kbDirName || anchored.startsWith(`${this.kbDirName}/`)) continue;
        await assertNotGitInternals(workspaceDir, `${this.kbDirName}/${anchored}`, undefined, links);
      }
    }
  }

  /** The repository's answer for a branch with no checkout, or null when the checkout path must decide. */
  private async storeViewOf(workspaceId: string): Promise<{ workspaceDir: string; view: StoreWorkspaceView } | null> {
    const objectsOf = this.storeObjects;
    const besideDisk = this.besideDisk;
    if (!objectsOf || !besideDisk || !workspaceId) return null;
    const branch = branchForWorkspaceId(workspaceId);
    assertValidBranchName(branch);
    // A space kept in the database is its nodes, as any default branch is, and no repository has it.
    if (databaseSpaceIdOf(branch) !== null) return null;
    // The repository the branch is in. One the deployment does not have: the branch does not exist.
    const repository = this.repositories.ofBranch(branch);
    const objects = objectsOf(branch);
    // Only a default branch has a working copy that can decide. A draft is
    // always answered from the repository, whatever an earlier release left on disk.
    const draft = this.isDraft(branch);
    if (!draft) {
      if (this.branchDirs.has(branch)) return null;
      await this.awaitBootstrapOrEvict(branch).catch(() => undefined);
      if (this.branchDirs.has(branch)) return null;
    }
    // The branch's own folder name, whichever spelling of its id arrived (a
    // route's decoded `alice/feature`, a tool's `alice%2Ffeature`): the one a
    // checkout of it is made in (`getOrCreateForBranch`).
    const workspaceDir = this.workspaceDirWithinRoot(workspaceIdForBranch(branch));
    const repoDir = this.repoRoot(workspaceDir);
    // Anything at the checkout's path (only absence is no; a probe that fails otherwise is said).
    if (!draft && (await besideDisk.exists(repoDir))) return null;
    // As fresh as any other read of the remote's refs: one fetch for every
    // workspace, within the window (a repository not made yet is made by it).
    // One that fails is said, as making the checkout would say it (it asks
    // the remote for the branch): refs from before it are never served as
    // the branch's.
    if (!(await repository.fetch({ maxAgeMs: FETCH_CACHE_TTL_MS }))) {
      throw new Error(`git fetch origin failed: ${repository.lastFetchFailure() ?? 'unknown failure'}`);
    }
    // Git's own name: the ref files are read with it, not through the runner.
    const tip = `refs/remotes/origin/${gitBranchOf(branch)}`;
    // Read with no lock, on purpose: only the repository's refs and objects
    // are read, and an object never changes. A tip that moves while it is
    // read is the staleness every read of a draft tolerates: the next read
    // is of the new tip.
    //
    // WHERE THE TIP IS READ FROM: the ref files, with no process. This is
    // asked several times by every read of the draft (the tool's filesystem,
    // the read itself, the git-folder guard, the access check), and asked of
    // git it was two processes each time: under 750 readers the server spent
    // its time starting git, and answered in seconds where a checkout
    // answers in milliseconds (the rig, 2026-11-30). Git is asked only for
    // what the files cannot say, and once for the tree of a commit this
    // worker has not read the draft at before.
    const fromFiles = await readRefSha(repository.dir, tip);
    // Not on the remote: a draft does not exist then, and a default branch's working copy answers.
    if (fromFiles === 'missing') return null;
    let commit: string;
    let tree: string | undefined;
    if (fromFiles !== 'unreadable') {
      commit = fromFiles.sha;
    } else {
      // The files could not decide (a ref format this reader does not know):
      // git does. A branch pruned between the two calls fails this one read
      // with git's error, and the next read finds it gone.
      try {
        await this.gitRunner.run(repository.dir, ['show-ref', '--verify', '--quiet', tip]);
      } catch (err) {
        // Not on the remote (`show-ref` says so with exit 1 and nothing
        // else). Any other failure is git's, and is said.
        if (err instanceof GitRunError && err.exitCode === 1 && !err.timedOut) return null;
        throw err;
      }
      const out = (await this.gitRunner.run(repository.dir, ['rev-parse', `${tip}^{commit}`, `${tip}^{tree}`])).stdout;
      const [askedCommit, askedTree] = out.trim().split('\n').map((line) => line.trim());
      if (!askedCommit || !askedTree) throw new Error(`git rev-parse gave no commit and tree for ${tip}`);
      commit = askedCommit;
      tree = askedTree;
    }
    // A draft is read over the default branch as it stands now; the default branch is read as it is.
    let at: { commit: string; tree: string | undefined } = { commit, tree };
    // "The default branch" is the one of the draft's own repository.
    if (this.floating && branch !== this.defaultBranchOf(branch)) {
      const main = await this.defaultBranchHead(branch);
      if (main !== null) at = await this.floating(branch).at(commit, main);
    }
    let read = this.storeTrees.get(branch);
    if (!read || read.commit !== at.commit) {
      // A commit's tree never changes: asked once, when the commit is new here.
      const readTree = at.tree ?? (await this.gitRunner.run(repository.dir, ['rev-parse', `${at.commit}^{tree}`])).stdout.trim();
      if (!readTree) throw new Error(`git rev-parse gave no tree for ${at.commit}`);
      read = new StoreTree(repoDir, at.commit, readTree, objects);
    }
    // A write may have made the checkout while the refs were read: from then
    // on the checkout answers, as it does for every later read. Looked at
    // last, after everything this read waited for.
    if (!draft && (this.branchDirs.has(branch) || (await besideDisk.exists(repoDir)))) return null;
    this.storeTrees.set(branch, read);
    const saved = await this.withSavesOf(workspaceId, branch, read);
    // Every file is in a space: the view lists and reads rule files only there (before the spaces are known, everywhere).
    const spaces = {
      inSpace: (repositoryPath: string): boolean => !this.inSpace || this.inSpace(workspaceId, repositoryPath),
      leadsToSpace: (repositoryFolder: string): boolean => !this.leadsToSpace || this.leadsToSpace(workspaceId, repositoryFolder),
    };
    const stored = this.storedFiles;
    return {
      workspaceDir,
      view: new StoreWorkspaceView(
        saved.tree,
        besideDisk,
        saved.savesKey,
        commit,
        spaces,
        stored ? (repositoryPath, bytes, first) => stored.resolved(workspaceId, repositoryPath, bytes, first) : null,
      ),
    };
  }

  /**
   * `commitTree` with the branch's saves not in a commit yet on it, when it
   * has any: built once per set of saves (each save is a new `saveId`) and
   * per commit, and kept for the next read until either changes.
   */
  private async withSavesOf(
    workspaceId: string,
    branch: string,
    commitTree: StoreTree,
  ): Promise<{ tree: StoreTree; savesKey: string }> {
    const rows = this.draftSaveRows ? await this.draftSaveRows.savesOf(workspaceId) : [];
    if (rows.length === 0) {
      this.savedTrees.delete(branch);
      return { tree: commitTree, savesKey: '' };
    }
    const saves = rows.map((r) => r.saveId).join(',');
    const kept = this.savedTrees.get(branch);
    if (kept && kept.base === commitTree && kept.saves === saves) return { tree: kept.tree, savesKey: saves };
    // A save that no longer fits the draft's commit is left out of what is read, never a reason the draft cannot be read.
    const tree = await commitTree.withSaves(rows, (savePath, other) => {
      log.warn(`${branch}: a save of ${savePath} does not fit the draft's commit any more (${other} is there); the draft is read without it`);
    });
    this.savedTrees.set(branch, { base: commitTree, saves, tree });
    return { tree, savesKey: saves };
  }

  /** Tells the other server-workers when a working copy this one knew is taken away. */
  private readonly checkoutGone: InvalidationRelay<string>;

  /**
   * The work this service wants done on a timer, for the server-worker to
   * run (see `contracts/state/job.contract.ts`).
   *
   * The sweep of the staged files, hourly and at start, so what a previous
   * process left past its age goes without waiting: ONCE across the
   * deployment, since the folder is on the disk every server-worker shares
   * and several sweeps would only race each other to delete the same
   * entries.
   */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'workspace-tmp-sweep',
        runs: 'once',
        everyMs: TMP_SWEEP_INTERVAL_MS,
        run: async (signal) => {
          await this.sweepTmp(undefined, undefined, signal);
        },
      },
    ];
  }

  /**
   * One making (or taking away) of a branch's checkout at a time, across
   * server-workers. A checkout is on the shared disk, and one being made has
   * a `.git` long before its files: a second worker that looked meanwhile
   * would either adopt it half-made or take it for a crashed attempt and
   * wipe it. Key: the branch.
   */
  private readonly checkoutSetup: WorkspaceMutex;
  /** One mutation at a time per file, across server-workers. Key: the file's resolved path. See {@link withPathTurn}. */
  private readonly fileTurns: WorkspaceMutex;
  /** Folder structure changes in one checkout, one at a time across server-workers. Key: the checkout. See {@link withFolderTurn}. */
  private readonly folderStructure: WorkspaceMutex;

  /**
   * Whether the checkout folder `repoDir` is a worktree (its `.git` a file)
   * rather than a full clone. A stat, no git.
   */
  private async isWorktree(repoDir: string): Promise<boolean> {
    // Synchronous on purpose: it is one stat of a local file, and it sits in
    // front of the fetch joins (`ensureRemotesFetched`), where an await
    // between two concurrent callers' in-flight checks is what lets both
    // start a fetch.
    try {
      return statSync(path.join(repoDir, '.git')).isFile();
    } catch {
      return false;
    }
  }

  /**
   * Whether `repoDir` holds a working copy that can be served: a worktree of
   * the repository or a full clone. A worktree whose link to the repository is
   * broken is NOT one — it is an unfinished checkout, recreated on the next
   * open. Errors other than absence propagate.
   */
  private async hasWorkingCopy(repoDir: string): Promise<boolean> {
    const shape = await workingCopyShape(repoDir);
    return shape === 'worktree' || shape === 'clone';
  }

  /**
   * The repository behind a workspace when it is a worktree of it; null for a
   * full clone (which fetches on its own) or a workspace with no checkout.
   * For the git layer, which keys its fetches on this.
   */
  async sharedRepositoryOf(workspaceId: string): Promise<IKbRepository | null> {
    const workspaceDir = await this.resolveWorkspaceDir(workspaceId);
    return this.repositoryOfCheckout(path.join(workspaceDir, this.kbDirName));
  }

  /**
   * {@link sharedRepositoryOf}, for a caller that already has the checkout
   * folder. Which repository is read from the folder, as the git runner reads
   * it: a checkout's folder is named by its workspace id.
   */
  async repositoryOfCheckout(repoDir: string): Promise<IKbRepository | null> {
    return (await this.isWorktree(repoDir)) ? this.repositories.ofKey(repositoryKeyOfDir(repoDir)) : null;
  }

  /**
   * The set-asides in flight, one per branch. Two callers opening the same
   * branch both find the clone of another repository; the second waits for
   * the first's move instead of trying to move a directory that has gone.
   */
  private readonly inFlightSetAsides = new Map<string, Promise<void>>();

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  private readonly kbRepoUrl: () => string;

  setDiffService(diffService: IDiffService): void {
    this.diffService = diffService;
  }

  private defaultContent: DefaultBranchContent | null = null;

  /**
   * What a space holds on its default branch is its nodes (build note 22):
   * with this set, a text file of a space, on that space's default branch,
   * is read from its node and written, removed and created through it. Git
   * gets the change from the queue. A draft, and a path in no space, are
   * answered as before.
   */
  useDefaultBranchContent(content: DefaultBranchContent): void {
    this.defaultContent = content;
  }

  private storedFiles: StoredFileReads | null = null;

  /**
   * A file kept in the file storage is its address in git (D15). With this
   * set, a read of a branch from the repository, or from a checkout, gives
   * the file the address stands for.
   */
  readStoredFilesWith(reads: StoredFileReads): void {
    this.storedFiles = reads;
  }

  /** What bytes read from a checkout at `relativePath` (from the workspace folder) stand for. */
  private async fromCheckout(workspaceId: string, relativePath: string, bytes: Buffer, first?: number): Promise<Buffer> {
    const rel = relativePath.split(path.sep).join('/');
    if (!this.storedFiles || !rel.startsWith(`${this.kbDirName}/`)) return bytes;
    return this.storedFiles.resolved(workspaceId, rel.slice(this.kbDirName.length + 1), bytes, first);
  }

  private incomingFiles: StoredFileKeeps | null = null;

  /** With this set, a file too large to hold is kept in the file storage as it arrives (`incomingFileAt`). */
  keepIncomingFilesWith(keeps: StoredFileKeeps): void {
    this.incomingFiles = keeps;
  }

  /**
   * How a file of `size` bytes is written at `wsPath` without being held:
   * the file storage keeps it as it arrives, and the write is then given
   * its address in place of its bytes. Null where that cannot be: the
   * deployment has no file storage, the storage leaves a file of that size
   * to git, the path is in no space, or the branch is a checkout on disk
   * (its files are their own bytes). A file such a path cannot take this
   * way is written from its bytes, held whole, as any other.
   *
   * Nothing is checked here that the write checks: `keep` puts the bytes
   * in the bucket, and the caller then makes the write inside `naming`, as
   * whoever it writes for, under the lock it writes under. A write that is
   * refused or fails leaves the caller to `discard` what was kept.
   */
  async incomingFileAt(
    workspaceId: string,
    wsPath: string,
    size: number,
    author?: DraftAuthor,
  ): Promise<{ keep(file: IncomingFile): Promise<KeptIncomingFile> } | null> {
    const keeps = this.incomingFiles;
    if (!keeps || !this.authorOf(author)) return null;
    let repositoryPath: string;
    let replaces: () => Promise<StoredFile | null>;
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) {
      if (inNodes.path === '') return null;
      repositoryPath = wsPath.slice(this.kbDirName.length + 1).replace(/\/+$/, '');
      replaces = () => this.defaultContent!.stored(inNodes);
    } else {
      const inStore = await this.storeWriteAt(workspaceId, wsPath);
      if (!inStore) return null;
      const rel = inStore.relativePath.split(path.sep).join('/');
      if (!rel.startsWith(`${this.kbDirName}/`)) return null;
      repositoryPath = rel.slice(this.kbDirName.length + 1);
      replaces = async () => {
        const now = await inStore.writer.at(inStore.absolutePath, inStore.relativePath);
        return now.bytes === null ? null : (this.storedFiles?.fileAt(workspaceId, repositoryPath, now.bytes) ?? null);
      };
    }
    if (!keeps.takes(workspaceId, repositoryPath, size)) return null;
    return {
      keep: async (file) => {
        // Only so every state of one file stays under one id: a path that cannot be read yet is a new file.
        const kept = await keeps.keepFrom(workspaceId, repositoryPath, file, await replaces().catch(() => null));
        if (kept === null) throw new Error(`the file storage took no file for "${wsPath}", which it said it takes`);
        return {
          file: kept,
          line: Buffer.from(storedFileText(kept), 'utf-8'),
          naming: (write) => namingStored(kept, write),
          discard: async () => {
            // Never a file the path came to name after all (a write that failed once its save had landed):
            // an object nothing names costs room, and an address that names nothing is a lost file.
            // A path that cannot be asked leaves the object where it is, for the same reason.
            if ((await replaces())?.key === kept.key) return;
            await keeps.discard(workspaceId, repositoryPath, kept);
          },
        };
      },
    };
  }

  private uploadLimit: () => number = () => MAX_UPLOAD_BYTES;

  /** Where the most one uploaded file may be is read from: the object storage's limit, when the deployment has one. */
  limitUploadsBy(limit: () => number): void {
    this.uploadLimit = limit;
  }

  /** The most one uploaded file may be, in bytes, as it is now. */
  maxUploadBytes(): number {
    return this.uploadLimit();
  }

  setWorkspaceClonedListener(listener: (workspaceId: string) => void): void {
    this.onWorkspaceCloned = listener;
  }

  /**
   * Every branch name this process has been shown to be real: named by a
   * listing of origin's branches, or registered as a clone of ours. Together
   * with the clones still on disk this is the whole of what the platform
   * KNOWS about branch names — and the difference between "your link is to a
   * branch that was deleted" (410) and "there is no branch by that name"
   * (404).
   *
   * Names ACCUMULATE and are never removed, and the two halves of that are
   * the same rule: the evidence we need is evidence about a branch that is
   * no longer there. Replacing the set on each listing would forget a
   * deleted branch at the moment its deletion becomes the thing we have to
   * report; evicting an old name would silently turn a long-dead branch back
   * into "never existed"; dropping a clone's name when its workspace is swept
   * would do that to a branch we cloned ourselves. So nothing here is ever
   * dropped. Growth is one short string per distinct branch name origin has
   * ever shown this process — kilobytes for any real repository, and reset
   * by a restart.
   *
   * In memory only, by the spec's decision — no new persistence. A restart
   * forgets a deleted branch whose clone was already retired, and that name
   * then reads as unknown, which is exactly what the platform then knows.
   *
   * PER SERVER-WORKER, ON PURPOSE. Each worker keeps its own set and the
   * workers do not tell each other: what they share is the disk, so a branch
   * with a clone is known to all of them. For a deleted branch with no clone
   * left, one worker may answer 410 and another 404, as a single process
   * does before and after a restart. Both say the branch cannot be opened;
   * only the wording differs, and that is not worth a shared record or a
   * message between workers.
   */
  private readonly branchesEverHeardOf = new Set<string>();

  /**
   * Record the branch names a listing returned. Called by the git layer after
   * every `listBranches` (wired in the composition root), which is the one
   * place the platform ever sees origin's set of branches.
   */
  noteBranchesListed(names: readonly string[]): void {
    for (const name of names) this.branchesEverHeardOf.add(name);
  }

  /**
   * Register a branch's clone directory — the only writer of `branchDirs`, so
   * that every clone this process opens (fresh, adopted off disk, or handed
   * over by a concurrent bootstrap) also leaves its branch name in
   * `branchesEverHeardOf`. `branchDirs` is a cache of live clones and loses the
   * branch when its workspace is swept; the name left behind is the record
   * that the branch was real, and outlives the clone.
   */
  private registerBranchDir(branch: string, workspaceDir: string): void {
    this.branchDirs.set(branch, workspaceDir);
    this.branchesEverHeardOf.add(branch);
  }

  /**
   * Has the platform ever heard of this branch? A clone of it — registered in
   * this process, remembered from one, or sitting on disk from a previous one
   * — or a listing that named it. Only asked on the failure path, where
   * origin has just answered that it has no such ref: a yes means the branch
   * was deleted (410), a no means it never existed as far as the platform is
   * concerned (404).
   */
  private async hasHeardOfBranch(branch: string): Promise<boolean> {
    if (this.branchDirs.has(branch)) return true;
    if (this.branchesEverHeardOf.has(branch)) return true;
    // The repository's own record of the remote: a branch whose tip a fetch
    // brought is one the platform has heard of, whether or not it has a
    // checkout. This is what answers for a draft that is read from the
    // repository and never checked out: without it every tool call on such a
    // draft asked the remote whether the branch exists (`isBranchMissing`),
    // a process and a network round trip each (the rig, 2026-11-30).
    // (The ref file is read with git's own name for the branch, in the branch's repository.)
    const repository = this.repositories.ofKey(repositoryKeyOfBranch(branch));
    const tip = repository ? await readRefSha(repository.dir, `refs/remotes/origin/${gitBranchOf(branch)}`) : 'missing';
    if (tip !== 'missing' && tip !== 'unreadable') {
      this.branchesEverHeardOf.add(branch);
      return true;
    }
    try {
      await fs.access(path.join(this.workspacesRoot, workspaceIdForBranch(branch), this.kbDirName, '.git'));
      return true;
    } catch (err) {
      // Only "there is nothing there" answers the question. A permission or
      // I/O fault means we could not look, and a storage failure of ours must
      // not be reported to the caller as a branch that never existed: it
      // stays the 500 the operator reads.
      if (isAbsence(err)) return false;
      throw err;
    }
  }

  /**
   * The branch references, one per repository, of the branches this platform
   * has heard of whose git name is `name`. What a plain draft name means at
   * the edge (D112): a draft's name is unique in the deployment, so it names
   * one repository; a default branch's name is in many. Never asks a remote.
   */
  async branchesNamed(name: string): Promise<string[]> {
    const found: string[] = [];
    for (const repository of this.repositories.all()) {
      const ref = branchRefFor(repository.key, name);
      if (await this.hasHeardOfBranch(ref)) found.push(ref);
    }
    return found;
  }

  /**
   * Does `branch` certainly not exist? Asked by the tool handler before a tool
   * runs, so a call naming a branch nobody ever pushed is answered 404 without
   * a workspace being created for it.
   *
   * Never clones and never creates a directory. A branch this platform has a
   * clone of, is cloning, or has ever heard of is NOT missing: one that origin
   * has since deleted is left to the open, which answers its 410. Anything
   * else is asked of origin with `ls-remote`, and only origin's "no such ref"
   * makes it missing. A name that is malformed, or a remote that could not be
   * asked, is `false` too: the open then answers for it, exactly as before.
   * A storage fault reading what this platform has heard of is NOT read as
   * either answer: it propagates, the 500 the operator reads.
   */
  async isBranchMissing(branch: string): Promise<boolean> {
    try {
      assertValidBranchName(branch);
    } catch {
      return false;
    }
    const inDatabase = this.databaseSpaceThere(branch);
    if (inDatabase !== null) return !inDatabase;
    // A branch of a repository the deployment does not have is no branch at all.
    const repository = this.repositories.ofKey(repositoryKeyOfBranch(branch));
    if (!repository) return true;
    if (this.branchDirs.has(branch) || this.inFlightBootstraps.has(branch)) return false;
    if (await this.hasHeardOfBranch(branch)) return false;
    const primary = repository.key === PRIMARY_REPOSITORY_KEY;
    // The first repository's credential is the runner's own. Any other's is
    // the one the runner picks for the folder the command runs in.
    const helper = primary ? credentialHelperValue(this.gitRunner.credentials) : null;
    try {
      // Git's own name: it goes to the remote, and is compared with what the remote lists.
      const ref = `refs/heads/${gitBranchOf(branch)}`;
      const { stdout } = await this.gitRunner.run(primary ? this.workspacesRoot : await this.folderNaming(repository), [
        ...(helper ? ['-c', `credential.helper=${helper}`] : []),
        'ls-remote',
        '--exit-code',
        '--heads',
        '--end-of-options',
        this.configuredUrlOf(repository),
        ref,
      ]);
      // The argument is a PATTERN, matched at any slash boundary: it also
      // lists `refs/heads/refs/heads/<branch>`. Only the exact ref counts.
      return !stdout.split('\n').some((line) => line.split('\t')[1]?.trim() === ref);
    } catch (err) {
      // `--exit-code`: 2 is "the remote answered, and has no matching ref".
      // Every other failure is a remote we could not ask.
      return err instanceof GitRunError && err.exitCode === 2;
    }
  }

  /**
   * A folder that exists and whose path names `repository`, for a git command
   * that is about it and needs no repository on disk (asking its remote): the
   * git runner reads from the folder which repository's credential the
   * command carries. The folder the repository itself is made in; made here
   * when the repository is not there yet.
   */
  private async folderNaming(repository: IKbRepository): Promise<string> {
    const dir = path.dirname(repository.dir);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  /**
   * Return the id of any workspace of ONE repository already cloned on disk
   * (the one `inRepositoryOf` is a branch of; the first when none is named),
   * or null if none exists. Every clone tracks the same origin, so for a *repo-global* operation
   * that doesn't act on a particular draft — listing branches, reading or
   * merging a change request by number — any existing clone is interchangeable.
   * Reusing one that's already on disk avoids cloning a branch (or failing when
   * a conventional default branch isn't on the remote) just to run a global op.
   * Scans disk rather than the in-memory `branchDirs` map so clones that
   * survived a process restart are still found.
   *
   * INTERCHANGEABLE ONLY ONCE IT CAN REACH THE REMOTE. The clone handed back
   * is one this process may never have opened, and opening a branch is the
   * only other place a clone's credential helper is brought into line with the
   * deployment's (`getOrCreateForBranch`). A clone made before the helper was
   * persisted, or before a token was configured, has none — and it is exactly
   * the kind that sorts first on disk, because it is old. Every repo-global
   * operation then ran its fetches in a working copy that could not
   * authenticate: the fetch failed, quietly, and each change request whose
   * branch that clone had never seen was reported as `unknown branch`, list
   * after list, while the branches sat on the remote. So the helper is stamped
   * here too, before the clone is offered. A no-op for a clone already stamped
   * in this process, and it never throws (see `stampCredentialHelper`).
   */
  async findAnyWorkspaceId(inRepositoryOf?: string): Promise<string | null> {
    // Of the repository the branch `inRepositoryOf` is in; of the first when
    // none is named, which is what a caller with no branch at hand means.
    const wanted = inRepositoryOf === undefined ? PRIMARY_REPOSITORY_KEY : repositoryKeyOfBranch(inRepositoryOf);
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // A working copy of another repository tracks another origin: it does
      // not stand in for one of this repository.
      if (repositoryKeyOfWorkspaceId(entry.name) !== wanted) continue;
      const repoDir = path.join(this.workspacesRoot, entry.name, this.kbDirName);
      // No working copy — half-built, a worktree whose repository is gone, or
      // an unrelated dir; keep looking.
      if (!(await this.hasWorkingCopy(repoDir).catch(() => false))) continue;
      await this.refreshCredentialHelperIfStale(branchForWorkspaceId(entry.name), repoDir);
      return entry.name;
    }
    return null;
  }

  /**
   * Every branch with a finished clone on disk, whether or not this process
   * has touched it yet. The remote sync reads this: clones survive a restart,
   * and a hook that fires before anyone opens a branch must still find its
   * clone. Same disk scan as `findAnyWorkspaceId`.
   *
   * What is listed: directories holding a `<kbDirName>/.git`, whose name is
   * the encoding of a branch git would accept, and whose bootstrap is not in
   * flight right now. The in-flight exclusion matters because `git clone`
   * creates `.git` long before the working tree is checked out — pulling a
   * clone mid-bootstrap would run git against a half-written tree — and a
   * clone that is being created this instant is current by definition. A
   * clone left behind by a crash mid-checkout is NOT distinguished here: the
   * rest of this service treats a directory with `.git` as a clone too, and
   * the pull's own errors are how such a tree surfaces.
   *
   * A missing root means no clones (nothing has been bootstrapped yet); any
   * other failure to read it is propagated, so a sync cannot report success
   * over a root it could not see. One entry that cannot be probed (an ACL, a
   * half-deleted directory) is returned with `unreadable` set rather than
   * thrown, so it fails as one branch and not as the whole listing.
   */
  async listClonedWorkspaces(): Promise<Array<{ id: string; branch: string; unreadable?: string }>> {
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
    } catch (err) {
      if (isAbsence(err)) return [];
      throw err;
    }
    const cloned: Array<{ id: string; branch: string; unreadable?: string }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const branch = branchForWorkspaceId(entry.name);
      // Not one of ours unless the name is the encoding of a branch git
      // accepts: `branchForWorkspaceId` returns a malformed name unchanged, so
      // the round-trip catches those, and the validator catches a stray
      // directory whose name merely round-trips.
      if (workspaceIdForBranch(branch) !== entry.name) continue;
      try {
        assertValidBranchName(branch);
      } catch {
        continue;
      }
      try {
        // A worktree whose repository is gone is not a working copy to pull:
        // it is recreated when the branch is next opened.
        if (!(await this.hasWorkingCopy(path.join(this.workspacesRoot, entry.name, this.kbDirName)))) continue;
      } catch (err) {
        if (isAbsence(err)) continue;
        cloned.push({
          id: entry.name,
          branch,
          unreadable: `Could not read this branch's clone: ${redactError(err, this.tokens())}`,
        });
        continue;
      }
      // AFTER the probe, with no await in between: a bootstrap registers
      // itself before it creates `.git`, so any clone whose `.git` was found
      // while its bootstrap is running is in this map by now. Checking before
      // the probe left a window where the clone started in between.
      if (this.isBootstrapInFlight(branch)) continue;
      cloned.push({ id: entry.name, branch });
    }
    return cloned;
  }

  /** Whether `branch` is that of a space kept in the database which the deployment has; null for any other branch. */
  private databaseSpaceThere(branch: string): boolean | null {
    if (databaseSpaceIdOf(branch) === null) return null;
    return (this.defaultContent?.spacesOf(workspaceIdForBranch(branch)) ?? []).length > 0;
  }

  /**
   * The workspace of a space kept in the database. Everything in it is its
   * nodes (`useDefaultBranchContent`); an empty folder stands where another
   * workspace has its working copy, for whatever asks the disk first.
   */
  private async openDatabaseSpace(branch: string): Promise<WorkspaceInfo> {
    if (!this.databaseSpaceThere(branch)) throw new BranchNotFoundError(branch);
    const workspaceDir = this.workspaceDirWithinRoot(workspaceIdForBranch(branch));
    await fs.mkdir(this.repoRoot(workspaceDir), { recursive: true });
    return this.buildWorkspaceInfo(branch, workspaceDir);
  }

  /**
   * Get-or-create the per-branch workspace. Idempotent — repeat calls for
   * the same branch reuse the existing clone. Concurrent first-callers
   * share one bootstrap via `inFlightBootstraps`.
   */
  async getOrCreateForBranch(branch: string): Promise<WorkspaceInfo> {
    assertValidBranchName(branch);
    if (databaseSpaceIdOf(branch) !== null) return this.openDatabaseSpace(branch);
    // The repository the branch is in: its working copy is a worktree of that
    // one. A reference to a repository the deployment does not have names a
    // branch that does not exist (`BranchNotFoundError`), before anything is made.
    const repository = this.repositories.ofBranch(branch);
    const id = workspaceIdForBranch(branch);
    const workspaceDir = path.join(this.workspacesRoot, id);
    const repoDir = path.join(workspaceDir, this.kbDirName);
    // A draft has no working copy: it is read from the repository, and a
    // write to it is a save. The draft itself is answered, and nothing is made.
    if (this.isDraft(branch)) {
      const read = await this.storeViewOf(id);
      if (!read) throw new BranchNotFoundError(branch);
      return this.buildWorkspaceInfo(branch, read.workspaceDir);
    }

    // Fast path: we've already bootstrapped this branch in this process.
    // Wait for any in-flight bootstrap before returning so we never hand
    // back a half-cloned workspace.
    if (this.branchDirs.has(branch)) {
      await this.awaitBootstrapOrEvict(branch);
      // A token or username set/changed through the setup screen after this
      // branch was first opened has to reach the already-cached clone, or its
      // pushes keep failing — the fast path is exactly where that rotation is
      // otherwise missed.
      await this.refreshCredentialHelperIfStale(branch, repoDir);
      return this.buildWorkspaceInfo(branch, workspaceDir);
    }

    // If a bootstrap is in flight for this branch, wait it out before
    // trusting the on-disk check below. `git clone` creates `.git` within
    // the first few hundred ms of a multi-second clone, well before the
    // working tree (roles.yaml, access.md, every tracked file) is checked
    // out — so a naive fs.access(.git) on a mid-clone dir happily hands a
    // half-cloned workspace to the caller, and the next loadModel /
    // readFile faceplants with ENOENT and 500s. This mirrors the
    // single-flight wait the cached fast path already uses.
    await this.awaitBootstrapOrEvict(branch);
    if (this.branchDirs.has(branch)) {
      await this.refreshCredentialHelperIfStale(branch, repoDir);
      return this.buildWorkspaceInfo(branch, workspaceDir);
    }

    // Check disk — the worktree (or a clone from an earlier release) may have
    // been made by a previous process, or by another server-worker, and
    // survived a restart. A worktree whose repository is gone is not on disk
    // in any useful sense: bootstrap below recreates it.
    //
    // Looked at under the checkout's setup lock: another server-worker may be
    // making this very checkout, and one being made looks like a working
    // copy well before it is one. Inside the lock nobody is making it, so
    // what is seen is finished.
    //
    // A draft with no checkout may hold saves in the database not in a commit
    // yet: they become its commits before a checkout is made of it, or the
    // checkout would stand on a commit without them and every read of it
    // would miss them. A bundle that fails refuses the checkout. Under the
    // same lock as the look: another server-worker opening this branch waits
    // here, and makes its checkout of the draft with the saves in it, not of
    // the commit from before them.
    const onDisk = await this.checkoutSetup.run(branch, async () => {
      const there = await this.hasWorkingCopy(repoDir).catch(() => false);
      if (!there && this.bundleBeforeCheckout && this.draftSaveRows && (await this.draftSaveRows.savesOf(id)).length > 0) {
        await this.bundleBeforeCheckout(id, branch);
      }
      return there;
    });
    // A draft about to have a checkout is searched there from now on: what was kept to search it without one goes.
    if (!onDisk) await this.searchFolders?.remove(id).catch(() => undefined);
    // A clone fetches and pushes through the address stored in its OWN
    // `remote.origin.url`, which nothing rewrites when the configured
    // repository changes. Adopting one of the repository that was replaced is
    // how every later fetch answers "repository not found" — so it is set
    // aside here and cloned fresh below, the same rule, and the same
    // destination, as the KB startup phase applies to the whole workspaces
    // root.
    //
    // SET ASIDE, never deleted. The phase sweeps only AFTER it has reached the
    // configured remote, so that a typo in the address cannot cost anyone
    // their work. This path has reached nothing: it is a branch being opened,
    // and it runs in exactly the states where the address is stored but
    // unproven — a gated boot, a break-glass start, a save that changed the
    // address before the phase got to it. Deleting on a string difference
    // there would throw away commits that exist nowhere else because somebody
    // mistyped a host name.
    //
    // OUTSIDE the adoption `try` below, deliberately: a clone that cannot be
    // moved must fail this call with that reason. Swallowed into "bootstrap
    // below", it would be found again by the clone step, which sees a
    // directory with a `.git` in it, calls that already-cloned, and hands back
    // the very working copy this refused to adopt.
    // Counted before the disk is looked at: the startup phase may take this
    // very copy away while the checks below are awaited (`forgetClone`), and a
    // copy that went must not be registered as the branch's.
    const discardsAtAdoption = this.discardsOf(id);
    const setAsideInFlight = this.inFlightSetAsides.get(branch);
    if (setAsideInFlight) {
      // Someone else is moving it. Wait, then clone below; a move that failed
      // refuses this caller with the same reason.
      await setAsideInFlight;
    } else if (
      onDisk
        ? await this.isCloneOfAnotherRepository(repoDir, this.configuredUrlOf(repository))
        : // Nothing of this branch on disk yet, but the worktree it is about to
          // get would be of its repository — whose address may be the
          // replaced one, until the startup phase has been through.
          await this.isRepositoryOfAnother(repository)
    ) {
      // Asked again: another caller may have started the move while the
      // address was being read.
      const startedMeanwhile = this.inFlightSetAsides.get(branch);
      if (startedMeanwhile) {
        await startedMeanwhile;
      } else if (this.discardsOf(id) !== discardsAtAdoption) {
        // The copy whose address this call read is no longer there: a move
        // began AND ended while it was being read. An in-flight entry is
        // cleared the moment its move ends, so a caller that comes back after
        // that finds nobody to wait for — and its answer is about a copy that
        // has already been set aside. Acting on it would set aside whatever is
        // at this path NOW, which is the fresh clone the first caller is in
        // the middle of making. Nothing is left to move; the bootstrap below
        // waits for that clone.
      } else if (!onDisk || (await this.isWorktree(repoDir))) {
        // A worktree of a repository of another address: the address is the
        // REPOSITORY's, and its commits are the repository's, so the repository
        // and every worktree of it are set aside together, into one folder.
        const kept = path.join(setAsideRootFor(this.workspacesRoot, this.setAsideRoot), setAsideStamp());
        const ids = await this.worktreeIdsOnDisk(repository);
        if (onDisk && !ids.includes(id)) ids.push(id);
        let movedIds: string[] | null = null;
        const move = async (): Promise<void> => {
          if (this.discardsOf(id) !== discardsAtAdoption) return;
          // Asked again under the reservation: two branches opened at once
          // both read the old address, and the first one's set-aside and fresh
          // repository may be done by the time this one holds it. Moving then
          // would set aside the replacement and the first branch's worktree.
          let superseded = false;
          const ids = await setAsideRepository(repository, this.workspacesRoot, this.kbDirName, kept, async () => {
            superseded = !(await this.isRepositoryOfAnother(repository));
            return !superseded;
          });
          if (superseded) return;
          movedIds = ids;
          for (const movedId of movedIds) this.forgetClone(movedId);
        };
        // What surrounds a set-aside is asked for every workspace that goes,
        // nested, so the move runs once with all of them held.
        const wrapped = ids.reduce<() => Promise<void>>((inner, wid) => () => this.aroundSetAside(wid, inner), move);
        const moving = this.settleSetAside(wrapped(), () => movedIds !== null, branch).finally(() => {
          this.inFlightSetAsides.delete(branch);
        });
        this.inFlightSetAsides.set(branch, moving);
        await moving;
        if (movedIds) {
          log.warn(
            `the knowledge-base repository and its ${(movedIds as string[]).length} worktree(s) were of another ` +
              `repository. Set aside together at ${kept}; nothing was deleted, and "${branch}" is being opened ` +
              'fresh from the configured one. Work that was never pushed is in that folder.',
          );
        }
      } else {
        const kept = path.join(setAsideRootFor(this.workspacesRoot, this.setAsideRoot), setAsideStamp(), id);
        // What surrounds the move may wait, and the startup phase may set
        // this very copy aside meanwhile. Then there is nothing left to move:
        // the phase did it, and said so.
        let moved = false;
        const move = async (): Promise<void> => {
          if (this.discardsOf(id) !== discardsAtAdoption) return;
          await setAsideClone(repoDir, kept);
          moved = true;
          // Said the way the startup phase says it: the copy at this path was
          // taken away. That is what the check above reads, so every caller
          // that looked at the old copy before this line knows its answer is
          // stale, however late it comes back.
          this.forgetClone(id);
        };
        const moving = this.settleSetAside(this.aroundSetAside(id, move), () => moved, branch).finally(() => {
          this.inFlightSetAsides.delete(branch);
        });
        this.inFlightSetAsides.set(branch, moving);
        await moving;
        if (moved) {
          log.warn(
            `the "${branch}" working copy was a clone of another repository. Set aside at ${kept}; nothing was ` +
              'deleted, and it is being cloned fresh from the configured one. Work that was never pushed is in ' +
              'that folder: `git log` there shows it.',
          );
        }
      }
    } else if (onDisk) {
      try {
        // Migration for clones already on disk: re-stamp the tracking config
        // the first time this process opens them, so a clone whose config
        // drifted (duplicate fetch refspec / merge ref) is repaired before
        // anything pulls it. Once per branch per process — the cached paths
        // above return before reaching here.
        await this.normalizeCloneConfig(repoDir, branch);
        // Taken away meanwhile: nothing to adopt, clone below.
        if (this.discardsOf(id) !== discardsAtAdoption) throw new Error('the working copy was set aside');
        this.registerBranchDir(branch, workspaceDir);
        return this.buildWorkspaceInfo(branch, workspaceDir);
      } catch {
        // No longer worth adopting — bootstrap below.
      }
    }

    // Single-flight bootstrap. Concurrent callers for the same branch
    // share the first one's promise instead of stacking clones.
    //
    // Recorded before any of it: a clone takes seconds, and the save that
    // replaces the repository can land in the middle of one. Whatever this
    // bootstrap produces is about the repository configured NOW, so if the
    // working copy is taken away while it runs (`forgetClone`) the result must
    // not be published — see `adoptBootstrapped`.
    const discardsAtBootstrap = this.discardsOf(workspaceIdForBranch(branch));
    let resolveBootstrap!: () => void;
    let rejectBootstrap!: (err: unknown) => void;
    const bootstrap = new Promise<void>((res, rej) => {
      resolveBootstrap = res;
      rejectBootstrap = rej;
    });
    bootstrap.catch(() => undefined);

    const existingBootstrap = this.inFlightBootstraps.get(branch);
    if (existingBootstrap) {
      await existingBootstrap;
      this.adoptBootstrapped(branch, workspaceDir, discardsAtBootstrap);
      return this.buildWorkspaceInfo(branch, workspaceDir);
    }
    this.inFlightBootstraps.set(branch, bootstrap);

    // `mkdir --recursive` answers with the first path it CREATED, or undefined
    // when the directory was already there. That is the only honest signal for
    // what the rollback below may remove: a directory this attempt made is ours
    // to take back, one that predates us belongs to whatever put it there.
    let createdWorkspaceDir: string | undefined;
    try {
      // A clone with `-b <branch>` against a never-seeded remote fails
      // naturally; seeding the remote is the KB startup phase's job, at boot.
      //
      // Under the checkout's setup lock, rollback included: a server-worker
      // that arrives while this one is making the checkout waits, and then
      // finds it made (the clone step adopts a finished working copy).
      await this.checkoutSetup.run(branch, async () => {
        try {
          createdWorkspaceDir = await fs.mkdir(workspaceDir, { recursive: true });
          await this.cloneProcessMapForBranch(workspaceDir, branch);
          await this.settleSavesInto(id, branch, repoDir);
        } catch (err) {
          if (createdWorkspaceDir !== undefined) {
            await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
            createdWorkspaceDir = undefined;
          }
          throw err;
        }
      });
      this.adoptBootstrapped(branch, workspaceDir, discardsAtBootstrap);
      resolveBootstrap();
    } catch (err) {
      this.branchDirs.delete(branch);
      // A bootstrap that failed leaves NOTHING behind. The clone rolls its own
      // target back, but the workspace directory around it would survive as an
      // empty shell named after the branch — and a directory named after a
      // branch is read as the platform having known that branch: by
      // `hasHeardOfBranch`, which would turn the next attempt's honest 404 into
      // "no longer exists on the remote" (410), and by anyone reading the
      // workspaces root. Best-effort: a rollback that cannot delete must not
      // replace the real failure (the clone's) with its own.
      if (createdWorkspaceDir !== undefined) {
        await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
      }
      rejectBootstrap(err);
      throw err;
    } finally {
      if (this.inFlightBootstraps.get(branch) === bootstrap) {
        this.inFlightBootstraps.delete(branch);
      }
    }

    return this.buildWorkspaceInfo(branch, workspaceDir);
  }

  /**
   * A save can land between the bundle that precedes a checkout and the
   * checkout standing (from then on a write goes to its disk): the checkout
   * was made of the draft's commit without it. Asked once more now that the
   * checkout is there: such a save becomes a commit, and the checkout is
   * brought to it, so no save is left in the database behind a checkout that
   * never reads it. A failure refuses the checkout, as a failed bundle does.
   */
  private async settleSavesInto(workspaceId: string, branch: string, repoDir: string): Promise<void> {
    if (!this.bundleBeforeCheckout || !this.draftSaveRows) return;
    if ((await this.draftSaveRows.savesOf(workspaceId)).length === 0) return;
    await this.bundleBeforeCheckout(workspaceId, branch);
    await this.gitRunner.run(repoDir, ['merge', '--ff-only', `refs/remotes/origin/${branch}`]);
  }

  /**
   * Convenience: open-or-create the workspace using the caller's user
   * record only for typing / auditing context. Used by route handlers
   * that don't know the target branch up-front (e.g. legacy bootstrap
   * paths). Always resolves to the default protected branch unless
   * `branch` is passed.
   */
  async getOrCreateForUser(_user: AuthUser, branch?: string): Promise<WorkspaceInfo> {
    return this.getOrCreateForBranch(branch ?? this.landingBranch());
  }

  /**
   * The branch opened when none is named: the default branch of the
   * repository the deployment had before spaces, or of the first one its
   * spaces have. `''` while the deployment has no repository at all.
   */
  landingBranch(): string {
    return this.kb.landingBranch ?? '';
  }

  /**
   * The workspace of `branch`, for a caller that only reads it (opening a
   * branch to look at it): a branch read from the repository
   * (`readCheckoutlessFromStore`) is answered with no checkout made. Anything
   * else is `getOrCreateForBranch`, with its answers and its errors.
   */
  async openForReading(branch: string): Promise<WorkspaceInfo> {
    assertValidBranchName(branch);
    const read = this.storeObjects ? await this.storeViewOf(workspaceIdForBranch(branch)) : null;
    if (read) return this.buildWorkspaceInfo(branch, read.workspaceDir);
    return this.getOrCreateForBranch(branch);
  }

  private buildWorkspaceInfo(branch: string, workspaceDir: string): WorkspaceInfo {
    return {
      id: workspaceIdForBranch(branch),
      name: `${branch}`,
      absolutePath: workspaceDir,
      createdAt: new Date(0).toISOString(),
      kbDirName: this.kbDirName,
    };
  }

  /**
   * Publish a finished bootstrap's working copy to the branch→directory cache
   * — unless the copy was taken out from under it while it ran.
   *
   * The save that replaces the knowledge-base repository sets every working
   * copy aside and clears this cache (`forgetClone`), and a clone takes
   * seconds: a bootstrap already in flight when that happens finishes
   * afterwards, and a plain `registerBranchDir` would put the path back. The
   * directory is gone (set aside), so every reader from then on gets an
   * ENOENT off the fast path and nothing ever re-clones it — a cache entry
   * is exactly what stops that.
   *
   * Refused rather than retried here: the address this bootstrap cloned from
   * is not the one configured now, so there is nothing to salvage. The caller
   * is told, and opening the branch again clones it from the new address.
   */
  private adoptBootstrapped(branch: string, workspaceDir: string, discardsAtStart: number): void {
    if (this.discardsOf(workspaceIdForBranch(branch)) !== discardsAtStart) {
      this.branchDirs.delete(branch);
      throw new Error(
        `The knowledge-base repository was replaced while the "${gitBranchOf(branch)}" working copy was being created, so ` +
          'that copy was set aside instead of being used. Open it again to get one of the new repository.',
      );
    }
    this.registerBranchDir(branch, workspaceDir);
  }

  /**
   * Await the in-flight bootstrap for a branch (if any). On reject —
   * meaning the clone rolled back — drop the branch→dir mapping so the
   * next caller re-bootstraps.
   */
  private async awaitBootstrapOrEvict(branch: string): Promise<void> {
    const pending = this.inFlightBootstraps.get(branch);
    if (!pending) return;
    try {
      await pending;
    } catch (err) {
      this.branchDirs.delete(branch);
      throw err;
    }
  }

  /**
   * Whether a clone of `branch` is being created at this moment. Read by the
   * retirement of a clone the host deleted: a bootstrap in flight means the
   * branch exists again, so there is nothing stale to remove.
   */
  isBootstrapInFlight(branch: string): boolean {
    return this.inFlightBootstraps.has(branch);
  }

  /**
   * Whether the clone at `repoDir` belongs to a repository OTHER than the
   * configured one.
   *
   * Errs towards NO — "could not tell" must never delete someone's work:
   * an address that cannot be read (no `origin`, a git that would not run)
   * leaves the clone alone, and only two addresses that are read and differ
   * in more than their spelling count as different repositories (see
   * `kb-fs/remote-url.ts`). An UNCONFIGURED address answers no as well: a
   * process that does not know where the repository is has no business
   * declaring a clone stale.
   */
  /**
   * Wait for a set-aside. Its failure refuses the branch only while nothing
   * has moved: once the move happened, what failed is what runs AFTER it
   * around the move (`aroundSetAside` looking for the copy's work again,
   * which already retries itself), and refusing then would report a move that
   * did happen as one that did not. That failure is logged, and the branch is
   * opened fresh.
   */
  private async settleSetAside(moving: Promise<void>, didMove: () => boolean, branch: string): Promise<void> {
    try {
      await moving;
    } catch (err) {
      if (!didMove()) throw err;
      log.error(
        `the working copy of "${branch}" was set aside, but what surrounds the move failed after it; the branch ` +
          'is opened fresh:',
        { detail: redactError(err, this.tokens()) },
      );
    }
  }

  /**
   * Whether the one repository is on disk, finished, and of an address that
   * is not the configured one. For a branch opened with nothing on disk: its
   * worktree would be added to that repository and fetch from the old
   * address.
   */
  private async isRepositoryOfAnother(repository: IKbRepository): Promise<boolean> {
    if (!(await repository.exists())) return false;
    return this.isCloneOfAnotherRepository(repository.dir, this.configuredUrlOf(repository), 'knowledge-base repository');
  }

  /** `configuredUrl` is the configured address of the repository the clone's branch is in. */
  private async isCloneOfAnotherRepository(repoDir: string, configuredUrl: string, label?: string): Promise<boolean> {
    const configured = configuredUrl.trim();
    if (configured === '') return false;
    let origin: string;
    try {
      const { stdout } = await this.gitRunner.run(repoDir, ['config', '--get', 'remote.origin.url']);
      origin = stdout.trim();
    } catch {
      return false;
    }
    if (origin === '' || sameRepository(origin, configured)) return false;
    // Normalizing strips the userinfo but KEEPS the query string, and the
    // knowledge-base address is one that may carry its credential there (a
    // signed URL — see `urlQuerySecrets`). So the address is scrubbed on the
    // way into the log, exactly as the startup phase scrubs its own.
    log.warn(
      `the ${label ?? `"${path.basename(path.dirname(repoDir))}" working copy`} is a clone of another repository ` +
        `(${redactSecret(normalizeRepositoryAddress(origin), urlQuerySecrets(origin))}).`,
    );
    return true;
  }

  /**
   * How many times each working copy has been taken out from under this
   * process — see {@link forgetClone}. Deleting from the caches is not enough
   * on a RUNNING server: work already in flight against the copy that went
   * away finishes afterwards and writes its result back into those very
   * caches. So every such reader records the count it started with and checks
   * it before publishing: a count that moved means what it learned is about a
   * working copy that no longer exists, and is dropped.
   *
   * Keyed by workspace id, which is what the phase announces and what both
   * readers can derive (`workspaceIdForBranch`).
   */
  private readonly discardCount = new Map<string, number>();

  /**
   * Both readers and `forgetClone` go through this, so a caller's spelling of
   * a workspace id can never make them disagree about which working copy is
   * meant: the id is taken back to its branch and spelled afresh, which is the
   * one form the phase announces.
   */
  private discardKey(workspaceId: string): string {
    return workspaceIdForBranch(branchForWorkspaceId(workspaceId));
  }

  private discardsOf(workspaceId: string): number {
    return this.discardCount.get(this.discardKey(workspaceId)) ?? 0;
  }

  /**
   * Forget everything this process remembers about a working copy that was
   * taken away underneath it — the KB startup phase setting aside a clone of a
   * repository that was replaced.
   *
   * At boot there is nothing to forget; this is for the save that changes the
   * address on a RUNNING server, where `branchDirs` would otherwise keep
   * answering with the path of a directory that is gone and no later caller
   * would ever re-clone it. The branch NAME is deliberately left in
   * `branchesEverHeardOf` — the branch was real, and that record outlives
   * its clone.
   *
   * The working copy is on the disk every server-worker shares, and each
   * worker remembers it on its own: the others are told, and forget theirs.
   */
  forgetClone(workspaceId: string): void {
    this.forgetCloneLocal(workspaceId);
    this.checkoutGone.announce(workspaceId);
  }

  /** {@link forgetClone} for what THIS server-worker remembers of the working copy. */
  private forgetCloneLocal(workspaceId: string): void {
    const branch = branchForWorkspaceId(workspaceId);
    const workspaceDir = path.join(this.workspacesRoot, workspaceId);
    const repoDir = path.join(workspaceDir, this.kbDirName);
    this.discardCount.set(this.discardKey(workspaceId), this.discardsOf(workspaceId) + 1);
    this.branchDirs.delete(branch);
    this.lastFetchAt.delete(repoDir);
    this.lastFetchOk.delete(repoDir);
    // Dropped as well as un-stamped: the promise still running belongs to the
    // working copy that went away, so a caller that joined it would be told a
    // fetch of a directory that is gone refreshed the one that replaced it.
    // The count above is what stops that promise re-stamping the TTL when it
    // finally settles.
    this.inFlightFetches.delete(repoDir);
    // Keyed by branch, not by directory — see `stampCredentialHelper`.
    this.stampedCredentialFingerprint.delete(branch);
  }

  /**
   * Bring an adopted clone's config back to what a fresh clone would carry.
   *
   * Tracking: collapse it to a single fetch refspec and a single upstream ref
   * for `branch` (see `kb-fs/clone-config.ts`). A clone that accumulated a
   * second `remote.origin.fetch` refspec or `branch.<b>.merge` value makes git
   * refuse to refresh it — "Cannot rebase onto multiple branches" — which is
   * how a post-merge pull of the target branch fails.
   *
   * Credentials: re-stamp the helper. This is the repair for clones that never
   * got one — anything created by a build whose clone authenticated only its
   * own invocation, or by a deployment that had no token configured until
   * after the clone existed. Without it those clones are permanently
   * unpushable: nothing re-clones a directory that is already on disk, so no
   * restart, re-pull or settings change would ever fix them.
   *
   * Never throws: it only ever touches `.git/config`, so a failure leaves the
   * workspace exactly as usable as it was, and the git layer self-heals the
   * tracking keys before it pulls.
   */
  private async normalizeCloneConfig(repoDir: string, branch: string): Promise<void> {
    if (await this.isWorktree(repoDir)) {
      // A worktree reads the repository's one config: the branch's keys are
      // written there, one writer at a time, and the credential helper is the
      // repository's, stamped once for every worktree.
      const repository = this.repositories.ofBranch(branch);
      try {
        await repository.writeConfig(repoDir, cloneTrackingConfigArgs(branch));
      } catch (err) {
        log.warn(`could not normalize the config of the "${branch}" worktree:`, {
          detail: redactError(err, this.tokens()),
        });
      }
      await repository.refreshCredentials();
      return;
    }
    try {
      for (const args of cloneTrackingConfigArgs(branch)) {
        await this.gitRunner.run(repoDir, args);
      }
    } catch (err) {
      // One line per branch, not per key: every key writes to the same
      // `.git/config`, so what fails for one fails for all.
      log.warn(`could not normalize the config of the "${branch}" clone:`, { detail: redactError(err, this.tokens()) });
    }
    await this.stampCredentialHelper(repoDir, branch);
  }

  /**
   * Fingerprint of the credential state a clone's helper is derived from: the
   * username (baked into the helper literal) and whether a token exists at all
   * (the helper is present-or-absent on that). The token VALUE is deliberately
   * excluded — the helper reads `$GITHUB_TOKEN` from the environment the
   * runner hands each git call, so rotating the token needs no re-stamp; only
   * a username change or a token appearing / disappearing does.
   */
  private credentialFingerprint(): string {
    const { credentials } = this.gitRunner;
    return `${credentials.username()}::${credentials.token() ? '1' : '0'}`;
  }

  /** Last credential fingerprint stamped into each branch's clone, this process. */
  private readonly stampedCredentialFingerprint = new Map<string, string>();

  /**
   * Bring `repoDir`'s credential helper into line with the current deployment
   * config (stamp when a token is set, unset when none is), and record the
   * fingerprint so the cached fast path can skip a no-op re-stamp. Runs the
   * config args tolerantly and one at a time: `--unset-all` on a clone that
   * never had a helper exits non-zero, and that must neither abort the rest
   * nor read as a failure.
   */
  private async stampCredentialHelper(repoDir: string, branch: string): Promise<void> {
    let argLists: string[][];
    try {
      argLists = cloneCredentialConfigArgs(this.gitRunner.credentials);
    } catch (err) {
      // `credentialHelperValue` fails closed on a username outside its safe
      // charset. Normally unreachable (CoreConfig and the settings service
      // validate first), but if a fourth, unvalidated path ever appears the
      // throw must not escape here: in the disk-adoption block it would land
      // in a catch that reads every error as "not on disk" and kick off a
      // re-clone that fails on the same validation — masking the real cause.
      // Contain it as a loud non-stamp instead; `normalizeCloneConfig`'s
      // never-throws contract stays true.
      log.warn(`refusing to stamp the credential helper of the "${branch}" clone:`, { detail: redactError(err, this.tokens()) });
      this.stampedCredentialFingerprint.delete(branch);
      return;
    }
    let stamped = true;
    for (const args of argLists) {
      try {
        await this.gitRunner.run(repoDir, args);
      } catch (err) {
        // `--unset-all` with no matching value (exit 5) is the expected no-op
        // for a clone that never carried an app helper; anything else is a
        // real failure.
        const code = (err as { exitCode?: number } | null)?.exitCode;
        if (!(args.includes('--unset-all') && code === 5)) {
          stamped = false;
          log.warn(`could not stamp the credential helper of the "${branch}" clone:`, {
            detail: redactError(err, this.tokens()),
          });
        }
      }
    }
    if (stamped) {
      this.stampedCredentialFingerprint.set(branch, this.credentialFingerprint());
    } else {
      // Recording the fingerprint after a FAILED write would make every later
      // cached open skip the retry as "already up to date" — the clone would
      // keep pushing with stale or missing credentials until a restart.
      // Dropping the entry keeps the fast path retrying until a stamp lands.
      this.stampedCredentialFingerprint.delete(branch);
    }
  }

  /**
   * Re-stamp a cached clone's credential helper when the deployment's
   * credential config changed since we last stamped it — the rotation case the
   * disk-adoption path in `getOrCreateForBranch` never reaches, because the
   * fast path returns before it. Without this, a token added (or a username
   * changed) through the setup screen after a branch was first opened would
   * never reach that branch's clone until a process restart, and its pushes
   * would keep failing exactly as in the original incident.
   */
  private async refreshCredentialHelperIfStale(branch: string, repoDir: string): Promise<void> {
    if (this.stampedCredentialFingerprint.get(branch) === this.credentialFingerprint()) return;
    if (await this.isWorktree(repoDir)) {
      // The repository's helper serves every worktree; it keeps its own
      // fingerprint, and a no-op costs no git.
      await this.repositories.ofBranch(branch).refreshCredentials();
      return;
    }
    await this.stampCredentialHelper(repoDir, branch);
  }

  /**
   * The workspace ids of `repository`'s branches whose checkout folder is a
   * worktree (sound or broken) — a disk scan. A workspace id names its
   * branch's repository.
   */
  private async worktreeIdsOnDisk(repository: IKbRepository): Promise<string[]> {
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
    } catch {
      return [];
    }
    const ids: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (repositoryKeyOfWorkspaceId(entry.name) !== repository.key) continue;
      if (await this.isWorktree(path.join(this.workspacesRoot, entry.name, this.kbDirName))) ids.push(entry.name);
    }
    return ids;
  }

  private async cloneProcessMapForBranch(workspaceDir: string, branch: string): Promise<void> {
    const targetDir = path.join(workspaceDir, this.kbDirName);
    const repository = this.repositories.ofBranch(branch);

    // Probe whether `targetDir` exists. We split the existence check from
    // the inner `.git` validation so unexpected errors from EITHER probe
    // propagate to the caller instead of getting silently swallowed by an
    // outer catch (the previous shape let an inner rethrow fall through
    // to a clone-into-non-empty-dir, producing a confusing 500).
    //
    // A FILE squatting the clone's name is refused outright, never wiped:
    // the recovery below exists for a crashed bootstrap's directory shell,
    // and a regular file here is a state a human put the deployment in — so
    // it is named and stopped, the same stance the startup phase takes on a
    // squatted reserved root. (Links are followed: one clone mounted
    // elsewhere is the operator's business, as it is at the workspace root.)
    const target = await fs.stat(targetDir).catch((err: unknown) => {
      if (isAbsence(err)) return null;
      throw err;
    });
    if (target !== null && !target.isDirectory()) {
      throw new Error(
        `The clone path "${this.kbDirName}" in this workspace exists but is not a directory. ` +
          'Remove or rename it — the platform requires this name to be the knowledge-base clone.',
      );
    }

    if (target !== null) {
      // The directory exists, but a previous bootstrap may have crashed
      // midway — leaving a directory shell without `.git` — or it is a
      // worktree whose link to the repository is broken (the repository was
      // lost, or the worktree pruned from under it). Either is an unfinished
      // checkout: wipe it and add the worktree again. A working worktree, or a
      // full clone from an earlier release, is adopted as it is.
      let shape;
      try {
        shape = await workingCopyShape(targetDir);
      } catch (err) {
        // Only treat "does-not-exist" as "half-built dir, wipe and
        // re-clone". A transient EACCES / EIO / EBUSY must NOT delete
        // what might be a perfectly valid repo whose `.git` we couldn't
        // read this moment — surface the error so the caller can retry.
        // (`targetDir` is known to be a directory here, so ENOTDIR can only
        // mean `.git` itself vanished under us — an absence either way.)
        if (!isAbsence(err)) throw err;
        shape = 'none' as const;
      }
      if (shape === 'worktree' || shape === 'clone') {
        // We don't auto-pull because that could clobber another user's
        // in-progress lock-held edits. The CONFIG is re-stamped though — it
        // never touches the working tree, and a clone with drifted tracking
        // or a missing credential helper is one that can't pull or push.
        await this.normalizeCloneConfig(targetDir, branch);
        return;
      }
      if (shape === 'broken') {
        log.warn(`the "${branch}" worktree had lost its link to the repository; it is added again.`);
      }
      // Half-built dir — wipe and add the worktree again.
      await fs.rm(targetDir, { recursive: true, force: true });
    }

    try {
      // A worktree of the branch's repository: no history is copied. The
      // repository is created and fetched first if this is the first branch
      // opened on the deployment, and the identity, the long-paths setting,
      // the credential helper and the branch's tracking config are the
      // repository's (see `KbRepository`). The add asks the remote for the
      // branch, so the worktree starts at its tip as a fresh clone would.
      await repository.addWorktree(branch, targetDir);
      log.info(`Added the ${this.kbDirName} worktree for branch "${branch}"`);
      // A working copy was just made — tell the git layer, so a fetch record
      // it kept for this workspace id (a clone it replaced) is not read as
      // this one's, and the first `listBranches` skips a redundant fetch.
      // Isolated from the clone-rollback `catch` below: a misbehaving listener
      // must not cause a successful clone to be wiped.
      try {
        this.onWorkspaceCloned?.(workspaceIdForBranch(branch));
      } catch (listenerErr) {
        log.error(`onWorkspaceCloned listener failed for branch "${branch}":`, {
          detail: redactError(listenerErr, this.tokens()),
        });
      }
    } catch (err) {
      const redacted = redactError(err, this.tokens());
      // Roll back partial state so the next bootstrap retries cleanly.
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
      await repository.prune().catch(() => {});
      // A branch origin does not have is a fact about the branch, not a
      // failure of ours — but WHICH fact depends on whether the platform ever
      // knew the name. A branch it cloned or listed and origin no longer has
      // was deleted (410, "this branch no longer exists"); a name it has
      // never seen is simply not a branch (404), and saying "no longer exists
      // on the remote" to a typo tells the reader it once did.
      if (isMissingRemoteBranchFailure(redacted)) {
        let everHeardOf: boolean;
        try {
          everHeardOf = await this.hasHeardOfBranch(branch);
        } catch (probeErr) {
          // We could not read our own storage, so we cannot say which of the
          // two stories this is — and guessing either one states something
          // about the branch that we do not know. Our failure, so: 500.
          log.error(`Could not tell whether branch "${branch}" was ever known here:`, {
            detail: redactError(probeErr, this.tokens()),
          });
          throw new Error(`Failed to clone process map: ${redacted}`);
        }
        if (everHeardOf) {
          log.info(`branch "${branch}" is gone from origin — nothing to clone`);
          throw new RemoteBranchGoneError(branch);
        }
        log.info(`branch "${branch}" has never existed here — nothing to clone`);
        throw new BranchNotFoundError(branch);
      }
      log.error(`Failed to clone for branch "${branch}":`, { detail: redacted });
      throw new Error(`Failed to clone process map: ${redacted}`);
    }
  }

  async getMetadata(workspaceId: string): Promise<WorkspaceInfo | null> {
    try {
      const workspaceDir = await this.resolveWorkspaceDir(workspaceId);
      return this.buildWorkspaceInfo(branchForWorkspaceId(workspaceId), workspaceDir);
    } catch {
      return null;
    }
  }

  /**
   * Delete a branch's workspace directory entirely. Used when a branch is
   * deleted upstream — frees the disk used by its clone. The branch's git
   * history on origin is unaffected.
   */
  async deleteWorkspace(workspaceId: string): Promise<void> {
    const workspaceDir = await this.resolveWorkspaceDir(workspaceId);
    const branch = branchForWorkspaceId(workspaceId);
    const repoDir = path.join(workspaceDir, this.kbDirName);
    // A worktree is removed through git and pruned from the repository, with
    // its branch's local ref; the repository's objects and every other
    // worktree are untouched. Under the checkout's setup lock, so no
    // server-worker makes the checkout again while it is being taken away.
    await this.checkoutSetup.run(branch, async () => {
      // Of the branch's own repository. One the deployment no longer has cannot be asked: the folder goes all the same.
      const repository = this.repositories.ofKey(repositoryKeyOfBranch(branch));
      if (repository && (await this.isWorktree(repoDir))) await repository.removeWorktree(repoDir, branch);
      await fs.rm(workspaceDir, { recursive: true, force: true });
    });
    // Forgotten here and, told through the signal, on every other
    // server-worker: one that kept the path would hand out a folder that is
    // gone, and a branch made again under the same name would never be
    // opened afresh there.
    this.forgetClone(workspaceId);
    // What was kept of the draft's review with no checkout goes with it, and what was kept to search it.
    await this.diffService?.forgetDraft(workspaceId).catch(() => undefined);
    await this.searchFolders?.remove(workspaceId).catch(() => undefined);
  }

  async listFiles(workspaceId: string, readFilter?: ReadTreeFilter): Promise<FileTreeEntry> {
    const { workspaceDir, view } = await this.readPlace(workspaceId);
    return this.buildFileTree(workspaceDir, workspaceDir, readFilter, undefined, this.treeOf(workspaceId, workspaceDir, view ?? null));
  }

  /**
   * A default branch as a catalogue scans it (skills, tools, plugins): its
   * tree from the nodes of its spaces, and a file's bytes from its node when
   * the node keeps its text, else from the working copy. So a catalogue
   * lists what was written a moment ago, before git has it. `repoDir` is the
   * repository's folder in the workspace. Null for a draft: its own reads
   * answer it.
   */
  defaultBranchFiles(workspaceId: string, repoDir: string): DefaultBranchTree | null {
    const spaces = this.defaultContent?.spacesOf(workspaceId) ?? [];
    return spaces.length === 0 || !this.besideDisk ? null : new DefaultBranchTree(this.besideDisk, repoDir, spaces);
  }

  /**
   * What a workspace's tree is walked through: for a default branch, the
   * nodes of its spaces over the working copy (`DefaultBranchTree`); for
   * anything else, `over` as it is.
   */
  private treeOf(workspaceId: string, workspaceDir: string, view: StoreWorkspaceView | null): ITreeWalker {
    const spaces = this.defaultContent?.spacesOf(workspaceId) ?? [];
    // The working copy, as something that can list one folder: what lies outside the spaces is listed from it.
    const beside = view ?? this.besideDisk;
    return spaces.length === 0 || !beside ? (view ?? this.disk) : new DefaultBranchTree(beside, this.repoRoot(workspaceDir), spaces);
  }

  /**
   * The part of the tree at `wsPath`: a folder's subtree exactly as
   * {@link listFiles} holds it (the same read filter, `.bevelignore` rules,
   * order and workspace-relative paths), built by walking that folder alone.
   * A file answers its own entry, when the filter lets the caller read it.
   * `null` when nothing is at the path, when it is not a file or a folder, or
   * when a `.bevelignore` above it hides it, as the whole tree would not show
   * it either.
   *
   * The folder's own readability is the caller's question, as it is for the
   * workspace root in `listFiles`: the filter judges what is INSIDE.
   */
  async listFilesUnder(
    workspaceId: string,
    wsPath: string,
    options: { readFilter?: ReadTreeFilter } = {},
  ): Promise<FileTreeEntry | null> {
    return this.entryUnder(await this.readLocated(workspaceId, wsPath), options, workspaceId);
  }

  /** {@link listFilesUnder}, for the place its path resolved to. */
  private async entryUnder(
    at: { workspaceDir: string; relativePath: string; absolutePath: string; view?: StoreWorkspaceView | null },
    options: { readFilter?: ReadTreeFilter },
    workspaceId: string,
  ): Promise<FileTreeEntry | null> {
    const { workspaceDir, relativePath, absolutePath } = at;
    const view = at.view ?? null;
    await this.guardRead({ ...at, view });
    let stat;
    // A space's default branch: what its nodes say is there.
    const inNodes = this.defaultContent?.place(workspaceId, relativePath) ?? null;
    if (inNodes) {
      const kind = await this.defaultContent!.kind(inNodes);
      if (kind === null) return null;
      stat = { isFile: () => kind === 'file', isDirectory: () => kind === 'dir' };
    } else {
      try {
        stat = view ? await view.lstatOrNull(absolutePath) : await fs.lstat(absolutePath);
      } catch (err) {
        if (isAbsence(err)) return null;
        throw err;
      }
    }
    if (!stat) return null;
    if (!stat.isFile() && !stat.isDirectory()) return null;
    const repoRoot = path.join(workspaceDir, this.kbDirName);
    const inRepo = (relativePath === this.kbDirName ? '' : relativePath.slice(this.kbDirName.length + 1)).replace(/\/+$/, '');
    // The rules above the entry, and whether one of them hides it or a folder
    // on the way to it.
    const parent = inRepo.includes('/') ? inRepo.slice(0, inRepo.lastIndexOf('/')) : '';
    const above = await ignoreRulesAbove(
      repoRoot,
      stat.isDirectory() ? inRepo : parent,
      (repositoryPath) => !this.inSpace || this.inSpace(workspaceId, repositoryPath),
      view ? (file) => view.readTextFile(file) : undefined,
    );
    if (!above) return null;
    if (stat.isFile()) {
      const rules = await above.extendedWith(path.dirname(absolutePath));
      if (rules.isIgnored(absolutePath, false)) return null;
      const name = path.basename(absolutePath);
      if (isFolderPlaceholder(name)) return null;
      if (options.readFilter && (await options.readFilter([relativePath])).get(relativePath) !== true) return null;
      return { name, relativePath, type: 'file' };
    }
    return this.buildFileTree(absolutePath, workspaceDir, options.readFilter, above, this.treeOf(workspaceId, workspaceDir, view));
  }

  /** The repository inside a workspace directory: `<workspaceDir>/<kbDirName>`. */
  private repoRoot(workspaceDir: string): string {
    return path.join(workspaceDir, this.kbDirName);
  }

  /**
   * THE resolution — the only place in this service that turns a workspace
   * path into a location on disk.
   *
   * Two steps, and neither is optional. `normalizeWorkspacePath` places the
   * path inside the repository (`KnowledgeBase/Report.md` is the page of that
   * name in the checkout, not a stray beside it) and refuses `.`/`..`,
   * backslashes and absolute paths outright. Then the RESOLVED path is checked
   * against `<workspaceDir>/<kbDirName>` — after normalisation, because that
   * is the path the operation will use, and a spelling that normalises inside
   * and resolves outside is exactly the miss this check exists to catch.
   *
   * The git rule reads the caller's RAW spelling before either step — the
   * whole rule, links resolved, not just the spelling. Those two refuse
   * `.`/`..`, backslashes and absolute paths with a message that quotes the
   * path back and names a corrected one, and a git path spelled any of those
   * ways was answered by THAT rather than by the one sanitized refusal
   * (measured in production), as was a LINK into the folder spelled the same
   * ways. Which rule speaks is not the caller's to choose.
   *
   * Callers use the returned `relativePath` for everything downstream — the
   * git-internals check, the diff baseline, the lock-free path turns, their own
   * error messages — so what is checked is what is written. Nine inline
   * `path.resolve(workspaceDir, …)` calls used to do this, none of them
   * checking the repository root; a drift-guard test now fails if one returns.
   *
   * `gate` is for a caller that asks who may have the path looked at HERE and
   * not at its door (`unzipFile`): see {@link gitRuleThenGate}. `at` is the
   * workspace directory when the caller already knows where it is read from
   * (`readLocated`): one with no checkout is not checked out by asking.
   */
  private async resolveInsideRepo(
    workspaceId: string,
    wsPath: string,
    gate?: (relativePath: string) => Promise<void>,
    at?: string,
  ): Promise<{ workspaceDir: string; relativePath: string; absolutePath: string }> {
    const workspaceDir = at ?? (await this.resolveWorkspaceDir(workspaceId));
    if (gate) await this.gitRuleThenGate(workspaceDir, wsPath, gate);
    else await assertNotGitInternals(workspaceDir, wsPath); // The RAW spelling, first — see above.
    const relativePath = normalizeWorkspacePath(wsPath, this.kbDirName);
    const absolutePath = path.resolve(workspaceDir, relativePath);
    assertWithinDirectory(absolutePath, this.repoRoot(workspaceDir));
    // Every file is in a space: what a repository holds beside its spaces'
    // folders is not there for anyone. The repository's own folder is the
    // one place with no space, where the spaces are listed from.
    const inRepository = relativePath.startsWith(`${this.kbDirName}/`) ? relativePath.slice(this.kbDirName.length + 1) : '';
    if (inRepository !== '' && this.inSpace && !this.inSpace(workspaceId, inRepository)) throw new PathNotFoundError(wsPath);
    return { workspaceDir, relativePath, absolutePath };
  }

  /**
   * Late-bound by the composition root: whether a path from a repository's
   * root, in the repository of this workspace, lies in a space.
   */
  private inSpace: ((workspaceId: string, repositoryPath: string) => boolean) | null = null;
  /** And whether a folder of that repository, itself in no space, has a space somewhere below it. */
  private leadsToSpace: ((workspaceId: string, repositoryFolder: string) => boolean) | null = null;
  onlyInSpaces(
    inSpace: (workspaceId: string, repositoryPath: string) => boolean,
    leadsToSpace: (workspaceId: string, repositoryFolder: string) => boolean,
  ): void {
    this.inSpace = inSpace;
    this.leadsToSpace = leadsToSpace;
  }

  /**
   * The git rule on a raw spelling, with `gate` asked between its two halves:
   * the spelling check first, then `gate` with the normalised path, and only
   * then the rule's look at the disk (a link that resolves into the git
   * folder). A caller `gate` refuses so learns nothing of what the path
   * resolves to. One case is put to the disk unasked: a spelling the
   * normaliser refuses names no workspace path anyone could be asked about,
   * and the git rule must still answer it before the path rule does.
   */
  private async gitRuleThenGate(
    workspaceDir: string,
    wsPath: string,
    gate: (relativePath: string) => Promise<void>,
  ): Promise<void> {
    assertNoGitInternalsSegment(wsPath);
    let asked: string;
    try {
      asked = normalizeWorkspacePath(wsPath, this.kbDirName);
    } catch (err) {
      await assertNotGitInternals(workspaceDir, wsPath);
      throw err;
    }
    await gate(asked);
    await assertNotGitInternals(workspaceDir, wsPath);
  }


  /**
   * `resolveInsideRepo` for a read: the same rules, in the same order, on the
   * place `readPlace` answers. A path read from the repository is also
   * refused when a link the repository holds lies along it, as one on disk is.
   */
  private async readLocated(
    workspaceId: string,
    wsPath: string,
  ): Promise<{ workspaceDir: string; relativePath: string; absolutePath: string; view: StoreWorkspaceView | null }> {
    const { workspaceDir, view } = await this.readPlace(workspaceId);
    return { ...(await this.resolveInsideRepo(workspaceId, wsPath, undefined, workspaceDir)), view };
  }

  /** The guards every read of one path passes, on disk or in the repository. */
  private async guardRead(at: { workspaceDir: string; relativePath: string; absolutePath: string; view: StoreWorkspaceView | null }): Promise<void> {
    assertNoGitInternalsSegment(at.relativePath);
    await assertNotGitInternals(at.workspaceDir, at.relativePath, at.absolutePath);
    if (at.view) {
      if (await at.view.linkAlong(at.absolutePath)) throw new PathTraversalError();
      return;
    }
    await this.assertNotThroughLink(at.absolutePath, at.workspaceDir);
  }

  async readFile(workspaceId: string, wsPath: string): Promise<string> {
    // A space's default branch: the node is what the file holds, before git has it.
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) {
      // A node with no text is read where the node names its bytes (below); the working copy is what is left.
      const now = await this.defaultContent!.read(inNodes);
      if (now === 'absent') throw Object.assign(new Error(`ENOENT: no such file or directory, open '${wsPath}'`), { code: 'ENOENT' });
      if (now !== 'not-text') return now.text;
      // What the node names (git's objects, the file storage) is read where it is: git's working copy may not have it yet.
      const named = await this.defaultContent!.bytes(inNodes);
      if (named !== 'absent' && named !== null) return named.toString('utf-8');
    }
    const at = await this.readLocated(workspaceId, wsPath);
    await this.guardRead(at);
    if (at.view) return at.view.readTextFile(at.absolutePath);
    return (await this.fromCheckout(workspaceId, at.relativePath, await fs.readFile(at.absolutePath))).toString('utf-8');
  }

  /** At most the first `n` bytes of a file, never holding more of it: for a reader that decides from a file's start. */
  async readFileHead(workspaceId: string, wsPath: string, n: number): Promise<Buffer> {
    const at = await this.readLocated(workspaceId, wsPath);
    await this.guardRead(at);
    return at.view ? at.view.readHead(at.absolutePath, n) : headOnDisk(at.absolutePath, n);
  }

  /**
   * A link the object storage itself answers the file at `wsPath` at for
   * `seconds`, with the file's size and hash, when the object storage holds
   * the file and gives links: a download of it then takes none of its bytes
   * through this server. Null for any other file. `as` says what the link is
   * answered as, from the file's first bytes. A stored file that can no
   * longer be had is said so, as a read of it says.
   */
  /** What every link `storedFileLinkAt` gives starts with; null when the deployment's object storage gives none. */
  async storedFileLinkBase(): Promise<string | null> {
    return (await this.storedFiles?.linkBase()) ?? null;
  }

  async storedFileLinkAt(
    workspaceId: string,
    wsPath: string,
    as: (head: Buffer) => ObjectLinkAnswer,
    seconds: number,
  ): Promise<{ url: string; bytes: number; sha256: string } | null> {
    const stored = this.storedFiles;
    if (!stored) return null;
    let file: StoredFile | null = null;
    // A space's default branch: the node says whether the file is a stored one. Git's working copy
    // is not asked: a file just written is in its node before the working copy has it.
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) file = await this.defaultContent!.stored(inNodes);
    else {
      const at = await this.readLocated(workspaceId, wsPath);
      await this.guardRead(at);
      const rel = at.relativePath.split(path.sep).join('/');
      if (!rel.startsWith(`${this.kbDirName}/`)) return null;
      // No address is longer than this, so a file that is none is never read whole to find that out.
      const n = STORED_FILE_ADDRESS_MAX_BYTES + 1;
      const kept = at.view ? await at.view.keptHead(at.absolutePath, n) : await headOnDisk(at.absolutePath, n);
      file = stored.fileAt(workspaceId, rel.slice(this.kbDirName.length + 1), kept);
    }
    if (file === null) return null;
    const url = await stored.linkTo(file, as, seconds);
    return url === null ? null : { url, bytes: file.size, sha256: file.sha256 };
  }

  async readFileBinary(workspaceId: string, wsPath: string): Promise<Buffer> {
    // A space's default branch: the bytes the node holds or names, before git's working copy has them.
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) {
      const now = await this.defaultContent!.bytes(inNodes);
      if (now === 'absent') throw Object.assign(new Error(`ENOENT: no such file or directory, open '${wsPath}'`), { code: 'ENOENT' });
      if (now !== null) return now;
    }
    const at = await this.readLocated(workspaceId, wsPath);
    await this.guardRead(at);
    return at.view ? at.view.readBytes(at.absolutePath) : this.fromCheckout(workspaceId, at.relativePath, await fs.readFile(at.absolutePath));
  }

  /**
   * Whether a FILE is at `wsPath` — the same guards as a read, without the
   * read: for a caller that only has to know the file is there (the embed
   * mint), on a file that may be hundreds of megabytes.
   */
  async isFile(workspaceId: string, wsPath: string): Promise<boolean> {
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) return (await this.defaultContent!.kind(inNodes)) === 'file';
    const at = await this.readLocated(workspaceId, wsPath);
    await this.guardRead(at);
    const { absolutePath } = at;
    if (at.view) return (await at.view.statOrNull(absolutePath))?.isFile() ?? false;
    try {
      return (await fs.stat(absolutePath)).isFile();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw err;
    }
  }

  /**
   * Refuse a path that reaches its file through a symbolic link — as the
   * final component, or as any directory between the workspace root and it.
   * `resolveInsideRepo`'s containment is lexical: `knowledge-base/notes.md`
   * passes it however the name resolves, so a link the repository carries (they only
   * arrive by direct git push; the app's own writes never create one) would
   * let a read hand out bytes from anywhere the server process can read, and
   * a write replace whatever the link points at. The rule is the plugin
   * archive's: the deepest ancestor that exists must resolve to exactly its
   * own spelling under the workspace's resolved root — identity, not mere
   * containment — and the entry itself, when it exists, must not be a link.
   * The workspace root may sit behind a link of the operator's (a mounted
   * volume): both sides are resolved, so that is allowed.
   *
   * The same refusal as the lexical check on purpose: this IS a traversal,
   * reached through a link rather than through a spelling.
   */
  private async assertNotThroughLink(absolutePath: string, workspaceDir: string): Promise<void> {
    const traversal = () => new PathTraversalError();
    const entry = await fs.lstat(absolutePath).catch((err: unknown) => {
      if (isAbsence(err)) return null;
      throw err;
    });
    if (entry?.isSymbolicLink()) throw traversal();
    // The deepest existing ancestor: a write creates the rest, under it. Each
    // ancestor is lstat-ed BEFORE its absence is taken as leave to climb: a
    // dangling link resolves to nothing too, and climbing past it would let
    // a target created in the meantime receive the write.
    let ancestor = path.dirname(absolutePath);
    let realAncestor: string | null = null;
    while (realAncestor === null) {
      const ancestorEntry = await fs.lstat(ancestor).catch((err: unknown) => {
        if (isAbsence(err)) return null;
        throw err;
      });
      // The workspace directory itself may be a link of the operator's (one
      // workspace mounted elsewhere), like the root above it; the identity
      // check below still holds everything beneath it to its own spelling.
      if (ancestorEntry?.isSymbolicLink() && path.resolve(ancestor) !== path.resolve(workspaceDir)) throw traversal();
      realAncestor = await fs.realpath(ancestor).catch((err: unknown) => {
        if (isAbsence(err)) return null;
        throw err;
      });
      if (realAncestor === null) {
        const up = path.dirname(ancestor);
        if (up === ancestor) throw traversal();
        ancestor = up;
      }
    }
    const realRoot = await fs.realpath(workspaceDir);
    const expected = path.join(realRoot, path.relative(path.resolve(workspaceDir), ancestor));
    const same =
      process.platform === 'win32'
        ? realAncestor.toLowerCase() === expected.toLowerCase()
        : realAncestor === expected;
    if (!same) throw traversal();
  }

  /**
   * Read every `.md` file under the KB repo in one disk pass, keyed by
   * repo-root-relative POSIX path (e.g. `Product/NodeTypes/ServiceCommitment.md`)
   * — the form `parseGraph` keys its file map on. Respects `.git/` and
   * `.bevelignore` like the file tree, so the iframe's `buildGraph()` sees the
   * same set the explorer shows. This exists so the HTML renderer can fetch the
   * whole KB in a single request instead of one HTTP round-trip per file (the
   * KB is thousands of files; per-file fetching exhausts the browser's
   * connection pool).
   */
  async readAllKbFiles(workspaceId: string): Promise<Record<string, string>> {
    const { workspaceDir, view } = await this.readPlace(workspaceId);
    const repoRoot = path.join(workspaceDir, this.kbDirName);
    const files: Record<string, string> = {};
    const read = (abs: string) => (view ? view.readTextFile(abs) : fs.readFile(abs, 'utf-8'));
    await (view ?? this.disk).walk(repoRoot, explorerWalk(), [
      {
        async onFile(dir, name) {
          if (!name.endsWith('.md')) return;
          const repoPath = dir ? `${dir}/${name}` : name;
          files[repoPath] = await read(path.join(repoRoot, dir, name));
        },
      },
    ]);
    return files;
  }

  /**
   * Build a zip archive of the folder at `relativePath` and return it as a
   * single buffer. Mirrors the file-tree's skip rules — `.git/`, `.gitkeep`,
   * and `.bevelignore`-excluded paths are omitted so the zip matches what
   * the user sees in the explorer (and so we don't leak the entire git
   * object database into a download).
   *
   * Entry names inside the zip are prefixed with the folder's own name so
   * unzipping yields `<folderName>/...` rather than spilling files into the
   * caller's cwd. Throws `FolderTooLargeError` if cumulative uncompressed
   * size crosses `ZIP_DOWNLOAD_MAX_BYTES`. Buffered in memory (adm-zip has
   * no streaming API); the cap therefore doubles as a peak-heap bound.
   */
  /**
   * Zip a folder. `include` is asked, ONCE, which of the folder's files may
   * go in: it is handed every file the walk found, as repository-relative
   * paths, and answers the set to pack. Required, not optional, and with no
   * default that packs everything: the route used to gate `download` on the
   * folder alone and pack every file under it, so a caller with `download`
   * on a folder got files whose own rules (frontmatter, a nested access.md)
   * denied them `read` or `download` — files the per-file route refused and
   * the file tree never showed. A caller that wants everything says so by
   * returning everything; it cannot get it by saying nothing.
   *
   * Two passes rather than a judgement per file inside the walk: the access
   * model answers a list in one load, and a folder of a thousand files is
   * the case a per-file call would make slow. The size cap counts only the
   * files packed; a withheld file costs nothing and reveals nothing.
   */
  async createFolderZip(workspaceId: string, wsPath: string, include: ZipEntryFilter): Promise<Buffer> {
    // A branch with no checkout is zipped from the repository (`readLocated`).
    const { workspaceDir, relativePath, absolutePath: absoluteRoot, view } = await this.readLocated(workspaceId, wsPath);
    assertNoGitInternalsSegment(relativePath);
    await assertNotGitInternals(workspaceDir, relativePath, absoluteRoot);
    if (view && (await view.linkAlong(absoluteRoot))) throw new PathTraversalError();
    let isDirectory: boolean;
    if (view) {
      const found = await view.statOrNull(absoluteRoot);
      // As the disk's stat fails for nothing there.
      if (found === null) throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${relativePath}'`), { code: 'ENOENT' });
      isDirectory = found.isDirectory();
    } else {
      isDirectory = (await fs.stat(absoluteRoot)).isDirectory();
    }
    if (!isDirectory) {
      throw new Error('Not a directory');
    }

    // `relativePath` is workspace-relative, `<kbDirName>/<folder>`; the
    // access rules are keyed inside the repository, so the prefix comes off
    // here (and the repository root itself is the empty prefix).
    // A trailing slash the caller wrote (`docs/`) survives normalisation and
    // would key every file as `docs//x.md`, which no verdict matches: the
    // filter would then withhold the whole folder in silence.
    const folderInRepo = (relativePath === this.kbDirName ? '' : relativePath.slice(this.kbDirName.length + 1)).replace(/\/+$/, '');
    const found: { dir: string; name: string; repoRelative: string }[] = [];
    await (view ?? this.disk).walk(absoluteRoot, explorerWalk(), [
      {
        async onFile(dir, name) {
          found.push({ dir, name, repoRelative: [folderInRepo, dir, name].filter(Boolean).join('/') });
        },
      },
    ]);
    const allowed = await include(found.map((f) => f.repoRelative));

    const zipRoot = path.basename(absoluteRoot) || 'folder';
    const zip = new AdmZip();
    let totalBytes = 0;
    for (const { dir, name, repoRelative } of found) {
      if (!allowed.has(repoRelative)) continue;
      const childAbs = path.join(absoluteRoot, dir, name);
      // Check the size cap BEFORE reading the file into memory. Reading
      // first would let a single hostile 2 GB file allocate the whole
      // buffer before the throw — defeating the cap as a peak-heap
      // bound. `stat.size` is an upper bound that we re-verify after
      // the read in case the file grew between stat and readFile.
      // A stored file that can no longer be had is left out below, so it takes no room here.
      const size = view ? ((await view.sizeInDownload(childAbs)) ?? 0) : (await fs.stat(childAbs)).size;
      if (totalBytes + size > ZIP_DOWNLOAD_MAX_BYTES) {
        throw new FolderTooLargeError(ZIP_DOWNLOAD_MAX_BYTES);
      }
      let data: Buffer;
      try {
        data = view ? await view.readBytes(childAbs) : await fs.readFile(childAbs);
      } catch (err) {
        // A file the object storage held and can no longer give is left out: the rest of the folder is still the download.
        if (err instanceof StoredFileError) continue;
        throw err;
      }
      if (totalBytes + data.byteLength > ZIP_DOWNLOAD_MAX_BYTES) {
        throw new FolderTooLargeError(ZIP_DOWNLOAD_MAX_BYTES);
      }
      totalBytes += data.byteLength;
      // Path inside the archive: <folderName>/<relPathUnderFolder>, POSIX
      // separators regardless of host OS so the zip extracts cleanly
      // on Windows/Mac/Linux alike.
      zip.addFile(`${zipRoot}/${dir ? `${dir}/${name}` : name}`, data);
    }
    return zip.toBuffer();
  }

  /**
   * What is at `wsPath`, for an agent download: nothing, one file, or a folder
   * and every file the explorer shows under it (the folder download's walk —
   * no `.git/`, no `.gitkeep`, no `.bevelignore`d path, no link). Files come
   * back repository-relative, with their size on disk; nothing is read, and
   * nothing is judged — the caller judges every path on its own.
   *
   * The `.bevelignore` rules are those in force at the folder, its ancestors'
   * included, as the explorer's walk from the root has them: a folder an
   * ancestor's rule hides holds no files. The whole folder is walked, as the
   * explorer walks it: a cap here would be a cap on files the caller may not
   * read as much as on the ones they may, and the limit a request is held to
   * is the caller's own count, judged after the read verdicts.
   *
   * A path that reaches its target through a link, or names the git folder,
   * is refused as the reads refuse it; a path with nothing at it is
   * `missing`, which the caller answers exactly as a path it may not read.
   */
  async downloadCandidatesAt(
    workspaceId: string,
    wsPath: string,
  ): Promise<{ kind: 'missing' } | { kind: 'file' | 'folder'; files: { path: string; bytes: number }[] }> {
    // A branch with no checkout is answered from the repository (`readLocated`), through the same guards (`guardRead`).
    const at = await this.readLocated(workspaceId, wsPath);
    const { workspaceDir, relativePath, absolutePath } = at;
    await this.guardRead(at);
    // A space's default branch is answered from its nodes, as the tree and
    // `readFileBinary` are: what was written a moment ago is there before
    // git's working copy has it.
    const view = at.view ?? this.defaultBranchFiles(workspaceId, this.repoRoot(workspaceDir));
    let stat: { isFile(): boolean; isDirectory(): boolean };
    if (view) {
      const found = await view.lstatOrNull(absolutePath);
      if (found === null) return { kind: 'missing' };
      stat = found;
    } else {
      try {
        stat = await fs.lstat(absolutePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') {
          return { kind: 'missing' };
        }
        throw err;
      }
    }
    // A stored file that can no longer be had counts as nothing: the download leaves it out and says so.
    const sizeAt = async (abs: string): Promise<number> => (view ? ((await view.sizeInDownload(abs)) ?? 0) : (await fs.lstat(abs)).size);
    const inRepo = (relativePath === this.kbDirName ? '' : relativePath.slice(this.kbDirName.length + 1)).replace(/\/+$/, '');
    if (stat.isFile()) return { kind: 'file', files: [{ path: inRepo, bytes: await sizeAt(absolutePath) }] };
    if (!stat.isDirectory()) return { kind: 'missing' };
    const files: { path: string; bytes: number }[] = [];
    const rules = await ignoreRulesAbove(
      path.join(workspaceDir, this.kbDirName),
      inRepo,
      (repositoryPath) => !this.inSpace || this.inSpace(workspaceId, repositoryPath),
      view ? (file) => view.readTextFile(file) : undefined,
    );
    if (!rules) return { kind: 'folder', files };
    await (view ?? this.disk).walk(absolutePath, { ...explorerWalk(), ignore: rules }, [
      {
        async onFile(dir, name) {
          const size = await sizeAt(path.join(absolutePath, dir, name));
          files.push({ path: [inRepo, dir, name].filter(Boolean).join('/'), bytes: size });
        },
      },
    ]);
    return { kind: 'folder', files };
  }

  /**
   * Read a file's contents as it exists on a specific git ref in the
   * branch's clone. Returns null when the ref or path doesn't exist on that
   * ref. `relativePath` is relative to the repo root (e.g. `Knowledge/Foo.md`),
   * NOT to the workspace dir — the repo sits at `<workspaceDir>/knowledge-base`.
   */
  async readFileAtRef(
    workspaceId: string,
    ref: string,
    relativePath: string,
  ): Promise<string | null> {
    this.assertValidGitRef(ref);
    assertNoGitInternalsSegment(relativePath);
    this.assertValidRepoRelativePath(relativePath);
    const workspaceDir = await this.resolveWorkspaceDir(workspaceId);
    const repoDir = path.join(workspaceDir, this.kbDirName);

    const candidates = [ref];
    if (!ref.startsWith('origin/') && !ref.startsWith('refs/')) {
      candidates.push(`origin/${ref}`);
    }

    for (const candidate of candidates) {
      try {
        const { stdout } = await this.gitRunner.run(repoDir, ['show', `${candidate}:${relativePath}`]);
        return stdout;
      } catch {
        // Try next candidate.
      }
    }
    return null;
  }

  /**
   * Run `git fetch --prune origin` for this branch's clone. Results are
   * cached for `FETCH_CACHE_TTL_MS`; concurrent callers share the same
   * in-flight fetch to avoid fetch storms when e.g. the CR list poll fans out.
   *
   * `force` skips the TTL — for a caller that KNOWS the remote just moved
   * (an event-driven `?fresh=1` read, which bypasses its own cache for the
   * same reason) and would otherwise answer from refs older than the change
   * it is being asked about. It keeps the in-flight join, which is the half
   * that actually prevents storms: ten forced callers in the same tick still
   * share one fetch.
   */
  async ensureRemotesFetched(
    workspaceId: string,
    opts: { strict?: boolean; force?: boolean } = {},
  ): Promise<void> {
    // A branch read from the repository has its refs there: the repository's
    // fetch, as for a worktree, and no checkout made to ask.
    const { workspaceDir, view } = await this.readPlace(workspaceId);
    const repoDir = path.join(workspaceDir, this.kbDirName);
    if (view || (await this.isWorktree(repoDir))) {
      // ONE fetch for every workspace of the branch's repository: the
      // repository's, throttled and joined there.
      const repository = this.repositories.ofBranch(branchForWorkspaceId(workspaceId));
      const ok = await repository.fetch({ maxAgeMs: FETCH_CACHE_TTL_MS, force: opts.force });
      if (opts.strict && !ok) throw new Error('git fetch origin failed — remote refs could not be refreshed');
      return;
    }
    // A full clone from an earlier release fetches on its own until the boot
    // phase converts it.
    const now = Date.now();
    // The TTL is stamped only by a SUCCESSFUL fetch, so a fresh window is
    // itself the proof a strict caller wants.
    const last = this.lastFetchAt.get(repoDir) ?? 0;
    if (!opts.force && now - last < FETCH_CACHE_TTL_MS) return;

    const inFlight = this.inFlightFetches.get(repoDir);
    if (inFlight) {
      await inFlight;
      // `strict` callers use the refs to AUTHORIZE or to prove absence; the
      // swallow-and-degrade below is right for the polling paths and wrong
      // for them — a failed fetch must surface, never pass as freshness.
      if (opts.strict && !this.lastFetchOk.get(repoDir)) {
        throw new Error('git fetch origin failed — remote refs could not be refreshed');
      }
      return;
    }

    // This driver runs outside the git layer's per-workspace mutex, so it may
    // only run the safe implicit-fetch shape — see `SAFE_IMPLICIT_FETCH_ARGS`
    // in `kb-fs/clone-config.ts` for the full rationale.
    // What this fetch is ABOUT: the working copy in that directory as it is
    // now. Should the repository be replaced while the fetch runs, the copy is
    // set aside and a fresh one is cloned to the SAME path — so stamping the
    // result afterwards would hand the new clone a freshness it never earned
    // (or a failure that was the old one's), and the next reader would skip
    // refreshing it for the whole TTL.
    const discardsAtFetch = this.discardsOf(workspaceId);
    const stillTheSameClone = (): boolean => this.discardsOf(workspaceId) === discardsAtFetch;
    const beside = this.besideMirror;
    const fetchNow = async () => this.gitRunner.run(repoDir, fetchEveryBranchArgs((await beside?.exclusions()) ?? []));
    const promise = (beside ? beside.around(fetchNow) : fetchNow())
      .finally(() => beside?.fetched().catch(() => undefined))
      .then(() => {
        if (!stillTheSameClone()) return;
        this.lastFetchAt.set(repoDir, Date.now());
        this.lastFetchOk.set(repoDir, true);
      })
      .catch((err) => {
        if (stillTheSameClone()) this.lastFetchOk.set(repoDir, false);
        log.warn('git fetch origin failed:', { detail: redactError(err, this.tokens()) });
      })
      .finally(() => {
        if (this.inFlightFetches.get(repoDir) === promise) {
          this.inFlightFetches.delete(repoDir);
        }
      });
    this.inFlightFetches.set(repoDir, promise);
    await promise;
    if (opts.strict && !this.lastFetchOk.get(repoDir)) {
      throw new Error('git fetch origin failed — remote refs could not be refreshed');
    }
  }

  private assertValidGitRef(ref: string): void {
    if (!ref) throw new Error('Git ref is required');
    if (ref.startsWith('-') || /[\s\0]/.test(ref)) {
      throw new Error('Invalid git ref');
    }
  }

  private assertValidRepoRelativePath(relativePath: string): void {
    if (!relativePath) throw new Error('Repo-relative path is required');
    if (relativePath.startsWith('-') || relativePath.includes('\0')) {
      throw new Error('Invalid repo-relative path');
    }
  }

  /**
   * What removes the file at `wsPath` from the object storage for good,
   * every state and version of it: asked before the file is deleted, run
   * after. Null when there is nothing of the kind to do: the file is not
   * kept in the object storage, or the branch is a draft. A draft's file is
   * still the default branch's, and is deleted for good there.
   */
  async permanentRemovalOf(workspaceId: string, wsPath: string): Promise<(() => Promise<void>) | null> {
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    return inNodes && inNodes.path !== '' ? this.defaultContent!.permanentRemoval(inNodes) : null;
  }

  async deleteFile(workspaceId: string, wsPath: string, author?: DraftAuthor): Promise<void> {
    const who = this.authorOf(author);
    // A space's default branch: the node goes, and git follows.
    const inNodes = who ? (this.defaultContent?.place(workspaceId, wsPath) ?? null) : null;
    if (inNodes && inNodes.path !== '') return this.defaultContent!.remove(inNodes, who!);
    const inStore = who ? await this.storeWriteAt(workspaceId, wsPath) : null;
    if (inStore) return this.deleteFromStore(inStore, who!);
    const { workspaceDir, relativePath, absolutePath } = await this.resolveInsideRepo(workspaceId, wsPath);
    assertNoGitInternalsSegment(relativePath);
    // Under the path's turn like every other single-file mutation: a delete
    // landing between a conditional write's compare and its write would let
    // that write recreate the file the delete had just removed. The diff
    // baseline is updated inside the same turn, so two mutations of one path
    // update it in the order they landed on disk. The resolved git check runs
    // inside the turn too (see `withPathTurn`), so it cannot reorder callers.
    await this.withResolvedPathTurn(absolutePath, async () => {
      await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
      await fs.rm(absolutePath, { recursive: true, force: true });
    });
  }

  /**
   * The bytes of the one file a tmp ref (`__tmp__/<path>`, see
   * `workspace-tmp.ts`) names among the files `ownerId` staged, under the
   * ref's rules: one file, nothing outside the owner's folder, and a missing
   * file (what somebody else staged included) a `PathNotFoundError` naming
   * the ref. This is how a distribution's own tool reads a staged file
   * without a reader of its own; the file tools read through the same
   * resolver, as the calling user.
   */
  async readTmpFile(ownerId: string, ref: string): Promise<Buffer> {
    return readTmpRef(this.stagedFilesRoot, ownerId, ref);
  }

  /** What `file_stat` reports for a tmp ref: the stat of the one file it names, resolved exactly as {@link readTmpFile} resolves it. */
  async statTmpFile(ownerId: string, ref: string): Promise<TmpFileStat> {
    return statTmpRef(this.stagedFilesRoot, ownerId, ref);
  }

  /**
   * Stage `bytes` for `ownerId` at `relativePath`, and answer the ref
   * (`__tmp__/<relativePath>`) the owner reads it back with. The one way in:
   * a stager (the chat's attachments, a reader of an external document, a
   * tool result too large to answer) calls this and never composes the path,
   * so where an owner's files live is decided here once. A staged file
   * belongs to a person and to no branch.
   */
  async stageTmpFile(ownerId: string, relativePath: string, bytes: Uint8Array): Promise<string> {
    return stageTmpRef(this.stagedFilesRoot, ownerId, relativePath, bytes);
  }

  /**
   * Remove each staged file last modified more than `olderThanMs` ago: the
   * platform's periodic cleanup (see {@link jobs}). Judged on the entry's own
   * `lstat`, never through a link. Returns how many entries went. An aborted
   * `signal` ends the sweep at the next entry.
   */
  async sweepTmp(olderThanMs: number = TMP_MAX_AGE_MS, now: number = Date.now(), signal?: AbortSignal): Promise<{ removed: number }> {
    return { removed: (await sweepTmpFolder(this.disk, this.stagedFilesRoot, olderThanMs, now, signal)).length };
  }

  /**
   * Staged files used to be kept in a `tmp/` folder inside each branch's
   * workspace directory. They live seven days at most, so they are not
   * carried over: the folders are removed, once, at the start. One that
   * cannot be removed is said in the log and left.
   */
  async removeFormerTmpFolders(): Promise<void> {
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
    } catch (err) {
      if (isAbsence(err)) return;
      throw err;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const former = path.join(this.workspacesRoot, entry.name, WORKSPACE_TMP_DIR);
      await fs.rm(former, { recursive: true, force: true }).catch((err: unknown) => {
        log.warn(`the former tmp folder of "${entry.name}" could not be removed:`, { err });
      });
    }
  }

  /**
   * Rename or move one entry.
   *
   * Deliberately NOT under {@link withPathTurn}: a move mutates two paths, and
   * holding both turns would introduce the one shape that can deadlock here
   * (a move waiting on a target whose holder is waiting on the move's other
   * path). A rename onto a path being conditionally written is therefore
   * outside that guarantee; the version-control lock on the moved path is what
   * serializes it against the app's own editors.
   */
  async moveEntry(workspaceId: string, oldWsPath: string, newWsPath: string, author?: DraftAuthor): Promise<void> {
    const who = this.authorOf(author);
    const content = this.defaultContent;
    const oldPlace = content?.place(workspaceId, oldWsPath) ?? null;
    const newPlace = content?.place(workspaceId, newWsPath) ?? null;
    if (content && who && (oldPlace || newPlace)) {
      // A space's default branch: the move is one change of its nodes, and git follows.
      if (!oldPlace || !newPlace || oldPlace.spaceId !== newPlace.spaceId) {
        throw new VersionControlValidationError('A file moves inside its space only. To put it in another space, make it there and delete it here.');
      }
      const there = await content.kind(newPlace);
      if (there !== null) throw new EntryExistsError(there === 'dir' ? 'folder' : 'file', newWsPath);
      await content.move(oldPlace, newPlace, who);
      return;
    }
    const inStore = who ? await this.storeWriteAt(workspaceId, oldWsPath) : null;
    if (inStore) {
      const to = await this.resolveInsideRepo(workspaceId, newWsPath, undefined, inStore.workspaceDir);
      return this.moveInStore(inStore, to, who!);
    }
    const { workspaceDir, relativePath: oldRelativePath, absolutePath: oldAbsolute } =
      await this.resolveInsideRepo(workspaceId, oldWsPath);
    const { relativePath: newRelativePath, absolutePath: newAbsolute } =
      await this.resolveInsideRepo(workspaceId, newWsPath);
    // A move and a rename are the same call, so this is where the checkout's
    // own name is reserved at the repository root for both.
    assertRepoRootNameFree(newRelativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(oldRelativePath);
    assertNoGitInternalsSegment(newRelativePath);
    assertValidPath(newRelativePath);
    await assertNotGitInternals(workspaceDir, oldRelativePath, oldAbsolute);
    await assertNotGitInternals(workspaceDir, newRelativePath, newAbsolute);
    // Both ends: a link on the way to either end would carry the rename
    // outside. A link used AS the source is refused too — a committed link
    // is not something the app moves around, any more than reads it.
    await this.assertNotThroughLink(oldAbsolute, workspaceDir);
    await this.assertNotThroughLink(newAbsolute, workspaceDir);
    // Before `mkdir`, so a refused move leaves no empty folder behind — and
    // it is the look that produces the sentence naming what is in the way.
    await this.assertDestinationFree(oldAbsolute, newAbsolute, newRelativePath);
    await fs.mkdir(path.dirname(newAbsolute), { recursive: true });
    // The move itself cannot replace anything either, so a destination that
    // appears between the look above and this line is refused rather than
    // eaten (`shared/rename-no-replace.ts`). This path takes no lock on
    // purpose — see the note above — so the atomicity has to come from the
    // filesystem call.
    try {
      await renameNoReplace(oldAbsolute, newAbsolute, newRelativePath);
    } catch (err) {
      if (err instanceof DestinationTakenError) {
        throw new EntryExistsError(err.entryKind, newRelativePath);
      }
      throw err;
    }
  }

  /**
   * Refuse a move onto a name that is taken. `fs.rename` REPLACES an existing
   * file on every platform — that is how renaming a `.docx` onto an existing
   * `.md` handed the markdown file the Word bytes — so the destination is
   * looked at first, and a move never overwrites a file or merges into a
   * folder.
   *
   * Judged by `inspectDestination`, which reads a case-only rename on a
   * case-insensitive filesystem — where `notes.md` → `Notes.md` finds the
   * SOURCE at the destination — as the rename that was asked for rather than a
   * clash, and everything else as a clash. It is the same reading the move
   * itself uses, so the sentence and the refusal cannot drift apart.
   */
  private async assertDestinationFree(
    oldAbsolute: string,
    newAbsolute: string,
    newRelativePath: string,
  ): Promise<void> {
    const verdict = await inspectDestination(oldAbsolute, newAbsolute);
    if (verdict.state === 'taken') throw new EntryExistsError(verdict.kind, newRelativePath);
  }

  /**
   * Refuse a conditional write, with the same 409 {@link writeFile} throws,
   * without writing anything. The route calls this BEFORE the creator-access
   * plan: that plan can commit a seeded `access.md` under its own lock, and a
   * precondition failing after it would leave an authorization grant behind
   * for a save that never landed. The write's own compare, under its write
   * turn, stays the authoritative one; this only keeps the refusal free of
   * side effects.
   */
  async assertContentMatches(
    workspaceId: string,
    wsPath: string,
    expectedContent: string,
  ): Promise<void> {
    // A space's default branch: compared with the node, which is what the caller read.
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) {
      const now = await this.defaultContent!.read(inNodes);
      if (now !== 'not-text') {
        if (now === 'absent' || now.text !== expectedContent) throw staleConditionalWrite(wsPath);
        return;
      }
    }
    const inStore = await this.storeWriteAt(workspaceId, wsPath);
    if (inStore) {
      assertValidPath(inStore.relativePath);
      await this.guardStoreWrite(inStore, 'path');
      const now = await inStore.writer.at(inStore.absolutePath, inStore.relativePath);
      if (now.kind === 'dir') throw directoryNotFile(inStore.relativePath);
      const held = await inStore.writer.shown(inStore.absolutePath, now.bytes);
      if ((held?.toString('utf-8') ?? '') !== expectedContent) throw staleConditionalWrite(inStore.relativePath);
      return;
    }
    const { workspaceDir, relativePath, absolutePath } = await this.resolveInsideRepo(workspaceId, wsPath);
    assertNoGitInternalsSegment(relativePath);
    assertValidPath(relativePath);
    await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
    await assertConditionalWriteMatches(absolutePath, relativePath,expectedContent);
  }

  /**
   * Run `op` as the only mutation in flight for `relativePath` in this
   * process, so a read-then-decide-then-write sequence inside it cannot have
   * another mutation land in the middle of it.
   *
   * The conditional write ({@link writeFile}'s `expectedContent`) needs that,
   * and so does a caller whose decision spans more than one call: `PUT /file`
   * checks the precondition, plans a creator-access grant that COMMITS, and
   * only then writes, and a save that lands in between would leave that grant
   * behind for a write about to be refused. Such a caller wraps the sequence
   * in a turn and the write inside it takes the same one, re-entrantly.
   *
   * The route's own per-path lock does not establish this: it deliberately
   * runs the op WITHOUT acquiring when the caller already holds the lock, so
   * two requests from that holder would interleave.
   *
   * The reach of the guarantee, exactly: one mutation at a time per resolved
   * path, on this server-worker and across all of them (the turn is the
   * deployment's `file-path` lock, keyed by the resolved path on the disk the
   * workers share). The version-control lock row says WHO may write a file;
   * this says that two writes by that one holder, landing on two workers at
   * once, still compare and write one after the other. Case is not folded: on the
   * Linux deployment target `Foo.md` and `foo.md` are two files, and treating
   * them as one would be a worse bug than the race it would close.
   */
  async withPathTurn<T>(workspaceId: string, wsPath: string, op: () => Promise<T>): Promise<T> {
    const { workspaceDir, relativePath, absolutePath } = await this.resolveForWrite(workspaceId, wsPath);
    assertNoGitInternalsSegment(relativePath);
    assertValidPath(relativePath);
    // The resolved check reads the disk, and how long that takes depends on
    // the spelling. Run before the queue, it let a later call overtake an
    // earlier one for the same file; inside the turn, callers keep their order
    // and `op` still never runs on a path that resolves into the git folder.
    return this.withResolvedPathTurn(absolutePath, async () => {
      await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
      return op();
    });
  }

  /**
   * {@link withPathTurn} for SEVERAL files at once: `op` runs holding the turn
   * of every one of them, taken together in one step.
   *
   * For a sequence that is one decision over more than one file: a save that
   * starts a new folder writes the folder's `access.md` and then the file,
   * and no other save may come between them. Taking the second file's turn
   * INSIDE the first's would be holding one lock and asking for another of
   * the same kind, which is how two such sequences end up each waiting for
   * the other; the lock refuses it under test and reports it in a
   * deployment. Asked for as one set, the lock takes the
   * files in an order that is the same for every caller on every
   * server-worker, so two such sequences cannot each hold what the other
   * wants. A write to any of these files inside `op` takes its turn
   * re-entrantly, as inside a single file's turn.
   *
   * Not to be called while a turn is already held.
   */
  async withPathTurns<T>(workspaceId: string, wsPaths: readonly string[], op: () => Promise<T>): Promise<T> {
    if (this.heldTurns.getStore()?.size) {
      throw new Error('Several file turns are taken together at the top of a sequence, not inside another turn.');
    }
    const resolved = await Promise.all(wsPaths.map((wsPath) => this.resolveForWrite(workspaceId, wsPath)));
    for (const { relativePath } of resolved) {
      assertNoGitInternalsSegment(relativePath);
      assertValidPath(relativePath);
    }
    const run = (): Promise<T> =>
      this.heldTurns.run(new Map(resolved.map(({ absolutePath }) => [absolutePath, { tail: Promise.resolve() }])), async () => {
        // Inside the turns, as for one file: the resolved check reads the disk.
        for (const { workspaceDir, relativePath, absolutePath } of resolved) {
          await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
        }
        return op();
      });
    return this.fileTurns.runAll(
      resolved.map(({ absolutePath }) => absolutePath),
      run,
    );
  }

  /**
   * One folder structure change at a time per SUBTREE: an explicit folder
   * delete and the placeholder that keeps an emptied folder. Two turns wait
   * for each other when one folder is, or sits inside, the other, so keeping
   * a folder can never run in the middle of deleting it (and write the
   * placeholder back into a folder whose delete already enumerated its
   * files), and a delete never starts while a folder under it is being kept.
   * Not re-entrant: take it once, and never around another folder's turn.
   *
   * The reach of the guarantee has two halves. On THIS server-worker, turns
   * wait for each other exactly when their folders overlap, so changes in
   * folders side by side run together. ACROSS server-workers, one worker at
   * a time changes the folder structure of a checkout at all (see
   * {@link whileHoldingFolderStructure}): "is, or sits inside" is not
   * compared between workers, the whole checkout is one key. A file's own
   * turn ({@link withPathTurn}) may be taken inside a folder's, never around
   * it.
   */
  async withFolderTurn<T>(workspaceId: string, wsDir: string, op: () => Promise<T>): Promise<T> {
    const { workspaceDir, relativePath: relativeDir, absolutePath: absoluteDir } = await this.resolveForWrite(workspaceId, wsDir);
    assertValidPath(relativeDir);
    return this.whileHoldingFolderStructure(workspaceDir, async () => {
      const overlaps = (held: string) =>
        held === absoluteDir ||
        held.startsWith(absoluteDir + path.sep) ||
        absoluteDir.startsWith(held + path.sep);
      // Check-and-claim with no await in between, so two callers cannot both
      // find the subtree free.
      for (;;) {
        const waiting = [...this.folderTurns].filter(([held]) => overlaps(held)).map(([, turn]) => turn);
        if (waiting.length === 0) break;
        await Promise.all(waiting);
      }
      let release!: () => void;
      this.folderTurns.set(absoluteDir, new Promise<void>((resolve) => (release = resolve)));
      try {
        return await op();
      } finally {
        this.folderTurns.delete(absoluteDir);
        release();
      }
    });
  }

  /**
   * Run `op` while THIS server-worker holds the checkout's folder-structure
   * lock, shared between every folder turn the worker has in flight for that
   * checkout: the first one in takes the lock, the last one out gives it
   * back. So the worker's own turns are ordered among themselves by which
   * folders overlap (above), and no other worker changes the checkout's
   * folder structure meanwhile.
   */
  private async whileHoldingFolderStructure<T>(workspaceDir: string, op: () => Promise<T>): Promise<T> {
    let hold = this.folderHolds.get(workspaceDir);
    if (!hold) {
      let leave!: () => void;
      const left = new Promise<void>((resolve) => (leave = resolve));
      let enter!: () => void;
      let refuse!: (err: unknown) => void;
      const entered = new Promise<void>((resolve, reject) => {
        enter = resolve;
        refuse = reject;
      });
      // A refusal reaches every user through `entered`; nothing else awaits it.
      entered.catch(() => undefined);
      hold = { users: 0, entered, leave };
      this.folderHolds.set(workspaceDir, hold);
      void this.folderStructure
        .run(workspaceDir, () => {
          enter();
          return left;
        })
        .catch(refuse);
    }
    hold.users += 1;
    try {
      await hold.entered;
      return await op();
    } finally {
      hold.users -= 1;
      if (hold.users === 0) {
        if (this.folderHolds.get(workspaceDir) === hold) this.folderHolds.delete(workspaceDir);
        hold.leave();
      }
    }
  }

  /**
   * {@link withPathTurn} on an already-resolved path.
   *
   * A turn this context holds runs through: waiting for itself would hang.
   * What is stored is the SETTLED tail, never the caller's promise, so a
   * throwing mutation cannot wedge the queue behind it and no rejection is
   * left unhandled; the entry is dropped once it is still the tail, so the
   * map does not grow by an entry per file ever touched.
   *
   * A DIFFERENT file's turn is not to be taken inside one: a second key of
   * its kind asked for while one is held is refused under test and reported
   * in a deployment. A sequence over two files
   * (`PUT /file` seeding the new folder's `access.md` before the file) takes
   * both at its top, with {@link withPathTurns}.
   */
  private async withResolvedPathTurn<T>(absolutePath: string, op: () => Promise<T>): Promise<T> {
    const held = this.heldTurns.getStore();
    const inner = held?.get(absolutePath);
    if (inner) {
      // Re-entrant: runs without waiting for the turn this context holds —
      // but behind any sibling launched inside that same turn, so a held
      // turn that fires two conditional writes at once cannot have both
      // compare the same old content and then overwrite each other.
      const turn = inner.tail.then(() => op());
      inner.tail = turn.then(
        () => undefined,
        () => undefined,
      );
      return turn;
    }
    const run = (): Promise<T> =>
      this.heldTurns.run(new Map([...(held ?? []), [absolutePath, { tail: Promise.resolve() }]]), op);
    // The file's lock: callers on this server-worker take their turn in call
    // order, and one server-worker at a time holds the file. Checkouts are on
    // the disk every worker shares, so the resolved path names the same file
    // to all of them.
    return this.fileTurns.run(absolutePath, run);
  }

  /**
   * Write one workspace file.
   *
   * - `failIfExists` is an exclusive create (see the `wx` note below).
   * - `expectedContent` is a conditional write: the file must still hold
   *   exactly that text, or the write is refused with a 409. It is what lets
   *   an editor that composed its save from a snapshot (the inline agent
   *   description merges the private comments it read minutes earlier) refuse
   *   rather than erase whatever landed in between. An absent file reads as
   *   the empty string, so `expectedContent: ''` means "expect nothing there
   *   yet" and creates it.
   *
   * The compare and the write run inside this path's write turn, so no other
   * write through this service can land between them, whatever locking the
   * caller did or skipped.
   */
  async writeFile(
    workspaceId: string,
    wsPath: string,
    content: string,
    options?: { failIfExists?: boolean; expectedContent?: string; author?: DraftAuthor },
  ): Promise<void> {
    const who = this.authorOf(options?.author);
    // A space's default branch: the node is written, and git follows.
    const inNodes = who ? (this.defaultContent?.place(workspaceId, wsPath) ?? null) : null;
    if (inNodes) {
      const outcome = await this.defaultContent!.write(inNodes, content, who!, options ?? {});
      if (outcome === 'exists') throw alreadyThere(inNodes.path);
      if (outcome === 'stale') throw staleConditionalWrite(inNodes.path);
      return;
    }
    const inStore = who ? await this.storeWriteAt(workspaceId, wsPath) : null;
    if (inStore) return this.writeToStore(inStore, Buffer.from(content, 'utf-8'), who!, options);
    const { workspaceDir, relativePath, absolutePath } = await this.resolveInsideRepo(workspaceId, wsPath);
    // A write creates the folders on the way to it, so the reserved root name
    // is refused here too — otherwise `knowledge-base/knowledge-base/x.md`
    // would bring the unreachable folder into existence around the file.
    assertRepoRootNameFree(relativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(relativePath);
    assertValidPath(relativePath);
    await this.withResolvedPathTurn(absolutePath, async () => {
      // Inside the turn, beside the link check (see `withPathTurn`).
      await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
      await this.assertNotThroughLink(absolutePath, workspaceDir);
      // Compare BEFORE creating anything. The parent chain used to be made
      // first, so a refused save at `x/new-folder/note.md` left an empty
      // `x/new-folder/` behind in everyone's tree — for a write that never
      // happened. The compare reads the file, and an absent file reads as
      // empty whether or not its directory exists.
      if (options?.expectedContent !== undefined) {
        await assertConditionalWriteMatches(absolutePath, relativePath,options.expectedContent);
      }
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      try {
        // `wx` makes create-if-absent ATOMIC at the fs level — an exists-check
        // followed by a plain write would let two concurrent creators (or a
        // stale client whose file list predates the file) both pass the check
        // and silently replace each other's content.
        await fs.writeFile(absolutePath, content, {
          encoding: 'utf-8',
          flag: options?.failIfExists ? 'wx' : 'w',
        });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          const conflict: Error & { status?: number } = new Error(
            `"${relativePath}" already exists.`,
          );
          conflict.status = 409;
          throw conflict;
        }
        throw err;
      }
    });
  }

  /**
   * Whether the path is in a space on its default branch, where a change is
   * one change to the nodes: a folder is removed whole by `deleteFile`, as
   * one change and one commit.
   */
  changesAsNodes(workspaceId: string, wsPath: string): boolean {
    const place = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    return place !== null && place.path !== '';
  }

  /**
   * Several changes to ONE space on its default branch, as one change and
   * one commit with `message` (D57). `wsPath` is any path in that space.
   * Every write, removal, move and new folder `make` makes in the space
   * through this service lands together or not at all, as `author`; what
   * `make` reads there is what it has written so far. For a feature whose
   * step is more than one file (a plugin with its manifest, a rename).
   */
  async changeTogether<T>(workspaceId: string, wsPath: string, author: DraftAuthor, message: string, make: () => Promise<T>): Promise<T> {
    const place = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (!place) throw new Error(`"${wsPath}" is in no space on its default branch, so its changes cannot be made as one`);
    return this.defaultContent!.together(place, draftAuthorOf(author), message, () => this.writingAs(author, make));
  }

  /**
   * Move a file, or a folder with what is in it, inside one space on its
   * default branch: one change, and git follows.
   */
  async moveFile(workspaceId: string, fromWsPath: string, toWsPath: string, author: DraftAuthor): Promise<void> {
    const from = this.defaultContent?.place(workspaceId, fromWsPath) ?? null;
    const to = this.defaultContent?.place(workspaceId, toWsPath) ?? null;
    if (!from || !to || from.spaceId !== to.spaceId || from.path === '' || to.path === '') {
      throw new Error(`"${fromWsPath}" and "${toWsPath}" are not two places of one space on its default branch`);
    }
    await this.defaultContent!.move(from, to, draftAuthorOf(author));
  }

  async createDirectory(workspaceId: string, wsPath: string, author?: DraftAuthor): Promise<void> {
    const who = this.authorOf(author);
    // A space's default branch: the folder's node is made, and git follows.
    const inNodes = who ? (this.defaultContent?.place(workspaceId, wsPath) ?? null) : null;
    if (inNodes) return inNodes.path === '' ? undefined : this.defaultContent!.makeFolder(inNodes, who!);
    const inStore = who ? await this.storeWriteAt(workspaceId, wsPath) : null;
    if (inStore) return this.createDirectoryInStore(inStore, who!);
    const { workspaceDir, relativePath, absolutePath } = await this.resolveInsideRepo(workspaceId, wsPath);
    assertRepoRootNameFree(relativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(relativePath);
    assertValidPath(relativePath);
    await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
    await this.assertNotThroughLink(absolutePath, workspaceDir);
    await fs.mkdir(absolutePath, { recursive: true });
    const entries = await fs.readdir(absolutePath);
    if (entries.length === 0) {
      await fs.writeFile(path.join(absolutePath, FOLDER_PLACEHOLDER), '', 'utf-8');
    }
  }

  /**
   * Write the empty-folder placeholder into `relativeDir` when that folder
   * exists and holds nothing; true when it wrote one. Unlike
   * {@link createDirectory} it never creates the folder: one that is gone was
   * deleted explicitly and stays gone. A folder reached through a link is
   * refused like any write through one, so the placeholder cannot land
   * outside the workspace.
   */
  async writeFolderPlaceholder(workspaceId: string, wsDir: string, author?: DraftAuthor): Promise<boolean> {
    const who = this.authorOf(author);
    // A space's default branch: the change that emptied the folder kept it (`SpaceFiles`).
    if (this.defaultContent?.place(workspaceId, wsDir)) return false;
    const inStore = who ? await this.storeWriteAt(workspaceId, wsDir) : null;
    if (inStore) return this.placeholderIfEmptyInStore(inStore, who!);
    const { workspaceDir, relativePath: relativeDir, absolutePath: absoluteDir } =
      await this.resolveInsideRepo(workspaceId, wsDir);
    assertValidPath(relativeDir);
    const placeholder = path.join(absoluteDir, FOLDER_PLACEHOLDER);
    await this.assertNotThroughLink(placeholder, workspaceDir);
    let entries: string[];
    try {
      entries = await fs.readdir(absoluteDir);
    } catch (err) {
      if (isAbsence(err)) return false;
      throw err;
    }
    if (entries.length > 0) return false;
    await fs.writeFile(placeholder, '', { flag: 'wx' });
    return true;
  }

  async writeFileBinary(workspaceId: string, wsPath: string, data: Uint8Array, author?: DraftAuthor): Promise<void> {
    const who = this.authorOf(author);
    // A space's default branch: the node is written, and git follows.
    const inNodes = who ? (this.defaultContent?.place(workspaceId, wsPath) ?? null) : null;
    if (inNodes && inNodes.path !== '') return this.defaultContent!.writeBytes(inNodes, data, who!);
    const inStore = who ? await this.storeWriteAt(workspaceId, wsPath) : null;
    if (inStore) return this.writeToStore(inStore, Buffer.from(data), who!);
    const { workspaceDir, relativePath, absolutePath } = await this.resolveInsideRepo(workspaceId, wsPath);
    assertRepoRootNameFree(relativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(relativePath);
    assertValidPath(relativePath);
    // An upload over a path is a mutation of that path, so it takes the same
    // turn as a text write: see {@link withPathTurn}. The whole of it — the
    // parent chain too, so a folder delete serialized before this turn
    // cannot remove the parent between its creation and the write.
    await this.withResolvedPathTurn(absolutePath, async () => {
      await assertNotGitInternals(workspaceDir, relativePath, absolutePath);
      await this.assertNotThroughLink(absolutePath, workspaceDir);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, data);
    });
  }

  // ── A person's writes to a draft with no checkout ──────────────────────────
  //
  // Each write method above takes the person it writes as (`author`). Given
  // one, a write to a draft with no checkout is a save (`DraftWriter`): its
  // content goes to the store and the save to the database, as that person,
  // and no checkout is made; the bundler commits the draft's saves. Without
  // one (a writer that has not been moved yet), or for a draft with a
  // checkout, the write goes to the checkout as before. The guards are the
  // disk write's, over the draft's files: the git-folder rule, no write
  // through a link, the reserved root name, the path rule. The diff service's
  // baseline is a checkout's, and is not kept for a draft without one.

  /** The person the writes of the current call are made as (`writingAs`). */
  private readonly writer = new AsyncLocalStorage<DraftAuthor>();

  /**
   * Run `op` with every write in it made as `author`, unless a write names
   * its own: on a draft with no checkout each is their save. For a caller
   * whose writes are made deep inside another service (an access edit, under
   * the lock `author` holds), so the person need not be passed down by hand.
   */
  writingAs<T>(author: DraftAuthor, op: () => Promise<T>): Promise<T> {
    return this.writer.run(draftAuthorOf(author), op);
  }

  /** A caller may hand its whole account: only the author's own fields are kept. */
  private authorOf(given: DraftAuthor | undefined): DraftAuthor | undefined {
    return given ? draftAuthorOf(given) : this.writer.getStore();
  }

  private besideMirror: FetchBesideMirror | null = null;

  /** Drafts that are ahead of the remote here are left alone by a checkout's fetch of every branch (see `DraftMirror`). */
  fetchBesideMirror(mirror: FetchBesideMirror): void {
    this.besideMirror = mirror;
  }

  /**
   * Set by the composition root: the content store, the saves, and the
   * plugins root. The content store is the one of the draft's own repository:
   * asked with the draft's branch reference.
   */
  writeDraftsToStoreWith(deps: DraftWriteDepsPerBranch): void {
    this.draftWriteDeps = deps;
  }

  /**
   * Whether a person's write to `workspaceId` is a save in the store, with no
   * checkout made. The routes ask it to look at the draft as the write will
   * (what is there, whether a folder is emptied) without making a checkout.
   */
  async writesToStore(workspaceId: string): Promise<boolean> {
    return this.draftWriteDeps !== null && (await this.storeWritePlaceOf(workspaceId)) !== null;
  }

  /** What is at `wsPath` now, a file, a folder or nothing, read where its reads are answered: no checkout is made. */
  async kindAt(workspaceId: string, wsPath: string): Promise<'file' | 'dir' | null> {
    // A space's default branch: what its nodes say is there.
    const inNodes = this.defaultContent?.place(workspaceId, wsPath) ?? null;
    if (inNodes) return this.defaultContent!.kind(inNodes);
    const at = await this.readLocated(workspaceId, wsPath);
    assertNoGitInternalsSegment(at.relativePath);
    const stat = at.view ? await at.view.statOrNull(at.absolutePath) : await fs.stat(at.absolutePath).catch((err: unknown) => {
      if (isAbsence(err) || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
      throw err;
    });
    if (stat === null) return null;
    return stat.isDirectory() ? 'dir' : 'file';
  }

  /** The files below the folder `wsDir` of a draft with no checkout, workspace-relative; [] when it has a checkout. */
  async storeFilesUnder(workspaceId: string, wsDir: string): Promise<string[]> {
    const at = await this.storeWriteAt(workspaceId, wsDir);
    if (!at) return [];
    const files = await at.writer.removalOf(at.absolutePath, at.relativePath);
    return files.map((c) => path.relative(at.workspaceDir, c.abs).split(path.sep).join('/'));
  }

  /**
   * `wsPath` resolved where a write to it lands: in a draft with no checkout
   * (its writes are saves, the agent's and a person's), at the path its checkout
   * would have, with none made (the turns are
   * keyed by that path, the same one a checkout's writes take); otherwise in
   * the checkout, made if it is missing, as before.
   */
  private async resolveForWrite(
    workspaceId: string,
    wsPath: string,
  ): Promise<{ workspaceDir: string; relativePath: string; absolutePath: string }> {
    const place = await this.storeWritePlaceOf(workspaceId);
    return this.resolveInsideRepo(workspaceId, wsPath, undefined, place?.workspaceDir);
  }

  /** The draft writer of `workspaceId` and where `wsPath` is in it, or null when its writes go to a checkout. */
  private async storeWriteAt(
    workspaceId: string,
    wsPath: string,
  ): Promise<{ writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string } | null> {
    if (!this.draftWriteDeps) return null;
    const place = await this.storeWritePlaceOf(workspaceId);
    if (!place) return null;
    const branch = branchForWorkspaceId(workspaceId);
    const writer = new DraftWriter(
      { workspaceId: workspaceIdForBranch(branch), branch, repoDir: place.repoDir, read: place.read },
      { ...this.draftWriteDeps, store: resolverOf(this.draftWriteDeps.store)(branch) },
    );
    return { writer, ...(await this.resolveInsideRepo(workspaceId, wsPath, undefined, place.workspaceDir)) };
  }

  /** The guards of a disk write, over the draft's files: the git-folder rule, and no path through (or onto) a link. */
  private async guardStoreWrite(
    at: { writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string },
    linkAt: 'path' | 'above',
  ): Promise<void> {
    assertNoGitInternalsSegment(at.relativePath);
    await assertNotGitInternals(at.workspaceDir, at.relativePath, at.absolutePath);
    const files = await at.writer.place.read.files();
    if (await files.linkAlong(linkAt === 'path' ? at.absolutePath : path.dirname(at.absolutePath))) throw new PathTraversalError();
  }

  /** `writeFile` and `writeFileBinary` of a draft with no checkout: one save of the file, as `author`. */
  private async writeToStore(
    at: { writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string },
    content: Buffer,
    author: DraftAuthor,
    options?: { failIfExists?: boolean; expectedContent?: string },
  ): Promise<void> {
    const { writer, relativePath, absolutePath } = at;
    assertRepoRootNameFree(relativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(relativePath);
    assertValidPath(relativePath);
    await this.withResolvedPathTurn(absolutePath, async () => {
      await this.guardStoreWrite(at, 'path');
      const now = await writer.at(absolutePath, relativePath);
      if (now.kind === 'dir') throw directoryNotFile(relativePath);
      if (options?.expectedContent !== undefined) {
        const held = await writer.shown(absolutePath, now.bytes);
        if ((held?.toString('utf-8') ?? '') !== options.expectedContent) throw staleConditionalWrite(relativePath);
      }
      if (options?.failIfExists && now.kind === 'file') throw alreadyThere(relativePath);
      // A file that was executable stays so, as a write over it on disk keeps its mode.
      const mode = now.mode === EXECUTABLE_MODE ? EXECUTABLE_MODE : FILE_MODE;
      await writer.record([{ abs: absolutePath, bytes: content, mode, before: now.bytes }], author);
    });
  }

  /** `deleteFile` of a draft with no checkout: the file, or every file of the folder, in one save. */
  private async deleteFromStore(
    at: { writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string },
    author: DraftAuthor,
  ): Promise<void> {
    await this.withResolvedPathTurn(at.absolutePath, async () => {
      // A link is removed as the disk removes it, itself; only a path through one is refused.
      await this.guardStoreWrite(at, 'above');
      await at.writer.record(await at.writer.removalOf(at.absolutePath, at.relativePath), author);
    });
  }

  /** `moveEntry` of a draft with no checkout: both ends of every file in one save, never over what is there. */
  private async moveInStore(
    from: { writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string },
    to: { relativePath: string; absolutePath: string },
    author: DraftAuthor,
  ): Promise<void> {
    const { writer } = from;
    assertRepoRootNameFree(to.relativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(from.relativePath);
    assertNoGitInternalsSegment(to.relativePath);
    assertValidPath(to.relativePath);
    // Both ends, and a link used AS the source too, as the disk move refuses them.
    await this.guardStoreWrite(from, 'path');
    await this.guardStoreWrite({ ...from, ...to }, 'path');
    const source = await writer.at(from.absolutePath, from.relativePath);
    if (source.kind === null) throw new PathNotFoundError(from.relativePath);
    if (from.absolutePath === to.absolutePath) return;
    const there = await writer.at(to.absolutePath, to.relativePath);
    if (there.kind !== null) throw new EntryExistsError(there.kind === 'dir' ? 'folder' : 'file', to.relativePath);
    if (to.absolutePath.startsWith(from.absolutePath + path.sep)) {
      throw new VersionControlValidationError(`"${from.relativePath}" cannot be moved into itself.`);
    }
    const changes: DraftChange[] = [];
    for (const file of source.kind === 'dir' ? await writer.filesBelow(from.absolutePath) : [from.absolutePath]) {
      const now = file === from.absolutePath ? source : await writer.at(file, file);
      if (now.kind !== 'file') continue;
      const target = to.absolutePath + file.slice(from.absolutePath.length);
      changes.push({ abs: target, bytes: now.bytes, mode: now.mode ?? FILE_MODE, before: null });
      changes.push({ abs: file, bytes: null, mode: null, before: now.bytes });
    }
    await writer.record(changes, author);
  }

  /** `createDirectory` of a draft with no checkout: a folder is kept by its placeholder, saved when it holds nothing yet. */
  private async createDirectoryInStore(
    at: { writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string },
    author: DraftAuthor,
  ): Promise<void> {
    assertRepoRootNameFree(at.relativePath, this.kbDirName, this.kb.layout.pluginsDir);
    assertNoGitInternalsSegment(at.relativePath);
    assertValidPath(at.relativePath);
    await this.guardStoreWrite(at, 'path');
    const now = await at.writer.at(at.absolutePath, at.relativePath);
    if (now.kind === 'file') throw alreadyThere(at.relativePath);
    if (now.kind === 'dir') return;
    await this.placeholderInStore(at, author);
  }

  /**
   * `writeFolderPlaceholder` of a draft with no checkout. A folder of a draft
   * is there while it holds a file, so the removal that emptied it took it
   * away: the placeholder brings it back. Called only right after such a
   * removal (`keepFolderOf`), in the folder's turn.
   */
  private async placeholderIfEmptyInStore(
    at: { writer: DraftWriter; workspaceDir: string; relativePath: string; absolutePath: string },
    author: DraftAuthor,
  ): Promise<boolean> {
    assertValidPath(at.relativePath);
    await this.guardStoreWrite(at, 'path');
    const now = await at.writer.at(at.absolutePath, at.relativePath);
    if (now.kind !== null) return false;
    await this.placeholderInStore(at, author);
    return true;
  }

  private async placeholderInStore(
    at: { writer: DraftWriter; relativePath: string; absolutePath: string },
    author: DraftAuthor,
  ): Promise<void> {
    const placeholder = path.join(at.absolutePath, FOLDER_PLACEHOLDER);
    await at.writer.record([{ abs: placeholder, bytes: Buffer.alloc(0), mode: FILE_MODE, before: null }], author);
  }

  /**
   * Extract a `.zip` file already present in the workspace into a destination
   * directory (defaults to the archive's parent directory — "unzip here").
   *
   * Before a byte of the archive is read, the judge's `archive` is asked
   * whether the caller may read it, and its refusal is the answer: nothing
   * is written and no entry is named.
   *
   * Every entry is judged first and nothing is written while it is: the
   * archive's plan (`planZipEntries`: the entry rules and the zip-bomb caps,
   * `ONE_COMMIT_LIMITS`), the guards below on what is on disk at each target,
   * and the `judge`'s `entry`. The files that pass are then handed to
   * `landing` in ONE call, and the directory entries that pass are created
   * after it returns. With `LockingFilesystem` as the landing, the files that
   * pass land as one commit: an archive's own `access.md` and the files beside
   * it arrive together. A file whose lock the lock's own gates refuse is
   * skipped through the judge's `refusedAtLock`.
   *
   * Every entry that will not land, whatever the reason, is put to the
   * judge's `skipped` (macOS metadata aside, which the plan drops without
   * counting or reporting it), and one that decides the archive refuses it
   * whole (`ArchiveRefusedError`) with nothing written. A
   * landing refused because
   * another holds one of its paths' locks is answered as a 409 naming that
   * path, and no directory entry is created. A landing whose commit landed
   * but whose push needs resolution (`PushNeedsAgentResolutionError`) has its
   * directory entries created and its files synced before that error goes on
   * to the caller: the files are committed, only their sharing is pending.
   *
   * The files' bytes are all held in memory until they land: at most
   * `ONE_COMMIT_MAX_TOTAL_BYTES` of entries, besides the archive itself.
   */
  async unzipFile(
    workspaceId: string,
    zipWsPath: string,
    destDirWsPath: string | undefined,
    /**
     * How the archive's read, its destination and each entry are judged (see
     * {@link ArchiveEntryJudge}). Required: the rules an entry's path must meet
     * beyond its name (inside the repository, never the checkout's own name at
     * the repository root) are the judge's to ask, so an extraction with no
     * judge would land what they refuse. Both unzip doors pass `archiveEntryJudge`.
     */
    judge: ArchiveEntryJudge,
    /** Where the files land: one call, for every file that passed. */
    landing: ArchiveLanding,
  ): Promise<UnzipResult> {
    // A draft with no checkout is read, and its archive's files land, where its
    // files are (its commit with its saves), with no checkout made. Its landing
    // is then the person's store filesystem (`StoreLockingFilesystem`).
    const store = await this.storeWritePlaceOf(workspaceId);
    const files = store ? await store.read.files() : null;
    // Every check about the archive and the destination that reads the disk
    // (the git folder a path resolves into, a link on the way) comes after
    // the judge's question about that path: what is on disk at a path the
    // caller may not read is not theirs to learn from the answer. So the
    // judge is asked inside the resolution itself (`resolveInsideRepo`'s
    // `gate`), after the path is judged by its spelling and before the git
    // rule resolves it on disk.
    const { workspaceDir, relativePath: zipRelativePath, absolutePath: zipAbsolute } =
      await this.resolveInsideRepo(workspaceId, zipWsPath, async (relativePath) => {
        assertNoGitInternalsSegment(relativePath);
        if (!relativePath.toLowerCase().endsWith('.zip')) {
          throw new VersionControlValidationError('Only .zip files can be extracted');
        }
        // Extracting an archive reads it: one the caller may not read is
        // refused before its bytes, or the disk at its path, are looked at.
        await judge.archive(relativePath);
      }, store?.workspaceDir);
    await assertNotGitInternals(workspaceDir, zipRelativePath, zipAbsolute, files ?? undefined);
    // Inferred from the NORMALISED archive path, so an archive named without
    // the prefix extracts beside itself inside the repository rather than at
    // the workspace root.
    const { relativePath: destRel, absolutePath: destAbsolute } = await this.resolveInsideRepo(
      workspaceId,
      destDirWsPath ?? path.posix.dirname(zipRelativePath),
      async (relativePath) => {
        assertValidPath(relativePath);
        assertNoGitInternalsSegment(relativePath);
        await judge.destination(relativePath);
      },
      store?.workspaceDir,
    );
    await assertNotGitInternals(workspaceDir, destRel, destAbsolute, files ?? undefined);
    // Neither the archive nor the destination may sit behind a link; each
    // entry's own target is checked under its lock, below.
    if (files) {
      if (await files.linkAlong(zipAbsolute)) throw new PathTraversalError();
      if (destAbsolute !== this.repoRoot(workspaceDir) && (await files.linkAlong(destAbsolute))) throw new PathTraversalError();
    } else {
      await this.assertNotThroughLink(zipAbsolute, workspaceDir);
      if (destAbsolute !== this.repoRoot(workspaceDir)) await this.assertNotThroughLink(destAbsolute, workspaceDir);
    }

    // The archive is READ ONCE, here, and the reader is handed those bytes —
    // it is never given the path to open for itself. Two reasons, and the
    // first is why this is not a `stat` followed by `new AdmZip(path)`:
    //
    //  - The zip reader cannot tell absence from corruption. On a path with
    //    nothing at it `AdmZip` throws "ADM-ZIP: Invalid filename", which would
    //    be dressed up as an unreadable archive (422) and blame the bytes for
    //    a name that never existed. Only the read knows which it was.
    //  - A separate probe answers about a DIFFERENT moment than the open. An
    //    archive deleted in between passed the probe and then failed the open,
    //    and the caller got the 422 the probe existed to prevent. One read is
    //    one moment, so there is no in-between to lose.
    //
    // `AdmZip` from a buffer costs nothing extra: given a path it reads the
    // whole file in anyway.
    let zipBytes: Buffer;
    try {
      if (files && !(await files.lstatOrNull(zipAbsolute))?.isFile()) throw new PathNotFoundError(zipRelativePath);
      zipBytes = files ? await files.readBytes(zipAbsolute) : await fs.readFile(zipAbsolute);
    } catch (err) {
      if (isAbsence(err)) throw new PathNotFoundError(zipRelativePath);
      throw err;
    }

    let zip: AdmZip;
    try {
      zip = new AdmZip(zipBytes);
    } catch (err) {
      throw new UnreadableArchiveError(err instanceof Error ? err.message : String(err));
    }

    // The destination directory is created by the landing, with the first
    // file under it, or by a directory entry. Creating it up front would
    // leave it behind even when every entry is write-blocked.
    const extracted: string[] = [];
    const skipped: UnzipResult['skipped'] = [];
    const writes: { path: string; content: Buffer }[] = [];
    /** The name in the archive of each file handed to the landing, for the report. */
    const entryNameAt = new Map<string, string>();
    /** Files the landing dropped because the lock's gates refused their lock. */
    const refusedAtLock = new Set<string>();
    const directories: { name: string; target: string; absolute: string }[] = [];
    const destination = path.relative(workspaceDir, destAbsolute).replace(/\\/g, '/');

    /**
     * Record that the entry named `name` in the archive will not land, and
     * why — unless the judge says that entry decides the whole archive, which
     * then refuses the extraction before anything is written. `wsPath` is
     * where the entry would have landed, or null when its name gives it none.
     */
    const skip = (name: string, wsPath: string | null, why: unknown): void => {
      const whole = judge.skipped(wsPath, name, why);
      if (whole) throw whole;
      skipped.push({ path: name, reason: why instanceof Error ? why.message : String(why) });
    };

    // The archive's plan is `zip-entry-rules`' (`planZipEntries`), so
    // `apply_file_upload` lands the same archive by the same plan rather than
    // by a second copy of it. A directory entry is created below; a file
    // marked `duplicate` lands like any other, in the same batch.
    for (const step of planZipEntries(zip, destination, ONE_COMMIT_LIMITS)) {
      if (step.kind === 'skip') {
        skip(step.name, step.target, unzipSkipReason(step));
        continue;
      }
      // An entry the judge refuses is skipped, not extracted, so an archive
      // can't be a way around whatever the judge enforces. Every entry is
      // judged before anything is written, so a refused entry leaves nothing
      // behind on disk.
      const allowEntry = async (kind: 'file' | 'dir'): Promise<boolean> => {
        try {
          await judge.entry(step.target, kind);
          return true;
        } catch (err) {
          if (err instanceof ArchiveRefusedError) throw err;
          skip(step.name, step.target, err instanceof Error ? err : 'Refused before it was written');
          return false;
        }
      };

      // What is on disk at and above an entry's target (a link on the way,
      // the git folder) is asked only once the entry's own gates have let it
      // through: a directory entry's here, after the judge; a file's under
      // its lock, in the landing's check below.
      if (step.kind === 'dir') {
        if (!(await allowEntry('dir'))) continue;
        const obstacle = await landingObstacle(workspaceDir, this.kbDirName, step.target, files ?? undefined);
        if (obstacle !== null) {
          skip(step.name, step.target, obstacleRefusal(obstacle));
          continue;
        }
        // The plan's target is the destination plus the entry's own path.
        directories.push({ name: step.name, target: step.target, absolute: path.resolve(destAbsolute, step.target.slice(destination.length + 1)) });
        continue;
      }

      if (!(await allowEntry('file'))) continue;
      writes.push({ path: step.target, content: step.data });
      entryNameAt.set(step.target, step.name);
      extracted.push(step.target);
    }

    // A file the lock's gates refuse is the judge's to answer for: skipped,
    // or the whole extraction refused (the landing then gives back every lock
    // with nothing written).
    const refused = (wsPath: string, err: unknown): void => {
      judge.refusedAtLock(wsPath, err);
      skip(entryNameAt.get(wsPath) ?? wsPath, wsPath, err);
      refusedAtLock.add(wsPath);
    };
    // Each file's landing target, asked with every lock held and after the
    // lock's gates (see the directory entries above): a file that meets a
    // link or the git folder is skipped, or refuses the extraction when the
    // judge says so, and is never written.
    const obstructed = new Set<string>();
    const targetCheck = async (
      pending: readonly { path: string; content: Buffer }[],
    ): Promise<{ path: string; content: Buffer }[]> => {
      const kept: { path: string; content: Buffer }[] = [];
      for (const write of pending) {
        const obstacle = await landingObstacle(workspaceDir, this.kbDirName, write.path, files ?? undefined);
        if (obstacle === null) {
          kept.push(write);
          continue;
        }
        skip(entryNameAt.get(write.path) ?? write.path, write.path, obstacleRefusal(obstacle));
        obstructed.add(write.path);
      }
      return kept;
    };
    // A draft with no checkout holds a folder while a file is in it: an empty
    // folder the archive carries lands as its placeholder, in the same batch.
    // (On a checkout it is made on disk, below.)
    if (files) {
      for (const dir of directories.splice(0)) {
        const target = dir.target.replace(/\/+$/, '');
        if (writes.some((w) => w.path.startsWith(`${target}/`))) continue;
        const placeholder = `${target}/${FOLDER_PLACEHOLDER}`;
        writes.push({ path: placeholder, content: Buffer.alloc(0) });
        entryNameAt.set(placeholder, dir.name);
      }
    }
    let sharingPending: PushNeedsAgentResolutionError | undefined;
    // In the destination folder's turn, which `delete_folder` takes over the
    // same subtree: a folder delete running between the landing creating the
    // destination and its commit would remove the folder the files are
    // landing in (see `apply_file_upload`, which lands the same way).
    await this.withFolderTurn(workspaceId, destRel, async () => {
      if (writes.length > 0) {
        try {
          await landing.writeFiles(
            writes,
            `Extract ${zipRelativePath} (${writes.length} file${writes.length === 1 ? '' : 's'})`,
            [],
            targetCheck,
            refused,
          );
        } catch (err) {
          if (err instanceof PathHeldError) throw extractionHeldRefusal(err);
          if (!(err instanceof PushNeedsAgentResolutionError)) throw err;
          // Committed; only the push needs help. The rest of the extraction
          // happens as it would have, and the caller is told after.
          sharingPending = err;
        }
      }
      // Past the commit nothing may throw: the files have landed, and the
      // caller is owed the answer, the sync and the tree event. A directory
      // entry that cannot be created (a file already sits at its path) is a
      // skipped entry, reported without a server path.
      for (const dir of directories) {
        try {
          await fs.mkdir(dir.absolute, { recursive: true });
        } catch (err) {
          const code = (err as { code?: unknown }).code;
          if (code !== 'EEXIST' && code !== 'ENOTDIR') log.warn(`could not create a folder an archive carries:`, { err });
          skipped.push({
            path: dir.name,
            reason: code === 'EEXIST' || code === 'ENOTDIR' ? 'A file is already at this path, so the folder was not created' : 'The folder could not be created',
          });
        }
      }
    });
    const landed = extracted.filter((p) => !refusedAtLock.has(p) && !obstructed.has(p));
    if (sharingPending) throw sharingPending;

    return {
      destination: destination || '.',
      extracted: landed,
      skipped,
    };
  }

  async getWorkspacePath(workspaceId: string): Promise<string> {
    return this.resolveWorkspaceDir(workspaceId);
  }

  /**
   * True when `workspaceId` already has a bootstrapped clone — either in the
   * in-process cache or persisted on disk — WITHOUT triggering the lazy
   * bootstrap that `resolveWorkspaceDir` does. Lets best-effort callers
   * (e.g. chat-upload staging) refuse to clone an arbitrary branch supplied
   * in a request body. Per-branch access itself is open by design, so this is
   * an IO guard, not an ownership check.
   */
  async hasBootstrappedWorkspace(workspaceId: string): Promise<boolean> {
    if (!workspaceId) return false;
    let branch: string;
    try {
      branch = branchForWorkspaceId(workspaceId);
    } catch {
      return false;
    }
    const inDatabase = this.databaseSpaceThere(branch);
    if (inDatabase !== null) return inDatabase;
    if (this.branchDirs.has(branch)) return true;
    let workspaceDir: string;
    try {
      workspaceDir = this.workspaceDirWithinRoot(workspaceId);
    } catch {
      return false;
    }
    return this.hasWorkingCopy(path.join(workspaceDir, this.kbDirName)).catch(() => false);
  }

  /**
   * See `IWorkspaceService.workingCopyOf`. Absent means ENOENT or ENOTDIR
   * (a file where one of the folders on the way should be); EACCES, EIO
   * and the like throw. A workspace this server holds the branch folder of is
   * answered live from that record, with no read of the disk. The folder asked about is the checkout's own
   * (`<workspace>/<knowledge base>`), not the workspace's: a draft worked on
   * with no checkout keeps a workspace folder for its staged files, and has
   * no working copy all the same.
   */
  async workingCopyOf(workspaceId: string): Promise<'live' | 'gone'> {
    if (!workspaceId) throw new Error('Invalid workspace ID');
    const workspaceDir = this.workspaceDirWithinRoot(workspaceId);
    const inDatabase = this.databaseSpaceThere(branchForWorkspaceId(workspaceId));
    if (inDatabase !== null) return inDatabase ? 'live' : 'gone';
    if (this.branchDirs.has(branchForWorkspaceId(workspaceId))) return 'live';
    const checkout = this.repoRoot(workspaceDir);
    const there = await fs.stat(checkout).then(
      () => true,
      (err: unknown) => {
        if (isAbsence(err)) return false;
        throw err;
      },
    );
    if (!there) return 'gone';
    if (!(await this.hasWorkingCopy(checkout))) {
      throw new Error(`Workspace "${workspaceId}" has a checkout folder that is not a working copy.`);
    }
    return 'live';
  }

  /**
   * True when the branch of `workspaceId` can be worked on here with no
   * checkout made for the asking: it has one ({@link hasBootstrappedWorkspace}),
   * or it is a branch of the remote read from the repository with none
   * (`readCheckoutlessFromStore`). What a caller handed a workspace id in a
   * request asks before it stages a file beside the branch or lists what is on
   * it. An id that names no branch answers false, and no checkout is made to
   * find that out. False too when the repository cannot say (a fetch that
   * failed): the caller refuses, and the next ask is a new one.
   *
   * Either spelling of the id is the same branch (a route's decoded
   * `alice/feature`, a tool's `alice%2Ffeature`). The shared repository is
   * asked as every read of a draft asks it: fetched within the usual window,
   * and made by that fetch on a server that has not made it yet. That is the
   * one repository of all branches, not something of the branch asked about.
   */
  async holdsBranch(workspaceId: string): Promise<boolean> {
    let id: string;
    try {
      id = canonicalWorkspaceId(workspaceId);
    } catch {
      return false;
    }
    if (!id) return false;
    if (await this.hasBootstrappedWorkspace(id)) return true;
    if (!this.storeObjects) return false;
    try {
      return (await this.storeViewOf(id)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Remove on-disk workspace dirs whose branches aren't in `knownBranches`.
   * Handles two drift sources:
   *   - Branch deleted on origin while the backend was offline (no live
   *     `deleteBranch` call ran, so the clone wasn't cleaned up).
   *   - Local-only experimentation (a branch that never made it to origin).
   *
   * `knownBranches` is the set of branch names the caller considers
   * authoritative — typically the union of local + remote branches from
   * a recent `git for-each-ref` against one of the live clones.
   *
   * Best-effort: removal failures are logged and swallowed so one stuck
   * directory doesn't poison the whole sweep. Returns the set of removed
   * workspace ids so callers can log / report cleanup activity.
   */
  async sweepOrphanedWorkspaces(
    knownBranches: Iterable<string>,
  ): Promise<{ removed: string[] }> {
    const validIds = new Set<string>();
    // The repositories the caller's list is about: the first one, as it
    // always was, and any other it names a branch of. A caller that listed
    // one repository's branches said nothing about the others' working
    // copies, and they are left where they are.
    const listed = new Set<string>([PRIMARY_REPOSITORY_KEY]);
    for (const b of knownBranches) {
      validIds.add(workspaceIdForBranch(b));
      listed.add(repositoryKeyOfBranch(b));
    }

    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
    } catch {
      return { removed: [] };
    }

    const removed: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (validIds.has(entry.name)) continue;
      if (!listed.has(repositoryKeyOfWorkspaceId(entry.name))) continue;
      // Skip dirs that don't look like an encoded workspace id — third-
      // party tooling sometimes drops scratch dirs alongside ours.
      try {
        decodeURIComponent(entry.name);
      } catch {
        continue;
      }
      const dir = path.join(this.workspacesRoot, entry.name);
      try {
        await fs.rm(dir, { recursive: true, force: true });
        // Here and on every other server-worker, as for a deleted workspace.
        this.forgetClone(entry.name);
        removed.push(entry.name);
      } catch (err) {
        log.warn(`sweep failed for ${entry.name}:`, { err });
      }
    }
    // A repository is not under the root, so the sweep never touched it.
    // What it forgets is the worktrees whose folders went, and their
    // branches' local refs, as removing a clone took its branch with it.
    // Each repository forgets its own.
    for (const repository of this.repositories.all()) {
      const gone = removed.map((id) => branchForWorkspaceId(id)).filter((branch) => repositoryKeyOfBranch(branch) === repository.key);
      if (gone.length === 0) continue;
      await repository
        .forgetWorktrees(gone)
        .catch((err: unknown) => log.warn('could not prune the swept worktrees from the repository:', { err }));
    }
    return { removed };
  }

  /**
   * Resolve a workspace id to its on-disk directory. `workspaceId` is
   * `encodeURIComponent(branch)` — the decoded branch is the in-memory
   * cache key, the encoded form is the disk directory name.
   *
   * Resolution order:
   *   1. In-process cache (`branchDirs`) — bootstrap completed earlier this
   *      run, or a prior `resolveWorkspaceDir` populated it from disk.
   *   2. On-disk lookup — the directory may persist across container
   *      restarts; if `<id>/<kbDirName>/.git` is there, register and return.
   *   3. **Lazy bootstrap** — clone the branch on demand via
   *      `getOrCreateForBranch`. Without this, any frontend route that
   *      hits `/api/workspace/:id/workflow/...` for a branch the user
   *      hasn't explicitly bootstrapped via `GET /api/workspace?branch=…`
   *      would 500 with "Invalid workspace ID" (real symptom in dev:
   *      `listBranches` / `branch-status` failing right after container
   *      start because the frontend's parallel calls race the initial
   *      bootstrap). Bootstrap is single-flight so concurrent racers
   *      share one clone. A bogus branch name surfaces the underlying
   *      `BranchNameError` / clone failure verbatim — much more useful
   *      than the old generic "Invalid workspace ID".
   *
   * Cold-cache cost: a mid-request clone is multi-second. Subsequent
   * requests use the cache. Acceptable since it only happens once per
   * branch per container lifetime.
   */
  /**
   * Resolve `<workspacesRoot>/<workspaceId>` and assert it stays under the
   * root. `workspaceId` is expected to be `encodeURIComponent(branch)`, but a
   * malformed caller value (e.g. `..`) could otherwise escape the root before
   * the `.git` probe runs.
   */
  private workspaceDirWithinRoot(workspaceId: string): string {
    const root = path.resolve(this.workspacesRoot);
    const dir = path.resolve(root, workspaceId);
    if (dir !== root && !dir.startsWith(root + path.sep)) {
      throw new Error(`Invalid workspace ID "${workspaceId}": path escapes the workspaces root.`);
    }
    return dir;
  }

  private async resolveWorkspaceDir(workspaceId: string): Promise<string> {
    if (!workspaceId) throw new Error('Invalid workspace ID');
    const branch = branchForWorkspaceId(workspaceId);
    if (databaseSpaceIdOf(branch) !== null) return (await this.openDatabaseSpace(branch)).absolutePath;
    // Asked of a draft, this is a fault in the caller: a draft is read through
    // `readOnlyFilesystemFromStore` and written through `storeWritePlaceOf`.
    if (this.isDraft(branch)) throw new Error(`"${gitBranchOf(branch)}" is a draft: it has no working copy on disk`);
    if (this.branchDirs.has(branch)) {
      return this.branchDirs.get(branch)!;
    }
    // Wait for any in-flight bootstrap before trusting the on-disk check.
    // `git clone` creates `.git` early in a multi-second clone, before the
    // working tree files (roles.yaml, etc.) are checked out — so a naive
    // fs.access(.git) on a mid-clone dir returns "ready" and the caller's
    // next readFile faceplants with ENOENT and a 500. Mirrors the
    // single-flight wait inside `getOrCreateForBranch`.
    await this.awaitBootstrapOrEvict(branch).catch(() => undefined);
    if (this.branchDirs.has(branch)) {
      return this.branchDirs.get(branch)!;
    }
    const workspaceDir = this.workspaceDirWithinRoot(workspaceId);
    // A worktree whose link to the repository is broken falls through too:
    // the bootstrap recreates it.
    if (await this.hasWorkingCopy(path.join(workspaceDir, this.kbDirName)).catch(() => false)) {
      this.registerBranchDir(branch, workspaceDir);
      return workspaceDir;
    }
    try {
      await this.getOrCreateForBranch(branch);
      const dir = this.branchDirs.get(branch);
      if (dir) return dir;
      // Bootstrap reported success but didn't register — defensive fallback.
      return workspaceDir;
    } catch (err) {
      // Domain errors pass through intact: they carry the status the routes
      // map (BranchNameError → 400), which is how a malformed or bogus
      // workspace id stays a client error instead of the wrap below erasing
      // the type and surfacing as a 500. A malformed id (bad percent-escape)
      // decodes to itself, and `%` never passes the branch-name rules, so it
      // lands here as a BranchNameError like any other invalid name.
      if (err instanceof VersionControlDomainError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid workspace ID "${workspaceId}": ${reason}`);
    }
  }

  /**
   * The tree of the folder at `root`, with paths relative to `workspaceRoot`.
   * `ignore` are the `.bevelignore` rules in force above `root` (none for a
   * walk from the workspace's top).
   */
  private async buildFileTree(
    root: string,
    workspaceRoot: string,
    readFilter?: ReadTreeFilter,
    ignore?: IgnoreRules,
    disk: ITreeWalker = this.disk,
  ): Promise<FileTreeEntry> {
    /** A folder while the tree is built: whether the caller may read it decides, once its subtree is known, whether it stays. */
    interface DirNode {
      name: string;
      relativePath: string;
      readable: boolean;
      children: (FileTreeEntry | DirNode)[];
      /**
       * Files directly in it the caller's read rules kept out — counted, never
       * named. Only an entry the filter judged unreadable counts:
       * `.bevelignore`d and `.git` entries never reach it. Folders dropped
       * below it are added in `finish`.
       */
      withheld: number;
    }
    const relOf = (abs: string) => path.relative(workspaceRoot, abs).replace(/\\/g, '/');
    const top: DirNode = { name: path.basename(root), relativePath: relOf(root) || '.', readable: true, children: [], withheld: 0 };
    const nodes = new Map<string, DirNode>([['', top]]);
    const walk: TreeWalkOptions = { ...explorerWalk(), ...(ignore ? { ignore } : {}) };
    let workingSince = performance.now();

    await disk.walk(root, walk, [
      {
        async onDir(rel, entries) {
          // A tree read in one go is walked with nothing to wait for: let the
          // worker's other requests in every so often, or a large tree holds them all up.
          if (performance.now() - workingSince > TREE_TURN_MS) {
            await new Promise((next) => setImmediate(next));
            workingSince = performance.now();
          }
          const node = nodes.get(rel)!;
          const abs = path.join(root, rel);
          const rels = entries.map((e) => relOf(path.join(abs, e.name)));
          // Read-permission filter: ONE batched check per directory. Drops files the
          // caller can't read. A directory is kept when the caller can read it — a
          // readable directory left empty after filtering stays visible, the folder
          // itself is readable — OR when something readable survives beneath it: a
          // grant below (a linked skill's folder opened to a plugin's readers, a
          // sub-folder shared on its own) makes the folders above it the way there,
          // shown as containers whose own contents stay filtered. So an unreadable
          // directory is walked, not skipped, and dropped only when the walk finds
          // nothing (see `finish`). Fail-closed: anything not explicitly readable is
          // dropped. No filter → identical to the pre-feature tree (regression-safe).
          const verdict = readFilter && entries.length > 0 ? await readFilter(rels) : null;
          const readable = (rel: string) => verdict === null || verdict.get(rel) === true;
          entries.forEach((entry, i) => {
            const entryRel = rels[i]!;
            if (entry.isDirectory()) {
              const child: DirNode = {
                name: entry.name,
                relativePath: entryRel,
                readable: readable(entryRel),
                children: [],
                withheld: 0,
              };
              nodes.set(rel ? `${rel}/${entry.name}` : entry.name, child);
              node.children.push(child);
            } else if (readable(entryRel)) {
              node.children.push({ name: entry.name, relativePath: entryRel, type: 'file' });
            } else {
              node.withheld++;
            }
          });
        },
      },
    ]);

    /**
     * Bottom-up: drop a folder the caller may not read once nothing readable
     * turned up beneath it; sort each level. Each folder that stays carries
     * how many entries were withheld anywhere under it (a dropped folder
     * counts as one, its own subtree's count included), so a tree drawn from
     * ONE folder — the Library's, a delete's — can tell "empty" from "kept
     * from you" for that folder rather than for the listing. Only when
     * something was withheld, so an unfiltered — or all-readable — listing
     * stays exactly the tree it always was.
     */
    const finish = (node: DirNode): FileTreeEntry => {
      const children: FileTreeEntry[] = [];
      let withheld = node.withheld;
      for (const child of node.children) {
        if ('type' in child) {
          children.push(child);
          continue;
        }
        const sub = finish(child);
        withheld += sub.withheld ?? 0;
        if (child.readable || (sub.children?.length ?? 0) > 0) children.push(sub);
        else withheld++;
      }
      children.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      const entry: FileTreeEntry = { name: node.name, relativePath: node.relativePath, type: 'directory', children };
      return withheld > 0 ? { ...entry, withheld } : entry;
    };
    return finish(top);
  }
}

/**
 * The `.bevelignore` rules in force ABOVE the folder `inRepo` (repository-
 * relative, `''` for the root) — every ancestor's from its space's root
 * down, not the folder's own, which a walk from the folder layers itself —
 * or null when one of those rules hides the folder or an ancestor, as the
 * explorer's walk would never enter it. Ignore rules start at a space's
 * root: a `.bevelignore` in no space (`inSpace`) is not read.
 */
async function ignoreRulesAbove(
  repoRoot: string,
  inRepo: string,
  inSpace: (repositoryPath: string) => boolean,
  read?: (file: string) => Promise<string>,
): Promise<IgnoreRules | null> {
  let rules: IgnoreRules = read ? BevelIgnoreStack.empty(read) : BevelIgnoreStack.empty();
  let dir = repoRoot;
  let rel = '';
  for (const segment of inRepo.split('/').filter(Boolean)) {
    if (inSpace(rel === '' ? IGNORE_FILENAME : `${rel}/${IGNORE_FILENAME}`)) rules = await rules.extendedWith(dir);
    rel = rel === '' ? segment : `${rel}/${segment}`;
    dir = path.join(dir, segment);
    if (rules.isIgnored(dir, true)) return null;
  }
  return rules;
}

/**
 * The explorer's walk of a workspace: no git internals (never user content,
 * and listing it would blow up the tree), no `.gitkeep` (the empty-folder
 * placeholder, not worth showing), `.bevelignore` honoured on the way down —
 * and a folder that cannot be listed is the request's error, not a tree with
 * a silent gap. A folder download and the whole-KB read walk the same way,
 * so they carry exactly what the explorer shows.
 */
function explorerWalk(): TreeWalkOptions {
  return {
    // Any spelling of the git folder (`.GIT`, `.git.`) — the same rule the path
    // guards apply, so a download or listing never carries what they refuse —
    // and the empty-folder placeholder, which is never content.
    skip: (e) => hasGitInternalsSegment(e.name) || (isFolderPlaceholder(e.name) && e.isFile()),
    ignore: true,
    unreadable: 'throw',
  };
}
