import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser } from '@bevel-software/platform-shared';
import { FixtureAccessControlService } from '../../../__tests__/real-access.js';
import { seededRolesGroups, type RolesGroupsSeed } from '../../../__tests__/roles-groups.js';
import type { MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { GroupsAdminError, GroupsAdminService } from '../groups-admin.service.js';

/**
 * The Groups service over the deployment's roles and groups and the access
 * rules (both in memory here). The rules are stated as the files of a
 * fixture repository and brought in once.
 */

const KB = 'knowledge-base';
const BRANCH = 'main';
const WS = workspaceIdForBranch(BRANCH);
const ADMIN: AuthUser = { id: 'u-ada', email: 'ada@x.io', name: 'Ada' };

const SEED: RolesGroupsSeed = {
  roles: { Admin: ['ada@x.io'], Leads: ['lee@x.io', 'group:gtm team'], Sales: [] },
  groups: { 'GTM Team': ['gil@x.io', 'tam@x.io'], Design: [] },
};

describe('GroupsAdminService', () => {
  let root: string;
  let repo: string;
  let rolesGroups: RolesGroups;
  let store: MemoryRolesGroupsStore;
  let access: FixtureAccessControlService;
  let service: GroupsAdminService;

  const write = async (rel: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
    await fs.writeFile(path.join(repo, rel), text);
  };
  const read = (rel: string) => fs.readFile(path.join(repo, rel), 'utf-8');

  const build = async (seed: RolesGroupsSeed = SEED) => {
    ({ rolesGroups, store } = await seededRolesGroups(seed));
    const workspace = {
      getWorkspacePath: async () => root,
      getOrCreateForBranch: async () => ({}),
      readFile: async (_id: string, wsRel: string) => fs.readFile(path.join(root, wsRel), 'utf-8'),
      writeFile: async (_id: string, wsRel: string, content: string) => fs.writeFile(path.join(root, wsRel), content),
      deleteFile: async (_id: string, wsRel: string) => fs.rm(path.join(root, wsRel)),
    };
    // The rules are read from the fixture's files at the first question, so a case writes its files first.
    access = new FixtureAccessControlService(workspace as never, KB, undefined, { rolesGroups });
    access.readsRolesFrom(WS);
    service = new GroupsAdminService(rolesGroups, access, access.fixture.live);
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-groups-admin-'));
    repo = path.join(root, KB);
    await write('access.md', '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n');
    await build();
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const refusal = async (work: Promise<unknown>): Promise<GroupsAdminError> => {
    const err = await work.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GroupsAdminError);
    return err as GroupsAdminError;
  };
  const group = async (canonical: string) => (await service.getRoster(ADMIN.email)).groups.find((g) => g.canonical === canonical);

  describe('the roster', () => {
    it('lists the manual groups with their members, the rules that name them and the roles assigned to them', async () => {
      await write('Knowledge/Sales/access.md', '---\n---\nread:\n  - group/GTM Team\n  - Design\n  - Sales\n');
      const roster = await service.getRoster(ADMIN.email);
      expect(roster.mode).toBe('manual');
      expect(roster.groups.map((g) => g.canonical)).toEqual(['gtm team', 'design']);
      expect(await group('gtm team')).toMatchObject({
        displayName: 'GTM Team',
        members: ['gil@x.io', 'tam@x.io'],
        ruleCount: 1,
        assignedToRoles: ['leads'],
      });
      // A bare name is the group's while no role has it.
      expect((await group('design'))!.ruleCount).toBe(1);
      expect(await service.getMode()).toBe('manual');
      expect(await service.listActiveGroupNames()).toEqual(['GTM Team', 'Design']);
      expect(await service.listManualGroupNames()).toEqual(['GTM Team', 'Design']);
    });

    it('counts for a group the rules that name the group: a bare name a role has is the role\'s', async () => {
      await build({ roles: { Admin: ['ada@x.io'], Sales: [] }, groups: {}, syncedGroups: { Sales: ['sy@x.io'] } });
      await write('Knowledge/access.md', '---\n---\nread:\n  - Sales\n  - group/Sales\n');
      const sales = (await service.getRoster(ADMIN.email)).groups[0];
      expect(sales.ruleCount).toBe(1);
      expect(await access.canRead(WS, 'sy@x.io', 'Knowledge/Page.md')).toBe(true);
    });

    it('lists the directory\'s groups, sorted, and not the manual ones, once groups come from the directory', async () => {
      await build({ roles: { Admin: ['ada@x.io'] }, groups: { Old: ['o@x.io'] }, syncedGroups: { Platform: ['zed@x.io', 'amy@x.io'] } });
      const roster = await service.getRoster(ADMIN.email);
      expect(roster.mode).toBe('idp');
      expect(roster.groups.map((g) => [g.displayName, g.members])).toEqual([['Platform', ['amy@x.io', 'zed@x.io']]]);
      expect(await service.listActiveGroupNames()).toEqual(['Platform']);
      expect(await service.listManualGroupNames()).toEqual(['Old']);
    });
  });

  describe('making and changing a manual group', () => {
    it('creates a group, at once, addressed by an id made from its name', async () => {
      await service.createGroup(ADMIN, '  Field Ops ');
      expect((await rolesGroups.current()).groups.at(-1)).toEqual({ id: 'field-ops', name: 'Field Ops', members: [], synced: false });
      expect(store.versionsOf('group', 'field-ops').map((v) => v.savedBy)).toEqual([ADMIN.id]);
    });

    it('refuses a name a group already has, a role\'s name, and a name no group may have', async () => {
      expect((await refusal(service.createGroup(ADMIN, 'gtm  team'))).message).toMatch(/already exists/);
      expect((await refusal(service.createGroup(ADMIN, 'Sales'))).message).toMatch(/is a role name/);
      expect((await refusal(service.createGroup(ADMIN, 'role/x'))).message).toMatch(/reserved 'role\/' prefix/);
      expect((await refusal(service.createGroup(ADMIN, 'Everyone'))).message).toMatch(/reserved name/);
      expect((await refusal(service.createGroup(ADMIN, 'a: b'))).message).toMatch(/contains ':'/);
    });

    it('adds and removes members, and gives a member what the group is granted at once', async () => {
      await write('Team/access.md', '---\n---\nwrite:\n  - group/Design\n');
      expect(await access.canWrite(WS, 'dee@x.io', 'Team/Page.md')).toBe(false);
      await service.addMember(ADMIN, 'design', 'Dee@X.io');
      expect((await group('design'))!.members).toEqual(['dee@x.io']);
      expect(await access.canWrite(WS, 'dee@x.io', 'Team/Page.md')).toBe(true);
      await service.removeMember(ADMIN, 'design', 'dee@x.io');
      expect(await access.canWrite(WS, 'dee@x.io', 'Team/Page.md')).toBe(false);
      expect((await refusal(service.addMember(ADMIN, 'design', 'group:gtm team'))).message).toMatch(/groups cannot contain other groups/);
      expect((await refusal(service.addMember(ADMIN, 'design', 'nobody'))).message).toMatch(/not an email address/);
      expect(await refusal(service.addMember(ADMIN, 'ghosts', 'dee@x.io'))).toMatchObject({ status: 404 });
    });

    it('deletes a group and takes it off every role, and its members lose what its rules gave', async () => {
      await write('Knowledge/access.md', '---\n---\nread:\n  - deny everyone\n  - group/GTM Team\n');
      expect(await access.canRead(WS, 'gil@x.io', 'Knowledge/Page.md')).toBe(true);
      await service.deleteGroup(ADMIN, 'gtm team');
      const snapshot = await rolesGroups.current();
      expect(snapshot.groups.map((g) => g.name)).toEqual(['Design']);
      expect(snapshot.roles.find((r) => r.name === 'Leads')).toMatchObject({ members: ['lee@x.io'], groups: [] });
      expect(await access.canRead(WS, 'gil@x.io', 'Knowledge/Page.md')).toBe(false);
      expect(await refusal(service.deleteGroup(ADMIN, 'gtm team'))).toMatchObject({ status: 404 });
    });

    it('refuses every change while groups come from the directory', async () => {
      await rolesGroups.edit(ADMIN, (d) => void (d.groupsSource = 'directory'));
      for (const work of [
        service.createGroup(ADMIN, 'New'),
        service.addMember(ADMIN, 'design', 'dee@x.io'),
        service.removeMember(ADMIN, 'gtm team', 'gil@x.io'),
        service.deleteGroup(ADMIN, 'design'),
        service.renameGroup(ADMIN, 'design', 'Studio'),
      ]) {
        expect(await refusal(work)).toMatchObject({ status: 409, payload: { kind: 'idp-mode' } });
      }
    });
  });

  describe('renaming a group', () => {
    beforeEach(async () => {
      await write('Knowledge/access.md', '---\n---\nread:\n  - group/GTM Team\n  - gtm team\nwrite:\n  - Leads\n');
      await write('Knowledge/Note.md', '---\nread:\n  - group/gtm team\n---\n# Note\n');
    });

    it('renames the group and the role assignments, and its rules stay with it', async () => {
      expect(await access.canRead(WS, 'gil@x.io', 'Knowledge/Note.md')).toBe(true);
      const before = (await group('gtm team'))!.ruleCount;
      expect(before).toBeGreaterThan(0);
      await service.renameGroup(ADMIN, 'gtm team', 'Go To Market');
      expect((await group('go to market'))!.ruleCount).toBe(before);
      expect((await access.fixture.live.ruleCounts()).filter((c) => c.kind === 'group').map((c) => c.name)).toEqual(['Go To Market']);
      const snapshot = await rolesGroups.current();
      // The node keeps its id: the group's address does not move with its name.
      expect(snapshot.groups[0]).toMatchObject({ id: 'gtm-team', name: 'Go To Market', members: ['gil@x.io', 'tam@x.io'] });
      expect(snapshot.roles.find((r) => r.name === 'Leads')!.groups).toEqual(['go to market']);
      expect(await access.canRead(WS, 'gil@x.io', 'Knowledge/Note.md')).toBe(true);
    });

    it('changes only the spelling when the canonical name stays', async () => {
      await service.renameGroup(ADMIN, 'gtm team', 'Gtm  Team');
      expect((await rolesGroups.current()).groups[0].name).toBe('Gtm  Team');
      expect(await access.canRead(WS, 'gil@x.io', 'Knowledge/Note.md')).toBe(true);
    });

    it('refuses a name that is taken or that no group may have', async () => {
      expect((await refusal(service.renameGroup(ADMIN, 'gtm team', 'Design'))).message).toMatch(/already exists/);
      expect((await refusal(service.renameGroup(ADMIN, 'gtm team', 'Sales'))).message).toMatch(/is a role name/);
      expect((await refusal(service.renameGroup(ADMIN, 'gtm team', 'group/x'))).message).toMatch(/reserved/);
      expect(await refusal(service.renameGroup(ADMIN, 'ghosts', 'Spirits'))).toMatchObject({ status: 404 });
      expect((await rolesGroups.current()).groups[0].name).toBe('GTM Team');
    });
  });

  describe('switching to directory groups', () => {
    it('records that groups come from the directory and removes the manual groups, keeping their versions', async () => {
      expect(await service.switchToDirectoryGroups(ADMIN)).toBe(true);
      const snapshot = await rolesGroups.current();
      expect(snapshot.groupsSource).toBe('directory');
      expect(snapshot.groups).toEqual([]);
      expect(await service.getMode()).toBe('idp');
      expect(store.versionsOf('group', 'gtm-team').at(-1)).toMatchObject({ deleted: true, savedBy: ADMIN.id });
      // Again: nothing left to remove.
      expect(await service.switchToDirectoryGroups(ADMIN)).toBe(false);
    });
  });
});
