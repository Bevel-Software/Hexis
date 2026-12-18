import { useCallback, useEffect, useRef, useState } from 'react';
import { currentBranchModel, isProtectedBranch } from '@bevel-software/platform-shared';
import { useWorkspace } from '../../workspace';
import { useEventBusSubscription } from '../../version-control';
import { fetchFileAccess, type AccessEligible } from '../api';

export interface FileAccessState {
  /**
   * `null` while the request is in flight (or while we don't have a path to
   * check). `true` / `false` once the backend has answered. On error we fall
   * back to `true` so a transient API failure doesn't surprise-block edits
   * — the backend is the authoritative gate at commit time anyway.
   */
  canWrite: boolean | null;
  /** Same contract as `canWrite`, for the per-path `download:` verb. */
  canDownload: boolean | null;
  eligible: AccessEligible;
  /**
   * The node's owners — who to contact about it. Populated only when the
   * access lookup actually runs (protected branches with the file inside the
   * KB). Empty on drafts / non-KB paths, where the lookup is short-circuited.
   */
  owners: AccessEligible;
  /** True while the network request is in flight. */
  loading: boolean;
  /** Non-null when the lookup failed; we default-allow in that case. */
  error: string | null;
}

const EMPTY_ELIGIBLE: AccessEligible = { roles: [], users: [] };

/**
 * Resolve write permission for the given workspace-relative path against the
 * active workspace's access tree. Returns a loading-aware state so callers can
 * render an optimistic editor (`canWrite === null`) until the answer lands.
 *
 * `workspacePath` is workspace-relative — the same string the file tree uses
 * (`knowledge-base/Knowledge/Foo.md` for KB files, `my-notes.txt` for a
 * user-owned scratch file at workspace root). `branch` is the branch the
 * user is currently on. The hook splits three cases:
 *
 *   - **Path outside the KB repo dir.** Returns `canWrite: true` with empty
 *     eligible and never hits the network. Files outside `<kbDirName>/` are
 *     the user's own workspace; the access-control tree only governs the KB.
 *   - **Branch is non-protected (a draft).** Returns `canWrite: true` and
 *     never hits the network. Drafts are free-for-all in this model — the
 *     backend doesn't gate commit / push / lock on drafts either; the real
 *     access boundary is the change-request merge against the protected
 *     base. Showing the editor as read-only on a draft would contradict
 *     what the backend would happily accept.
 *   - **Branch is protected (and path is inside the KB).** Strips the
 *     `<kbDirName>/` prefix and queries the backend with the repo-relative
 *     path the resolver expects.
 *
 * Pass `null` for `workspacePath` when no file is open, and `null` for
 * `branch` while the working-tree status is still loading. The hook also
 * returns the no-path state while `kbDirName` is still null (workspace
 * bootstrap in flight) so we don't fire a misclassified request before we
 * know where the repo lives.
 */
