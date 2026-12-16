import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BranchInfo,
  CommitAttribution,
  WorkingTreeStatus,
} from '@bevel-software/platform-shared';
import type { GitContextValue } from '../state/git.context';
import { canonicalizeWorkspaceId, useEventBus } from '../../version-control';
import { useVisibleRefetch } from '../../../lib/useVisibleRefetch';
import {
  createBranch as apiCreateBranch,
  deleteBranch as apiDeleteBranch,
  fetchBranches,
  fetchFileAtChange,
  fetchFileComparison,
  fetchFileDiff,
  fetchFileHistory,
  fetchForkBase,
  fetchStatus,
  pull as apiPull,
} from '../services/git.api';

/**
 * A tab that becomes visible, or a window that gets focus, refreshes the remote
 * state when the last refresh is this old or older. There is no timer: after
 * the initial load, a tab that nobody touches sends nothing.
 */
const REMOTE_STALE_MS = 30_000;

/**
 * Two refreshes that an EVENT asks for start at least this far apart. It is the
 * server's own fetch TTL: a refresh any closer would not reach origin again, so
 * it would only repeat the status and the listing. It keeps a burst of commits
 * (every save makes one) from becoming one refresh per commit in every open tab.
 */
const EVENT_REFRESH_FLOOR_MS = 5_000;

