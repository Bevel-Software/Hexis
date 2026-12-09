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
  /**
   * Files of the request the merge gate still waits on. This one counts too
   * while it is not approved in full: a moved file approved by the viewer can
   * still wait on the writers of its other end.
   */
  filesWaiting: number;
}

/**
 * `path`'s approval in a request's `approvals`: `null` when it is not
 * approved and the viewer's own current approval is not on it, else whether
 * the viewer's is and how many files the request still waits on.
 */
export function fileApprovalOf(
  approvals: FileApprovalState[],
  path: string,
  viewerEmail: string,
): FileApproval | null {
  const own = approvals.find((a) => a.path === path);
  const byYou = hasOwnApproval(own, viewerEmail);
  if (!own || (!own.isApproved && !byYou)) return null;
  const filesWaiting = approvals.filter((a) => a.inMergeGate && !a.isApproved).length;
  return { byYou, filesWaiting };
}
