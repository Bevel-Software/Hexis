import { and, asc, eq } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { edges } from '../database/index.js';
import type { EdgeRecord, IEdgeStore } from './nodes.contract.js';

/** The typed links between nodes, in the `edges` table. */
export class DbEdgeStore implements IEdgeStore {
  constructor(private readonly db: DbExecutor) {}

  async link(fromNode: string, toNode: string, kind: string, tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db)
      .insert(edges)
      .values({ fromNode, toNode, kind })
      .onConflictDoNothing({ target: [edges.fromNode, edges.toNode, edges.kind] });
  }

  async unlink(fromNode: string, toNode: string, kind: string, tx?: DbExecutor): Promise<boolean> {
    const removed = await (tx ?? this.db)
      .delete(edges)
      .where(and(eq(edges.fromNode, fromNode), eq(edges.toNode, toNode), eq(edges.kind, kind)))
      .returning({ id: edges.id });
    return removed.length > 0;
  }

  async outgoing(nodeId: string, kind?: string): Promise<EdgeRecord[]> {
    return this.db
      .select()
      .from(edges)
      .where(and(eq(edges.fromNode, nodeId), kind === undefined ? undefined : eq(edges.kind, kind)))
      .orderBy(asc(edges.createdAt), asc(edges.id));
  }

  async incoming(nodeId: string, kind?: string): Promise<EdgeRecord[]> {
    return this.db
      .select()
      .from(edges)
      .where(and(eq(edges.toNode, nodeId), kind === undefined ? undefined : eq(edges.kind, kind)))
      .orderBy(asc(edges.createdAt), asc(edges.id));
  }
}
