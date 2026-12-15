import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { primaryBranch, primaryWorkspaceId } from '../../../../__tests__/branch-refs.js';
import { newKbStartupRunner } from '../../../../__tests__/workspace-service.js';
import { realDisk } from '../../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../../version-control/git/node-git-runner.js';
import { gitCredentials } from '../../../../shared/git.contract.js';
import { MemoryRolesGroupsStore, RolesGroups, type IRolesGroups } from '../../../roles-groups/index.js';
import { RolesGroupsImportStep } from '../steps/roles-groups-import.step.js';
import type { OnServerStart } from '../on-server-start.js';

/**
 * The start no longer shapes a repository (6a13f07e6): an empty remote gets
 * one empty commit, and a repository that has content is left exactly as it
 * is, whatever layout it is in. The steps are those the composition root
 * runs (the roles and groups import), and a distribution's own after them.
 * Real git.
 */

const execFileAsync = promisify(execFile);
const credentials = gitCredentials('x-access-token', () => null);
const PROTECTED = ['current-company-state', 'target-company-state'];
const DEFAULT_BRANCH = 'current-company-state';
const ADMIN = 'admin@example.com';

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com' },
  });
  return stdout.toString();
}

let root: string;
let upstream: string;
let workspacesRoot: string;
let rolesGroups: IRolesGroups;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'kb-start-writes-nothing-'));
  workspacesRoot = path.join(root, 'workspaces');
  await fs.mkdir(workspacesRoot, { recursive: true });
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '--bare', '-q', '-b', DEFAULT_BRANCH, upstream]);
  rolesGroups = new RolesGroups(new MemoryRolesGroupsStore());
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** The steps of the phase as the composition root orders them: core's roles import, then the distribution's. */
function start(distribution: OnServerStart[] = []): Promise<void> {
  return newKbStartupRunner({
    gitRunner: new NodeGitRunner(undefined, credentials),
    kbRepoUrl: () => upstream,
    workspacesRoot,
    setAsideRoot: path.join(root, 'set-aside'),
    kbDirName: 'knowledge-base',
    defaultBranch: () => primaryBranch(DEFAULT_BRANCH),
    protectedBranches: () => PROTECTED.map(primaryBranch),
    unfinishedCloneQuietMs: 0,
    steps: [new RolesGroupsImportStep(realDisk(), rolesGroups, [ADMIN]), ...distribution],
  }).runAll();
}

/** Every ref of the remote and the commit it names. */
const refs = async (): Promise<string> => git(root, ['ls-remote', '--heads', upstream]);
const filesOn = async (branch: string): Promise<string[]> =>
  (await git(upstream, ['ls-tree', '-r', '--name-only', branch])).split('\n').filter(Boolean).sort();
const checkoutOf = (branch: string) => path.join(workspacesRoot, primaryWorkspaceId(branch), 'knowledge-base');

/** A remote with `files` committed on every protected branch. */
async function populated(files: Record<string, string>): Promise<void> {
  const seed = path.join(root, '.seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', DEFAULT_BRANCH]);
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), content);
  }
  // `-f`: the layout's own .gitignore must not keep a file of it out of the seed.
  await git(seed, ['add', '-A', '-f']);
  await git(seed, ['commit', '-qm', 'A deployment as 0.46 left it']);
  await git(seed, ['branch', PROTECTED[1]!]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', ...PROTECTED]);
}

/** The 0.46 layout: knowledge, skills and plugins folders, and the root files the template seeded. */
const LAYOUT_046: Record<string, string> = {
  'KnowledgeBase/Guide.md': '---\nid: guide\n---\n# Guide\n',
  'Skills/outreach/SKILL.md': '---\ndescription: Outreach.\n---\n# Outreach\n',
  'Plugins/Sales/plugin.json': '{\n  "name": "sales",\n  "displayName": "Sales"\n}\n',
  'Plugins/Sales/prospecting/SKILL.md': '---\ndescription: Prospecting.\n---\n# Prospecting\n',
  '.bevelignore': 'access.md\n.gitkeep\n.gitignore\n.gitattributes\n.github/\n.claude/\n',
  '.gitignore': '.DS_Store\n',
  'access.md': '---\n---\nwrite:\n  - role/Admin\ndownload:\n  - role/Admin\n',
  'roles.yaml': `roles:\n  Admin:\n    - ${ADMIN}\n`,
};

describe('the start, over an empty remote', () => {
  it('gives the default branch, and every protected branch, one empty commit and no file; a second start adds nothing', async () => {
    await start();
    const tip = (await git(upstream, ['rev-parse', DEFAULT_BRANCH])).trim();
    expect((await git(upstream, ['rev-list', '--count', DEFAULT_BRANCH])).trim()).toBe('1');
    expect(await filesOn(DEFAULT_BRANCH)).toEqual([]);
    expect((await git(upstream, ['rev-parse', `${DEFAULT_BRANCH}^{tree}`])).trim()).toBe(
      (await git(root, ['hash-object', '-t', 'tree', '/dev/null'])).trim(),
    );
    expect((await git(upstream, ['log', '-1', '--format=%s', DEFAULT_BRANCH])).trim()).toBe('Start the repository');
    for (const branch of PROTECTED) expect((await git(upstream, ['rev-parse', branch])).trim(), branch).toBe(tip);

    const before = await refs();
    await start();
    expect(await refs()).toBe(before);
  });
});

