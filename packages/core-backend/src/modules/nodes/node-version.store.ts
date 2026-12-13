import { and, desc, eq, lt } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { nodeVersions } from '../database/index.js';
import type { INodeVersionStore, NodeVersionRecord, NodeVersionSnapshot, NodeVersionSummary } from './nodes.contract.js';

/** The earlier versions of nodes, in the `node_versions` table. */
export class DbNodeVersionStore implements INodeVersionStore {
  constructor(private readonly db: DbExecutor) {}

  async record(nodeId: string, snapshot: NodeVersionSnapshot, tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db)
      .insert(nodeVersions)
      .values({
        nodeId,
        version: snapshot.version,
        name: snapshot.name,
        content: snapshot.content ?? null,
        meta: snapshot.meta ?? {},
        deleted: snapshot.deleted ?? false,
        savedBy: snapshot.savedBy ?? null,
      })
      .onConflictDoNothing({ target: [nodeVersions.nodeId, nodeVersions.version] });
  }

  async list(nodeId: string): Promise<NodeVersionSummary[]> {
    return this.db
      .select({
        nodeId: nodeVersions.nodeId,
        version: nodeVersions.version,
        name: nodeVersions.name,
        deleted: nodeVersions.deleted,
        savedBy: nodeVersions.savedBy,
        savedAt: nodeVersions.savedAt,
      })
      .from(nodeVersions)
      .where(eq(nodeVersions.nodeId, nodeId))
      .orderBy(desc(nodeVersions.version));
  }

  async get(nodeId: string, version: number): Promise<NodeVersionRecord | null> {
    const [row] = await this.db
      .select()
      .from(nodeVersions)
      .where(and(eq(nodeVersions.nodeId, nodeId), eq(nodeVersions.version, version)))
      .limit(1);
    return row ?? null;
  }

  async pruneOlderThan(date: Date, tx?: DbExecutor): Promise<number> {
    const removed = await (tx ?? this.db)
      .delete(nodeVersions)
      .where(lt(nodeVersions.savedAt, date))
      .returning({ version: nodeVersions.version });
    return removed.length;
  }
}
