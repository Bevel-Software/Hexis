import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { FloatingReads, GitDraftStore, GitStoreObjects, type DraftSaveRecord } from '../index.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * A draft with no checkout, read while the default branch moves on: a file
 * the draft did not change is the default branch's of today, a file it did
 * change is its own, and its branch stays where it is. Real git.
 */

const execFileAsync = promisify(execFile);
const KB = { kbDirName: 'knowledge-base', defaultBranch: 'main' };
const DRAFT = 'ann/draft';
const WS = encodeURIComponent(DRAFT);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' },
  });
  return stdout.toString();
}

let root: string;
let upstream: string;
let seed: string;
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

/** Write `files` in the seed clone (null removes one), commit them on `branch` and push it. */
async function commit(branch: string, message: string, files: Record<string, string | null>): Promise<string> {
  await git(seed, ['checkout', '-q', branch]);
  for (const [rel, content] of Object.entries(files)) {
    const at = path.join(seed, rel);
    if (content === null) await fs.rm(at, { recursive: true });
    else {
      await fs.mkdir(path.dirname(at), { recursive: true });
      await fs.writeFile(at, content);
    }
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', message]);
  await git(seed, ['push', '-q', 'origin', branch]);
  return (await git(seed, ['rev-parse', 'HEAD'])).trim();
}

let draftTip: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-floating-'));
  upstream = path.join(root, 'upstream.git');
  seed = path.join(root, 'seed');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  for (const [rel, content] of Object.entries({
    'roles.yaml': 'roles: {}\n',
    'Guide.md': '# Guide\n',
    'Both.md': '# Both\n',
    'Gone.md': '# Gone\n',
    'Dropped.md': '# Dropped\n',
    'Team/Alpha.md': '# Alpha\n',
  })) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), content);
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['push', '-q', 'origin', 'main']);
  await git(seed, ['branch', DRAFT]);
  // The draft changes one file, adds one, and removes one.
  draftTip = await commit(DRAFT, 'draft', { 'Both.md': '# Both, by the draft\n', 'Team/Mine.md': '# Mine\n', 'Dropped.md': null });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const repositoryDir = () => path.join(root, 'workspaces.repository', 'knowledge-base.git');
const checkoutDir = () => path.join(root, 'workspaces', WS, 'knowledge-base');
const exists = (p: string) => fs.access(p).then(() => true, () => false);

function savesTable() {
  type Row = DraftSaveRecord & { workspaceId: string; branch: string; saveId: string };
  const rows = new Map<string, Row>();
  let n = 0;
  return {
    recordMany: async (inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>) => {
      for (const r of inputs) rows.set(`${r.workspaceId} ${r.path}`, { ...r, saveId: `s${++n}` });
    },
    saveAt: async (ws: string, p: string) => rows.get(`${ws} ${p}`) ?? null,
    forget: async (ws: string, p: string) => void rows.delete(`${ws} ${p}`),
    savesOf: async (ws: string) => [...rows.values()].filter((r) => r.workspaceId === ws).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

/** A service as a deployment wires it: store reads, saves to the store, and (unless `floating` is false) drafts read over the default branch. */
function service(floating = true): WorkspaceService {
  const runner = new NodeGitRunner();
  const table = savesTable();
  const svc = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), runner);
  svc.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(runner, repositoryDir()), table);
  svc.writeDraftsToStoreWith({ store: new GitDraftStore(runner, repositoryDir()), saves: table, pluginsDir: 'Plugins' });
  if (floating) svc.readDraftsOverDefaultBranch(new FloatingReads(runner, repositoryDir()));
  return svc;
}

const read = (svc: WorkspaceService, rel: string) => svc.readFile(WS, rel).catch((e: Error & { code?: string }) => `gone: ${e.code ?? e.name}`);

/** The default branch moves on after the draft left it. */
async function mainMovesOn(): Promise<string> {
  return commit('main', 'news', {
    'Guide.md': '# Guide, as main has it now\n',
    'Both.md': '# Both, by main\n',
    'Gone.md': null,
    'Dropped.md': '# Dropped, edited on main\n',
    'News.md': '# News\n',
  });
}

