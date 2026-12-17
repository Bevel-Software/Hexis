import { eq, sql } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { deploymentSettings } from '../database/index.js';
import type { INodeStore, INodeVersionStore, NodeRecord } from '../nodes/index.js';
import type { IPrincipalStore } from '../access-index/index.js';
import { firstFreeId, idFromName } from './principal-id.js';
import { PrincipalIndex } from './principal-index.js';
import {
  GROUP_KIND,
  ROLE_KIND,
  type GroupsSource,
  type IRolesGroupsStore,
  type PrincipalKind,
  type RolesGroupsActor,
  type StoredChange,
  type StoredPrincipal,
  type StoredRolesGroups,
} from './roles-groups.contract.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The deployment setting that records where groups come from. */
export const GROUPS_SOURCE_SETTING = 'groupsSource';

/** One writer of roles and groups at a time, on every server-worker, until the transaction ends. */
export async function lockRolesGroups(tx: DbExecutor): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('roles-groups'))`);
}

/**
 * Roles and groups in the database: each is a node of kind `role` or `group`
 * with no space, its content the text of `principal-content.ts`, and a group
 * the directory sync wrote carries `synced` in its metadata. Every save keeps
 * a version of the node. Where groups come from is one row of the deployment
 * settings, written in the same transaction as the nodes it goes with. The
 * same transaction keeps the index of `principal-index.ts` equal to the nodes.
 */
export class DbRolesGroupsStore implements IRolesGroupsStore {
  constructor(
    private readonly db: DbExecutor,
    private readonly nodes: INodeStore,
    private readonly versions: INodeVersionStore,
    principals: IPrincipalStore,
  ) {
    this.index = new PrincipalIndex(principals);
  }

  private readonly index: PrincipalIndex;

  load(): Promise<StoredRolesGroups> {
    return this.read(this.db);
  }

  private async read(on: DbExecutor): Promise<StoredRolesGroups> {
    // One after the other: inside a transaction `on` is one connection, and
    // a connection runs one query at a time.
    const roles = await this.nodes.listOutsideSpaces(ROLE_KIND, on);
    const groups = await this.nodes.listOutsideSpaces(GROUP_KIND, on);
    const [source] = await on
      .select({ value: deploymentSettings.value })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.key, GROUPS_SOURCE_SETTING))
      .limit(1);
    return {
      principals: [...roles.map((node) => stored(node, ROLE_KIND)), ...groups.map((node) => stored(node, GROUP_KIND))],
      groupsSource: source?.value === 'directory' ? 'directory' : 'manual',
    };
  }

  change<T>(
    decide: (stored: StoredRolesGroups) => Promise<{ change: StoredChange; value: T }>,
    by: RolesGroupsActor,
  ): Promise<{ value: T; stored: StoredRolesGroups }> {
    // Who saved is kept as a reference to the account. An actor with no
    // account of that id (a route's stand-in for a caller it could not load)
    // is kept as nobody, so the save itself is never refused over it.
    const actor: RolesGroupsActor = { id: by.id !== null && UUID.test(by.id) ? by.id : null };
    return this.db.transaction(async (tx) => {
      // One change at a time across every server-worker: each reads the set it then writes over.
      await lockRolesGroups(tx);
      const before = await this.read(tx);
      const { change, value } = await decide(before);
      const nodeWas = new Map(before.principals.map((node) => [node.nodeId, node]));
      // What the index has to follow: each name written, and each name a node no longer has.
      const names: Array<{ kind: PrincipalKind; name: string }> = [];
      for (const write of change.writes) {
        const was = write.op === 'create' ? undefined : nodeWas.get(write.nodeId);
        if (was) names.push({ kind: was.kind, name: was.name });
        if (write.op === 'create') names.push({ kind: write.kind, name: write.name });
        else if (write.op === 'update' && was) names.push({ kind: was.kind, name: write.name });
        if (write.op === 'create') {
          const id = await firstFreeId(idFromName(write.name, write.kind), async (candidate) => (await this.nodes.byPublicId(candidate, tx)) !== null);
          const node = await this.nodes.create(
            { kind: write.kind, name: write.name, content: write.content, publicId: id, meta: write.synced ? { synced: true } : {}, updatedBy: actor.id },
            tx,
          );
          await this.keep(node, false, actor, tx);
        } else if (write.op === 'update') {
          const node = await this.nodes.update(write.nodeId, { name: write.name, content: write.content, updatedBy: actor.id }, tx);
          if (!node) throw new Error(`the role or group ${write.nodeId} is gone`);
          await this.keep(node, false, actor, tx);
        } else {
          if (!(await this.nodes.softDelete(write.nodeId, tx))) continue;
          const node = await this.nodes.get(write.nodeId, tx);
          if (node) await this.keep(node, true, actor, tx);
        }
      }
      if (change.groupsSource) await this.recordSource(change.groupsSource, actor, tx);
      const after = await this.read(tx);
      // The principals, in the same transaction as the nodes they stand for.
      // A new source changes which groups count, so every one is gone over.
      if (after.groupsSource !== before.groupsSource) await this.index.rebuild(after, actor.id, tx);
      else if (names.length > 0) await this.index.follow(names, after, actor.id, tx);
      return { value, stored: after };
    });
  }

  /**
   * Make the principals in `principals` and `principal_members` equal to
   * the nodes. Every save keeps them equal already; this ties each
   * principal to its node at start, and repairs rows changed by hand.
   */
  async rebuildIndex(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockRolesGroups(tx);
      await this.index.rebuild(await this.read(tx), null, tx);
    });
  }

  /** Keep what the node is at its version. */
  private keep(node: NodeRecord, deleted: boolean, actor: RolesGroupsActor, tx: DbExecutor): Promise<void> {
    return this.versions.record(
      node.id,
      { version: node.version, name: node.name, content: node.content, meta: node.meta, deleted, savedBy: actor.id },
      tx,
    );
  }

  private async recordSource(source: GroupsSource, actor: RolesGroupsActor, tx: DbExecutor): Promise<void> {
    await tx
      .insert(deploymentSettings)
      .values({ key: GROUPS_SOURCE_SETTING, value: source, encrypted: false, updatedBy: actor.id })
      .onConflictDoUpdate({ target: deploymentSettings.key, set: { value: source, updatedBy: actor.id, updatedAt: sql`now()` } });
  }
}

function stored(node: NodeRecord, kind: PrincipalKind): StoredPrincipal {
  return {
    nodeId: node.id,
    kind,
    // Every role and group is made with an id; one without (made by hand) is addressed by its node's key.
    id: node.publicId ?? node.id,
    name: node.name,
    content: node.content ?? '',
    synced: node.meta.synced === true,
    version: node.version,
  };
}
