import { eq, inArray, or } from 'drizzle-orm';
import type { IPrincipalStore } from '../access-index/index.js';
import { accessChanges, nodes, type DbExecutor } from '../database/index.js';
import type { ISpaceStore } from './spaces.contract.js';

export interface PersonalSpaceErasureDeps {
  spaces: Pick<ISpaceStore, 'list' | 'softDelete' | 'purge'>;
  principals: Pick<IPrincipalStore, 'dropUnusedPeople'>;
  /** The spaces are gone, for good: every server-worker forgets them and their rules. */
  gone: (spaceIds: readonly string[]) => Promise<void>;
}

/**
 * The slice of account erasure (an `IErasureParticipant`, see the auth
 * module) for a person's personal spaces. They are the person's, shared with
 * others or not, so nothing in them is kept: the files with their earlier versions,
 * the ones in the bin, and the record of their access rules, which names the
 * space after its person. A space made while the erasure runs is not seen
 * here: the deletion of the account then fails on it, nothing is changed, and
 * the erasure is asked for again.
 */
export function personalSpaceErasure(deps: PersonalSpaceErasureDeps): {
  inTransaction(tx: DbExecutor, target: { userId: string }): Promise<() => Promise<void>>;
} {
  return {
    async inTransaction(tx, target) {
      const own = (await deps.spaces.list({ includeDeleted: true })).filter((space) => space.kind === 'personal' && space.ownerUserId === target.userId);
      for (const space of own) {
        const inside = tx.select({ id: nodes.id }).from(nodes).where(or(eq(nodes.spaceId, space.id), eq(nodes.id, space.id)));
        await tx.delete(accessChanges).where(inArray(accessChanges.nodeId, inside));
        if (!space.deletedAt) await deps.spaces.softDelete(space.id, tx);
        await deps.spaces.purge(space.id, tx);
      }
      // The rules that made them its owner went with the spaces: an address no rule or group names is kept nowhere.
      await deps.principals.dropUnusedPeople(tx);
      return async () => {
        if (own.length > 0) await deps.gone(own.map((space) => space.id));
      };
    },
  };
}
