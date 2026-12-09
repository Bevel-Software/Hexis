import type { FileApprovalState } from '@bevel-software/platform-shared';

/**
 * Whether the viewer's OWN current confirmation is on the file — the undo
 * toggles yours, nobody else's, and stale rows stay for audit without arming
 * it (presplit PrFileRow's rule, kept verbatim).
 */
export function hasOwnApproval(approval: FileApprovalState | undefined, viewerEmail: string) {
  const email = viewerEmail.trim().toLowerCase();
  return (
    !!email &&
    !!approval?.approvedBy.some((a) => a.email.toLowerCase() === email && !a.isStale)
  );
}


/** A file's approval as the box under it shows it. */
export interface FileApproval {
  /** The viewer's own current approval is on it — the box offers Undo. */
  byYou: boolean;
  /** Files of the same request the merge gate still waits on, this one aside. */
  otherFilesWaiting: number;
}

/**
 * `path`'s approval in a request's `approvals`: `null` when it is not
 * approved (by anyone, the viewer included), else whether the approval is the
 * viewer's own and what the request still waits on besides.
 */
export function fileApprovalOf(
  approvals: FileApprovalState[],
  path: string,
  viewerEmail: string,
): FileApproval | null {
  const own = approvals.find((a) => a.path === path);
  const byYou = hasOwnApproval(own, viewerEmail);
  if (!own || (!own.isApproved && !byYou)) return null;
  const otherFilesWaiting = approvals.filter(
    (a) => a.path !== path && a.inMergeGate && !a.isApproved,
  ).length;
  return { byYou, otherFilesWaiting };
}
