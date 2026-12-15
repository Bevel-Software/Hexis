import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_BRANCH,
  type FileDiffPayload,
  type PullRequestDetail,
  type PullRequestSummary,
  type UpdateChangeRequestInput,
  viewerFinishesApproval,
  viewerMayDecline,
} from '@bevel-software/platform-shared';
import '../change-requests.css';
import { Banner, Button, Surface, TextAreaField, TextField } from '../../../shared/components';
import { useModalLayer } from '../../../shared/components/useModalLayer';
import { cn } from '../../../lib/utils';
import { PR_STALE_EVENT } from '../../../core/events';
import { AuthContext } from '../../auth';
import { useEventBus } from '../../version-control';
import {
  approvePrFile,
  deleteChangeRequest,
  fetchPrDetail,
  refreshChangeRequestFromTarget,
  revertPrFile,
  unapprovePrFile,
  updateChangeRequest,
} from '../../pr';
import { GitApiError, friendlyGitError, friendlyGitMessage } from '../../git';
import { GitSyncFailedBanner } from '../../git/components/GitSyncFailedBanner';
import { useApplyChangeRequest } from '../hooks/useApplyChangeRequest';
import { readFileOnBranch } from '../services/change-requests.api';
import { WorkspaceApiError, hasFileViewer, isBinaryFile, rendersAsText } from '../../workspace';
import { describeReadFailure } from '../services/denied-file.api';
import { deniedSentence, readErrorLead, type ReadFailure } from '../utils/readFailure';
import { changeAuthorName } from '../utils/author';
import { conflictResolutionPrompt } from '../utils/conflict';
import { ConflictHelp } from './ConflictHelp';
import { useDefaultBranchFileRead } from '../hooks/useFileOnBranch';
import { useForkPointFileRead } from '../hooks/useForkPointFile';
import { diffLines, type DiffLine } from '../utils/diff';
import { BranchFileDownload, BranchFilePreview } from './BranchFilePreview';
import { MarkdownDiffViewer } from '../../review/components/MarkdownDiffViewer';
import { CrFileTree, type CrTreeFileState } from './CrFileTree';
import { ChangeRequestMarkdown } from './ChangeRequestMarkdown';
import { hasOwnApproval } from '../utils/approval';

/**
 * Extra context for the file list — NOT a filter. The dialog always shows
 * EVERY file the request touches, repo-relative, whatever surface opened it:
 * a decision about the whole request must not hide part of it behind a badge.
 * A scope only ADDS the surface's own files (a skill's SKILL.md and bundle)
 * so the owner can read the untouched parts of the thing under review too.
 */
export interface ChangeRequestScope {
  /** Repo-root-relative folder, no trailing slash (e.g. `Plugins/gtm/rfi`). */
  prefix: string;
  /** Files that ALWAYS list, relative to `prefix`, whether touched or not. */
  baseFiles: string[];
}

/** How a change request the dialog settled ended: merged, or closed with nothing merged. */
export type ChangeRequestOutcome = 'applied' | 'closed';

interface ChangeRequestDialogProps {
  cr: PullRequestSummary;
  scope?: ChangeRequestScope;
  /**
   * The file to land on, repo-relative — for a surface that opened the
   * dialog ABOUT one file (a proposed row in the explorer). Without it the
   * dialog lands on the request's first changed file, as it always has.
   *
   * Read once, as the initial selection: the reader is free to click away,
   * and re-imposing the caller's file on every render would take the dialog
   * back off them. A caller that needs to re-point an OPEN dialog remounts it
   * (key on the path), which is what the explorer does.
   */
  initialPath?: string;
  onClose(): void;
  /**
   * The request is settled and the dialog's subject is gone, and how:
   * `applied` when its changes were merged, `closed` when it ended with
   * nothing merged (its last file declined, or the request deleted). A caller
   * that tells the person what happened reads it; one that only refreshes can
   * ignore it.
   */
  onResolved(outcome: ChangeRequestOutcome): void;
}

/**
 * The whole change request, as one decision — Juan's change-request view,
 * and THE change-request view for every surface (the skill page opens it
 * over a skill scope; the Knowledge viewer opens it unscoped).
 *
 * The per-file boxes answer "what does this do to the file I am reading?".
 * This answers the different question an owner has to answer before applying
 * anything: what does this change do as a WHOLE? So it reads top-down as an
 * argument — what is being asked, why, how big it is, and only then the
 * files — rather than as two panels to compare word by word.
 *
 * The layout is deliberately fixed to the viewport: the buttons never move and
 * the document scrolls to meet them. A decision surface where the verdict
 * scrolls off screen invites the reader to act before reaching the bottom.
 */
