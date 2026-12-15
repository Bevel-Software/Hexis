import { branchRefFor, gitBranchOf, workspaceIdForBranch } from '../../../../shared/workspace-id.js';
import { workingCopyShape as workingCopyShapeOf } from '../../kb-repository.js';
import { primaryBranch, primaryWorkspaceId } from '../../../../__tests__/branch-refs.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../../../version-control/index.js';
import { gitCredentials, type GitRunOptions, type IGitRunner } from '../../../../shared/git.contract.js';
import { realDisk } from '../../../../__tests__/real-disk.js';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { newKbStartupRunner, newWorkspaceService } from '../../../../__tests__/workspace-service.js';
import type { OnServerStart, ServerStartContext, StepResult } from '../on-server-start.js';
import { StartupFs } from '../startup-fs.js';
import { GitStoreObjects } from '../store-tree.js';

/**
 * The startup phase with a draft that has no working copy: the draft is read
 * from the repository, its changes are committed from there, and no checkout
 * of it is made. What lands on the remote must be exactly what the phase
 * lands for the same draft read from a checkout: a distribution's step that
 * reads, writes, moves and removes is run over the same knowledge base both
 * ways and the trees compared. Real git.
 */

const execFileAsync = promisify(execFile);
const credentials = gitCredentials('x-access-token', () => null);

const DEFAULT_BRANCH = 'current-company-state';
const PROTECTED = [DEFAULT_BRANCH, 'target-company-state'];

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com' },
  });
  return stdout.toString();
}

const LEGACY_PERSONAL = '---\nread:\n  - Ali Vega <ali@x.io>\nwrite:\n  - Ali Vega <ali@x.io>\nowner:\n  - Ali Vega <ali@x.io>\n---\nread: []\n';

/** A draft still on the Groups layout. */
const LEGACY_DRAFT: Record<string, string> = {
  '.bevelignore': 'Groups/\nPlugins/\nnotes/\n',
  'Groups/GTM/access.md': '---\nread:\n  - everyone\n---\n',
  'Groups/GTM/outreach/SKILL.md': '---\ndescription: Outreach.\n---\n# Outreach\n',
  'Groups/GTM/web-search.tool': JSON.stringify({ name: 'web_search', type: 'http', url: 'https://search.example/api' }, null, 2),
  'Groups/GTM/notion.tool': JSON.stringify({ name: 'notion', type: 'mcp', url: 'https://mcp.notion.com/mcp' }, null, 2),
  'Groups/Sales Team/prospecting/SKILL.md': '---\ndescription: Prospecting.\n---\n# Prospecting\n',
  'Groups/personal-u1/access.md': LEGACY_PERSONAL,
  'Groups/personal-u1/plugin.json': '{"name":"personal-u1"}',
};

/** A draft on the current layout. */
const CURRENT_DRAFT: Record<string, string> = {
  'Plugins/Sales Team/plugin.json': '{\n  "name": "sales-team",\n  "version": "1.2.0"\n}\n',
  'Plugins/Teams/EU Field/plugin.json': '{"name":"eu-field"}',
  'Plugins/Ops Desk/plugin.json': '{"name":"ops","displayName":"Operations"}',
  'Plugins/Legacy Kit/kit/SKILL.md': '---\ndescription: A kit.\n---\n# Kit\n',
  'Plugins/personal-u2/plugin.json': '{"name":"personal-u2"}',
  'Plugins/personal-u2/access.md': LEGACY_PERSONAL,
  'Knowledge/page.md': '# A page\n',
};

const DRAFTS: Record<string, Record<string, string>> = { 'alice/legacy': LEGACY_DRAFT, 'bob/current': CURRENT_DRAFT };

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'kb-startup-store-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

