import { and, asc, eq, lt, or, sql } from 'drizzle-orm';
import type { Database } from '../database/index.js';
import { draftSaves } from '../database/index.js';
import { canonicalEmail } from '../../shared/email-identity.js';
import { canonicalWorkspaceId, repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import { madeByColumns } from './made-by.js';

/** A file's git mode: a file, an executable file, or a link. */
export type DraftFileMode = '100644' | '100755' | '120000';

/** One save of a draft with no checkout that is not in a commit yet: what the file now is, and who made it so. */
export interface DraftSave {
  readonly path: string;
  /** The content's object id in the shared repository; null when the save removed the file. */
  readonly blobId: string | null;
  readonly mode: DraftFileMode | null;
  readonly authorEmail: string;
  readonly authorName: string;
  /** The person behind the author, when the author is a bot (`draft_saves.made_by_email`). */
  readonly madeBy?: { name: string; email: string };
  readonly savedAt: Date;
  /** New with every save of the file: what a bundle names to remove only the save it committed. */
  readonly saveId: string;
  /** Whether the save changed the access rules (see `draft_saves.touches_access`). */
  readonly touchesAccess: boolean;
  /** What the file held before the first save of this row (see `draft_saves.base_blob_id`); null when no file was there. */
  readonly baseBlobId: string | null;
}

export interface RecordDraftSaveInput {
  readonly workspaceId: string;
  readonly branch: string;
  readonly path: string;
  /** The content, already in the store (`DraftStore.putContent`); null to remove the file. */
  readonly blobId: string | null;
  readonly mode: DraftFileMode | null;
  readonly authorEmail: string;
  readonly authorName: string;
  /** The person behind the author, when the author is a bot. */
  readonly madeBy?: { name: string; email: string };
  /** Whether the save changed the access rules; false when not said. */
  readonly touchesAccess?: boolean;
  /** What the file held when it was saved (`draft_saves.base_blob_id`); null, or absent, when no file was there. */
  readonly baseBlobId?: string | null;
}

const MODES: ReadonlySet<string> = new Set(['100644', '100755', '120000']);

/**
 * The rows of a draft's saves that are not in a commit yet (`draft_saves`):
 * one per file, the latest save of it. A save replaces the row of its file,
 * with a new `saveId`; a bundle removes only the rows whose `saveId` it
 * committed, so a save that lands while the bundle is made stays for the
 * next one.
 */
export class DraftSavesService {
  constructor(private readonly db: Database) {}

  /** Record a save: the file at `path` is now `blobId` (or removed), saved by the author. Replaces any earlier save of it. */
  async record(input: RecordDraftSaveInput): Promise<void> {
    assertRepoPath(input.path);
    if ((input.blobId === null) !== (input.mode === null)) throw new Error('a save has both content and a mode, or neither (a removal)');
    if (input.mode !== null && !MODES.has(input.mode)) throw new Error(`not a file mode git knows: ${input.mode}`);
    const email = canonicalEmail(input.authorEmail);
    const row = {
      blobId: input.blobId,
      mode: input.mode,
      authorEmail: email,
      authorEmailBidx: email,
      authorName: input.authorName,
      ...madeByColumns(input.madeBy),
      // The database's clock, which also judges the save's age (`draftsWithSavesOlderThan`): several server-workers' clocks need not agree.
      savedAt: sql`now()`,
      saveId: sql`gen_random_uuid()`,
      touchesAccess: input.touchesAccess ?? false,
    };
    await this.db
      .insert(draftSaves)
      // What the file held before is the FIRST save's to say: a later save of the row was made over that save, and leaves it.
      .values({ workspaceId: canonicalWorkspaceId(input.workspaceId), branch: input.branch, path: input.path, baseBlobId: input.baseBlobId ?? null, ...row })
      .onConflictDoUpdate({
        target: [draftSaves.workspaceId, draftSaves.path],
        // Once a save of the file touched access, the file's waiting change
        // does until it is committed: a later save judges only its own step
        // (rules taken out, then a plain edit), and would say it does not.
        set: { ...row, touchesAccess: sql`${draftSaves.touchesAccess} or ${input.touchesAccess ?? false}` },
      });
  }

  /** Record several saves together: all of them, or none (a move is a save at each end). */
  async recordMany(inputs: readonly RecordDraftSaveInput[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      const scoped = new DraftSavesService(tx as unknown as Database);
      for (const input of inputs) await scoped.record(input);
    });
  }

  /** Remove one file's save not in a commit yet, so the file reads as its commit has it again (the undo of a save). */
  async forget(workspaceId: string, path: string): Promise<void> {
    await this.db
      .delete(draftSaves)
      .where(and(eq(draftSaves.workspaceId, canonicalWorkspaceId(workspaceId)), eq(draftSaves.path, path)));
  }

  /** Every save of the draft not in a commit yet, by path. */
  async savesOf(workspaceId: string): Promise<DraftSave[]> {
    const rows = await this.db
      .select()
      .from(draftSaves)
      .where(eq(draftSaves.workspaceId, canonicalWorkspaceId(workspaceId)))
      .orderBy(asc(draftSaves.path));
    return rows.map(toSave);
  }

  /** The content id of every save not in a commit yet, of every draft: what the repository must keep (`keepThroughCollection`). */
  async contentIds(repositoryKey?: string): Promise<string[]> {
    const rows = await this.db.selectDistinct({ workspaceId: draftSaves.workspaceId, blobId: draftSaves.blobId }).from(draftSaves);
    // A draft's content is in its own repository: asked for one repository, only its drafts' ids are answered.
    const own = repositoryKey === undefined ? rows : rows.filter((r) => repositoryKeyOfWorkspaceId(r.workspaceId) === repositoryKey);
    return [...new Set(own.map((r) => r.blobId).filter((id): id is string => id !== null))];
  }

  /** The save of one file of the draft not in a commit yet, or null. */
  async saveAt(workspaceId: string, path: string): Promise<DraftSave | null> {
    const [row] = await this.db
      .select()
      .from(draftSaves)
      .where(and(eq(draftSaves.workspaceId, canonicalWorkspaceId(workspaceId)), eq(draftSaves.path, path)));
    return row ? toSave(row) : null;
  }

  /** The drafts holding a save made more than `ageMs` ago, by the database's clock (the one that stamped it): what the bundler's pass bundles. */
  async draftsWithSavesOlderThan(ageMs: number): Promise<Array<{ workspaceId: string; branch: string }>> {
    return this.db
      .selectDistinct({ workspaceId: draftSaves.workspaceId, branch: draftSaves.branch })
      .from(draftSaves)
      .where(lt(draftSaves.savedAt, sql`now() - (${ageMs} * interval '1 millisecond')`))
      .orderBy(asc(draftSaves.workspaceId));
  }

  /** Remove the saves a bundle committed, each only if it is still that save. Answers how many went. */
  async removeBundled(workspaceId: string, saves: ReadonlyArray<{ path: string; saveId: string }>): Promise<number> {
    if (saves.length === 0) return 0;
    const removed = await this.db
      .delete(draftSaves)
      .where(
        and(
          eq(draftSaves.workspaceId, canonicalWorkspaceId(workspaceId)),
          or(...saves.map((s) => and(eq(draftSaves.path, s.path), eq(draftSaves.saveId, s.saveId)))),
        ),
      )
      .returning({ path: draftSaves.path });
    return removed.length;
  }
}

function toSave(row: typeof draftSaves.$inferSelect): DraftSave {
  return {
    path: row.path,
    blobId: row.blobId,
    mode: row.mode as DraftFileMode | null,
    authorEmail: row.authorEmail,
    authorName: row.authorName,
    ...(row.madeByEmail !== null && row.madeByName !== null
      ? { madeBy: { name: row.madeByName, email: row.madeByEmail } }
      : {}),
    savedAt: row.savedAt,
    saveId: row.saveId,
    touchesAccess: row.touchesAccess,
    baseBlobId: row.baseBlobId,
  };
}

/** A path from the repository root, as git names a file in a tree: `/`-separated, no empty, `.` or `..` part. */
function assertRepoPath(p: string): void {
  if (!p || p.startsWith('/') || p.endsWith('/') || p.includes('\\') || p.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`not a path from the repository root: ${JSON.stringify(p)}`);
  }
}