export function useGitState(workspaceId: string | null): GitContextValue {
  const [status, setStatus] = useState<WorkingTreeStatus | null>(null);
  const [rawBranches, setRawBranches] = useState<BranchInfo[]>([]);
  // Names of branches whose delete is in flight. Filtered out of the exposed
  // `branches` so the row vanishes from the picker the instant the user
  // confirms, before `git push --delete origin <name>` resolves. The set
  // survives any concurrent `refreshBranches()` that lands mid-flight — the
  // server still reports the branch as present until the delete commits,
  // and without this filter the row would briefly reappear.
  const [pendingDeletes, setPendingDeletes] = useState<Set<string>>(new Set());
  const [availability, setAvailability] = useState<GitContextValue['availability']>('loading');
  const [lastError, setLastError] = useState<string | null>(null);
  const branches = useMemo(
    () => rawBranches.filter((b) => !pendingDeletes.has(b.name)),
    [rawBranches, pendingDeletes],
  );

  // Pin the latest workspaceId for async callbacks so we ignore stale responses.
  const workspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    workspaceIdRef.current = workspaceId;
  }, [workspaceId]);

  // Per-refresh sequence counters: two in-flight requests for the *same* workspace can
  // still resolve out of order (e.g. after a focus refresh overlaps a manual refresh), so
  // workspaceId alone isn't sufficient — we also need to drop any response whose token
  // is no longer the latest.
  const statusSeqRef = useRef(0);
  const branchesSeqRef = useRef(0);
  const remoteRefreshInFlightRef = useRef(false);
  // Set when a refresh is requested while one is already in flight. After the
  // current refresh finishes we run exactly one more, so a workspace switch
  // (or any other caller) that lands during an in-flight refresh still gets
  // fresh data right after it, instead of waiting for the next trigger.
  const pendingRefreshRef = useRef(false);
  // The follow-up of a coalesced call forces the fetch when any caller did.
  const pendingFreshRef = useRef(false);
  // The promise of the refresh cycle that is running. A coalesced call awaits
  // it, so its own promise resolves only once the cycle, follow-up included,
  // has landed.
  const inFlightRunRef = useRef<Promise<void> | null>(null);
  /** When the last remote refresh started: the floor of the focus and event triggers. */
  const lastRemoteRefreshAtRef = useRef(0);

  const refreshStatus = useCallback(async (): Promise<WorkingTreeStatus | null> => {
    const wid = workspaceIdRef.current;
    if (!wid) return null;
    const token = ++statusSeqRef.current;
    const isLatest = () => workspaceIdRef.current === wid && statusSeqRef.current === token;
    try {
      const s = await fetchStatus(wid);
      if (!isLatest()) return null;
      setStatus(s);
      setAvailability('ready');
      setLastError(null);
      return s;
    } catch (err) {
      if (!isLatest()) return null;
      setAvailability('error');
      setLastError(err instanceof Error ? err.message : 'Unknown error');
      return null;
    }
  }, []);

  /** Loads the listing and answers it. Null when it failed or was overtaken. */
  const loadBranches = useCallback(async (opts: { fresh?: boolean } = {}): Promise<BranchInfo[] | null> => {
    const wid = workspaceIdRef.current;
    if (!wid) return null;
    const token = ++branchesSeqRef.current;
    const isLatest = () => workspaceIdRef.current === wid && branchesSeqRef.current === token;
    try {
      const bs = await fetchBranches(wid, opts);
      if (!isLatest()) return null;
      setRawBranches(bs);
      return bs;
    } catch (err) {
      if (!isLatest()) return null;
      setLastError(err instanceof Error ? err.message : 'Unknown error');
      return null;
    }
  }, []);
  const refreshBranches = useCallback(
    async (opts: { fresh?: boolean } = {}) => {
      await loadBranches(opts);
    },
    [loadBranches],
  );

  /**
   * User-invoked `git pull --rebase` against origin. Surfaces errors to the
   * caller. On protected branches the API guards block local commits, so a
   * clean working tree fast-forwards; a dirty tree (mid-flow agent edit) or
   * any non-fast-forward situation makes git refuse the rebase and we throw
   * — the PullNeededBanner uses that to fall back to seeding the agent
   * prompt. Status + branches are refreshed even on failure so the UI
   * reflects whatever state the backend ended up in.
   */
  const pull = useCallback(async () => {
    const wid = workspaceIdRef.current;
    if (!wid) throw new Error('No workspace loaded');
    try {
      await apiPull(wid);
    } finally {
      if (workspaceIdRef.current === wid) {
        await Promise.all([refreshStatus(), refreshBranches()]);
      }
    }
  }, [refreshStatus, refreshBranches]);

  /**
   * Refresh remote-tracking refs before checking status so the app can notice
   * teammate commits that landed after the workspace was opened. `listBranches`
   * performs the fetch server-side and swallows network/auth failures, so the
   * refresh keeps serving local state when origin is temporarily unavailable.
   */
  const refreshRemoteState = useCallback(async (opts: { fresh?: boolean } = {}) => {
    if (!workspaceIdRef.current) return;
    if (remoteRefreshInFlightRef.current) {
      // Coalesce concurrent calls into a single follow-up. Without this, a
      // workspace switch during an in-flight refresh would silently drop the
      // new workspace's initial fetch. The caller awaits the running cycle,
      // whose queued follow-up covers this call, so its promise resolves
      // only once fresh data is in.
      pendingRefreshRef.current = true;
      if (opts.fresh) pendingFreshRef.current = true;
      await inFlightRunRef.current;
      return;
    }
    remoteRefreshInFlightRef.current = true;
    const run = (async () => {
      let fresh = opts.fresh === true;
      // Loop instead of recursing so the trailing follow-up always reads the
      // latest workspaceIdRef, without needing the callback to depend on itself.
      do {
        pendingRefreshRef.current = false;
        const forceFetch = fresh || pendingFreshRef.current;
        fresh = false;
        pendingFreshRef.current = false;
        lastRemoteRefreshAtRef.current = Date.now();
        const wid: string | null = workspaceIdRef.current;
        if (!wid) break;
        try {
          // Status is a cheap local call and is the ONLY thing the branch
          // switcher's mid-switch label waits on, so fire it up front so it
          // resolves in a single round-trip instead of queuing behind the
          // branch-list fetch (which carries a slow server-side `git fetch`).
          const initialStatus = refreshStatus();
          // `loadBranches` performs that server-side fetch, refreshing origin's
          // remote-tracking refs. Run it concurrently; once it lands, refresh
          // status again so `unmergedFromUpstream` reflects the freshly-fetched
          // refs (the reason the two were ordered branches-then-status before).
          // (Upstream's listing carries no per-branch counts, so it cannot say
          // whether the fetch moved the current branch, so the status is
          // always read again.)
          const branchesThenStatus = loadBranches(forceFetch ? { fresh: true } : {}).then(() => {
            if (workspaceIdRef.current === wid) return refreshStatus();
          });
          await Promise.all([initialStatus, branchesThenStatus]);
        } catch {
          // loadBranches/refreshStatus already record their own errors;
          // swallow here so a transient failure doesn't strand the in-flight
          // flag and block the queued follow-up.
        }
      } while (pendingRefreshRef.current);
      inFlightRunRef.current = null;
      remoteRefreshInFlightRef.current = false;
    })();
    inFlightRunRef.current = run;
    await run;
  }, [loadBranches, refreshStatus]);

  // Initial load. There is no interval: nothing here asks on a timer. The
  // remote state is read again on the triggers of the effect below, on the
  // picker opening (`refreshRemote`), and on the user's own branch actions.
  useEffect(() => {
    if (!workspaceId) {
      setStatus(null);
      setRawBranches([]);
      setPendingDeletes(new Set());
      setAvailability('loading');
      return;
    }
    setAvailability('loading');
    refreshRemoteState();
  }, [workspaceId, refreshRemoteState]);

  // One entry for everything the pushed events ask for: the hook debounces
  // event refreshes while the tab is visible (the floor above), and a hidden
  // tab sends nothing: the hook holds one stale mark and answers it the
  // moment the tab shows. Its listener is registered before the show/focus
  // one below, which is what keeps a show that was already owed an event
  // refresh from also reading the 30 s staleness as due.
  const bus = useEventBus();
  const onEventRefresh = useCallback(() => {
    void refreshRemoteState();
  }, [refreshRemoteState]);
  const scheduleEventRefresh = useVisibleRefetch(onEventRefresh, EVENT_REFRESH_FLOOR_MS);

  // Triggers that replace the poll. Every one goes through `refreshRemoteState`
  // or its hook, so the in-flight flag and single follow-up merge triggers
  // that arrive together.
  useEffect(() => {
    if (!workspaceId) return;
    const visible = () => document.visibilityState === 'visible';

    // The tab shows again, or the window gets focus: refresh when the last
    // refresh is old. (An event that arrived while nobody looked is the
    // hook's own stale mark; its listener answers it.)
    const onShown = () => {
      if (!visible()) return;
      if (Date.now() - lastRemoteRefreshAtRef.current >= REMOTE_STALE_MS) scheduleEventRefresh(0);
    };
    document.addEventListener('visibilitychange', onShown);
    window.addEventListener('focus', onShown);

    // An event says the remote state moved. A visible tab refreshes now if
    // the floor since its last refresh has passed, else once the floor does.
    const onRemoteMoved = () => {
      const wait = lastRemoteRefreshAtRef.current + EVENT_REFRESH_FLOOR_MS - Date.now();
      scheduleEventRefresh(wait > 0 ? wait : 0);
    };
    const isCurrentWorkspace = (id: string) =>
      canonicalizeWorkspaceId(id) === canonicalizeWorkspaceId(workspaceIdRef.current ?? '');
    const offs = [
      // The server could not replay what this tab missed: any push among it.
      bus?.subscribe('resync', onRemoteMoved),
      // A merge landed on some branch; it may be this one or its base.
      bus?.subscribe('change-request-merged', onRemoteMoved),
      // A commit landed on THIS workspace (own or a teammate's write to the
      // same branch). A disk-only write moves nothing in the list.
      bus?.subscribe('file-changed', (event) => {
        if (event.newSha === null) return;
        if (!isCurrentWorkspace(event.workspaceId)) return;
        onRemoteMoved();
      }),
      // The backend's own sync healed: the refs it just fetched may move the
      // branch's ahead/behind.
      bus?.subscribe('git-sync-recovered', (event) => {
        if (!isCurrentWorkspace(event.workspaceId)) return;
        onRemoteMoved();
      }),
    ];
    return () => {
      document.removeEventListener('visibilitychange', onShown);
      window.removeEventListener('focus', onShown);
      for (const off of offs) off?.();
    };
  }, [workspaceId, bus, scheduleEventRefresh]);

  // A failed refresh used to heal itself on the next tick of the poll, and the
  // page that waits on it (`git-status-failed` in `FileRoute`) relied on that.
  // Without the poll it would wait for a trigger. So while the state is in
  // error, and only then, one retry runs every 30 s while the tab is visible.
  // A hidden tab retries when it shows (the hook holds the mark). A healthy
  // tab runs no timer.
  useEffect(() => {
    if (availability !== 'error' || !workspaceId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const arm = () => {
      timer = setTimeout(async () => {
        if (document.visibilityState !== 'visible') {
          scheduleEventRefresh(0);
          arm();
          return;
        }
        await refreshRemoteState();
        if (!stopped) arm();
      }, REMOTE_STALE_MS);
    };
    arm();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [availability, workspaceId, refreshRemoteState, scheduleEventRefresh]);

  // No `switchBranch` here on purpose. Under the per-branch workspace model
  // (`workspaces/<encodeURIComponent(branch)>/`), switching branches is a
  // pure UI navigation: the URL changes, FileRoute calls setPersistenceBranch,
  // useWorkspaceState bootstraps the destination workspace (cloning at the
  // requested branch if needed), workspaceId here updates, and the initial-load
  // effect above re-fetches status against the new workspace. No git op runs
  // on the source workspace's clone, so there is no dirty-tree gate to trip
  // and no race between "switch the agent's branch" and "switch the UI's
  // branch". The legacy `git.switchBranch` API + frontend callback have
  // been removed; everything goes through the URL → workspaceId pipeline.

  const createBranch = useCallback(
    async (name: string, fromBase?: string): Promise<void> => {
      const wid = workspaceIdRef.current;
      if (!wid) throw new Error('No workspace loaded');
      // Creating a branch is a write against the current workspace's clone.
      // The caller (BranchSwitcher) navigates to the new branch's URL
      // immediately after, which triggers the workspace bootstrap to clone
      // (or fetch) the new branch into its own per-branch workspace dir.
      await apiCreateBranch(wid, name, fromBase);
      // Refresh branches so the picker reflects the new draft right away,
      // even before the navigation completes its workspace bootstrap.
      await refreshBranches();
    },
    [refreshBranches],
  );

  const deleteBranchCb = useCallback(
    async (name: string, opts: { onlyIfNoRemote?: boolean } = {}): Promise<void> => {
      const wid = workspaceIdRef.current;
      if (!wid) throw new Error('No workspace loaded');
      // Optimistic: hide the row immediately so the user gets instant
      // feedback while `git push --delete origin <name>` runs over the wire.
      // Mirrors the optimistic-mutation pattern in `useReviewState.rejectOne`.
      setPendingDeletes((prev) => {
        if (prev.has(name)) return prev;
        const next = new Set(prev);
        next.add(name);
        return next;
      });
      try {
        await apiDeleteBranch(wid, name, opts);
        // Success: refresh so any concurrent changes (e.g. a teammate pushed
        // a new draft while we were deleting) land in the picker too. The
        // row stays hidden until the `finally` drops it from pendingDeletes,
        // and by then rawBranches no longer includes it — no flicker.
        await refreshBranches();
      } catch (err) {
        // Failure: refresh to put server truth back on rawBranches (which
        // still has the branch). The `finally` then clears pendingDeletes,
        // so the row reappears just as the error propagates to the caller.
        await refreshBranches();
        throw err;
      } finally {
        setPendingDeletes((prev) => {
          if (!prev.has(name)) return prev;
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
      }
    },
    [refreshBranches],
  );

  // `forkToDraft` callback removed: equivalent to `createBranch` under
  // save=share + per-branch workspaces. Use the latter and navigate to the
  // new branch's URL.

  const fetchForkBaseCb = useCallback(async (branch: string): Promise<string | null> => {
    const wid = workspaceIdRef.current;
    if (!wid) return null;
    return fetchForkBase(wid, branch);
  }, []);

  const fetchFileHistoryCb = useCallback(
    async (path: string, limit?: number): Promise<CommitAttribution[]> => {
      const wid = workspaceIdRef.current;
      if (!wid) return [];
      return fetchFileHistory(wid, path, limit);
    },
    [],
  );

  const fetchFileDiffCb = useCallback(
    async (path: string, sha: string): Promise<string> => {
      const wid = workspaceIdRef.current;
      if (!wid) return '';
      return fetchFileDiff(wid, path, sha);
    },
    [],
  );

  const fetchFileAtChangeCb = useCallback(
    async (path: string, sha: string): Promise<{ baseline: string | null; current: string | null }> => {
      const wid = workspaceIdRef.current;
      // Null-on-both-sides is a meaningful payload ("absent at this commit"),
      // so don't fake one when there's no workspace — reject so the panel
      // surfaces its error state instead of an empty diff.
      if (!wid) throw new Error('No active workspace.');
      return fetchFileAtChange(wid, path, sha);
    },
    [],
  );

  const fetchFileComparisonCb = useCallback(
    async (path: string, fromBranch: string, toBranch: string): Promise<string> => {
      const wid = workspaceIdRef.current;
      // The contract treats an empty string as "files are identical", so we
      // can't reuse it as a sentinel for "no active workspace" — the panel
      // would render the misleading "identical on both versions" empty
      // state. Reject instead so callers fall into their error branch.
      if (!wid) throw new Error('No active workspace.');
      return fetchFileComparison(wid, path, fromBranch, toBranch);
    },
    [],
  );

  // `fetchWorkingStatusCb` + `fetchWorkingDiffCb` removed: working-tree dirty
  // surface is always empty under save=share.

  return useMemo(
    () => ({
      status,
      branches,
      availability,
      lastError,
      refreshStatus,
      refreshBranches,
      refreshRemote: refreshRemoteState,
      createBranch,
      deleteBranch: deleteBranchCb,
      pull,
      fetchForkBase: fetchForkBaseCb,
      fetchFileHistory: fetchFileHistoryCb,
      fetchFileDiff: fetchFileDiffCb,
      fetchFileAtChange: fetchFileAtChangeCb,
      fetchFileComparison: fetchFileComparisonCb,
    }),
    [
      status,
      branches,
      availability,
      lastError,
      refreshStatus,
      refreshBranches,
      refreshRemoteState,
      createBranch,
      deleteBranchCb,
      pull,
      fetchForkBaseCb,
      fetchFileHistoryCb,
      fetchFileDiffCb,
      fetchFileAtChangeCb,
      fetchFileComparisonCb,
    ],
  );
}
