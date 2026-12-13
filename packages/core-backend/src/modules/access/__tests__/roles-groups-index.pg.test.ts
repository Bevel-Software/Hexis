import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '@bevel-software/platform-shared';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { DbPrincipalStore } from '../../access-index/index.js';
import type { Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbRolesGroupsStore, RolesGroups, RolesGroupsRefusedError } from '../../roles-groups/index.js';
import { RolesGroupsImportStep } from '../../workspace/startup/steps/roles-groups-import.step.js';
import { AccessControlService } from '../access-control.service.js';
import { GroupsAdminService } from '../groups-admin.service.js';
import { RolesAdminService } from '../roles-admin.service.js';
import { SyncedGroupsWriter, type SyncedGroupRecord } from '../synced-groups-writer.js';
import { UserAccessRemovalService } from '../user-access-removal.service.js';

/**
 * The index of roles and groups in `principals` and `principal_members`,
 * after each way a role or a group is saved: the start-up step, the Roles
 * and Groups services, a rename, a delete, the erasure of a person and the
 * directory sync. The tests run in order, each on what the one before left.
 * Runs where `TEST_DATABASE_URL` names a server.
 */
const KB = 'knowledge-base';
const BRANCH = 'main';
const ADMIN: AuthUser = { id: 'u-ada', email: 'ada@x.io', name: 'Ada' };

