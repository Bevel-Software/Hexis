import { isDeepStrictEqual } from 'node:util';
import { and, eq, inArray, isNotNull, isNull, like, lt, notLike, or, sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { nodes, pgErrorCode } from '../database/index.js';
import { NodeRefusedError, assertNodePath, folderPrefix, likeLiteral } from './node-path.js';
import type {
  CreateNodeInput,
  INodeStore,
  ListUnderOptions,
  NodeOutline,
  NodePage,
  NodePatch,
  NodeRecord,
  UpsertFileInput,
  UpsertFileResult,
} from './nodes.contract.js';

const UNIQUE_VIOLATION = '23505';
const DEFAULT_PAGE = 1_000;

type Row = typeof nodes.$inferSelect;

/** The ids a node had before, with `was` added when its id changes from `was` to `now`. */
function withFormerId(meta: unknown, was: string | null, now: string | null): string[] {
  const kept = meta && typeof meta === 'object' && Array.isArray((meta as { formerIds?: unknown }).formerIds)
    ? ((meta as { formerIds: unknown[] }).formerIds.filter((id) => typeof id === 'string') as string[])
    : [];
  const out = was && was !== now && !kept.includes(was) ? [...kept, was] : kept;
  return now ? out.filter((id) => id !== now) : out;
}

/** The nodes, in the `nodes` table. */
export class DbNodeStore implements INodeStore {
  constructor(private readonly db: DbExecutor) {}

  async get(id: string, tx?: DbExecutor): Promise<NodeRecord | null> {
    const [row] = await (tx ?? this.db).select().from(nodes).where(eq(nodes.id, id)).limit(1);
    return row ? toRecord(row) : null;
  }

  /** The node with this id now, else the one that had it before (D85: an earlier id keeps resolving). */
  async byPublicId(publicId: string, tx?: DbExecutor): Promise<NodeRecord | null> {
    const db = tx ?? this.db;
    const [row] = await db.select().from(nodes).where(and(eq(nodes.publicId, publicId), isNull(nodes.deletedAt))).limit(1);
    if (row) return toRecord(row);
    const [earlier] = await db
      .select()
      .from(nodes)
      .where(and(sql`${nodes.meta} -> 'formerIds' ? ${publicId}`, isNull(nodes.deletedAt)))
      .orderBy(sql`${nodes.updatedAt} desc`)
      .limit(1);
    return earlier ? toRecord(earlier) : null;
  }

  async byPath(spaceId: string, path: string, tx?: DbExecutor): Promise<NodeRecord | null> {
    const [row] = await (tx ?? this.db).select().from(nodes).where(liveAt(spaceId, path)).limit(1);
    return row ? toRecord(row) : null;
  }

  async listUnder(spaceId: string, prefix: string, options: ListUnderOptions = {}, tx?: DbExecutor): Promise<NodePage> {
    const limit = Math.max(1, options.limit ?? DEFAULT_PAGE);
    const rows = await (tx ?? this.db)
      .select()
      .from(nodes)
      .where(
        and(
          liveUnder(spaceId, prefix, options.recursive),
          // Byte order, the order of the path index, so a page starts where the last one ended.
          options.after === undefined ? undefined : sql`${nodes.path} ~>~ ${options.after}`,
        ),
      )
      .orderBy(sql`${nodes.path} using ~<~`)
      .limit(limit + 1);
    const page = rows.slice(0, limit).map(toRecord);
    return { nodes: page, next: rows.length > limit ? page[page.length - 1].path : null };
  }

  async outlineUnder(spaceId: string, prefix: string, options: Pick<ListUnderOptions, 'recursive'> = {}, tx?: DbExecutor): Promise<NodeOutline[]> {
    const rows = await (tx ?? this.db)
      .select({ path: nodes.path, name: nodes.name, kind: nodes.kind })
      .from(nodes)
      .where(liveUnder(spaceId, prefix, options.recursive));
    return rows.flatMap((row) => (row.path === null ? [] : [{ path: row.path, name: row.name, kind: row.kind }]));
  }

  async listOutsideSpaces(kind: string, tx?: DbExecutor): Promise<NodeRecord[]> {
    const rows = await (tx ?? this.db)
      .select()
      .from(nodes)
      .where(and(eq(nodes.kind, kind), isNull(nodes.spaceId), isNull(nodes.path), isNull(nodes.deletedAt)))
      // Nodes made in one transaction share a time: among them the name decides, so the order is the same at every read.
      .orderBy(nodes.createdAt, nodes.name, nodes.id);
    return rows.map(toRecord);
  }

  async foldersUnder(spaceId: string, prefix: string, tx?: DbExecutor): Promise<string[]> {
    const folder = folderPrefix(prefix);
    const below = folder === '' ? '' : `${likeLiteral(folder)}/`;
    // The first part of what follows the folder, for every path with a part after it.
    const rest = folder === '' ? sql`${nodes.path}` : sql`substr(${nodes.path}, char_length(${folder}::text) + 2)`;
    // Byte order, as the listing of nodes has it.
    const name = sql<string>`split_part(${rest}, '/', 1) collate "C"`;
    const rows = await (tx ?? this.db)
      .selectDistinct({ name })
      .from(nodes)
      .where(and(eq(nodes.spaceId, spaceId), isNull(nodes.deletedAt), like(nodes.path, `${below}%/%`)))
      .orderBy(sql`1`);
    return rows.map((r) => r.name);
  }

  async upsertFile(input: UpsertFileInput, tx?: DbExecutor): Promise<UpsertFileResult> {
    assertNodePath(input.path);
    try {
      return await (tx ?? this.db).transaction(async (t) => {
        // Twice at most: an insert that met another writer's new row finds that row on the second pass.
        for (let pass = 0; pass < 2; pass++) {
          const [live] = await t.select().from(nodes).where(liveAt(input.spaceId, input.path)).for('update').limit(1);
          if (live) return this.changeFile(t, live, input);
          const [made] = await t
            .insert(nodes)
            .values({
              spaceId: input.spaceId,
              path: input.path,
              kind: input.kind,
              name: input.name,
              content: input.content ?? null,
              blobId: input.blobId ?? null,
              mode: input.mode ?? null,
              meta: input.meta ?? {},
              sizeBytes: input.sizeBytes ?? null,
              publicId: input.publicId ?? null,
              storageUrl: input.storageUrl ?? null,
              extractedText: input.extractedText ?? null,
              updatedBy: input.updatedBy ?? null,
            })
            .onConflictDoNothing({ target: [nodes.spaceId, nodes.path], where: sql`deleted_at is null and path is not null` })
            .returning();
          if (made) return { node: toRecord(made), created: true, changed: true, contentChanged: true };
        }
        throw new NodeRefusedError('The file was changed by someone else at the same moment. Try again.', 409, 'node-write-raced');
      });
    } catch (err) {
      throw asRefusal(err);
    }
  }

  private async changeFile(t: DbExecutor, live: Row, input: UpsertFileInput): Promise<UpsertFileResult> {
    // The ids the node had before stay with it, so a link by an earlier id still finds it (D85).
    const publicId = input.publicId ?? null;
    const formerIds = withFormerId(live.meta, live.publicId, publicId);
    const next = {
      kind: input.kind,
      name: input.name,
      content: input.content ?? null,
      blobId: input.blobId ?? null,
      mode: input.mode ?? null,
      meta: formerIds.length > 0 ? { ...(input.meta ?? {}), formerIds } : (input.meta ?? {}),
      sizeBytes: input.sizeBytes ?? null,
      publicId,
      storageUrl: input.storageUrl === undefined ? live.storageUrl : input.storageUrl,
      extractedText: input.extractedText === undefined ? live.extractedText : input.extractedText,
    };
    const contentChanged = next.content !== live.content || next.blobId !== live.blobId;
    const same = (Object.keys(next) as Array<keyof typeof next>).every((k) => isDeepStrictEqual(next[k], live[k]));
    if (same) return { node: toRecord(live), created: false, changed: false, contentChanged: false };
    // A file that only got another name (and the kind that name says) holds what it held: no new version of it.
    const renamed = next.name !== live.name && (Object.keys(next) as Array<keyof typeof next>).every((k) => k === 'name' || k === 'kind' || isDeepStrictEqual(next[k], live[k]));
    const [row] = await t
      .update(nodes)
      .set({ ...next, updatedBy: input.updatedBy ?? null, ...(renamed ? { updatedAt: sql`now()` } : touched()) })
      .where(eq(nodes.id, live.id))
      .returning();
    return { node: toRecord(row), created: false, changed: true, contentChanged };
  }

  async create(input: CreateNodeInput, tx?: DbExecutor): Promise<NodeRecord> {
    try {
      const [row] = await (tx ?? this.db)
        .insert(nodes)
        .values({
          kind: input.kind,
          name: input.name,
          content: input.content ?? null,
          meta: input.meta ?? {},
          publicId: input.publicId ?? null,
          updatedBy: input.updatedBy ?? null,
        })
        .returning();
      return toRecord(row);
    } catch (err) {
      throw asRefusal(err);
    }
  }

  async update(id: string, patch: NodePatch, tx?: DbExecutor): Promise<NodeRecord | null> {
    const set: Partial<typeof nodes.$inferInsert> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.content !== undefined) set.content = patch.content;
    if (patch.meta !== undefined) set.meta = patch.meta;
    if (patch.publicId !== undefined) set.publicId = patch.publicId;
    if (patch.updatedBy !== undefined) set.updatedBy = patch.updatedBy;
    try {
      const [row] = await (tx ?? this.db)
        .update(nodes)
        .set({ ...set, ...touched() })
        .where(and(eq(nodes.id, id), isNull(nodes.deletedAt)))
        .returning();
      return row ? toRecord(row) : null;
    } catch (err) {
      throw asRefusal(err);
    }
  }

  async move(spaceId: string, fromPath: string, toPath: string, tx?: DbExecutor): Promise<number> {
    assertNodePath(fromPath);
    assertNodePath(toPath);
    if (toPath === fromPath) return 0;
    if (toPath.startsWith(`${fromPath}/`)) {
      throw new NodeRefusedError('A folder cannot be moved into itself.', 400, 'node-move-into-itself');
    }
    try {
      // One statement: the file itself, or every node below the folder, each keeping what follows the folder's path.
      const moved = await (tx ?? this.db)
        .update(nodes)
        .set({
          path: sql`case when ${nodes.path} = ${fromPath} then ${toPath}::text else ${toPath}::text || substr(${nodes.path}, char_length(${fromPath}::text) + 1) end`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(nodes.spaceId, spaceId), isNull(nodes.deletedAt), atOrBelow(fromPath)))
        .returning({ id: nodes.id });
      return moved.length;
    } catch (err) {
      throw asRefusal(err);
    }
  }

  async softDelete(id: string, tx?: DbExecutor): Promise<boolean> {
    const removed = await (tx ?? this.db)
      .update(nodes)
      .set({ deletedAt: sql`now()`, ...touched() })
      .where(and(eq(nodes.id, id), isNull(nodes.deletedAt)))
      .returning({ id: nodes.id });
    return removed.length > 0;
  }

  async softDeleteUnder(spaceId: string, prefix: string, tx?: DbExecutor): Promise<number> {
    const folder = folderPrefix(prefix);
    const removed = await (tx ?? this.db)
      .update(nodes)
      .set({ deletedAt: sql`now()`, ...touched() })
      .where(and(eq(nodes.spaceId, spaceId), isNull(nodes.deletedAt), folder === '' ? undefined : atOrBelow(folder)))
      .returning({ id: nodes.id });
    return removed.length;
  }

  async restore(id: string, tx?: DbExecutor): Promise<NodeRecord | null> {
    try {
      const [row] = await (tx ?? this.db)
        .update(nodes)
        .set({ deletedAt: null, ...touched() })
        .where(and(eq(nodes.id, id), isNotNull(nodes.deletedAt)))
        .returning();
      return row ? toRecord(row) : null;
    } catch (err) {
      throw asRefusal(err);
    }
  }

  async purge(id: string, tx?: DbExecutor): Promise<boolean> {
    const gone = await (tx ?? this.db).delete(nodes).where(eq(nodes.id, id)).returning({ id: nodes.id });
    return gone.length > 0;
  }

  async findFilesByName(text: string, limit: number, tx?: DbExecutor, spaceIds?: readonly string[], offset = 0): Promise<NodeRecord[]> {
    if (spaceIds !== undefined && spaceIds.length === 0) return [];
    const rows = await (tx ?? this.db)
      .select()
      .from(nodes)
      .where(
        and(
          isNotNull(nodes.spaceId),
          spaceIds === undefined ? undefined : inArray(nodes.spaceId, [...spaceIds]),
          isNotNull(nodes.path),
          isNull(nodes.deletedAt),
          sql`${nodes.kind} <> 'folder'`,
          sql`${nodes.name} ilike ${`%${likeLiteral(text)}%`}`,
        ),
      )
      .orderBy(sql`char_length(${nodes.name})`, nodes.name, nodes.id)
      .limit(limit)
      .offset(offset);
    return rows.map(toRecord);
  }

  async deletedIn(spaceId: string, tx?: DbExecutor): Promise<NodeRecord[]> {
    const rows = await (tx ?? this.db)
      .select()
      .from(nodes)
      .where(and(eq(nodes.spaceId, spaceId), isNotNull(nodes.deletedAt), isNotNull(nodes.path)))
      .orderBy(sql`${nodes.deletedAt} desc`);
    return rows.map(toRecord);
  }

  async purgeDeletedBefore(date: Date, tx?: DbExecutor): Promise<number> {
    const gone = await (tx ?? this.db)
      .delete(nodes)
      .where(and(isNotNull(nodes.deletedAt), lt(nodes.deletedAt, date)))
      .returning({ id: nodes.id });
    return gone.length;
  }

  async purgeUnder(spaceId: string, tx?: DbExecutor): Promise<number> {
    const gone = await (tx ?? this.db).delete(nodes).where(eq(nodes.spaceId, spaceId)).returning({ id: nodes.id });
    return gone.length;
  }
}

