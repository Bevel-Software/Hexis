import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import type { Database } from '../database/index.js';
import { draftReviewBaselines } from '../database/index.js';
import { canonicalWorkspaceId, repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import { isDiffable } from './diff.config.js';

/**
 * The repository's content, as the ledger keeps and reads what a file was
 * before. Each call names the draft it is for: a deployment can hold several
 * repositories, and a draft's content is kept in its own.
 */
export interface ReviewContent {
  /** Put `bytes` in the repository of the draft `workspaceId`; answers their content id. */
  put(bytes: Buffer, workspaceId: string): Promise<string>;
  /** The bytes of a content id, read from the repository of the draft `workspaceId`. */
  get(id: string, workspaceId: string): Promise<Buffer>;
}

/** A moment on the database's clock (`DraftReviewLedger.clock`), kept as the database wrote it. */
export interface ReviewInstant {
  readonly at: string;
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
    // A row that stands is marked as changed again now: a review that read
    // the file a moment ago and is about to confirm it must not take the row
    // with it (`confirm`'s `asOf`), or this change would never be shown.
    if (held.length > 0) {
      await this.db
        .update(draftReviewBaselines)
        .set({ notedAt: sql`now()` })
        .where(and(eq(draftReviewBaselines.workspaceId, ws), inArray(draftReviewBaselines.path, held.map((r) => r.path))));
    }
    for (const row of held) shown.delete(row.path);
    if (shown.size === 0) return [];
    const rows: Array<{ workspaceId: string; path: string; blobId: string | null }> = [];
    for (const [path, before] of shown) rows.push({ workspaceId: ws, path, blobId: before === null ? null : await this.content.put(before, ws) });
    // Another change of the same file noted it first: its row stands.
    const made = await this.db.insert(draftReviewBaselines).values(rows).onConflictDoNothing().returning({ path: draftReviewBaselines.path });
    return made.map((r) => r.path);
  }

  /**
   * The person confirmed these files as they are now (their own save, or an
   * accept): their rows go. `asOf` (from {@link clock}, taken before the
   * files were read): only the rows no agent has changed again since. A
   * review confirms what it READ, and an agent's save that landed between
   * the read and this call is a change the person has not seen: its row
   * stays, and the file is shown again.
   */
  async confirm(workspaceId: string, paths: readonly string[], asOf?: ReviewInstant): Promise<void> {
    if (paths.length === 0) return;
    await this.db
      .delete(draftReviewBaselines)
      .where(
        and(
          eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)),
          inArray(draftReviewBaselines.path, [...paths]),
          // Compared in the database, as the column's own type: no trip through this process's clock or time zone.
          ...(asOf ? [sql`${draftReviewBaselines.notedAt} <= ${asOf.at}::timestamp`] : []),
        ),
      );
  }

  /**
   * The database's clock now, as `noted_at` is written with it: the two
   * compare whatever the server-workers' own clocks and time zones say.
   */
  async clock(): Promise<ReviewInstant> {
    const result = (await this.db.execute(sql`select now()::timestamp::text as at`)) as unknown;
    const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as Array<{ at: string }>;
    return { at: rows[0]!.at };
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
    return { before: row.blobId === null ? null : await this.content.get(row.blobId, canonicalWorkspaceId(workspaceId)) };
  }

  /** The content id of every row, of every draft: what the repository must keep (`keepThroughCollection`). */
  async contentIds(repositoryKey?: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ workspaceId: draftReviewBaselines.workspaceId, blobId: draftReviewBaselines.blobId })
      .from(draftReviewBaselines);
    // A draft's content is in its own repository: asked for one repository, only its drafts' ids are answered.
    const own = repositoryKey === undefined ? rows : rows.filter((r) => repositoryKeyOfWorkspaceId(r.workspaceId) === repositoryKey);
    return [...new Set(own.map((r) => r.blobId).filter((id): id is string => id !== null))];
  }

  /** The bytes of a content id a row of the draft `workspaceId` names. */
  bytesOf(blobId: string, workspaceId: string): Promise<Buffer> {
    return this.content.get(blobId, canonicalWorkspaceId(workspaceId));
  }

  /** Forget the draft: it was deleted, or it has a checkout now and its ledger is the checkout's. */
  async clear(workspaceId: string): Promise<void> {
    await this.db.delete(draftReviewBaselines).where(eq(draftReviewBaselines.workspaceId, canonicalWorkspaceId(workspaceId)));
  }
}