describe.skipIf(!PG_ADMIN_URL)('the index of roles and groups', () => {
  let db: Database;
  let close: () => Promise<void>;
  let root: string;
  let principals: DbPrincipalStore;
  let store: DbRolesGroupsStore;
  let rolesGroups: RolesGroups;
  let rolesAdmin: RolesAdminService;
  let groupsAdmin: GroupsAdminService;
  let removal: UserAccessRemovalService;

  /** The whole index: each role and group with who is in it, and every person it holds. */
  const index = async (): Promise<Record<string, string[]>> => {
    const out: Record<string, string[]> = {};
    for (const kind of ['role', 'group'] as const) {
      for (const row of await principals.ofKind(kind)) {
        const members = await principals.membersOf(row.id);
        out[`${kind}/${row.name}`] = members.map((m) => (m.kind === 'person' ? m.email! : `${m.kind}/${m.name}`)).sort();
      }
    }
    out.people = (await principals.ofKind('person')).map((p) => p.email!).sort();
    return out;
  };
  /** Every row of the two tables, for a comparison that misses nothing. */
  const rows = async (): Promise<unknown> => ({
    principals: (await db.execute(sql`select id, kind, name, email_bidx from principals order by id`)).rows,
    members: (await db.execute(sql`select group_id, member_id from principal_members order by group_id, member_id`)).rows,
  });

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('roles_groups_index'));
    principals = new DbPrincipalStore(db);
    store = new DbRolesGroupsStore(db, new DbNodeStore(db), new DbNodeVersionStore(db), principals);
    rolesGroups = new RolesGroups(store);

    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-roles-groups-index-'));
    const repo = path.join(root, KB);
    await fs.mkdir(path.join(repo, 'Knowledge'), { recursive: true });
    await fs.writeFile(path.join(repo, 'access.md'), '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n');
    await fs.writeFile(path.join(repo, 'Knowledge', 'access.md'), '---\n---\nread:\n  - group/GTM Team\n');
    // What a release before this one kept in the repository.
    await fs.writeFile(path.join(repo, 'roles.yaml'), 'roles:\n  Admin:\n    - ada@x.io\n  Leads:\n    - lee@x.io\n    - group:GTM Team\n');
    await fs.writeFile(path.join(repo, 'groups.yaml'), 'groups:\n  GTM Team:\n    - gil@x.io\n    - Lee@x.io\n  Design: []\n');

    const workspace = {
      getWorkspacePath: async () => root,
      getOrCreateForBranch: async () => ({}),
      readFile: async (_id: string, wsRel: string) => fs.readFile(path.join(root, wsRel), 'utf-8'),
      writeFile: async (_id: string, wsRel: string, content: string) => fs.writeFile(path.join(root, wsRel), content),
      deleteFile: async (_id: string, wsRel: string) => fs.rm(path.join(root, wsRel)),
    };
    const versionControl = { commitChanges: async () => ({}) };
    const access = new AccessControlService(workspace as never, KB, realDisk(), rolesGroups);
    rolesAdmin = new RolesAdminService(rolesGroups, workspace as never, access, realDisk(), KB, () => BRANCH);
    groupsAdmin = new GroupsAdminService(rolesGroups, workspace as never, versionControl as never, access, realDisk(), KB, () => BRANCH);
    removal = new UserAccessRemovalService(rolesGroups, workspace as never, versionControl as never, access, realDisk(), KB, () => BRANCH, undefined, []);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  it('is empty before anything is saved', async () => {
    expect(await index()).toEqual({ people: [] });
  });

  it('is written by the start-up step that brings a deployment over: each role and group, each member, and the group a role is assigned to', async () => {
    const repo = path.join(root, KB);
    const branch = { name: BRANCH, isProtected: true, repoDir: async () => repo, write() {}, move() {}, remove() {}, note() {} };
    await new RolesGroupsImportStep({ readTextFile: (p) => fs.readFile(p, 'utf-8') }, rolesGroups, []).run({
      templateDir: '',
      defaultBranch: async () => branch,
      protectedBranches: async () => [branch],
      allBranches: async () => [branch],
    });
    expect(await index()).toEqual({
      'role/Admin': ['ada@x.io'],
      'role/Leads': ['group/GTM Team', 'lee@x.io'],
      'group/GTM Team': ['gil@x.io', 'lee@x.io'],
      'group/Design': [],
      // Lee is in a role and in a group, and is one person.
      people: ['ada@x.io', 'gil@x.io', 'lee@x.io'],
    });
    // A person's address is sealed, as everywhere in this table.
    const [raw] = (await db.execute(sql`select bool_or(position('@x.io' in email) > 0) as plain from principals where kind = 'person'`)).rows;
    expect(raw).toEqual({ plain: false });
  });

  it('follows a member added to and taken out of a role, and a person nobody names any more is gone', async () => {
    await rolesAdmin.addMember(ADMIN, 'leads', 'Mo@x.io');
    expect((await index())['role/Leads']).toEqual(['group/GTM Team', 'lee@x.io', 'mo@x.io']);
    expect((await index()).people).toContain('mo@x.io');
    await rolesAdmin.removeMember(ADMIN, 'leads', 'mo@x.io');
    expect((await index())['role/Leads']).toEqual(['group/GTM Team', 'lee@x.io']);
    expect((await index()).people).toEqual(['ada@x.io', 'gil@x.io', 'lee@x.io']);
  });

  it('follows a new group, its members, and a role assigned to it and taken from it', async () => {
    await groupsAdmin.createGroup(ADMIN, 'Field');
    await groupsAdmin.addMember(ADMIN, 'field', 'fay@x.io');
    await rolesAdmin.assignGroup(ADMIN, 'leads', 'Field');
    expect(await index()).toMatchObject({
      'group/Field': ['fay@x.io'],
      'role/Leads': ['group/Field', 'group/GTM Team', 'lee@x.io'],
    });
    await rolesAdmin.unassignGroup(ADMIN, 'leads', 'field');
    await groupsAdmin.removeMember(ADMIN, 'field', 'fay@x.io');
    expect(await index()).toMatchObject({ 'group/Field': [], 'role/Leads': ['group/GTM Team', 'lee@x.io'] });
    expect((await index()).people).not.toContain('fay@x.io');
  });

  it('a renamed group is in the index under its new name only, still in the role it is assigned to', async () => {
    await groupsAdmin.renameGroup(ADMIN, 'gtm team', 'Go To Market');
    const now = await index();
    expect(now['group/GTM Team']).toBeUndefined();
    expect(now['group/Go To Market']).toEqual(['gil@x.io', 'lee@x.io']);
    expect(now['role/Leads']).toEqual(['group/Go To Market', 'lee@x.io']);
    expect(Object.keys(now).sort()).toEqual(['group/Design', 'group/Field', 'group/Go To Market', 'people', 'role/Admin', 'role/Leads']);
  });

  it('a role made, renamed and removed leaves no row behind', async () => {
    await rolesGroups.edit(ADMIN, (draft) => void draft.roles.push({ name: 'Reviewer', members: ['rae@x.io'], groups: ['field'] }));
    expect((await index())['role/Reviewer']).toEqual(['group/Field', 'rae@x.io']);
    await rolesGroups.edit(ADMIN, (draft) => void (draft.roles.find((r) => r.name === 'Reviewer')!.name = 'Checker'));
    let now = await index();
    expect(now['role/Reviewer']).toBeUndefined();
    expect(now['role/Checker']).toEqual(['group/Field', 'rae@x.io']);
    await rolesGroups.edit(ADMIN, (draft) => void (draft.roles = draft.roles.filter((r) => r.name !== 'Checker')));
    now = await index();
    expect(now['role/Checker']).toBeUndefined();
    expect(now.people).toEqual(['ada@x.io', 'gil@x.io', 'lee@x.io']);
  });

  it('a removed group is gone from the index, and from the role that was assigned to it', async () => {
    await rolesAdmin.assignGroup(ADMIN, 'leads', 'Field');
    await groupsAdmin.deleteGroup(ADMIN, 'field');
    await groupsAdmin.deleteGroup(ADMIN, 'design');
    expect(await index()).toEqual({
      'role/Admin': ['ada@x.io'],
      'role/Leads': ['group/Go To Market', 'lee@x.io'],
      'group/Go To Market': ['gil@x.io', 'lee@x.io'],
      people: ['ada@x.io', 'gil@x.io', 'lee@x.io'],
    });
  });

  it('writes nothing when the save is refused', async () => {
    const before = await rows();
    await expect(
      rolesGroups.edit(ADMIN, (draft) => {
        draft.groups.push({ name: 'Never', members: ['nell@x.io'], synced: false });
        draft.roles.find((r) => r.name === 'Admin')!.members = [];
      }),
    ).rejects.toBeInstanceOf(RolesGroupsRefusedError);
    expect(await rows()).toEqual(before);
  });

  it('is made again from the nodes alone, to the same rows', async () => {
    const before = await index();
    // An index changed by hand: a membership lost, a group gone, a role and a person that no node names.
    await db.execute(sql`delete from principal_members where group_id = (select id from principals where kind = 'role' and name = 'Leads')`);
    await db.execute(sql`delete from principals where kind = 'group' and name = 'Go To Market'`);
    await principals.ensure({ kind: 'role', name: 'Ghost' });
    await principals.setMembers((await principals.find({ kind: 'role', name: 'Ghost' }))!.id, [(await principals.ensure({ kind: 'person', email: 'ghost@x.io' })).id]);
    expect(await index()).not.toEqual(before);

    await store.rebuildIndex();
    expect(await index()).toEqual(before);
    // Made again a second time, nothing moves: not one row.
    const settled = await rows();
    await store.rebuildIndex();
    expect(await rows()).toEqual(settled);
  });

  it('the erasure of a person takes them out of every role and group, and out of the index', async () => {
    const result = await removal.remove(ADMIN, 'Lee@x.io', 'erased-1');
    expect(result.removedFrom).toEqual(['Nodes/role/leads', 'Nodes/group/gtm-team']);
    expect(result.stillNamedIn).toEqual([]);
    expect(await index()).toEqual({
      'role/Admin': ['ada@x.io'],
      'role/Leads': ['group/Go To Market'],
      'group/Go To Market': ['gil@x.io'],
      people: ['ada@x.io', 'gil@x.io'],
    });
    expect(await principals.find({ kind: 'person', email: 'lee@x.io' })).toBeNull();
  });

  it('follows the directory sync: the groups that count are the directory\'s, and the manual ones leave the index', async () => {
    let directory: SyncedGroupRecord[] = [
      { externalId: 'g1', displayName: 'Engineering', members: [{ email: 'eve@x.io', active: true }, { email: 'gil@x.io', active: true }] },
      { externalId: 'g2', displayName: 'Go To Market', members: [{ email: 'sy@x.io', active: true }] },
    ];
    const writer = new SyncedGroupsWriter({ source: { listGroups: async () => directory }, rolesGroups, bot: { id: 'bot-1' }, debounceMs: 5, log: () => {} });
    try {
      expect(await writer.writeNow()).toMatchObject({ changed: true, groupCount: 2 });
      expect((await rolesGroups.current()).groupsSource).toBe('directory');
      // The manual "Go To Market" is still a node; the one in the index is the directory's.
      expect(await index()).toEqual({
        'role/Admin': ['ada@x.io'],
        'role/Leads': ['group/Go To Market'],
        'group/Engineering': ['eve@x.io', 'gil@x.io'],
        'group/Go To Market': ['sy@x.io'],
        people: ['ada@x.io', 'eve@x.io', 'gil@x.io', 'sy@x.io'],
      });

      // The directory drops a group and changes the members of another.
      directory = [{ externalId: 'g1', displayName: 'Engineering', members: [{ email: 'eve@x.io', active: true }] }];
      expect(await writer.writeNow()).toMatchObject({ changed: true, groupCount: 1 });
      expect(await index()).toEqual({
        'role/Admin': ['ada@x.io'],
        'role/Leads': [],
        'group/Engineering': ['eve@x.io'],
        people: ['ada@x.io', 'eve@x.io'],
      });
      const settled = await rows();
      await store.rebuildIndex();
      expect(await rows()).toEqual(settled);
    } finally {
      writer.dispose();
    }
  });
});
