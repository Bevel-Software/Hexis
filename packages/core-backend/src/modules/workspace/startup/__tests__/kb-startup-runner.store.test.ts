import { gitBranchOf } from '../../../../shared/workspace-id.js';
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
import { newKbStartupRunner } from '../../../../__tests__/workspace-service.js';
import type { OnServerStart, ServerStartContext, StepResult } from '../on-server-start.js';
import { StartupFs } from '../startup-fs.js';
import { GitStoreObjects } from '../store-tree.js';
import { GroupsToPluginsStep } from '../steps/groups-to-plugins.step.js';
import { PluginManifestsStep } from '../steps/plugin-manifests.step.js';
import { PluginDisplayNamesStep } from '../steps/plugin-display-names.step.js';

/**
 * The startup phase with a draft that has no working copy: the draft is read
 * from the repository, its changes are committed from there, and no checkout
 * of it is made. What lands on the remote must be exactly what the phase
 * lands for the same draft read from a checkout: the core steps are run over
 * the same knowledge base both ways and the trees compared. Real git.
 */

const execFileAsync = promisify(execFile);
const credentials = gitCredentials('x-access-token', () => null);
const kbContext = testKbContext();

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

/** A draft still on the Groups layout: every core step has something to do on it. */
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

/** A draft on the current layout, still missing what the later steps add. */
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

function coreSteps(disk: ReturnType<typeof realDisk> | StartupFs): OnServerStart[] {
  return [
    new GroupsToPluginsStep(disk, kbContext),
    new PluginManifestsStep(disk, kbContext),
    new PluginDisplayNamesStep(disk, kbContext),
  ];
}

function makeRunner(
  upstream: string,
  workspacesRoot: string,
  steps: OnServerStart[],
  extra: { startupFs?: StartupFs; gitRunner?: IGitRunner; draftCheckouts?: { inUse(id: string): Promise<boolean>; forget(id: string): void } } = {},
) {
  return newKbStartupRunner({
    gitRunner: extra.gitRunner ?? new NodeGitRunner(undefined, credentials),
    kbRepoUrl: () => upstream,
    workspacesRoot,
    setAsideRoot: path.join(root, 'set-aside'),
    kbDirName: 'knowledge-base',
    templateDir: path.join(root, 'template'),
    defaultBranch: () => primaryBranch(DEFAULT_BRANCH),
    protectedBranches: () => PROTECTED.map(primaryBranch),
    unfinishedCloneQuietMs: 0,
    steps,
    buildSeedTree: async () => [],
    ...(extra.startupFs ? { startupFs: extra.startupFs, storeObjects: (dir: string) => new GitStoreObjects(extra.gitRunner ?? new NodeGitRunner(undefined, credentials), dir) } : {}),
    ...(extra.draftCheckouts ? { draftCheckouts: extra.draftCheckouts } : {}),
  });
}

const checkoutOf = (workspacesRoot: string, branch: string) => path.join(workspacesRoot, primaryWorkspaceId(branch), 'knowledge-base');
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const tip = async (upstream: string, branch: string) => (await git(upstream, ['rev-parse', branch])).trim();

