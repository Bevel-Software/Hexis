import { and, asc, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { pgErrorCode, repositories, spaces } from '../database/index.js';
import type { INodeStore } from '../nodes/index.js';
import { SpaceRefusedError, spaceFolderProblem, spaceFoldersOverlap, spaceNameProblem } from './space-names.js';
import type { CreateSpaceInput, ISpaceStore, SpaceApp, SpaceByName, SpaceKind, SpaceRecord } from './spaces.contract.js';

const UNIQUE_VIOLATION = '23505';

/** The kind of the node every space is. */
const SPACE_NODE_KIND = 'space';

/** The spaces, in the `spaces` table; each one's own node is made through the node store. */
export class DbSpaceStore implements ISpaceStore {
  constructor(
    private readonly db: DbExecutor,
    private readonly nodes: INodeStore,
  ) {}

  async list(filter: { app?: SpaceApp; includeDeleted?: boolean } = {}): Promise<SpaceRecord[]> {
    const rows = await this.db
      .select()
      .from(spaces)
      .where(
        and(
          filter.app === undefined ? undefined : eq(spaces.app, filter.app),
          filter.includeDeleted ? undefined : isNull(spaces.deletedAt),
        ),
      )
      .orderBy(sql`lower(${spaces.name})`, asc(spaces.createdAt));
    return rows.map(toRecord);
  }

  async byId(id: string): Promise<SpaceRecord | null> {
    const [row] = await this.db.select().from(spaces).where(eq(spaces.id, id)).limit(1);
    return row ? toRecord(row) : null;
  }

  async byName(name: string): Promise<SpaceByName | null> {
    const [current] = await this.db
      .select()
      .from(spaces)
      .where(and(sql`lower(${spaces.name}) = lower(${name})`, isNull(spaces.deletedAt)))
      .limit(1);
    if (current) return { space: toRecord(current), viaFormerName: false };
    const [former] = await this.db
      .select()
      .from(spaces)
      .where(
        and(
          isNull(spaces.deletedAt),
          sql`exists (select 1 from jsonb_array_elements_text(${spaces.formerNames}) as former(name) where lower(former.name) = lower(${name}))`,
        ),
      )
      // Two spaces may both have had the name: the one renamed away from it first keeps answering to it.
      .orderBy(asc(spaces.createdAt), asc(spaces.id))
      .limit(1);
    return former ? { space: toRecord(former), viaFormerName: true } : null;
  }

  async create(input: CreateSpaceInput, tx?: DbExecutor): Promise<SpaceRecord> {
    const kind = input.kind ?? 'space';
    const folder = input.folder ?? '';
    const repositoryId = input.repositoryId ?? null;
    refuseIf(spaceNameProblem(input.name), 'space-name-invalid');
    refuseIf(spaceFolderProblem(folder), 'space-folder-invalid');
    if (kind === 'personal' && !input.ownerUserId) refuseIf('A personal space needs its owner.', 'space-owner-missing');
    if (repositoryId === null && folder !== '') refuseIf('A space with no repository has no folder.', 'space-folder-invalid');
    try {
      return await (tx ?? this.db).transaction(async (t) => {
        if (repositoryId !== null) await this.refuseOverlap(t, repositoryId, folder);
        const node = await this.nodes.create({ kind: SPACE_NODE_KIND, name: input.name, updatedBy: input.createdBy ?? null }, t);
        const [row] = await t
          .insert(spaces)
          .values({
            id: node.id,
            app: input.app,
            name: input.name,
            description: input.description ?? '',
            kind,
            ownerUserId: input.ownerUserId ?? null,
            repositoryId,
            folder,
            createdBy: input.createdBy ?? null,
          })
          .returning();
        return toRecord(row);
      });
    } catch (err) {
      throw asRefusal(err, input.name);
    }
  }

  /**
   * Refuse a folder that shares files with another live space of the
   * repository. The repository's row is locked first, so two spaces made at
   * the same moment are checked one after the other.
   */
  private async refuseOverlap(t: DbExecutor, repositoryId: string, folder: string, exceptSpaceId?: string): Promise<void> {
    const [repository] = await t.select({ id: repositories.id }).from(repositories).where(eq(repositories.id, repositoryId)).for('update');
    if (!repository) refuseIf('That repository does not exist.', 'space-repository-unknown');
    const others = await t
      .select({ id: spaces.id, name: spaces.name, folder: spaces.folder })
      .from(spaces)
      .where(and(eq(spaces.repositoryId, repositoryId), isNull(spaces.deletedAt)));
    const clash = others.find((other) => other.id !== exceptSpaceId && spaceFoldersOverlap(other.folder, folder));
    if (clash) {
      throw new SpaceRefusedError(
        `The space "${clash.name}" already uses ${clash.folder === '' ? 'the whole repository' : `the folder "${clash.folder}"`}, which overlaps ${folder === '' ? 'the whole repository' : `"${folder}"`}.`,
        409,
        'space-folder-overlaps',
      );
    }
  }

  async rename(id: string, name: string, tx?: DbExecutor): Promise<SpaceRecord | null> {
    refuseIf(spaceNameProblem(name), 'space-name-invalid');
    try {
      return await (tx ?? this.db).transaction(async (t) => {
        const [live] = await t.select().from(spaces).where(and(eq(spaces.id, id), isNull(spaces.deletedAt))).for('update');
        if (!live) return null;
        if (live.name === name) return toRecord(live);
        const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
        // A change of case only is the same name to every path, so nothing is left behind.
        const formerNames = sameName(live.name, name)
          ? live.formerNames
          : [...live.formerNames.filter((former) => !sameName(former, name) && !sameName(former, live.name)), live.name];
        const [row] = await t.update(spaces).set({ name, formerNames }).where(eq(spaces.id, id)).returning();
        await this.nodes.update(id, { name }, t);
        return toRecord(row);
      });
    } catch (err) {
      throw asRefusal(err, name);
    }
  }

  async describe(id: string, patch: { description?: string; app?: SpaceApp }, tx?: DbExecutor): Promise<SpaceRecord | null> {
    const set = {
      ...(patch.description === undefined ? {} : { description: patch.description }),
      ...(patch.app === undefined ? {} : { app: patch.app }),
    };
    if (Object.keys(set).length === 0) {
      const live = await this.byId(id);
      return live && !live.deletedAt ? live : null;
    }
    const [row] = await (tx ?? this.db).update(spaces).set(set).where(and(eq(spaces.id, id), isNull(spaces.deletedAt))).returning();
    return row ? toRecord(row) : null;
  }

  async moveToRepository(id: string, repositoryId: string, folder: string, tx?: DbExecutor): Promise<SpaceRecord | null> {
    refuseIf(spaceFolderProblem(folder), 'space-folder-invalid');
    return (tx ?? this.db).transaction(async (t) => {
      const [live] = await t.select().from(spaces).where(and(eq(spaces.id, id), isNull(spaces.deletedAt))).for('update');
      if (!live) return null;
      // Checked as if the space were not there yet: it may move within its own repository.
      await this.refuseOverlap(t, repositoryId, folder, id);
      const [row] = await t.update(spaces).set({ repositoryId, folder, nodesCommit: null }).where(eq(spaces.id, id)).returning();
      return toRecord(row);
    });
  }

  async removedBefore(before: Date): Promise<SpaceRecord[]> {
    const rows = await this.db
      .select()
      .from(spaces)
      // Through the column's own type: a raw date parameter is read in the session's time zone.
      .where(lt(spaces.deletedAt, before))
      .orderBy(asc(spaces.deletedAt));
    return rows.map(toRecord);
  }

  async softDelete(id: string, tx?: DbExecutor): Promise<boolean> {
    return (tx ?? this.db).transaction(async (t) => {
      const removed = await t
        .update(spaces)
        .set({ deletedAt: sql`now()` })
        .where(and(eq(spaces.id, id), isNull(spaces.deletedAt)))
        .returning({ id: spaces.id });
      if (removed.length === 0) return false;
      await this.nodes.softDelete(id, t);
      return true;
    });
  }

  async purge(id: string, tx?: DbExecutor): Promise<boolean> {
    return (tx ?? this.db).transaction(async (t) => {
      const [removed] = await t.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.id, id), isNotNull(spaces.deletedAt))).for('update');
      if (!removed) return false;
      // In this order: the nodes name the space, and the space names its own node.
      await this.nodes.purgeUnder(id, t);
      await t.delete(spaces).where(eq(spaces.id, id));
      await this.nodes.purge(id, t);
      return true;
    });
  }

  async setNodesCommit(id: string, commit: string | null, tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db).update(spaces).set({ nodesCommit: commit }).where(eq(spaces.id, id));
  }

  async markAccessImported(id: string, tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db).update(spaces).set({ accessImportedAt: new Date() }).where(eq(spaces.id, id));
  }
}