describe('the start, over a repository that has content', () => {
  it('makes no commit and changes no file of a repository in the 0.46 layout, twice in a row', async () => {
    await populated(LAYOUT_046);
    const before = await refs();
    const files = await filesOn(DEFAULT_BRANCH);
    await start();
    await start();
    expect(await refs()).toBe(before);
    expect(await filesOn(DEFAULT_BRANCH)).toEqual(files);
    // The default branch's working copy holds the commit as it is: nothing changed, nothing added.
    const checkout = checkoutOf(DEFAULT_BRANCH);
    expect(await git(checkout, ['status', '--porcelain', '--untracked-files=all', '--ignored'])).toBe('');
    expect((await git(checkout, ['rev-parse', 'HEAD'])).trim()).toBe((await git(upstream, ['rev-parse', DEFAULT_BRANCH])).trim());
    expect(await fs.readFile(path.join(checkout, 'Plugins/Sales/plugin.json'), 'utf8')).toBe(LAYOUT_046['Plugins/Sales/plugin.json']);
  });

  it('adds no .bevelignore and no .gitignore to a root that has neither', async () => {
    await populated(Object.fromEntries(Object.entries(LAYOUT_046).filter(([file]) => file !== '.bevelignore' && file !== '.gitignore')));
    const before = await refs();
    await start();
    expect(await refs()).toBe(before);
    expect(await filesOn(DEFAULT_BRANCH)).not.toContain('.bevelignore');
    expect(await filesOn(DEFAULT_BRANCH)).not.toContain('.gitignore');
    await expect(fs.stat(path.join(checkoutOf(DEFAULT_BRANCH), '.bevelignore'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(checkoutOf(DEFAULT_BRANCH), '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes no plugin.json into a legacy plugin folder that has none (UPGRADING: start 0.46 first)', async () => {
    await populated({ ...LAYOUT_046, 'Plugins/Old Kit/kit/SKILL.md': '---\ndescription: A kit.\n---\n# Kit\n' });
    const before = await refs();
    await start();
    await start();
    expect(await refs()).toBe(before);
    expect((await filesOn(DEFAULT_BRANCH)).filter((file) => file.startsWith('Plugins/Old Kit/'))).toEqual(['Plugins/Old Kit/kit/SKILL.md']);
    await expect(fs.stat(path.join(checkoutOf(DEFAULT_BRANCH), 'Plugins/Old Kit/plugin.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe("the start's steps", () => {
  it("runs a distribution's step after the roles import, and commits what it writes", async () => {
    await populated(LAYOUT_046);
    const order: string[] = [];
    const distribution: OnServerStart = {
      name: 'distribution-own',
      run: async (ctx) => {
        // The roles import ran first: the roles are there.
        order.push(`distribution saw ${(await rolesGroups.current()).roles.map((role) => role.name).join(',')}`);
        const branch = await ctx.defaultBranch();
        branch.write('Distribution/marker.md', 'written by the distribution\n');
        branch.note('The distribution wrote its marker');
        return { outcome: 'ok' };
      },
    };
    await start([distribution]);
    expect(order).toEqual(['distribution saw Admin']);
    expect(await git(upstream, ['show', `${DEFAULT_BRANCH}:Distribution/marker.md`])).toBe('written by the distribution\n');
    expect(await git(upstream, ['log', '-1', '--format=%B', DEFAULT_BRANCH])).toContain('The distribution wrote its marker');
  });

  it('imports roles and groups from roles.yaml and groups.yaml once, on a deployment with no role', async () => {
    await populated({
      ...LAYOUT_046,
      'roles.yaml': `roles:\n  Admin:\n    - ${ADMIN}\n  Sales:\n    - sam@example.com\n`,
      'groups.yaml': 'groups:\n  Field Team:\n    - fay@example.com\n',
    });
    const before = await refs();
    await start();
    const first = await rolesGroups.current();
    expect(first.roles.map((role) => [role.name, [...role.members]]).sort()).toEqual([['Admin', [ADMIN]], ['Sales', ['sam@example.com']]]);
    expect(first.groups.map((group) => [group.name, [...group.members]])).toEqual([['Field Team', ['fay@example.com']]]);

    // The files change on the host; a second start reads them no more.
    const other = path.join(root, '.other');
    await git(root, ['clone', '-q', '-b', DEFAULT_BRANCH, upstream, other]);
    await fs.writeFile(path.join(other, 'roles.yaml'), `roles:\n  Admin:\n    - ${ADMIN}\n  Later:\n    - lee@example.com\n`);
    await git(other, ['commit', '-qam', 'A role added in the file']);
    await git(other, ['push', '-q', 'origin', DEFAULT_BRANCH]);
    await start();
    expect((await rolesGroups.current()).stamp).toBe(first.stamp);
    // And the import wrote nothing into the repository: the only new commit is the one made on the host.
    expect((await git(upstream, ['rev-list', '--count', DEFAULT_BRANCH])).trim()).toBe('2');
    expect(before).not.toBe(await refs());
  });
});
