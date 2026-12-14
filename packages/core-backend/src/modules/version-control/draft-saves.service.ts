import { and, asc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Database } from '../database/index.js';
import { changeQueue, changeQueueItems } from '../database/index.js';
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
  /** The person behind the author, when the author is a bot. */
  readonly madeBy?: { name: string; email: string };
  readonly savedAt: Date;
  /** New with every save of the file: what a bundle names to remove only the save it committed. */
  readonly saveId: string;
  /** What the file held before the first of its saves that are not in a commit yet; null when no file was there. */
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
  /** What the file held when it was saved; null, or absent, when no file was there. */
  readonly baseBlobId?: string | null;
}

const MODES: ReadonlySet<string> = new Set(['100644', '100755', '120000']);

/** An entry that is not in a commit yet. A draft's entry is never `applying`: the bundler commits it where it waits. */
const UNSETTLED = ['waiting', 'failed', 'conflict', 'applying'];

/**
 * A draft's saves that are not in a commit yet, kept in the one change queue
 * (plan D35): a save, or several made together, is ONE entry of the draft's
 * workspace, each file an item naming its content in the repository
 * (`blobId`) and what it was made over (`baseBlobId`). The table of their
 * own they had is gone.
 *
 * What a draft holds over its commit is, for each file, the LATEST item not
 * in a commit yet (`savesOf`); what the file held before is the first one's
 * base. A bundle commits the saves it read and names them (`saveId`, an
 * entry and its item): those items go, and every earlier item of the same
 * file with them, so a save that lands while the bundle is made stays for
 * the next one. An entry none of whose files is left is settled.
 *
 * Drafts keep their three-minute bundle (decided 2026-12-14): the bundler
 * commits a draft's entries together, one commit per person. A default
 * branch's entries are the runner's (`ChangeRunner`), one commit each, and
 * are no draft's saves: `isDraft` tells the two apart by the workspace.
 */
export class DraftSavesService {
  constructor(
    private readonly db: Database,
    /** Whether the workspace is a draft's: a default branch's entries are not saves of a draft. Absent: every workspace is. */
    private readonly isDraft: (workspaceId: string) => boolean = () => true,
  ) {}

  /** Record a save: the file at `path` is now `blobId` (or removed), saved by the author. */
  async record(input: RecordDraftSaveInput): Promise<void> {
    await this.recordMany([input]);
  }

  /**
   * Record several saves together: all of them, or none (a move is a save at
   * each end). The saves of one draft by one author are one entry.
   */
  async recordMany(inputs: readonly RecordDraftSaveInput[]): Promise<void> {
    if (inputs.length === 0) return;
    for (const input of inputs) {
      assertRepoPath(input.path);
      if ((input.blobId === null) !== (input.mode === null)) throw new Error('a save has both content and a mode, or neither (a removal)');
      if (input.mode !== null && !MODES.has(input.mode)) throw new Error(`not a file mode git knows: ${input.mode}`);
    }
    const groups = new Map<string, RecordDraftSaveInput[]>();
    for (const input of inputs) {
      const key = [canonicalWorkspaceId(input.workspaceId), input.branch, canonicalEmail(input.authorEmail), input.authorName, input.madeBy?.email ?? '', input.madeBy?.name ?? ''].join('\0');
      groups.set(key, [...(groups.get(key) ?? []), input]);
    }
    await this.db.transaction(async (tx) => {
      for (const group of groups.values()) {
        const first = group[0]!;
        const email = canonicalEmail(first.authorEmail);
        const [entry] = await tx
          .insert(changeQueue)
          .values({
            workspaceId: canonicalWorkspaceId(first.workspaceId),
            branch: first.branch,
            kind: 'save',
            authorEmail: email,
            authorEmailBidx: email,
            authorName: first.authorName,
            ...madeByColumns(first.madeBy),
          })
          .returning({ id: changeQueue.id });
        await tx.insert(changeQueueItems).values(
          group.map((save, seq) => ({
            queueId: entry!.id,
            seq,
            operation: save.blobId === null ? 'delete' : 'write',
            path: save.path,
            blobId: save.blobId,
            mode: save.mode,
            baseBlobId: save.baseBlobId ?? null,
          })),
        );
      }
    });
  }

  /** Remove one file's saves not in a commit yet, so the file reads as its commit has it again (the undo of a save). */
  async forget(workspaceId: string, path: string): Promise<void> {
    const key = canonicalWorkspaceId(workspaceId);
    await this.db.transaction(async (tx) => {
      await tx.delete(changeQueueItems).where(and(eq(changeQueueItems.path, path), inArray(changeQueueItems.queueId, this.unsettledOf(tx, key))));
      await this.settleEmptied(tx, key);
    });
  }