/** A remote with both protected branches and the drafts above, under `name`. */
async function seedRemote(name: string): Promise<{ upstream: string; seed: string }> {
  const upstream = path.join(root, `${name}.git`);
  await git(root, ['init', '-q', '--bare', '-b', DEFAULT_BRANCH, upstream]);
  const seed = path.join(root, `${name}-seed`);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', DEFAULT_BRANCH]);
  await fs.writeFile(path.join(seed, 'marker.txt'), 'seeded');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'init']);
  await git(seed, ['branch', PROTECTED[1]!]);
  for (const [draft, files] of Object.entries(DRAFTS)) {
    await git(seed, ['checkout', '-q', '-b', draft, DEFAULT_BRANCH]);
    for (const [rel, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
      await fs.writeFile(path.join(seed, rel), content);
    }
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', `on ${draft}`]);
  }
  await git(seed, ['checkout', '-q', DEFAULT_BRANCH]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', ...PROTECTED, ...Object.keys(DRAFTS)]);
  return { upstream, seed };
}

/**
 * A distribution's step with work on every draft: each markdown file read
 * and written back with a line more, each `plugin.json` moved beside
 * itself, the `.bevelignore` removed. The core start no longer has a step
 * that writes (D: the start writes nothing), so the comparison runs on one.
 */
function coreSteps(disk: ReturnType<typeof realDisk> | StartupFs): OnServerStart[] {
  return [{
    name: 'distribution-touch',
    run: async (ctx) => {
      for (const h of await ctx.allBranches()) {
        // Every branch is opened, as a step that reads each one does.
        const dir = await h.repoDir();
        const files = DRAFTS[gitBranchOf(h.name)];
        if (!files) continue;
        // Idempotent, as a start-up step must be: a second start finds nothing to do.
        const read = (rel: string) => disk.readTextFile(path.join(dir, rel)).catch(() => null);
        let changes = 0;
        for (const rel of Object.keys(files)) {
          const text = await read(rel);
          if (text === null) continue;
          if (rel.endsWith('.md')) {
            if (!text.endsWith('\nTouched.\n')) { h.write(rel, `${text}\nTouched.\n`); changes++; }
          } else if (rel.endsWith('/plugin.json')) { h.move(rel, rel.replace(/plugin\.json$/, 'manifest.json')); changes++; }
          else if (rel === '.bevelignore') { h.remove(rel); changes++; }
        }
        if (changes > 0) h.note('Touched by the distribution');
      }
      return { outcome: 'ok' };
    },
  }];
}

function makeRunner(
  upstream: string,
  workspacesRoot: string,
  steps: OnServerStart[],
  extra: { startupFs?: StartupFs; gitRunner?: IGitRunner; onDraftWorkingCopyRemoved?: (workspaceId: string) => void } = {},
) {
  return newKbStartupRunner({
    gitRunner: extra.gitRunner ?? new NodeGitRunner(undefined, credentials),
    kbRepoUrl: () => upstream,
    workspacesRoot,
    setAsideRoot: path.join(root, 'set-aside'),
    kbDirName: 'knowledge-base',
    defaultBranch: () => primaryBranch(DEFAULT_BRANCH),
    protectedBranches: () => PROTECTED.map(primaryBranch),
    unfinishedCloneQuietMs: 0,
    steps,
    ...(extra.startupFs ? { startupFs: extra.startupFs, storeObjects: (dir: string) => new GitStoreObjects(extra.gitRunner ?? new NodeGitRunner(undefined, credentials), dir) } : {}),
    ...(extra.onDraftWorkingCopyRemoved ? { onDraftWorkingCopyRemoved: extra.onDraftWorkingCopyRemoved } : {}),
  });
}

const checkoutOf = (workspacesRoot: string, branch: string) => path.join(workspacesRoot, primaryWorkspaceId(branch), 'knowledge-base');
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const tip = async (upstream: string, branch: string) => (await git(upstream, ['rev-parse', branch])).trim();

/** The repository the runner makes beside the workspaces root. */
const repositoryDirOf = (workspacesRoot: string) => path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'primary', 'knowledge-base.git');