export function ChangeRequestDialog({
  cr,
  scope,
  initialPath,
  onClose,
  onResolved,
}: ChangeRequestDialogProps) {
  const [detail, setDetail] = useState<PullRequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The sentence an update answered when the server could not carry the
   * approvals over yet. Its own state, not `error`: it stops being true once
   * the server tries again, which the next read of the detail makes it do, so
   * every later detail that lands clears it.
   */
  const [carryNotice, setCarryNotice] = useState<string | null>(null);
  const [branchContents, setBranchContents] = useState<Record<string, string | null>>({});
  /**
   * Files whose branch copy could not be read, and WHY — shown as such, never
   * guessed at. A flag alone made a refusal and an outage the same sentence,
   * and a reviewer who was simply not allowed to see a file went looking for
   * a problem with the platform.
   */
  const [branchFailure, setBranchFailure] = useState<Map<string, ReadFailure>>(new Map());
  /**
   * Git refused, so there is nothing left to click — and WHICH refusal, because
   * the two read completely differently to the reader. `apply` is the merge
   * onto the shared version failing; `update` is bringing the request up to
   * date failing. Both end at the same place (the author's agent has to redo
   * the proposal against the text as it stands), so both carry `ConflictHelp`,
   * but telling someone their request "can't be applied" when nobody tried to
   * apply it sends them looking for a decision that was never made.
   */
  const [blockedBy, setBlockedBy] = useState<null | 'apply' | 'update'>(null);
  const blocked = blockedBy !== null;
  /**
   * The automatic bring-up-to-date this open owes has finished.
   *
   * A request whose target has moved on is brought up to date by OPENING it —
   * no button, no confirmation: a business user should not have to know that
   * a proposal can fall behind, let alone operate the machinery that fixes it.
   * False from the moment the dialog mounts until that update settles.
   *
   * One-way, and per MOUNT, which is what "at most once per open" means: a
   * conflict (or any other refusal) is not retried under the same reader, who
   * would only watch it fail again. Opening the dialog afresh is a new
   * attempt — by then someone may have resolved it.
   */
  const [autoUpdateSettled, setAutoUpdateSettled] = useState(false);
  /** A bring-up-to-date that landed — the one neutral line, after the fact. */
  const [broughtUpToDate, setBroughtUpToDate] = useState(false);
  /**
   * Bumped when the request's branch has moved under the dialog (an Update
   * merged into it), so the open file's branch copy is read again. Clearing
   * the cached copy alone is not a read: the effect below only runs when its
   * dependencies change, and the selection has not — the pane sat on
   * "Loading…" forever.
   */
  const [branchRevision, setBranchRevision] = useState(0);
  /**
   * The same, for the OTHER side — the fork point, or the target's tip. Moved
   * only by the Retry link beside a failed read, which has to re-fetch
   * whichever of the two copies was the one that failed and cannot know which.
   */
  const [baseRevision, setBaseRevision] = useState(0);

  /**
   * This request needs bringing up to date AND this reader is one of the
   * people who may do it (its author, an admin, or anyone who may apply it).
   * The server re-checks the same predicate; this only decides whether the
   * dialog reaches for the update at all.
   *
   * `needsUpdate`, NOT `behind`. `behind` is true whenever the target holds
   * any commit this request does not — which, on a knowledge base where every
   * shared save commits to the default branch, is true again minutes after
   * every update. Reaching for the merge on that answer made opening a
   * request pay for one on almost every open, for a change to a file the
   * request does not contain. `needsUpdate` adds the half that matters: the
   * target moved in a file THIS request also changes.
   */
  const needsUpdateByThisReader =
    detail !== null && detail.state === 'open' && detail.needsUpdate && detail.viewerCanUpdate;
  /**
   * Mid-update: the files are on screen, with one status line above them, and
   * the two verbs that would act on them are held.
   *
   * The files are NOT hidden. They are the proposal, read at the fork point,
   * and a target that moved in one of them does not make the other nineteen
   * untrue — where hiding them made every reader wait out a merge before
   * seeing anything. What the update can change is the verdict, so Approve
   * and Apply wait for it and the reading does not.
   *
   * Derived rather than stored, so it is already true on the very render the
   * detail arrives on: the note and the disabled verbs appear WITH the files,
   * never a frame after them.
   */
  const bringingUpToDate = !autoUpdateSettled && needsUpdateByThisReader && !blocked;

  const isTop = useModalLayer(true);
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && isTop()) {
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isTop, onClose]);

  /**
   * Every detail read takes a number; only the newest read may publish. The
   * opening read, an event re-read and a post-revert read can overlap, and an
   * older answer resolving last would put back state a newer one replaced —
   * a merged request shown pending again, a cleared refusal back on screen.
   */
  const detailSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const seq = ++detailSeq.current;
    fetchPrDetail(cr.number)
      .then((d) => {
        if (!cancelled && seq === detailSeq.current) setDetail(d);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Couldn't load this change request.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cr.number]);

  // Somebody else's apply of THIS request just failed or landed. Re-read the
  // detail so a reader with the dialog open sees the refusal the clicker saw
  // (or that there is nothing left to decide), not the state from when it
  // opened. Fresh: the event exists because the cached answer just went stale.
  const bus = useEventBus();
  useEffect(() => {
    if (!bus) return;
    let cancelled = false;
    const reread = (e: { number: number }) => {
      if (e.number !== cr.number) return;
      const seq = ++detailSeq.current;
      fetchPrDetail(cr.number, { fresh: true })
        .then((d) => {
          if (cancelled || seq !== detailSeq.current) return;
          setDetail(d);
          setCarryNotice(null);
        })
        .catch(() => undefined);
    };
    const offs = [
      bus.subscribe('change-request-apply-failed', reread),
      bus.subscribe('change-request-merged', reread),
      // Somebody changed the title or description: show the new text.
      bus.subscribe('change-request-edited', reread),
    ];
    return () => {
      cancelled = true;
      for (const off of offs) off();
    };
  }, [bus, cr.number]);

  // The request's verbs (revert, update) push its SOURCE branch, which is
  // rarely the branch in the address bar. Watch that workspace while the
  // dialog is open, so a push the host refuses raises the sync banner here —
  // and the push that later lands clears it here.
  const sourceWorkspaceId = encodeURIComponent(cr.branch);
  useEffect(() => {
    if (!bus) return;
    return bus.watchWorkspace(sourceWorkspaceId);
  }, [bus, sourceWorkspaceId]);

  // EVERYTHING is repo-relative, scoped or not — the scope's baseFiles are
  // lifted to full paths, and every touched file lists whatever folder it is
  // in. The dialog is a decision about the WHOLE request; a file it touches
  // outside the surface that opened it is part of the decision, not a badge.
  const mainFiles = useMemo(
    () => (scope ? scope.baseFiles.map((f) => `${scope.prefix}/${f}`) : []),
    [scope],
  );
  const changedFiles = useMemo(() => {
    const set = new Set<string>();
    for (const f of detail?.files ?? []) set.add(f.path);
    return set;
  }, [detail]);
  const addedFiles = useMemo(
    () => (detail?.files ?? []).filter((f) => f.status === 'added').map((f) => f.path),
    [detail],
  );
  const allFiles = useMemo(() => {
    const touched = [...changedFiles].filter((f) => !mainFiles.includes(f));
    return [...mainFiles, ...touched];
  }, [mainFiles, changedFiles]);

  /** The scale line: how much this touches, in the KB's own terms. */
  const scale = useMemo(() => {
    const files = detail?.files ?? [];
    return {
      files: files.length,
      plus: files.reduce((n, f) => n + f.additions, 0),
      minus: files.reduce((n, f) => n + f.deletions, 0),
    };
  }, [detail]);

  /**
   * Land on the first changed file, until the reader picks one — DERIVED, so
   * the landing happens on the render the detail arrives rather than one render
   * later. `picked` staying null is what keeps "I haven't chosen yet" distinct
   * from "I chose the first file".
   *
   * A caller that opened the dialog ABOUT a file seeds the pick with it: the
   * row the user clicked IS a choice, made before the dialog existed, and
   * seeding is what makes it survive the detail arriving. The seed holds
   * while the detail is in flight — that is the landing this exists for.
   *
   * Once the detail is here it decides: a pick the request does not contain
   * is DROPPED for the ordinary first-file landing. A `?cr=&file=` link
   * outlives the request it was copied from — the file gets renamed, reverted
   * out of the request, or the link is simply old — and keeping such a seed
   * would read a path off the branch that is not part of the request at all,
   * leaving the pane reporting an unreadable or stale file. Nothing selected
   * is the honest version of that, and the request still opens.
   */
  const [picked, setPicked] = useState<string | null>(initialPath ?? null);
  const pickHolds =
    detail === null || (picked !== null && (changedFiles.has(picked) || mainFiles.includes(picked)));
  const selected =
    (pickHolds ? picked : null) ?? allFiles.find((f) => changedFiles.has(f)) ?? allFiles[0] ?? '';
  const setSelected = setPicked;

  /**
   * In-flight guard as a ref, not as a `null` placeholder written into state:
   * writing the placeholder was a synchronous setState inside the effect, which
   * costs a cascading render on every file click. The ref answers "already
   * asked?" without a render, and only the arriving content is state.
   */
  // A binary file (image, pdf, spreadsheet…) has no honest TEXT before and
  // after. Reading its bytes as a string and line-diffing them used to hang
  // the tab — the LCS differ is quadratic, and a binary blob decodes into
  // pathological "lines" — so a binary selection never fetches and never
  // diffs; it states what happened to the file instead.
  const selectedIsBinary = selected !== '' && isBinaryFile(selected);
  // Markdown renders as a DOCUMENT with red/green change blocks — the same
  // `MarkdownDiffViewer` the review flow and version history use — because the
  // person deciding on a knowledge or skill change reads prose, not source.
  // Everything else keeps the marked-source view below — including a `.md` the
  // file page shows as text (the access rules file), whose `#` comments would
  // otherwise read as headings on both the proposed and the current side.
  const selectedIsMarkdown = /\.md$/i.test(selected) && !rendersAsText(selected);

  // Each read holds a token; forgetting a path (Update, a revert) drops its
  // token, so a read that was still in flight lands on nothing instead of
  // writing pre-update content over the read that replaced it.
  const asked = useRef<Map<string, object>>(new Map());
  useEffect(() => {
    // `selected` is '' until the detail names any file in an unscoped dialog —
    // nothing to read yet. Binary files are never read at all (above).
    //
    // A running update does NOT hold this back. The content read here is the
    // proposal as it stands, which is what the reader opened the dialog for;
    // an update in flight can move it, and when it lands it says which files
    // it moved (`updatedPaths`) and exactly those are read again. Waiting
    // instead bought one thing — never showing a line the merge later changes
    // — at the price of showing nothing at all for as long as the merge took.
    //
    // Nothing is read before the DETAIL, though: a dialog opened about a file
    // has a selection from the first render (`initialPath`), and the pane
    // cannot draw a diff before the detail names its fork point.
    if (detail !== null && selected && !selectedIsBinary && !asked.current.has(selected)) {
      const token = {};
      asked.current.set(selected, token);
      const current = () => asked.current.get(selected) === token;
      const removes = detail.files.some((f) => f.path === selected && f.status === 'removed');
      readFileOnBranch(cr.branch, selected)
        .then((content) => {
          if (current()) setBranchContents((c) => ({ ...c, [selected]: content }));
        })
        .catch((err: unknown) => {
          if (!current()) return;
          // A file the request REMOVES is not on its branch, and the FILE read
          // says so with a 404. That is the proposal, not a failed read: the
          // branch copy is empty, and the current copy diffs against it as
          // every line deleted — the same rule the diff boxes apply. A branch
          // that could not be opened is not a `WorkspaceApiError` here
          // (`readFileOnBranch` answers that apart), so it stays a failure.
          if (removes && err instanceof WorkspaceApiError && err.status === 404) {
            setBranchContents((c) => ({ ...c, [selected]: '' }));
            return;
          }
          // Anything else is NOT `''`. An unreadable branch copy stored as
          // empty would diff as "every line deleted" — a change request that
          // erases the file.
          //
          // The failure is described before it is published: naming the
          // folder to ask about is a second read, and the pane stays on
          // "Loading…" until it settles rather than saying "couldn't be read"
          // and then rewriting it as "you don't have access" a moment later.
          void describeReadFailure(err, cr.branch, selected).then((failure) => {
            if (current()) setBranchFailure((m) => new Map(m).set(selected, failure));
          });
        });
    }
  }, [selected, selectedIsBinary, cr.branch, branchRevision, detail]);

  /**
   * Read the selected file again, both sides — the Retry link the retryable
   * form of the pane's failure sentence carries. The cached copy AND the
   * `asked` token have to go: the effect above only re-reads a path it has no
   * token for, and only when a revision moves it.
   */
  function retrySelectedRead() {
    asked.current.delete(selected);
    setBranchFailure((m) => {
      const next = new Map(m);
      next.delete(selected);
      return next;
    });
    setBranchContents((c) => {
      const next = { ...c };
      delete next[selected];
      return next;
    });
    setBranchRevision((r) => r + 1);
    setBaseRevision((r) => r + 1);
  }

  const isAdded = addedFiles.includes(selected);

  /**
   * The request's own record for the selection — `undefined` for a file it
   * does not touch. Everything below reads the status and the previous path
   * off this one lookup.
   */
  const selectedFile = useMemo(
    () => (detail?.files ?? []).find((f) => f.path === selected),
    [detail, selected],
  );
  /**
   * The status that cannot be read on the request's branch at all: the path is
   * gone there, so the viewer and the download both have to reach for the
   * target branch's copy — see `selectedPreview`.
   */
  const isRemoved = selectedFile?.status === 'removed';
  /**
   * A MOVED file's other side lives under its OLD name.
   *
   * The selection is the path on the change request's branch. For a rename
   * that is a path the default branch has never had, so reading it there 404s
   * — and the pane, which could only tell a failed read from a slow one by
   * waiting, sat on "Loading…" for as long as anyone cared to watch. The
   * before-side of a move is the file at `previousPath`; diffing that against
   * the new path is what makes a rename-with-edits read as the edit it is,
   * and a pure move read as no change at all.
   */
  const move = useMemo(() => {
    if (selectedFile?.status !== 'renamed') return null;
    // `previousPath` is what GitHub populates for a rename; a rename that
    // arrives without one is a move whose before-side we simply cannot name.
    const from = selectedFile.previousPath;
    return { from: from && from !== selectedFile.path ? from : null };
  }, [selectedFile]);
  const movedFrom = move?.from ?? null;
  /** A rename described without a `previousPath` — no before-side to read. */
  const renameWithoutOldPath = move !== null && move.from === null;

  const touchesSelected = changedFiles.has(selected);

  // Raw-vs-raw: the skills API hands back SKILL.md's PARSED body (frontmatter
  // stripped), and diffing that against a raw branch read renders the
  // frontmatter as a deletion and the whole file as changed.
  // A running update moves the fork point, so this read can answer about one
  // that is about to be replaced — and is re-run when it is (`baseRevision`,
  // bumped with `branchRevision` when an update lands). Reading now is what
  // lets the reader see the change at once; the correction, where there is
  // one, costs the files the merge actually touched.
  const beforePath =
    isAdded || renameWithoutOldPath || !selected || selectedIsBinary
      ? null
      : (movedFrom ?? selected);
  /**
   * WHICH "before". A file the request touches is read at the request's FORK
   * POINT — what its author started from — so the diff shows exactly what the
   * author changed. Read against the target's tip, an edit somebody made on
   * the target after the proposal appeared inside this request as a deletion,
   * and the reader feared applying it would undo that edit. The target having
   * moved on is said by the notice above the files instead.
   *
   * A file the request does NOT touch has no fork-point question: it reads as
   * it stands. So does a request whose branches share no history (no fork
   * point to read) — the old reading, which is the only one left.
   */
  const forkSha = detail?.mergeBaseSha ?? null;
  const readAtFork = touchesSelected && forkSha !== null;
  const forkRead = useForkPointFileRead(
    cr.number,
    readAtFork ? forkSha : null,
    readAtFork ? beforePath : null,
    // The fork point belongs to the TARGET's tree, which is also the tree the
    // route checks read authority against — so it is the tree to name a
    // governing folder from when the read comes back refused.
    { targetBranch: cr.base || DEFAULT_BRANCH, revision: baseRevision },
  );
  const tipRead = useDefaultBranchFileRead(
    detail !== null && !readAtFork ? beforePath : null,
    baseRevision,
  );
  const mainRead = readAtFork ? forkRead : tipRead;
  const mainRaw = mainRead.content;
  const branchRaw = branchContents[selected] ?? null;

  /**
   * The default-branch side is definitively gone — the read settled as an
   * error, or a rename arrived with no old path to read at all.
   *
   * Gated on `detail`, because until it lands we do not yet know whether the
   * selection is an ADDED file (whose absence from the default branch is
   * expected and correct) or a moved one (whose old path we would then read
   * instead). Announcing a failure inside that window would flash a wrong
   * sentence at every reader of every new file.
   */
  const mainMissing = detail !== null && (renameWithoutOldPath || mainRead.failed);
  const isRename = move !== null;
  /**
   * A move we cannot show the before-side of. Review does not stop for it: the
   * pane says the old path could not be read and shows the file's NEW content,
   * unmarked and labelled as such, which is still the thing being proposed.
   */
  const oldPathUnreadable = isRename && mainMissing;
  /** Any other file whose default-branch copy could not be read. */
  const baseUnreadable = !isRename && mainMissing;
  /**
   * Why that copy could not be read. The read always records a reason when it
   * settles as a failure; the fallback covers the one path into
   * `mainMissing` that never made a read at all (a rename with no old path),
   * which `baseUnreadable` already excludes but the types cannot know.
   */
  const baseFailure: ReadFailure =
    mainRead.failure ?? { kind: 'error', reason: 'the read did not complete' };

  /**
   * BOTH sides or nothing.
   *
   * The empty string is not a stand-in for "hasn't loaded". Diffing `''`
   * against the branch copy marks every line added and paints the whole file
   * green — a confident claim that this change request rewrites the file,
   * shown right above the Apply button, while the scale line beside it
   * correctly reads `+1 −1`. A file genuinely new on the branch is the ONE
   * case where an empty other side is real, and `isAdded` is how we know.
   */
  const bothSidesIn = branchRaw !== null && (isAdded || mainRaw !== null);
  // Only for the marked-source view: the markdown viewer diffs internally, so
  // computing this for an .md selection would run the same LCS twice.
  const diff: DiffLine[] | null =
    bothSidesIn && !selectedIsMarkdown
      ? diffLines(isAdded ? '' : (mainRaw as string), branchRaw as string)
      : null;
  // Memoised as a VALUE: `MarkdownDiffViewer` keys its diff computation on
  // payload identity, so an object literal built in render would make every
  // dialog state change (an apply phase tick, another file's content
  // arriving) re-run the LCS and frontmatter parse.
  const mdPayload = useMemo<FileDiffPayload | null>(
    () =>
      selectedIsMarkdown && bothSidesIn
        ? {
            path: selected,
            kind: isAdded ? 'added' : 'modified',
            baseline: isAdded ? null : mainRaw,
            current: branchRaw,
            isBinary: false,
          }
        : null,
    [selectedIsMarkdown, bothSidesIn, selected, isAdded, mainRaw, branchRaw],
  );

  /**
   * The branch this request is against — where the CURRENT version of
   * everything it touches lives, and the only honest source for a file it
   * doesn't touch. `base` is always populated by the PR APIs; the fallback is
   * for fixtures and for a summary that predates the field.
   */
  const targetBranch = cr.base || DEFAULT_BRANCH;

  /**
   * A binary file the file page has a VIEWER for — so the dialog shows the
   * document rather than describing it.
   *
   * Which version, and from where:
   *   - added    → the request's branch, "Proposed version". No current one.
   *   - changed  → the request's branch, "Proposed version", with the current
   *                version one click away on the target branch. For a RENAME
   *                that current version is under the OLD name.
   *   - removed  → the TARGET branch, "Current version": the request's branch
   *                does not have the path at all, and showing the document
   *                about to be deleted is the whole question being asked. The
   *                note above the pane says it is a deletion.
   *   - untouched→ the TARGET branch, "Current version". Reading the request's
   *                branch would work too (its copy is identical), but naming
   *                the target is what makes the label true.
   *
   * `null` for everything else — a format with no viewer (a `.zip`, a legacy
   * `.doc`) keeps the note below, and a text or markdown file never reaches
   * here at all: `isBinaryFile` gates this whole branch, so the diff path —
   * including a `.csv`, whose text diff says far more than its bytes would —
   * is untouched.
   */
  const selectedPreview = useMemo<{
    branch: string;
    label: 'Proposed version' | 'Current version';
    currentVersionBranch: string | null;
    currentVersionPath: string;
  } | null>(() => {
    if (!selectedIsBinary || !hasFileViewer(selected)) return null;
    // Both of these read the target branch, for the same reason: there is no
    // proposed version of the file on the request's branch. An untouched file
    // never had one; a REMOVED file's whole proposal is that it stop existing,
    // and reading `selected` on the request's branch would 404 into a failed
    // viewer.
    if (!touchesSelected || isRemoved) {
      return {
        branch: targetBranch,
        label: 'Current version',
        currentVersionBranch: null,
        currentVersionPath: selected,
      };
    }
    return {
      branch: cr.branch,
      label: 'Proposed version',
      // Nothing to open for an added file, and nothing to point AT for a
      // rename the request described without a `previousPath`.
      currentVersionBranch: isAdded || renameWithoutOldPath ? null : targetBranch,
      // A rename's current version is under its OLD name; `selected` is the
      // proposed one, which the target branch has never had.
      currentVersionPath: movedFrom ?? selected,
    };
  }, [
    selectedIsBinary,
    selected,
    touchesSelected,
    isAdded,
    isRemoved,
    movedFrom,
    renameWithoutOldPath,
    cr.branch,
    targetBranch,
  ]);

  /**
   * The unmarked reading — the file itself, when there is no honest diff.
   *
   * Two cases reach it: a file this request doesn't touch (nothing to mark),
   * and a move whose before-side could not be read (nothing to mark it
   * AGAINST, but the proposed content is still worth reading). Anything else
   * gets `null` and falls through to the diff.
   */
  const readsUnmarked = !selectedIsMarkdown && detail !== null && !touchesSelected;
  const rawFallback = oldPathUnreadable ? branchRaw : readsUnmarked ? (mainRaw ?? branchRaw) : null;

  /**
   * Why the selected file cannot be shown — `null` when it can.
   *
   * ONE value, read by the pane and by the file row alike. A failure only
   * gets the last word when there is nothing left to show: a file this
   * request doesn't touch reads fine from whichever copy arrived. Which SIDE
   * failed no longer changes the sentence — the reader's question is why they
   * can't see it, and that answer is the same — so the base copy's denial has
   * to reach the row exactly as the branch copy's does, or a file the pane
   * calls refused would sit in the tree with no lock.
   */
  const selectedFailure: ReadFailure | null =
    branchFailure.get(selected) ?? (baseUnreadable && !readsUnmarked ? baseFailure : null);

  /** Per-file approval verdicts, straight from the detail. */
  const approvalByPath = useMemo(
    () => new Map((detail?.approvals ?? []).map((a) => [a.path, a])),
    [detail],
  );

  /**
   * The old CR system's rule, restored: Apply exists only when every file is
   * either already approved or finished by THIS VIEWER's approval
   * (`viewerFinishesApproval`: theirs to approve, with no other end of a
   * moved file left waiting). Anything less and Apply was a button that
   * walked into "Waiting on approval for …" — offering a verdict
   * the viewer cannot actually deliver. Only files the merge gate binds can
   * hold it up; the rest neither warn nor block on the server, but the viewer
   * still has to hold at least one file of the request to be offered Apply.
   * And only while the request is OPEN: somebody else may apply or decline it
   * with this dialog still up, and the re-read that tells the reader so must
   * not leave a second merge a click away.
   */
  const canApply =
    detail !== null &&
    detail.state === 'open' &&
    detail.approvals.length > 0 &&
    detail.approvals.filter((a) => a.inMergeGate).every(viewerFinishesApproval) &&
    detail.approvals.some(viewerFinishesApproval);

  /**
   * Approve / decline verbs — approve from the file header and the footer,
   * decline from the file header and the tree's right-click "Revert file…".
   */
  const [verbBusy, setVerbBusy] = useState(false);
  const [verbError, setVerbError] = useState<string | null>(null);
  /**
   * The file whose header Decline was pressed once and now asks to be sure,
   * the same armed second click the tree's menu takes. Moving to another file
   * disarms it, so coming back to this one asks again.
   */
  const [declineArmedFor, setDeclineArmedFor] = useState<string | null>(null);
  useEffect(() => {
    setVerbError(null);
    setDeclineArmedFor(null);
  }, [selected]);

  /**
   * Approving and applying are held while the open's update runs — the two
   * verbs that decide the request, and the only two things the merge can
   * change the answer to. An approval recorded now would be pinned to a head
   * the merge is about to replace, and an apply would be a second merge on
   * the same two branches. The buttons are disabled; these guards are what
   * make that true rather than merely drawn.
   */
  async function toggleApprove(path: string, approved: boolean) {
    if (!detail || verbBusy || bringingUpToDate) return;
    setVerbBusy(true);
    setVerbError(null);
    try {
      const approvals = approved
        ? await unapprovePrFile(cr.number, path)
        : await approvePrFile(cr.number, path);
      setDetail((d) => (d ? { ...d, approvals } : d));
    } catch (err) {
      setVerbError(err instanceof Error ? friendlyGitError(err) : "Couldn't record that.");
    } finally {
      setVerbBusy(false);
    }
  }

  /**
   * Every file still waiting on this viewer, approved one after another —
   * sequential, so the approvals the server hands back after each call are
   * the ones the next reads, and a failure stops the run with one banner
   * instead of one per file.
   */
  async function approveAllMine(paths: string[]) {
    if (!detail || verbBusy || bringingUpToDate) return;
    setVerbBusy(true);
    setVerbError(null);
    try {
      for (const path of paths) {
        const approvals = await approvePrFile(cr.number, path);
        setDetail((d) => (d ? { ...d, approvals } : d));
      }
    } catch (err) {
      setVerbError(err instanceof Error ? friendlyGitError(err) : "Couldn't record that.");
    } finally {
      setVerbBusy(false);
    }
  }

  async function revertFile(path: string) {
    if (!detail || verbBusy) return;
    setVerbBusy(true);
    setVerbError(null);
    try {
      const result = await revertPrFile(cr.number, path);
      if (result.closed) {
        // That was the last file: the request closed itself and its branch
        // is retired, with nothing merged. The dialog's subject is gone, so
        // every list behind it refreshes — and is told it was not applied.
        onResolved('closed');
        return;
      }
      // The file is out of the diff; the branch copy we cached for it is
      // stale. Refetch the detail and drop the cached read so a re-selection
      // (via the scope's baseFiles) reads the restored content.
      asked.current.delete(path);
      setBranchContents((c) => {
        const next = { ...c };
        delete next[path];
        return next;
      });
      setPicked(null);
      const seq = ++detailSeq.current;
      const next = await fetchPrDetail(cr.number);
      if (seq === detailSeq.current) {
        setDetail(next);
        setCarryNotice(null);
      }
      // The selection can land back on this same path (a scope base file), and
      // a cleared cache is only re-read when the read effect runs again.
      setBranchRevision((r) => r + 1);
    } catch (err) {
      setVerbError(err instanceof Error ? err.message : "Couldn't revert this file.");
    } finally {
      setVerbBusy(false);
    }
  }

  // Tolerant read (not useAuth): the dialog renders in tests without the
  // provider, and the email only sharpens the undo affordance.
  const viewerEmail = useContext(AuthContext)?.user?.email ?? '';

  /**
   * The header's approve button, for the selected file: `approve` when it is
   * the viewer's to approve and they have not, `undo` once their own current
   * confirmation is on it, `null` when they cannot approve it at all.
   */
  const selectedApproval = touchesSelected ? approvalByPath.get(selected) : undefined;
  const headerVerb: 'approve' | 'undo' | null = !selectedApproval?.viewerCanApprove
    ? null
    : hasOwnApproval(selectedApproval, viewerEmail)
      ? 'undo'
      : 'approve';
  /** Decline is its own question: a moved file's source writer may approve it, not decline it. */
  const canDeclineSelected = selectedApproval !== undefined && viewerMayDecline(selectedApproval);

  /** Files waiting on THIS viewer — theirs to approve and not yet approved. */
  const mine = useMemo(
    () =>
      (detail?.approvals ?? [])
        .filter(
          (a) =>
            a.inMergeGate && a.viewerCanApprove && !a.isApproved && changedFiles.has(a.path),
        )
        .map((a) => a.path),
    [detail, changedFiles],
  );
  /**
   * Who the unapproved files wait on, when none of them is the viewer's —
   * the tree badge's wording, gathered across the request. Files outside the
   * merge gate hold nothing up and name nobody.
   */
  const waitingOn = useMemo(() => {
    const names = new Set<string>();
    for (const a of detail?.approvals ?? []) {
      if (!a.inMergeGate || viewerFinishesApproval(a)) continue;
      for (const r of a.eligibleApprovers.roles) names.add(r);
      for (const u of a.eligibleApprovers.users) names.add(u.name || u.email);
    }
    return [...names];
  }, [detail]);

  /** The tree's per-file state, in the file list's order. */
  const treeFiles: CrTreeFileState[] = useMemo(() => {
    const statusByPath = new Map((detail?.files ?? []).map((f) => [f.path, f.status]));
    return allFiles.map((path) => {
      // Only files the reader has actually opened can carry the lock: the
      // dialog reads one copy at a time, so a denial is a fact about a file
      // that has been asked for, never a guess about the rest of the list.
      // For the open file that means the SAME failure the pane is showing,
      // base copy included — a refusal of the before-side is still a refusal
      // of this file, and the row says so with the pane's own sentence.
      const failure = path === selected ? selectedFailure : branchFailure.get(path);
      return {
        path,
        changed: changedFiles.has(path),
        added: addedFiles.includes(path),
        status: statusByPath.get(path),
        approval: approvalByPath.get(path),
        deniedNote: failure?.kind === 'denied' ? deniedSentence(failure.folder) : undefined,
      };
    });
  }, [
    detail,
    allFiles,
    changedFiles,
    addedFiles,
    approvalByPath,
    branchFailure,
    selected,
    selectedFailure,
  ]);

  /** The footer's verdicts: apply plainly, apply by covering, or wait. */
  const allApproved =
    detail !== null &&
    detail.approvals.length > 0 &&
    detail.approvals.filter((a) => a.inMergeGate).every((a) => a.isApproved);

  /**
   * The author's or an admin's: delete the request AND its branch, with an
   * armed confirm. `viewerCanDelete` is the server's verdict on both grants.
   */
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /**
   * The armed button names the branch it is about to remove — except for a
   * `suggestions/...` branch, which the platform named for the author and
   * which they never chose: showing them that internal path asks them to
   * confirm something they have no way to recognise. Authors and admins read
   * the same sentence; what varies is the branch, not who is looking.
   */
  const armedDeleteLabel = cr.branch.startsWith('suggestions/')
    ? 'Really delete request and branch?'
    : `Really delete request and branch ${cr.branch}?`;
  async function deleteRequest() {
    if (deleting) return;
    setDeleting(true);
    setVerbError(null);
    try {
      await deleteChangeRequest(cr.number);
      onResolved('closed');
    } catch (err) {
      setVerbError(err instanceof Error ? err.message : "Couldn't delete this change request.");
      setDeleting(false);
      setDeleteArmed(false);
    }
  }

  /**
   * Editing the title and description — the author's, or anyone's who may
   * merge the request (`viewerCanEdit`, the server's verdict; the PATCH route
   * re-checks it). The description field holds the body whole: it is nothing
   * but the description, and a save replaces exactly what the field showed.
   */
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const shownTitle = detail?.title ?? cr.title;
  // The text the form opened with. A save sends only the fields the reader
  // changed FROM it — not from `detail`, which a remote edit may refresh
  // while the form is open — so the untouched field is never written back
  // with a stale draft.
  const editBaseline = useRef({ title: '', description: '' });
  function startEditing() {
    const baseline = { title: shownTitle, description: detail?.body.trim() ?? '' };
    editBaseline.current = baseline;
    setDraftTitle(baseline.title);
    setDraftDescription(baseline.description);
    setEditError(null);
    setEditing(true);
  }
  async function saveEdit() {
    if (saving || !detail) return;
    const title = draftTitle.trim();
    const description = draftDescription.trim();
    const titleChanged = title !== editBaseline.current.title;
    const descriptionChanged = description !== editBaseline.current.description;
    let changes: UpdateChangeRequestInput;
    if (titleChanged) changes = descriptionChanged ? { title, description } : { title };
    else if (descriptionChanged) changes = { description };
    else {
      setEditing(false);
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      await updateChangeRequest(cr.number, changes);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Couldn't save the change request.");
      setSaving(false);
      return;
    }
    // Saved. Every list on the page re-reads — this tab does not wait on its
    // own broadcast — and the dialog shows the new text from a fresh read; a
    // failed read leaves the saved edit saved and shows the last text known.
    window.dispatchEvent(new Event(PR_STALE_EVENT));
    setEditing(false);
    setSaving(false);
    const seq = ++detailSeq.current;
    try {
      const fresh = await fetchPrDetail(cr.number, { fresh: true });
      if (seq === detailSeq.current) {
        setDetail(fresh);
        setCarryNotice(null);
      }
    } catch {
      // The server's `change-request-edited` broadcast re-reads it again.
    }
  }

  /**
   * Apply = record the approvals the gate requires, then merge, then wait for
   * the merge to land. The POST only acks — see `useApplyChangeRequest` for
   * why awaiting it is not an answer.
   */
  const applying = useApplyChangeRequest({
    onApplied: () => onResolved('applied'),
    onFailed: (_number, refusal) => {
      // Git refusing the merge IS the conflict answer — say what happened and
      // what fixes it, instead of leaving a button that will fail again. Any
      // other refusal (an approval the gate is still waiting on, a transient
      // git error) can change under the reader, so it is reported with the
      // button intact.
      if (refusal.conflicts) setBlockedBy('apply');
      else setError(refusal.reason);
    },
  });
  const applyBusy = applying.activeCr === cr.number;

  /**
   * Bring the request up to date: merge the target into its branch on the
   * server, so the proposal sits on the text as it stands now. Success
   * re-reads everything — the head, the fork point, and every file cached
   * from before — and the dialog shows the updated files with one neutral
   * line. A conflict is the same answer an apply conflict is (git refused;
   * nothing was merged), and gets the same help: the prompt for the author's
   * agent.
   *
   * Nobody asks for this: it runs by itself when the dialog opens, from the
   * effect below. There is no button, so the only guards left are the ones
   * that matter — one run per open, and never on top of an apply or of
   * itself.
   */
  const [updating, setUpdating] = useState(false);
  async function updateFromTarget() {
    if (updating) return;
    setUpdating(true);
    setError(null);
    try {
      const result = await refreshChangeRequestFromTarget(cr.number);
      // The branch moved, so every list and every change box behind this
      // dialog is out of date — including their fork points, which this is
      // the only thing that moves.
      window.dispatchEvent(new Event(PR_STALE_EVENT));
      // Forget the copies the merge actually changed — git's own verdict on
      // which, from the server that ran it — before anything else can fail,
      // so the dialog never goes on showing pre-update text for a file the
      // merge rewrote.
      //
      // ONLY those. The reader is looking at these files right now: dropping
      // every copy would blank the pane they are mid-sentence in and re-read
      // the whole request to replace the one file that moved. An unknown
      // answer is not silence — the server sends the request's whole file
      // list when it could not diff, so "drop everything" is still reachable,
      // just no longer the default.
      for (const path of result.updatedPaths) {
        asked.current.delete(path);
      }
      if (result.updatedPaths.length > 0) {
        const updated = new Set(result.updatedPaths);
        setBranchContents((c) =>
          Object.fromEntries(Object.entries(c).filter(([path]) => !updated.has(path))),
        );
        setBranchFailure((m) => new Map([...m].filter(([path]) => !updated.has(path))));
      }
      // The Update's own answer IS the fresh detail — the server assembled it
      // after the merge, with the carried approvals already in it. Fetching
      // the detail again here would make the server build a second one that
      // can only say the same thing, on the slowest path the dialog has.
      //
      // `detailSeq` still gates it: a detail fetch this dialog started before
      // the update must not land on top of this one.
      const seq = ++detailSeq.current;
      if (seq === detailSeq.current) setDetail(result);
      // The fork point moved with the branch, so the "before" side of the
      // open file is re-read too — one file, not the request.
      setBranchRevision((r) => r + 1);
      setBaseRevision((r) => r + 1);
      setBroughtUpToDate(true);
      // The update landed, but the server could not carry the approvals over
      // yet. It says so in a sentence; without it the reader sees approvals
      // go out of date on files nobody changed, with no reason given.
      setCarryNotice(result.approvalCarryNotice ?? null);
    } catch (err) {
      const conflicts =
        err instanceof GitApiError &&
        err.status === 409 &&
        (err.body as { kind?: unknown } | undefined)?.kind === 'change-request-conflicts';
      if (conflicts) setBlockedBy('update');
      else setError(err instanceof Error ? err.message : "Couldn't update this change request.");
    } finally {
      setUpdating(false);
      // Settled either way, and settled for good on this open: a refusal that
      // re-armed itself would merge-and-fail on every render the detail
      // changes, and a success has nothing left to do.
      setAutoUpdateSettled(true);
    }
  }

  /**
   * The open IS the request to bring it up to date.
   *
   * Runs at most once per mount, never against a request that is not open
   * or a reader who may not update it (`behindAndUpdatable`), never on top of
   * a conflict already reported, and never while an apply is running — an
   * apply is a merge on the same branches, and two of them at once is how a
   * request ends up half-landed. An apply that fails without conflicting lets
   * this through afterwards, which is right: the request is still open and
   * still behind.
   */
  const autoUpdateStarted = useRef(false);
  useEffect(() => {
    if (autoUpdateStarted.current || autoUpdateSettled) return;
    // A viewer who may not update it, a request that is not open or does not
    // need one, and a conflict already on screen are all ruled out here
    // rather than recorded: none of them can turn back into an update this
    // open owes.
    if (detail === null || !needsUpdateByThisReader || blocked) return;
    // An apply is a merge on the same two branches; two at once is how a
    // request ends up half-landed. Not settled — just held, so an apply that
    // fails without conflicting still lets this through afterwards.
    if (applyBusy) return;
    // The ref, not the state, is what makes this once-and-only-once: React
    // re-runs an effect twice on mount under StrictMode, and both runs read
    // the same state.
    autoUpdateStarted.current = true;
    // The synchronous setState this reaches is the in-flight marker every
    // effect that starts async work has to raise — the render it costs is the
    // one that disables Approve and Apply. Deferring it would leave them live
    // for a frame, over a verdict the merge is about to move.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void updateFromTarget();
    // `updateFromTarget` is re-created every render and is deliberately not a
    // dependency: the guards above are what make this run once, not the dep
    // list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoUpdateSettled, detail, needsUpdateByThisReader, blocked, applyBusy]);

  // Name the step: recording approvals and merging are separately slow, and one
  // label over both makes the longer half look stalled.
  const applyLabel = applying.phase === 'approving' ? 'Approving…' : 'Applying…';

  const author = changeAuthorName(cr);
  const firstName = author.split(' ')[0];
  const why = descriptionOf(detail?.body);
  const [whyExpanded, setWhyExpanded] = useState(false);
  /**
   * Whether the one-line view is actually hiding anything — a short reason
   * with a pointless "Read more" beside it would be a button that does
   * nothing visible. Measured on the rendered preview (never delivered in
   * tests, so there it stays on the initial synchronous measure): length is
   * a heuristic that reads the source, but Markdown collapses — one source
   * line can render longer than its row and one newline can render shorter.
   */
  const [whyOverflows, setWhyOverflows] = useState(false);
  const whyPreviewRow = useRef<HTMLDivElement>(null);
  const errorBannerRef = useRef<HTMLDivElement>(null);

  // An apply refusal lands in the body above the files; a reader who clicked
  // Apply while scrolled down would otherwise never see it appear. A conflict
  // refusal says the same through the blocked banner instead of an error, so
  // it scrolls into view the same way.
  useEffect(() => {
    if (error === null && blockedBy === null) return;
    errorBannerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error, blockedBy]);

  useEffect(() => {
    const row = whyPreviewRow.current;
    const preview = row?.firstElementChild;
    if (!row || !preview) return;

    const measure = () => {
      // Compare with the full row so the button's own width cannot keep it visible.
      setWhyOverflows(preview.scrollWidth > row.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [why, whyExpanded, editing]);

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={`Change request: ${shownTitle}`}
    >
      <div className="absolute inset-0 bg-scrim" onClick={onClose} />

      <Surface
        tone="surface"
        radius="2xl"
        elevation="overlay"
        className="relative mx-auto mt-[4vh] mb-[4vh] flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden"
      >
        <div className="flex shrink-0 items-start gap-4 px-4 pt-7 sm:px-8">
          {/* Bounded: a maximum-length title or branch must not push the files
              and the verdict out of a fixed-height dialog. */}
          <div className="min-h-0 max-h-[25vh] min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">
            <p className="text-label font-semibold uppercase text-ink-faint">Change request</p>
            {editing ? (
              <TextField
                className="mt-1 text-title font-medium"
                aria-label="Title"
                value={draftTitle}
                maxLength={256}
                disabled={saving}
                onChange={(e) => setDraftTitle(e.target.value)}
              />
            ) : (
              <h1 className="mt-1 text-title font-medium text-ink">{shownTitle}</h1>
            )}
            <p className="mt-2 flex flex-wrap items-center gap-2 text-detail text-ink-muted">
              <span>{author}</span>
              <span aria-hidden="true" className="text-ink-faint">·</span>
              <span className="font-mono">{cr.branch}</span>
            </p>
          </div>
          {detail?.viewerCanEdit && !editing && (
            <Button variant="quiet" size="sm" onClick={startEditing}>
              Edit
            </Button>
          )}
          <Button variant="quiet" size="sm" onClick={onClose} aria-label="Close change request">
            ✕
          </Button>
        </div>

        {/* The body between the header and the verdict is ONE scroll area:
            an essay of a description, the banners and the files all scroll
            together, and the reader never meets a scroll region inside a
            scroll region while reading top to bottom. The footer stays put —
            a decision the reader has to scroll to find is one they will make
            without reading.

            Why, in the author's words. Omitted rather than faked when the
            request carries no description — an empty quote block reads as the
            author having said nothing worth reading.

            ONE line by default, because agents write essays: the decision is
            made on the diff below, and Read more opens the whole layout. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="shrink-0">
            {editing && (
              <div className="mx-4 mt-5 sm:mx-8">
                <TextAreaField
                  className="max-h-[40vh] min-h-32"
                  aria-label="Description"
                  placeholder="Why this change, in your words"
                  value={draftDescription}
                  maxLength={64_000}
                  disabled={saving}
                  onChange={(e) => setDraftDescription(e.target.value)}
                />
                {editError && (
                  <Banner tone="danger" role="alert" className="mt-3">
                    {editError}
                  </Banner>
                )}
                <div className="mt-3 flex items-center gap-3">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={saving || draftTitle.trim().length === 0}
                    onClick={() => void saveEdit()}
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </Button>
                  <Button variant="quiet" size="sm" disabled={saving} onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {!editing && why && (
              <blockquote
                className="mx-4 mt-5 border-l-2 border-line-strong pl-4 text-body text-ink sm:mx-8"
              >
                {whyExpanded ? (
                  <>
                    <ChangeRequestMarkdown>{why}</ChangeRequestMarkdown>
                    <button
                      type="button"
                      className="text-detail font-medium text-ink-faint transition-colors hover:text-ink"
                      onClick={() => setWhyExpanded(false)}
                    >
                      Hide
                    </button>
                  </>
                ) : (
                  <div ref={whyPreviewRow} className="flex items-baseline gap-3">
                    <ChangeRequestMarkdown preview>{why}</ChangeRequestMarkdown>
                    {whyOverflows && (
                      <button
                        type="button"
                        className="shrink-0 text-detail font-medium text-ink-faint transition-colors hover:text-ink"
                        onClick={() => setWhyExpanded(true)}
                      >
                        Read more
                      </button>
                    )}
                  </div>
                )}
              </blockquote>
            )}

            {/* Never state a scale we do not have yet. `detail` can take many
                seconds, and "0 files · +0 −0" is not a loading state — it is a
                claim that this change request does nothing. */}
            <p className="mt-5 px-4 text-detail tabular-nums text-ink-faint sm:px-8">
              {detail === null ? (
                'Measuring the change…'
              ) : (
                <>
                  {scale.files} file{scale.files === 1 ? '' : 's'} ·{' '}
                  <span className="text-ok">+{scale.plus}</span>{' '}
                  <span className="text-danger">−{scale.minus}</span>
                </>
              )}
            </p>

            <div className="mx-4 mt-4 empty:hidden overflow-hidden rounded-lg sm:mx-8">
              <GitSyncFailedBanner workspaceId={sourceWorkspaceId} />
            </div>

            {(error ?? carryNotice) && (
              <div ref={errorBannerRef}>
                <Banner tone="danger" role="alert" className="mx-4 mt-4 sm:mx-8">
                  {error ?? carryNotice}
                </Banner>
              </div>
            )}

            {/* A refusal from an attempt this dialog did not make — another
                owner's, an admin's, or this reader's own in another tab. Its own
                attempt speaks through `error` / `blocked` above instead. */}
            {!error && !blocked && !applyBusy && detail?.lastApplyFailure && (
              <Banner tone="danger" role="alert" className="mx-4 mt-4 sm:mx-8">
                <b className="font-semibold">
                  {detail.lastApplyFailure.byName
                    ? `${detail.lastApplyFailure.byName} could not apply this`
                    : 'The last apply did not land'}
                </b>
                : {friendlyGitMessage(detail.lastApplyFailure.reason)}
              </Banner>
            )}

            {/* Git refused. Both refusals end in the same place — the proposal has
                to be redone against the text as it stands — so both hand the
                author's agent the prompt. What differs is what was attempted:
                saying "can't apply" about an update nobody asked for sends the
                reader looking for a decision that was never made. Neither
                sentence names a branch. */}
            {blockedBy !== null && (
              <div ref={errorBannerRef}>
                <Banner tone="wait" role="alert" className="mx-4 mt-4 sm:mx-8">
                  {blockedBy === 'update' ? (
                    <>
                      <b className="font-semibold">Can't bring this up to date</b>: what everyone sees
                      has changed since this was proposed, and the two can't be combined
                      automatically. This request needs a hand.
                    </>
                  ) : (
                    <>
                      <b className="font-semibold">Can't apply</b>: files changed after {firstName}{' '}
                      wrote this, so there is no honest before and after to apply. It has to be redone
                      against the current text.
                    </>
                  )}
                  <div className="mt-2.5">
                    <ConflictHelp prompt={conflictResolutionPrompt(cr)} />
                  </div>
                </Banner>
              </div>
            )}

            {/* The target moved on IN A FILE THIS REQUEST CHANGES, and this reader
                is not one of the people who can do anything about it. A target
                that moved elsewhere says nothing here, because nothing about this
                request has gone stale. Everyone who CAN update it never sees this
                either: the dialog is already doing it, or has said so above.
                "What everyone sees" is the phrase the Deployment page uses for
                the same thing — a business user does not know what a branch is,
                and this dialog never tells them. */}
            {detail !== null &&
              detail.needsUpdate &&
              detail.state === 'open' &&
              !detail.viewerCanUpdate &&
              !blocked && (
                <Banner tone="neutral" role="status" className="mx-4 mt-4 sm:mx-8">
                  What everyone sees has changed since this was proposed. Its author, or someone who
                  can apply it, brings it up to date by opening it.
                </Banner>
              )}

            {/* It happened, and that is all: one neutral line, no banner, no
                button. The reader did not ask for the update and has nothing to
                decide about it — they only need to know the files below are the
                proposal against the current text, not against the text it was
                written on. */}
            {broughtUpToDate && !bringingUpToDate && (
              <p role="status" className="mt-3 px-4 text-detail text-ink-faint sm:px-8">
                Brought up to date with what everyone sees.
              </p>
            )}

            {/* The update the open is running, ABOVE the files rather than in
                place of them. The proposal is on screen from the first render and
                stays there: a merge into a file it changes can move a line or two
                of it, which is worth saying and is not worth making every reader
                wait through a merge to see anything at all. What the update can
                change is the VERDICT, so Approve and Apply are the two things
                that wait for it (below), and the reading does not. */}
            {bringingUpToDate && (
              <p role="status" className="mt-3 px-4 text-detail text-ink-faint sm:px-8">
                Checking against the latest version…
              </p>
            )}
          </div>

          {/* A request that no longer changes anything — everything it proposed
              has since landed on (or been removed from) the target, or its only
              change was one the merge never takes (roles.yaml). The file grid
              below would render a blank pill over an eternal "Loading…", which
              reads as a hang; the truth is simpler and gets said instead. */}
          {detail !== null && allFiles.length === 0 ? (
            <div className="mt-4 min-h-0 flex-1 px-4 sm:px-8">
              <p className="mx-auto max-w-[52ch] py-10 text-center text-detail text-ink-faint">
                This request doesn't change anything anymore. What it proposed is already part of
                the current text, or has since been removed on its branch — there is nothing left
                to review or apply.{' '}
                {/* Withdraw is not in this dialog; Delete is, right below. Point
                    at the verb the reader can actually reach from here. */}
                {detail.viewerIsAuthor ? 'You can delete it below.' : `${firstName} can delete it.`}
              </p>
            </div>
          ) : (
          <>
          {/* The folder on the left, the file with the change marked in it on the
              right — the same reading as version history. */}
          <div
            className={cn(
              'mt-4 grid flex-1 grid-cols-1 px-4 sm:px-8',
              // A stable viewport for the file pane: the grid never shrinks below
              // 60vh and its rows are bounded, so a long file still scrolls
              // inside the pane while the body around it scrolls in the one
              // scroll area.
              'min-h-[60vh] grid-rows-[auto_minmax(0,1fr)] gap-3',
              'md:grid-cols-[17rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:gap-7',
            )}
          >
            <Surface
              tone="surface"
              radius="lg"
              elevation="none"
              className="max-h-[20vh] self-start overflow-y-auto p-2 md:max-h-full"
            >
              <CrFileTree
                files={treeFiles}
                selected={selected}
                currentUserEmail={viewerEmail}
                onSelect={(p) => setSelected(p)}
                onRevert={(p) => void revertFile(p)}
                busy={verbBusy || applyBusy}
              />
            </Surface>

            <div className="flex min-h-0 flex-col">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
                <span className="basis-full truncate font-mono text-meta text-ink-faint md:basis-auto">
                  {selected}
                  {detail === null
                    ? ''
                    : touchesSelected
                      ? // Nothing is marked in a rendered document: the pane
                        // below shows the proposed version whole, and says so.
                        selectedPreview !== null
                        ? ''
                        : ' · what changes is marked'
                      : ' · not touched by this request'}
                </span>
                {/* Where the reviewer is reading, labelled — the tree's check is
                    status only. Right after the header text in the tab order. */}
                {headerVerb && (
                  <Button
                    variant={headerVerb === 'approve' ? 'primary' : 'outline'}
                    size="tiny"
                    className="ml-auto shrink-0"
                    disabled={verbBusy || applyBusy || bringingUpToDate}
                    onClick={() => {
                      setDeclineArmedFor(null);
                      void toggleApprove(selected, headerVerb === 'undo');
                    }}
                  >
                    {headerVerb === 'approve' ? 'Approve this file' : 'Approved – Undo'}
                  </Button>
                )}
                {/* Approve's counterpart, beside it: the tree's right-click
                    "Revert file…" was the only way to say no to one file, and
                    nobody found it. Same verb, same gate (a changed file the
                    viewer may decline: `viewerMayDecline`, which for a moved
                    file is write on its path, not the approval rule), same
                    armed second click. */}
                {canDeclineSelected && (
                  <Button
                    variant="danger"
                    size="tiny"
                    className={headerVerb ? 'shrink-0' : 'ml-auto shrink-0'}
                    title="Take this file's changes out of the request. The other files stay in it."
                    disabled={verbBusy || applyBusy || bringingUpToDate}
                    onClick={() => {
                      if (declineArmedFor === selected) {
                        setDeclineArmedFor(null);
                        void revertFile(selected);
                      } else {
                        setDeclineArmedFor(selected);
                      }
                    }}
                  >
                    {declineArmedFor === selected ? 'Really decline this file?' : 'Decline this file'}
                  </Button>
                )}
              </div>
              {/* The move, named. A rename's diff is otherwise unexplainable —
                  either it reads as an ordinary edit to a file that isn't there
                  under that name, or (a pure move) as no change at all. Sits
                  above the pane so it covers the rendered-markdown reading and
                  the marked-source one alike. */}
              {movedFrom && (
                <p className="truncate pb-1 font-mono text-meta text-ink-faint">
                  Moved: {movedFrom} → {selected}
                </p>
              )}
              {isRemoved && selectedPreview !== null && (
                <p className="pb-1 text-meta text-ink-faint">
                  This request DELETES this file. Below is the version everyone sees today, which
                  would go.
                </p>
              )}
              {oldPathUnreadable && (
                <p className="pb-1 text-meta text-ink-faint">
                  The old path couldn't be read, so there is nothing to mark this against —
                  showing the file's new content as it stands on the change request.
                </p>
              )}
              {verbError && (
                <Banner tone="danger" role="alert" className="mb-2">
                  {verbError}
                </Banner>
              )}
              <div className="min-h-0 flex-1 overflow-y-auto">
                {/* The diff only needs the two file contents, so it renders as
                    soon as those arrive rather than waiting on the (slow) detail
                    fetch that tells us which files were touched. */}
                {selectedIsBinary ? (
                  // Which branch this pane reads — and whether there is a
                  // current version to offer beside it — is a fact about the
                  // FILE LIST, so the pane waits for the detail rather than
                  // guessing and flipping branches under the reader.
                  detail === null ? (
                    <p className="py-6 text-center text-detail text-ink-faint">Loading…</p>
                  ) : selectedPreview !== null ? (
                    // The proposed document itself, with the viewer the file
                    // page uses. A file the request does not touch reads from
                    // the TARGET branch instead — there is no proposed version
                    // of it, and the current one is what there is to show.
                    <BranchFilePreview
                      branch={selectedPreview.branch}
                      repoRelativePath={selected}
                      label={selectedPreview.label}
                      currentVersionBranch={selectedPreview.currentVersionBranch}
                      currentVersionPath={selectedPreview.currentVersionPath}
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-4 py-6">
                      <p className="text-center text-detail text-ink-faint">
                        {isRemoved
                          ? 'A binary file (an image, a document…) this request DELETES. There is no text to compare; the bytes below are the ones that would go.'
                          : isAdded
                            ? 'A new binary file (an image, a document…). There is no text to compare. Apply the request to take it as proposed.'
                            : touchesSelected
                              ? 'A binary file (an image, a document…) changed in this request. There is no text to compare.'
                              : 'A binary file. No text to show, and this request does not touch it.'}
                      </p>
                      {/* No viewer renders this format, so the bytes themselves
                          are the only honest offer — from the request's branch,
                          so what downloads is what would be applied. */}
                      <BranchFileDownload
                        branch={touchesSelected && !isRemoved ? cr.branch : targetBranch}
                        repoRelativePath={selected}
                        label={
                          touchesSelected && !isRemoved
                            ? 'Download the proposed file'
                            : 'Download the file'
                        }
                      />
                    </div>
                  )
                ) : mdPayload !== null && !branchFailure.has(selected) ? (
                  // An untouched file arrives here too and simply renders as a
                  // clean document — identical sides diff to all-same blocks —
                  // so the reader gets prose everywhere, marked or not.
                  //
                  // No link resolvers, deliberately. This dialog shows a diff of
                  // the CHANGE REQUEST's branch, while the navigation hooks
                  // resolve against the branch that is checked out — so wiring
                  // them through would send a reviewer to a different branch's
                  // copy of whatever they clicked, and an id-link to a node the
                  // change request itself creates would resolve to nothing with
                  // only a console warning. Links therefore render as inert
                  // anchors; everything else the KB pipeline brings (rendered
                  // details blocks, mermaid, sanitised HTML, escaped link
                  // destinations) applies here as it does in the document view.
                  // Navigating away from a modal mid-review would also lose the
                  // review context, so inert is the better default regardless.
                  //
                  // Images are named, not fetched, for the same reason: the
                  // bytes on the checked-out tree are not the request's, and a
                  // screenshot the request adds is not there at all (`?ref=` in
                  // TODOS.md).
                  <MarkdownDiffViewer payload={mdPayload} />
                ) : (
                <MarkedFile
                  diff={diff}
                  raw={rawFallback}
                  failure={selectedFailure}
                  onRetry={retrySelectedRead}
                />
                )}
              </div>
            </div>
          </div>
          </>
          )}
        </div>

        {/* The verdict. Fixed to the bottom of the surface — a decision the
            reader has to scroll to find is one they will make without reading. */}
        <div className="mt-4 shrink-0 border-t border-line bg-sunken px-4 py-4 sm:px-8">
          {/* What is the viewer's to approve, above the verdict: a count and
              one button for all of them, or who everyone is waiting on. */}
          {/* Shown during a running update too, with its button disabled: the
              files are on screen, so the line that says whose approval they
              are waiting on belongs on screen with them. Only the ACT of
              approving waits for the merge. */}
          {/* Bounded: a long waiting-on list must not push the verdict row
              with Apply and Delete out of reach. */}
          {!blocked &&
            detail !== null &&
            allFiles.length > 0 &&
            (mine.length > 0 || !canApply) && (
            <div className="mb-3 flex max-h-[20vh] flex-wrap items-center gap-3 overflow-y-auto">
              <p className="text-meta font-medium text-ink">
                {mine.length > 0
                  ? `Your approval is needed on ${mine.length} file${mine.length === 1 ? '' : 's'}`
                  : waitingOn.length > 0
                    ? `Waiting on ${waitingOn.join(', ')}`
                    : ((detail.mergeWarnings[0] && friendlyGitMessage(detail.mergeWarnings[0])) ??
                      'Waiting on approval from the files’ owners — applying is theirs to do.')}
              </p>
              {mine.length > 1 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={verbBusy || applyBusy || bringingUpToDate}
                  onClick={() => void approveAllMine(mine)}
                >
                  Approve all mine
                </Button>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto max-w-[52ch] text-meta text-ink-muted">
            {blocked
              ? `Nothing changes for anyone until ${firstName} proposes it again against the current text.`
              : bringingUpToDate
                ? ''
                : detail === null
                ? ''
                : allFiles.length === 0
                  ? 'Applying would change nothing, so the button stays away.'
                  : canApply && mine.length === 0
                    ? 'Every agent that connects after this picks it up. There is no staged rollout.'
                    : ''}
          </p>
          {/* The author and admins carry the destructive verb: delete the
              request AND its branch, armed on the first click.
              `viewerCanDelete` is the server's verdict on both grants — the
              DELETE route re-checks it. Shown while `blocked` on purpose: a
              request stuck on a conflict is exactly the one its author most
              wants to throw away and propose again. */}
          {detail?.viewerCanDelete && (
            deleteArmed ? (
              <>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={deleting}
                  onClick={() => void deleteRequest()}
                >
                  {deleting ? 'Deleting…' : armedDeleteLabel}
                </Button>
                <Button variant="quiet" size="sm" disabled={deleting} onClick={() => setDeleteArmed(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button
                variant="quiet"
                size="sm"
                className="text-danger"
                onClick={() => setDeleteArmed(true)}
              >
                Delete request
              </Button>
            )
          )}
          {/* Apply exists only when the viewer can actually deliver the
              verdict. All files approved → plain Apply. Some not yet approved
              but every one of them approvable BY THIS VIEWER (write access) →
              the same click, named for what it is: their authority covers the
              missing approvals. Anyone else gets the waiting line above. */}
          {/* Rendered throughout a running update, disabled rather than
              absent: a primary button that appears under the reader's cursor
              a second after the dialog opens is a click they did not aim. */}
          {!blocked && canApply && (
            <Button
              variant="primary"
              size="sm"
              disabled={applyBusy || verbBusy || bringingUpToDate}
              onClick={() => applying.apply(cr)}
            >
              {applyBusy ? applyLabel : allApproved ? 'Apply changes' : 'Bypass approval and apply'}
            </Button>
          )}
          </div>
        </div>
      </Surface>
    </div>
  );
}

/**
 * The request's description, or nothing. The body IS the description — the
 * server writes nothing of its own into it — so the quote under the title is
 * the whole of what the author wrote, and the same text the Edit control
 * offers. Nothing when nobody wrote one (the propose flow may leave it empty).
 */
function descriptionOf(body: string | undefined): string | null {
  const text = body?.trim() ?? '';
  return text.length > 0 ? text : null;
}

/**
 * The file with the change marked in it — one document, not two panes. Removed
 * passages stay in place struck through, added ones sit where they will land,
 * so what you read is the file as it would become.
 *
 * Markdown never reaches this view when both sides are in — it renders
 * through `MarkdownDiffViewer` above. This is the presentation for the files
 * that ARE source (yaml, scripts, config, the access rules file), plus the loading and unreadable
 * states for everything.
 */
function MarkedFile({
  diff,
  raw,
  failure,
  onRetry,
}: {
  diff: DiffLine[] | null;
  raw: string | null;
  /**
   * Why the copy this pane needs could not be read — `null` when it could.
   * Two forms, whichever side failed: a refusal, which a person has to lift,
   * and everything else, which another attempt might.
   */
  failure?: ReadFailure | null;
  /** Re-fetch this file. Offered only beside the retryable form. */
  onRetry(): void;
}) {
  if (failure) {
    return (
      <p className="py-6 text-center text-detail text-ink-faint">
        {failure.kind === 'denied' ? (
          deniedSentence(failure.folder)
        ) : (
          <>
            {readErrorLead(failure.reason)}{' '}
            {/* The retry IS the sentence's last words — a reader told to try
                again should not then have to find where. */}
            <button
              type="button"
              className="underline underline-offset-2 transition-colors hover:text-ink"
              onClick={onRetry}
            >
              Try again
            </button>
            .
          </>
        )}
      </p>
    );
  }
  if (raw !== null) {
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-detail leading-relaxed text-ink-muted">
        {raw}
      </pre>
    );
  }
  if (diff === null) {
    return <p className="py-6 text-center text-detail text-ink-faint">Loading…</p>;
  }
  return (
    <pre className="lib-sug whitespace-pre-wrap break-words font-mono text-detail leading-relaxed text-ink-muted">
      {diff.map((l, i) =>
        l.kind === 'removed' ? (
          <del key={i} className="block">
            {l.text || ' '}
          </del>
        ) : l.kind === 'added' ? (
          <ins key={i} className="block">
            {l.text || ' '}
          </ins>
        ) : (
          <div key={i}>{l.text || ' '}</div>
        ),
      )}
    </pre>
  );
}
