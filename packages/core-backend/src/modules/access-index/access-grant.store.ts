import { eq, inArray } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { accessGrants } from '../database/index.js';
import type { AccessGrant, AccessGrantRecord, AccessVerb, IAccessGrantStore } from './access-index.contract.js';

/** The rules of the access index, in the `access_grants` table. */
export class DbAccessGrantStore implements IAccessGrantStore {
  constructor(private readonly db: DbExecutor) {}

  async replaceForSource(sourceNodeId: string, grants: readonly AccessGrant[], tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db).transaction(async (t) => {
      await t.delete(accessGrants).where(eq(accessGrants.sourceNodeId, sourceNodeId));
      if (grants.length === 0) return;
      await t
        .insert(accessGrants)
        .values(
          grants.map((grant) => ({
            nodeId: grant.nodeId,
            principalId: grant.principalId,
            verb: grant.verb,
            deny: grant.deny ?? false,
            sourceNodeId,
          })),
        )
        // The same rule stated twice, in this file or in another, is one row.
        .onConflictDoNothing({ target: [accessGrants.nodeId, accessGrants.principalId, accessGrants.verb, accessGrants.deny] });
    });
  }

  async forNodes(nodeIds: readonly string[]): Promise<AccessGrantRecord[]> {
    if (nodeIds.length === 0) return [];
    const rows = await this.db.select().from(accessGrants).where(inArray(accessGrants.nodeId, [...nodeIds]));
    return rows.map(toRecord);
  }

  async forPrincipal(principalId: string): Promise<AccessGrantRecord[]> {
    const rows = await this.db.select().from(accessGrants).where(eq(accessGrants.principalId, principalId));
    return rows.map(toRecord);
  }
}

function toRecord(row: typeof accessGrants.$inferSelect): AccessGrantRecord {
  return {
    id: row.id,
    nodeId: row.nodeId,
    principalId: row.principalId,
    // `verb` is `text` with a CHECK, which is what makes this cast honest.
    verb: row.verb as AccessVerb,
    deny: row.deny,
    sourceNodeId: row.sourceNodeId,
  };
}