function refuseIf(problem: string | null, kind: string): void {
  if (problem) throw new SpaceRefusedError(problem, 400, kind);
}

/** The name index's refusal as the refusal a caller can act on; anything else as it came. */
function asRefusal(err: unknown, name: string): unknown {
  if (pgErrorCode(err) === UNIQUE_VIOLATION && constraintOf(err) === 'spaces_name_unq') {
    return new SpaceRefusedError(`A space named "${name}" already exists.`, 409, 'space-name-taken');
  }
  if (pgErrorCode(err) === UNIQUE_VIOLATION && constraintOf(err) === 'spaces_personal_unq') {
    return new SpaceRefusedError('This person already has a personal space in this app.', 409, 'space-personal-exists');
  }
  return err;
}

function constraintOf(err: unknown): string | undefined {
  const read = (e: unknown): unknown => (typeof e === 'object' && e !== null ? (e as { constraint?: unknown }).constraint : undefined);
  const found = read(err) ?? read((err as { cause?: unknown } | null)?.cause);
  return typeof found === 'string' ? found : undefined;
}

function toRecord(row: typeof spaces.$inferSelect): SpaceRecord {
  return {
    id: row.id,
    // The columns are `text` with a CHECK each, which is what makes these casts honest.
    app: row.app as SpaceApp,
    name: row.name,
    description: row.description,
    kind: row.kind as SpaceKind,
    ownerUserId: row.ownerUserId,
    repositoryId: row.repositoryId,
    folder: row.folder,
    formerNames: row.formerNames,
    nodesCommit: row.nodesCommit,
    accessImportedAt: row.accessImportedAt,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    deletedAt: row.deletedAt,
  };
}
