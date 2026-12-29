import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useWorkspace } from '../state/workspace.context';
import { WorkspaceApiError } from '../services/workspace.api';
import { useGit } from '../../git';
import { readPersistedTabs } from '../utils/tab-persistence';
import { syncFileTraceFlag, traceFiles } from '../utils/file-trace';
import {
  KNOWLEDGE_HOME,
  fetchNodeId,
  kbFileUrl,
  rememberNode,
  useAddressedFile,
  useFileNav,
} from '../routing/kb-routes';
import { Banner, Button, Surface, useLatestRef } from '../../../shared/components';
import { FileViewer } from './FileViewer';
import { appHostingPath, useAppRegistry, useRootClaims } from '../../../core/registry';
import { ErrorScreen } from './ErrorScreen';
import { DeletedFileNotice } from './DeletedFileNotice';
import { addressInSpace, branchLabel, isIdSegment, useSpaceLocation } from '../../spaces';

type SyncError =
  | { kind: 'dirty'; current: string; target: string; dirtyFilenames: string[] }
  | { kind: 'file-missing'; path: string }
  /** The branch itself is gone from the repository (deleted on the host). */
  | { kind: 'branch-gone'; branch: string }
  | { kind: 'file-denied'; path: string }
  | { kind: 'file-load-failed'; path: string; message: string }
  | null;

