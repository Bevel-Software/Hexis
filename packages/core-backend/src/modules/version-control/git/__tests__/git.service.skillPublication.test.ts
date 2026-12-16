import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { AuthUser } from '@bevel-software/platform-shared';
import { validateSkillMarkdown } from '@bevel-software/platform-shared';
import type { WorkspaceService } from '../../../workspace/index.js';
import type { IGitRunner } from '../../../../shared/git.contract.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';
import { SkillValidationError } from '../../../skills/index.js';

const execFileAsync = promisify(execFile);
const BASE = 'current-company-state';
const USER: AuthUser = { id: 'u1', email: 'alice@example.com', name: 'Alice' };

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Seed', GIT_AUTHOR_EMAIL: 's@x.com',
      GIT_COMMITTER_NAME: 'Seed', GIT_COMMITTER_EMAIL: 's@x.com',
    },
  });
}
async function gitOut(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.toString().trim();
}

function stubWorkspaceService(baseWsId: string, baseRepo: string): WorkspaceService {
  return {
    getWorkspacePath: async (id: string) => {
      if (id !== baseWsId) throw new Error(`unexpected workspace ${id}`);
      return path.dirname(baseRepo);
    },
  } as unknown as WorkspaceService;
}

/** One SKILL.md's frontmatter: a valid one, or one with a 1,025-character description. */
const validSkill = '---\nname: rfi\ndescription: Does one thing well.\n---\nbody\n';
const longDescription = 'x'.repeat(1025);
const invalidSkill = `---\nname: rfi\ndescription: ${longDescription}\n---\nbody\n`;

/**
 * Bare upstream seeded on BASE, plus a base-branch workspace clone laid out
 * like prod (`<root>/<wsId>/knowledge-base`). The base carries a VALID skill
 * and an INVALID legacy one, so the tests can show that an unrelated invalid
 * skill never blocks a merge that does not touch it.
 */
async function seed(root: string) {
  const upstream = path.join(root, 'upstream.git');
  await runGit(root, ['init', '--bare', '-b', BASE, upstream]);
  const seedDir = path.join(root, '.seed');
  await fs.mkdir(seedDir);
  await runGit(seedDir, ['init', '-b', BASE]);
  await runGit(seedDir, ['remote', 'add', 'origin', upstream]);
  await fs.mkdir(path.dirname(path.join(seedDir, 'Skills/Sales/rfi/SKILL.md')), { recursive: true });
  await fs.writeFile(path.join(seedDir, 'Skills/Sales/rfi/SKILL.md'), validSkill);
  await fs.mkdir(path.dirname(path.join(seedDir, 'Skills/Legacy/old/SKILL.md')), { recursive: true });
  await fs.writeFile(path.join(seedDir, 'Skills/Legacy/old/SKILL.md'), invalidSkill);
  await runGit(seedDir, ['add', '-A']);
  await runGit(seedDir, ['commit', '-m', 'base']);
  await runGit(seedDir, ['push', 'origin', BASE]);

  const baseWsId = BASE;
  const baseRepo = path.join(root, baseWsId, 'knowledge-base');
  await fs.mkdir(path.join(root, baseWsId), { recursive: true });
  await runGit(root, ['clone', '-b', BASE, upstream, baseRepo]);
  return { upstream, baseWsId, baseRepo };
}

/** Branch `name` off origin/BASE in a throwaway clone, apply `mutate`, push. */
async function pushFeatureBranch(
  root: string,
  upstream: string,
  name: string,
  mutate: (dir: string) => Promise<void>,
) {
  const dir = path.join(root, `feat-${name.replace(/\W/g, '_')}`);
  await runGit(root, ['clone', '-b', BASE, upstream, dir]);
  await runGit(dir, ['checkout', '-b', name]);
  await mutate(dir);
  await runGit(dir, ['add', '-A']);
  await runGit(dir, ['commit', '-m', `work on ${name}`]);
  await runGit(dir, ['push', '-u', 'origin', name]);
}

/**
 * The service with the publication gate bound exactly as the composition root
 * binds it. A service may have no gate bound (a directly constructed one
 * publishes as before), so the bind is asked for, not assumed: on the code
 * without this change the tests below fail on the merge's answer, not here.
 */
function serviceWithGate(baseWsId: string, baseRepo: string): GitService {
  const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
  const bindable = git as GitService & {
    setSkillPublicationGate?: (gate: (skill: { folder: string; path: string; text: string }) => Promise<void>) => void;
  };
  bindable.setSkillPublicationGate?.(async (skill) => {
    const result = validateSkillMarkdown({
      text: skill.text,
      expectedDirectoryName: skill.folder.split('/').pop() ?? skill.folder,
      path: skill.path,
    });
    if (!result.valid) throw new SkillValidationError(result.errors, 'The publication');
  });
  return git;
}

