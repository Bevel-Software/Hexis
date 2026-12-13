import { beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser } from '@bevel-software/platform-shared';
import { seededRolesGroups, type RolesGroupsSeed } from '../../../__tests__/roles-groups.js';
import type { MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import type { IBotAddresses } from '../../bots/index.js';
import type { AccessControlService } from '../access-control.service.js';
import type { MemoryAccessRules } from '../../access-index/index.js';
import { accessOverMemory } from '../../../__tests__/real-access.js';
import { RolesAdminError, RolesAdminService } from '../roles-admin.service.js';

/**
 * The App roles service over the deployment's roles and groups (in memory
 * here). Roles are nodes in the database: an edit is one checked change that
 * applies at once and keeps a version. No repository is set up in this suite
 * (`defaultBranchOf` answers nothing), so no rule file names a role and
 * `referencedBy` is empty; the reference scan has its own suite.
 */

const OWNER = 'owner@x.io';
const ADA: AuthUser = { id: 'u-ada', email: 'ada@x.io', name: 'Ada' };
const BOT = 'helper@bots.x.io';
const bots: IBotAddresses = { isBot: (email) => email === BOT, domain: () => 'bots.x.io' };

const SEED: RolesGroupsSeed = {
  roles: { Admin: ['ada@x.io', 'bo@x.io'], Product: ['pat@x.io'], Leads: ['lee@x.io', 'group:engineering'] },
  groups: { Engineering: ['eve@x.io'] },
};

describe('RolesAdminService', () => {
  let rolesGroups: RolesGroups;
  let store: MemoryRolesGroupsStore;
  let access: AccessControlService;
  let rules: MemoryAccessRules;
  let svc: RolesAdminService;

  const build = async (seed: RolesGroupsSeed = SEED, appRoles: { displayName: string; description: string }[] = []) => {
    ({ rolesGroups, store } = await seededRolesGroups(seed));
    ({ access, rules } = accessOverMemory(rolesGroups, { deploymentOwners: [OWNER], bots }));
    svc = new RolesAdminService(rolesGroups, access, rules, [OWNER, ''], appRoles);
  };
  beforeEach(() => build());

  const role = async (canonical: string) => (await svc.getRoster(ADA.email)).find((r) => r.canonical === canonical)!;
  const refusal = async (work: Promise<unknown>): Promise<RolesAdminError> => {
    const err = await work.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RolesAdminError);
    return err as RolesAdminError;
  };

  describe('the roster', () => {
    it('lists every role with its members, the groups it is assigned to, and what kind of role it is', async () => {
      const roster = await svc.getRoster(ADA.email);
      expect(roster.map((r) => r.canonical)).toEqual(['admin', 'product', 'leads', 'create spaces']);
      expect(await role('admin')).toMatchObject({
        displayName: 'Admin',
        members: ['ada@x.io', 'bo@x.io'],
        groups: [],
        isAdmin: true,
        fixedMembers: [OWNER],
        fixedMembersNote: 'Owner; cannot be removed here',
        ruleCount: 0,
      });
      expect((await role('admin')).capability).not.toBeNull();
      // A role the platform does not define is a people-set from before the split.
      expect(await role('leads')).toMatchObject({ members: ['lee@x.io'], groups: ['engineering'], capability: null, fixedMembers: [], fixedMembersNote: null });
    });

    it('lists a role the deployment defines before anyone holds it, core\'s or the app\'s', async () => {
      await build(SEED, [{ displayName: 'Usage Manager', description: 'Sees usage.' }]);
      expect(await role('create spaces')).toMatchObject({ displayName: 'Create Spaces', members: [], groups: [] });
      expect(await role('usage manager')).toMatchObject({ displayName: 'Usage Manager', members: [], capability: { description: 'Sees usage.', groupAssignable: true } });
    });

    it('marks a member that is a bot', async () => {
      await build({ roles: { Admin: ['ada@x.io'], Product: [BOT, 'pat@x.io'] } });
      expect((await role('product')).bots).toEqual([BOT]);
    });

    it('names the admins the access model admits, the owner included', async () => {
      expect((await svc.getAdminEmails()).sort()).toEqual(['ada@x.io', 'bo@x.io', OWNER]);
    });

    it('stops the start for an app role whose name no role can have', () => {
      const make = (displayName: string) => () =>
        new RolesAdminService(rolesGroups, access, rules, [], [{ displayName, description: '' }]);
      expect(make('everyone')).toThrow(/cannot be a role/);
      expect(make('Admin')).toThrow(/already a role/);
      expect(make('  ')).toThrow(/empty name/);
    });
  });

  describe('adding a member', () => {
    it('adds the email, canonical, at once, and keeps a version saved by the admin', async () => {
      const roster = await svc.addMember(ADA, 'product', 'Quinn@X.io');
      expect(roster.find((r) => r.canonical === 'product')!.members).toEqual(['pat@x.io', 'quinn@x.io']);
      expect(await access.holdsCapability('quinn@x.io', 'manage-roles')).toBe(false);
      expect(store.versionsOf('role', 'product').map((v) => v.savedBy)).toEqual([null, ADA.id]);
    });

    it('makes an admin of someone the moment they are added to Admin', async () => {
      expect(await access.isAdmin('new@x.io')).toBe(false);
      await svc.addMember(ADA, 'admin', 'new@x.io');
      expect(await access.isAdmin('new@x.io')).toBe(true);
    });

    it('changes nothing, and saves nothing, for someone who is a member already', async () => {
      await svc.addMember(ADA, 'product', 'PAT@x.io');
      expect((await role('product')).members).toEqual(['pat@x.io']);
      expect(store.versionsOf('role', 'product')).toHaveLength(1);
    });

    it('makes the node of a role the deployment defines with its first member', async () => {
      expect((await rolesGroups.current()).roles.some((r) => r.name === 'Create Spaces')).toBe(false);
      await svc.addMember(ADA, 'create spaces', 'sam@x.io');
      expect((await rolesGroups.current()).roles.find((r) => r.name === 'Create Spaces')).toMatchObject({ id: 'create-spaces', members: ['sam@x.io'] });
      expect(await access.holdsCapability('sam@x.io', 'manage-spaces')).toBe(true);
    });

    it('refuses a role that does not exist, an address that is none, and a group written as a member', async () => {
      expect(await refusal(svc.addMember(ADA, 'ghost', 'sam@x.io'))).toMatchObject({ status: 404 });
      expect((await refusal(svc.addMember(ADA, 'product', 'not-an-email'))).message).toMatch(/not an email address/);
      expect((await refusal(svc.addMember(ADA, 'product', 'group:lee@x.io'))).message).toMatch(/Groups control/);
      expect((await role('product')).members).toEqual(['pat@x.io']);
    });

    it('refuses to add the deployment owner to Admin, and a bot to any role', async () => {
      expect(await refusal(svc.addMember(ADA, 'admin', OWNER.toUpperCase()))).toMatchObject({ status: 422, payload: { kind: 'fixed-deployment-admin' } });
      // The owner is an ordinary member of any other role.
      await svc.addMember(ADA, 'product', OWNER);
      expect(await refusal(svc.addMember(ADA, 'product', BOT))).toMatchObject({ status: 422, payload: { kind: 'bot-cannot-hold-role' } });
    });

    it('runs the write inside what `aroundWrite` does around it, and writes nothing when that refuses', async () => {
      const order: string[] = [];
      await svc.addMember(ADA, 'product', 'quinn@x.io', {
        aroundWrite: async (write) => {
          order.push('before');
          await write();
          order.push(`after:${(await rolesGroups.current()).roles[1].members.length}`);
        },
      });
      expect(order).toEqual(['before', 'after:2']);
      await expect(
        svc.addMember(ADA, 'product', 'rae@x.io', {
          aroundWrite: async () => {
            throw new Error('switched off');
          },
        }),
      ).rejects.toThrow('switched off');
      expect((await role('product')).members).toEqual(['pat@x.io', 'quinn@x.io']);
    });
  });

  describe('removing a member', () => {
    it('removes the email at once', async () => {
      await svc.removeMember(ADA, 'admin', 'BO@x.io', false);
      expect((await role('admin')).members).toEqual(['ada@x.io']);
      expect(await access.isAdmin('bo@x.io')).toBe(false);
    });

    it('refuses to take the last direct member off Admin, whatever groups Admin is assigned to', async () => {
      await svc.removeMember(ADA, 'admin', 'bo@x.io', false);
      await svc.assignGroup(ADA, 'admin', 'Engineering');
      const err = await refusal(svc.removeMember(ADA, 'admin', 'ada@x.io', true));
      expect(err.status).toBe(422);
      expect(err.message).toMatch(/at least one direct email member/);
      expect((await role('admin')).members).toEqual(['ada@x.io']);
    });

    it('asks an admin to confirm before they remove their own Admin membership', async () => {
      expect(await refusal(svc.removeMember(ADA, 'admin', 'ada@x.io', false))).toMatchObject({ status: 409, payload: { kind: 'self-admin-removal' } });
      expect((await role('admin')).members).toContain('ada@x.io');
      await svc.removeMember(ADA, 'admin', 'ada@x.io', true);
      expect((await role('admin')).members).toEqual(['bo@x.io']);
    });

    it('refuses the deployment owner on Admin, and a role that does not exist; someone who is no member is no change', async () => {
      expect(await refusal(svc.removeMember(ADA, 'admin', OWNER, true))).toMatchObject({ payload: { kind: 'fixed-deployment-admin' } });
      expect(await refusal(svc.removeMember(ADA, 'ghost', 'pat@x.io', false))).toMatchObject({ status: 404 });
      await svc.removeMember(ADA, 'product', 'nobody@x.io', false);
      expect(store.versionsOf('role', 'product')).toHaveLength(1);
    });
  });

  describe('assigning a role to a group', () => {
    it('gives the role to everyone in the group, now and later', async () => {
      await svc.assignGroup(ADA, 'admin', 'ENGINEERING');
      expect((await role('admin')).groups).toEqual(['engineering']);
      expect(await access.isAdmin('eve@x.io')).toBe(true);
      await rolesGroups.edit(ADA, (d) => void d.groups[0].members.push('finn@x.io'));
      expect(await access.isAdmin('finn@x.io')).toBe(true);
      // Assigned twice is assigned once.
      await svc.assignGroup(ADA, 'admin', 'Engineering');
      expect((await role('admin')).groups).toEqual(['engineering']);
    });

    it('refuses a group that does not exist, and a role that does not', async () => {
      expect(await refusal(svc.assignGroup(ADA, 'product', 'Ghosts'))).toMatchObject({ status: 404, payload: { kind: 'unknown-group', group: 'Ghosts' } });
      expect(await refusal(svc.assignGroup(ADA, 'ghost', 'Engineering'))).toMatchObject({ status: 404 });
    });

    it('counts only the groups of the active source: a manual group is unknown once groups come from the directory', async () => {
      await rolesGroups.edit(ADA, (d) => void (d.groupsSource = 'directory'));
      expect(await refusal(svc.assignGroup(ADA, 'product', 'Engineering'))).toMatchObject({ payload: { kind: 'unknown-group' } });
    });

    it('unassigns a group, and takes the role from those who held it through the group', async () => {
      await svc.unassignGroup(ADA, 'leads', 'Engineering');
      expect((await role('leads')).groups).toEqual([]);
      expect((await rolesGroups.current()).roles[2]).toMatchObject({ members: ['lee@x.io'], groups: [] });
      expect(await refusal(svc.unassignGroup(ADA, 'ghost', 'Engineering'))).toMatchObject({ status: 404 });
    });
  });

  describe('converting a people-set role to a group', () => {
    it('removes the role and makes a manual group of the same name and members, in one change', async () => {
      const roster = await svc.convertRoleToGroup(ADA, 'product');
      expect(roster.some((r) => r.canonical === 'product')).toBe(false);
      const snapshot = await rolesGroups.current();
      expect(snapshot.groups.find((g) => g.name === 'Product')).toMatchObject({ members: ['pat@x.io'], synced: false });
      // The role's last version is its removal.
      expect(store.versionsOf('role', 'product').at(-1)).toMatchObject({ deleted: true, savedBy: ADA.id });
    });

    it('refuses a capability role, a role assigned to groups, a name a group has, and any role while groups come from the directory', async () => {
      expect((await refusal(svc.convertRoleToGroup(ADA, 'admin'))).message).toMatch(/capability role/);
      expect((await refusal(svc.convertRoleToGroup(ADA, 'leads'))).message).toMatch(/assigned to groups/);
      await rolesGroups.edit(ADA, (d) => void d.groups.push({ name: 'product', members: [], synced: false }));
      expect((await refusal(svc.convertRoleToGroup(ADA, 'product'))).message).toMatch(/already exists/);
      await rolesGroups.edit(ADA, (d) => void (d.groupsSource = 'directory'));
      expect(await refusal(svc.convertRoleToGroup(ADA, 'product'))).toMatchObject({ status: 409, payload: { kind: 'idp-mode' } });
      expect((await rolesGroups.current()).roles.map((r) => r.name)).toEqual(['Admin', 'Product', 'Leads']);
    });
  });
});
