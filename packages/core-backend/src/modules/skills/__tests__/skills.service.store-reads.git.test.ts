import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { GitStoreObjects } from '../../workspace/index.js';
import { oneDefaultBranch, newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { withSpaces } from '../../../__tests__/released-places.js';
import { realGitService, realVersionControlHooks } from '../../../__tests__/real-version-control.js';
import { AccessControlService } from '../../../__tests__/tool-wiring.js';
import { SkillService } from '../skills.service.js';

/**
 * The skills of a draft with no checkout, named by branch: the listing (with
 * its unmerged marks) and a loaded skill with a bundled file answer as the
 * draft's checkout answers them, with no checkout made. Real git.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);
const ME = 'mem@x.io';

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

async function writeAll(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
}

const MAIN: Record<string, string> = {
  'roles.yaml': 'roles:\n  Admin:\n    - admin@x.io\n  Member:\n    - mem@x.io\n',
  'access.md': '---\nread:\n  - everyone\n---\n',
  'Skills/deploy/SKILL.md': '---\nname: deploy\ndescription: Ship it\n---\n# Deploy\n',
  'Skills/deploy/notes.txt': 'step one\n',
  'Skills/review/SKILL.md': '---\nname: review\ndescription: Look at it\n---\n# Review\n',
};
const DRAFT_CHANGES: Record<string, string> = {
  'Skills/deploy/notes.txt': 'step one\nstep two\n',
  'Skills/Team/triage/SKILL.md': '---\nname: triage\ndescription: Sort it\n---\n# Triage\n',
  'Plugins/GTM/plugin.json': '{ "name": "GTM" }\n',
  'Plugins/GTM/skills/outreach/SKILL.md': '---\nname: outreach\ndescription: Reach out\n---\n# Outreach\n',
};

let root: string;
let upstream: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [k, v] of Object.entries({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await writeAll(seed, MAIN);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  await writeAll(seed, DRAFT_CHANGES);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'draft']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function services(objectsRunner: NodeGitRunner = new NodeGitRunner()) {
  const ws = newWorkspaceService(path.join(root, 'workspaces'), upstream, { kbDirName: KB_DIR, ...oneDefaultBranch(primaryBranch('main')) }, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(objectsRunner, path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git')));
  // The rules are the same on every branch: the draft is judged by them with no checkout.
  const access = new AccessControlService(ws, KB_DIR, realDisk(), [], new NodeGitRunner());
  // The repository's default branch is main here, and the catalogue reads its spaces there.
  const kb = testKbContext({ kbDirName: KB_DIR, branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
  const skills = withSpaces(new SkillService(ws, access, kb, realDisk()), kb);
  skills.readCheckoutlessFromStore();
  const gitService = realGitService(ws, realVersionControlHooks(), testKbContext({ kbDirName: KB_DIR }));
  gitService.readCheckoutlessFromStore();
  skills.setHistory(gitService);
  return { ws, skills };
}

const checkoutDir = () => path.join(root, 'workspaces', WS, KB_DIR);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

async function skillsOf(skills: SkillService) {
  return {
    list: await skills.listSkills(ME, { branch: DRAFT }),
    deploy: await skills.getSkill(ME, 'deploy', undefined, { branch: DRAFT }),
    notes: await skills.getSkill(ME, 'deploy', 'notes.txt', { branch: DRAFT }),
    triage: await skills.getSkill(ME, 'triage', undefined, { branch: DRAFT }),
    outreach: await skills.getSkill(ME, 'outreach', undefined, { branch: DRAFT }),
    missing: await skills.getSkill(ME, 'nobody', undefined, { branch: DRAFT }),
  };
}

describe('the skills of a draft with no checkout', () => {
  it('list and load as on its checkout, and make no checkout', async () => {
    const { ws, skills } = services();
    // As on a deployment: the default branch has its checkout.
    await ws.getOrCreateForBranch(primaryBranch('main'));

    const fromStore = await skillsOf(skills);
    expect(await exists(checkoutDir())).toBe(false);
    const byName = Object.fromEntries(fromStore.list.map((s) => [s.name, s]));
    expect(Object.keys(byName).sort()).toEqual(['deploy', 'outreach', 'review', 'triage']);
    // deploy's folder changed on the draft; triage and outreach are new.
    expect(byName.deploy).toMatchObject({ unmerged: true, branch: DRAFT });
    expect(byName.triage).toMatchObject({ unmerged: true });
    expect(JSON.stringify(fromStore.notes)).toContain('step two');

    // A draft has no working copy: opening it makes none, and the answers are the same.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore).toEqual(await skillsOf(skills));
  }, 120_000);

  it('load an earlier version from the history of the draft, and make no checkout', async () => {
    // The draft declares deploy at version 2 and then 3; main never had either.
    const seed = path.join(root, 'seed');
    await git(seed, ['checkout', '-q', DRAFT]);
    for (const v of ['2', '3']) {
      await writeAll(seed, {
        'Skills/deploy/SKILL.md': `---\nname: deploy\ndescription: Ship it\nversion: "${v}"\n---\n# Deploy v${v}\n`,
        'Skills/deploy/notes.txt': `notes of v${v}\n`,
      });
      await git(seed, ['add', '-A']);
      await git(seed, ['commit', '-qm', `deploy v${v}`]);
    }
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    const { ws, skills } = services();
    await ws.getOrCreateForBranch(primaryBranch('main'));
    // Where git's default branch is `main`, the repository's HEAD names it: history read from HEAD has no v2.
    await git(root, ['-C', path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git'), 'symbolic-ref', 'HEAD', 'refs/heads/main']);

    const earlier = async () => ({
      skill: await skills.getSkill(ME, 'deploy', undefined, { branch: DRAFT, version: '2' }),
      file: await skills.getSkill(ME, 'deploy', 'notes.txt', { branch: DRAFT, version: '2' }),
      none: await skills.getSkill(ME, 'deploy', undefined, { branch: DRAFT, version: '9' }),
    });
    const fromStore = await earlier();
    expect(await exists(checkoutDir())).toBe(false);
    expect(JSON.stringify(fromStore.skill)).toContain('# Deploy v2');
    expect(JSON.stringify(fromStore.file)).toContain('notes of v2');
    expect(fromStore.none).toMatchObject({ ok: false, error: 'version_not_found' });

    // A draft has no working copy: opening it makes none, and the answers are the same.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore).toEqual(await earlier());
  }, 120_000);

  /** A git runner whose object reads fail while `broken.now` is set, as in an outage. */
  const flakyRunner = (broken: { now: boolean }): NodeGitRunner => {
    const real = new NodeGitRunner();
    return Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (broken.now && args[0] === 'cat-file') throw new Error('git cat-file failed: the object store is unreadable');
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
  };

  // Fixed in 11a159d75: the scan's SKILL.md read skips only absence, and raises anything else.
  it('say a failed read of the repository, never taking it for a missing file', async () => {
    const broken = { now: false };
    const { ws, skills } = services(flakyRunner(broken));
    await ws.getOrCreateForBranch(primaryBranch('main'));
    // Asked of a server that has read and kept no object of the draft yet.
    broken.now = true;
    await expect(skills.getSkill(ME, 'deploy', 'notes.txt', { branch: DRAFT })).rejects.toThrow(/unreadable/);
  }, 120_000);

  it('a file the skill does not have is not found, and no checkout is made', async () => {
    const broken = { now: false };
    const { ws, skills } = services(flakyRunner(broken));
    await ws.getOrCreateForBranch(primaryBranch('main'));
    expect(JSON.stringify(await skills.listSkills(ME, { branch: DRAFT }))).toContain('deploy');
    expect(await skills.getSkill(ME, 'deploy', 'nope.txt', { branch: DRAFT })).toMatchObject({ ok: false, error: 'not_found' });
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);
});
