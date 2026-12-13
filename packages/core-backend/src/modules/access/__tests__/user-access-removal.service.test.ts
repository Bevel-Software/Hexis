import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import { seededRolesGroups, type RolesGroupsSeed } from '../../../__tests__/roles-groups.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { WorkspaceService } from '../../workspace/index.js';
import type { VersionControlService } from '../../version-control/index.js';
import type { AuthUser } from '@bevel-software/platform-shared';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { PushNeedsAgentResolutionError } from '../../../shared/domain-errors.js';
import type { ITreeWalker } from '../../../shared/fs.contract.js';
import type { IRolesGroups, MemoryRolesGroupsStore, RolesGroups } from '../../roles-groups/index.js';
import { AccessControlService } from '../access-control.service.js';
import {
  UserAccessRemovalService,
  countUserEntriesInAccessText,
  removeUserFromAccessText,
} from '../user-access-removal.service.js';

const KB = 'knowledge-base';
const ADMIN: AuthUser = { id: 'u-admin', email: 'admin@x.io', name: 'Admin' } as AuthUser;
const LEE = 'lee@x.io';

const SEED: RolesGroupsSeed = {
  roles: { Admin: ['admin@x.io', LEE], Reviewer: [LEE, 'rev@x.io'] },
  groups: { Product: [LEE, 'felix@x.io'], 'GTM Team': ['sara@x.io'] },
};
const ROOT_ACCESS = '---\nwrite:\n  - Admin\n---\n# The knowledge base\n\n- Lee <lee@x.io> is mentioned in prose\n';
// Body-governed access.md: the frontmatter governs the file, the body the folder.
const SALES_ACCESS =
  '---\nwrite:\n  - Lee <lee@x.io>\n---\nread:\n  - Lee <lee@x.io>  # sales lead\n  - Sara <sara@x.io>\nowner:\n  - deny Lee <lee@x.io>\n';
const NODE = '---\nnodeType: note\nowner: Lee <lee@x.io>\nread:\n  - Product\n---\n# Plan\n\nowner: Lee <lee@x.io>\n';

async function write(repo: string, rel: string, contents: string): Promise<void> {
  const abs = path.join(repo, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, contents);
}

function stubWorkspace(workspaceDir: string): WorkspaceService {
  const resolve = (wsRel: string) => path.join(workspaceDir, wsRel);
  return {
    getWorkspacePath: async () => workspaceDir,
    getOrCreateForBranch: async () => ({}) as unknown,
    // The real listFiles honours .bevelignore, and the seeded template hides
    // every access.md: a scan built on it finds no rule at all. The service
    // must walk the disk instead, so this stub refuses.
    listFiles: async () => {
      throw new Error('listFiles honours .bevelignore and must not drive the scan');
    },
    readFile: async (_id: string, wsRel: string) => fs.readFile(resolve(wsRel), 'utf-8'),
    writeFile: async (_id: string, wsRel: string, content: string) => {
      await fs.mkdir(path.dirname(resolve(wsRel)), { recursive: true });
      await fs.writeFile(resolve(wsRel), content);
    },
    deleteFile: async (_id: string, wsRel: string) => {
      await fs.rm(resolve(wsRel));
    },
  } as unknown as WorkspaceService;
}

function stubVersionControl(opts: { failCommit?: boolean; pushNeedsResolution?: boolean } = {}) {
  const commits: { summary: string; paths: string[]; author: string }[] = [];
  const locks = new Map<string, AuthUser>();
  const lockRow = (h: AuthUser) => ({ holderUserId: h.id, holderName: h.name });
  const svc = {
    acquireLock: async (_w: string, _b: string, p: string, user: AuthUser) => {
      const h = locks.get(p);
      if (h) return { acquired: false, lock: lockRow(h) };
      locks.set(p, user);
      return { acquired: true, lock: lockRow(user) };
    },
    releaseLock: async (_w: string, _b: string, p: string) => {
      locks.delete(p);
    },
    releaseLockNoCommit: async (_w: string, _b: string, p: string) => {
      locks.delete(p);
    },
    commitChanges: async (_ws: string, user: AuthUser, summary: string, paths: string[]) => {
      if (opts.failCommit) throw new Error('push rejected: remote unreachable');
      commits.push({ summary, paths, author: user.email });
      if (opts.pushNeedsResolution) throw new PushNeedsAgentResolutionError(DEFAULT_BRANCH, paths[0], 'diverged', 'rebase failed');
      return {} as unknown;
    },
  } as unknown as VersionControlService;
  return { svc, commits, locks };
}