/** Goes on to where `path` is now, when the distribution knows it as a node in no space (`AppRegistry.outsideSpaces`). Draws nothing. */
function LeadElsewhere({ path }: { path: string }) {
  const navigate = useNavigate();
  const { outsideSpaces } = useAppRegistry();
  useEffect(() => {
    if (!outsideSpaces) return;
    let cancelled = false;
    outsideSpaces.find(path).then(
      (to) => {
        if (to && !cancelled) navigate(to, { replace: true });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [outsideSpaces, path, navigate]);
  return null;
}

/**
 * The file an address names, in the viewer: `/knowledge/<Space>/<id>` for a
 * file that has an id, `/knowledge/<Space>/<path>` for one that has none, or
 * the same under Skills & Tools (`WorkspaceItemRoute` draws it there for a
 * file that is no skill's or tool's page). The address is read by
 * `useSpaceLocation` and `useAddressedFile` and by nothing else here: they
 * give the branch to stand on (the space's default branch, or the draft the
 * address names) and the workspace path of the file. With no path it is the
 * space with no file open.
 *
 * A file under a root an app claims (`AppDef.roots`) is opened in that app by
 * its path address, so its path is never replaced by its id, and an id
 * address that names it is replaced by its path address.
 */
export function FileRoute() {
  const navigate = useNavigate();
  const location = useLocation();
  const here = useSpaceLocation();
  const addressed = useAddressedFile({ correct: true });
  const claims = useRootClaims();
  // Empty when the address names no space this person can open: every effect
  // below waits on it, and the route leaves for the home page at the end.
  const branchFromUrl = here?.branch ?? '';
  // The file the tab system loads: the workspace path the address names, or
  // none at the root of a space. Empty too while an id is being resolved, so
  // the id is never loaded as the path it also spells.
  const pathFromUrl = addressed.path;
  const namesAFile = !!here && here.inside !== '';

  const workspace = useWorkspace();
  const git = useGit();
  const { openWorkspacePath } = useFileNav();
  const [error, setError] = useState<SyncError>(null);
  // True while a manual Retry is re-fetching, so the button can disable itself
  // and avoid stacking concurrent reads on a double-click.
  const [retrying, setRetrying] = useState(false);

  const currentBranch = git.status?.branch ?? null;
  // In-memory edits the user typed into the renderer but hasn't saved yet,
  // computed across ALL open tabs. Without this, switching branches could
  // discard typed-but-unsaved bytes silently in any background tab.
  const hasUnsavedEdits = workspace.hasUnsavedFileChanges;

  // (workspaceId, branch) pair we've successfully hydrated tabs for. Reset to
  // null on branch switch so re-hydration fires for the new branch.
  const lastHydratedKeyRef = useRef<string | null>(null);
  // `?trace=files` diagnostics only (see `utils/file-trace`): numbers each
  // hydration so overlapping ones show in the console in start/settle order.
  const hydrateSeqRef = useRef(0);
  const traceOn = syncFileTraceFlag(location.search);

  const {
    workspaceId,
    workspaceBranch,
    openFilePath,
    addTab,
    hydrateTabs,
    setPersistenceBranch,
    dirtyTabFilenames,
  } = workspace;

  // ── An id address for a hosted file → its path address ───────────────────
  // The path address is the one that opens the file in the app hosting its
  // root. The id address would keep it here. Same entry, same state and query.
  const hostedPath =
    addressed.id !== null && appHostingPath(claims, addressed.path, workspace.kbDirName)
      ? addressed.path
      : null;
  useEffect(() => {
    if (!hostedPath) return;
    const pathAddress = kbFileUrl(branchFromUrl, hostedPath);
    if (pathAddress === null) return;
    navigate(pathAddress + location.search + location.hash, { replace: true, state: location.state });
  }, [hostedPath, branchFromUrl, navigate, location.search, location.hash, location.state]);

  // ── A path address → the file's id address ───────────────────────────────
  // Once the file is the active tab, its id is asked and the path in the
  // address is replaced by it. A file with no id keeps its path address.
  // An address already by id does nothing, so this cannot go back and forth.
  // It waits for `openFilePath` so the tab already open is the one reused.
  //
  // The swap is the SAME history entry under its canonical name, so it keeps
  // the entry's router state: a `startEditing` request not yet acted on must
  // survive it. Read through a ref at the moment of the swap, so a request
  // the viewer has consumed in the meantime is not put back. The query rides
  // along for the same reason: it is the entry's view (`?fullscreen=1`) and
  // its draft (`?draft=`).
  const routerStateRef = useLatestRef<unknown>(location.state);
  const searchRef = useLatestRef(location.search);
  const hereSpace = here?.space ?? null;
  const addressedById = addressed.id !== null || addressed.resolving;
  useEffect(() => {
    if (addressedById || !hereSpace || !pathFromUrl || !branchFromUrl) return;
    if (appHostingPath(claims, pathFromUrl, workspace.kbDirName)) return;
    if (openFilePath !== pathFromUrl) return;
    let cancelled = false;
    (async () => {
      const nodeId = await fetchNodeId(branchFromUrl, pathFromUrl);
      if (cancelled || !nodeId || !isIdSegment(nodeId)) return;
      // The id address is about to ask which file this id is: it is this one.
      rememberNode(branchFromUrl, nodeId, pathFromUrl);
      navigate(addressInSpace(hereSpace, nodeId) + searchRef.current + location.hash, {
        replace: true,
        state: routerStateRef.current,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [addressedById, hereSpace, pathFromUrl, branchFromUrl, openFilePath, location.hash, navigate, routerStateRef, searchRef, claims, workspace.kbDirName]);

  // ── Branch sync + hydrate + URL → state (forward direction) ──────────────

  // Everything the decisions below read, so one console line says which gate
  // held the page. A no-op unless the trace is on.
  const trace = (decision: string, extra: Record<string, unknown> = {}) => {
    if (!traceOn) return;
    traceFiles(decision, {
      url: location.pathname,
      branchFromUrl,
      pathFromUrl,
      gitStatusBranch: currentBranch,
      gitAvailability: git.availability,
      gitLastError: git.lastError,
      workspaceId,
      workspaceBranch,
      bootstrapError: workspace.bootstrapError,
      hydrationKey: `${workspaceId}.${branchFromUrl}`,
      lastHydratedKey: lastHydratedKeyRef.current,
      openTabs: workspace.openTabs.map((t) => t.path),
      openFilePath,
      hasUnsavedEdits,
      ...extra,
    });
  };

  // Trace only: a failed first bootstrap leaves `workspaceId` null and changes
  // only `bootstrapError`, which the effect below does not re-run on (and must
  // not: a re-run cancels an in-flight hydration). Log that wait from here, and
  // again for each file click made while it lasts, so the console names the
  // URL that stayed blank.
  useEffect(() => {
    if (!workspaceId) trace('wait:no-workspace');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, workspace.bootstrapError, location.pathname, traceOn]);

  useEffect(() => {
    if (!workspaceId) return;
    if (!branchFromUrl) return;

    let cancelled = false;
    const branchKnown = currentBranch !== null;

    /**
     * A 404 on a path URL can name a skill FOLDER: a folder has no bytes to
     * read, so its `SKILL.md` on the same branch is the page the link meant.
     * Open that and put it in the URL. True when it opened. An id URL, or a
     * path whose last segment has a dot (`Missing.md`, `SKILL.md`), names a
     * file, not a folder.
     */
    const openSkillFile = async (): Promise<boolean> => {
      if (segmentIsId || basename(pathFromUrl.replace(/\/$/, '')).includes('.')) return false;
      const skillPath = `${pathFromUrl.replace(/\/$/, '')}/SKILL.md`;
      try {
        await addTab(skillPath);
      } catch {
        return false;
      }
      if (cancelled) return true;
      setError(null);
      navigate(
        `${location.pathname.replace(/\/$/, '')}/SKILL.md${location.search}${location.hash}`,
        { replace: true },
      );
      return true;
    };
    // BOTH the workspace and the status it reported have to be on the URL's
    // branch. They are two different facts:
    //   - `workspaceBranch` is what `workspaceId` IS (decoded straight off the
    //     id, so it moves in the same tick as the workspace).
    //   - `currentBranch` is what the last status refresh said, which is
    //     fetched against a workspace and lags a switch — and `useGitState`
    //     RETAINS the previous branch when a refresh fails.
    // A retained status can therefore name the URL's branch while
    // `workspaceId` already serves a different one: switch main → alice/draft,
    // the status refresh against alice/draft's workspace fails and keeps
    // saying `main`, then the user goes back to /workspace/main/... On the
    // status alone that reads as a match, and the hydrate below would read
    // main's paths out of alice/draft's workspace. Requiring the workspace
    // itself to agree makes that impossible; the mismatch falls through to the
    // re-bootstrap below, which is the recovery.
    const branchMatches =
      branchKnown && currentBranch === branchFromUrl && workspaceBranch === branchFromUrl;

    // Nothing is read until we know which branch `workspaceId` is serving.
    // Before, an unknown status (`gitStatusBranch=null` — every fresh browser
    // session) fell straight through to the hydrate below and read the URL's
    // path out of whatever workspace the first bootstrap happened to return.
    // On a URL for a file that only exists on another branch that is a 404,
    // dropped on the floor, followed by a silent wait for the next status
    // poll. A read against the wrong branch is never useful: at best it is
    // the wrong file's bytes, at worst a 404 for a file that exists.
    if (!branchKnown) {
      trace('wait:git-status');
      return;
    }

    (async () => {
      // 1) URL points at a different branch than the workspace currently
      //    backing this route. Under the per-branch workspace model
      //    (`workspaces/<encodeURIComponent(branch)>/`), the "switch" is
      //    purely a workspace re-bootstrap to the new branch's clone — no
      //    git checkout, no server round-trip beyond cloning if needed.
      //    Setting `persistenceBranch` is what drives that bootstrap (see
      //    `useWorkspaceState`); when it resolves, `workspaceId` changes,
      //    `useGitState` re-fetches status against the new workspace, and
      //    this effect re-runs with `branchMatches === true` to proceed to
      //    the hydrate step.
      //
      //    The ONLY gate is in-memory tab dirtiness — typed-but-not-saved
      //    bytes in an open tab haven't reached the lock-release commit
      //    yet, and re-bootstrapping would discard them. Git working-tree
      //    state is NOT a gate here: per the save=share invariant the
      //    working tree is never dirty, and even if a bug leaves it dirty
      //    the user is moving to a different on-disk workspace anyway.
      if (!branchMatches) {
        if (hasUnsavedEdits) {
          trace('blocked:dirty');
          setError({
            kind: 'dirty',
            current: currentBranch,
            target: branchFromUrl,
            dirtyFilenames: dirtyTabFilenames,
          });
          return;
        }
        trace('wait:branch-mismatch');
        setError(null);
        setPersistenceBranch(branchFromUrl);
        // Bail out and wait for the bootstrap to update workspaceId +
        // currentBranch. The hydration block below keys on
        // `(workspaceId, branch)` so it won't fire until both reflect the
        // new branch.
        return;
      }

      // 2) Hydrate tabs once per (workspaceId, branch) pair. This handles
      // both the persisted state and the URL deeplink in one pass — the URL
      // path (if any) is appended to the persisted paths and used as the
      // requested active path.
      const hydrationKey = `${workspaceId}.${branchFromUrl}`;
      if (lastHydratedKeyRef.current !== hydrationKey) {
        const persisted = readPersistedTabs(workspaceId, branchFromUrl);
        const paths = persisted.paths.slice();
        if (pathFromUrl && !paths.includes(pathFromUrl)) {
          paths.push(pathFromUrl);
        }
        const activePath = pathFromUrl || persisted.activePath;
        setPersistenceBranch(branchFromUrl);
        const hydrateSeq = ++hydrateSeqRef.current;
        trace('hydrate:start', { hydrateSeq, paths, activePath });
        try {
          const { surviving, dropped, denied, superseded } = await hydrateTabs(paths, activePath);
          // The shared `openTabs`/`openFilePath` are this render's, from before
          // the hydration; log what it left open, picking the active tab the
          // way `hydrateTabs` does.
          trace('hydrate:settled', {
            hydrateSeq,
            cancelled,
            surviving,
            dropped,
            denied,
            openTabs: surviving,
            openFilePath:
              activePath && surviving.includes(activePath)
                ? activePath
                : (surviving[surviving.length - 1] ?? null),
          });
          if (cancelled) return;
          // A hydration that never reached the tab strip — the workspace moved
          // to another branch, or a newer restore overtook it — is not a
          // hydration of this key. Recording it would mark the branch done
          // while its tabs were never opened, and (`hydratedKeyRef` unset on
          // the hook's side) never persisted again either. Leave the marker
          // alone so the next run redoes it, and classify nothing: these
          // results describe a strip that isn't on screen.
          if (superseded) {
            trace('hydrate:superseded', { hydrateSeq });
            return;
          }
          lastHydratedKeyRef.current = hydrationKey;
          // If the URL deeplinked to a path that 404'd or 403'd, say why
          // nothing is showing. Persisted (non-deeplinked) tabs that fell in
          // either bucket were silently auto-closed by hydrateTabs.
          if (pathFromUrl && denied.includes(pathFromUrl)) {
            setError({ kind: 'file-denied', path: pathFromUrl });
          } else if (pathFromUrl && dropped.includes(pathFromUrl)) {
            if (!(await openSkillFile()) && !cancelled) {
              setError({ kind: 'file-missing', path: pathFromUrl });
            }
          } else {
            setError(null);
          }
        } catch (err) {
          trace('hydrate:failed', { hydrateSeq, cancelled, ...describeError(err) });
          if (!cancelled) {
            if (err instanceof WorkspaceApiError && err.status === 410) {
              setError({ kind: 'branch-gone', branch: branchFromUrl });
              return;
            }
            const message = err instanceof Error ? err.message : 'Unknown error';
            setError({ kind: 'file-load-failed', path: pathFromUrl, message });
          }
        }
        return;
      }

      // 3) URL → state delta (after hydrate; fires when the user navigates to
      // a different file within the same branch).
      if (pathFromUrl) {
        // `addTab` runs even when this file is ALREADY the open one. It costs
        // no read (the tab is reused) and it is the only way to say "this is
        // the newest thing the user asked for" — skipping it left an older,
        // still-in-flight `addTab` counting as the latest, so a burst of tree
        // clicks ending on an open tab settled on whichever file that older
        // read carried, with the URL naming this one and no way back but a
        // reload.
        trace(openFilePath === pathFromUrl ? 'add-tab:already-open' : 'add-tab:start');
        try {
          const added = await addTab(pathFromUrl);
          trace('add-tab:settled', { added, cancelled });
          if (!cancelled) setError(null);
        } catch (err) {
          trace('add-tab:failed', { cancelled, ...describeError(err) });
          if (cancelled) return;
          if (err instanceof WorkspaceApiError && err.status === 404) {
            if (!(await openSkillFile()) && !cancelled) {
              setError({ kind: 'file-missing', path: pathFromUrl });
            }
          } else if (err instanceof WorkspaceApiError && err.status === 403) {
            setError({ kind: 'file-denied', path: pathFromUrl });
          } else if (err instanceof WorkspaceApiError && err.status === 410) {
            setError({ kind: 'branch-gone', branch: branchFromUrl });
          } else {
            const message = err instanceof Error ? err.message : 'Unknown error';
            setError({ kind: 'file-load-failed', path: pathFromUrl, message });
          }
        }
      } else if (!cancelled) {
        trace('noop:no-path');
        // URL with no path = "no active tab"; tabs in the strip stay open.
        setError(null);
      }
    })();

    return () => {
      cancelled = true;
    };
    // Intentionally omitted from the dependency list:
    //   - hydrateTabs, addTab, setPersistenceBranch — provided by useWorkspace,
    //     wrapped in useCallback in useWorkspaceState so their identities are
    //     stable across renders.
    //   - dirtyTabFilenames — only read inside the dirty-branch-switch error
    //     branch; we want the value at the moment of the URL/branch change,
    //     not to re-run this effect every time a tab's dirty flag toggles.
    // The effect's run-conditions are the URL inputs, workspace identity, and
    // the current-branch signal; adding the destructured callbacks would only
    // cause spurious re-runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    branchFromUrl,
    pathFromUrl,
    workspaceId,
    workspaceBranch,
    currentBranch,
    hasUnsavedEdits,
  ]);

  // Manual retry for a failed load. Re-runs `addTab`, which re-fetches the
  // file AND re-evaluates read access server-side — so a transient failure or a
  // since-granted permission recovers without a full page reload. On success
  // the error clears; on a fresh failure we re-surface the matching error.
  const retryLoad = async (path: string) => {
    if (!path || retrying) return;
    setRetrying(true);
    try {
      await addTab(path);
      setError(null);
    } catch (err) {
      if (err instanceof WorkspaceApiError && err.status === 404) {
        setError({ kind: 'file-missing', path });
      } else if (err instanceof WorkspaceApiError && err.status === 403) {
        setError({ kind: 'file-denied', path });
      } else if (err instanceof WorkspaceApiError && err.status === 410) {
        setError({ kind: 'branch-gone', branch: branchFromUrl });
      } else {
        const message = err instanceof Error ? err.message : 'Unknown error';
        setError({ kind: 'file-load-failed', path, message });
      }
    } finally {
      setRetrying(false);
    }
  };

  /**
   * Manual retry for a git status refresh that failed. Until it answers, the
   * route can't tell whether `workspaceId` is serving the URL's branch, so it
   * reads nothing — which without this button was an indefinite silent wait
   * for the 30 s poll (and if the failure persisted, forever).
   */
  const retryStatus = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await git.refreshStatus();
    } finally {
      setRetrying(false);
    }
  };

  // ── Which of this route's screens is showing, and why ────────────────────
  // All computed together, above the returns, so the `?trace=files` effect
  // below can log the ONE state that won — and so the precedence between them
  // is readable in one place instead of spread across eight early returns.

  // The branch was deleted on the git host and its clone retired; there is
  // nothing here to load or to retry. Two ways to learn it: a file read on a
  // workspace we already had (410 from the read → `error`), or the bootstrap
  // of the branch itself failing before there was a workspace at all (410
  // from `GET /workspace` → `bootstrapError`, matched to THIS branch so a
  // stale failure from a branch we left cannot paint over the current one).
  const goneBranch =
    error?.kind === 'branch-gone'
      ? error.branch
      : workspace.bootstrapError?.status === 410 && workspace.bootstrapError.branch === branchFromUrl
        ? branchFromUrl
        : null;

  /**
   * The URL names a branch the platform has never heard of (404 from
   * `GET /workspace`) — a mistyped or made-up name, or a link to a branch
   * that was never pushed. Nothing was deleted, so the branch-gone screen
   * would be a lie; this is the file-missing story told about a branch.
   * Matched to THIS branch for the same reason `goneBranch` is.
   */
  const unknownBranch =
    workspace.bootstrapError?.status === 404 && workspace.bootstrapError.branch === branchFromUrl
      ? branchFromUrl
      : null;

  /**
   * A bootstrap that failed for a reason OTHER than "the branch is gone" —
   * a 500, a 502, a dropped connection. It used to leave the page on its
   * empty state for good: `workspaceId` stays where it was, the effect above
   * either waits for a branch that will never arrive or reads from the wrong
   * workspace, and nothing on screen says a thing.
   *
   * Shown when the failure is about the branch the URL names, and ALSO when
   * there is no workspace at all — the first bootstrap runs against the
   * default branch before any route has asked for one, so its failure is
   * reported under the default branch's name while the URL may name another.
   * Either way nothing can open until a bootstrap succeeds.
   */
  const bootstrapFailure =
    goneBranch === null &&
    unknownBranch === null &&
    workspace.bootstrapError &&
    (workspace.bootstrapError.branch === branchFromUrl || workspaceId === null)
      ? workspace.bootstrapError
      : null;

  /**
   * The git status refresh failed and the last branch we know of is not the
   * one the URL names. `useGitState` keeps the previous `status.branch` on a
   * failure and only flips `availability`, so this is indistinguishable from
   * "still switching" — and the route waited on it silently, with
   * `bootstrapError` null, until a later poll happened to succeed.
   */
  const statusUnknown =
    !bootstrapFailure && git.availability === 'error' && currentBranch !== branchFromUrl;

  // What the viewer would render right now. It falls back to "Open a page to
  // start reading." whenever there is no active tab carrying content — which,
  // while the URL names a file, is the blank page this ticket is about.
  const viewerIsBlank = !openFilePath || workspace.activeTab?.content == null;

  /**
   * The viewer is showing the file the URL names, read from the branch the URL
   * names. Blankness alone is not the question: navigating from one open file
   * to another (or to the same path on another branch) leaves the PREVIOUS
   * tab's content on screen for the whole read, so a blank-only test called
   * that "ready" and showed the old file with no sign that a new one was
   * coming. Anything short of "the target, on the target's branch, with bytes
   * in hand" is still loading.
   */
  const viewerShowsTarget =
    !viewerIsBlank &&
    openFilePath === pathFromUrl &&
    currentBranch === branchFromUrl &&
    workspaceBranch === branchFromUrl;

  /**
   * An id whose file is not known yet: `pathFromUrl` is empty, so there is no
   * path to compare and `viewerShowsTarget` is false by construction. A file
   * already on screen must not be covered by a loading screen for that, so
   * while an id resolves, only true blankness counts as loading.
   */
  const resolvingId = addressed.resolving;

  /**
   * Someone else deleted the file on screen (`OpenTab.deletedBy`): its tab
   * stays, and the page says so in its place until the person closes it.
   * Ahead of the loading state, which a marked tab whose bytes were
   * invalidated would otherwise sit in for good.
   */
  const deletedTab =
    workspace.activeTab?.deletedBy &&
    openFilePath === pathFromUrl &&
    workspaceBranch === branchFromUrl
      ? workspace.activeTab
      : null;

  const loadingFile =
    !error &&
    !goneBranch &&
    !unknownBranch &&
    !bootstrapFailure &&
    !statusUnknown &&
    namesAFile &&
    (resolvingId ? viewerIsBlank : !viewerShowsTarget)
      ? pathFromUrl || (here?.inside ?? '')
      : null;

  const screen =
    error?.kind === 'dirty' ? 'dirty'
      : goneBranch !== null ? 'branch-gone'
        : unknownBranch !== null ? 'branch-not-found'
          : bootstrapFailure ? 'bootstrap-failed'
            : statusUnknown ? 'git-status-failed'
              : error ? error.kind
                : deletedTab ? 'deleted'
                  : loadingFile ? 'loading'
                    : 'viewer';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { trace('screen', { screen, loadingFile }); }, [screen, loadingFile, traceOn]);

  // No state→URL effect. The URL is the single authority for "what's active",
  // and only one direction of sync runs at a time:
  //   - User clicks a tab in EditorTabs        → useFileNav.openFile(path)  → URL changes → URL→state activates
  //   - User closes a tab in EditorTabs        → workspace.closeTab(tab); EditorTabs explicitly navigates after, using closeTab's returned newActivePath
  //   - Tree click in FileExplorer             → useFileNav.openFile(path)  → URL changes → URL→state activates
  //   - URL deeplink / hydrate                 → URL→state addTab activates
  // A reactive state→URL effect was tried earlier and caused an oscillation:
  // URL change → effect fires with stale activeTab in closure → navigates
  // back to the old path → URL→state catches up state → state→URL fires
  // again with the now-stale OTHER value → ping-pong.

  // The address names no space this person can open: a mistyped name, or a
  // space that is gone. There is nothing to show for it, so home it is.
  if (!here) return <Navigate to={KNOWLEDGE_HOME} replace />;
  // Where the branch screens send a person: the same place on the space's
  // default branch. Leaving a draft that is gone drops the draft from the
  // address and nothing else.
  const onDefaultBranch = addressInSpace(here.space, here.inside);
  const spaceBranchName = branchLabel(here.space.defaultBranch);

  if (error?.kind === 'dirty') {
    return (
      <ErrorScreen title="Save your changes before opening this link">
        <p className="text-ui text-ink-muted">
          This link is on{' '}
          <span className="font-mono text-ink">{error.target}</span>, but you have
          unsaved changes on{' '}
          <span className="font-mono text-ink">{error.current}</span>. Save the
          files below first (Ctrl/Cmd+S, or click <span className="font-medium">Save</span>{' '}
          in the editor toolbar), and then this link will open.
        </p>
        {error.dirtyFilenames.length > 0 && (
          <Surface tone="sunken" radius="md" elevation="none" className="px-3 py-2 text-left text-detail text-ink">
            <div className="mb-1 font-medium text-ink">Unsaved files:</div>
            <ul className="list-disc space-y-0.5 pl-5">
              {error.dirtyFilenames.map((name) => (
                <li key={name} className="font-mono">{name}</li>
              ))}
            </ul>
          </Surface>
        )}
      </ErrorScreen>
    );
  }

  if (goneBranch !== null) {
    return (
      <ErrorScreen title="This branch no longer exists">
        <p className="text-ui text-ink-muted">
          <span className="font-mono text-ink">{branchLabel(goneBranch)}</span> was deleted in the git
          repository. Anything published from it lives on{' '}
          <span className="font-mono text-ink">{spaceBranchName}</span>.
        </p>
        <Button onClick={() => navigate(onDefaultBranch)}>Go to {spaceBranchName}</Button>
      </ErrorScreen>
    );
  }

  if (unknownBranch !== null) {
    return (
      <ErrorScreen title="Branch not found">
        <p className="text-ui text-ink-muted">
          There is no branch named{' '}
          <span className="font-mono text-ink">{branchLabel(unknownBranch)}</span>.
        </p>
        <p className="text-meta text-ink-faint">
          It may never have been published, or this link may have the name wrong.
        </p>
        <Button onClick={() => navigate(onDefaultBranch)}>Go to {spaceBranchName}</Button>
      </ErrorScreen>
    );
  }

  if (bootstrapFailure) {
    return (
      <ErrorScreen title={`Couldn't open ${branchLabel(bootstrapFailure.branch)}`}>
        <p className="text-ui text-ink-muted">
          Loading the workspace for{' '}
          <span className="font-mono text-ink">{branchLabel(bootstrapFailure.branch)}</span> failed
          {bootstrapFailure.status ? ` with HTTP ${bootstrapFailure.status}` : ', the request never completed'}.
          Nothing on this branch can open until it succeeds.
        </p>
        <p className="font-mono text-meta text-ink-faint">{bootstrapFailure.message}</p>
        <Button onClick={workspace.retryBootstrap}>Retry</Button>
      </ErrorScreen>
    );
  }

  if (statusUnknown) {
    return (
      <ErrorScreen title="Couldn't check which branch this workspace is on">
        <p className="text-ui text-ink-muted">
          This link is on{' '}
          <span className="font-mono text-ink">{branchFromUrl}</span>
          {currentBranch
            ? <> and the workspace was last on <span className="font-mono text-ink">{currentBranch}</span></>
            : null}
          . Opening the file now could read it from the wrong branch, so it waits for
          the check to answer.
        </p>
        {git.lastError && <p className="font-mono text-meta text-ink-faint">{git.lastError}</p>}
        <Button onClick={retryStatus} disabled={retrying}>
          {retrying ? 'Retrying…' : 'Retry'}
        </Button>
      </ErrorScreen>
    );
  }

  if (error?.kind === 'file-missing') {
    return (
      <>
        {/* The error stands a moment longer than its address when the person goes on to another file. */}
        {error.path === pathFromUrl && <LeadElsewhere path={`${here.space.name}/${here.inside}`} />}
        <ErrorScreen title="File not found">
          <p className="text-ui text-ink-muted">
            <span className="font-mono text-ink">{error.path}</span> doesn't exist on{' '}
            <span className="font-mono text-ink">{branchFromUrl}</span>.
          </p>
          <p className="text-meta text-ink-faint">
            It may have been renamed or removed, or this link may be from a different branch.
          </p>
        </ErrorScreen>
      </>
    );
  }

  if (error?.kind === 'file-denied') {
    const denyName = error.path.slice(error.path.lastIndexOf('/') + 1);
    return (
      <ErrorScreen title={"You don't have access to this file"} role="alert">
        {/* `note`, not `alert` — `ErrorScreen` already carries the alert on
            the box this sits inside, and two nested live regions announce the
            same sentence twice. This one is here for its `danger` tone. */}
        <Banner role="note" tone="danger" className="text-left">
          <span className="font-mono">{denyName}</span> is restricted. Ask an owner to grant
          you read access.
        </Banner>
        {/* Retry re-runs addTab, which re-checks access server-side — a user
            who was just granted access recovers in place. No tab exists for
            the denied file (denied tabs auto-close). */}
        <Button onClick={() => retryLoad(error.path)} disabled={retrying}>
          {retrying ? 'Retrying…' : 'Retry'}
        </Button>
      </ErrorScreen>
    );
  }

  if (error?.kind === 'file-load-failed') {
    return (
      <ErrorScreen title="Couldn't load this file">
        <p className="text-ui text-ink-muted">
          Something went wrong reading{' '}
          <span className="font-mono text-ink">{error.path}</span>.
        </p>
        <p className="font-mono text-meta text-ink-faint">{error.message}</p>
        {/* Only offer Retry when we have a concrete file to re-fetch. A hydrate
            failure with no deeplinked path leaves `error.path` empty, and
            `retryLoad('')` is a no-op — so the button would be dead. */}
        {error.path && (
          <Button onClick={() => retryLoad(error.path)} disabled={retrying}>
            {retrying ? 'Retrying…' : 'Retry'}
          </Button>
        )}
      </ErrorScreen>
    );
  }

  if (deletedTab?.deletedBy) {
    const tab = deletedTab;
    return (
      <DeletedFileNotice
        fileName={basename(tab.path)}
        branch={branchFromUrl}
        deletedBy={deletedTab.deletedBy}
        edits={tab.isDirty ? tab.content : null}
        onClose={async () => {
          // The person has seen the edits; closing is their answer.
          const { closed, newActivePath } = await workspace.closeTab(tab, { skipConfirm: true });
          // Lands as a delete of your own does, replacing this entry.
          if (closed) openWorkspacePath(newActivePath ?? '', { replace: true });
        }}
      />
    );
  }

  // The URL names a file and the viewer has nothing to show yet — a bootstrap,
  // a git status or the read itself is still in flight. Say which file is
  // coming. The viewer's "Open a page to start reading." is for a URL that
  // names NO file; showing it here is what made a working page look empty.
  if (loadingFile) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-canvas px-6">
        <div role="status" aria-live="polite" className="max-w-md space-y-3 text-center">
          <h2 className="text-head text-ink">Opening {basename(loadingFile)}…</h2>
          <p className="text-ui text-ink-muted">
            <span className="font-mono text-ink">{loadingFile}</span> on{' '}
            <span className="font-mono text-ink">{branchFromUrl}</span>
          </p>
        </div>
      </div>
    );
  }

  return <FileViewer />;
}

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

/** The status and message of a failed read, for the `?trace=files` log. */
function describeError(err: unknown): { status: number | null; message: string } {
  return {
    status: err instanceof WorkspaceApiError ? err.status : null,
    message: err instanceof Error ? err.message : String(err),
  };
}