export function useFileAccess(
  workspacePath: string | null,
  branch: string | null,
): FileAccessState {
  const { workspaceId, kbDirName } = useWorkspace();
  const [state, setState] = useState<FileAccessState>({
    canWrite: null,
    canDownload: null,
    eligible: EMPTY_ELIGIBLE,
    owners: EMPTY_ELIGIBLE,
    loading: false,
    error: null,
  });
  // A role or a group changed, here or in another session: counted, so the
  // lookup below runs once more.
  const [changes, setChanges] = useState(0);
  const onRolesGroupsChanged = useCallback(() => setChanges((n) => n + 1), []);
  useEventBusSubscription('roles-groups-changed', onRolesGroupsChanged);
  // The file the last lookup was for, to tell a new file from the same one asked again.
  const lookedUp = useRef<string | null>(null);

  useEffect(() => {
    // Every answer below without a lookup is for another file: coming back is a new file.
    const before = lookedUp.current;
    lookedUp.current = null;
    if (!workspacePath || !kbDirName || !workspaceId) {
      setState({ canWrite: null, canDownload: null, eligible: EMPTY_ELIGIBLE, owners: EMPTY_ELIGIBLE, loading: false, error: null });
      return;
    }
    // Files outside the KB repo dir are the user's own workspace — never
    // gated. Short-circuit before any network call so a misconfigured
    // access tree can't lock users out of their own scratch files.
    const prefix = `${kbDirName}/`;
    if (!workspacePath.startsWith(prefix)) {
      // `canDownload: null` — NOT true. The write short-circuits are this
      // hook's own policy, and they match the backend's write gates; the raw
      // endpoint gates EVERY download regardless of branch or path, so
      // claiming permission here would promise something it can still refuse.
      // Null keeps the button clickable and the backend authoritative.
      setState({ canWrite: true, canDownload: null, eligible: EMPTY_ELIGIBLE, owners: EMPTY_ELIGIBLE, loading: false, error: null });
      return;
    }
    // Drafts are free-for-all (mirrors the backend's branch-protected gates
    // in version-control/git/git.service.ts and version-control.service.ts). Skip the network
    // call entirely so a slow/failed lookup never grays out the editor on a
    // draft. `branch === null` is the bootstrap window before status loads;
    // return canWrite=null so callers stay optimistic until we know.
    if (branch === null) {
      setState({ canWrite: null, canDownload: null, eligible: EMPTY_ELIGIBLE, owners: EMPTY_ELIGIBLE, loading: false, error: null });
      return;
    }
    if (!isProtectedBranch(currentBranchModel(), branch)) {
      // `canDownload: null` — NOT true. The write short-circuits are this
      // hook's own policy, and they match the backend's write gates; the raw
      // endpoint gates EVERY download regardless of branch or path, so
      // claiming permission here would promise something it can still refuse.
      // Null keeps the button clickable and the backend authoritative.
      setState({ canWrite: true, canDownload: null, eligible: EMPTY_ELIGIBLE, owners: EMPTY_ELIGIBLE, loading: false, error: null });
      return;
    }

    let cancelled = false;
    // Reset the verdicts to null (= optimistic/unknown) for the NEW lookup —
    // carrying the previous file's canWrite/canDownload across a file switch
    // would briefly show the old file's permissions on the new file. The same
    // file asked again keeps its verdict until the new one lands, so an open
    // editor does not blink.
    const file = `${workspaceId}\n${branch}\n${workspacePath}`;
    const sameFile = before === file;
    lookedUp.current = file;
    setState((s) => (sameFile ? { ...s, loading: true } : { ...s, canWrite: null, canDownload: null, loading: true, error: null }));
    // Strip kbDirName/ so the backend resolver receives the repo-relative
    // path it expects (`Knowledge/Foo.md`, not `knowledge-base/…`).
    const repoRelative = workspacePath.slice(prefix.length);
    fetchFileAccess(workspaceId, repoRelative)
      .then((res) => {
        if (cancelled) return;
        setState({
          canWrite: res.canWrite,
          canDownload: res.canDownload,
          eligible: res.eligible,
          owners: res.owners,
          loading: false,
          error: null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        // Default-allow: transient API failures shouldn't trap users in a
        // read-only editor. The backend will still refuse the save if they
        // truly don't have access.
        setState({
          canWrite: true,
          canDownload: true,
          eligible: EMPTY_ELIGIBLE,
          owners: EMPTY_ELIGIBLE,
          loading: false,
          error: msg,
        });
      });

    return () => {
      cancelled = true;
    };
    // `changes`: a role or a group changed, so the verdict is asked for again.
  }, [workspaceId, workspacePath, kbDirName, branch, changes]);

  return state;
}

/**
 * Render-helper for the "you don't have permission to edit this file" copy.
 * Used as a tooltip on disabled save
 * buttons.
 */
export function formatEligible(eligible: AccessEligible): string {
  const parts: string[] = [];
  if (eligible.roles.length) parts.push(eligible.roles.join(', '));
  if (eligible.users.length) {
    parts.push(
      eligible.users.map((u) => (u.name ? `${u.name} (${u.email})` : u.email)).join(', '),
    );
  }
  return parts.join('; ') || 'no one';
}