describe('access-file text helpers', () => {
  it('counts entries in frontmatter and in a body-governed access.md body', () => {
    expect(countUserEntriesInAccessText(SALES_ACCESS, 'Sales/access.md', LEE)).toBe(3);
    // A node file's body is prose, never a rule source.
    expect(countUserEntriesInAccessText(NODE, 'Plan.md', 'LEE@x.io')).toBe(1);
    // A legacy access.md's body is prose too.
    expect(countUserEntriesInAccessText(ROOT_ACCESS, 'access.md', LEE)).toBe(0);
  });

  it('removes every entry under every verb, keeping comments, other people and prose', () => {
    const sales = removeUserFromAccessText(SALES_ACCESS, 'Sales/access.md', LEE);
    expect(countUserEntriesInAccessText(sales, 'Sales/access.md', LEE)).toBe(0);
    expect(sales).toContain('- Sara <sara@x.io>');
    expect(sales).toContain('write: []');
    expect(sales).toContain('owner: []');

    const node = removeUserFromAccessText(NODE, 'Plan.md', LEE);
    expect(node).toBe('---\nnodeType: note\nowner: []\nread:\n  - Product\n---\n# Plan\n\nowner: Lee <lee@x.io>\n');
  });

  it('removes grants written as quoted scalars, flow lists and quoted list items', () => {
    const cases: [string, string][] = [
      ['---\nowner: "Lee <lee@x.io>"\n---\n', '---\nowner: []\n---\n'],
      ["---\nowner: 'Lee <lee@x.io>'\n---\n", '---\nowner: []\n---\n'],
      ['---\nread: [Lee <lee@x.io>, "Sara <sara@x.io>"]  # team\n---\n', '---\nread: ["Sara <sara@x.io>"]\n---\n'],
      ['---\nread: ["deny Lee <LEE@x.io>"]\n---\n', '---\nread: []\n---\n'],
      ['---\nread:\n  - "Lee <lee@x.io>"  # lead\n  - Sara <sara@x.io>\n---\n', '---\nread:\n  - Sara <sara@x.io>\n---\n'],
      ["---\nwrite:\n  - 'Lee <lee@x.io>'\n  - Lee <lee@x.io>\nread:\n  - Product\n---\n", '---\nwrite: []\nread:\n  - Product\n---\n'],
    ];
    for (const [text, expected] of cases) {
      expect(countUserEntriesInAccessText(text, 'Plan.md', LEE)).toBeGreaterThan(0);
      const out = removeUserFromAccessText(text, 'Plan.md', LEE);
      expect(out).toBe(expected);
      expect(countUserEntriesInAccessText(out, 'Plan.md', LEE)).toBe(0);
    }
  });
});