/** The live node at a path of a space. */
function liveAt(spaceId: string, path: string): SQL | undefined {
  return and(eq(nodes.spaceId, spaceId), eq(nodes.path, path), isNull(nodes.deletedAt));
}

/** The live nodes below the folder `prefix` of a space (`''`: the space itself): all of them, or only those directly in it. */
function liveUnder(spaceId: string, prefix: string, recursive = false): SQL | undefined {
  const folder = folderPrefix(prefix);
  const below = folder === '' ? '' : `${likeLiteral(folder)}/`;
  return and(
    eq(nodes.spaceId, spaceId),
    isNull(nodes.deletedAt),
    isNotNull(nodes.path),
    folder === '' ? undefined : like(nodes.path, `${below}%`),
    // Directly in the folder: nothing below it has another slash.
    recursive ? undefined : notLike(nodes.path, `${below}%/%`),
  );
}

/** The node at `path`, and every node below it as a folder. */
function atOrBelow(path: string): SQL | undefined {
  return or(eq(nodes.path, path), like(nodes.path, `${likeLiteral(path)}/%`));
}

/** What every change of a row but a move or a file's new name sets: the next version, and when, by the database's clock. */
function touched(): { version: SQL; updatedAt: SQL } {
  return { version: sql`${nodes.version} + 1`, updatedAt: sql`now()` };
}