/** What a release before left at a draft's path: a worktree of the repository, at the branch's tip (or a new branch off the default). */
async function leftWorkingCopy(workspacesRoot: string, branch: string): Promise<string> {
  const repo = repositoryDirOf(workspacesRoot);
  const co = checkoutOf(workspacesRoot, branch);
  await fs.mkdir(path.dirname(co), { recursive: true });
  const onRemote = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).then(() => true, () => false);
  await git(repo, ['worktree', 'add', '-q', ...(onRemote ? ['-B', branch, co, `refs/remotes/origin/${branch}`] : ['-b', branch, co, `refs/remotes/origin/${DEFAULT_BRANCH}`])]);
  return co;
}

/** The host refuses every push to `branch` until `allowPushesTo`. */
async function refusePushesTo(upstream: string, branch: string): Promise<void> {
  const hook = [
    '#!/bin/sh',
    'while read old new ref; do',
    `  if [ "$ref" = "refs/heads/${branch}" ] && [ -e refuse-pushes ]; then echo "refused by the host" >&2; exit 1; fi`,
    'done',
    'exit 0',
    '',
  ].join('\n');
  await fs.writeFile(path.join(upstream, 'hooks', 'pre-receive'), hook, { mode: 0o755 });
  await fs.writeFile(path.join(upstream, 'refuse-pushes'), '');
}
const allowPushesTo = (upstream: string) => fs.rm(path.join(upstream, 'refuse-pushes'), { force: true });

function step(name: string, run: (ctx: ServerStartContext) => Promise<StepResult>): OnServerStart {
  return { name, run };
}

/** Opens the default branch, as every start does: the repository and the default branch's working copy are made by it. */
const openDefault = step("open-default", async (ctx) => {
  await (await ctx.defaultBranch()).repoDir();
  return { outcome: "ok" };
});

