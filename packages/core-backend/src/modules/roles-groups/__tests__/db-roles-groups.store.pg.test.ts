import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { nodes as nodesTable, users } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbPrincipalStore } from '../../access-index/index.js';
import { CORE_SETTINGS } from '../../settings/deployment-settings.service.js';
import { DbRolesGroupsStore, GROUPS_SOURCE_SETTING, RolesGroups, RolesGroupsRefusedError } from '../index.js';

/**
 * Roles and groups in the database: nodes of kind `role` and `group`, their
 * versions, and the recorded groups source. Runs where `TEST_DATABASE_URL`
 * names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('DbRolesGroupsStore', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let rolesGroups: RolesGroups;
  let userId: string;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('roles_groups'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    rolesGroups = new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db)));
    const [user] = await db.insert(users).values({ email: 'ada@x.io', emailBidx: 'ada@x.io', name: 'Ada' }).returning();
    userId = user.id;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('a deployment with nothing saved has no roles, no groups, and manual groups', async () => {
    expect(await rolesGroups.current()).toMatchObject({ roles: [], groups: [], groupsSource: 'manual' });
  });

  it('saves each role and group as a node with no space, addressed by an id made from its name', async () => {
    await rolesGroups.edit({ id: userId }, (draft) => {
      draft.roles.push({ name: 'Admin', members: ['ada@x.io'], groups: [] });
      draft.roles.push({ name: 'Usage Manager', members: [], groups: ['engineering'] });
      draft.groups.push({ name: 'Engineering', members: ['cy@x.io'], synced: false });
    });
    const snapshot = await new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db))).current();
    expect(snapshot.roles).toEqual([
      { id: 'admin', name: 'Admin', members: ['ada@x.io'], groups: [] },
      { id: 'usage-manager', name: 'Usage Manager', members: [], groups: ['engineering'] },
    ]);
    expect(snapshot.groups).toEqual([{ id: 'engineering', name: 'Engineering', members: ['cy@x.io'], synced: false }]);

    const node = await nodes.byPublicId('usage-manager');
    expect(node).toMatchObject({ kind: 'role', name: 'Usage Manager', spaceId: null, path: null, version: 1, updatedBy: userId });
    expect(node!.content).toBe('name: Usage Manager\nmembers:\n  - group:engineering\n');
  });

  it('keeps a version of a node at every save, with who saved it', async () => {
    await rolesGroups.edit({ id: userId }, (draft) => void draft.groups[0].members.push('dee@x.io'));
    await rolesGroups.edit({ id: 'not-an-account' }, (draft) => void draft.groups[0].members.push('eve@x.io'));
    const node = (await nodes.byPublicId('engineering'))!;
    expect(node.version).toBe(3);
    const kept = await versions.list(node.id);
    expect(kept.map((v) => [v.version, v.savedBy, v.deleted])).toEqual([
      [3, null, false],
      [2, userId, false],
      [1, userId, false],
    ]);
    expect((await versions.get(node.id, 2))!.content).toBe('name: Engineering\nmembers:\n  - cy@x.io\n  - dee@x.io\n');
  });

  it('numbers an id another node already has', async () => {
    await nodes.create({ kind: 'note', name: 'Taken', publicId: 'sales' });
    await rolesGroups.edit({ id: userId }, (draft) => void draft.groups.push({ name: 'Sales', members: [], synced: false }));
    expect((await rolesGroups.current()).groups.map((g) => g.id)).toEqual(['engineering', 'sales-2']);
  });

  it('marks a group the directory wrote, records the groups source, and removes a group by keeping its row', async () => {
    await rolesGroups.edit({ id: userId }, (draft) => {
      draft.groups = draft.groups.filter((g) => g.name !== 'Sales');
      draft.groups.push({ name: 'Engineering', members: ['synced@x.io'], synced: true });
      draft.groupsSource = 'directory';
    });
    const snapshot = await new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db))).current();
    expect(snapshot.groupsSource).toBe('directory');
    expect(snapshot.groups.map((g) => [g.id, g.synced])).toEqual([
      ['engineering', false],
      ['engineering-2', true],
    ]);
    expect((await nodes.byPublicId('engineering-2'))!.meta).toEqual({ synced: true });
    // The removed group is no longer live; its row and its versions are still there.
    expect(await nodes.byPublicId('sales-2')).toBeNull();
    const [removed] = await db.select().from(nodesTable).where(eq(nodesTable.publicId, 'sales-2'));
    expect(removed.deletedAt).not.toBeNull();
    expect((await versions.list(removed.id)).map((v) => v.deleted)).toEqual([true, false]);
    // The setting is one this build declares, so the settings service does not prune it.
    expect(CORE_SETTINGS.some((def) => def.key === GROUPS_SOURCE_SETTING && def.internal === true)).toBe(true);
  });

  it('writes nothing when the set is refused', async () => {
    const before = await rolesGroups.current();
    await expect(
      rolesGroups.edit({ id: userId }, (draft) => {
        draft.groups.push({ name: 'New', members: [], synced: false });
        draft.roles[0].members = [];
      }),
    ).rejects.toBeInstanceOf(RolesGroupsRefusedError);
    expect(await new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db))).current()).toEqual(before);
  });

  it('runs two edits one after the other, so neither writes over the other', async () => {
    await Promise.all(
      ['one@x.io', 'two@x.io', 'three@x.io'].map((email) =>
        new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db))).edit({ id: userId }, (draft) => void draft.roles[0].members.push(email)),
      ),
    );
    const admin = (await new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db))).current()).roles[0];
    expect([...admin.members].sort()).toEqual(['ada@x.io', 'one@x.io', 'three@x.io', 'two@x.io']);
  });
});
