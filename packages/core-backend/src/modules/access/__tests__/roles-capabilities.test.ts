import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { AuthUser } from '@bevel-software/platform-shared';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { RolesGroups } from '../../roles-groups/index.js';
import { AccessControlService } from '../access-control.service.js';
import { RolesAdminService } from '../roles-admin.service.js';

/**
 * The App roles service next to a repository whose rule files name the
 * roles: what the roster says about each role, and that turning a role into
 * a group leaves the rules that name it working. The membership edits
 * themselves are in `roles-admin.service.test.ts`.
 */

const KB = 'knowledge-base';
const BRANCH = 'main';
const WS = workspaceIdForBranch(BRANCH);
const ADMIN: AuthUser = { id: 'u-admin', email: 'admin@x.io', name: 'Admin' } as AuthUser;

describe('RolesAdminService — capabilities, and the rules that name a role', () => {
  let root: string;
  let repo: string;
  let rolesGroups: RolesGroups;
  let access: AccessControlService;
  let service: RolesAdminService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-roles-capabilities-'));
    repo = path.join(root, KB);
    await fs.mkdir(path.join(repo, 'Knowledge'), { recursive: true });
    await fs.writeFile(path.join(repo, 'access.md'), '---\nwrite:\n  - Admin\nread:\n  - Product\n---\n');
    await fs.writeFile(path.join(repo, 'Knowledge', 'Plan.md'), '# Plan\n');
    rolesGroups = await rolesGroupsOf({
      roles: { Admin: ['admin@x.io'], 'Plugin Creator': ['jane@x.io', 'group:engineering'], Product: ['felix@x.io', 'sara@x.io'] },
      groups: { Engineering: ['ada@x.io'] },
    });
    const workspace = {
      getWorkspacePath: async () => root,
      getOrCreateForBranch: async () => ({}),
      readFile: async (_id: string, wsRel: string) => fs.readFile(path.join(root, wsRel), 'utf-8'),
    };
    access = new AccessControlService(workspace as never, KB, realDisk(), rolesGroups);
    service = new RolesAdminService(rolesGroups, workspace as never, access, realDisk(), KB, () => BRANCH);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('roster: capability metadata, legacy flag, members and groups apart, and the rules that name each role', async () => {
    const roster = await service.getRoster(ADMIN.email);
    const admin = roster.find((r) => r.canonical === 'admin')!;
    expect(admin.capability).toMatchObject({ groupAssignable: true });
    expect(admin.capability?.description).toContain('configuration');
    expect(admin.referencedBy).toEqual([{ path: 'access.md', verb: 'write' }]);

    const creator = roster.find((r) => r.canonical === 'plugin creator')!;
    expect(creator.members).toEqual(['jane@x.io']); // the group is listed apart
    expect(creator.groups).toEqual(['engineering']);
    expect(creator.capability).toBeNull(); // not a role the deployment defines

    const product = roster.find((r) => r.canonical === 'product')!;
    expect(product.capability).toBeNull(); // a people-set from before roles were capabilities
    expect(product.referencedBy).toEqual([{ path: 'access.md', verb: 'read' }]);
  });

  it('a role turned into a group keeps its grants: the rules name it as before, and no file is touched', async () => {
    const rules = await fs.readFile(path.join(repo, 'access.md'), 'utf-8');
    expect(await access.canRead(WS, 'felix@x.io', 'Knowledge/Plan.md')).toBe(true);

    const roster = await service.convertRoleToGroup(ADMIN, 'product');
    expect(roster.some((r) => r.canonical === 'product')).toBe(false);
    const snapshot = await rolesGroups.current();
    expect(snapshot.groups.find((g) => g.name === 'Product')).toMatchObject({ members: ['felix@x.io', 'sara@x.io'], synced: false });

    // The bare name in the rules now means the group, with the same people in it.
    expect(await fs.readFile(path.join(repo, 'access.md'), 'utf-8')).toBe(rules);
    expect(await access.canRead(WS, 'felix@x.io', 'Knowledge/Plan.md')).toBe(true);
    expect(await access.canRead(WS, 'jane@x.io', 'Knowledge/Plan.md')).toBe(false);
  });
});