describe('the startup phase, a draft with no working copy', () => {
  it('lands the same commit on every draft as a checkout does, and makes no checkout of a draft', async () => {
    const viaCheckout = await seedRemote('via-checkout');
    const viaStore = await seedRemote('via-store');
    const before = Object.fromEntries(await Promise.all(Object.keys(DRAFTS).map(async (d) => [d, await tip(viaStore.upstream, d)] as const)));

    const checkoutRoot = path.join(root, 'ws-checkout');
    await makeRunner(viaCheckout.upstream, checkoutRoot, coreSteps(realDisk())).runAll();
    const storeRoot = path.join(root, 'ws-store');
    const startupFs = new StartupFs(realDisk());
    await makeRunner(viaStore.upstream, storeRoot, coreSteps(startupFs), { startupFs }).runAll();

    for (const draft of Object.keys(DRAFTS)) {
      // Every step had work on every draft: the phase committed.
      expect(await tip(viaStore.upstream, draft), draft).not.toBe(before[draft]);
      // The same files, the same bytes, the same modes: one tree.
      expect((await git(viaStore.upstream, ['rev-parse', `${draft}^{tree}`])).trim(), draft).toBe(
        (await git(viaCheckout.upstream, ['rev-parse', `${draft}^{tree}`])).trim(),
      );
      // The same message, by the same committer, on the draft's tip.
      const log = (upstream: string) => git(upstream, ['log', '-1', '--format=%an <%ae>%n%cn <%ce>%n%B', draft]);
      expect(await log(viaStore.upstream), draft).toBe(await log(viaCheckout.upstream));
      expect((await git(viaStore.upstream, ['rev-parse', `${draft}^`])).trim(), draft).toBe(before[draft]);
      // No checkout of the draft, and nothing at the root its paths were named under.
      expect(await exists(checkoutOf(storeRoot, draft)), draft).toBe(false);
      expect(await exists(checkoutOf(checkoutRoot, draft)), draft).toBe(true);
    }
    expect(await exists(path.join(storeRoot, '.kb-startup-store'))).toBe(false);
    // The protected branches keep their checkouts.
    for (const branch of PROTECTED) expect(await exists(checkoutOf(storeRoot, branch)), branch).toBe(true);

    // A second boot finds nothing more to do, read from the repository as the first was.
    const settled = Object.fromEntries(await Promise.all(Object.keys(DRAFTS).map(async (d) => [d, await tip(viaStore.upstream, d)] as const)));
    await makeRunner(viaStore.upstream, storeRoot, coreSteps(startupFs), { startupFs }).runAll();
    for (const draft of Object.keys(DRAFTS)) expect(await tip(viaStore.upstream, draft), draft).toBe(settled[draft]);
    for (const draft of Object.keys(DRAFTS)) expect(await exists(checkoutOf(storeRoot, draft)), draft).toBe(false);
  }, 240_000);

  it('reads a draft whose working copy could not be folded in from the repository, not from the folder, and the boot goes on', async () => {
    const { upstream } = await seedRemote('mixed');
    const workspacesRoot = path.join(root, 'ws');
    const startupFs = new StartupFs(realDisk());
    await makeRunner(upstream, workspacesRoot, [openDefault], { startupFs }).runAll();
    // What a release before left: bob's working copy, with a change in it the host refuses.
    const bob = await leftWorkingCopy(workspacesRoot, 'bob/current');
    await fs.writeFile(path.join(bob, 'marker.txt'), 'only in the folder');
    await refusePushesTo(upstream, 'bob/current');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const seen: Record<string, { at: string; marker: string }> = {};
    const reader = step('read-each', async (ctx) => {
      for (const h of await ctx.allBranches()) {
        if (h.isProtected) continue;
        const at = await h.repoDir();
        seen[gitBranchOf(h.name)] = { at, marker: await startupFs.readTextFile(path.join(at, 'marker.txt')) };
      }
      return { outcome: 'ok' };
    });
    await makeRunner(upstream, workspacesRoot, [reader], { startupFs }).runAll();

    // The working copy stays, with what only it holds, and a warning names the draft.
    expect(await fs.readFile(path.join(bob, 'marker.txt'), 'utf8')).toBe('only in the folder');
    expect(warn.mock.calls.flat().join('\n')).toMatch(/could not be folded into the repository[\s\S]*bob\/current/);
    // The boot read it from the repository, as every draft is read: not from the folder.
    expect(seen['bob/current']!.at).not.toBe(bob);
    expect(seen['bob/current']!.marker).toBe('seeded');
    expect(seen['alice/legacy']!.marker).toBe('seeded');
  }, 240_000);

  it('makes no commit when the ops change nothing, and none for a step that skipped', async () => {
    const { upstream } = await seedRemote('no-change');
    const before = await tip(upstream, 'bob/current');
    const startupFs = new StartupFs(realDisk());
    const same = step('same-bytes', async (ctx) => {
      for (const h of await ctx.allBranches()) {
        if (h.name !== 'bob/current') continue;
        const dir = await h.repoDir();
        // Read back and written as it was; moved away and back.
        h.write('Knowledge/page.md', await startupFs.readTextFile(path.join(dir, 'Knowledge/page.md')));
        h.move('Plugins/Ops Desk/plugin.json', 'Plugins/Ops Desk/moved.json');
        h.move('Plugins/Ops Desk/moved.json', 'Plugins/Ops Desk/plugin.json');
        h.note('Nothing really');
      }
      return { outcome: 'ok' };
    });
    const skipped = step('skips', async (ctx) => {
      for (const h of await ctx.allBranches()) if (h.name === primaryBranch('bob/current')) h.write('Knowledge/skipped.md', 'never');
      return { outcome: 'skipped', reason: 'not this time' };
    });
    await makeRunner(upstream, path.join(root, 'ws'), [same, skipped], { startupFs }).runAll();
    expect(await tip(upstream, 'bob/current')).toBe(before);
  }, 240_000);

  it('drops its commit when the remote moved meanwhile, as a checkout\'s commit is dropped, and the boot goes on', async () => {
    const { upstream, seed } = await seedRemote('raced');
    const real = new NodeGitRunner(undefined, credentials);
    let raced = '';
    // Another replica lands on the draft just before this one pushes.
    const racing: IGitRunner = {
      defaultTimeoutMs: real.defaultTimeoutMs,
      credentials: real.credentials,
      run: (async (cwd: string, args: string[], opts?: GitRunOptions) => {
        if (args.includes('push') && args.some((a) => a.endsWith(':refs/heads/~primary~bob/current')) && !raced) {
          await git(seed, ['checkout', '-q', 'bob/current']);
          await fs.writeFile(path.join(seed, 'Knowledge/replica.md'), 'the other replica');
          await git(seed, ['add', '-A']);
          await git(seed, ['commit', '-qm', 'replica']);
          await git(seed, ['push', '-q', 'origin', 'bob/current']);
          raced = (await git(seed, ['rev-parse', 'HEAD'])).trim();
        }
        return real.run(cwd, args, opts as GitRunOptions & { encoding?: 'utf8' });
      }) as IGitRunner['run'],
    };
    const startupFs = new StartupFs(realDisk());
    const writer = step('write', async (ctx) => {
      for (const h of await ctx.allBranches()) if (!h.isProtected) h.write('Knowledge/boot.md', 'mine');
      return { outcome: 'ok' };
    });
    await makeRunner(upstream, path.join(root, 'ws'), [writer], { startupFs, gitRunner: racing }).runAll();
    expect(raced).not.toBe('');
    expect(await tip(upstream, 'bob/current')).toBe(raced);
    // The other draft, which nobody raced, has its commit.
    expect(await git(upstream, ['show', 'alice/legacy:Knowledge/boot.md'])).toBe('mine');
  }, 240_000);

  it('stops the boot on an op the write layer refuses, naming the step, and pushes nothing', async () => {
    const { upstream } = await seedRemote('refused');
    const before = await tip(upstream, 'bob/current');
    const startupFs = new StartupFs(realDisk());
    const escaping = step('escapes', async (ctx) => {
      for (const h of await ctx.allBranches()) if (h.name === primaryBranch('bob/current')) h.write('../outside.md', 'x');
      return { outcome: 'ok' };
    });
    await expect(makeRunner(upstream, path.join(root, 'ws'), [escaping], { startupFs }).runAll()).rejects.toThrow('escapes the repository');
    expect(await tip(upstream, 'bob/current')).toBe(before);
  }, 240_000);
});

