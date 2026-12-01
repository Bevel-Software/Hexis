import { and, eq, inArray, like, or } from 'drizzle-orm';
import type { Database } from '../database/index.js';
import { draftReviewBaselines } from '../database/index.js';
import { canonicalWorkspaceId } from '../../shared/workspace-id.js';
import { isDiffable } from './diff.config.js';

/** The repository's content, as the ledger keeps and reads what a file was before. */
export interface ReviewContent {
  /** Put `bytes` in the repository; answers their content id. */
  put(bytes: Buffer): Promise<string>;
  /** The bytes of a content id. */
  get(id: string): Promise<Buffer>;
}

/**
 * The review ledger of a draft with no checkout (`draft_review_baselines`):
 * for each file an agent changed that its person has not confirmed yet, what
 * the file was before the first such change. A draft with a checkout keeps a
 * copy of every file instead (`DiffService`'s backups); a draft without one
 * has no folder to copy, and reads the files it did not change from the
 * default branch as it stands now, so what the default branch changes must
 * never show as a change to review: only a file with a row can.
 *
 * Paths are from the repository root. Only files the review shows
 * (`isDiffable`) get a row.
 */
export class DraftReviewLedger {
  constructor(
    private readonly db: Database,
    private readonly content: ReviewContent,
  ) {}

  /**
   * An agent is about to change these files: for each that has no row yet,
   * keep what it holds now (`before`, null when it is not there). A file
   * that has a row keeps it: the row is what the person last confirmed.
   * Answers the paths a row was made for, so a save that then fails takes
   * back exactly its own.
   */
  async noteBefore(workspaceId: string, entries: ReadonlyArray<{ path: string; before: Buffer | null }>): Promise<string[]> {
    const ws = canonicalWorkspaceId(workspaceId);
    const shown = new Map<string, Buffer | null>();
    for (const e of entries) if (isDiffable(e.path) && !shown.has(e.path)) shown.set(e.path, e.before);
    if (shown.size === 0) return [];
    const held = await this.db
      .select({ path: draftReviewBaselines.path })
      .from(draftReviewBaselines)
      .where(and(eq(draftReviewBaselines.workspaceId, ws), inArray(draftReviewBaselines.path, [...shown.keys()])));
    for (const row of held) shown.delete(row.path);
    if (shown.size === 0) return [];
    const rows: Array<{ workspaceId: string; path: string; blobId: string | null }> = [];
    for (const [path, before] of shown) rows.push({ workspaceId: ws, path, blobId: before === null ? null : await this.content.put(before) });
    // Another change of the same file noted it first: its row stands.
    const made = await this.db.insert(draftReviewBaselines).values(rows).onConflictDoNothing().returning({ path: draftReviewBaselines.path });
    return made.map((r) => r.path);
  }

  /** The person confirmed these files as they are now (their own save, or an accept): their rows go. */
  async confirm(workspaceId: string, paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    await this.db
      .delete(draftReviewBaselines)
      .where(and(eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)), inArray(draftReviewBaselines.path, [...paths])));
  }

  /** {@link confirm} for a path and, when it is a folder, every file below it. */
  async confirmUnder(workspaceId: string, path: string): Promise<void> {
    const below = `${path.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
    await this.db
      .delete(draftReviewBaselines)
      .where(
        and(
          eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)),
          or(eq(draftReviewBaselines.path, path), like(draftReviewBaselines.path, below)),
        ),
      );
  }

  /** Every file of the draft with a row: its path, the content id it held before (null: it was not there), and when that was noted. */
  async rows(workspaceId: string): Promise<Map<string, { blobId: string | null; notedAt: Date }>> {
    const rows = await this.db
      .select({ path: draftReviewBaselines.path, blobId: draftReviewBaselines.blobId, notedAt: draftReviewBaselines.notedAt })
      .from(draftReviewBaselines)
      .where(eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)));
    return new Map(rows.map((r) => [r.path, { blobId: r.blobId, notedAt: r.notedAt }]));
  }

  /** What one file held before, when it has a row: `{ before }` (null bytes: it was not there). Undefined when it has none. */
  async before(workspaceId: string, path: string): Promise<{ before: Buffer | null } | undefined> {
    const [row] = await this.db
      .select({ blobId: draftReviewBaselines.blobId })
      .from(draftReviewBaselines)
      .where(and(eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)), eq(draftReviewBaselines.path, path)));
    if (!row) return undefined;
    return { before: row.blobId === null ? null : await this.content.get(row.blobId) };
  }

  /** The content id of every row, of every draft: what the repository must keep (`keepThroughCollection`). */
  async contentIds(): Promise<string[]> {
    const rows = await this.db.selectDistinct({ blobId: draftReviewBaselines.blobId }).from(draftReviewBaselines);
    return rows.map((r) => r.blobId).filter((id): id is string => id !== null);
  }

  /** The bytes of a content id a row names. */
  bytesOf(blobId: string): Promise<Buffer> {
    return this.content.get(blobId);
  }

  /** Forget the draft: it was deleted, or it has a checkout now and its ledger is the checkout's. */
  async clear(workspaceId: string): Promise<void> {
    await this.db.delete(draftReviewBaselines).where(eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)));
  }
}