describe('GitService.mergeChangeRequest - the skill publication gate', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-skill-pub-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  });

  it('refuses a merge that would publish an invalid skill, leaving the target unchanged', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/invalid', async (dir) => {
      await fs.mkdir(path.join(dir, 'Skills/Sales/bad'), { recursive: true });
      await fs.writeFile(
        path.join(dir, 'Skills/Sales/bad/SKILL.md'),
        `---\nname: bad\ndescription: ${longDescription}\n---\nbody\n`,
      );
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const before = await gitOut(baseRepo, ['ls-remote', 'origin', BASE]);

    const err = await git
      .mergeChangeRequest(baseWsId, 'alice/invalid', BASE, { subject: 'Bad (#1)', body: 'x' }, USER)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    const refusal = err as SkillValidationError;
    expect(refusal.status).toBe(422);
    expect(refusal.diagnostics.some((d) => d.code === 'description.length' && d.path?.includes('bad'))).toBe(true);
    expect(refusal.message).toContain('publication was blocked');
    // Nothing published: the target branch kept its tip.
    expect(await gitOut(baseRepo, ['ls-remote', 'origin', BASE])).toBe(before);
  });

  it('publishes a merge whose every affected skill folder passes validation', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/valid', async (dir) => {
      await fs.mkdir(path.join(dir, 'Skills/Sales/new'), { recursive: true });
      await fs.writeFile(path.join(dir, 'Skills/Sales/new/SKILL.md'), '---\nname: new\ndescription: Fine.\n---\n');
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/valid', BASE, { subject: 'New skill (#2)', body: 'x' }, USER,
    );
    expect(merged.kind).toBe('merged');
    if (merged.kind !== 'merged') return;
    const tip = await gitOut(baseRepo, ['ls-remote', 'origin', BASE]);
    expect(tip).toContain(merged.sha);
  });

  it('does not judge a legacy invalid skill the merge does not touch', async () => {
    const { upstream, baseWsId } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/unrelated', async (dir) => {
      await fs.writeFile(path.join(dir, 'notes.md'), 'unrelated\n');
    });
    const git = serviceWithGate(baseWsId, path.join(root, baseWsId, 'knowledge-base'));
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/unrelated', BASE, { subject: 'Unrelated (#3)', body: 'x' }, USER,
    );
    expect(merged.kind).toBe('merged');
  });

  it('allows a merge that deletes an invalid legacy skill', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/delete', async (dir) => {
      await fs.rm(path.join(dir, 'Skills/Legacy'), { recursive: true, force: true });
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/delete', BASE, { subject: 'Delete (#4)', body: 'x' }, USER,
    );
    expect(merged.kind).toBe('merged');
    const gone = await execFileAsync('git', ['ls-tree', 'origin/' + BASE, 'Skills/Legacy'], { cwd: baseRepo })
      .then((r) => r.stdout.trim(), () => '');
    expect(gone).toBe('');
  });

  it('refuses a merge that renames a skill folder away from its declared name', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/renamed', async (dir) => {
      // The folder moves; `name: rfi` stays, so the pair no longer matches.
      await fs.mkdir(path.join(dir, 'Skills/Sales/proposals'), { recursive: true });
      await fs.rename(
        path.join(dir, 'Skills/Sales/rfi/SKILL.md'),
        path.join(dir, 'Skills/Sales/proposals/SKILL.md'),
      );
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const err = await git
      .mergeChangeRequest(baseWsId, 'alice/renamed', BASE, { subject: 'Rename (#5)', body: 'x' }, USER)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    const refusal = err as SkillValidationError;
    expect(refusal.diagnostics.some((d) => d.code === 'name.directory-mismatch')).toBe(true);
  });

  it('stops the publication (operational failure, not a verdict) when a staged skill cannot be read from the index', async () => {
    const { baseWsId, baseRepo } = await seed(root);
    // Stage a real, valid skill, then make its staged bytes unreadable by
    // failing the object read (the way a corrupt or unreadable object would).
    await fs.mkdir(path.join(baseRepo, 'Skills/Sales/x'), { recursive: true });
    await fs.writeFile(path.join(baseRepo, 'Skills/Sales/x/SKILL.md'), validSkill);
    await execFileAsync('git', ['add', 'Skills/Sales/x/SKILL.md'], { cwd: baseRepo });
    const git = serviceWithGate(baseWsId, baseRepo);
    // Stub the plumbing at the boundaries the gate uses: index listing works,
    // reading the blob fails. Everything else is refused as unexpected.
    type GateParts = {
      git: (cwd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
      gitRunner: IGitRunner;
      validateStagedSkills?: (cwd: string) => Promise<void>;
    };
    const target = git as unknown as GateParts;
    target.git = async (_cwd, args) => {
      if (args[0] === 'ls-files') {
        const { stdout } = await execFileAsync('git', ['ls-files', '-s', '--', 'Skills/Sales/x/SKILL.md'], { cwd: baseRepo });
        const [mode, oid, stage] = stdout.trim().split('\t')[0].split(' ');
        return { stdout: `${mode} ${oid} ${stage}\tSkills/Sales/x/SKILL.md\0`, stderr: '' };
      }
      if (args[0] === 'diff' && args[1] === '--cached') {
        const { stdout } = await execFileAsync('git', ['diff', '--cached', '--name-only', '-z'], { cwd: baseRepo });
        return { stdout, stderr: '' };
      }
      throw new Error(`unexpected git call: ${args.join(' ')}`);
    };
    target.gitRunner = {
      run: async () => {
        throw new Error('permission denied');
      },
    } as unknown as IGitRunner;
    // Asked for, not assumed, like the gate bind above: on the code without
    // this change the check below fails on what the call answered (nothing),
    // not on the call itself.
    const err = await target.validateStagedSkills?.bind(git)?.(baseRepo).then(() => null, (e: unknown) => e)
      ?? null;
    // Fail closed: not a validation verdict, an operational stop naming the repair.
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SkillValidationError);
    expect((err as Error).message).toContain('The publication stopped');
    expect((err as Error).message).toContain('Repair the repository and retry');
  });

  it('unwinds the mid-merge checkout when the publication gate refuses', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/unwind', async (dir) => {
      await fs.mkdir(path.join(dir, 'Skills/Sales/bad'), { recursive: true });
      await fs.writeFile(
        path.join(dir, 'Skills/Sales/bad/SKILL.md'),
        `---\nname: bad\ndescription: ${longDescription}\n---\nbody\n`,
      );
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const err = await git
      .mergeChangeRequest(baseWsId, 'alice/unwind', BASE, { subject: 'Unwind (#8)', body: 'x' }, USER)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    // The shared checkout is not left mid-merge: no MERGE_HEAD, nothing
    // staged, so the next operation on it starts from a clean tree.
    const mergeHead = await execFileAsync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: baseRepo })
      .then(() => 'present', () => 'absent');
    expect(mergeHead).toBe('absent');
    const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd: baseRepo });
    expect(status.trim()).toBe('');
  });

  it('does not judge the skills root itself as a skill folder', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/rootstray', async (dir) => {
      // A stray file at the skills root is not inside a skill folder: whatever
      // it contains, it must not refuse a merge that touches a real skill.
      await fs.writeFile(path.join(dir, 'Skills', 'SKILL.md'), invalidSkill);
      await fs.writeFile(
        path.join(dir, 'Skills/Sales/rfi/SKILL.md'),
        validSkill.replace('Does one thing well.', 'Does one thing well, now with fewer steps.'),
      );
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const err = await git
      .mergeChangeRequest(baseWsId, 'alice/rootstray', BASE, { subject: 'Root stray (#9)', body: 'x' }, USER)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeNull();
  });

  it('judges the STAGED bytes: malformed UTF-8 in the index is refused, not mangled', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root);
    await pushFeatureBranch(root, upstream, 'alice/binary', async (dir) => {
      // Bytes that are not valid UTF-8: a lenient read would mangle them into
      // a replacement character and judge text that was never staged.
      await fs.mkdir(path.join(dir, 'Skills/Sales/bin'), { recursive: true });
      await fs.writeFile(path.join(dir, 'Skills/Sales/bin/SKILL.md'), Buffer.from([0x2d, 0x2d, 0x2d, 0xff, 0x0a]));
    });
    const git = serviceWithGate(baseWsId, baseRepo);
    const before = await gitOut(baseRepo, ['ls-remote', 'origin', BASE]);
    const err = await git
      .mergeChangeRequest(baseWsId, 'alice/binary', BASE, { subject: 'Binary (#7)', body: 'x' }, USER)
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SkillValidationError);
    const refusal = err as SkillValidationError;
    expect(refusal.status).toBe(422);
    expect(refusal.diagnostics[0]?.code).toBe('frontmatter.utf8');
    expect(await gitOut(baseRepo, ['ls-remote', 'origin', BASE])).toBe(before);
  });
});
