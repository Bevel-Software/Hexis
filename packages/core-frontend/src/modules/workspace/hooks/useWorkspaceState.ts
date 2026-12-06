import { useState, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import {
  DEFAULT_BRANCH,
  currentBranchModel,
  isProtectedBranch,
  pathUnderRoot,
  type FileTreeEntry,
} from '@bevel-software/platform-shared';
import { useEventBus, canonicalizeWorkspaceId } from '../../version-control';
import { AuthContext } from '../../auth';
import { fetchFileAccess } from '../../access';
import {
  ensureKnowledgeSuggestionWorkspace,
  ensureKnowledgeChangeRequest,
  type KnowledgeSuggestionTarget,
} from '../../change-requests';
import { PR_STALE_EVENT, SUGGESTIONS_OPTIMISTIC_EVENT } from '../../../core/events';
import type {
  DeleteEntryResult,
  HydrateResult,
  OpenTab,
  PendingEntry,
  UploadError,
  UploadInput,
  UploadNotice,
  UploadTarget,
  WorkspaceContextValue,
} from '../state/workspace.context';
import { KNOWLEDGE_UPLOAD_TARGET } from '../state/workspace.context';
import {
  getOrCreateWorkspace,
  listFiles,
  readFile,
  writeFile,
  createDirectory as createDirectoryApi,
  uploadFile,
  flushBatch,
  deleteFile as deleteFileApi,
  moveEntry as moveEntryApi,
  deleteWorkspace as deleteWorkspaceApi,
  unzipFile as unzipFileApi,
  WorkspaceApiError,
} from '../services/workspace.api';
import { contentChanged } from '../utils/diff';
import { threeWayMerge } from '../utils/three-way-merge';
import { isUploadNoise, walkEntries, type DroppedItem } from '../utils/readDroppedEntries';
import { tabsKey, type PersistedTabState } from '../utils/tab-persistence';
import { traceFiles } from '../utils/file-trace';
import { displayFileName } from '../utils/display-file-name';
import { useConfirm } from '../../../shared/components';
import { mergedRunner } from './mergedRunner';

const PERSIST_DEBOUNCE_MS = 200;
// Bounded concurrency cap for upload requests. The server serializes git
// commits per workspace anyway, but network bytes can pipeline — 4 strikes a
// balance: responsive without monopolizing the browser's HTTP/1.1 connection
// budget or stressing the lock service.
const UPLOAD_CONCURRENCY = 4;
// How long a tree refresh trusts a read that found an open tab's file,
// missing from the tree, still there — see `treeAbsentCheckedAtRef`.
const TREE_ABSENT_RECHECK_MS = 30_000;
// How long a path this session deleted still counts as its own delete — see
// `isOwnDelete`: the change events a delete causes can trail its answer.
const OWN_DELETE_WINDOW_MS = 60_000;
const UNSAVED_TAB_WARNING = (filename: string) =>
  `You have unsaved changes in ${filename}. Close anyway?`;
const UNSAVED_TABS_BULK_WARNING = (filenames: string[]) =>
  `You have unsaved changes in:\n  - ${filenames.join('\n  - ')}\nClose anyway?`;

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * Which branch a workspace IS, read off the workspace itself rather than off
 * whatever we happened to ask for. `WorkspaceInfo.id` is
 * `encodeURIComponent(branch)` and documents the decode as the supported way
 * to recover the branch without a round-trip — so the answer travels with the
 * id, and the pair can never come apart mid-switch. `requested` is only the
 * fallback for a malformed id.
 */
/** A file in one workspace: the same path on another branch is another file. */
function existenceKey(workspaceId: string, path: string): string {
  return `${workspaceId}\u0000${path}`;
}

/**
 * Which write of ours a read of the file is sent after (`rereadAfterWrite`):
 * a save, or a Reject writing the baseline back over the agent's version,
 * that landed; either one the server refused, which wrote nothing; or a
 * Reject whose answer never came (`unanswered-reject`), which may have
 * landed. A Reject that landed, when the read finds the file still there,
 * ends the agent preview a deleted notice kept; a save, or a refused write,
 * leaves it. After an unanswered Reject, the read decides by what the disk
 * holds: the agent's version still there stays on review, as after a
 * refused one; anything else is what a landed Reject leaves.
 */
type OwnWrite = 'save' | 'reject' | 'refused' | 'unanswered-reject';

/**
 * How a write of ours settled: the server took it (`landed`); the server
 * answered that it would not (`refused`, a 4xx: nothing was written); or no
 * answer says either (`unanswered`: a dropped connection, a timeout, a 5xx),
 * so the write may have landed, and only a read after it can say.
 */
type WriteOutcome = 'landed' | 'refused' | 'unanswered';

/** The outcome of a write whose request threw `err`. */
function failedWriteOutcome(err: unknown): Exclude<WriteOutcome, 'landed'> {
  return err instanceof WorkspaceApiError && err.status >= 400 && err.status < 500 ? 'refused' : 'unanswered';
}

/** What an opening read answers (`readToOpen`): the bytes, and the read's number, send time and place in `orderRef`. */
interface OpeningRead {
  content: string;
  seq: number;
  issuedAt: number;
  sentOrder: number;
}

/**
 * What the existence reads in flight for a file answered: the number of the
 * newest that found it gone, and the newest that found it, with its bytes.
 */
interface ExistenceAnswer {
  goneAt: number | null;
  found: { seq: number; bytes: string } | null;
}

/**
 * A tab whose edits a commit pulled from the git host replaced: it shows the
 * pulled bytes, clean, and says whether the edits were discarded (or held by
 * the pull already: no banner, or the one already showing). The editor
 * reloads its buffer.
 */
function takePulledOverEdits(tab: OpenTab, pulled: string, changedOnBranch: OpenTab['changedOnBranch']): OpenTab {
  return {
    ...tab,
    content: pulled,
    savedContent: pulled,
    isDirty: false,
    changedOnBranch,
    remoteRevision: (tab.remoteRevision ?? 0) + 1,
  };
}

/**
 * What a save that landed (or gave its edits up to a pull) left for the save
 * queued behind it. Two values, never one: `onDisk` is what the disk holds
 * now, which the next write expects (`ifMatch`); `editBase` is what the
 * next save's text was edited from, which its edits are measured against.
 * They differ once a save merged onto a pulled commit: the disk holds the
 * merge, but the editor's next text grew from the text that save was given,
 * without the pull. Taking the disk bytes as the edit base made those edits
 * look based on the pull, and the next save wrote them over it.
 */
interface SaveLeft {
  onDisk: string;
  editBase: string;
}

/** The newer of two optional answers, by read number. */
function newestOf<T>(a: T | null, b: T | null, seqOf: (x: T) => number): T | null {
  if (a === null) return b;
  if (b === null) return a;
  return seqOf(a) >= seqOf(b) ? a : b;
}

function workspaceBranchOf(workspaceId: string, requested: string | undefined): string {
  try {
    return decodeURIComponent(workspaceId);
  } catch {
    return requested ?? DEFAULT_BRANCH;
  }
}

/**
 * Return a copy of the tree with the entry at `targetPath` (and any
 * descendants beneath it) removed. Used by `deleteEntry`'s optimistic
 * removal: the folder vanishes from the explorer immediately while the
 * server churns through N per-file commits + push.
 *
 * Tree paths are globally unique, so the recursion finds at most one
 * match — but always-recurse keeps the helper trivially correct and
 * the trees here are small (hundreds of entries, not millions).
 */
function pruneTreeAt(
  tree: FileTreeEntry | null,
  targetPath: string,
): FileTreeEntry | null {
  if (!tree) return null;
  if (!tree.children) return tree;
  return {
    ...tree,
    children: tree.children
      .filter((c) => c.relativePath !== targetPath)
      .map((c) => pruneTreeAt(c, targetPath) as FileTreeEntry),
  };
}

// Flatten a FileTreeEntry into the set of paths it covers. Used to reconcile
// the optimistic pending-upload overlay against the freshly-fetched server
// tree after a folder drop — entries whose paths now exist on the server are
// dropped from the overlay (the real entry takes over rendering).
function collectPaths(root: FileTreeEntry): Set<string> {
  const out = new Set<string>();
  const visit = (node: FileTreeEntry) => {
    if (node.relativePath && node.relativePath !== '.') {
      out.add(node.relativePath);
    }
    if (node.children) {
      for (const child of node.children) visit(child);
    }
  };
  visit(root);
  return out;
}

/** The last segment of a workspace path — what the user calls the file. */
function fileNameOf(path: string): string {
  const name = path.split('/').filter(Boolean).pop();
  return name ?? path;
}

/**
 * The upload's target is a folder the caller cannot read. Raised by the
 * suggestion routing so the drop is refused up front, in the server's own
 * words, instead of being carried to the suggestions branch where the same
 * read-before-write gate would refuse every file one by one.
 */
class UnreadableUploadTargetError extends Error {
  readonly folder: string;
  constructor(folder: string) {
    super(
      `You don't have read access to "${folder}"; only what you can read can be created, changed or removed.`,
    );
    this.name = 'UnreadableUploadTargetError';
    this.folder = folder;
  }
}

/**
 * What the progress notice calls this drop: one file by name, several by
 * count, and the folder it is going into. Read off the INPUT rather than the
 * walk, because the walk has not started yet — saying something on the first
 * tick is the whole point.
 */
function describeUpload(input: UploadInput, targetDirectory: string): string {
  const what = describeUploaded(input);
  const where = targetDirectory ? fileNameOf(targetDirectory) : null;
  return where ? `${what} to ${where}` : what;
}

/** The dropped things alone — one by name, several by count — for a banner that names them. */
function describeUploaded(input: UploadInput): string {
  if (input.kind === 'files') {
    return input.files.length === 1 ? input.files[0]!.name : `${input.files.length} files`;
  }
  if (input.kind === 'paths') {
    return input.items.length === 1
      ? fileNameOf(input.items[0]!.relativePath)
      : `${input.items.length} files`;
  }
  return input.entries.length === 1
    ? input.entries[0]!.name || 'the dropped item'
    : `${input.entries.length} items`;
}

const EMPTY_ERRORS: ReadonlyMap<UploadTarget, UploadError> = new Map();
const EMPTY_NOTICES: ReadonlyMap<UploadTarget, UploadNotice> = new Map();

/**
 * Set or remove one tree's upload banner, leaving every other tree's alone.
 * Returns the map unchanged when there was nothing to remove, so a dispatch
 * into a tree with no banner doesn't re-render the ones that have.
 */
function withBanner<V>(
  current: ReadonlyMap<UploadTarget, V>,
  target: UploadTarget,
  value: V | null,
): ReadonlyMap<UploadTarget, V> {
  if (value === null && !current.has(target)) return current;
  const next = new Map(current);
  if (value === null) next.delete(target);
  else next.set(target, value);
  return next;
}

interface UseWorkspaceStateReturn extends WorkspaceContextValue {
  setPersistenceBranch: (branch: string | null) => void;
  deleteWorkspace: () => Promise<void>;
}

export function useWorkspaceState(): UseWorkspaceStateReturn {
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  /**
   * The branch the CURRENT `workspaceId` actually is (see
   * {@link workspaceBranchOf}). Not the same thing as `persistenceBranch`,
   * which is the branch we've asked for and may still be bootstrapping. Every
   * key that has to say "these tabs came from that branch" is built from this
   * one, paired with the `workspaceId` of the same render, so a switch can
   * never write one branch's tabs under another branch's name.
   */
  const [workspaceBranch, setWorkspaceBranch] = useState<string | null>(null);
  const [bootstrapError, setBootstrapError] = useState<
    { branch: string; status: number; message: string } | null
  >(null);
  // Bumped by `retryBootstrap`. A dependency of the bootstrap effect, so a
  // retry re-runs it for the SAME persistenceBranch (which a plain state set
  // would not, the value being unchanged).
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [kbDirName, setKbDirName] = useState<string | null>(null);
  const [fileTree, setFileTree] = useState<FileTreeEntry | null>(null);
  const [openTabs, setOpenTabs] = useState<OpenTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  // Upload banners are per-TREE, not per-workspace: the Library sidebar shows
  // two upload targets at once, and with a single slot each the second drop's
  // notice replaced the first's — and the first upload to settle cleared the
  // second's. Either way one of the two drops went silent, which is the whole
  // failure this module exists to prevent. See `withBanner`.
  const [uploadErrors, setUploadErrors] = useState<ReadonlyMap<UploadTarget, UploadError>>(EMPTY_ERRORS);
  const [uploadNotices, setUploadNotices] = useState<ReadonlyMap<UploadTarget, UploadNotice>>(EMPTY_NOTICES);
  const [isUploading, setIsUploading] = useState(false);
  // Who is signed in — the suggestion-routed upload needs an author for the
  // branch name and the change request. Read nullable (not `useAuth`, which
  // throws) so the hook keeps working in harnesses with no auth provider;
  // no user simply means no suggestion routing.
  const authUser = useContext(AuthContext)?.user ?? null;
  const [fsRevision, setFsRevision] = useState(0);
  const [persistenceBranch, setPersistenceBranchState] = useState<string | null>(null);

  const bumpFs = useCallback(() => setFsRevision((n) => n + 1), []);

  // Monotonic token so a slow `addTab` whose response arrives after a newer add
  // doesn't clobber the newer state.
  const addRequestIdRef = useRef(0);
  // A SECOND token, for hydrations only. "Which file should be active" and
  // "which restore owns the tab strip" are different questions, and sharing one
  // counter conflated them: an ordinary `addTab` starting mid-hydration made
  // the hydration look superseded, so it dropped the branch's whole restored
  // tab list on the floor AND left `hydratedKeyRef` unset, which silently
  // disables persistence for that branch until the next switch. Only a NEWER
  // hydration (or the workspace moving) may retire a hydration's claim on the
  // strip; a newer open only outranks it for activation.
  const hydrateRequestIdRef = useRef(0);
  // Tracks the (workspaceId, persistenceBranch) key we've successfully hydrated
  // for. Auto-persist effect won't write until hydrate has run for the current
  // key — avoids overwriting localStorage with `[]` before the restore lands.
  const hydratedKeyRef = useRef<string | null>(null);
  // Refs for stale-closure-safe reads inside callbacks.
  const openTabsRef = useRef<OpenTab[]>(openTabs);
  const activeTabPathRef = useRef<string | null>(activeTabPath);
  const fileTreeRef = useRef<FileTreeEntry | null>(fileTree);
  /**
   * Paths the user has optimistically removed but the server is still
   * processing. Mid-delete `file-changed` events (one per per-file commit)
   * trigger `refreshFileTree`, which fetches the partial server state —
   * the folder is still mostly there until the last file lands. Without
   * this reconciliation, the explorer would show the folder vanish, then
   * reappear with N-k files, then drain slowly, then vanish again. We
   * prune any in-flight paths out of every refresh response so the
   * optimistic state stays stable until the delete finishes.
   */
  const pendingDeletePathsRef = useRef<Set<string>>(new Set());
  /**
   * Paths this session deleted, with when the server confirmed it — see
   * `isOwnDelete`. Kept OWN_DELETE_WINDOW_MS, long enough for the change
   * events the delete caused to arrive after the request answered.
   */
  const ownDeletesRef = useRef<Map<string, number>>(new Map());
  /**
   * Paths found back after a delete of ours, with when the read that found
   * them was sent (`forgetOwnDelete`). Per path: restoring Dir/b ends the
   * marker of a deleted Dir for Dir/b alone, never for the rest of Dir.
   */
  const ownRestoresRef = useRef<Map<string, number>>(new Map());
  /**
   * Where each delete of ours was confirmed in `orderRef`'s sequence, per
   * workspace, for the whole session: what `isOvertakenByOwnDelete` judges an
   * opening read or a waiting write against. Kept apart from the markers,
   * which a read of a restored path ends — a read sent before the delete
   * found the old file whatever was restored since. Not cleared on a
   * workspace switch: a save or Reject still waiting on branch A's read when
   * the person moved to B writes to A, and A's deletes must still refuse it.
   */
  const deleteConfirmedOrderRef = useRef<Map<string, Map<string, number>>>(new Map());
  /**
   * Our deletes still in flight, per workspace. `pendingDeletePathsRef` holds
   * the same paths for the tree on screen and goes with a workspace switch;
   * this one stays until each delete answers, so a write still waiting on the
   * workspace just left is refused while its delete runs (`awaitStillOnBranch`).
   */
  const deletesInFlightRef = useRef<Map<string, Set<string>>>(new Map());
  /**
   * One counter for a delete's confirmation and an opening read's send, so
   * which came first never ties, as two clock readings in one millisecond do.
   */
  const orderRef = useRef(0);
  /**
   * Saves of one file still on their way, by workspace and path
   * (`existenceKey`), each settling to what it left (`SaveLeft`). A save runs
   * after the one before it and expects on disk what that one left there
   * (`saveFile`): two saves sent together would each expect the bytes from
   * before both, and the second would be refused.
   */
  const savesInFlightRef = useRef<Map<string, Promise<SaveLeft>>>(new Map());
  /**
   * Writes of ours on their way, by workspace and path (`existenceKey`): a
   * save's or a Reject's, from `beginWrite` to `endWrite`. While a path has
   * one, no tracked read of it lands (`holdIfUnordered`).
   */
  const writesInFlightRef = useRef<Map<string, number>>(new Map());
  /**
   * By workspace and path, the number (`beginWrite`) of the latest write of
   * ours sent, and which write last settled, as the read after it takes it
   * (`OwnWrite`: a refused one is `refused`, whatever it was; an unanswered
   * Reject is `unanswered-reject`, an unanswered save `save`).
   */
  const lastWriteSentRef = useRef<Map<string, number>>(new Map());
  const lastWriteSettledRef = useRef<Map<string, OwnWrite>>(new Map());
  /**
   * Opening reads waiting for the last write of ours on a path to settle, by
   * workspace and path (`readToOpen`); released by `endWrite`.
   */
  const writesSettledWaitersRef = useRef<Map<string, Array<() => void>>>(new Map());
  /**
   * By workspace and path, the read number up to which no tracked read
   * lands (`holdIfUnordered`): one answered while a write of ours was on its
   * way, or answered after one that was on its way at any moment since the
   * read was sent, landed or refused. The file is read again after the
   * write (`endWrite`, `rereadAfterWrite`), and that read, sent after, says
   * what the disk holds. `heldWhileWritingRef` holds the paths whose re-read
   * is due when the last write settles.
   */
  const heldUpToRef = useRef<Map<string, number>>(new Map());
  const heldWhileWritingRef = useRef<Set<string>>(new Set());
  /**
   * The place in `orderRef` of the latest save asked for, by workspace and
   * path, while it is on its way. A save that lands, or is refused, while a
   * later one is queued finds the tab's text is that later save's: Done
   * marked the tab clean with it, and the queued save writes it. Replacing
   * it with what this save wrote showed older text, and an Edit then typed on
   * that text, which the queued save's landing took for edits removing its
   * own.
   */
  const lastSaveAskedRef = useRef<Map<string, number>>(new Map());
  /**
   * Open tabs whose file someone else deleted (`OpenTab.deletedBy`), as a
   * ref so `saveFile` can refuse a write-back synchronously — the state that
   * marks the tab lands a render after the editor's unmount cleanup reads it.
   * A path leaves the set when its tab closes or the file is read again.
   */
  const deletedPathsRef = useRef<Set<string>>(new Set());
  /**
   * Reads in flight that decide whether an open tab's file still exists (a
   * `file-changed` refetch, a tree refresh's check), by workspace and path
   * (`existenceKey`), each settling
   * to an `ExistenceAnswer`: the number of the latest read that found the
   * file gone (a 404), and the bytes the latest read that found it read.
   * The tab is marked deleted only when
   * the read settles; `saveFile` waits on it first, so an editor unmounting
   * meanwhile (a tab switch, the tab closing) cannot write the file back in
   * the window between the delete and the read that learns of it.
   */
  const existenceChecksRef = useRef<Map<string, Promise<ExistenceAnswer>>>(new Map());
  /**
   * When a tree refresh last read an open tab's file, missing from the tree,
   * and found it there after all (a file the tree leaves out: access-pruned,
   * `.bevelignore`d), by workspace and path (`existenceKey`). Refreshes run on every change event; within
   * `TREE_ABSENT_RECHECK_MS` of that read they do not read it again.
   */
  const treeAbsentCheckedAtRef = useRef<Map<string, number>>(new Map());
  /**
   * Tracked reads are numbered in the order they were issued. By workspace
   * and path, the number of the latest-issued read that answered 404 — a
   * 404 from the branch just left says nothing about this one's file: a read issued before
   * it that finds the file answers late, about a file since deleted, and
   * must not undo the delete (see `isStaleFind`).
   */
  const existenceReadSeqRef = useRef(0);
  const goneAtSeqRef = useRef<Map<string, number>>(new Map());
  /**
   * By workspace and path, the number of the latest-issued read whose bytes
   * became the open tab's saved content (`applyReadBytes`, the
   * `file-changed` handler, the reads of `addTab` and `hydrateTabs` that
   * opened it), or of a write that completed (`markWritten`: a save of ours,
   * a reverted or an accepted agent change; a save or a Reject counts from
   * when it was sent, see `holdIfUnordered`). A read issued before it answers
   * late with older bytes, and must not replace what that newer read or write
   * brought; nor does its 404 mark the tab deleted (`applyReadGone`). A read
   * that left the tab alone (unsaved edits, a pending preview) does not count:
   * the `file-changed` read after it still has to merge its bytes into the
   * edits.
   */
  const landedAtSeqRef = useRef<Map<string, number>>(new Map());
  /**
   * Reads the open tab's file again as a `file-changed` event for it does
   * (merging onto unsaved edits, or the deleted notice), after the write of
   * ours `kind`, and answers that read (`undefined` when no tab holds the
   * file). Set by the bus subscription below for the workspace it
   * subscribed to.
   */
  const rereadOpenFileRef = useRef<((readFrom: string, path: string, kind: OwnWrite) => Promise<string> | undefined) | null>(null);
  /** By workspace and path, the newest read number a re-read was sent for (`rereadAfterWrite`). */
  const rereadForSeqRef = useRef<Map<string, number>>(new Map());
  /**
   * Read the open file at `path` again, once for each read (`seq`) whose
   * answer a write of ours (`kind`) left unordered, or after a write whose
   * answer never came. The read is sent after
   * the write settled, so its answer is ordered as any other: a pull merges
   * onto unsaved edits, a delete shows the notice (naming whom the held
   * change event named, if one did: `heldDeleterRef`), and the
   * write's own bytes change nothing (on a tab whose unanswered save put the
   * edits back as unsaved, they merge onto themselves: saved). When it finds
   * the file on a tab a deleted notice marked, the notice goes; after a
   * Reject the agent's version goes with it, as rejected, and after an
   * unanswered Reject too unless the disk still holds it.
   *
   * `now`: sent at once, and its read answered, for a caller outside a
   * state update (`endWrite`, a write's landing); otherwise it is sent on
   * the next microtask, since `isStaleLanding` runs inside updates.
   */
  const rereadAfterWrite = useCallback((
    readFrom: string,
    path: string,
    seq: number,
    kind: OwnWrite,
    now = false,
  ): Promise<string> | undefined => {
    const key = existenceKey(readFrom, path);
    if ((rereadForSeqRef.current.get(key) ?? -1) >= seq) return undefined;
    rereadForSeqRef.current.set(key, seq);
    if (now) return rereadOpenFileRef.current?.(readFrom, path, kind);
    queueMicrotask(() => { void rereadOpenFileRef.current?.(readFrom, path, kind); });
    return undefined;
  }, []);
  /**
   * A tracked read (`seq`) lands on nothing: bytes or a write landed after it
   * was sent; or a write of ours was on its way at some moment between its
   * sending and its answer, landed or refused (`holdIfUnordered`), and the
   * file is read again. No answer is judged by what it found: bytes or a 404
   * seen while a write is on its way may be a moment the write never saw.
   */
  const isStaleLanding = useCallback(
    (readFrom: string, path: string, seq: number) => {
      const key = existenceKey(readFrom, path);
      if ((landedAtSeqRef.current.get(key) ?? -1) > seq) return true;
      return (heldUpToRef.current.get(key) ?? -1) >= seq;
    },
    [],
  );
  /**
   * By workspace and path, who a change event named for a 404 that landed on
   * nothing because a write of ours left it unordered (`heldUpToRef`). The
   * read sent after the write names them when it finds the file gone too,
   * and forgets them either way (`refetchOpenTab`).
   */
  const heldDeleterRef = useRef<Map<string, string>>(new Map());
  const rememberHeldDeleter = useCallback((readFrom: string, path: string, seq: number, name: string) => {
    const key = existenceKey(readFrom, path);
    if ((heldUpToRef.current.get(key) ?? -1) >= seq) heldDeleterRef.current.set(key, name);
  }, []);
  const takeHeldDeleter = useCallback((readFrom: string, path: string): string | null => {
    const key = existenceKey(readFrom, path);
    const name = heldDeleterRef.current.get(key) ?? null;
    heldDeleterRef.current.delete(key);
    return name;
  }, []);
  /**
   * A tracked read (`seq`) answered; `writingAtSend`: a write of ours of the
   * path was on its way when it was sent. The one place a read is ordered
   * against our writes, before anything lands it (`trackExistenceCheck`):
   * - a write of ours is on its way now: neither it nor any read sent before
   *   it lands (`heldUpToRef`), and the file is read again when the last
   *   write settles (`endWrite`);
   * - none is, but one was on its way when it was sent, or one was sent
   *   after it: the server may have answered it in a moment the write never
   *   saw, whether the write then landed or was refused. Neither it nor any
   *   read sent before it lands, and the file is read again now, after that
   *   write (`rereadAfterWrite`), before this answer resolves, so a save
   *   waiting on this check (`awaitStillOnBranch`) waits on that read too.
   */
  const holdIfUnordered = useCallback((readFrom: string, path: string, seq: number, writingAtSend: boolean) => {
    const key = existenceKey(readFrom, path);
    if (writesInFlightRef.current.has(key)) {
      heldUpToRef.current.set(key, existenceReadSeqRef.current);
      heldWhileWritingRef.current.add(key);
      return;
    }
    if (!writingAtSend && (lastWriteSentRef.current.get(key) ?? -1) < seq) return;
    if ((heldUpToRef.current.get(key) ?? -1) < seq) heldUpToRef.current.set(key, seq);
    rereadAfterWrite(readFrom, path, seq, lastWriteSettledRef.current.get(key) ?? 'refused');
  }, [rereadAfterWrite]);
  const markLanded = useCallback((readFrom: string, path: string, seq: number) => {
    const key = existenceKey(readFrom, path);
    if ((landedAtSeqRef.current.get(key) ?? -1) < seq) landedAtSeqRef.current.set(key, seq);
  }, []);
  /**
   * A write of ours is about to be sent: from now until it settles, no read
   * of the path lands, nor any read sent before it or while it is on its way
   * (`holdIfUnordered`). Returns a number no read takes, what `markWritten`
   * orders the write by. Pair every call with `endWrite`, whether the write
   * lands or is refused.
   */
  const beginWrite = useCallback((readFrom: string, path: string) => {
    const key = existenceKey(readFrom, path);
    writesInFlightRef.current.set(key, (writesInFlightRef.current.get(key) ?? 0) + 1);
    const sent = ++existenceReadSeqRef.current;
    lastWriteSentRef.current.set(key, sent);
    return sent;
  }, []);
  /**
   * The write `beginWrite` started, a `kind` of ours, settled with `outcome`
   * (`WriteOutcome`). A read sent before it settled that answers later is
   * read again after it (`holdIfUnordered`). When it was the last of the path
   * and a read answered while one was on its way, or any of them went
   * unanswered (it may have landed, and nothing else would read the file
   * again), the file is read again, at once: answers that read, so a save
   * leaves what the disk holds after it (`writeOnce`), and the tab comes up
   * to what the disk holds (`refetchOpenTab`).
   */
  const endWrite = useCallback((
    readFrom: string,
    path: string,
    kind: 'save' | 'reject',
    outcome: WriteOutcome,
  ): Promise<string> | undefined => {
    const key = existenceKey(readFrom, path);
    const settled: OwnWrite = outcome === 'landed' ? kind
      : outcome === 'refused' ? 'refused'
        : kind === 'reject' ? 'unanswered-reject' : 'save';
    lastWriteSettledRef.current.set(key, settled);
    if (outcome === 'unanswered') heldWhileWritingRef.current.add(key);
    const left = (writesInFlightRef.current.get(key) ?? 1) - 1;
    if (left > 0) {
      writesInFlightRef.current.set(key, left);
      return undefined;
    }
    writesInFlightRef.current.delete(key);
    const waiting = writesSettledWaitersRef.current.get(key);
    if (waiting) {
      writesSettledWaitersRef.current.delete(key);
      waiting.forEach((release) => release());
    }
    if (!heldWhileWritingRef.current.delete(key)) return undefined;
    // Numbered after every read and write sent so far (`beginWrite` numbered
    // this write), so no earlier re-read stands in for this one.
    const after = Math.max(heldUpToRef.current.get(key) ?? 0, existenceReadSeqRef.current);
    return rereadAfterWrite(readFrom, path, after, settled, true);
  }, [rereadAfterWrite]);
  /**
   * A write of this tab's completed: its bytes are now the saved content.
   * Every read issued before a save or a Reject of ours was sent (`sent`,
   * from `beginWrite`) may hold what the disk had before the write, and
   * lands on nothing (one sent while it was on its way is read again after
   * it: `holdIfUnordered`). A write not ours (an accepted agent change)
   * orders every read sent before its answer out.
   */
  const markWritten = useCallback((
    readFrom: string,
    path: string,
    sent?: number,
  ) => {
    markLanded(readFrom, path, sent ?? ++existenceReadSeqRef.current);
  }, [markLanded]);
  const isStaleFind = useCallback(
    (readFrom: string, path: string, seq: number) =>
      (goneAtSeqRef.current.get(existenceKey(readFrom, path)) ?? -1) > seq,
    [],
  );
  /**
   * Read a file to OPEN a tab on it (`addTab`, a path `hydrateTabs` restores
   * that has no tab), ordered against our writes as a tracked read is
   * (`holdIfUnordered`). A tab can close while its save is on its way, and
   * the file be opened again before that save answers: a read answered then
   * may hold the bytes from before the save, and a tab opened on them would
   * show the old text and base its next save on it. So an answer is used only
   * when no write of ours was on its way at any moment between the read's
   * sending and its answer; otherwise the read waits for the last of them to
   * settle and is sent again, and that read says what the disk holds.
   *
   * Answers the bytes with the read's own number, send time and place in
   * `orderRef`: those of the read that was used, which is what a delete of
   * ours or a later landing is judged against. A read that fails rejects as
   * it failed, a 404 included: no tab is open for a write of ours to keep.
   */
  const readToOpen = useCallback(async (readFrom: string, path: string): Promise<OpeningRead> => {
    const key = existenceKey(readFrom, path);
    for (;;) {
      const seq = ++existenceReadSeqRef.current;
      const issuedAt = Date.now();
      const sentOrder = ++orderRef.current;
      const writingAtSend = writesInFlightRef.current.has(key);
      const content = await readFile(readFrom, path);
      const writing = writesInFlightRef.current.has(key);
      if (!writingAtSend && !writing && (lastWriteSentRef.current.get(key) ?? -1) < seq) {
        return { content, seq, issuedAt, sentOrder };
      }
      traceFiles('open:read-again-after-own-write', { path, readFrom });
      if (writing) {
        await new Promise<void>((release) => {
          const waiting = writesSettledWaitersRef.current.get(key) ?? [];
          waiting.push(release);
          writesSettledWaitersRef.current.set(key, waiting);
        });
      }
    }
  }, []);
  const trackExistenceCheck = useCallback((readFrom: string, path: string, read: Promise<string>): number => {
    const seq = ++existenceReadSeqRef.current;
    const key = existenceKey(readFrom, path);
    const writingAtSend = writesInFlightRef.current.has(key);
    const thisAnswer = read.then(
      (bytes): ExistenceAnswer => {
        holdIfUnordered(readFrom, path, seq, writingAtSend);
        return { goneAt: null, found: { seq, bytes } };
      },
      (err: unknown): ExistenceAnswer => {
        holdIfUnordered(readFrom, path, seq, writingAtSend);
        // A 404 older than bytes or a write that landed since is about a
        // file since re-created, and one a write of ours left unordered is
        // read again: it refuses no save (see `applyReadGone`).
        const is404 = err instanceof WorkspaceApiError && err.status === 404;
        const isGone = is404 && !isStaleLanding(readFrom, path, seq);
        if (isGone && (goneAtSeqRef.current.get(key) ?? -1) < seq) goneAtSeqRef.current.set(key, seq);
        return { goneAt: isGone ? seq : null, found: null };
      },
    );
    // A read already in flight for the path still counts: the check answers
    // "gone" if ANY of them finds the file gone, so a later read that finds
    // it cannot let a save through past an earlier one's 404. It answers with
    // that 404's read number rather than a verdict, so bytes or a write that
    // land while a later read is still out retire it (`isCheckGone`); and
    // with the bytes the newest read found, which a waiting save merges onto.
    const earlier = existenceChecksRef.current.get(key);
    const answer = earlier
      ? Promise.all([earlier, thisAnswer]).then(([a, b]): ExistenceAnswer => ({
        goneAt: newestOf(a.goneAt, b.goneAt, (n) => n),
        found: newestOf(a.found, b.found, (f) => f.seq),
      }))
      : thisAnswer;
    existenceChecksRef.current.set(key, answer);
    void answer.then(() => {
      if (existenceChecksRef.current.get(key) === answer) existenceChecksRef.current.delete(key);
    });
    return seq;
  }, [isStaleLanding, holdIfUnordered]);
  /** An existence check's answer (`trackExistenceCheck`) still says gone: no bytes or write landed after its 404. */
  const isCheckGone = useCallback(
    (readFrom: string, path: string, answer: ExistenceAnswer) =>
      answer.goneAt !== null && !isStaleLanding(readFrom, path, answer.goneAt),
    [isStaleLanding],
  );
  // persistenceBranch as a ref too, so hydrateTabs reads the latest value
  // even when setPersistenceBranch was called in the same render.
  const persistenceBranchRef = useRef<string | null>(persistenceBranch);
  /**
   * The live `workspaceId`, for the reads that resolve AFTER the workspace
   * moved on. A read started against branch A's workspace must not write its
   * bytes into branch B's tab strip: every tab mutation below compares the
   * workspaceId it was started with against this before touching state.
   */
  const workspaceIdRef = useRef<string | null>(workspaceId);
  /**
   * The tab holds Done's text, not yet its saved bytes: Done marks the tab
   * clean as the editor closes, while the save of that text (or of a later
   * Done's, queued behind another) is still on its way. No read replaces
   * it as it would a clean tab's bytes: the save writes it, merging onto
   * any newer bytes it finds on disk, and its landing updates the tab.
   */
  const isSavingDone = useCallback((readFrom: string, t: OpenTab) => (
    !t.isDirty && t.content !== null && t.content !== t.savedContent
      && savesInFlightRef.current.has(existenceKey(readFrom, t.path))
  ), []);
  /**
   * Put the bytes of a refresh read (`activateTab`, `reloadTabFromDisk`, the
   * eager refetch, `lock-released`) into the open tab, under the one policy
   * they share. Nothing lands when the workspace moved on, when a read issued
   * after this one (`seq`, from `trackExistenceCheck`) found the file gone
   * or already landed its bytes (they are newer than these), or when the tab,
   * as it is NOW, was marked deleted, holds unsaved edits or a pending agent
   * preview, or Done's text whose save is on its way (`isSavingDone`):
   * newer state always wins over a late answer.
   * `stillApplies` adds a caller's own check on the tab as it is now.
   */
  const applyReadBytes = useCallback((
    readFrom: string,
    path: string,
    seq: number,
    content: string,
    stillApplies?: (tab: OpenTab) => boolean,
  ) => {
    if (workspaceIdRef.current !== readFrom) return;
    if (isStaleFind(readFrom, path, seq)) return;
    setOpenTabs((tabs) => tabs.map((t) => {
      if (t.path !== path) return t;
      if (isStaleLanding(readFrom, path, seq)) return t;
      if (t.deletedBy || t.isDirty || t.pendingFileContent !== null) return t;
      if (isSavingDone(readFrom, t)) return t;
      if (stillApplies && !stillApplies(t)) return t;
      markLanded(readFrom, path, seq);
      // Same bytes: skip a re-render that would briefly unmount the renderer.
      if (content === t.content && content === t.savedContent) return t;
      // A clean tab may be open in the editor: it reloads the new bytes.
      return {
        ...t, content, savedContent: content, isDirty: false, pendingFileContent: null,
        remoteRevision: (t.remoteRevision ?? 0) + 1,
      };
    }));
  }, [isStaleFind, isStaleLanding, markLanded, isSavingDone]);
  // Unsaved-work questions are asked in the app's own dialog and awaited.
  const confirm = useConfirm();
  // Paths whose close is waiting on that question: a second close of the same
  // tab while it is asked must not queue the same question twice.
  const askingClosePathsRef = useRef(new Set<string>());
  useEffect(() => {
    openTabsRef.current = openTabs;
    // A closed tab's file is nobody's to guard any more.
    for (const path of deletedPathsRef.current) {
      if (!openTabs.some((t) => t.path === path)) deletedPathsRef.current.delete(path);
    }
  }, [openTabs]);
  useEffect(() => { activeTabPathRef.current = activeTabPath; }, [activeTabPath]);
  useEffect(() => { fileTreeRef.current = fileTree; }, [fileTree]);
  useEffect(() => { persistenceBranchRef.current = persistenceBranch; }, [persistenceBranch]);

  /**
   * The one place `workspaceId` moves. The ref is advanced in the same tick as
   * the state, not in an effect: child effects (FileRoute's hydrate) run before
   * this component's own effects, so an effect-synced ref would still read the
   * PREVIOUS workspace on the very render that introduced the new one.
   */
  const adoptWorkspace = useCallback((id: string, branch: string) => {
    // A different workspace IS a different branch, and every open tab holds
    // bytes read from the one being left. The strip starts empty for the new
    // branch rather than waiting for its restore to replace it: a restore
    // overtaken by a click MERGES into the strip instead of replacing it, and
    // merged with a strip that still held the old branch's tabs it carried
    // them over — shown on the new branch with the old branch's text, and
    // persisted under the new branch's key. Refs move with the state for the
    // same reason `workspaceIdRef` does: the reads resolving next consult
    // them. Nothing typed is lost — a switch is refused while any tab is dirty
    // (`FileRoute`), and `deleteWorkspace` closes every tab before it re-adopts.
    if (workspaceIdRef.current !== null && workspaceIdRef.current !== id) {
      openTabsRef.current = [];
      activeTabPathRef.current = null;
      setOpenTabs([]);
      setActiveTabPath(null);
    }
    workspaceIdRef.current = id;
    setWorkspaceId(id);
    setWorkspaceBranch(branch);
  }, []);

  const setPersistenceBranch = useCallback((branch: string | null) => {
    persistenceBranchRef.current = branch;
    setPersistenceBranchState(branch);
  }, []);

  // Bootstrap workspace, branch-aware (PLAN §3). One effect that depends
  // on `persistenceBranch` handles both the initial mount and every
  // subsequent branch switch — using two effects (default-branch mount +
  // branch-rebootstrap) races on first load when the URL carries a
  // non-default branch: both effects fire in parallel, and whichever
  // resolves last clobbers the other's workspaceId/fileTree, sometimes
  // landing the user on `target-company-state` for a beat before
  // snapping to the URL's branch.
  //
  // The `cancelled` flag drops the previous bootstrap's result when
  // `persistenceBranch` changes mid-flight, so a fast switch never
  // overwrites the newer branch's state with an older response.
  useEffect(() => {
    const branch = persistenceBranch ?? undefined;
    let cancelled = false;
    (async () => {
      traceFiles('bootstrap:start', { branch: branch ?? null, attempt: bootstrapAttempt });
      try {
        const { workspace, fileTree: tree } = await getOrCreateWorkspace(branch);
        traceFiles('bootstrap:ok', { branch: branch ?? null, workspaceId: workspace.id, cancelled });
        if (cancelled) return;
        adoptWorkspace(workspace.id, workspaceBranchOf(workspace.id, branch));
        setKbDirName(workspace.kbDirName);
        setFileTree(tree);
        setBootstrapError(null);
      } catch (err) {
        traceFiles('bootstrap:failed', {
          branch: branch ?? null,
          status: err instanceof WorkspaceApiError ? err.status : null,
          message: err instanceof Error ? err.message : String(err),
          cancelled,
        });
        if (cancelled) return;
        console.error('Failed to bootstrap workspace:', err);
        // Surfaced, not just logged: a bootstrap that fails leaves
        // `workspaceId` where it was, and the route waiting on it needs to
        // know why — a branch the host deleted (410) and a branch that never
        // existed (404) each have their own screen, and every other status
        // gets a named failure with a Retry. The message rides along so the
        // screen can say what actually failed instead of only which branch
        // it was.
        // No persistence branch means the server bootstrapped the DEFAULT
        // branch, so that is the branch this failure is about — an empty
        // name would never match the URL a route is on.
        setBootstrapError({
          branch: branch ?? DEFAULT_BRANCH,
          status: err instanceof WorkspaceApiError ? err.status : 0,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return () => { cancelled = true; };
  }, [persistenceBranch, bootstrapAttempt, adoptWorkspace]);

  /**
   * Re-run the bootstrap for the branch we're already asking for. The one
   * recovery from a failed `GET /api/workspace` that doesn't need a page
   * reload — the Retry on the file page's bootstrap-failure screen calls it.
   */
  const retryBootstrap = useCallback(() => {
    setBootstrapError(null);
    setBootstrapAttempt((n) => n + 1);
  }, []);

  /**
   * A path this session is deleting right now — itself, or under a folder
   * being deleted. Its tab is closed by `deleteEntry` once the server
   * confirms, so nothing else may read its 404 as someone else's delete.
   */
  const isPendingDelete = useCallback((path: string) => {
    for (const pending of pendingDeletePathsRef.current) {
      if (pathUnderRoot(path, pending)) return true;
    }
    return false;
  }, []);

  /** In flight, or deleted by this session a moment ago — see the context's `isOwnDelete`. */
  const isOwnDelete = useCallback((path: string) => {
    if (isPendingDelete(path)) return true;
    const now = Date.now();
    // A restore outlives every marker it could end: those are older still.
    for (const [restored, at] of ownRestoresRef.current) {
      if (now - at > OWN_DELETE_WINDOW_MS) ownRestoresRef.current.delete(restored);
    }
    for (const [deleted, at] of ownDeletesRef.current) {
      if (now - at > OWN_DELETE_WINDOW_MS) {
        ownDeletesRef.current.delete(deleted);
        continue;
      }
      if (!pathUnderRoot(path, deleted)) continue;
      // Found back by a read sent after this delete answered: not ours any more.
      const restoredSince = [...ownRestoresRef.current].some(([restored, restoredAt]) =>
        restoredAt > at && pathUnderRoot(path, restored));
      if (!restoredSince) return true;
    }
    return false;
  }, [isPendingDelete]);

  /**
   * A read of `path` sent at `readIssuedAt` that found the file was overtaken
   * by a delete of ours: the server confirmed that delete after the read was
   * sent, so what the read found is the file as it was before it. Its bytes
   * open no tab (`addTab`, `hydrateTabs`) and do not end the delete's marker
   * (`forgetOwnDelete`); a write waiting since before it writes nothing
   * (`awaitStillOnBranch`). `readSentOrder`: `orderRef` taken as the read was
   * sent; `readFrom`: the workspace it was sent to. Judged on
   * `deleteConfirmedOrderRef`, which no read and no workspace switch clears:
   * restoring a sibling of a deleted folder's file overtakes nothing.
   */
  const isOvertakenByOwnDelete = useCallback((readFrom: string, path: string, readSentOrder: number) => {
    const confirmed = deleteConfirmedOrderRef.current.get(readFrom);
    if (!confirmed) return false;
    for (const [deleted, order] of confirmed) {
      if (order > readSentOrder && pathUnderRoot(path, deleted)) return true;
    }
    return false;
  }, []);

  /**
   * `path` was read back: it exists again, so a marker covering it no longer
   * describes the branch — a later 404 on it is a new delete, not ours.
   * `readIssuedAt`: when the read that found it was sent. A read sent before
   * the delete answered found the file as it was before it; that marker stays,
   * or a save still waiting would re-create the file (`awaitStillOnBranch`).
   * Ends the marker for `path` (and what is under it) only: the rest of a
   * deleted folder stays ours.
   */
  const forgetOwnDelete = useCallback((path: string, readIssuedAt?: number) => {
    // Without a read (a create, a move), it follows every delete already
    // confirmed, even one confirmed within the same millisecond.
    const at = readIssuedAt ?? Date.now() + 1;
    const known = ownRestoresRef.current.get(path);
    if (known === undefined || at > known) ownRestoresRef.current.set(path, at);
  }, []);

  /**
   * Someone else deleted the file of the open tab at `path`. The tab stays,
   * with its content and unsaved edits, and the file page shows the deleted
   * notice for it. A name already learned is kept: later signals (a tree
   * refresh, a re-read, another event) never replace it.
   */
  const markTabDeleted = useCallback((path: string, name: string | null) => {
    if (isPendingDelete(path)) return;
    // Synchronously, before the state that unmounts the editor: its lock
    // cleanup writes the buffer back, and that write must find the file
    // already known to be gone (see `saveFile`).
    if (openTabsRef.current.some((t) => t.path === path)) deletedPathsRef.current.add(path);
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.path === path);
      if (idx < 0) return prev;
      const tab = prev[idx];
      // The first event to name someone is the delete; later ones (an echo of a
      // lock release, a re-read) do not rename who did it.
      const nextName = tab.deletedBy?.name ?? name;
      if (tab.deletedBy && tab.deletedBy.name === nextName) return prev;
      const next = prev.slice();
      // An agent version awaiting review stays on the tab with the unsaved
      // edits: the notice offers to copy it, as the file it was for is gone.
      next[idx] = { ...tab, deletedBy: { name: nextName, at: tab.deletedBy?.at ?? Date.now() } };
      return next;
    });
  }, [isPendingDelete]);
  /**
   * A tracked read (`seq`, from `trackExistenceCheck`) answered 404 for an
   * open tab: mark it deleted, under the one policy every such read shares,
   * the counterpart of `applyReadBytes` for the answer "gone". Nothing is
   * marked when the workspace moved on, or when bytes landed after this read
   * was issued, or a write sent after it completed (the tab closed and opened
   * again, restored, reloaded, saved; `isStaleLanding`): the file is there, and this 404 is
   * about a file since re-created. A newer read that only FOUND the file,
   * leaving a dirty tab alone, does not outrank it: the server may have
   * answered that one before the delete and this one after.
   */
  const applyReadGone = useCallback((readFrom: string, path: string, seq: number, name: string | null) => {
    if (workspaceIdRef.current !== readFrom) return;
    if (isStaleLanding(readFrom, path, seq)) return;
    markTabDeleted(path, name);
  }, [isStaleLanding, markTabDeleted]);

  /**
   * `stillWanted` lets a caller whose request was overtaken drop its answer:
   * a tree that arrives after a later request's answer must not replace
   * that answer.
   */
  const refreshFileTree = useCallback(async (stillWanted?: () => boolean) => {
    if (!workspaceId) return null;
    try {
      let tree = await listFiles(workspaceId);
      if (stillWanted && !stillWanted()) return null;
      // Reconcile with in-flight optimistic deletes — see the ref's
      // JSDoc for the disappear/reappear/disappear bug this avoids.
      for (const pending of pendingDeletePathsRef.current) {
        const pruned = pruneTreeAt(tree, pending);
        if (pruned) tree = pruned;
      }
      setFileTree(tree);
      // An open tab whose file the tree no longer holds may have been
      // deleted by someone else without a `file-changed` naming it (a folder
      // delete past the event cap, a pull from the git host). The tree is not
      // proof — a read is: only a 404 marks the tab.
      if (workspaceIdRef.current === workspaceId) {
        const present = collectPaths(tree);
        for (const tab of openTabsRef.current) {
          if (present.has(tab.path) || tab.deletedBy || isPendingDelete(tab.path)) continue;
          if (existenceChecksRef.current.has(existenceKey(workspaceId, tab.path))) continue;
          const absentKey = existenceKey(workspaceId, tab.path);
          const checkedAt = treeAbsentCheckedAtRef.current.get(absentKey);
          if (checkedAt !== undefined && Date.now() - checkedAt < TREE_ABSENT_RECHECK_MS) continue;
          const readFrom = workspaceId;
          const read = readFile(readFrom, tab.path);
          const seq = trackExistenceCheck(readFrom, tab.path, read);
          read.then(
            () => treeAbsentCheckedAtRef.current.set(absentKey, Date.now()),
            () => treeAbsentCheckedAtRef.current.delete(absentKey),
          );
          read.catch((err) => {
            if (err instanceof WorkspaceApiError && err.status === 404) applyReadGone(readFrom, tab.path, seq, null);
          });
        }
      }
      return tree;
    } catch (err) {
      console.error('Failed to refresh file tree:', err);
      return null;
    }
  }, [workspaceId, isPendingDelete, applyReadGone, trackExistenceCheck]);

  // ── Tab CRUD ──────────────────────────────────────────────────────────────

  /**
   * Remove a tab because its file is gone or unreadable — a 404 (file vanished)
   * or a 403 (read access denied/revoked). A tab the user isn't allowed to read
   * AUTO-CLOSES rather than lingering in a no-access state, mirroring the tree,
   * which hides unreadable files entirely.
   */
  const dropTabByPath = useCallback((path: string) => {
    setOpenTabs((prev) => prev.filter((t) => t.path !== path));
    if (activeTabPathRef.current === path) {
      const surviving = openTabsRef.current.filter((t) => t.path !== path);
      setActiveTabPath(surviving[0]?.path ?? null);
    }
  }, []);

  const activateTab = useCallback((tab: OpenTab) => {
    setActiveTabPath(tab.path);
    // If the tab's content was invalidated (fsRevision bump), refetch in the
    // background so the renderer shows fresh bytes. The renderer's existing
    // null-content guard renders an empty/loading state until content arrives.
    // A tab already known to be deleted has nothing to read. A pending agent
    // preview keeps its bytes through that bump and `file-changed` skips it, so
    // this read is how it learns the file went while it sat in the background;
    // `applyReadBytes` lands none of it.
    if ((tab.content === null || tab.pendingFileContent !== null) && workspaceId && !tab.deletedBy) {
      const path = tab.path;
      // The same guard the eager refetch and `addTab` carry: a switch while
      // this read is in flight clears the strip, and a tab of the SAME path
      // may already be open on the new branch. Its answer — bytes, a 404 or a
      // 403 — is about the branch that was left, so it must neither overwrite
      // that tab nor close it.
      const readFrom = workspaceId;
      const read = readFile(readFrom, path);
      // A save of this path while the read is in flight (the editor writing
      // back as it unmounts) waits on its answer, as for every read here
      // that can learn the file is gone.
      const seq = trackExistenceCheck(readFrom, path, read);
      // A newer read may have loaded the tab, the person typed, and a later
      // read found the file gone, all before this one answers: its bytes
      // must not replace the edits the notice keeps.
      read.then((content) => {
        applyReadBytes(readFrom, path, seq, content);
      }).catch((err) => {
        if (workspaceIdRef.current !== readFrom) return;
        if (err instanceof WorkspaceApiError && err.status === 404) {
          // The file vanished while this tab sat in the background. Closing
          // it here would move the active tab under an address that still
          // names this file — the page would wait on it for good. Say what
          // happened instead; Close is the person's.
          applyReadGone(readFrom, path, seq, null);
        } else if (err instanceof WorkspaceApiError && err.status === 403) {
          // Read access was revoked — auto-close.
          dropTabByPath(path);
        } else {
          console.error('Failed to refetch tab content:', err);
        }
      });
    }
  }, [workspaceId, dropTabByPath, applyReadGone, trackExistenceCheck, applyReadBytes]);

  const addTab = useCallback(async (relativePath: string): Promise<boolean> => {
    if (!workspaceId) return false;
    // If a tab for this path already exists, just activate it. NEVER prompts
    // on dirty state — opening more tabs never discards work.
    const existing = openTabsRef.current.find((t) => t.path === relativePath);
    if (existing) {
      // Claim the "latest open" token even though there is nothing to fetch.
      // Without it, an OLDER addTab still in flight counted as the latest when
      // it landed and activated ITS file — so a burst of tree clicks ending on
      // an already-open tab left the screen on some other file while the URL
      // named this one, for good. Opening a tab is the newest intent whether or
      // not it costs a read.
      ++addRequestIdRef.current;
      activateTab(existing);
      return true;
    }
    const requestId = ++addRequestIdRef.current;
    try {
      // Numbered like a refresh read: once its bytes open the tab, a refresh
      // read issued before it (for a tab since closed) lands on nothing. And
      // ordered against our own writes: a save still on its way from a tab of
      // this file closed a moment ago is waited for and read after.
      const { content, seq, issuedAt, sentOrder } = await readToOpen(workspaceId, relativePath);
      // A read that outlived its workspace belongs to another branch's tab
      // strip; drop it rather than splicing those bytes into this one.
      if (workspaceIdRef.current !== workspaceId) {
        traceFiles('add-tab:stale-workspace', { path: relativePath, readFrom: workspaceId, now: workspaceIdRef.current });
        return false;
      }
      // Read before a delete of ours that has since been confirmed: these are
      // the bytes of a file that is gone. Opening them would put the deleted
      // file back on screen; answer as the read would have, had it been sent
      // a moment later.
      if (isOvertakenByOwnDelete(workspaceId, relativePath, sentOrder)) {
        traceFiles('add-tab:overtaken-by-own-delete', { path: relativePath });
        throw new WorkspaceApiError(404);
      }
      // The file is there (restored since our delete): saving it is not
      // re-creating it. A read sent before the delete answered keeps it.
      forgetOwnDelete(relativePath, issuedAt);
      const isLatest = requestId === addRequestIdRef.current;
      // Re-check dedup in case of races during the await.
      const stillExisting = openTabsRef.current.find((t) => t.path === relativePath);
      if (stillExisting) {
        // Only steal focus when THIS call is the latest open — preserves the
        // newer open's focus when an older read resolves second.
        if (isLatest) activateTab(stillExisting);
        return true;
      }
      const newTab: OpenTab = {
        path: relativePath,
        content,
        savedContent: content,
        isDirty: false,
        pendingFileContent: null,
      };
      // Race-safe append: a parallel addTab for the same path may have inserted
      // the tab between the dedup check above and this setter.
      setOpenTabs((prev) => {
        if (prev.some((t) => t.path === relativePath)) return prev;
        markLanded(workspaceId, relativePath, seq);
        return [...prev, newTab];
      });
      if (isLatest) setActiveTabPath(relativePath);
      return true;
    } catch (err) {
      // Drop stale errors silently — the user already navigated to a newer
      // tab, or the workspace moved to another branch; surfacing the older
      // error would be confusing.
      if (workspaceIdRef.current !== workspaceId) return false;
      if (requestId !== addRequestIdRef.current) return false;
      // A 403 (read-restricted deep-link / id-link) throws like any other
      // failure: NO tab is created for a file the user can't read — the route
      // surfaces an access-denied state instead. Mirrors the tree, which hides
      // unreadable files entirely.
      console.error('Failed to read file:', err);
      throw err;
    }
  }, [workspaceId, activateTab, markLanded, forgetOwnDelete, isOvertakenByOwnDelete, readToOpen]);

  const closeTab = useCallback(async (
    tab: OpenTab,
    options?: { skipConfirm?: boolean; workspaceId?: string | null },
  ): Promise<{ closed: boolean; newActivePath: string | null }> => {
    // Pin the workspace the close was decided in. The question waits on the
    // person; if the workspace moves to another branch meanwhile, a tab with
    // the same path there is not the one they agreed to close.
    const closeWorkspaceId =
      options?.workspaceId !== undefined ? options.workspaceId : workspaceIdRef.current;
    const notClosed = () => ({ closed: false, newActivePath: activeTabPathRef.current });
    if (workspaceIdRef.current !== closeWorkspaceId) return notClosed();
    if (tab.isDirty && !options?.skipConfirm) {
      // The name the tab shows, so this prompt and the bulk one agree.
      if (askingClosePathsRef.current.has(tab.path)) return notClosed();
      askingClosePathsRef.current.add(tab.path);
      let confirmed: boolean;
      try {
        ({ confirmed } = await confirm({
          title: 'Unsaved changes',
          message: UNSAVED_TAB_WARNING(displayFileName(tab.path, kbDirName)),
          confirmLabel: 'Close anyway',
          destructive: true,
        }));
      } finally {
        askingClosePathsRef.current.delete(tab.path);
      }
      if (!confirmed || workspaceIdRef.current !== closeWorkspaceId) return notClosed();
    }
    const tabs = openTabsRef.current;
    const idx = tabs.findIndex((t) => t.path === tab.path);
    if (idx < 0) return { closed: true, newActivePath: activeTabPathRef.current };
    const next = tabs.filter((_, i) => i !== idx);
    setOpenTabs(next);
    let newActivePath = activeTabPathRef.current;
    if (activeTabPathRef.current === tab.path) {
      // Activate left neighbor, or right if none, or null if list is now empty.
      const newActive = next[idx - 1] ?? next[idx] ?? null;
      newActivePath = newActive?.path ?? null;
      setActiveTabPath(newActivePath);
    }
    return { closed: true, newActivePath };
  }, [kbDirName, confirm]);

  const closeAllTabs = useCallback(() => {
    setOpenTabs([]);
    setActiveTabPath(null);
  }, []);

  const reorderTab = useCallback((tab: OpenTab, toIndex: number) => {
    setOpenTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.path === tab.path);
      if (fromIdx < 0) return prev;
      const clamped = Math.max(0, Math.min(toIndex, prev.length - 1));
      if (clamped === fromIdx) return prev;
      const next = prev.slice();
      const [moved] = next.splice(fromIdx, 1);
      next.splice(clamped, 0, moved);
      return next;
    });
  }, []);

  const hydrateTabs = useCallback(async (
    paths: string[],
    activePath: string | null,
  ): Promise<HydrateResult> => {
    // No workspace, nothing read, nothing owned: `superseded` so the caller
    // doesn't record a restore that never happened.
    if (!workspaceId) {
      return { surviving: [], dropped: paths.slice(), denied: [], superseded: true };
    }
    // The key these tabs belong to, pinned from THIS render's (workspaceId,
    // workspaceBranch) pair — the two always move together, so the key can
    // never cross one branch's workspace with another branch's name. It used
    // to be built from `persistenceBranchRef` at settle time, which is the
    // branch being switched TO, and that is exactly how a key like
    // `bevel.tabs.main.someone/draft` got written mid-switch.
    const hydratedKey = workspaceBranch ? `${workspaceId}.${workspaceBranch}` : null;
    // Deduplicate while preserving order.
    const uniqPaths = paths.filter((p, i) => paths.indexOf(p) === i);

    // Two claims, two tokens. `addRequestIdRef` says "this is the newest thing
    // the user asked to have ACTIVE" — a hydration and an open compete for
    // that, and whichever started last wins when they settle out of order.
    // `hydrateRequestIdRef` says "this restore owns the tab strip", which only
    // another restore can take away.
    const requestId = ++addRequestIdRef.current;
    const hydrateId = ++hydrateRequestIdRef.current;

    // The strip already holds this key's tabs: the route remounted (Knowledge
    // left for another page and back), it did not open the branch. A tab whose
    // file someone else deleted, with unsaved edits or with an agent's change
    // awaiting review, is the only copy of what it holds — the deleted notice,
    // Copy edits and Copy agent's version read it until Close —
    // so it stays as it is, whatever its read answered, unless the read is a
    // 403: a file this person may no longer read closes like any other. So
    // does Done's text whose save is on its way (`isSavingDone`): the read
    // answers with the bytes from before it, and the save's landing updates
    // the tab.
    const openTabsNow = () =>
      hydratedKey !== null && hydratedKeyRef.current === hydratedKey
        ? new Map(openTabsRef.current.map((t) => [t.path, t]))
        : new Map<string, OpenTab>();
    const liveTabsNow = () =>
      new Map([...openTabsNow()].filter(([, t]) => (
        t.deletedBy || t.isDirty || t.pendingFileContent !== null || isSavingDone(workspaceId, t)
      )));
    // Read them too, even when the persisted list has not caught up with them
    // (or is empty), so the 403 rule below holds for every tab kept.
    const readPaths = [...uniqPaths, ...[...liveTabsNow().keys()].filter((p) => !uniqPaths.includes(p))];

    if (readPaths.length === 0) {
      setOpenTabs([]);
      setActiveTabPath(null);
      hydratedKeyRef.current = hydratedKey;
      return { surviving: [], dropped: [], denied: [], superseded: false };
    }

    // Fetch every path in parallel. 404s are silently dropped (file no longer
    // on this branch) — except on a remount for a tab still open, which stays
    // and shows the deleted notice, as every other read of an open tab that
    // finds it gone does (`applyReadGone`); 403s are dropped too — a persisted tab the user can no
    // longer read auto-closes rather than erroring the whole hydrate into a
    // retry loop — but reported separately so a denied DEEPLINK can surface an
    // access message instead of "file not found". Other errors throw so the
    // caller can show "file-load-failed".
    // Numbered like refresh reads, so one issued before them lands on nothing
    // once these bytes open the tabs. A read of a tab already open is an
    // existence check like any other (`trackExistenceCheck`): a save or a
    // Reject waits on it, so it cannot re-create a file its 404 is about to
    // report gone. Each check answers only once this hydration has applied
    // every read, not when its own read settles: the tabs are marked deleted
    // after the slowest read, and a save starting in between would find no
    // check to wait on and nothing marked yet.
    //
    // A path with no tab is read to open one, under the order every opening
    // read obeys (`readToOpen`): a save of ours still on its way from a tab
    // of it closed a moment ago is waited for and read after, so the tab does
    // not open on the bytes from before it. Such a read carries its own
    // number, send time and place in `orderRef` (`opened`), those of the
    // read that was used.
    const issuedAt = Date.now();
    const sentOrder = ++orderRef.current;
    const openAtStart = new Set(openTabsRef.current.map((t) => t.path));
    const opened = new Map<number, OpeningRead>();
    const reads = readPaths.map((p, i) => (openAtStart.has(p)
      ? readFile(workspaceId, p)
      : readToOpen(workspaceId, p).then((read) => {
        opened.set(i, read);
        return read.content;
      })));
    let releaseChecks!: () => void;
    const applied = new Promise<void>((resolve) => { releaseChecks = resolve; });
    // Whether a write of ours of each open tab's file was on its way as its read was sent.
    const writingAtSend = readPaths.map((p) => (
      openAtStart.has(p) && writesInFlightRef.current.has(existenceKey(workspaceId, p))
    ));
    const trackedSeqs = readPaths.map((p, i) => (openAtStart.has(p)
      ? trackExistenceCheck(workspaceId, p, applied.then(() => reads[i]))
      : ++existenceReadSeqRef.current));
    // An opening read that failed keeps the number taken here, as it was sent.
    const seqOf = (i: number) => opened.get(i)?.seq ?? trackedSeqs[i];
    try {
      const results = await Promise.allSettled(reads);
      // The reads of the tabs already open are ordered against our writes
      // HERE, before anything below lands them. Their existence checks answer
      // only once this hydration has applied (`applied`), and the check is
      // where a tracked read is otherwise ordered (`trackExistenceCheck`):
      // left to it, a GET sent while a save's PUT was out and answered after
      // the PUT landed would be judged here as current, and put the bytes
      // from before the save back as the tab's baseline (or mark the tab
      // deleted on its 404). Held now, it lands on nothing below
      // (`isStaleLanding`) and the file is read again after the write.
      readPaths.forEach((p, i) => {
        if (openAtStart.has(p)) holdIfUnordered(workspaceId, p, trackedSeqs[i], writingAtSend[i]);
      });
      // The strip is no longer this hydration's to write: the workspace moved to
      // another branch, or a newer restore started while these reads were in
      // flight. Report what we read so the caller can still classify its
      // deeplink, but touch nothing — and tell the caller, so it doesn't record
      // a hydration that never landed.
      const superseded =
        workspaceIdRef.current !== workspaceId || hydrateId !== hydrateRequestIdRef.current;
      // A newer `addTab` started meanwhile. It owns the ACTIVE tab, not the
      // strip: its file still has to sit alongside the restored ones.
      const outranked = requestId !== addRequestIdRef.current;
      // As they are now: a tab may have been edited or marked while reads ran.
      const liveTabs = liveTabsNow();
      // On a remount, the other tabs still open: clean ones. Their reads land
      // under the same order every refresh read obeys (`applyReadBytes`): bytes
      // or a write that landed after this read was issued are newer than its
      // answer, and a read issued after it that found the file gone outranks
      // its find. Such a tab is kept as it is now.
      const openNow = openTabsNow();
      const survivors: OpenTab[] = [];
      const surviving: string[] = [];
      const landed: { path: string; seq: number }[] = [];
      const dropped: string[] = [];
      const denied: string[] = [];
      // Open tabs kept whose read found the file gone: marked deleted below.
      const goneLive: { path: string; seq: number }[] = [];
      for (let i = 0; i < readPaths.length; i++) {
        const path = readPaths[i];
        const res = results[i];
        const live = liveTabs.get(path);
        if (res.status === 'rejected' && res.reason instanceof WorkspaceApiError && res.reason.status === 403) {
          // Denied first: no longer readable, so nothing of it is kept.
          liveTabs.delete(path);
          denied.push(path);
        } else if (live) {
          liveTabs.delete(path);
          survivors.push(live);
          surviving.push(path);
          if (res.status === 'rejected' && res.reason instanceof WorkspaceApiError && res.reason.status === 404) {
            goneLive.push({ path, seq: seqOf(i) });
          }
        } else if (res.status === 'fulfilled' && !openNow.has(path)
          && workspaceIdRef.current === workspaceId
          && isOvertakenByOwnDelete(workspaceId, path, opened.get(i)?.sentOrder ?? sentOrder)) {
          // Found before a delete of ours that has since closed its tab (or
          // that it never had): the file is gone, as for a 404 read.
          dropped.push(path);
        } else if (res.status === 'fulfilled' && openNow.has(path)
          && (isStaleLanding(workspaceId, path, seqOf(i)) || isStaleFind(workspaceId, path, seqOf(i)))) {
          survivors.push(openNow.get(path)!);
          surviving.push(path);
        } else if (res.status === 'fulfilled') {
          survivors.push({
            path,
            content: res.value,
            savedContent: res.value,
            isDirty: false,
            pendingFileContent: null,
          });
          surviving.push(path);
          landed.push({ path, seq: seqOf(i) });
          // Found on this branch: an own delete it outlived is over, as in addTab.
          if (workspaceIdRef.current === workspaceId) forgetOwnDelete(path, opened.get(i)?.issuedAt ?? issuedAt);
        } else {
          const err = res.reason;
          if (err instanceof WorkspaceApiError && err.status === 404 && openNow.has(path)) {
            // Open and clean: deleted while the route was away. The notice says
            // so; dropping the tab would show "File not found" instead.
            survivors.push(openNow.get(path)!);
            surviving.push(path);
            goneLive.push({ path, seq: seqOf(i) });
          } else if (err instanceof WorkspaceApiError && err.status === 404) {
            dropped.push(path);
          } else if (err instanceof WorkspaceApiError && err.status === 403) {
            denied.push(path);
          } else {
            // Surface the first unexpected failure so the route can show
            // "file-load-failed" rather than misleading "file-missing".
            throw err;
          }
        }
      }

      if (superseded) {
        traceFiles('hydrate:superseded', { readFrom: workspaceId, now: workspaceIdRef.current, surviving });
        return { surviving, dropped, denied, superseded: true };
      }

      // Live tabs that became so while the reads ran stay too.
      for (const [path, live] of liveTabs) {
        survivors.push(live);
        surviving.push(path);
      }
      landed.forEach(({ path, seq }) => markLanded(workspaceId, path, seq));

      if (outranked) {
        // Merge instead of replace: the newer open's tab stays (it may not even
        // be in `prev` yet — `addTab` appends with its own race-safe setter, so
        // it lands on top of this list), and the restored tabs join it in their
        // persisted order. Activation is left alone; the newer open is the
        // user's latest intent and has already claimed it.
        traceFiles('hydrate:outranked-by-open', { readFrom: workspaceId, surviving });
        const restored = new Set(surviving);
        // A denied tab leaves `prev` too: the open that outranked this restore
        // only activated it, and its content may no longer be shown.
        const gone = new Set(denied);
        setOpenTabs((prev) => [...survivors, ...prev.filter((t) => !restored.has(t.path) && !gone.has(t.path))]);
        if (activeTabPathRef.current !== null && gone.has(activeTabPathRef.current)) {
          setActiveTabPath(survivors[survivors.length - 1]?.path ?? null);
        }
        goneLive.forEach(({ path, seq }) => applyReadGone(workspaceId, path, seq, null));
        // Still a completed restore for this key: the strip now holds this
        // branch's tabs, so persistence may resume. Leaving the marker unset was
        // what stopped this branch's tabs from ever being written again.
        hydratedKeyRef.current = hydratedKey;
        return { surviving, dropped, denied, superseded: false };
      }

      setOpenTabs(survivors);
      goneLive.forEach(({ path, seq }) => applyReadGone(workspaceId, path, seq, null));
      // Activate `activePath` if it survived; else last surviving path; else null.
      const requested = activePath && survivors.some((t) => t.path === activePath)
        ? activePath
        : (survivors[survivors.length - 1]?.path ?? null);
      setActiveTabPath(requested);
      hydratedKeyRef.current = hydratedKey;
      return { surviving, dropped, denied, superseded: false };
    } finally {
      releaseChecks();
    }
  }, [workspaceId, workspaceBranch, markLanded, forgetOwnDelete, isOvertakenByOwnDelete, trackExistenceCheck, applyReadGone, isStaleLanding, isStaleFind, isSavingDone, readToOpen, holdIfUnordered]);

  // ── Renderer value bridge → active tab.content ────────────────────────────

  // Renderer fires this on every keystroke. Caching the typed value on the
  // tab is what lets the user switch to another tab and come back without
  // losing in-flight bytes.
  const setActiveTabContent = useCallback((value: string) => {
    const path = activeTabPathRef.current;
    if (!path) return;
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.path === path);
      if (idx < 0) return prev;
      if (prev[idx].content === value) return prev;
      const next = prev.slice();
      next[idx] = { ...next[idx], content: value };
      return next;
    });
  }, []);

  // ── Renderer dirty bridge → active tab.isDirty ────────────────────────────

  const setHasUnsavedFileChanges = useCallback((dirty: boolean) => {
    const path = activeTabPathRef.current;
    if (!path) return;
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.path === path);
      if (idx < 0) return prev;
      if (prev[idx].isDirty === dirty) return prev;
      // A tab someone else deleted keeps its unsaved edits until Close: the
      // viewer that held them unmounts when the notice replaces it, and its
      // cleanup reports "not dirty" — which hid the edits and Copy edits.
      if (!dirty && (prev[idx].deletedBy || deletedPathsRef.current.has(path))) return prev;
      const next = prev.slice();
      next[idx] = { ...next[idx], isDirty: dirty };
      return next;
    });
  }, []);

  // ── Working-tree mutations ────────────────────────────────────────────────

  const createFile = useCallback(async (relativePath: string, content?: string, options?: { ifAbsent?: boolean }) => {
    if (!workspaceId) return;
    await writeFile(workspaceId, relativePath, content ?? '', options);
    // A file created where this session deleted one is not the deleted file:
    // saving it is not re-creating that one (`awaitStillOnBranch`).
    if (workspaceIdRef.current === workspaceId) forgetOwnDelete(relativePath);
    await refreshFileTree();
    bumpFs();
  }, [workspaceId, refreshFileTree, bumpFs, forgetOwnDelete]);

  const createDirectory = useCallback(async (relativePath: string) => {
    if (!workspaceId) return;
    await createDirectoryApi(workspaceId, relativePath);
    await refreshFileTree();
    bumpFs();
  }, [workspaceId, refreshFileTree, bumpFs]);

  const unzipHere = useCallback(async (zipRelativePath: string) => {
    if (!workspaceId) {
      return { extracted: 0, skipped: [], destination: '' };
    }
    const result = await unzipFileApi(workspaceId, zipRelativePath);
    await refreshFileTree();
    bumpFs();
    return {
      extracted: result.extracted.length,
      skipped: result.skipped,
      destination: result.destination,
    };
  }, [workspaceId, refreshFileTree, bumpFs]);

  const uploadFiles = useCallback(async (files: File[], targetDirectory: string) => {
    if (!workspaceId) return;
    for (const file of files) {
      const relativePath = targetDirectory ? `${targetDirectory}/${file.name}` : file.name;
      try {
        await uploadFile(workspaceId, relativePath, file);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Upload failed';
        throw Object.assign(new Error(message), { filename: file.name });
      }
    }
    await refreshFileTree();
    bumpFs();
  }, [workspaceId, refreshFileTree, bumpFs]);

  const clearUploadError = useCallback(
    (target: UploadTarget) => setUploadErrors((current) => withBanner(current, target, null)),
    [],
  );
  const clearUploadNotice = useCallback(
    (target: UploadTarget) => setUploadNotices((current) => withBanner(current, target, null)),
    [],
  );
  /**
   * Retire a tree's "this is happening" notice without touching a RESULT that
   * has already replaced it — a suggestion notice stays until the user
   * dismisses it.
   */
  const clearProgressNotice = useCallback((target: UploadTarget) => {
    setUploadNotices((current) => (
      current.get(target)?.kind === 'progress' ? withBanner(current, target, null) : current
    ));
  }, []);

  // Pending overlay: files/dirs the user dropped but whose server commits
  // haven't echoed back yet. The ref holds the mutable working set the
  // upload pipeline tweaks; the state snapshot is what React renders.
  // `flushPending` copies the ref into a fresh state Map whenever the
  // pipeline wants the renderer to catch up.
  const pendingUploadsRef = useRef<Map<string, PendingEntry>>(new Map());
  const [pendingUploads, setPendingUploads] = useState<Map<string, PendingEntry>>(
    () => new Map(),
  );
  const [uploadProgress, setUploadProgress] = useState<
    { uploaded: number; total: number | null } | null
  >(null);

  const flushPending = useCallback(() => {
    // Snapshot via a new Map so React sees a stable reference change.
    setPendingUploads(new Map(pendingUploadsRef.current));
  }, []);

  const addPending = useCallback((entry: PendingEntry) => {
    pendingUploadsRef.current.set(entry.fullPath, entry);
    flushPending();
  }, [flushPending]);

  const removePending = useCallback((fullPath: string) => {
    if (pendingUploadsRef.current.delete(fullPath)) flushPending();
  }, [flushPending]);

  const clearPendingMatching = useCallback((predicate: (entry: PendingEntry) => boolean) => {
    let changed = false;
    for (const [key, entry] of pendingUploadsRef.current) {
      if (predicate(entry)) {
        pendingUploadsRef.current.delete(key);
        changed = true;
      }
    }
    if (changed) flushPending();
  }, [flushPending]);

  /**
   * Should this upload land on the caller's suggestions branch instead of
   * here? Yes exactly when this branch is protected, the target folder is
   * inside the KB clone, and the per-path ACL says the caller may not write
   * it — the same three short-circuits as `useFileAccess`: drafts are
   * free-for-all, and paths outside the KB are the user's own workspace.
   * (The branch is recovered from the workspace id, which is the encoded
   * branch name for every branch workspace.)
   *
   * A folder the caller cannot READ is not routed anywhere: it throws
   * `UnreadableUploadTargetError`, and the drop is refused up front. The
   * server's read-before-write gate would refuse the same files on the
   * suggestions branch, one by one, after provisioning it. Only a definite
   * "no" refuses — an answer without the field falls through to the server,
   * as an unanswerable question does. A folder directly under a root is left
   * to the server too: a folder drop there starts a new folder, which is the
   * one place the gate lets a person who cannot read the root create.
   */
  const resolveSuggestionRouting = useCallback(
    async (targetDirectory: string): Promise<KnowledgeSuggestionTarget | null> => {
      if (!workspaceId || !kbDirName || !authUser) return null;
      if (!isProtectedBranch(currentBranchModel(), decodeURIComponent(workspaceId))) return null;
      const prefix = `${kbDirName}/`;
      if (!targetDirectory.startsWith(prefix)) return null;
      const repoRelative = targetDirectory.slice(prefix.length);
      if (!repoRelative) return null;
      const access = await fetchFileAccess(workspaceId, repoRelative);
      if (access.canRead === false && repoRelative.includes('/')) {
        throw new UnreadableUploadTargetError(repoRelative);
      }
      if (access.canWrite) return null;
      return ensureKnowledgeSuggestionWorkspace(authUser);
    },
    [workspaceId, kbDirName, authUser],
  );

  const activeUploadsRef = useRef(0);
  // How many dispatches are still running INTO EACH TREE. A progress notice
  // belongs to its tree, not to the dispatch that raised it: the one that
  // settles first must not pull the notice out from under a sibling drop into
  // the same tree that is still waiting on its routing round-trip.
  const activeUploadsByTargetRef = useRef(new Map<UploadTarget, number>());
  const dispatchUpload = useCallback(async (
    input: UploadInput,
    targetDirectory: string,
    uploadTarget: UploadTarget = KNOWLEDGE_UPLOAD_TARGET,
  ) => {
    if (!workspaceId) return;

    // Pin the workspace at dispatch time. A folder upload can take seconds;
    // if the user switches branches mid-flight, the trailing state
    // mutations (setUploadErrors / setIsUploading / setFileTree via
    // refreshFileTree / clearPendingMatching) would clobber the new
    // branch's UI with old-branch results. `isCurrent()` gates every
    // post-await mutation; the workspaceId reset effect above already
    // clears the optimistic refs the moment the switch happens.
    const dispatchWorkspaceId = workspaceId;
    const isCurrent = () => workspaceIdRef.current === dispatchWorkspaceId;

    // ── Say something on the FIRST tick ──
    // Everything below this point can take seconds, and the first
    // suggestion-routed upload of a session takes the longest of all: the ACL
    // read, then a branch created on the server and a workspace cloned for
    // it, then the change request opened. None of that draws a row — a
    // suggestion-routed upload deliberately has no optimistic overlay — so
    // until this notice existed the user dropped a file and watched nothing
    // whatsoever happen, which is indistinguishable from a dead drop target.
    // The SECOND upload finds the branch, the workspace and the request all
    // there and answers at once, which is why the report was "the first
    // showed nothing, the second showed the notice".
    setUploadErrors((current) => withBanner(current, uploadTarget, null));
    setUploadNotices((current) => withBanner(current, uploadTarget, {
      kind: 'progress',
      message: `Adding ${describeUpload(input, targetDirectory)}…`,
    }));
    activeUploadsRef.current += 1;
    const activeHere = activeUploadsByTargetRef.current;
    activeHere.set(uploadTarget, (activeHere.get(uploadTarget) ?? 0) + 1);
    setIsUploading(true);

    // ── Suggestion routing ──
    // An upload into a KB folder the caller may NOT write neither fails nor
    // forces its way in: it lands on their personal suggestions branch and
    // surfaces as a change request — the same review path a typed proposal
    // takes. Resolved up front, because every byte below has to land in the
    // right workspace. If the access question itself cannot be answered,
    // upload normally: the backend's write gate stays the authority and
    // refuses with its own words.
    let suggestion: KnowledgeSuggestionTarget | null = null;
    // A target the caller cannot read: refused below, before any byte moves,
    // with the server's own sentence in the banner.
    let unreadableTarget: UnreadableUploadTargetError | null = null;
    try {
      suggestion = await resolveSuggestionRouting(targetDirectory);
    } catch (err) {
      if (err instanceof UnreadableUploadTargetError) unreadableTarget = err;
      else console.warn('[workspace] suggestion routing check failed:', err);
    }
    // An ordinary upload says what it is doing with ROWS — the optimistic
    // overlay below puts them in the tree within the frame. The progress
    // notice was only covering the wait for this answer, so it goes now
    // rather than flashing over the rows for the length of the upload.
    // Only when this is the only drop this tree is waiting on: a sibling
    // upload into the same tree may still be mid-routing, and its progress
    // notice is the only thing it has to show.
    if (!suggestion && isCurrent() && (activeHere.get(uploadTarget) ?? 0) <= 1) {
      clearProgressNotice(uploadTarget);
    }
    const uploadWorkspaceId = suggestion?.workspaceId ?? workspaceId;
    // No optimistic tree overlay for a suggestion-routed upload: the files
    // will never appear in THIS branch's tree — they surface as suggestion
    // rows instead (announced optimistically below, so they show the moment
    // the bytes land rather than when the server's diff catches up).
    const optimistic = suggestion === null;
    const suggestionPrefix = suggestion ? `${suggestion.kbDirName}/` : null;
    /** Repo-relative paths of the files that LANDED on the suggestions branch. */
    const suggestedRepoPaths: string[] = [];

    // Batch mode collapses N per-file pushes into one end-of-burst push
    // via `POST /flush` — mirrors the recursive folder-delete batch.
    // Folder drops / folder-picker / multi-file pickers go through batch;
    // a single-file pick stays on the legacy 1-commit-1-push path so the
    // 1-file UX is exactly as fast as before (no extra `/flush` RTT).
    const isBatch =
      input.kind === 'items'
      || input.kind === 'paths'
      || (input.kind === 'files' && input.files.length > 1);

    // Track tree shape we discover as we walk so we can preserve empty
    // subdirectories. `discoveredDirs` = every directory the walker yielded;
    // `fileAncestors` = every prefix of every uploaded file's relative path.
    // `emptyDirs = discoveredDirs − fileAncestors` after the walk completes.
    const discoveredDirs = new Set<string>();
    const fileAncestors = new Set<string>();
    const fullPath = (rel: string) =>
      targetDirectory ? `${targetDirectory}/${rel}` : rel;
    const recordFileAncestors = (rel: string) => {
      const parts = rel.split('/');
      for (let i = 1; i < parts.length; i++) {
        fileAncestors.add(parts.slice(0, i).join('/'));
      }
    };

    let uploaded = 0;
    let total: number | null = null;
    let abort = false;
    let firstError: UploadError | null = null;
    // Tracks whether any deferred `createDirectory` (empty-dir preservation)
    // commits landed. Without this, a folder drop containing only empty
    // subdirectories would skip `flushBatch` (`uploaded === 0`) and leave
    // the dir-create commits stranded unpushed locally.
    let deferredDirsQueued = false;

    const setProgress = () => {
      setUploadProgress({ uploaded, total });
    };

    const recordError = (filename: string, err: unknown) => {
      if (firstError) return;
      const reason = err instanceof Error ? err.message : 'Upload failed';
      // The status, not the wording, decides what we tell the user to do
      // next: the backend is free to rephrase "you can't write here" without
      // the banner quietly starting to give the wrong advice.
      const status = err instanceof WorkspaceApiError ? err.status : undefined;
      // The NAME, not the workspace path: the banner's first line is what the
      // user dropped. A path is what produced "Couldn't add knowledge-base/K…"
      // — a line so long the reason behind it never fitted on screen.
      firstError = { filename: fileNameOf(filename), reason, status };
      abort = true;
    };

    // Concurrency-bounded upload pump. Producer pushes UploadItems; workers
    // pull and upload. We don't use a queue + N worker promises because we
    // also want the producer to suspend when the queue is saturated, so we
    // model the cap as a semaphore.
    const inFlight: Promise<void>[] = [];

    const uploadOne = async (file: File, relativePath: string): Promise<void> => {
      const path = fullPath(relativePath);
      if (optimistic) {
        addPending({ fullPath: path, type: 'file' });
        // Pre-register the file's directory ancestors so the dropped
        // structure flashes in immediately, before any commits land.
        for (const ancestor of fileAncestors) {
          const ancestorFull = fullPath(ancestor);
          if (!pendingUploadsRef.current.has(ancestorFull)) {
            addPending({ fullPath: ancestorFull, type: 'directory' });
          }
        }
      }
      try {
        await uploadFile(uploadWorkspaceId, path, file, { defer: isBatch });
        uploaded += 1;
        if (suggestion) {
          suggestedRepoPaths.push(
            suggestionPrefix && path.startsWith(suggestionPrefix)
              ? path.slice(suggestionPrefix.length)
              : path,
          );
        }
        setProgress();
        // Don't remove the pending entry here — the server commit has
        // landed but the file tree hasn't been refreshed yet, so removing
        // would briefly hide the file in the explorer. Reconciliation
        // happens after the final refresh in the `finally` block below.
      } catch (err) {
        recordError(path, err);
        // On failure, remove the pending entry so the failed file
        // disappears from the explorer rather than lingering as a ghost.
        removePending(path);
      }
    };

    const runWithCap = async (file: File, relativePath: string) => {
      while (inFlight.length >= UPLOAD_CONCURRENCY) {
        await Promise.race(inFlight);
      }
      const p = uploadOne(file, relativePath).finally(() => {
        const idx = inFlight.indexOf(p);
        if (idx >= 0) inFlight.splice(idx, 1);
      });
      inFlight.push(p);
    };

    const consume = async (item: DroppedItem) => {
      // OS-generated noise (`.DS_Store`, `__MACOSX/…`, `._*`) shouldn't be
      // committed to the KB — silently skip, mirroring the unzip route's
      // existing filter. Applied here so all three input modes share the
      // same rule.
      if (isUploadNoise(item.relativePath)) return;
      if (item.kind === 'dir') {
        discoveredDirs.add(item.relativePath);
        const dirFull = fullPath(item.relativePath);
        if (optimistic && !pendingUploadsRef.current.has(dirFull)) {
          addPending({ fullPath: dirFull, type: 'directory' });
        }
        return;
      }
      if (total === null) total = 1; else total += 1;
      setProgress();
      recordFileAncestors(item.relativePath);
      await runWithCap(item.file, item.relativePath);
    };

    try {
      // Refused before any byte moves: the banner carries the server's own
      // sentence and the 403 its gate would have answered, so the next-step
      // advice is the same one a refused single file gets. The `finally`
      // below shows it and settles the counters.
      if (unreadableTarget) {
        firstError = { filename: describeUploaded(input), reason: unreadableTarget.message, status: 403 };
        return;
      }
      if (input.kind === 'files') {
        const files = input.files.filter((f) => !isUploadNoise(f.name));
        total = files.length;
        setProgress();
        for (const file of files) {
          if (abort) break;
          await runWithCap(file, file.name);
        }
      } else if (input.kind === 'paths') {
        const items = input.items.filter((it) => !isUploadNoise(it.relativePath));
        total = items.length;
        setProgress();
        for (const it of items) {
          if (abort) break;
          recordFileAncestors(it.relativePath);
          await runWithCap(it.file, it.relativePath);
        }
      } else {
        // kind === 'items': lazy walk a snapshot of FileSystemEntry. Uploads
        // start on the first yielded file so the UI doesn't wait for full
        // enumeration.
        for await (const item of walkEntries(input.entries)) {
          if (abort) break;
          await consume(item);
        }
      }
      // Drain remaining in-flight uploads.
      while (inFlight.length > 0) {
        await Promise.race(inFlight);
      }

      // Empty-dir preservation: every directory the walker discovered that
      // didn't end up with a file under it needs an explicit createDirectory
      // call so its `.gitkeep` is committed. Skipped on error so we don't
      // half-commit a broken drop.
      if (!firstError && input.kind === 'items') {
        const emptyDirs: string[] = [];
        for (const dir of discoveredDirs) {
          if (!fileAncestors.has(dir)) emptyDirs.push(dir);
        }
        for (const rel of emptyDirs) {
          const path = fullPath(rel);
          try {
            await createDirectoryApi(uploadWorkspaceId, path, { defer: isBatch });
            if (isBatch) deferredDirsQueued = true;
          } catch (err) {
            recordError(path, err);
            break;
          }
        }
      }

      // End-of-batch checkpoint: push every commit accumulated above in
      // a single round-trip to origin and trigger one `fs-tree-changed`
      // server-side. Skipped on error so we don't try to push a half-
      // committed batch — the local commits sit unpushed until the next
      // save on this branch catches up, exactly like the folder-delete
      // batch's failure mode. The `deferredDirsQueued` arm covers the
      // empty-folders-only drop where `uploaded === 0` but we still
      // queued one or more deferred dir-create commits that need pushing.
      if (isBatch && !firstError && (uploaded > 0 || deferredDirsQueued)) {
        try {
          await flushBatch(uploadWorkspaceId, targetDirectory || '.');
        } catch (err) {
          recordError(targetDirectory || '.', err);
        }
      }

      // Suggestion-routed upload: the files are committed and pushed on the
      // caller's suggestions branch — now make sure the change request that
      // carries them to the owners exists, tell every listener the request
      // list changed (the tree's suggestion rows come from it), and say
      // where the files went. Silence here would be indistinguishable from
      // a failed upload: nothing appears where the user dropped them.
      if (suggestion && !firstError && (uploaded > 0 || deferredDirsQueued)) {
        try {
          const cr = await ensureKnowledgeChangeRequest(suggestion, authUser?.name ?? 'Someone');
          // Announce the rows OPTIMISTICALLY: the client just committed these
          // files, and the server's touched-path diff can trail the background
          // commit worker by many seconds. The provider merges this until a
          // real fetch covers the paths.
          if (cr && suggestedRepoPaths.length > 0) {
            const touched = new Set([...cr.touchedNodePaths, ...suggestedRepoPaths]);
            window.dispatchEvent(
              new CustomEvent(SUGGESTIONS_OPTIMISTIC_EVENT, {
                detail: { ...cr, touchedNodePaths: [...touched] },
              }),
            );
          }
          window.dispatchEvent(new Event(PR_STALE_EVENT));
          if (isCurrent()) {
            setUploadNotices((current) => withBanner(current, uploadTarget, {
              kind: 'suggestion',
              message:
                "You can't write to that folder, so the upload became a suggestion: " +
                'it is now a change request for the folder’s owners to review. ' +
                // Where the undo is. Without this sentence the notice says a
                // thing happened and nothing about reversing it, and the
                // accent-coloured row it produces says nothing either — which
                // is how an accidental upload came to read as permanent.
                'To take it back, right-click the file and choose Withdraw suggestion.',
            }));
          }
        } catch (err) {
          recordError('change request', err);
        }
      }
    } catch (err) {
      // Walker-level failure (rare — broken entries are skipped inside the
      // walker). Surface as a generic error.
      recordError('upload', err);
    } finally {
      // Workspace-agnostic bookkeeping always runs so the next dispatch
      // sees a clean count. Everything below it is *workspace-shared* UI
      // state — if the user switched branches mid-flight, applying it
      // would clobber the new branch's view with results from the branch
      // they already left. The workspace-change effect already reset the
      // optimistic overlays.
      activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
      const remainingHere = Math.max(0, (activeHere.get(uploadTarget) ?? 1) - 1);
      if (remainingHere === 0) activeHere.delete(uploadTarget);
      else activeHere.set(uploadTarget, remainingHere);
      if (isCurrent()) {
        if (firstError) {
          setUploadErrors((current) => withBanner(current, uploadTarget, firstError));
          // Drop any pending overlay entries that didn't make it — files
          // we already uploaded successfully are removed inside uploadOne.
          clearPendingMatching(() => true);
        }

        const stillRunning = activeUploadsRef.current > 0;
        setIsUploading(stillRunning);
        if (!stillRunning) setUploadProgress(null);
        // A progress notice has nothing left to report once this tree has no
        // upload in flight, and one left behind would sit there forever. The
        // suggestion notice is a RESULT, and stays until dismissed. Scoped to
        // THIS tree so a drop settling in one never blanks another's news.
        if (remainingHere === 0) clearProgressNotice(uploadTarget);

        // One final refresh to reconcile the server tree with whatever
        // committed, then clear pending overlay entries whose real
        // counterparts have arrived. Entries that didn't make it
        // (e.g. refresh raced ahead of a slow commit echo) stay in the
        // overlay until the next SSE-triggered refresh removes them.
        refreshFileTree()
          .then((tree) => {
            if (!isCurrent()) return;
            if (tree) {
              const realPaths = collectPaths(tree);
              clearPendingMatching((entry) => realPaths.has(entry.fullPath));
            }
            bumpFs();
          })
          .catch((err) => {
            console.warn('[workspace] post-upload tree refresh failed:', err);
          });
      }
    }
  }, [
    workspaceId, refreshFileTree, bumpFs,
    addPending, removePending, clearPendingMatching,
    resolveSuggestionRouting, authUser, clearProgressNotice,
  ]);

  const deleteEntry = useCallback(async (relativePath: string) => {
    if (!workspaceId) return;
    // Pin the workspace at delete time. A recursive folder delete is N
    // per-file commits + one push — multiple seconds. If the user
    // switches branches mid-flight, the post-await mutations below
    // would clobber the new branch's tree / tabs with state from the
    // old branch's delete. `isCurrent()` gates every state mutation
    // after the await; the workspace-change reset effect already
    // clears `pendingDeletePathsRef` on its own.
    const deleteWorkspaceId = workspaceId;
    const isCurrent = () => workspaceIdRef.current === deleteWorkspaceId;

    // Tab sweep: close every tab whose path matches the deleted path or starts
    // with `deletedPath + '/'` (directory delete). If any swept tab is dirty,
    // confirm once with all affected filenames before proceeding.
    const isDeleted = (path: string) => pathUnderRoot(path, relativePath);
    const toClose = openTabsRef.current.filter((t) => isDeleted(t.path));
    const dirty = toClose.filter((t) => t.isDirty);
    if (dirty.length > 0) {
      const { confirmed } = await confirm({
        title: 'Unsaved changes',
        message: UNSAVED_TABS_BULK_WARNING(dirty.map((t) => displayFileName(t.path, kbDirName))),
        confirmLabel: 'Close anyway',
        destructive: true,
      });
      if (!confirmed) return false;
      // The question waited on the person; the workspace may have moved on.
      if (!isCurrent()) return false;
    }
    // Optimistic tree removal. A folder delete on the server takes 2-3s
    // (N per-file commits batched into one push) — without optimism the
    // explorer freezes for that whole time and the user assumes nothing
    // happened. Snapshot first so we can roll back on failure. Mark the
    // path as pending so any mid-delete `refreshFileTree` (triggered by
    // per-file `file-changed` SSE events) also prunes it — otherwise the
    // folder would reappear with a partial child list each refresh.
    const treeSnapshot = fileTreeRef.current;
    pendingDeletePathsRef.current.add(relativePath);
    const inFlightHere = deletesInFlightRef.current.get(deleteWorkspaceId) ?? new Set<string>();
    inFlightHere.add(relativePath);
    deletesInFlightRef.current.set(deleteWorkspaceId, inFlightHere);
    setFileTree((prev) => pruneTreeAt(prev, relativePath));
    bumpFs();
    try {
      await deleteFileApi(workspaceId, relativePath);
    } catch (err) {
      inFlightHere.delete(relativePath);
      if (!isCurrent()) throw err;
      pendingDeletePathsRef.current.delete(relativePath);
      // Roll back the optimistic prune, then reconcile with whatever
      // partial state actually landed (a mid-batch failure leaves the
      // early files deleted and the rest intact).
      setFileTree(treeSnapshot);
      bumpFs();
      await refreshFileTree();
      throw err;
    }
    // Recorded for the workspace the delete ran on even once the person has
    // switched away: a save or Reject still waiting on that workspace's read
    // must not re-create the file (`awaitStillOnBranch`).
    const confirmedHere = deleteConfirmedOrderRef.current.get(deleteWorkspaceId) ?? new Map<string, number>();
    confirmedHere.set(relativePath, ++orderRef.current);
    deleteConfirmedOrderRef.current.set(deleteWorkspaceId, confirmedHere);
    inFlightHere.delete(relativePath);
    if (!isCurrent()) return;
    pendingDeletePathsRef.current.delete(relativePath);
    ownDeletesRef.current.set(relativePath, Date.now());
    // Before the tabs go: closing them unmounts the editor, whose lock
    // cleanup writes its buffer back through `saveFile` — which, unguarded,
    // re-created the file this delete just removed. The set drops each path
    // once its tab has closed.
    for (const t of openTabsRef.current) {
      if (isDeleted(t.path)) deletedPathsRef.current.add(t.path);
    }
    // Close tabs only after the server confirmed — keeps tab content +
    // cursor position intact on the rollback path. Read the strip as it is
    // NOW: tabs may have opened or closed while the delete ran.
    const tabsNow = openTabsRef.current;
    const activePath = activeTabPathRef.current;
    const closedActive = activePath !== null && isDeleted(activePath);
    let newActivePath = activePath;
    if (tabsNow.some((t) => isDeleted(t.path))) {
      const survivingTabs = tabsNow.filter((t) => !isDeleted(t.path));
      setOpenTabs(survivingTabs);
      if (closedActive) {
        // The tab that is left, as closing a tab picks it: the nearest
        // survivor to the left of the closed one, else to its right.
        const idx = tabsNow.findIndex((t) => t.path === activePath);
        const left = tabsNow.slice(0, Math.max(idx, 0)).reverse().find((t) => !isDeleted(t.path));
        const right = tabsNow.slice(idx + 1).find((t) => !isDeleted(t.path));
        newActivePath = (left ?? right)?.path ?? null;
        setActiveTabPath(newActivePath);
      }
    }
    // No final refreshFileTree() — the optimistic prune already matches
    // server state. The backend's end-of-batch `fs-tree-changed` SSE
    // event triggers a refresh anyway as belt-and-suspenders. No second
    // `bumpFs()` either — the optimistic bump above already counted.
    //
    // The address is the caller's to move (the file page trusts only the
    // URL), so say whether the file on screen went and what is on screen now.
    const result: DeleteEntryResult = { closedActive, newActivePath };
    return result;
  }, [workspaceId, kbDirName, refreshFileTree, bumpFs, confirm]);

  const reloadTabFromDisk = useCallback(async (relativePath: string) => {
    if (!workspaceId) return;
    const exists = openTabsRef.current.some((t) => t.path === relativePath);
    if (!exists) return;
    // Capture the workspace this reload was issued for. The `await readFile`
    // below yields to the event loop, during which the user may switch
    // branches (workspaceIdRef.current changes). Applying old-branch bytes
    // to a new-branch tab would silently corrupt the buffer.
    const expectedWorkspaceId = workspaceId;
    const read = readFile(expectedWorkspaceId, relativePath);
    // Until this read answers, `saveFile` waits on it: a 404 marks the tab
    // deleted, and an editor unmounting meanwhile must not write it back.
    const seq = trackExistenceCheck(expectedWorkspaceId, relativePath, read);
    try {
      const fresh = await read;
      // The caller (e.g. Edit-click) assumes the tab was clean when it asked
      // us to reload — if it isn't anymore, the user's newer state wins.
      applyReadBytes(expectedWorkspaceId, relativePath, seq, fresh);
    } catch (err) {
      if (workspaceIdRef.current !== expectedWorkspaceId) return;
      if (err instanceof WorkspaceApiError && err.status === 404) {
        // The file vanished before the reload answered (an Edit click, a sent
        // proposal). Dropping the tab here moved the active tab under an
        // address that still named this file, and the page waited on it for
        // good. Say what happened instead, keeping any unsaved edits; Close
        // is the person's.
        applyReadGone(expectedWorkspaceId, relativePath, seq, null);
        return;
      }
      console.warn(`[workspace] reloadTabFromDisk failed for "${relativePath}":`, err);
      throw err;
    }
  }, [workspaceId, applyReadGone, trackExistenceCheck, applyReadBytes]);

  /**
   * The guard before every write to a file an open tab holds (`saveFile`,
   * `rejectPendingContent`): throws when someone else deleted it, and
   * otherwise answers with the newest bytes a read waited on found.
   *
   * Someone else deleted this file: the editor that held its unsaved edits
   * unmounts when the notice replaces it, and its lock cleanup (and the
   * autosave / idle-release timers) persist the buffer — which re-created the
   * deleted file and wiped the notice. A rejected agent change wrote its
   * baseline back the same way. The edits and the agent's version stay on the
   * tab, offered to copy; nothing writes them back unasked.
   *
   * This session's own delete refuses it too: a save waiting here (autosave,
   * idle release, unmount cleanup) can outlive the closed tab, whose
   * `deletedPathsRef` entry goes with it, and would re-create the file.
   * A delete of ours confirmed while it waited refuses it however long the
   * wait: judged on the delete's order, which never expires, not on
   * `isOwnDelete`, which ends OWN_DELETE_WINDOW_MS after the delete. Nor does
   * it end when the person switches branch while it waits: the order is kept
   * per workspace, and the write still goes to `readFrom`; so is a delete of
   * ours still in flight there.
   *
   * `askedAt`: `orderRef` taken when the write was asked for, when that was
   * before this wait (a save queued behind another): a delete of ours
   * confirmed while it queued refuses it too.
   *
   * This guard decides on what the client knows. A delete the client learns
   * of only after it answers is stopped at the write itself: every write
   * through it carries `ifMatch` (the bytes the disk should hold), which the
   * server compares inside the path's turn, so a write that arrives after the
   * file was deleted is refused (409) instead of re-creating it.
   */
  const awaitStillOnBranch = useCallback(async (readFrom: string, relativePath: string, askedAt?: number) => {
    const refuse = () => new Error(`${basename(relativePath)} was deleted from this branch; it was not saved.`);
    const waitOrder = askedAt ?? ++orderRef.current;
    const inFlight = () => [...deletesInFlightRef.current.get(readFrom) ?? []]
      .some((pending) => pathUnderRoot(relativePath, pending));
    const deleted = () => inFlight() || isOvertakenByOwnDelete(readFrom, relativePath, waitOrder)
      || (workspaceIdRef.current === readFrom
        && (deletedPathsRef.current.has(relativePath) || isOwnDelete(relativePath)));
    if (deleted()) throw refuse();
    // A read deciding whether the file still exists is in flight: its answer
    // first, so a 404 it is about to deliver refuses this write too.
    // Its own answer, not the guard set: the tab may have closed meanwhile.
    // The newest check answers for every read in flight before it; one that
    // started while this write waited is waited on too.
    const checkKey = existenceKey(readFrom, relativePath);
    let existenceCheck = existenceChecksRef.current.get(checkKey);
    let found: ExistenceAnswer['found'] = null;
    while (existenceCheck) {
      const answer = await existenceCheck;
      if (isCheckGone(readFrom, relativePath, answer)) throw refuse();
      found = newestOf(found, answer.found, (f) => f.seq);
      const newer = existenceChecksRef.current.get(checkKey);
      existenceCheck = newer !== existenceCheck ? newer : undefined;
    }
    if (deleted()) throw refuse();
    return found;
  }, [isCheckGone, isOwnDelete, isOvertakenByOwnDelete]);

  /**
   * One save of `content` to `relativePath` in `workspaceId`. `editedFrom` is
   * the text `content` was edited from; `onDisk` is what the disk should hold
   * (`SaveLeft`), the same bytes unless a save before this one merged onto a
   * pull. Answers what it left. Refused or failed, it throws, and the tab is
   * unsaved again with `content`: a save that does not land never takes the
   * edits with it (Done marks the tab clean as the editor closes).
   */
  const saveOnce = useCallback(async (
    workspaceId: string,
    relativePath: string,
    content: string,
    editedFrom: string | null,
    onDisk: string | null,
    askedAt: number,
  ): Promise<SaveLeft> => {
    const stillHere = () => workspaceIdRef.current === workspaceId;
    /**
     * The tab's text is a later save's, still queued behind this one: Done
     * marked the tab clean with text other than its saved bytes, and a save
     * of this path was asked for after this one (`lastSaveAskedRef`). That
     * save writes it; this one's landing never puts older text over it.
     */
    const heldForLaterSave = (t: OpenTab) => !t.isDirty && t.content !== null && t.content !== t.savedContent
      && (lastSaveAskedRef.current.get(existenceKey(workspaceId, relativePath)) ?? askedAt) > askedAt;
    try {
      return await writeOnce();
    } catch (err) {
      if (stillHere()) {
        setOpenTabs((prev) => {
          const idx = prev.findIndex((t) => t.path === relativePath);
          // Edits made since are newer than the refused ones: typing, or a
          // later Done's text, which its own save puts back if refused too.
          if (idx < 0 || prev[idx].isDirty || heldForLaterSave(prev[idx])) return prev;
          const next = prev.slice();
          next[idx] = withEditsBack(prev[idx]);
          return next;
        });
      }
      throw err;
    }

    /**
     * The tab with the refused save's edits on it again, on the baseline the
     * tab holds NOW. `content` was edited from `editedFrom`; a `file-changed`
     * read that landed before the write was sent, or the read after a refused
     * write (`endWrite`), may have moved the tab's saved bytes to a pulled
     * commit (the tab was clean, Done had marked it so). Putting `content` back over those bytes as it was would make
     * the edits look based on the pull, and the next save would write them
     * over it. So the edits are merged onto the pulled bytes, as that read
     * merges onto a tab that was dirty, with the same banner; when they
     * collide, the tab keeps the pulled bytes and says the edits were
     * discarded.
     */
    function withEditsBack(t: OpenTab): OpenTab {
      const baseline = t.savedContent;
      if (editedFrom === null || baseline === null || baseline === editedFrom) {
        return { ...t, content, isDirty: true };
      }
      const merged = threeWayMerge(editedFrom, content, baseline);
      if (merged === null) return takePulledOverEdits(t, baseline, 'discarded');
      return {
        ...t,
        content: merged,
        isDirty: merged !== baseline,
        // Edits the pulled commit already holds leave nothing to save, and
        // nothing was merged: no banner, as the `file-changed` merge decides.
        changedOnBranch: merged !== baseline ? 'merged' : null,
        remoteRevision: (t.remoteRevision ?? 0) + 1,
      };
    }

    async function writeOnce(): Promise<SaveLeft> {
      const found = await awaitStillOnBranch(workspaceId, relativePath, askedAt);
      // What the disk holds: what the save before this one left, or newer
      // bytes a read waited on found there. Bytes from a read older than a
      // write or bytes landed since are not what the disk holds.
      const onDiskNow = found && found.bytes !== onDisk
        && !isStaleLanding(workspaceId, relativePath, found.seq) ? found.bytes : onDisk;
      // The disk holds other bytes than `content` was edited from: a commit
      // pulled from the git host (the `file-changed` read merges the tab's
      // edits onto it), or the merge a save before this one wrote onto one.
      // Writing `content` as it was would overwrite that commit, so the edits
      // are merged onto it here too, measured from the text they were made
      // from; when they collide the tab has given them up, and nothing is
      // written.
      let toWrite = content;
      let mergedOntoPull = false;
      // What the disk must still hold for the write to land (`ifMatch`). A tab
      // with no saved bytes expects nothing, and writes unconditionally.
      let expected = editedFrom === null ? onDisk : onDiskNow;
      if (editedFrom !== null && onDiskNow !== null && onDiskNow !== editedFrom) {
        const merged = threeWayMerge(editedFrom, content, onDiskNow);
        const pulled = onDiskNow;
        // The edits still in the next save's text: the pull holds them, or
        // they were given up and are still measured from where they began.
        const left: SaveLeft = { onDisk: pulled, editBase: merged === null ? editedFrom : content };
        if (merged === null || merged === pulled) {
          // The tab shows the pulled bytes and says what became of the edits.
          // The `file-changed` read cannot always say it: Done marks the tab
          // clean as the editor closes, so that read took the bytes as onto a
          // clean tab, silently.
          // The tabs are another branch's once the person switched while this
          // waited: one at the same path holds that branch's file, not this one.
          if (!stillHere()) return left;
          setOpenTabs((prev) => {
            const idx = prev.findIndex((t) => t.path === relativePath);
            if (idx < 0) return prev;
            const t = prev[idx];
            // Edits made since (Edit again, typing) are the person's newest.
            if (t.isDirty || (t.savedContent !== editedFrom && t.savedContent !== pulled)) return prev;
            const next = prev.slice();
            if (heldForLaterSave(t)) {
              // A later Done's text, which the save queued behind this one
              // merges onto the pull from `left.editBase` at its write. The
              // tab shows that merge now, as the save will write it, so an
              // Edit before it lands types on the pull, never on text without
              // it; when they collide, that save will give them up too. A
              // `file-changed` read that already moved the tab onto the pull
              // merged that text onto it: it stays as it is.
              if (t.savedContent === pulled) return prev;
              const carried = threeWayMerge(left.editBase, t.content!, pulled);
              next[idx] = carried === null
                ? takePulledOverEdits(t, pulled, 'discarded')
                : {
                  ...t,
                  content: carried,
                  savedContent: pulled,
                  changedOnBranch: carried !== pulled ? 'merged' : t.changedOnBranch ?? null,
                  remoteRevision: (t.remoteRevision ?? 0) + 1,
                };
              return next;
            }
            // Edits the pull holds already add no banner, and take none away:
            // a save before this one may have merged, and said so.
            next[idx] = takePulledOverEdits(t, pulled, merged === null ? 'discarded' : t.changedOnBranch ?? null);
            return next;
          });
          return left;
        }
        toWrite = merged;
        mergedOntoPull = true;
        expected = pulled;
      }
      // The gate at the write: the server writes only if the file still holds
      // `expected`, compared inside the path's turn, and answers 409 otherwise.
      // A file deleted after the checks above reads there as empty, so this
      // write is refused rather than re-creating it. A tab with no saved bytes
      // has nothing to expect, and writes unconditionally as before.
      const sent = beginWrite(workspaceId, relativePath);
      // While it is on its way no read of the file lands; one that answered
      // meanwhile, or was sent before it settled, is read again after it,
      // whether it lands or is refused (`holdIfUnordered`, `endWrite`). That
      // read, sent after the write, brings a commit pulled on top of it or a
      // delete since as any change does. A write whose answer never came is
      // read again after it too: it may have landed, and that read, finding
      // the edits on disk, takes them as saved (`refetchOpenTab`).
      let readAfter: Promise<string> | undefined;
      let outcome: WriteOutcome = 'unanswered';
      try {
        await writeFile(workspaceId, relativePath, toWrite, expected !== null ? { ifMatch: expected } : undefined);
        outcome = 'landed';
        markWritten(workspaceId, relativePath, sent);
      } catch (err) {
        outcome = failedWriteOutcome(err);
        throw err;
      } finally {
        readAfter = endWrite(workspaceId, relativePath, 'save', outcome);
      }
      const wrote: SaveLeft = { onDisk: toWrite, editBase: content };
      if (!stillHere()) return wrote;
      // A 404 that landed before the write was sent marked the tab deleted,
      // and the write landed after it: the file is read again, and the
      // notice goes if the file is there.
      if (deletedPathsRef.current.has(relativePath)) {
        readAfter ??= rereadAfterWrite(workspaceId, relativePath, sent, 'save', true);
      }
      // Update the matching tab: its on-disk baseline is now what was written.
      // A save that merged onto a pulled commit keeps the banner: the person
      // has not seen it yet. Its text is not the editor's, which an autosave
      // leaves open, so the editor reloads it; otherwise its next save writes
      // over the pull.
      // A dirty tab's text is the editor's newest: what the person typed while
      // this write was on its way (an autosave leaves the editor open). It
      // stays, unsaved: as it is when nothing was merged (the editor holds it
      // already) or when the `file-changed` read merged it onto this pull
      // before the write was sent (`afterWrite`); otherwise merged onto the written bytes, and when
      // it collides with the pull it is given up, and the banner says so, as
      // that read decides for edits that collide.
      setOpenTabs((prev) => {
        const idx = prev.findIndex((t) => t.path === relativePath);
        if (idx < 0) return prev;
        const next = prev.slice();
        next[idx] = afterWrite(next[idx]);
        return next;
      });
      bumpFs();
      // Read again after the write: the save leaves what that read found, a
      // commit pulled on top of it, so a save queued behind this one expects
      // those bytes, measuring its edits from this one's text onto them. A
      // 404 or a failed read leaves the write's bytes: the tab's notice, or
      // the gate at the next write, decides.
      if (readAfter) {
        const found = await readAfter.catch(() => undefined);
        if (found !== undefined && found !== toWrite) return { onDisk: found, editBase: content };
      }
      return wrote;

      function afterWrite(t: OpenTab): OpenTab {
        // The tab is marked deleted, by a 404 that landed before this write
        // was sent. It keeps the notice, its text and whether it is unsaved,
        // so Copy edits stays; only its baseline is what this write left, the
        // bytes a re-created file is measured from. The read sent after the
        // write (above) clears the notice if the file is there.
        if (t.deletedBy) return { ...t, savedContent: toWrite };
        // Only a dirty tab holds typing: a clean one's text is the save's,
        // what a `file-changed` read put there, or a later Done's (below).
        // Typing is measured from the
        // text it grew from. When that read moved the tab onto the pull this
        // write merged onto, it merged the edits onto the pull already (onto
        // a tab Done marked clean too), and the editor reloaded with them:
        // what was typed since grew from that, which this write holds, so the
        // tab's text is kept as it is. Measured from the save's own text
        // instead, the pulled bytes a read put in a tab Done had marked clean
        // read as typing that removed the edit, and the next save erased it.
        // A clean tab holding a later Done's text, whose save is queued
        // behind this one, is kept like typing, and stays clean: that save
        // writes it, measuring it from this save's text onto what this one
        // wrote, as here. Replaced by this write's older text, it showed
        // until that save landed, and an Edit meanwhile typed on it.
        const queuedText = heldForLaterSave(t);
        const readMovedTab = mergedOntoPull && expected !== null && t.savedContent === expected;
        const typedFrom = readMovedTab ? toWrite : content;
        const typedSince = (t.isDirty || queuedText) && t.content !== null && t.content !== typedFrom
          ? t.content : null;
        if (typedSince === null) {
          return {
            ...t,
            content: toWrite,
            savedContent: toWrite,
            isDirty: false,
            changedOnBranch: mergedOntoPull ? 'merged' : null,
            ...(mergedOntoPull ? { remoteRevision: (t.remoteRevision ?? 0) + 1 } : {}),
          };
        }
        if (!mergedOntoPull) {
          return { ...t, savedContent: toWrite, isDirty: t.isDirty && typedSince !== toWrite, changedOnBranch: null };
        }
        const kept = threeWayMerge(typedFrom, typedSince, toWrite);
        if (kept === null) return takePulledOverEdits(t, toWrite, 'discarded');
        return {
          ...t,
          content: kept,
          savedContent: toWrite,
          isDirty: t.isDirty && kept !== toWrite,
          changedOnBranch: 'merged',
          remoteRevision: (t.remoteRevision ?? 0) + 1,
        };
      }
    }
  }, [bumpFs, markWritten, beginWrite, endWrite, awaitStillOnBranch, isStaleLanding, rereadAfterWrite]);

  /**
   * Save `content` to the open file at `relativePath`. Saves of one file run
   * one after another (`savesInFlightRef`): each expects on disk what the
   * one before it left there, and measures its edits from the text that one
   * was given (`SaveLeft`) — not from what it wrote, which holds a pull the
   * text never saw. First in line, or behind one that was refused, both are
   * the tab's saved bytes as they were when it was asked for — read then,
   * because by the time it runs the tab may have closed (our own delete), and
   * a save that expected nothing would write unconditionally. Its place in
   * `orderRef` is taken then too, so a delete of ours confirmed while it
   * queued refuses it.
   */
  const saveFile = useCallback(async (relativePath: string, content: string) => {
    if (!workspaceId) return;
    const askedAt = ++orderRef.current;
    const savedWhenAsked = openTabsRef.current.find((t) => t.path === relativePath)?.savedContent ?? null;
    const key = existenceKey(workspaceId, relativePath);
    const before = savesInFlightRef.current.get(key);
    lastSaveAskedRef.current.set(key, askedAt);
    const run = (async () => {
      const left = before ? await before.catch(() => null) : null;
      return saveOnce(
        workspaceId, relativePath, content,
        left ? left.editBase : savedWhenAsked,
        left ? left.onDisk : savedWhenAsked,
        askedAt,
      );
    })();
    savesInFlightRef.current.set(key, run);
    const settle = () => {
      if (savesInFlightRef.current.get(key) === run) {
        savesInFlightRef.current.delete(key);
      }
      if (lastSaveAskedRef.current.get(key) === askedAt) lastSaveAskedRef.current.delete(key);
    };
    run.then(settle, settle);
    await run;
  }, [workspaceId, saveOnce]);

  const clearChangedOnBranch = useCallback((relativePath: string) => {
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.path === relativePath);
      if (idx < 0 || !prev[idx].changedOnBranch) return prev;
      const next = prev.slice();
      next[idx] = { ...next[idx], changedOnBranch: null };
      return next;
    });
  }, []);

  const moveEntry = useCallback(async (oldPath: string, newPath: string) => {
    if (!workspaceId) return;
    await moveEntryApi(workspaceId, oldPath, newPath);
    // Switched branch meanwhile: the tabs at these paths are the other branch's.
    if (workspaceIdRef.current !== workspaceId) return;
    forgetOwnDelete(newPath);
    // Rewrite all matching tab paths in place — exact match OR directory prefix.
    const oldPrefix = oldPath + '/';
    setOpenTabs((prev) => prev.map((t) => {
      if (t.path === oldPath) return { ...t, path: newPath };
      if (t.path.startsWith(oldPrefix)) return { ...t, path: newPath + t.path.slice(oldPath.length) };
      return t;
    }));
    if (activeTabPathRef.current === oldPath) {
      setActiveTabPath(newPath);
    } else if (activeTabPathRef.current && activeTabPathRef.current.startsWith(oldPrefix)) {
      setActiveTabPath(newPath + activeTabPathRef.current.slice(oldPath.length));
    }
    await refreshFileTree();
    bumpFs();
  }, [workspaceId, refreshFileTree, bumpFs, forgetOwnDelete]);

  // ── Pending-content (agent edits) — routed to active tab ──────────────────

  const setPendingContent = useCallback((content: string) => {
    const path = activeTabPathRef.current;
    if (!path) return;
    const active = openTabsRef.current.find((t) => t.path === path);
    if (!active || active.content === null) return;
    if (!contentChanged(active.content, content)) {
      // No diff — clear any stale pending and bail.
      setOpenTabs((prev) => prev.map((t) => (t.path === path ? { ...t, pendingFileContent: null } : t)));
      return;
    }
    setOpenTabs((prev) => prev.map((t) => (t.path === path ? { ...t, pendingFileContent: content } : t)));
  }, []);

  const acceptPendingContent = useCallback(async () => {
    if (!workspaceId) return;
    const path = activeTabPathRef.current;
    if (!path) return;
    const active = openTabsRef.current.find((t) => t.path === path);
    if (!active || active.pendingFileContent === null) return;
    const content = active.pendingFileContent;
    // The agent's bytes were already flushed to disk by its tool call, so
    // accepting means: align both `content` and `savedContent` with that.
    // A read issued before the agent wrote may still answer with the bytes
    // from before; the accepted write orders it out like a save of ours.
    markWritten(workspaceId, path);
    setOpenTabs((prev) => prev.map((t) => (
      t.path === path
        ? { ...t, content, savedContent: content, pendingFileContent: null, isDirty: false }
        : t
    )));
  }, [workspaceId, markWritten]);

  const rejectPendingContent = useCallback(async () => {
    if (!workspaceId) return;
    const path = activeTabPathRef.current;
    if (!path) return;
    const active = openTabsRef.current.find((t) => t.path === path);
    // Reject means: roll back to the on-disk baseline before the agent wrote.
    // savedContent holds that baseline; if it's null, fall back to content.
    const baseline = active?.savedContent ?? active?.content ?? null;
    if (!active || baseline === null) return;
    await awaitStillOnBranch(workspaceId, path);
    // The gate at the write: the disk holds the agent's version (its tool
    // call wrote it), so the baseline is written only over that. A file
    // deleted after the check above reads there as empty, and the server
    // refuses (409) instead of re-creating it with the baseline; the agent's
    // version stays on the tab.
    const agentVersion = active.pendingFileContent;
    const sent = beginWrite(workspaceId, path);
    let outcome: WriteOutcome = 'unanswered';
    try {
      await writeFile(workspaceId, path, baseline, agentVersion !== null ? { ifMatch: agentVersion } : undefined);
      outcome = 'landed';
      markWritten(workspaceId, path, sent);
    } catch (err) {
      outcome = failedWriteOutcome(err);
      throw err;
    } finally {
      // Refused, it wrote nothing: the read after it leaves the agent's
      // version on review. Unanswered, it may have landed: the file is read
      // again, and the agent's version stays on review only if the disk
      // still holds it (`OwnWrite`).
      void endWrite(workspaceId, path, 'reject', outcome);
    }
    // Switched branch meanwhile: a tab at `path` now is the other branch's.
    if (workspaceIdRef.current !== workspaceId) return;
    // A 404 that landed before the write was sent marked the tab deleted,
    // and the write landed after it: the file is read again, and that read
    // ends the notice and the preview if the file is there (`refetchOpenTab`).
    if (deletedPathsRef.current.has(path)) void rereadAfterWrite(workspaceId, path, sent, 'reject');
    setOpenTabs((prev) => prev.map((t) => {
      if (t.path !== path) return t;
      // Marked deleted before the write was sent (above): the agent's
      // version stays with the notice, for Copy agent's version, until the
      // read after the write says otherwise; only the baseline is what this
      // write left. No read that answered while the write was on its way
      // lands (`holdIfUnordered`).
      if (t.deletedBy) return { ...t, savedContent: baseline };
      return { ...t, content: baseline, savedContent: baseline, pendingFileContent: null, isDirty: false };
    }));
    bumpFs();
  }, [workspaceId, bumpFs, markWritten, beginWrite, endWrite, awaitStillOnBranch, rereadAfterWrite]);

  // ── fsRevision invalidation ───────────────────────────────────────────────

  // When the working tree mutates, refetch the active tab's bytes in the
  // background and swap only if they actually changed. Inactive non-dirty
  // tabs are nulled so re-activating them triggers a refetch. Dirty tabs are
  // never touched — that's the user's in-flight work — nor are pending agent
  // previews, whose bytes are the baseline being reviewed.
  //
  // **Why we don't null the active tab too** — nulling it would unmount the
  // renderer until the eager refetch resolves (FileViewer early-returns when
  // `openFileContent === null`). On a save-induced bump that's a visible
  // flicker: the file briefly disappears, then the renderer remounts. By
  // keeping the active tab's current bytes in place and only swapping on a
  // genuine diff, the user sees a stable view when bytes haven't changed,
  // and a clean swap when they have.
  const prevFsRevisionRef = useRef(0);
  useEffect(() => {
    if (fsRevision === prevFsRevisionRef.current) return;
    prevFsRevisionRef.current = fsRevision;
    if (fsRevision === 0) return;

    const activePath = activeTabPathRef.current;
    const activeBeforeInvalidation = openTabsRef.current.find((t) => t.path === activePath);
    const activeIsDirty = activeBeforeInvalidation?.isDirty ?? false;
    const activeIsDeleted = !!activeBeforeInvalidation?.deletedBy;

    // Null inactive non-dirty tabs so re-activating them triggers a refetch.
    // The active tab keeps its current content — the eager refetch below
    // swaps it only if the bytes actually changed. A deleted tab keeps what
    // it has: there is nothing left to refetch. So does a pending agent preview:
    // its bytes are the baseline Reject writes back, and no read may replace
    // them (`applyReadBytes`), so nulled they would stay on "Opening" for good.
    // Nor does Done's text whose save is on its way (`isSavingDone`): nulled,
    // the tab would reopen on the disk's bytes before the save wrote it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenTabs((prev) => prev.map((t) => {
      if (t.isDirty || t.deletedBy || t.pendingFileContent !== null || t.path === activePath) return t;
      if (workspaceId && isSavingDone(workspaceId, t)) return t;
      return { ...t, content: null, savedContent: null };
    }));

    if (activePath && workspaceId && !activeIsDirty && !activeIsDeleted) {
      // Snapshot the workspace and the tab's content fingerprint at issue
      // time. `readFile` yields to the event loop — while it's in flight
      // the user can switch branches, switch active tabs, or start typing,
      // any of which means applying the fetched bytes would clobber
      // newer state. Re-check inside the updater before mutating.
      const expectedWorkspaceId = workspaceId;
      const baselineContent = activeBeforeInvalidation?.content ?? null;
      const baselineSavedContent = activeBeforeInvalidation?.savedContent ?? null;
      const read = readFile(expectedWorkspaceId, activePath);
      // The editor's write-back waits on this read too: a 404 it is about
      // to deliver refuses the write instead of re-creating the file.
      const seq = trackExistenceCheck(expectedWorkspaceId, activePath, read);
      read.then((content) => {
        if (activeTabPathRef.current !== activePath) return;
        // Beyond the shared guards: the baseline moved out from under us
        // (e.g. saveFile already updated it synchronously). Anything other
        // than "still the buffer we issued the read against" means newer
        // state wins.
        applyReadBytes(expectedWorkspaceId, activePath, seq, content, (t) => (
          t.content === baselineContent && t.savedContent === baselineSavedContent
        ));
      }).catch((err) => {
        if (workspaceIdRef.current !== expectedWorkspaceId) return;
        if (err instanceof WorkspaceApiError && err.status === 404) {
          // Closing the tab here moved the active tab while the address kept
          // naming this file — the page then waited on "Opening …" for good.
          // A delete of our own closes it (and moves the address) itself;
          // anyone else's is said on the page (`markTabDeleted` skips ours).
          applyReadGone(expectedWorkspaceId, activePath, seq, null);
        } else {
          console.error('Failed to refetch active tab content:', err);
        }
      });
    }
  }, [fsRevision, workspaceId, applyReadGone, trackExistenceCheck, applyReadBytes, isSavingDone]);

  // ── Reset hydratedKey when persistenceBranch changes ──────────────────────

  // When the user switches branches, the previously-hydrated key no longer
  // applies. Clear the marker so the auto-persist effect waits for a fresh
  // `hydrateTabs` call before writing localStorage for the new branch.
  //
  // Keyed on `workspaceBranch` — the branch the workspace IS — not on
  // `persistenceBranch`, the branch we're heading for. The two differ for the
  // whole length of a switch, and keying on the destination is what let the
  // old branch's tabs be persisted under the new branch's name.
  useEffect(() => {
    if (!workspaceId || !workspaceBranch) {
      hydratedKeyRef.current = null;
      return;
    }
    const key = `${workspaceId}.${workspaceBranch}`;
    if (hydratedKeyRef.current !== key) {
      hydratedKeyRef.current = null;
    }
  }, [workspaceId, workspaceBranch]);

  // ── Auto-persist tabs to localStorage (debounced) ─────────────────────────

  useEffect(() => {
    if (!workspaceId || !workspaceBranch) return;
    const key = `${workspaceId}.${workspaceBranch}`;
    if (hydratedKeyRef.current !== key) return;

    const handle = window.setTimeout(() => {
      try {
        const payload: PersistedTabState = {
          paths: openTabs.map((t) => t.path),
          activePath: activeTabPath,
        };
        localStorage.setItem(tabsKey(workspaceId, workspaceBranch), JSON.stringify(payload));
      } catch (err) {
        console.warn('Failed to persist tabs:', err);
      }
    }, PERSIST_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [openTabs, activeTabPath, workspaceId, workspaceBranch]);

  const deleteWorkspace = useCallback(async () => {
    if (!workspaceId) return;
    try {
      await deleteWorkspaceApi(workspaceId);
      closeAllTabs();
      // Re-bootstrap on the SAME branch the user was viewing. Without
      // passing `persistenceBranch`, getOrCreateWorkspace falls back to
      // the default branch (`target-company-state`), which silently
      // swaps the user onto a different branch after a delete.
      const branch = persistenceBranchRef.current ?? undefined;
      const { workspace, fileTree: tree } = await getOrCreateWorkspace(branch);
      adoptWorkspace(workspace.id, workspaceBranchOf(workspace.id, branch));
      setKbDirName(workspace.kbDirName);
      setFileTree(tree);
    } catch (err) {
      console.error('Failed to delete workspace:', err);
    }
  }, [workspaceId, closeAllTabs, adoptWorkspace]);

  // ── Live updates: react to other users' / agent's edits ───────────────────
  //
  // When the backend's lock-release commits + pushes a file, the version-control service
  // event bus pushes a `file-changed` event to every session focused on
  // this workspace+branch. We:
  //
  //   1. Refresh the file tree, unless the event says the listing is the
  //      same (`listingUnchanged`); a burst of events shares its requests.
  //   2. For an open tab matching the changed path, refetch the content
  //      and replace the buffer unconditionally. The dirty bit is cleared
  //      because the local buffer is now superseded by what's on disk.
  //
  // **Why we don't filter by "is it our own save"** — when the user's own
  // lock-release fires, the SSE event echoes back to this tab. We refetch,
  // the new content equals `savedContent` (we just wrote it), and the
  // comparison short-circuits the state update entirely (no re-render).
  // Same code path handles "another user changed the file" and "I just
  // saved" without needing to know the current user's id.
  //
  // **Why we don't preserve a dirty buffer** — the alternative is a silent
  // last-write-wins overwrite when this user next acquires the lock and
  // saves: the cached pre-update content + their typing would clobber the
  // teammate's commit. Auto-reloading is louder than silent overwrite and
  // is the right default given how the lock pipeline serialises writes.
  //
  // The bus only delivers workspace-scoped events for the currently
  // focused workspace (set by `EventBusFocusBinder`), so the workspace
  // filter on the handler is belt-and-braces.
  // The async readFile handler below detects a workspace switch that happened
  // after it was subscribed but before its fetch resolved via `workspaceIdRef`
  // (declared with the other refs above, advanced by `adoptWorkspace`) —
  // otherwise a stale resolve would call `setOpenTabs` on the new workspace's
  // tabs, replacing the wrong file's content with bytes from the old branch.

  // Reset the optimistic-overlay state on workspace switch. Without this,
  // pending entries from a partly-uploaded folder on branch A linger in
  // the explorer after the user switches to branch B, and the async
  // dispatchUpload tail can keep mutating these refs for the old
  // workspace. Clearing both refs + the rendered Map together keeps the
  // overlay tied to the workspace it was generated for. The setState in
  // here is the intentional "reset on key change" pattern — the other
  // useEffect in this file uses the same exemption.
  useEffect(() => {
    pendingUploadsRef.current = new Map();
    pendingDeletePathsRef.current = new Set();
    ownDeletesRef.current = new Map();
    ownRestoresRef.current = new Map();
    deletedPathsRef.current = new Set();
    existenceChecksRef.current = new Map();
    treeAbsentCheckedAtRef.current = new Map();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingUploads(new Map());
    // The banners go with them. An upload still routing when the user
    // switches workspaces skips its own cleanup (`isCurrent()` is false by
    // the time it settles, and rightly so — its result belongs to the branch
    // it was dispatched from), so its "Adding …" notice would otherwise sit
    // over the new tree forever, describing a drop into a branch the user has
    // left. Same for an error banner about a file in the old branch.
    setUploadNotices(EMPTY_NOTICES);
    setUploadErrors(EMPTY_ERRORS);
  }, [workspaceId]);

  const bus = useEventBus();
  useEffect(() => {
    if (!bus || !workspaceId) return;
    // Pin the workspaceId at subscription time. The handler closure
    // already captures `workspaceId`, but the in-flight readFile that
    // each invocation kicks off may resolve AFTER the workspace has
    // switched. The check against `workspaceIdRef.current` below
    // discards stale resolves so we never apply old-branch bytes to a
    // new-branch tab.
    const subscribedWorkspaceId = workspaceId;
    // Canonicalise once for every subsequent comparison — see the
    // helper's doc for why the two sides arrive in different
    // encodings. Without this, every feature branch with `/` in the
    // name silently drops every event.
    const subscribedCanon = canonicalizeWorkspaceId(subscribedWorkspaceId);
    // The tree is asked for again only when the event does not rule a change
    // of it out (`listingUnchanged`: an existing file's content changed and
    // nobody's access with it), and a burst of events shares its requests.
    // Stopped with the subscription, so a request queued for this workspace
    // is not made once another one is open.
    const tree = mergedRunner((isLatest) => refreshFileTree(isLatest));
    const refreshTree = tree.request;
    /**
     * Reads an open tab's file after a change to it and brings the tab up to
     * it: bytes merged onto unsaved edits or taken by a clean tab, a 404 as
     * the deleted notice naming `deletedBy` (null names nobody).
     * `afterOwnWrite`: the re-read after that write of ours left a read
     * unordered (`rereadAfterWrite`). It is sent as that write settles, before
     * a Reject's landing clears the agent's version from `openTabsRef`, so it
     * is sent whatever the tab holds: the check inside the update below, on
     * the tab as it is then, decides.
     */
    const refetchOpenTab = (
      path: string,
      deletedBy: string | null,
      afterOwnWrite: OwnWrite | null = null,
    ): Promise<string> | undefined => {
      const matchingTab = openTabsRef.current.find((t) => t.path === path);
      if (!matchingTab) return undefined;
      // Don't clobber a pending agent preview the user is reviewing.
      // The agent's bytes are still on disk; the user is comparing
      // them against the current accepted content. Overwriting with
      // freshly-fetched disk bytes (which may include the agent's
      // write) would silently end their review.
      if (matchingTab.pendingFileContent !== null && afterOwnWrite === null) return undefined;
      const issuedAt = Date.now();
      const read = readFile(subscribedWorkspaceId, path);
      const seq = trackExistenceCheck(subscribedWorkspaceId, path, read);
      void read
        .then((content) => {
          // The file is there: whom a held 404 named deleted nothing it finds.
          if (afterOwnWrite) takeHeldDeleter(subscribedWorkspaceId, path);
          // A read issued after this one already found the file gone: these
          // bytes predate the delete. Clearing the delete on them would let
          // the next save re-create the file; the notice and edits stay.
          if (isStaleFind(subscribedWorkspaceId, path, seq)) return;
          // A read issued after this one already put its (newer) bytes in
          // the tab, the same ordering `applyReadBytes` keeps: these would
          // put older bytes back, or merge them in as a change on the branch.
          if (isStaleLanding(subscribedWorkspaceId, path, seq)) return;
          if (workspaceIdRef.current === subscribedWorkspaceId) {
            // The file is there: writing it is no longer re-creating it.
            deletedPathsRef.current.delete(path);
            forgetOwnDelete(path, issuedAt);
          }
          if (workspaceIdRef.current !== subscribedWorkspaceId) {
            // Workspace switched while the refetch was in flight. The
            // tab list we'd be mutating is for a different branch now
            // — discard the stale result rather than apply old-branch
            // bytes to the new branch.
            return;
          }
          setOpenTabs((tabs) =>
            tabs.map((current) => {
              if (current.path !== path) return current;
              // Re-check pending status inside the updater — `setPendingContent`
              // may have landed during the readFile await. A preview the
              // deleted notice keeps is the exception for the re-read after a
              // write of ours: it was sent after that write answered, so the
              // file it finds is there, and the notice is false.
              // So is the preview after a Reject whose answer never came: it
              // may have landed, and this read, sent after it, says.
              const keptByNotice = current.pendingFileContent !== null && !!current.deletedBy;
              if (current.pendingFileContent !== null
                && !(afterOwnWrite && (keptByNotice || afterOwnWrite === 'unanswered-reject'))) return current;
              if (isStaleLanding(subscribedWorkspaceId, path, seq)) return current;
              // An unanswered Reject left what the disk holds: the agent's
              // version still there, it wrote nothing, as a refused one;
              // anything else, the agent's version is no longer on disk, and
              // Accept, which writes nothing, would leave the tab saying it is.
              const ownWrite = afterOwnWrite === 'unanswered-reject'
                ? (content === current.pendingFileContent ? 'refused' : 'reject')
                : afterOwnWrite;
              // After a save, or a write of ours the server refused, the agent's
              // version is still the one on review: the tab is a file again, its
              // preview and text as they are.
              if (current.pendingFileContent !== null && ownWrite !== 'reject') return { ...current, deletedBy: null };
              markLanded(subscribedWorkspaceId, path, seq);
              // After a Reject, the baseline it wrote replaced the agent's
              // version, on a file that is there: the tab is what a Reject's
              // landing leaves on such a file (its landing on the tab the
              // notice marked moved only the baseline).
              const t = current.pendingFileContent !== null
                ? { ...current, content: current.savedContent ?? current.content, pendingFileContent: null, isDirty: false }
                : current;
              // The file is there after all (re-created, or the delete was
              // undone): the tab is a file again.
              const base = t.deletedBy ? { ...t, deletedBy: null } : t;
              // Nothing changed on disk since this tab last read or saved it.
              // Covers the self-save echo — the backend emits the event for
              // our own releaseLock too — including one that lands while the
              // person has typed on past the save: those bytes are newer than
              // the disk's, not overwritten by it.
              if (content === t.savedContent) return base;
              // Done marks the tab clean as the editor closes, while the save
              // of its edits is still on its way: the edits are the tab's
              // text, not yet its saved bytes. Taken as a clean tab's, they
              // were replaced by the pulled bytes, and the editor reopened
              // without them. They are merged onto the pull as unsaved
              // edits are; the tab stays clean, since the save writes them.
              const savingDone = isSavingDone(subscribedWorkspaceId, t);
              if ((t.isDirty || savingDone) && t.content !== null && t.savedContent !== null) {
                // Content changed underneath unsaved edits. Inside this
                // deployment the file lock stops every other writer while a
                // tab is dirty, so this is a commit pulled from the git host.
                // Merge the edits onto it; only when they collide are they
                // given up, and the banner says which happened.
                const merged = threeWayMerge(t.savedContent, t.content, content);
                if (merged === null) return takePulledOverEdits(base, content, 'discarded');
                const remoteRevision = (t.remoteRevision ?? 0) + 1;
                return {
                  ...base,
                  content: merged,
                  savedContent: content,
                  isDirty: !savingDone && merged !== content,
                  // Edits the pulled commit already holds leave nothing to save.
                  changedOnBranch: merged !== content ? 'merged' : null,
                  remoteRevision,
                };
              }
              // A clean tab may be open in the editor: it reloads the new bytes.
              return {
                ...base,
                content,
                savedContent: content,
                isDirty: false,
                pendingFileContent: null,
                remoteRevision: (t.remoteRevision ?? 0) + 1,
              };
            }),
          );
        })
        .catch((err) => {
          if (workspaceIdRef.current !== subscribedWorkspaceId) return;
          if (err instanceof WorkspaceApiError && err.status === 403) {
            // Read access revoked underneath us — auto-close the tab instead
            // of leaving previously-loaded bytes visible.
            dropTabByPath(path);
            return;
          }
          if (err instanceof WorkspaceApiError && err.status === 404) {
            // Someone else deleted the open file. Say so where it was. A 404
            // a write of ours left unordered lands on nothing; the read after
            // the write names whom this event named.
            if (deletedBy !== null) rememberHeldDeleter(subscribedWorkspaceId, path, seq, deletedBy);
            const name = deletedBy ?? (afterOwnWrite ? takeHeldDeleter(subscribedWorkspaceId, path) : null);
            applyReadGone(subscribedWorkspaceId, path, seq, name);
            return;
          }
          console.warn(`[workspace] refetch on file-changed failed for "${path}":`, err);
        });
      return read;
    };
    rereadOpenFileRef.current = (readFrom, path, kind) => (
      readFrom === subscribedWorkspaceId ? refetchOpenTab(path, null, kind) : undefined
    );
    const offFileChanged = bus.subscribe('file-changed', (event) => {
      if (canonicalizeWorkspaceId(event.workspaceId) !== subscribedCanon) return;
      if (!event.listingUnchanged) refreshTree();
      // (No access-denied tab recovery here: a tab whose read 403s auto-closes
      // immediately, so there is never a denied tab to revive. A re-granted
      // file reappears in the refreshed tree instead.) Who deleted it, when
      // the event named a person — a pull from the git host ("Git sync", the
      // `system` user) names nobody.
      refetchOpenTab(event.path, event.byUserId === 'system' || !event.byUserName ? null : event.byUserName);
    });
    const offFsTreeChanged = bus.subscribe('fs-tree-changed', (event) => {
      if (canonicalizeWorkspaceId(event.workspaceId) !== subscribedCanon) return;
      if (!event.listingUnchanged) refreshTree();
    });
    // Belt-and-suspenders: also refetch on `lock-released` for any open
    // tab. The teammate's save emits both `lock-released` and (when the
    // commit landed) `file-changed`, but if file-changed didn't fire —
    // e.g. the backend gated it on `if (change)` and `commitFile`
    // returned null for some edge case (whitespace-only diff stripped by
    // line-ending normalization, etc.) — the lock-released event still
    // gives us a signal that something MAY have changed. Refetching is
    // idempotent: identical bytes hit the same-content short-circuit
    // below and yield no re-render.
    const offLockReleased = bus.subscribe('lock-released', (event) => {
      if (canonicalizeWorkspaceId(event.workspaceId) !== subscribedCanon) return;
      const matchingTab = openTabsRef.current.find((t) => t.path === event.path);
      if (!matchingTab || matchingTab.deletedBy) return;
      // A dirty tab's bytes are not taken from this read: if WE just
      // released the lock, `saveFile` updating the tab + the `file-changed`
      // self-echo handle it, and a read racing them could land pre-save
      // bytes. Nor are a pending agent preview's — see file-changed handler
      // above for the same guard's rationale. Both are still read, only to
      // learn whether the file is gone: a delete that released the lock
      // must show the notice over unsaved edits too.
      const existenceOnly = matchingTab.isDirty || matchingTab.pendingFileContent !== null;
      const read = readFile(subscribedWorkspaceId, event.path);
      const seq = trackExistenceCheck(subscribedWorkspaceId, event.path, read);
      read
        .then((content) => {
          if (existenceOnly) return;
          // Re-checked against the tab as it is now, not as it was when the
          // read was issued: edits typed while it was out, or a delete
          // learned meanwhile, are never replaced by these bytes.
          applyReadBytes(subscribedWorkspaceId, event.path, seq, content);
        })
        .catch((err) => {
          if (err instanceof WorkspaceApiError && err.status === 403) {
            // Read access revoked underneath us — auto-close the tab.
            if (workspaceIdRef.current !== subscribedWorkspaceId) return;
            dropTabByPath(event.path);
            return;
          }
          if (err instanceof WorkspaceApiError && err.status === 404) {
            // The lock was released by a delete: say so on the page, as the
            // other reads of an open tab do (`markTabDeleted` skips ours).
            applyReadGone(subscribedWorkspaceId, event.path, seq, null);
            return;
          }
          console.warn(`[workspace] refetch on lock-released failed for "${event.path}":`, err);
        });
    });
    return () => {
      rereadOpenFileRef.current = null;
      tree.stop();
      offFileChanged();
      offFsTreeChanged();
      offLockReleased();
    };
  }, [bus, workspaceId, refreshFileTree, dropTabByPath, applyReadGone, trackExistenceCheck, isStaleFind, isStaleLanding, markLanded, forgetOwnDelete, applyReadBytes, isSavingDone, rememberHeldDeleter, takeHeldDeleter]);

  // ── Derived values ────────────────────────────────────────────────────────

  const activeTab = useMemo(
    () => openTabs.find((t) => t.path === activeTabPath) ?? null,
    [openTabs, activeTabPath],
  );
  const dirtyTabFilenames = useMemo(
    () => openTabs.filter((t) => t.isDirty).map((t) => basename(t.path)),
    [openTabs],
  );
  const hasUnsavedFileChanges = dirtyTabFilenames.length > 0;
  const openFilePath = activeTab?.path ?? null;
  const openFileContent = activeTab?.content ?? null;
  const openFileSavedContent = activeTab?.savedContent ?? null;
  const pendingFileContent = activeTab?.pendingFileContent ?? null;

  return useMemo(() => ({
    workspaceId,
    kbDirName,
    fileTree,
    bootstrapError,
    workspaceBranch,
    retryBootstrap,
    openTabs,
    activeTab,
    dirtyTabFilenames,
    openFilePath,
    openFileContent,
    openFileSavedContent,
    hasUnsavedFileChanges,
    pendingFileContent,
    setHasUnsavedFileChanges,
    setActiveTabContent,
    fsRevision,
    uploadErrors,
    uploadNotices,
    clearUploadNotice,
    isUploading,
    uploadProgress,
    pendingUploads,
    refreshFileTree,
    bumpFsRevision: bumpFs,
    addTab,
    closeTab,
    activateTab,
    reorderTab,
    closeAllTabs,
    hydrateTabs,
    createFile,
    createDirectory,
    unzipHere,
    uploadFiles,
    dispatchUpload,
    clearUploadError,
    deleteEntry,
    isOwnDelete,
    forgetOwnDelete,
    moveEntry,
    saveFile,
    reloadTabFromDisk,
    clearChangedOnBranch,
    setPendingContent,
    acceptPendingContent,
    rejectPendingContent,
    setPersistenceBranch,
    deleteWorkspace,
  }), [
    workspaceId, kbDirName, fileTree, bootstrapError, workspaceBranch, retryBootstrap, openTabs, activeTab, dirtyTabFilenames,
    openFilePath, openFileContent, openFileSavedContent, hasUnsavedFileChanges, pendingFileContent,
    setHasUnsavedFileChanges, setActiveTabContent, fsRevision, uploadErrors, uploadNotices, clearUploadNotice, isUploading, uploadProgress, pendingUploads, refreshFileTree, bumpFs,
    addTab, closeTab, activateTab, reorderTab, closeAllTabs, hydrateTabs,
    createFile, createDirectory, unzipHere, uploadFiles, dispatchUpload, clearUploadError,
    deleteEntry, isOwnDelete, forgetOwnDelete, moveEntry, saveFile, reloadTabFromDisk, clearChangedOnBranch,
    setPendingContent, acceptPendingContent, rejectPendingContent,
    setPersistenceBranch, deleteWorkspace,
  ]);
}