describe('a draft with no checkout is read over the default branch as it stands now', () => {
  it('reads a file the draft did not change as the default branch has it today, and a file it changed as its own', async () => {
    const main = await mainMovesOn();
    const svc = service();
    // Not changed by the draft: the default branch's of today.
    expect(await read(svc, 'Guide.md')).toBe('# Guide, as main has it now\n');
    expect(await read(svc, 'News.md')).toBe('# News\n');
    expect(await read(svc, 'Gone.md')).toBe('gone: ENOENT');
    expect(await read(svc, 'Team/Alpha.md')).toBe('# Alpha\n');
    // Changed by the draft: its own, whatever the default branch did to it since.
    expect(await read(svc, 'Both.md')).toBe('# Both, by the draft\n');
    expect(await read(svc, 'Team/Mine.md')).toBe('# Mine\n');
    expect(await read(svc, 'Dropped.md')).toBe('gone: ENOENT');
    const names = ((await svc.listFilesUnder(WS, 'knowledge-base'))?.children ?? []).map((n) => n.name).sort();
    expect(names).toEqual(['Both.md', 'Guide.md', 'News.md', 'Team', 'roles.yaml']);

    // The draft's branch did not move, nothing was made on disk, and nothing was pushed.
    expect(await exists(checkoutDir())).toBe(false);
    expect((await git(upstream, ['rev-parse', `refs/heads/${DRAFT}`])).trim()).toBe(draftTip);
    expect((await git(repositoryDir(), ['rev-parse', `refs/remotes/origin/${DRAFT}`])).trim()).toBe(draftTip);
    expect((await git(upstream, ['for-each-ref', '--format=%(refname)'])).trim().split('\n').sort()).toEqual([`refs/heads/${DRAFT}`, 'refs/heads/main']);

    // It is read at a commit made for reading, of its tip and the default branch's; its own commit is still named.
    const place = await svc.readPlaceOf(WS);
    expect(place.store!.tip).toBe(draftTip);
    expect(place.store!.commit).not.toBe(draftTip);
    expect((await git(repositoryDir(), ['show', '-s', '--format=%P', place.store!.commit])).trim()).toBe(`${draftTip} ${main}`);
    // The same two tips give the same commit, to a later process too.
    expect((await service().readPlaceOf(WS)).store!.commit).toBe(place.store!.commit);
  }, 120_000);

  it('reads access rules the draft did not change as the default branch has them today', async () => {
    // The startup maintenance on a protected-only boot writes access.md on the
    // default branch; the draft never touched the file.
    await commit('main', 'access rule', { 'Team/access.md': 'read: [alice@example.com]\ndeny: [everyone]\n' });
    const svc = service();
    expect(await read(svc, 'Team/access.md')).toBe('read: [alice@example.com]\ndeny: [everyone]\n');
    // The draft's branch did not move: only its served view carries the default branch's rules.
    expect((await git(upstream, ['rev-parse', `refs/heads/${DRAFT}`])).trim()).toBe(draftTip);
  }, 120_000);

  it('reads the draft at its own commit while the default branch has nothing new, and as the default branch when it has no commit of its own', async () => {
    const svc = service();
    const place = await svc.readPlaceOf(WS);
    expect(place.store!.commit).toBe(draftTip);
    expect(place.store!.tip).toBe(draftTip);

    await git(seed, ['checkout', '-q', 'main']);
    await git(seed, ['branch', 'ann/fresh']);
    await git(seed, ['push', '-q', 'origin', 'ann/fresh']);
    const main = await mainMovesOn();
    const later = service();
    const fresh = await later.readPlaceOf(encodeURIComponent('ann/fresh'));
    expect(fresh.store!.commit).toBe(main);
    expect(fresh.store!.tip).not.toBe(main);
    expect(await later.readFile(encodeURIComponent('ann/fresh'), 'News.md')).toBe('# News\n');
  }, 120_000);

  it('reads the draft at its own commit, as before, when drafts are not read over the default branch', async () => {
    await mainMovesOn();
    const svc = service(false);
    expect(await read(svc, 'Guide.md')).toBe('# Guide\n');
    expect(await read(svc, 'News.md')).toBe('gone: ENOENT');
    expect((await svc.readPlaceOf(WS)).store!.commit).toBe(draftTip);
  }, 120_000);

  it("reads the draft's saves over it, and a save of a file the default branch changed starts from today's", async () => {
    await mainMovesOn();
    const svc = service();
    const ann = { email: 'ann@example.com', name: 'Ann' };
    // A conditional write names what the person saw: the default branch's version of today.
    await svc.writeFile(WS, 'Guide.md', '# Guide, edited in the draft\n', { author: ann, expectedContent: '# Guide, as main has it now\n' });
    expect(await read(svc, 'Guide.md')).toBe('# Guide, edited in the draft\n');
    await svc.deleteFile(WS, 'News.md', ann);
    expect(await read(svc, 'News.md')).toBe('gone: ENOENT');
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it("follows the default branch's checkout, a commit it has not pushed yet included", async () => {
    const svc = service();
    const mainDir = path.join(await svc.getWorkspacePath('main'), 'knowledge-base');
    await fs.writeFile(path.join(mainDir, 'Guide.md'), '# Guide, committed on main, not pushed\n');
    await git(mainDir, ['commit', '-qam', 'local']);
    expect(await read(svc, 'Guide.md')).toBe('# Guide, committed on main, not pushed\n');
    expect(await read(svc, 'Both.md')).toBe('# Both, by the draft\n');
  }, 120_000);

  it('reads the default branch itself as it is', async () => {
    await mainMovesOn();
    const svc = service();
    const main = await svc.readPlaceOf('main');
    expect(main.store).not.toBeNull();
    expect(main.store!.commit).toBe(main.store!.tip);
  }, 120_000);
});

describe('the commit a draft is read at', () => {
  it("gives the draft's change its place where the default branch put a file or a folder in the way", async () => {
    // The draft made a file where main later made a folder, and a folder where main later made a file.
    await commit(DRAFT, 'shapes', { Shape: 'a file, by the draft\n', 'Nest/inner.md': '# inner\n' });
    const tip = (await git(seed, ['rev-parse', 'HEAD'])).trim();
    const main = await commit('main', 'shapes on main', { 'Shape/deep.md': '# deep\n', Nest: 'a file, by main\n', 'Other.md': '# Other\n' });
    const svc = service();
    expect(await read(svc, 'Shape')).toBe('a file, by the draft\n');
    // Below a file there is nothing: the read fails as the disk fails it, not by any failure.
    expect(await read(svc, 'Shape/deep.md')).toMatch(/^gone: (ENOTDIR|ENOENT)$/);
    expect(await read(svc, 'Nest/inner.md')).toBe('# inner\n');
    expect(await read(svc, 'Other.md')).toBe('# Other\n');
    const place = await svc.readPlaceOf(WS);
    expect((await git(repositoryDir(), ['show', '-s', '--format=%P', place.store!.commit])).trim()).toBe(`${tip} ${main}`);
  }, 120_000);

  it('is the draft itself for histories that share nothing, and git that fails is said, not remembered', async () => {
    const runner = new NodeGitRunner();
    const svc = service();
    await svc.readPlaceOf(WS);
    const floating = new FloatingReads(runner, repositoryDir());
    const lone = (await git(repositoryDir(), ['commit-tree', (await git(repositoryDir(), ['rev-parse', `${draftTip}^{tree}`])).trim(), '-m', 'lone'])).trim();
    const loneTree = (await git(repositoryDir(), ['rev-parse', `${lone}^{tree}`])).trim();
    const main = (await git(repositoryDir(), ['rev-parse', 'refs/remotes/origin/main'])).trim();
    expect(await floating.at(lone, main)).toEqual({ commit: lone, tree: loneTree });
    await expect(floating.at('0'.repeat(40), main)).rejects.toThrow();
  }, 120_000);
});
