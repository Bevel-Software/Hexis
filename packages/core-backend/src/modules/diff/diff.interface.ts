import type { FileDiffPayload, ReviewSession } from '@bevel-software/platform-shared';

/**
 * The review of what an agent changed on a draft: the pending changes, one
 * file's diff, and accepting or reverting them.
 *
 * What is pending is kept as one row per file an agent changed on the draft,
 * holding what the file was before (the draft review ledger). A person's own
 * save leaves no row. A default branch has nothing to review: a change to it
 * is live at once, so every answer for one is "nothing pending".
 */
export interface IDiffService {
  /** The pending changes of the draft, or null when there are none. */
  currentSession(workspaceId: string): Promise<ReviewSession | null>;

  /** Diff payload (what it was before, and what it is now) for one path. */
  fileDiff(workspaceId: string, relativePath: string): Promise<FileDiffPayload>;

  /** Accept one pending path: it is confirmed as it is. */
  acceptOne(workspaceId: string, relativePath: string): Promise<ReviewSession | null>;

  /**
   * Compute the batch revert plan for `paths` WITHOUT changing anything:
   * each diffable path that has a row resolves to either a write of what it
   * held before, or a delete (a file the agent added). The caller writes the
   * plan as one batch of its own saves. Non-diffable paths are skipped.
   */
  revertPlan(workspaceId: string, paths: string[]): Promise<{ writes: { path: string; content: Buffer }[]; deletes: string[] }>;

  /** Forget what is kept of a draft's review (its rows): the draft was deleted. */
  forgetDraft(workspaceId: string): Promise<void>;

  /**
   * Accept every pending path in ONE batch. `paths` optionally restricts the
   * batch to an allow-list — the accept route passes the caller's readable
   * paths so restricted files stay pending.
   */
  acceptAll(workspaceId: string, paths?: string[]): Promise<void>;
}
