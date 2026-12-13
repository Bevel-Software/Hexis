import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import type { RolesGroups } from '../../roles-groups/index.js';

import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { AccessControlService } from '../access-control.service.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';

/**
 * Roles and groups are the deployment's.
 *
 * Who holds which role and who is in which group is one answer, kept in the
 * database: the same for the first repository and for any other, for a
 * default branch and for a draft, and for a commit however old. Each
 * repository says, with its own `access.md` files, what those roles and
 * groups may do in it. A file named `roles.yaml` or `groups.yaml` is an
 * ordinary file wherever it sits: nothing reads it.
 */

const KB = 'knowledge-base';
const ADMIN = 'razvan@bevel.software';
const ENGINEER = 'ali@bevel.software';
const WRITER = 'writer@bevel.software';
const INTRUDER = 'intruder@bevel.software';
const BY = { id: null };

const HOME = workspaceIdForBranch('main');
const DRAFT = workspaceIdForBranch('ali/draft');
const DOCS = workspaceIdForBranch(branchRefFor('docs', 'main'));

async function write(repo: string, rel: string, contents: string): Promise<void> {
  const abs = path.join(repo, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, contents);
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf-8',
  }).trim();

describe('roles and groups are the same on every repository, branch and commit', () => {
  let root: string;
  let home: string;
  let draft: string;
  let docs: string;
  let ws: WorkspaceService;
  let rolesGroups: RolesGroups;
  const service = () => new AccessControlService(ws, KB, new NodeFs(), rolesGroups);

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-access-other-repository-'));
    home = path.join(root, 'home', KB);
    draft = path.join(root, 'draft', KB);
    docs = path.join(root, 'docs', KB);
    rolesGroups = await rolesGroupsOf({ roles: { Admin: [ADMIN], Engineer: [ENGINEER] }, groups: { Writers: [WRITER] } });
    await write(home, 'access.md', '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n');
    await write(draft, 'access.md', '---\n---\nread:\n  - Engineer\nwrite:\n  - group/Writers\n');
    await write(draft, 'Page.md', '# Page\n');
    await write(docs, 'access.md', '---\n---\nread:\n  - Engineer\nwrite:\n  - group/Writers\n');
    await write(docs, 'Guide.md', '# Guide\n');
    ws = {
      getWorkspacePath: async (id: string) => path.dirname(id === DOCS ? docs : id === DRAFT ? draft : home),
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("applies each repository's own access.md to the deployment's roles and groups", async () => {
    const svc = service();
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(true);
    // The first repository's root rule (read: everyone) does not reach it.
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    // And its rule does not reach the first repository.
    expect(await svc.canWrite(HOME, WRITER, 'README.md')).toBe(false);
  });

  it('gives no one a role through a roles.yaml or groups.yaml file, in any repository or on a draft', async () => {
    for (const repo of [home, draft, docs]) {
      await write(repo, 'roles.yaml', `roles:\n  Admin:\n    - ${INTRUDER}\n  Engineer:\n    - ${INTRUDER}\n`);
      await write(repo, 'groups.yaml', `groups:\n  Writers:\n    - ${INTRUDER}\n`);
      await write(repo, 'synced-groups.yaml', `groups:\n  Writers:\n    - ${INTRUDER}\n`);
    }
    const svc = service();
    expect(await svc.isAdmin(INTRUDER)).toBe(false);
    for (const workspace of [DOCS, DRAFT]) {
      const page = workspace === DOCS ? 'Guide.md' : 'Page.md';
      expect(await svc.canRead(workspace, INTRUDER, page)).toBe(false);
      expect(await svc.canWrite(workspace, INTRUDER, page)).toBe(false);
      expect(await svc.canWrite(workspace, WRITER, page)).toBe(true);
    }
    expect(await svc.canWrite(HOME, INTRUDER, 'README.md')).toBe(false);
    // Saved later, and reported as any save is: still nothing.
    await write(draft, 'groups.yaml', `groups:\n  Writers:\n    - ${INTRUDER}\n    - ${ENGINEER}\n`);
    svc.filesChanged(DRAFT, ['groups.yaml', 'roles.yaml']);
    expect(await svc.canWrite(DRAFT, ENGINEER, 'Page.md')).toBe(false);
    // Such a file is an ordinary file: whoever may write its folder may write it.
    expect(await svc.canWrite(DRAFT, WRITER, 'roles.yaml')).toBe(true);
    expect(await svc.canWrite(HOME, WRITER, 'roles.yaml')).toBe(false);
    expect(await svc.canWrite(HOME, ADMIN, 'roles.yaml')).toBe(true);
  });

  it('follows a change to a role or a group at once, on every branch asked about before', async () => {
    const svc = service();
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DRAFT, ENGINEER, 'Page.md')).toBe(false);
    await rolesGroups.edit(BY, (d) => void d.groups[0].members.push(ENGINEER));
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DRAFT, ENGINEER, 'Page.md')).toBe(true);
    await rolesGroups.edit(BY, (d) => void (d.roles = d.roles.filter((r) => r.name !== 'Engineer')));
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(true); // a writer still
    await rolesGroups.edit(BY, (d) => void (d.groups[0].members = [WRITER]));
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canRead(DRAFT, ENGINEER, 'Page.md')).toBe(false);
  });

  it('follows a change to a repository\'s own access.md, with the roles as they are', async () => {
    const svc = service();
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    await write(docs, 'access.md', '---\n---\nread:\n  - everyone\n');
    svc.filesChanged(DOCS, ['access.md']);
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(false);
  });

  it("answers at a commit with today's roles and groups, in the first repository and in any other", async () => {
    for (const repo of [home, docs]) {
      await write(repo, 'roles.yaml', `roles:\n  Admin:\n    - ${INTRUDER}\n`);
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'first');
    }
    await write(home, 'access.md', '---\n---\nread:\n  - everyone\nwrite:\n  - group/Writers\n');
    git(home, 'commit', '-q', '-am', 'second');
    const svc = service();
    for (const [workspace, repo, page] of [
      [HOME, home, 'README.md'],
      [DOCS, docs, 'Guide.md'],
    ] as const) {
      const commit = git(repo, 'rev-parse', 'HEAD');
      expect(await svc.canWriteAtRef(workspace, commit, WRITER, page)).toBe(true);
      expect(await svc.canWriteAtRef(workspace, commit, ADMIN, page)).toBe(true);
      expect(await svc.canWriteAtRef(workspace, commit, INTRUDER, page)).toBe(false);
    }
    // The same commits, after the group changed: the answer is today's.
    await rolesGroups.edit(BY, (d) => void (d.groups[0].members = [ENGINEER]));
    expect(await svc.canWriteAtRef(HOME, git(home, 'rev-parse', 'HEAD'), WRITER, 'README.md')).toBe(false);
    expect(await svc.canWriteAtRef(HOME, git(home, 'rev-parse', 'HEAD'), ENGINEER, 'README.md')).toBe(true);
    expect(await svc.canWriteAtRef(DOCS, git(docs, 'rev-parse', 'HEAD'), WRITER, 'Guide.md')).toBe(false);
    // An older commit of the first repository has its own access.md, and today's roles.
    const first = git(home, 'rev-parse', 'HEAD~1');
    expect(await svc.canWriteAtRef(HOME, first, ENGINEER, 'README.md')).toBe(false);
    expect(await svc.canWriteAtRef(HOME, first, ADMIN, 'README.md')).toBe(true);
  });

  it('answers null at a ref that does not resolve, and never for want of a roles file', async () => {
    git(docs, 'init', '-q', '-b', 'main');
    git(docs, 'add', '-A');
    git(docs, 'commit', '-q', '-m', 'first');
    const svc = service();
    expect(await svc.canWriteAtRef(DOCS, 'no-such-branch', ADMIN, 'Guide.md')).toBeNull();
    expect(await svc.canWriteBatchAtRef(DOCS, 'no-such-branch', ADMIN, [])).toBeNull();
    expect(await svc.canWriteAtRef(DOCS, git(docs, 'rev-parse', 'HEAD'), ADMIN, 'Guide.md')).toBe(true);
  });

  it('answers who is an admin, who holds a capability and who is in which group with no branch named', async () => {
    await rolesGroups.edit(BY, (d) => {
      d.roles.push({ name: 'Create Spaces', members: [], groups: ['writers'] });
      d.roles[0].groups = ['writers'];
    });
    const svc = new AccessControlService(ws, KB, new NodeFs(), rolesGroups, ['owner@bevel.software']);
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

  it('counts the directory\'s groups, and not the manual ones, once groups come from the directory', async () => {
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
