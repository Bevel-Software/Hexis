import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { changeRequestMirrors } from '../database/index.js';
import type { RepositoryCrMirror } from '../repositories/index.js';
import type {
  ChangeRequestMirrorKey,
  ChangeRequestMirrorPatch,
  ChangeRequestMirrorRecord,
  HostPullRequestState,
  IChangeRequestMirrorStore,
} from './change-request-mirror.contract.js';

/** Which pull request mirrors which change request, in the `change_request_mirrors` table. */
export class DbChangeRequestMirrorStore implements IChangeRequestMirrorStore {
  constructor(private readonly db: DbExecutor) {}

  async byNumber(changeRequestNumber: number): Promise<ChangeRequestMirrorRecord | null> {
    const [row] = await this.db
      .select()
      .from(changeRequestMirrors)
      .where(eq(changeRequestMirrors.changeRequestNumber, changeRequestNumber))
      .limit(1);
    return row ? toRecord(row) : null;
  }

  async byNumbers(changeRequestNumbers: readonly number[]): Promise<ChangeRequestMirrorRecord[]> {
    if (changeRequestNumbers.length === 0) return [];
    const rows = await this.db
      .select()
      .from(changeRequestMirrors)
      .where(inArray(changeRequestMirrors.changeRequestNumber, [...changeRequestNumbers]));
    return rows.map(toRecord);
  }

  async unsettledOf(repositoryId: string): Promise<ChangeRequestMirrorRecord[]> {
    const rows = await this.db
      .select()
      .from(changeRequestMirrors)
      .where(
        and(
          eq(changeRequestMirrors.repositoryId, repositoryId),
          or(isNull(changeRequestMirrors.hostState), eq(changeRequestMirrors.hostState, 'open')),
        ),
      );
    return rows.map(toRecord);
  }

  async save(key: ChangeRequestMirrorKey, patch: ChangeRequestMirrorPatch, tx?: DbExecutor): Promise<ChangeRequestMirrorRecord> {
    const fields: Partial<typeof changeRequestMirrors.$inferInsert> = {};
    if (patch.hostId !== undefined) fields.hostId = patch.hostId;
    if (patch.url !== undefined) fields.url = patch.url;
    if (patch.hostState !== undefined) fields.hostState = patch.hostState;
    if (patch.mergeCommit !== undefined) fields.mergeCommit = patch.mergeCommit;
    if (patch.sentHash !== undefined) fields.sentHash = patch.sentHash;
    if (patch.lastError !== undefined) fields.lastError = patch.lastError;
    // The database's clock: several server-workers' clocks need not agree.
    const stamps = {
      updatedAt: sql`now()`,
      ...(patch.lastError === undefined ? {} : { lastErrorAt: patch.lastError === null ? null : sql`now()` }),
    };
    // The unique number decides between two callers: one inserts, the other updates the same row.
    const [row] = await (tx ?? this.db)
      .insert(changeRequestMirrors)
      .values({ ...key, ...fields, ...stamps })
      .onConflictDoUpdate({ target: changeRequestMirrors.changeRequestNumber, set: { ...fields, ...stamps } })
      .returning();
    return toRecord(row);
  }

  async remove(changeRequestNumber: number, tx?: DbExecutor): Promise<boolean> {
    const removed = await (tx ?? this.db)
      .delete(changeRequestMirrors)
      .where(eq(changeRequestMirrors.changeRequestNumber, changeRequestNumber))
      .returning({ id: changeRequestMirrors.id });
    return removed.length > 0;
  }
}

function toRecord(row: typeof changeRequestMirrors.$inferSelect): ChangeRequestMirrorRecord {
  return {
    changeRequestNumber: row.changeRequestNumber,
    repositoryId: row.repositoryId,
    // The columns are `text` with a CHECK each, which is what makes these casts honest.
    host: row.host as RepositoryCrMirror,
    hostId: row.hostId,
    url: row.url,
    hostState: row.hostState as HostPullRequestState | null,
    mergeCommit: row.mergeCommit,
    sentHash: row.sentHash,
    lastError: row.lastError,
    lastErrorAt: row.lastErrorAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
