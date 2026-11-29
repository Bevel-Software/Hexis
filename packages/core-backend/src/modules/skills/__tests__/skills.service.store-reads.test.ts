import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { NodeGitRunner } from '../../version-control/git/node-git-runner.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { AccessControlService } from '../../../__tests__/tool-wiring.js';
import { SkillService } from '../skills.service.js';

/**
 * The skills of a draft with no checkout, named by branch: the listing (with
 * its unmerged marks) and a loaded skill with a bundled file answer as the
 * draft's checkout answers them, with no checkout made. Real git.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = 'ann/draft';
const WS = encodeURIComponent(DRAFT);
const ME = 'mem@x.io';

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', args, { cwd, env })).stdout.toString();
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

function services() {
  const ws = newWorkspaceService(path.join(root, 'workspaces'), upstream, { kbDirName: KB_DIR, defaultBranch: 'main' }, new NodeFs(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(new NodeFs());
  const access = new AccessControlService(ws, KB_DIR, new NodeFs(), [], new NodeGitRunner());
  access.readCheckoutlessFromStore();
  const skills = new SkillService(ws, access, testKbContext({ kbDirName: KB_DIR }), new NodeFs());
  skills.readCheckoutlessFromStore();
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
    await ws.getOrCreateForBranch('main');

    const fromStore = await skillsOf(skills);
    expect(await exists(checkoutDir())).toBe(false);
    const byName = Object.fromEntries(fromStore.list.map((s) => [s.name, s]));
    expect(Object.keys(byName).sort()).toEqual(['deploy', 'outreach', 'review', 'triage']);
    // deploy's folder changed on the draft; triage and outreach are new.
    expect(byName.deploy).toMatchObject({ unmerged: true, branch: DRAFT });
    expect(byName.triage).toMatchObject({ unmerged: true });
    expect(JSON.stringify(fromStore.notes)).toContain('step two');

    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(true);
    expect(fromStore).toEqual(await skillsOf(skills));
  }, 120_000);
});