  /** Every save of the draft not in a commit yet, by path: for each file its latest. */
  async savesOf(workspaceId: string): Promise<DraftSave[]> {
    if (!this.isDraft(workspaceId)) return [];
    const rows = await this.db
      .select({ entry: changeQueue, item: changeQueueItems })
      .from(changeQueueItems)
      .innerJoin(changeQueue, eq(changeQueue.id, changeQueueItems.queueId))
      .where(and(eq(changeQueue.workspaceId, canonicalWorkspaceId(workspaceId)), eq(changeQueue.kind, 'save'), inArray(changeQueue.status, UNSETTLED)))
      .orderBy(asc(changeQueue.id), asc(changeQueueItems.seq));
    const byPath = new Map<string, DraftSave>();
    for (const { entry, item } of rows) {
      // What the file held before is the FIRST save's to say: a later one was made over that save.
      const baseBlobId = byPath.has(item.path) ? byPath.get(item.path)!.baseBlobId : item.baseBlobId;
      byPath.set(item.path, {
        path: item.path,
        blobId: item.blobId,
        mode: item.mode as DraftFileMode | null,
        authorEmail: entry.authorEmail,
        authorName: entry.authorName,
        ...(entry.madeByEmail !== null && entry.madeByName !== null ? { madeBy: { name: entry.madeByName, email: entry.madeByEmail } } : {}),
        savedAt: entry.createdAt,
        saveId: `${entry.id}:${item.seq}`,
        baseBlobId,
      });
    }
    return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /**
   * The content id of everything queued and not in a commit yet, of every
   * workspace: what the repository must keep (`keepThroughCollection`). A
   * draft's saves, and a default branch's file that is not text and waits
   * for its commit.
   */
  async contentIds(repositoryKey?: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ workspaceId: changeQueue.workspaceId, blobId: changeQueueItems.blobId })
      .from(changeQueueItems)
      .innerJoin(changeQueue, eq(changeQueue.id, changeQueueItems.queueId))
      .where(inArray(changeQueue.status, UNSETTLED));
    // A workspace's content is in its own repository: asked for one repository, only its ids are answered.
    const own = repositoryKey === undefined ? rows : rows.filter((r) => isOfRepository(r.workspaceId, repositoryKey));
    return [...new Set(own.map((r) => r.blobId).filter((id): id is string => id !== null))];
  }

  /** The save of one file of the draft not in a commit yet, or null. */
  async saveAt(workspaceId: string, path: string): Promise<DraftSave | null> {
    return (await this.savesOf(workspaceId)).find((save) => save.path === path) ?? null;
  }

  /** The drafts holding a save made more than `ageMs` ago, by the database's clock (the one that stamped it): what the bundler's pass bundles. */
  async draftsWithSavesOlderThan(ageMs: number): Promise<Array<{ workspaceId: string; branch: string }>> {
    const rows = await this.db
      .selectDistinct({ workspaceId: changeQueue.workspaceId, branch: changeQueue.branch })
      .from(changeQueue)
      .where(
        and(
          eq(changeQueue.kind, 'save'),
          inArray(changeQueue.status, UNSETTLED),
          lt(changeQueue.createdAt, sql`now() - (${ageMs} * interval '1 millisecond')`),
        ),
      )
      .orderBy(asc(changeQueue.workspaceId));
    return rows.filter((row) => this.isDraft(row.workspaceId));
  }

  /**
   * Remove the saves a bundle committed, each only if it is still that save:
   * the item it names, and every earlier item of the same file. Answers how
   * many of the named saves went.
   */
  async removeBundled(workspaceId: string, saves: ReadonlyArray<{ path: string; saveId: string }>): Promise<number> {
    if (saves.length === 0) return 0;
    const key = canonicalWorkspaceId(workspaceId);
    return this.db.transaction(async (tx) => {
      let removed = 0;
      for (const save of saves) {
        const at = partsOf(save.saveId);
        if (at === null) continue;
        const [still] = await tx
          .select({ seq: changeQueueItems.seq })
          .from(changeQueueItems)
          .where(and(eq(changeQueueItems.queueId, at.entry), eq(changeQueueItems.seq, at.seq), eq(changeQueueItems.path, save.path)));
        if (!still) continue;
        removed++;
        await tx.delete(changeQueueItems).where(
          and(
            eq(changeQueueItems.path, save.path),
            inArray(changeQueueItems.queueId, this.unsettledOf(tx, key)),
            sql`(${changeQueueItems.queueId}, ${changeQueueItems.seq}) <= (${at.entry}, ${at.seq})`,
          ),
        );
      }
      await this.settleEmptied(tx, key);
      return removed;
    });
  }

  /** The ids of the workspace's save entries that are not in a commit yet, as a subquery. */
  private unsettledOf(tx: Pick<Database, 'select'>, key: string) {
    return tx
      .select({ id: changeQueue.id })
      .from(changeQueue)
      .where(and(eq(changeQueue.workspaceId, key), eq(changeQueue.kind, 'save'), inArray(changeQueue.status, UNSETTLED)));
  }

  /** An entry none of whose files is left to commit is done. */
  private async settleEmptied(tx: Pick<Database, 'update'>, key: string): Promise<void> {
    await tx
      .update(changeQueue)
      .set({ status: 'applied', appliedAt: sql`now()`, lastError: null })
      .where(
        and(
          eq(changeQueue.workspaceId, key),
          eq(changeQueue.kind, 'save'),
          inArray(changeQueue.status, UNSETTLED),
          sql`not exists (select 1 from ${changeQueueItems} where ${changeQueueItems.queueId} = ${changeQueue.id})`,
        ),
      );
  }
}

/** A save's id: the entry and the item in it. */
function partsOf(saveId: string): { entry: number; seq: number } | null {
  const found = /^(\d+):(\d+)$/.exec(saveId);
  return found ? { entry: Number(found[1]), seq: Number(found[2]) } : null;
}

/** Whether the queue of `workspaceId` is of the repository `key`; a space kept in the database has none. */
function isOfRepository(workspaceId: string, key: string): boolean {
  try {
    return repositoryKeyOfWorkspaceId(workspaceId) === key;
  } catch {
    return false;
  }
}

/** A path from the repository root, as git names a file in a tree: `/`-separated, no empty, `.` or `..` part. */
function assertRepoPath(p: string): void {
  if (!p || p.startsWith('/') || p.endsWith('/') || p.includes('\\') || p.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`not a path from the repository root: ${JSON.stringify(p)}`);
  }
}