/** A unique index's refusal as the refusal a caller can act on; anything else as it came. */
function asRefusal(err: unknown): unknown {
  if (pgErrorCode(err) !== UNIQUE_VIOLATION) return err;
  const constraint = constraintOf(err);
  if (constraint === 'nodes_public_id_unq') {
    return new NodeRefusedError('Another node already has this id.', 409, 'node-public-id-taken');
  }
  if (constraint === 'nodes_space_path_unq') {
    return new NodeRefusedError('Another file already has this path.', 409, 'node-path-taken');
  }
  return err;
}

function constraintOf(err: unknown): string | undefined {
  const read = (e: unknown): unknown => (typeof e === 'object' && e !== null ? (e as { constraint?: unknown }).constraint : undefined);
  const found = read(err) ?? read((err as { cause?: unknown } | null)?.cause);
  return typeof found === 'string' ? found : undefined;
}

function toRecord(row: Row): NodeRecord {
  return {
    id: row.id,
    publicId: row.publicId,
    kind: row.kind,
    name: row.name,
    spaceId: row.spaceId,
    path: row.path,
    content: row.content,
    blobId: row.blobId,
    mode: row.mode,
    storageUrl: row.storageUrl,
    extractedText: row.extractedText,
    meta: row.meta,
    sizeBytes: row.sizeBytes,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    deletedAt: row.deletedAt,
  };
}
