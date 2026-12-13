import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { rolesGroupsOf, type RolesGroupsSeed } from '../../../__tests__/roles-groups.js';
import { RolesGroupsRefusedError, type RolesGroups } from '../../roles-groups/index.js';
import { AccessControlService } from '../access-control.service.js';

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';

async function mkTmpRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'bevel-groups-'));
}

async function seedWorkspace(root: string, workspaceId: string) {
  const workspaceDir = path.join(root, workspaceId);
  const repo = path.join(workspaceDir, KB_DIR);
  await fs.mkdir(repo, { recursive: true });
  return { workspaceDir, repo };
}

async function writeFile(repo: string, rel: string, contents: string): Promise<void> {
  const abs = path.join(repo, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, contents);
}

function stubWorkspaceService(workspaceId: string, workspaceDir: string): WorkspaceService {
  return {
    getWorkspacePath: async (id: string) => {
      if (id !== workspaceId) throw new Error(`unexpected workspace ${id}`);
      return workspaceDir;
    },
    ensureRemotesFetched: async () => undefined,
  } as unknown as WorkspaceService;
}

const ADMIN_ONLY = { Admin: ['admin@x.io'] };
const WITH_ENGINEERING_ROLE = { Admin: ['admin@x.io'], Engineering: ['lead@x.io'] };
const GROUPS = { Engineering: ['ada@x.io', 'bo@x.io'], Sales: [] };

/**
 * Groups as access principals. The roles and groups are the deployment's
 * (in memory here); the rules that name them are files of a repository.
 */
