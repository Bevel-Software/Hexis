import { useContext, useEffect, useRef, useState } from 'react';
import { pathUnderRoot } from '@bevel-software/platform-shared';
import { useLatestRef } from '../../../shared/components';
import { canonicalizeWorkspaceId, useEventBus } from '../../version-control';
import { readFile, WorkspaceApiError } from '../services/workspace.api';
import { WorkspaceContext, type DeletedBy } from '../state/workspace.context';

/**
 * Whether someone else deleted the item a page shows without an open tab (a
 * skill's page, a tool's page), and who. The Knowledge file page learns this
 * through its tab (`OpenTab.deletedBy`); this is the same rule for a page
 * with no tab, so both show the one `DeletedFileNotice`.
 *
 * A `file-changed` at or under `itemPath` re-reads `keyFile` (a skill's
 * `SKILL.md`, a tool's own file): a 404 is the delete, and a later read that
 * finds it again clears it. Only the newest read counts, so an older answer
 * from before the delete cannot clear it. A pull from the repository host
 * (the `system` user) names nobody.
 *
 * Never this page's own delete: a path the workspace is deleting itself
 * (`isBeingDeleted`) is skipped, and so is every event while `suppressed`
 * (a page's own delete dialog, which lands the page elsewhere). An event
 * skipped that way is checked once the suppression lifts with the page still
 * up (the delete was called off, or failed), so someone else's delete in the
 * meantime still shows.
 */
export function useDeletedElsewhere({
  workspaceId,
  itemPath,
  keyFile,
  suppressed = false,
}: {
  workspaceId: string;
  itemPath: string | null;
  keyFile: string | null;
  suppressed?: boolean;
}): DeletedBy | null {
  const bus = useEventBus();
  // Read softly: a tool page may be mounted with no workspace around it.
  const isBeingDeletedRef = useLatestRef(useContext(WorkspaceContext)?.isBeingDeleted);
  const suppressedRef = useLatestRef(suppressed);
  // Stored with the file it is about, so another item reads as not deleted.
  const [deleted, setDeleted] = useState<{ keyFile: string; by: DeletedBy } | null>(null);
  // The re-read of the subscription below, and an event it skipped while
  // suppressed, with the file that event was about.
  const checkRef = useRef<((name: string | null) => void) | null>(null);
  const missedRef = useRef<{ keyFile: string; name: string | null } | null>(null);

  useEffect(() => {
    if (!bus || !itemPath || !keyFile) return;
    // The Library shows the default branch while the session may be focused
    // on another, so this workspace is watched for as long as the page is up.
    const release = bus.watchWorkspace(workspaceId);
    const watched = canonicalizeWorkspaceId(workspaceId);
    let cancelled = false;
    let newest = 0;
    const check = (name: string | null) => {
      const read = ++newest;
      readFile(workspaceId, keyFile).then(
        () => {
          if (!cancelled && read === newest) setDeleted(null);
        },
        (err) => {
          if (cancelled || read !== newest) return;
          // Anything but a 404 (a refused read, a dropped connection) is not
          // a delete, and the page stays as it is.
          if (!(err instanceof WorkspaceApiError && err.status === 404)) return;
          setDeleted((prev) => (prev?.keyFile === keyFile ? prev : { keyFile, by: { name, at: Date.now() } }));
        },
      );
    };
    checkRef.current = check;
    const off = bus.subscribe('file-changed', (event) => {
      if (canonicalizeWorkspaceId(event.workspaceId) !== watched) return;
      if (!pathUnderRoot(event.path, itemPath)) return;
      if (isBeingDeletedRef.current?.(workspaceId, event.path)) return;
      const name = event.byUserId === 'system' ? null : event.byUserName || null;
      if (suppressedRef.current) {
        missedRef.current = { keyFile, name };
        return;
      }
      check(name);
    });
    return () => {
      cancelled = true;
      checkRef.current = null;
      off();
      release();
      // What it learned was for this item while it was watched; coming back
      // to it starts over.
      setDeleted(null);
    };
  }, [bus, workspaceId, itemPath, keyFile, isBeingDeletedRef, suppressedRef]);

  useEffect(() => {
    if (suppressed) return;
    const missed = missedRef.current;
    missedRef.current = null;
    if (missed && missed.keyFile === keyFile) checkRef.current?.(missed.name);
  }, [suppressed, keyFile]);

  return deleted?.keyFile === keyFile ? deleted.by : null;
}