describe('UserAccessRemovalService', () => {
  let root: string;
  let repo: string;
  let rolesGroups: RolesGroups;
  let store: MemoryRolesGroupsStore;

  const build = async (
    opts: { seed?: RolesGroupsSeed; vc?: Parameters<typeof stubVersionControl>[0]; disk?: ITreeWalker; rolesGroups?: IRolesGroups; owners?: string[] } = {},
  ) => {
    ({ rolesGroups, store } = await seededRolesGroups(opts.seed ?? SEED));
    const workspace = stubWorkspace(root);
    const versionControl = stubVersionControl(opts.vc);
    const access = new AccessControlService(workspace as never, KB, realDisk(), rolesGroups);
    const service = new UserAccessRemovalService(
      opts.rolesGroups ?? rolesGroups,
      workspace,
      versionControl.svc,
      access,
      opts.disk ?? realDisk(),
      KB,
      () => DEFAULT_BRANCH,
      undefined,
      opts.owners ?? [],
    );
    return { service, access, ...versionControl };
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-user-access-removal-'));
    repo = path.join(root, KB);
    await write(repo, 'access.md', ROOT_ACCESS);
    await write(repo, 'Sales/access.md', SALES_ACCESS);
    await write(repo, 'Plan.md', NODE);
    await write(repo, 'Other.md', '# Nothing about anyone\n');
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const read = (rel: string) => fs.readFile(path.join(repo, rel), 'utf-8');

  it('reports how many places name the address, by kind, with roles and groups by their address', async () => {
    const { service } = await build();
    expect(await service.report('Lee@X.io', ADMIN.email)).toEqual({
      roles: 2,
      groups: 1,
      accessRules: 3,
      fileGrants: 1,
      total: 7,
      files: ['Nodes/group/product', 'Nodes/role/admin', 'Nodes/role/reviewer', 'Plan.md', 'Sales/access.md'],
      removable: true,
      blockedReason: null,
      unwritable: [],
    });
  });

  it('names what the acting admin cannot change, before the delete: a file out of their reach, a group the directory wrote', async () => {
    await write(repo, 'Vault/access.md', '---\n---\nread:\n  - Lee <lee@x.io>\nwrite:\n  - deny Admin\n');
    await write(repo, 'Vault/Secret.md', '---\nread:\n  - Lee <lee@x.io>\n---\n# Secret\n');
    const { service } = await build({ seed: { ...SEED, syncedGroups: { Staff: [LEE] }, groupsSource: 'directory' } });
    const report = await service.report(LEE, ADMIN.email);
    expect(report.unwritable).toEqual(['Nodes/group/staff', 'Vault/Secret.md']);
    expect(report.groups).toBe(2);
  });

  it('removes the address from the rule files in ONE commit named by the anonymised id, then from roles and groups', async () => {
    const { service, commits, access } = await build();
    expect(await access.isAdmin(LEE)).toBe(true);
    const result = await service.remove(ADMIN, LEE, 'erased-123');

    expect(commits).toEqual([
      {
        summary: 'Remove erased account erased-123 from access rules',
        paths: [`${KB}/Plan.md`, `${KB}/Sales/access.md`],
        author: ADMIN.email,
      },
    ]);
    expect(commits[0].summary).not.toContain(LEE);
    expect(countUserEntriesInAccessText(await read('Plan.md'), 'Plan.md', LEE)).toBe(0);
    expect(countUserEntriesInAccessText(await read('Sales/access.md'), 'Sales/access.md', LEE)).toBe(0);
    // Prose that mentions the person is not a rule, and stays.
    expect(await read('access.md')).toBe(ROOT_ACCESS);

    const snapshot = await rolesGroups.current();
    expect(snapshot.roles.map((r) => r.members)).toEqual([['admin@x.io'], ['rev@x.io']]);
    expect(snapshot.groups.map((g) => g.members)).toEqual([['felix@x.io'], ['sara@x.io']]);
    expect(await access.isAdmin(LEE)).toBe(false);
    // Each changed role and group kept a version saved by the acting admin.
    expect(store.versionsOf('role', 'reviewer').at(-1)).toMatchObject({ savedBy: ADMIN.id, deleted: false });

    expect(result).toEqual({
      removedFrom: ['Plan.md', 'Sales/access.md', 'Nodes/role/admin', 'Nodes/role/reviewer', 'Nodes/group/product'],
      stillNamedIn: [],
    });
  });

  it('never changes a group the directory wrote, and reports it as still naming the person', async () => {
    const { service } = await build({ seed: { roles: { Admin: ['admin@x.io'] }, syncedGroups: { Staff: [LEE, 'sam@x.io'] } } });
    const result = await service.remove(ADMIN, LEE, 'erased-1');
    expect((await rolesGroups.current()).groups[0].members).toEqual([LEE, 'sam@x.io']);
    expect(result.stillNamedIn).toContain('Nodes/group/staff');
    expect(result.removedFrom).toEqual(['Plan.md', 'Sales/access.md']);
  });

  it('cleans every file the admin may write and reports the one they may not', async () => {
    await write(repo, 'Vault/access.md', '---\n---\nread:\n  - everyone\nwrite:\n  - deny Admin\n');
    await write(repo, 'Vault/Secret.md', '---\nread:\n  - Lee <lee@x.io>\n---\n# Secret\n');
    const { service, commits } = await build();
    const result = await service.remove(ADMIN, LEE, 'erased-2');
    expect(commits[0].paths).toEqual([`${KB}/Plan.md`, `${KB}/Sales/access.md`]);
    expect(await read('Vault/Secret.md')).toContain(LEE);
    expect(result.stillNamedIn).toEqual(['Vault/Secret.md']);
  });

  it('refuses the owner and the last Admin, changing nothing', async () => {
    const { service, commits } = await build({ seed: { roles: { Admin: [LEE], Reviewer: [LEE] } }, owners: ['OWNER@x.io'] });
    expect(await service.report(LEE)).toMatchObject({ removable: false, blockedReason: expect.stringMatching(/last Admin/) });
    await expect(service.remove(ADMIN, LEE, 'erased-3')).rejects.toMatchObject({ status: 409, payload: { kind: 'access-removal-blocked' } });
    await expect(service.assertRemovable('owner@x.io')).rejects.toThrow(/owner stays/);
    expect(commits).toEqual([]);
    expect(await read('Plan.md')).toBe(NODE);
    expect((await rolesGroups.current()).roles[1].members).toEqual([LEE]);
  });

  it('a failed commit restores every file, and leaves the roles and groups as they were', async () => {
    const { service } = await build({ vc: { failCommit: true } });
    await expect(service.remove(ADMIN, LEE, 'erased-4')).rejects.toThrow(/push rejected/);
    expect(await read('Plan.md')).toBe(NODE);
    expect(await read('Sales/access.md')).toBe(SALES_ACCESS);
    expect((await rolesGroups.current()).roles[0].members).toEqual(['admin@x.io', LEE]);
  });

  it('refuses to commit a partial cleanup when a folder cannot be listed', async () => {
    const real = realDisk();
    const holed: ITreeWalker = { ...real, walkKb: async (dir, listeners) => ({ ...(await real.walkKb(dir, listeners)), holes: ['Locked'] }) } as ITreeWalker;
    const { service, commits } = await build({ disk: holed });
    await expect(service.remove(ADMIN, LEE, 'erased-5')).rejects.toMatchObject({ payload: { kind: 'access-removal-incomplete-scan' } });
    expect(commits).toEqual([]);
    expect((await rolesGroups.current()).roles[0].members).toContain(LEE);
  });

  it('a commit whose push needs resolution is reported as removed, publishing pending, and the roles and groups still change', async () => {
    const { service } = await build({ vc: { pushNeedsResolution: true } });
    const result = await service.remove(ADMIN, LEE, 'erased-6');
    expect(result.publishPending).toBe(true);
    expect(result.removedFrom).toContain('Nodes/role/admin');
    expect((await rolesGroups.current()).roles[0].members).toEqual(['admin@x.io']);
  });

  it('when the change to roles and groups fails after the commit, the grants are gone and the result names what still holds the address', async () => {
    const { rolesGroups: real } = await seededRolesGroups(SEED);
    const failing: IRolesGroups = {
      current: () => real.current(),
      onChanged: () => undefined,
      edit: async () => {
        throw new Error('the database is down');
      },
    };
    const { service, commits } = await build({ rolesGroups: failing });
    const result = await service.remove(ADMIN, LEE, 'erased-7');
    expect(commits).toHaveLength(1);
    expect(countUserEntriesInAccessText(await read('Sales/access.md'), 'Sales/access.md', LEE)).toBe(0);
    expect(result.removedFrom).toEqual(['Plan.md', 'Sales/access.md']);
    expect(result.stillNamedIn).toEqual(['Nodes/group/product', 'Nodes/role/admin', 'Nodes/role/reviewer']);
  });
});