function step(name: string, run: (ctx: ServerStartContext) => Promise<StepResult>): OnServerStart {
  return { name, run };
}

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

  it('reads a draft that has a working copy from it, as before, and leaves the others to the repository', async () => {
    const { upstream } = await seedRemote('mixed');
    const workspacesRoot = path.join(root, 'ws');
    // A boot without the store makes a checkout of every branch: bob's is kept, alice's goes.
    await makeRunner(upstream, workspacesRoot, [step('open-all', async (ctx) => {
      for (const h of await ctx.allBranches()) await h.repoDir();
      return { outcome: 'ok' };
    })]).runAll();
    await git(path.join(`${workspacesRoot}.repository`, '.kb-repositories', 'primary', 'knowledge-base.git'), ['worktree', 'remove', '--force', checkoutOf(workspacesRoot, 'alice/legacy')]);

    const startupFs = new StartupFs(realDisk());
    const seen: Record<string, string> = {};
    const writer = step('write-each', async (ctx) => {
      for (const h of await ctx.allBranches()) {
        if (h.isProtected) continue;
        seen[gitBranchOf(h.name)] = await h.repoDir();
        h.write('Knowledge/boot.md', `written on ${gitBranchOf(h.name)}`);
        h.note(`Boot note on ${gitBranchOf(h.name)}`);
      }
      return { outcome: 'ok' };
    });
    await makeRunner(upstream, workspacesRoot, [writer], { startupFs }).runAll();

    // bob/current was read from its checkout, which now holds the commit, as a checkout's commit always has.
    expect(seen['bob/current']).toBe(checkoutOf(workspacesRoot, 'bob/current'));
    expect((await git(checkoutOf(workspacesRoot, 'bob/current'), ['rev-parse', 'HEAD'])).trim()).toBe(await tip(upstream, 'bob/current'));
    // alice/legacy was read from the repository, under a root no folder is at, and got no checkout back.
    expect(seen['alice/legacy']).not.toBe(checkoutOf(workspacesRoot, 'alice/legacy'));
    expect(await exists(seen['alice/legacy']!)).toBe(false);
    expect(await exists(checkoutOf(workspacesRoot, 'alice/legacy'))).toBe(false);
    for (const draft of Object.keys(DRAFTS)) {
      expect(await git(upstream, ['show', `${draft}:Knowledge/boot.md`]), draft).toBe(`written on ${draft}`);
      expect((await git(upstream, ['log', '-1', '--format=%s', draft])).trim(), draft).toBe(`Boot note on ${draft}`);
    }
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

describe('the one-time removal of draft checkouts (KB_REMOVE_DRAFT_CHECKOUTS=1)', () => {
  const openAll = step('open-all', async (ctx) => {
    for (const h of await ctx.allBranches()) await h.repoDir();
    return { outcome: 'ok' };
  });

  /**
   * A remote with a draft for every reason a checkout must stay, and one that
   * may go; every branch checked out by a boot of the release before.
   */
  async function deploymentWithCheckouts() {
    const { upstream, seed } = await seedRemote('removal');
    const extra = ['dan/ahead', 'eve/queued', 'fay/ignored', 'gil/untracked', 'hal/emptytmp', 'ivy/linkedtmp'];
    for (const draft of extra) {
      await git(seed, ['checkout', '-q', '-b', draft, DEFAULT_BRANCH]);
      if (draft === 'fay/ignored') {
        await fs.writeFile(path.join(seed, '.gitignore'), '*.log\n');
        await git(seed, ['add', '-A']);
        await git(seed, ['commit', '-qm', 'ignore logs']);
      }
    }
    await git(seed, ['checkout', '-q', DEFAULT_BRANCH]);
    await git(seed, ['push', '-q', 'origin', ...extra]);
    const workspacesRoot = path.join(root, 'ws');
    await makeRunner(upstream, workspacesRoot, [openAll]).runAll();
    const co = (b: string) => checkoutOf(workspacesRoot, b);
    // bob: a file saved and not committed.
    await fs.writeFile(path.join(co('bob/current'), 'Knowledge/page.md'), 'edited, not committed');
    // dan: a commit only this checkout holds.
    await fs.writeFile(path.join(co('dan/ahead'), 'local.md'), 'local');
    await git(co('dan/ahead'), ['add', '-A']);
    await git(co('dan/ahead'), ['commit', '-qm', 'local only']);
    // fay: a file git ignores; gil: one it does not know.
    await fs.writeFile(path.join(co('fay/ignored'), 'run.log'), 'a log');
    await fs.writeFile(path.join(co('gil/untracked'), 'new.md'), 'new');
    // A file staged beside alice's checkout, which goes, in its workspace's `tmp/`.
    await fs.mkdir(path.join(path.dirname(co('alice/legacy')), 'tmp', 'owner-1'), { recursive: true });
    await fs.writeFile(path.join(path.dirname(co('alice/legacy')), 'tmp', 'owner-1', 'staged.txt'), 'staged');
    // hal's `tmp/` as the tmp sweeper leaves it once emptied: folders, no files.
    await fs.mkdir(path.join(path.dirname(co('hal/emptytmp')), 'tmp', 'owner-1'), { recursive: true });
    // ivy's `tmp` is a link to an empty folder outside the workspace, which no clean-up may touch.
    await fs.mkdir(path.join(root, 'outside', 'empty'), { recursive: true });
    await fs.symlink(path.join(root, 'outside'), path.join(path.dirname(co('ivy/linkedtmp')), 'tmp'), 'junction');
    return { upstream, workspacesRoot, co };
  }

  const withFlag = async (run: () => Promise<void>) => {
    process.env.KB_REMOVE_DRAFT_CHECKOUTS = '1';
    try {
      await run();
    } finally {
      delete process.env.KB_REMOVE_DRAFT_CHECKOUTS;
    }
  };

  it('removes the checkout of a draft that holds nothing the repository does not, and keeps every other', async () => {
    const { upstream, workspacesRoot, co } = await deploymentWithCheckouts();
    const tips = Object.fromEntries(await Promise.all(['alice/legacy', 'bob/current', 'dan/ahead', 'eve/queued', 'fay/ignored', 'gil/untracked', 'hal/emptytmp', 'ivy/linkedtmp'].map(async (b) => [b, await tip(upstream, b)] as const)));
    const forgotten: string[] = [];
    const startupFs = new StartupFs(realDisk());
    const seen: Record<string, string> = {};
    const reader = step('read', async (ctx) => {
      for (const h of await ctx.allBranches()) seen[gitBranchOf(h.name)] = await startupFs.readTextFile(path.join(await h.repoDir(), 'marker.txt'));
      return { outcome: 'ok' };
    });
    await withFlag(() =>
      makeRunner(upstream, workspacesRoot, [reader], {
        startupFs,
        draftCheckouts: { inUse: async (id) => id === primaryWorkspaceId('eve/queued'), forget: (id) => void forgotten.push(id) },
      }).runAll(),
    );

    expect(await exists(co('alice/legacy'))).toBe(false);
    expect(await exists(co('hal/emptytmp'))).toBe(false);
    // A workspace folder holding staged files keeps them, and itself; one whose `tmp/` holds only empty folders goes.
    expect(await fs.readFile(path.join(path.dirname(co('alice/legacy')), 'tmp', 'owner-1', 'staged.txt'), 'utf8')).toBe('staged');
    expect(await exists(path.dirname(co('hal/emptytmp')))).toBe(false);
    // A linked `tmp/` is not followed: what it leads to stays, and so does the workspace folder holding the link.
    expect(await exists(co('ivy/linkedtmp'))).toBe(false);
    expect(await exists(path.join(root, 'outside', 'empty'))).toBe(true);
    expect(await exists(path.dirname(co('ivy/linkedtmp')))).toBe(true);
    expect(forgotten.sort()).toEqual([primaryWorkspaceId('alice/legacy'), primaryWorkspaceId('hal/emptytmp'), primaryWorkspaceId('ivy/linkedtmp')]);
    // Each reason to stay keeps its checkout, with what it held.
    expect(await fs.readFile(path.join(co('bob/current'), 'Knowledge/page.md'), 'utf8')).toBe('edited, not committed');
    expect((await git(co('dan/ahead'), ['log', '-1', '--format=%s'])).trim()).toBe('local only');
    expect(await exists(co('eve/queued'))).toBe(true);
    expect(await fs.readFile(path.join(co('fay/ignored'), 'run.log'), 'utf8')).toBe('a log');
    expect(await fs.readFile(path.join(co('gil/untracked'), 'new.md'), 'utf8')).toBe('new');
    for (const branch of PROTECTED) expect(await exists(co(branch)), branch).toBe(true);
    // The removed draft was read from the repository in the same start, as every other draft was read.
    expect(seen['alice/legacy']).toBe('seeded');
    // Nothing on the remote moved.
    for (const [b, t] of Object.entries(tips)) expect(await tip(upstream, b), b).toBe(t);

    // A later start of the release before opens the draft again: its checkout is made at its tip.
    await makeRunner(upstream, workspacesRoot, [openAll]).runAll();
    expect((await git(co('alice/legacy'), ['rev-parse', 'HEAD'])).trim()).toBe(tips['alice/legacy']);
  }, 240_000);

  it('keeps every checkout whose use cannot be checked, and the start goes on', async () => {
    const { upstream, workspacesRoot, co } = await deploymentWithCheckouts();
    const startupFs = new StartupFs(realDisk());
    const broken = { inUse: async () => { throw new Error('the queue could not be read'); }, forget: () => undefined };
    await withFlag(() => makeRunner(upstream, workspacesRoot, [openAll], { startupFs, draftCheckouts: broken }).runAll());
    for (const b of ['alice/legacy', 'hal/emptytmp']) expect(await exists(co(b)), b).toBe(true);
  }, 240_000);

  it('removes nothing when the repository cannot be fetched', async () => {
    const { upstream, workspacesRoot, co } = await deploymentWithCheckouts();
    const startupFs = new StartupFs(realDisk());
    const inUse = { inUse: async () => false, forget: () => undefined };
    // The remote is gone: whatever else the start does, no checkout is removed.
    await fs.rename(upstream, `${upstream}.gone`);
    await withFlag(() => makeRunner(upstream, workspacesRoot, [openAll], { startupFs, draftCheckouts: inUse }).runAll().catch(() => undefined));
    for (const b of ['alice/legacy', 'hal/emptytmp']) expect(await exists(co(b)), b).toBe(true);
  }, 240_000);

  it('removes nothing without the setting, and nothing without a way to tell whether a checkout is in use', async () => {
    const { upstream, workspacesRoot, co } = await deploymentWithCheckouts();
    const startupFs = new StartupFs(realDisk());
    const inUse = { inUse: async () => false, forget: () => undefined };
    await makeRunner(upstream, workspacesRoot, [openAll], { startupFs, draftCheckouts: inUse }).runAll();
    expect(await exists(co('alice/legacy'))).toBe(true);
    await withFlag(() => makeRunner(upstream, workspacesRoot, [openAll], { startupFs }).runAll());
    expect(await exists(co('alice/legacy'))).toBe(true);
  }, 240_000);
});
