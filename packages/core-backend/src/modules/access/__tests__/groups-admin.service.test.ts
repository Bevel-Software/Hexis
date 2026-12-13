import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthUser } from '@bevel-software/platform-shared';
import { realDisk } from '../../../__tests__/real-disk.js';
import { seededRolesGroups, type RolesGroupsSeed } from '../../../__tests__/roles-groups.js';
import type { MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { AccessControlService } from '../access-control.service.js';
import { GroupsAdminError, GroupsAdminService } from '../groups-admin.service.js';

/**
 * The Groups service over the deployment's roles and groups (in memory here)
 * and a repository on disk, which a rename rewrites the rule files of.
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
  let access: AccessControlService;
  let service: GroupsAdminService;
  let commits: string[];
  let failCommit: boolean;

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
    const versionControl = {
      commitChanges: async (_ws: string, _actor: AuthUser, summary: string) => {
        if (failCommit) throw new Error('the commit failed');
        commits.push(summary);
      },
    };
    access = new AccessControlService(workspace as never, KB, realDisk(), rolesGroups);
    service = new GroupsAdminService(rolesGroups, workspace as never, versionControl as never, access, realDisk(), KB, () => BRANCH);
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-groups-admin-'));
    repo = path.join(root, KB);
    commits = [];
    failCommit = false;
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
        referencedBy: [{ path: 'Knowledge/Sales/access.md', verb: 'read' }],
        bareNameResolvesToRole: [],
        assignedToRoles: ['leads'],
      });
      // A bare name is the group's while no role has it.
      expect((await group('design'))!.referencedBy).toEqual([{ path: 'Knowledge/Sales/access.md', verb: 'read' }]);
      expect(await service.getMode()).toBe('manual');
      expect(await service.listActiveGroupNames()).toEqual(['GTM Team', 'Design']);
      expect(await service.listManualGroupNames()).toEqual(['GTM Team', 'Design']);
    });

    it('says which rules spell a group bare while a role has the name: they grant the role', async () => {
      await build({ roles: { Admin: ['ada@x.io'], Sales: [] }, groups: {}, syncedGroups: { Sales: ['sy@x.io'] } });
      await write('Knowledge/access.md', '---\n---\nread:\n  - Sales\n  - group/Sales\n');
      const sales = (await service.getRoster(ADMIN.email)).groups[0];
      expect(sales.bareNameResolvesToRole).toEqual([{ path: 'Knowledge/access.md', verb: 'read' }]);
      expect(sales.referencedBy).toEqual([{ path: 'Knowledge/access.md', verb: 'read' }]);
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

    it('deletes a group and takes it off every role, and leaves the rules that name it', async () => {
      await write('Knowledge/access.md', '---\n---\nread:\n  - group/GTM Team\n');
      await service.deleteGroup(ADMIN, 'gtm team');
      const snapshot = await rolesGroups.current();
      expect(snapshot.groups.map((g) => g.name)).toEqual(['Design']);
      expect(snapshot.roles.find((r) => r.name === 'Leads')).toMatchObject({ members: ['lee@x.io'], groups: [] });
      expect(await read('Knowledge/access.md')).toContain('group/GTM Team');
      expect(commits).toEqual([]);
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

    it('rewrites every rule that names the group in one commit, then renames it and the role assignments', async () => {
      await service.renameGroup(ADMIN, 'gtm team', 'Go To Market');
      expect(commits).toEqual(['Rename group gtm team → Go To Market']);
      expect(await read('Knowledge/access.md')).toBe('---\n---\nread:\n  - group/Go To Market\n  - group/Go To Market\nwrite:\n  - Leads\n');
      expect(await read('Knowledge/Note.md')).toBe('---\nread:\n  - group/Go To Market\n---\n# Note\n');
      const snapshot = await rolesGroups.current();
      // The node keeps its id: the group's address does not move with its name.
      expect(snapshot.groups[0]).toMatchObject({ id: 'gtm-team', name: 'Go To Market', members: ['gil@x.io', 'tam@x.io'] });
      expect(snapshot.roles.find((r) => r.name === 'Leads')!.groups).toEqual(['go to market']);
      expect(await access.canRead(WS, 'gil@x.io', 'Knowledge/Note.md')).toBe(true);
    });

    it('changes only the spelling, and no file, when the canonical name stays', async () => {
      await service.renameGroup(ADMIN, 'gtm team', 'Gtm  Team');
      expect(commits).toEqual([]);
      expect((await rolesGroups.current()).groups[0].name).toBe('Gtm  Team');
    });

    it('refuses, before any file is touched, a name that is taken or that no group may have', async () => {
      expect((await refusal(service.renameGroup(ADMIN, 'gtm team', 'Design'))).message).toMatch(/already exists/);
      expect((await refusal(service.renameGroup(ADMIN, 'gtm team', 'Sales'))).message).toMatch(/is a role name/);
      expect((await refusal(service.renameGroup(ADMIN, 'gtm team', 'group/x'))).message).toMatch(/reserved/);
      expect(await refusal(service.renameGroup(ADMIN, 'ghosts', 'Spirits'))).toMatchObject({ status: 404 });
      expect(commits).toEqual([]);
      expect(await read('Knowledge/access.md')).toContain('group/GTM Team');
    });

    it('leaves the files and the group as they were when the commit fails', async () => {
      failCommit = true;
      await expect(service.renameGroup(ADMIN, 'gtm team', 'Go To Market')).rejects.toThrow();
      expect(await read('Knowledge/access.md')).toContain('group/GTM Team');
      expect(await read('Knowledge/Note.md')).toContain('group/gtm team');
      expect((await rolesGroups.current()).groups[0].name).toBe('GTM Team');
    });

    it('is finished by running it again when the commit landed and the rename of the group did not', async () => {
      // The state a failure between the two leaves: the rules name the new group, the group has its old name.
      await write('Knowledge/access.md', '---\n---\nwrite:\n  - group/Go To Market\n');
      await write('Knowledge/Note.md', '# Note\n');
      // Until then the rules name a group that is not there, and grant nothing.
      expect(await access.canWrite(WS, 'gil@x.io', 'Knowledge/Page.md')).toBe(false);
      await service.renameGroup(ADMIN, 'gtm team', 'Go To Market');
      expect(commits).toEqual([]);
      expect((await rolesGroups.current()).groups[0].name).toBe('Go To Market');
      expect(await access.canWrite(WS, 'gil@x.io', 'Knowledge/Page.md')).toBe(true);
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