describe('the fold-in of what an earlier release left of drafts\' working copies, at every start', () => {
  const BOT = 'Bevel Workflow <bevel-workflow@bevel.software>';
  const KEEP = 'Keep the changes saved before the upgrade';

  /** A remote with a draft for every case, the store-served runner's repository, and the working copies a release before left. */
  async function deploymentWithWorkingCopies() {
    const { upstream, seed } = await seedRemote('fold-in');
    const extra = ['dan/ahead', 'eve/both', 'fay/clean', 'gus/refused', 'hal/clone', 'ivy/broken'];
    for (const draft of extra) await git(seed, ['branch', draft, DEFAULT_BRANCH]);
    await git(seed, ['push', '-q', 'origin', ...extra]);
    const workspacesRoot = path.join(root, 'ws');
    const startupFs = new StartupFs(realDisk());
    const removed: string[] = [];
    const run = (steps: OnServerStart[] = []) =>
      makeRunner(upstream, workspacesRoot, steps, { startupFs, onDraftWorkingCopyRemoved: (id) => void removed.push(id) }).runAll();
    await run([openDefault]);
    const co = (b: string) => checkoutOf(workspacesRoot, b);
    for (const draft of ['alice/legacy', 'bob/current', 'dan/ahead', 'eve/both', 'fay/clean', 'gus/refused']) await leftWorkingCopy(workspacesRoot, draft);
    // bob: a file saved and not committed, and a new one.
    await fs.writeFile(path.join(co('bob/current'), 'Knowledge/page.md'), 'edited, not committed');
    await fs.writeFile(path.join(co('bob/current'), 'Knowledge/new.md'), 'new, not committed');
    // dan: a commit only this working copy holds.
    await fs.writeFile(path.join(co('dan/ahead'), 'local.md'), 'local');
    await git(co('dan/ahead'), ['add', '-A']);
    await git(co('dan/ahead'), ['commit', '-qm', 'local only']);
    // eve: both.
    await fs.writeFile(path.join(co('eve/both'), 'committed.md'), 'committed here');
    await git(co('eve/both'), ['add', '-A']);
    await git(co('eve/both'), ['commit', '-qm', 'eve local']);
    await fs.writeFile(path.join(co('eve/both'), 'saved.md'), 'saved here');
    // gus: a change the host refuses.
    await fs.writeFile(path.join(co('gus/refused'), 'gus.md'), 'refused for now');
    await refusePushesTo(upstream, 'gus/refused');
    // A draft not on the remote yet: made here, never pushed.
    await leftWorkingCopy(workspacesRoot, 'new/unpushed');
    await fs.writeFile(path.join(co('new/unpushed'), 'fresh.md'), 'fresh');
    // The default branch, with a change of its own: never a draft's.
    await fs.writeFile(path.join(co(DEFAULT_BRANCH), 'default.md'), 'on the default branch, not committed');
    // A full clone at a draft's path, with work in it: not a worktree, not this phase's.
    await fs.mkdir(path.dirname(co('hal/clone')), { recursive: true });
    await git(root, ['clone', '-q', '-b', 'hal/clone', upstream, co('hal/clone')]);
    await fs.writeFile(path.join(co('hal/clone'), 'hal.md'), 'in the clone');
    // A broken worktree: its link names nothing.
    await fs.mkdir(co('ivy/broken'), { recursive: true });
    await fs.writeFile(path.join(co('ivy/broken'), '.git'), `gitdir: ${path.join(root, 'nowhere', 'worktrees', 'ivy')}\n`);
    await fs.writeFile(path.join(co('ivy/broken'), 'ivy.md'), 'in a broken worktree');
    // A worktree of another repository, at the folder of a draft of it.
    const docsUpstream = path.join(root, 'docs.git');
    await git(root, ['clone', '-q', '--bare', upstream, docsUpstream]);
    const docsRepo = path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'docs', 'knowledge-base.git');
    await git(root, ['clone', '-q', '--bare', docsUpstream, docsRepo]);
    const docsCheckout = path.join(workspacesRoot, workspaceIdForBranch(branchRefFor('docs', 'alice/legacy')), 'knowledge-base');
    await fs.mkdir(path.dirname(docsCheckout), { recursive: true });
    await git(docsRepo, ['worktree', 'add', '-q', docsCheckout, 'alice/legacy']);
    await fs.writeFile(path.join(docsCheckout, 'docs.md'), 'docs, not committed');
    // alice: staged files beside her working copy, in the workspace's tmp/; fay's tmp/ holds only empty folders.
    await fs.mkdir(path.join(path.dirname(co('alice/legacy')), 'tmp', 'owner-1'), { recursive: true });
    await fs.writeFile(path.join(path.dirname(co('alice/legacy')), 'tmp', 'owner-1', 'staged.txt'), 'staged');
    await fs.mkdir(path.join(path.dirname(co('fay/clean')), 'tmp', 'owner-1'), { recursive: true });
    return { upstream, workspacesRoot, startupFs, co, run, removed, docsCheckout };
  }

  const subject = (upstream: string, rev: string) => git(upstream, ['log', '-1', '--format=%s', rev]).then((s) => s.trim());
  const author = (upstream: string, rev: string) => git(upstream, ['log', '-1', '--format=%an <%ae>', rev]).then((s) => s.trim());
  const show = (upstream: string, rev: string) => git(upstream, ['show', rev]);

  it('commits what no commit holds, pushes what the remote lacks, removes the working copy, and leaves everything else alone', async () => {
    const d = await deploymentWithWorkingCopies();
    const before = { fay: await tip(d.upstream, 'fay/clean'), alice: await tip(d.upstream, 'alice/legacy'), hal: await tip(d.upstream, 'hal/clone') };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await d.run();

    // bob: his two files, in one commit by the platform's bot, on the remote.
    expect(await show(d.upstream, 'bob/current:Knowledge/page.md')).toBe('edited, not committed');
    expect(await show(d.upstream, 'bob/current:Knowledge/new.md')).toBe('new, not committed');
    expect(await subject(d.upstream, 'bob/current')).toBe(KEEP);
    expect(await author(d.upstream, 'bob/current')).toBe(BOT);
    // dan: his commit, as it was.
    expect(await subject(d.upstream, 'dan/ahead')).toBe('local only');
    expect(await show(d.upstream, 'dan/ahead:local.md')).toBe('local');
    // eve: her commit and, on top, the saved file.
    expect(await subject(d.upstream, 'eve/both')).toBe(KEEP);
    expect(await subject(d.upstream, 'eve/both^')).toBe('eve local');
    expect(await show(d.upstream, 'eve/both:committed.md')).toBe('committed here');
    expect(await show(d.upstream, 'eve/both:saved.md')).toBe('saved here');
    // A clean one: nothing pushed. A draft not on the remote yet: on it now.
    expect(await tip(d.upstream, 'fay/clean')).toBe(before.fay);
    expect(await tip(d.upstream, 'alice/legacy')).toBe(before.alice);
    expect(await show(d.upstream, 'new/unpushed:fresh.md')).toBe('fresh');
    for (const b of ['alice/legacy', 'bob/current', 'dan/ahead', 'eve/both', 'fay/clean', 'new/unpushed']) expect(await exists(d.co(b)), b).toBe(false);
    expect(d.removed.sort()).toEqual(['alice/legacy', 'bob/current', 'dan/ahead', 'eve/both', 'fay/clean', 'new/unpushed'].map(primaryWorkspaceId).sort());
    // A workspace folder holding staged files keeps them, and itself; one whose tmp/ holds only empty folders goes.
    expect(await fs.readFile(path.join(path.dirname(d.co('alice/legacy')), 'tmp', 'owner-1', 'staged.txt'), 'utf8')).toBe('staged');
    expect(await exists(path.dirname(d.co('fay/clean')))).toBe(false);
    expect(await exists(path.dirname(d.co('bob/current')))).toBe(false);

    // gus: refused. It stays with what it holds, a warning names it, the start went on.
    expect(await exists(d.co('gus/refused'))).toBe(true);
    expect(await fs.readFile(path.join(d.co('gus/refused'), 'gus.md'), 'utf8')).toBe('refused for now');
    expect(warn.mock.calls.flat().join('\n')).toMatch(/could not be folded into the repository and will be tried again at the next start[\s\S]*gus\/refused/);
    await expect(show(d.upstream, 'gus/refused:gus.md')).rejects.toThrow();

    // Untouched: the default branch, a full clone, a broken worktree, another repository's draft.
    expect(await fs.readFile(path.join(d.co(DEFAULT_BRANCH), 'default.md'), 'utf8')).toBe('on the default branch, not committed');
    expect(await workingCopyShapeOf(d.co(DEFAULT_BRANCH))).toBe('worktree');
    expect(await fs.readFile(path.join(d.co('hal/clone'), 'hal.md'), 'utf8')).toBe('in the clone');
    expect(await tip(d.upstream, 'hal/clone')).toBe(before.hal);
    expect(await fs.readFile(path.join(d.co('ivy/broken'), 'ivy.md'), 'utf8')).toBe('in a broken worktree');
    expect(await fs.readFile(path.join(d.docsCheckout, 'docs.md'), 'utf8')).toBe('docs, not committed');
    expect((await git(d.docsCheckout, ['status', '--porcelain'])).trim()).toBe('?? docs.md');

    // The next start, the host taking it now: gus is folded in too.
    await allowPushesTo(d.upstream);
    await d.run();
    expect(await show(d.upstream, 'gus/refused:gus.md')).toBe('refused for now');
    expect(await subject(d.upstream, 'gus/refused')).toBe(KEEP);
    expect(await exists(d.co('gus/refused'))).toBe(false);
  }, 240_000);

  it('leaves drafts that read both what they held and what they had, and that take a write, with no folder made', async () => {
    const d = await deploymentWithWorkingCopies();
    await d.run();
    const svc = newWorkspaceService(d.workspacesRoot, d.upstream, testKbContext({ branchModel: { defaultBranch: DEFAULT_BRANCH, protectedBranches: PROTECTED } }), realDisk(), new NodeGitRunner(undefined, credentials));
    svc.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(undefined, credentials), repositoryDirOf(d.workspacesRoot)));
    const id = primaryWorkspaceId;
    expect(await svc.readFile(id('bob/current'), 'Knowledge/page.md')).toBe('edited, not committed');
    expect(await svc.readFile(id('bob/current'), 'Knowledge/new.md')).toBe('new, not committed');
    expect(await svc.readFile(id('eve/both'), 'committed.md')).toBe('committed here');
    expect(await svc.readFile(id('eve/both'), 'saved.md')).toBe('saved here');
    expect(await svc.readFile(id('dan/ahead'), 'local.md')).toBe('local');
    expect(await svc.readFile(id('new/unpushed'), 'fresh.md')).toBe('fresh');
    // Answered as a draft, nothing made on disk.
    await svc.getOrCreateForBranch(primaryBranch('bob/current'));
    expect(await exists(d.co('bob/current'))).toBe(false);

    // A write to each folded draft, as the boot writes: committed from the repository, with no folder made.
    const writer = step('write-each', async (ctx) => {
      for (const h of await ctx.allBranches()) {
        if (h.isProtected || !['bob/current', 'eve/both'].includes(gitBranchOf(h.name))) continue;
        await h.repoDir();
        h.write('Knowledge/after.md', `after, on ${gitBranchOf(h.name)}`);
        h.note(`After the fold-in on ${gitBranchOf(h.name)}`);
      }
      return { outcome: 'ok' };
    });
    await d.run([writer]);
    for (const b of ['bob/current', 'eve/both']) {
      expect(await show(d.upstream, `${b}:Knowledge/after.md`), b).toBe(`after, on ${b}`);
      expect(await exists(d.co(b)), b).toBe(false);
    }
    expect(await show(d.upstream, 'bob/current:Knowledge/page.md')).toBe('edited, not committed');
  }, 240_000);

  // Fixed in fab5d0547: `foldIn` pushes only a tip no `refs/remotes/origin/*` ref holds.
  it('does not bring back a draft deleted on the host from a working copy that holds nothing of its own', async () => {
    const d = await deploymentWithWorkingCopies();
    // fay's work was merged and her branch deleted on the host; her working copy holds nothing more.
    await git(d.upstream, ['update-ref', '-d', 'refs/heads/fay/clean']);
    // The release before fetched since, as it does all day: the repository knows the branch is gone.
    await git(repositoryDirOf(d.workspacesRoot), ['fetch', '--prune', '--quiet', 'origin']);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await d.run();
    expect((await git(d.upstream, ['branch', '--list', 'fay/clean'])).trim()).toBe('');
  }, 240_000);

  it('pushes a never-pushed draft only when it holds something of its own: not a clean one, but one with a commit or a saved file', async () => {
    const d = await deploymentWithWorkingCopies();
    // Made here, never pushed, holding nothing beyond the default branch's tip.
    await leftWorkingCopy(d.workspacesRoot, 'new/empty');
    // Made here, never pushed, with a commit only this working copy holds.
    await leftWorkingCopy(d.workspacesRoot, 'new/committed');
    await fs.writeFile(path.join(d.co('new/committed'), 'own.md'), 'own commit');
    await git(d.co('new/committed'), ['add', '-A']);
    await git(d.co('new/committed'), ['commit', '-qm', 'own commit, never pushed']);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await d.run();

    expect((await git(d.upstream, ['branch', '--list', 'new/empty'])).trim()).toBe('');
    expect(await exists(d.co('new/empty'))).toBe(false);
    expect(await subject(d.upstream, 'new/committed')).toBe('own commit, never pushed');
    expect(await show(d.upstream, 'new/committed:own.md')).toBe('own commit');
    expect(await exists(d.co('new/committed'))).toBe(false);
    // The dirty one of the deployment (a saved file, never pushed) is on the host as before.
    expect(await show(d.upstream, 'new/unpushed:fresh.md')).toBe('fresh');
    expect(await subject(d.upstream, 'new/unpushed')).toBe(KEEP);
  }, 240_000);
});
