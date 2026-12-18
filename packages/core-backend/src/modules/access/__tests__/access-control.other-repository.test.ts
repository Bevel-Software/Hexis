import { describe, it, expect, beforeEach } from 'vitest';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import type { RolesGroups } from '../../roles-groups/index.js';
import { MemoryAccessRules } from '../../access-index/index.js';
import type { SpaceView } from '../../spaces/index.js';
import { AccessControlService } from '../access-control.service.js';
import { importAccessRules } from '../access-import.js';
import { branchRefFor, repositoryKeyOfWorkspaceId, workspaceIdForBranch } from '../../../shared/workspace-id.js';

/**
 * Roles and groups are the deployment's.
 *
 * Who holds which role and who is in which group is one answer, kept in the
 * database: the same for every repository, for a default branch and for a
 * draft. Each space says, with its own rules, what those roles and groups
 * may do in it. A file named `roles.yaml` or `groups.yaml` is an ordinary
 * file wherever it sits: nothing reads it.
 */

const ADMIN = 'razvan@bevel.software';
const ENGINEER = 'ali@bevel.software';
const WRITER = 'writer@bevel.software';
const INTRUDER = 'intruder@bevel.software';
const BY = { id: null };

const HOME = workspaceIdForBranch('main');
const DRAFT = workspaceIdForBranch('ali/draft');
const DOCS = workspaceIdForBranch(branchRefFor('docs', 'main'));

const spaceOf = (id: string, workspaceId: string): SpaceView =>
  ({ id, app: 'knowledge', name: id, kind: 'space', repositoryKey: repositoryKeyOfWorkspaceId(workspaceId), folder: '', formerNames: [] }) as SpaceView;

const SPACES = [spaceOf('home', HOME), spaceOf('docs', DOCS)];
const rulesFile = (body: string) => `---\n---\n${body}`;