describe('groups as access principals', () => {
  let root: string;
  let rolesGroups: RolesGroups;
  const workspaceId = 'ws-groups-1';

  beforeEach(async () => {
    root = await mkTmpRoot();
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function makeService(seed: RolesGroupsSeed, files: Record<string, string>) {
    const { workspaceDir, repo } = await seedWorkspace(root, workspaceId);
    for (const [rel, contents] of Object.entries(files)) {
      await writeFile(repo, rel, contents);
    }
    rolesGroups = await rolesGroupsOf(seed);
    return new AccessControlService(stubWorkspaceService(workspaceId, workspaceDir), KB_DIR, new NodeFs(), rolesGroups);
  }

  it('manual groups: a group grants access when named in access.md', async () => {
    const svc = await makeService(
      { roles: ADMIN_ONLY, groups: GROUPS },
      { 'access.md': '---\nwrite:\n  - Admin\nread:\n  - Engineering\n---\n' },
    );
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'bo@x.io', 'Knowledge/Doc.md')).toBe(true);
    // Not in the group, not otherwise granted → default-deny.
    expect(await svc.canRead(workspaceId, 'mallory@x.io', 'Knowledge/Doc.md')).toBe(false);
    // Group grant confers read only — not write.
    expect(await svc.canWrite(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('a change to a group applies to the next check, with nothing to invalidate', async () => {
    const svc = await makeService({ roles: ADMIN_ONLY, groups: GROUPS }, { 'access.md': '---\nread:\n  - Engineering\n---\n' });
    expect(await svc.canRead(workspaceId, 'cy@x.io', 'Knowledge/Doc.md')).toBe(false);
    await rolesGroups.edit({ id: null }, (draft) => {
      const engineering = draft.groups.find((g) => g.name === 'Engineering')!;
      engineering.members = ['cy@x.io'];
    });
    expect(await svc.canRead(workspaceId, 'cy@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('a group cannot be saved with a name that is not safe, or a member that is no address', async () => {
    await makeService({ roles: ADMIN_ONLY, groups: GROUPS }, {});
    const before = await rolesGroups.current();
    for (const group of [
      { name: 'Bad<Name>', members: ['a@x.io'] },
      { name: '-lead', members: ['a@x.io'] },
      { name: '', members: ['a@x.io'] },
      // `group:lee@x.io` has the shape of an address, and is the token a role uses to name a group.
      { name: 'Team', members: ['group:lee@x.io', 'real@x.io'] },
    ]) {
      await expect(rolesGroups.edit({ id: null }, (draft) => void draft.groups.push({ ...group, synced: false })), group.name).rejects.toBeInstanceOf(
        RolesGroupsRefusedError,
      );
    }
    expect(await rolesGroups.current()).toEqual(before);
  });

  it('a group reference with no group behind it grants nothing', async () => {
    const svc = await makeService({ roles: ADMIN_ONLY }, { 'access.md': '---\nread:\n  - Engineering\n---\n' });
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('directory groups: the groups the directory wrote count, and the manual ones do not', async () => {
    const svc = await makeService(
      // A manual group still names ada; the directory has a different team.
      { roles: ADMIN_ONLY, groups: GROUPS, syncedGroups: { Platform: ['zoe@x.io'] } },
      { 'access.md': '---\nread:\n  - Engineering\n  - Platform\n---\n' },
    );
    // The synced group resolves…
    expect(await svc.canRead(workspaceId, 'zoe@x.io', 'Knowledge/Doc.md')).toBe(true);
    // …the manual group does NOT (its name is now unknown → dropped).
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('the source decides, not which groups exist: synced groups do not count while groups are manual', async () => {
    const svc = await makeService(
      { roles: ADMIN_ONLY, groups: GROUPS, syncedGroups: { Platform: ['zoe@x.io'] }, groupsSource: 'manual' },
      { 'access.md': '---\nread:\n  - Engineering\n  - Platform\n---\n' },
    );
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'zoe@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('a bare name shared by a group and a role resolves to the ROLE (grant side)', async () => {
    const svc = await makeService(
      // The group "Engineering" collides with the ROLE Engineering.
      { roles: WITH_ENGINEERING_ROLE, groups: GROUPS },
      { 'access.md': '---\nread:\n  - Engineering\n---\n' },
    );
    // Role-first precedence: the role's member reads; the group's members do
    // not resolve through the bare token (group/Engineering is the group).
    expect(await svc.canRead(workspaceId, 'lead@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
    // The display surface resolves the bare token to the role too — and says
    // WHAT it is, so the dialog badges the row "Role", not "Group".
    const readers = await svc.eligibleReaders(workspaceId, 'Knowledge/Doc.md');
    expect(readers.roles).toContain('Engineering');
    expect(readers.principals).toContainEqual({ name: 'Engineering', kind: 'role' });
    expect(readers.principals).not.toContainEqual({ name: 'Engineering', kind: 'group' });
  });

  it('a bare name with no role of that name still resolves to the group (existing files keep working)', async () => {
    const svc = await makeService({ roles: ADMIN_ONLY, groups: GROUPS }, { 'access.md': '---\nread:\n  - Engineering\n---\n' });
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(true);
    const readers = await svc.eligibleReaders(workspaceId, 'Knowledge/Doc.md');
    expect(readers.principals).toContainEqual({ name: 'Engineering', kind: 'group' });
  });

  it('group/<Name> always means the group, role/<Name> always the role', async () => {
    const svc = await makeService(
      { roles: WITH_ENGINEERING_ROLE, groups: GROUPS },
      { 'access.md': '---\nread:\n  - everyone\n  - deny group/Engineering\nwrite:\n  - role/Engineering\nowner:\n  - group/Sales\n---\n' },
    );
    // The explicit group deny bites the GROUP's members, not the role's.
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
    expect(await svc.canRead(workspaceId, 'lead@x.io', 'Knowledge/Doc.md')).toBe(true);
    // The explicit role token grants the ROLE write.
    expect(await svc.canWrite(workspaceId, 'lead@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canWrite(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
    const writers = await svc.eligibleWriters(workspaceId, 'Knowledge/Doc.md');
    expect(writers.principals).toContainEqual({ name: 'Engineering', kind: 'role' });
    // An unshared group name spelled group/ is the group too.
    const owners = await svc.eligibleOwners(workspaceId, 'Knowledge/Doc.md');
    expect(owners.principals).toContainEqual({ name: 'Sales', kind: 'group' });
  });

  it('a bare-name DENY resolves to the role when one exists, never the same-named group', async () => {
    const svc = await makeService(
      { roles: WITH_ENGINEERING_ROLE, groups: GROUPS },
      { 'access.md': '---\nread:\n  - everyone\n  - deny Engineering\n---\n' },
    );
    expect(await svc.canRead(workspaceId, 'lead@x.io', 'Knowledge/Doc.md')).toBe(false);
    // ada is in the Engineering GROUP only; a bare denial means the role.
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(true);
  });

  it('a group/<Name> naming no group grants nobody', async () => {
    const svc = await makeService(
      { roles: { Admin: ['admin@x.io'], Reviewer: ['rev@x.io'] }, groups: GROUPS },
      { 'access.md': '---\nread:\n  - group/Reviewer\n---\n' },
    );
    // A role of that name exists, but group/ never reaches a role.
    expect(await svc.canRead(workspaceId, 'rev@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('role/Admin resolves to the ROLE even when a synced group is named Admin', async () => {
    const svc = await makeService(
      { roles: ADMIN_ONLY, syncedGroups: { Admin: ['attacker@evil.io'] } },
      { 'access.md': '---\nwrite:\n  - role/Admin\nread:\n  - Admin\n---\n' },
    );
    // The explicit token is the role — the shadowing group gets nothing here.
    expect(await svc.canWrite(workspaceId, 'admin@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canWrite(workspaceId, 'attacker@evil.io', 'Knowledge/Doc.md')).toBe(false);
    // The BARE token is the role too (role-first): the group's member gets nothing.
    expect(await svc.canRead(workspaceId, 'attacker@evil.io', 'Knowledge/Doc.md')).toBe(false);
    expect(await svc.canRead(workspaceId, 'admin@x.io', 'Knowledge/Doc.md')).toBe(true);
    // Being an admin never leaks to the group: it is keyed on the role.
    expect(await svc.isAdmin('attacker@evil.io')).toBe(false);
    expect(await svc.isAdmin('admin@x.io')).toBe(true);
    expect(await svc.canWrite(workspaceId, 'admin@x.io', 'access.md')).toBe(true);
    expect(await svc.canWrite(workspaceId, 'attacker@evil.io', 'access.md')).toBe(false);
  });

  it('assigning a role to a group (`group:` ref) expands through membership', async () => {
    const svc = await makeService(
      { roles: { Admin: ['admin@x.io'], 'Plugin Creator': ['jane@x.io', 'group:Engineering'] }, groups: GROUPS },
      { 'access.md': '---\nwrite:\n  - Plugin Creator\n---\n' },
    );
    // Individual assignee and every group member hold the role's grants.
    expect(await svc.canWrite(workspaceId, 'jane@x.io', 'Tools/plugin.tool')).toBe(true);
    expect(await svc.canWrite(workspaceId, 'ada@x.io', 'Tools/plugin.tool')).toBe(true);
    expect(await svc.canWrite(workspaceId, 'bo@x.io', 'Tools/plugin.tool')).toBe(true);
    // Group membership confers the ROLE's grants, not admin status.
    expect(await svc.isAdmin('ada@x.io')).toBe(false);
  });

  it('a role group-ref to an unknown group contributes nothing', async () => {
    const svc = await makeService(
      { roles: { Admin: ['admin@x.io'], Reviewer: ['rev@x.io', 'group:Ghosts'] }, groups: GROUPS },
      { 'access.md': '---\nread:\n  - Reviewer\n---\n' },
    );
    expect(await svc.canRead(workspaceId, 'rev@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
  });

  it('Admin can be assigned to a group, and its members are admins', async () => {
    const svc = await makeService(
      { roles: { Admin: ['admin@x.io', 'group:Platform Admins'] }, groups: { 'Platform Admins': ['ops@x.io'] } },
      { 'access.md': '---\nwrite:\n  - role/Admin\n---\n' },
    );
    // Group members expand into the Admin ROLE — capability included.
    expect(await svc.canWrite(workspaceId, 'ops@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.isAdmin('ops@x.io')).toBe(true);
    expect(await svc.isAdmin('admin@x.io')).toBe(true);
    expect((await svc.adminEmails()).sort()).toEqual(['admin@x.io', 'ops@x.io']);
  });

  it('an Admin role held by a group ONLY cannot be saved (kept invariant)', async () => {
    await makeService({ roles: { Admin: ['admin@x.io', 'group:Platform Admins'] }, groups: { 'Platform Admins': ['ops@x.io'] } }, {});
    const err = await rolesGroups
      .edit({ id: null }, (draft) => void (draft.roles[0].members = []))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(RolesGroupsRefusedError);
    expect((err as RolesGroupsRefusedError).problems.join(' ')).toMatch(/direct email|email address/i);
    expect((await rolesGroups.current()).roles[0].members).toEqual(['admin@x.io']);
  });

  it('a check at a commit uses the groups as they are today, with the rules of that commit', async () => {
    const svc = await makeService(
      { roles: ADMIN_ONLY, groups: { Engineering: ['ada@x.io'] } },
      { 'access.md': '---\nread:\n  - Engineering\nwrite:\n  - Engineering\n---\n' },
    );
    const repo = path.join(root, workspaceId, KB_DIR);
    const git = (...args: string[]) => execFileAsync('git', ['-C', repo, ...args]);
    await git('init', '-b', 'main');
    await git('config', 'user.email', 'test@x.io');
    await git('config', 'user.name', 'Test');
    await git('add', '-A');
    await git('commit', '-m', 'seed');

    // The WORKING TREE then drops the grant: the rules come from the commit, not the tree.
    await fs.writeFile(path.join(repo, 'access.md'), '---\n---\n');
    expect(await svc.canWriteAtRef(workspaceId, 'main', 'ada@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canWriteAtRef(workspaceId, 'main', 'zoe@x.io', 'Knowledge/Doc.md')).toBe(false);

    // The group changes: the same commit now answers with today's members.
    await rolesGroups.edit({ id: null }, (draft) => void (draft.groups[0].members = ['zoe@x.io']));
    expect(await svc.canWriteAtRef(workspaceId, 'main', 'ada@x.io', 'Knowledge/Doc.md')).toBe(false);
    expect(await svc.canWriteAtRef(workspaceId, 'main', 'zoe@x.io', 'Knowledge/Doc.md')).toBe(true);
  });

  it('eligible holders keep BOTH kinds when a group and a role share a name', async () => {
    // A group named Engineering shares the role Engineering's name. When a
    // file grants BOTH — group/… (the group's) and the bare or role/… token
    // (the role's) — the eligible list must carry two entries, one per kind:
    // collapsing them hides one of the live grants entirely.
    const svc = await makeService(
      { roles: WITH_ENGINEERING_ROLE, groups: GROUPS },
      { 'access.md': '---\nread:\n  - group/Engineering\n  - Engineering\n---\n' },
    );
    const readers = await svc.eligibleReaders(workspaceId, 'Knowledge/Doc.md');
    expect(readers.principals).toContainEqual({ name: 'Engineering', kind: 'group' });
    expect(readers.principals).toContainEqual({ name: 'Engineering', kind: 'role' });
    // The legacy name-only list stays de-duplicated.
    expect(readers.roles.filter((r) => r === 'Engineering')).toHaveLength(1);
    // Both principals' members resolve.
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Knowledge/Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'lead@x.io', 'Knowledge/Doc.md')).toBe(true);
  });

  it('a file named like the old synced groups file is an ordinary file: the rules decide who writes it', async () => {
    const svc = await makeService({ roles: ADMIN_ONLY }, { 'access.md': '---\nwrite:\n  - Admin\n---\n' });
    expect(await svc.canWrite(workspaceId, 'directory-sync@bevel.local', 'synced-groups.yaml')).toBe(false);
    expect(await svc.canWrite(workspaceId, 'admin@x.io', 'synced-groups.yaml')).toBe(true);
  });

  it('a denial of a role given to a group removes its contribution for the whole group; a direct grant to a person is unaffected', async () => {
    const svc = await makeService(
      // Spelled differently from the group's own name: matched case- and whitespace-insensitively.
      { roles: { Admin: ['admin@x.io', 'group:engineering'] }, groups: GROUPS },
      { 'access.md': '---\nread:\n  - Admin\n---\n', 'Sub/access.md': '---\nread:\n  - deny Admin\n  - Bo <bo@x.io>\n---\n' },
    );
    // Group members and direct emails hold the role alike.
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Doc.md')).toBe(true);
    expect(await svc.canRead(workspaceId, 'admin@x.io', 'Doc.md')).toBe(true);
    // The role denial reaches everyone who held the role, group members included…
    expect(await svc.canRead(workspaceId, 'ada@x.io', 'Sub/Doc.md')).toBe(false);
    expect(await svc.canRead(workspaceId, 'admin@x.io', 'Sub/Doc.md')).toBe(false);
    // …but not a person granted by name.
    expect(await svc.canRead(workspaceId, 'bo@x.io', 'Sub/Doc.md')).toBe(true);
  });
});
