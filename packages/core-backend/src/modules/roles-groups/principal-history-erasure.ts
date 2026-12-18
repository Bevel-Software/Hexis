import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { nodeVersions, nodes, type DbExecutor } from '../database/index.js';
import { lockRolesGroups } from './db-roles-groups.store.js';
import { withoutMember } from './principal-content.js';
import { GROUP_KIND, ROLE_KIND, type PrincipalKind } from './roles-groups.contract.js';

/**
 * The slice of account erasure (an `IErasureParticipant`, see the auth
 * module) for the history of roles and groups: the earlier versions that
 * list the person, and the removed roles and groups that did, are kept
 * without them. The roles and groups as they stand are not changed here.
 * Taking the person out of those is the admin's choice in the same dialog
 * (`UserAccessRemovalService`).
 *
 * Every version is read: the content is encrypted, so SQL cannot look for
 * an address in it.
 */
export function principalHistoryErasure(): { inTransaction(tx: DbExecutor, target: { email: string }): Promise<void> } {
  return {
    async inTransaction(tx, target) {
      // After a save under way, so the version it keeps is seen here too.
      await lockRolesGroups(tx);
      const kinds = inArray(nodes.kind, [ROLE_KIND, GROUP_KIND]);
      for (const { id, kind } of await tx.select({ id: nodes.id, kind: nodes.kind }).from(nodes).where(kinds)) {
        const kept = await tx
          .select({ version: nodeVersions.version, content: nodeVersions.content })
          .from(nodeVersions)
          .where(eq(nodeVersions.nodeId, id));
        for (const { version, content } of kept) {
          const without = withoutMember(kind as PrincipalKind, content, target.email);
          if (without === content) continue;
          await tx
            .update(nodeVersions)
            .set({ content: without })
            .where(and(eq(nodeVersions.nodeId, id), eq(nodeVersions.version, version)));
        }
      }
      const removed = await tx
        .select({ id: nodes.id, kind: nodes.kind, content: nodes.content })
        .from(nodes)
        .where(and(kinds, isNotNull(nodes.deletedAt)));
      for (const { id, kind, content } of removed) {
        const without = withoutMember(kind as PrincipalKind, content, target.email);
        if (without !== content) await tx.update(nodes).set({ content: without }).where(eq(nodes.id, id));
      }
    },
  };
}