describe('roles and groups are the same on every repository and branch', () => {
  let rolesGroups: RolesGroups;
  let rules: MemoryAccessRules;
  const service = (owners: readonly string[] = []) =>
    new AccessControlService({ rules, principals: rolesGroups, spaces: () => SPACES, deploymentOwners: owners });

  beforeEach(async () => {
    rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN], Engineer: [ENGINEER] }, groups: { Writers: [WRITER] } });
    rules = new MemoryAccessRules(rolesGroups);
    const files: Record<string, Record<string, string>> = {
      home: {
        'access.md': rulesFile('read:\n  - everyone\nwrite:\n  - Admin\n'),
        'README.md': '# Home\n',
        // Files of the old names, naming someone who holds nothing.
        'roles.yaml': `roles:\n  Admin:\n    - ${INTRUDER}\n  Engineer:\n    - ${INTRUDER}\n`,
        'groups.yaml': `groups:\n  Writers:\n    - ${INTRUDER}\n`,
      },
      docs: {
        'access.md': rulesFile('read:\n  - Engineer\nwrite:\n  - group/Writers\n'),
        'Guide.md': '# Guide\n',
        'roles.yaml': `roles:\n  Admin:\n    - ${INTRUDER}\n`,
        'synced-groups.yaml': `groups:\n  Writers:\n    - ${INTRUDER}\n`,
      },
    };
    for (const [spaceId, tree] of Object.entries(files)) {
      rules.addSpace(spaceId, spaceId);
      for (const file of Object.keys(tree)) rules.putNode(spaceId, file, 'file');
      await importAccessRules(rules, await rolesGroups.current(), {
        spaceId,
        files: Object.entries(tree).map(([path, text]) => ({ path, text })),
      });
    }
  });

  it("applies each space's own rules to the deployment's roles and groups", async () => {
    const svc = service();
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(true);
    // The other space's rule (read: everyone) does not reach it.
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    // And its rule does not reach the other space.
    expect(await svc.canWrite(HOME, WRITER, 'README.md')).toBe(false);
    expect(await svc.canRead(HOME, INTRUDER, 'README.md')).toBe(true);
  });

  it('answers the same on a draft as on the main branch', async () => {
    const svc = service();
    expect(await svc.canRead(DRAFT, INTRUDER, 'README.md')).toBe(true);
    expect(await svc.canWrite(DRAFT, WRITER, 'README.md')).toBe(false);
    expect(await svc.canWrite(DRAFT, ADMIN, 'README.md')).toBe(true);
  });

  it('gives no one a role through a roles.yaml or groups.yaml file, in any repository', async () => {
    const svc = service();
    expect(await svc.isAdmin(INTRUDER)).toBe(false);
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(HOME, INTRUDER, 'README.md')).toBe(false);
    // Such a file is an ordinary file: whoever may write its folder may write it.
    expect(await svc.canWrite(DOCS, WRITER, 'roles.yaml')).toBe(true);
    expect(await svc.canWrite(HOME, WRITER, 'roles.yaml')).toBe(false);
    expect(await svc.canWrite(HOME, ADMIN, 'roles.yaml')).toBe(true);
  });

  it('follows a change to a role or a group at once, on every branch asked about before', async () => {
    await rules.write({ userId: null }, (writer) =>
      writer.edit({ target: { spaceId: 'home', path: '' }, principal: { kind: 'group', name: 'Writers' }, next: () => [{ verb: 'write', deny: false }], action: 'grant' }),
    );
    const svc = service();
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DRAFT, ENGINEER, 'README.md')).toBe(false);
    await rolesGroups.edit(BY, (d) => void d.groups[0].members.push(ENGINEER));
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DRAFT, ENGINEER, 'README.md')).toBe(true);
    await rolesGroups.edit(BY, (d) => void (d.roles = d.roles.filter((r) => r.name !== 'Engineer')));
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(true); // a writer still
    await rolesGroups.edit(BY, (d) => void (d.groups[0].members = [WRITER]));
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DRAFT, ENGINEER, 'README.md')).toBe(false);
  });

  it('follows a change to the rules of a space, with the roles as they are', async () => {
    const svc = service();
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    const done = await rules.write({ userId: null }, async (writer) => {
      await writer.edit({ target: { spaceId: 'docs', path: '' }, principal: { kind: 'everyone' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' });
      await writer.edit({ target: { spaceId: 'docs', path: '' }, principal: { kind: 'group', name: 'Writers' }, next: () => [], action: 'revoke' });
    });
    svc.rulesChanged(done.nodeIds);
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(false);
  });

  it('answers who is an admin, who holds a capability and who is in which group with no branch named', async () => {
    await rolesGroups.edit(BY, (d) => {
      d.roles.push({ name: 'Create Spaces', members: [], groups: ['writers'] });
      d.roles[0].groups = ['writers'];
    });
    const svc = service(['owner@bevel.software']);
    expect(await svc.isAdmin(ADMIN)).toBe(true);
    expect(await svc.isAdmin(WRITER)).toBe(true); // through the group the Admin role is assigned to
    expect(await svc.isAdmin('OWNER@bevel.software')).toBe(true); // the deployment owner
    expect(await svc.isAdmin(ENGINEER)).toBe(false);
    expect((await svc.adminEmails()).sort()).toEqual(['owner@bevel.software', ADMIN, WRITER].sort());
    expect(await svc.holdsCapability(WRITER, 'manage-spaces')).toBe(true);
    expect(await svc.holdsCapability(ENGINEER, 'manage-spaces')).toBe(false);
    expect(await svc.groupsOfUser(WRITER)).toEqual(['Writers']);
    expect(await svc.visibleGroups(ENGINEER, ['Writers'])).toEqual([]);
    expect(await svc.visibleGroups(ADMIN, ['Writers'])).toEqual(['Writers']);
  });

  it("counts the directory's groups, and not the manual ones, once groups come from the directory", async () => {
    const svc = service();
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(true);
    await rolesGroups.edit(BY, (d) => {
      d.groups.push({ name: 'Writers', members: [ENGINEER], synced: true });
      d.groupsSource = 'directory';
    });
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(true);
  });
});
