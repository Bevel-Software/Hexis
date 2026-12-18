import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { pgErrorCode, repositories } from '../database/index.js';
import { PRIMARY_REPOSITORY_KEY } from '../../shared/workspace-id.js';
import type {
  CreateRepositoryInput,
  FirstRepositoryFacts,
  IRepositoryStore,
  RepositoryCrMirror,
  RepositoryPatch,
  RepositoryRecord,
  RepositorySource,
  RepositorySyncDirection,
  RepositorySyncErrorKind,
  RepositorySyncOutcome,
} from './repositories.contract.js';
import { RepositoryRefusedError, assertRepositoryKey } from './repository-key.js';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

/** The repositories of the deployment, in the `repositories` table. */
export class DbRepositoryStore implements IRepositoryStore {
  constructor(private readonly db: DbExecutor) {}

  async list(): Promise<RepositoryRecord[]> {
    const rows = await this.db
      .select()
      .from(repositories)
      .orderBy(sql`(${repositories.key} = ${PRIMARY_REPOSITORY_KEY}) desc`, asc(repositories.key));
    return rows.map(toRecord);
  }

  async byId(id: string): Promise<RepositoryRecord | null> {
    const [row] = await this.db.select().from(repositories).where(eq(repositories.id, id)).limit(1);
    return row ? toRecord(row) : null;
  }

  async byKey(key: string): Promise<RepositoryRecord | null> {
    const [row] = await this.db.select().from(repositories).where(eq(repositories.key, key)).limit(1);
    return row ? toRecord(row) : null;
  }

  async ensureFirst(facts: FirstRepositoryFacts, tx?: DbExecutor): Promise<RepositoryRecord> {
    const q = tx ?? this.db;
    // The unique key decides between two callers: one inserts, and both are answered the one row.
    await q
      .insert(repositories)
      .values({
        key: PRIMARY_REPOSITORY_KEY,
        source: facts.source,
        url: facts.url,
        defaultBranch: facts.defaultBranch,
        credentialSealed: facts.credentialSealed ?? null,
        username: facts.username ?? null,
      })
      .onConflictDoNothing({ target: repositories.key });
    // A row from before rows held a credential: its token is copied in, once (a row that has one is never given another here).
    if (facts.credentialSealed) {
      await q
        .update(repositories)
        .set({ credentialSealed: facts.credentialSealed, username: facts.username ?? null })
        .where(and(eq(repositories.key, PRIMARY_REPOSITORY_KEY), eq(repositories.source, 'external'), isNull(repositories.credentialSealed)));
    }
    const [row] = await q.select().from(repositories).where(eq(repositories.key, PRIMARY_REPOSITORY_KEY)).limit(1);
    if (!row) throw new Error('the first repository has no row after it was ensured');
    return toRecord(row);
  }

  async create(input: CreateRepositoryInput, tx?: DbExecutor): Promise<RepositoryRecord> {
    assertRepositoryKey(input.key);
    if (input.key === PRIMARY_REPOSITORY_KEY) {
      throw new RepositoryRefusedError('The first repository is made by the deployment itself.', 400, 'repository-primary-reserved');
    }
    if (input.source === 'external' && !input.url) {
      throw new RepositoryRefusedError('An external repository needs its address.', 400, 'repository-url-missing');
    }
    try {
      const [row] = await (tx ?? this.db)
        .insert(repositories)
        .values({
          key: input.key,
          source: input.source,
          url: input.url ?? null,
          credentialSealed: input.credentialSealed ?? null,
          defaultBranch: input.defaultBranch,
          syncDirection: input.syncDirection ?? 'hexis',
          crMirror: input.crMirror ?? null,
          createdBy: input.createdBy ?? null,
        })
        .returning();
      return toRecord(row);
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        throw new RepositoryRefusedError(`A repository with the key "${input.key}" already exists.`, 409, 'repository-key-taken');
      }
      throw err;
    }
  }

  async update(id: string, patch: RepositoryPatch, tx?: DbExecutor): Promise<RepositoryRecord | null> {
    const set: Partial<typeof repositories.$inferInsert> = {};
    if (patch.url !== undefined) set.url = patch.url;
    if (patch.credentialSealed !== undefined) set.credentialSealed = patch.credentialSealed;
    if (patch.defaultBranch !== undefined) set.defaultBranch = patch.defaultBranch;
    if (patch.syncDirection !== undefined) set.syncDirection = patch.syncDirection;
    if (patch.crMirror !== undefined) set.crMirror = patch.crMirror;
    const q = tx ?? this.db;
    if (Object.keys(set).length === 0) {
      const [same] = await q.select().from(repositories).where(eq(repositories.id, id)).limit(1);
      return same ? toRecord(same) : null;
    }
    const [row] = await q.update(repositories).set(set).where(eq(repositories.id, id)).returning();
    return row ? toRecord(row) : null;
  }

  async recordSync(id: string, outcome: RepositorySyncOutcome, tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db)
      .update(repositories)
      .set({
        ...(outcome.commit !== undefined ? { lastSyncCommit: outcome.commit } : {}),
        lastSyncError: outcome.error ?? null,
        lastSyncErrorKind: outcome.error ? (outcome.errorKind ?? 'other') : null,
        // The database's clock: several server-workers' clocks need not agree.
        lastSyncAt: sql`now()`,
      })
      .where(eq(repositories.id, id));
  }

  async remove(id: string, tx?: DbExecutor): Promise<boolean> {
    try {
      const removed = await (tx ?? this.db)
        .delete(repositories)
        .where(sql`${repositories.id} = ${id} and ${repositories.key} <> ${PRIMARY_REPOSITORY_KEY}`)
        .returning({ id: repositories.id });
      if (removed.length > 0) return true;
    } catch (err) {
      if (pgErrorCode(err) === FOREIGN_KEY_VIOLATION) {
        throw new RepositoryRefusedError('This repository is still used by a space, a change request or a waiting change.', 409, 'repository-in-use');
      }
      throw err;
    }
    const left = await this.byId(id);
    if (left) throw new RepositoryRefusedError('The first repository cannot be removed.', 400, 'repository-primary-reserved');
    return false;
  }
}

function toRecord(row: typeof repositories.$inferSelect): RepositoryRecord {
  return {
    id: row.id,
    key: row.key,
    // The columns are `text` with a CHECK each, which is what makes these casts honest.
    source: row.source as RepositorySource,
    url: row.url,
    credentialSealed: row.credentialSealed,
    username: row.username,
    defaultBranch: row.defaultBranch,
    syncDirection: row.syncDirection as RepositorySyncDirection,
    crMirror: row.crMirror as RepositoryCrMirror | null,
    lastSyncCommit: row.lastSyncCommit,
    lastSyncAt: row.lastSyncAt,
    lastSyncError: row.lastSyncError,
    lastSyncErrorKind: row.lastSyncErrorKind as RepositorySyncErrorKind | null,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
}
