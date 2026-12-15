import { primaryBranch } from '../../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../../shared/git-branch-args.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../node-git-runner.js';
import { oneDefaultBranch, newWorkspaceService } from '../../../../__tests__/workspace-service.js';
import { realGitService, realVersionControlHooks } from '../../../../__tests__/real-version-control.js';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { FloatingReads, GitStoreObjects, type WorkspaceService } from '../../../workspace/index.js';

/**
 * A draft page's branch status and branch list, for a draft with no checkout:
 * the answers its checkout gives, with no checkout made. Other drafts, one
 * of them checked out, are in the list too. Real git.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
// Sorts between the other branches, so the listing's order (its own branch first) is seen.
const DRAFT = primaryBranch('nina/draft');
const WS = encodeURIComponent(DRAFT);

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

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
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'git-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', primaryBranch('main'), upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', primaryBranch('main')]);
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', primaryBranch('main')]);
  for (const branch of [DRAFT, primaryBranch('bob/other'), primaryBranch('zed/last')]) {
    await git(seed, ['checkout', '-q', '-b', branch, primaryBranch('main')]);
    await fs.writeFile(path.join(seed, `${branch.replace('/', '-')}.md`), `# ${branch}\n`);
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', branch]);
  }
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', primaryBranch('main'), DRAFT, primaryBranch('bob/other'), primaryBranch('zed/last')]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function services(floating = false) {
  const ws: WorkspaceService = newWorkspaceService(path.join(root, 'workspaces'), upstream, { kbDirName: KB_DIR, ...oneDefaultBranch(primaryBranch('main')) }, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git')));
  // As a deployment reads a draft: over the default branch as it stands now.
  if (floating) ws.readDraftsOverDefaultBranch(new FloatingReads(new NodeGitRunner(), path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git')));
  const gitService = realGitService(ws, realVersionControlHooks(), testKbContext({ kbDirName: KB_DIR }));
  gitService.readCheckoutlessFromStore();
  return { ws, gitService };
}

const checkoutDir = () => path.join(root, 'workspaces', WS, KB_DIR);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

describe('a file\'s history on a draft with no checkout', () => {
  it('answers as on its checkout, from the draft\'s commit and never the repository\'s HEAD, and makes no checkout', async () => {
    const seed = path.join(root, 'seed');
    // Two more saves of one file on the draft, and one on main the draft does not have.
    await git(seed, ['checkout', '-q', DRAFT]);
    for (const text of ['# v2\n', '# v3\n']) {
      await fs.writeFile(path.join(seed, 'Page.md'), text);
      await git(seed, ['add', '-A']);
      await git(seed, ['commit', '-qm', `page ${text.trim()}`]);
    }
    await git(seed, ['checkout', '-q', primaryBranch('main')]);
    await fs.writeFile(path.join(seed, 'Page.md'), '# only on main\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'main page']);
    const mainOnly = (await git(seed, ['rev-parse', 'HEAD'])).trim();
    await git(seed, ['push', '-q', 'origin', primaryBranch('main'), DRAFT]);
    const draftShas = (await git(seed, ['log', '--format=%H', DRAFT, '--', 'Page.md'])).trim().split('\n');

    const { ws, gitService } = services();
    await ws.getOrCreateForBranch(primaryBranch('main'));
    // Where git's default branch is `main`, the repository's HEAD names it: an answer read from HEAD is main's.
    await git(root, ['-C', path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git'), 'symbolic-ref', 'HEAD', 'refs/heads/main']);

    const history = async () => {
      const settle = <T>(p: Promise<T>) => p.then((v) => ({ ok: v }), (e: Error) => ({ err: e.name }));
      return {
        log: await gitService.logForFile(WS, `${KB_DIR}/Page.md`),
        at: await gitService.fileContentsAtCommit(WS, `${KB_DIR}/Page.md`, draftShas[0]!),
        patch: await gitService.diffFileAtCommit(WS, `${KB_DIR}/Page.md`, draftShas[1]!),
        offBranch: await settle(gitService.fileContentsAtCommit(WS, `${KB_DIR}/Page.md`, mainOnly)),
        // Since where the file has held its content: what dates a personal tool's claim to a namespace.
        held: await gitService.heldSince(WS, 'Page.md', (content) => content.startsWith('# v')),
      };
    };
    const fromStore = await history();
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.log.map((c) => c.sha)).toEqual(draftShas);
    expect(fromStore.at).toEqual({ baseline: '# v2\n', current: '# v3\n' });
    expect(fromStore.offBranch).toEqual({ err: 'VersionNotOnBranchError' });
    expect(fromStore.held).toEqual(expect.any(Number));

    // A draft has no working copy: opening it makes none, and the answers are the same.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore).toEqual(await history());
  }, 120_000);
});

describe('a draft read over the default branch as it stands now keeps its own history', () => {
  it("reads its files with the default branch's news, and its history, versions and status from its own commit", async () => {
    const seed = path.join(root, 'seed');
    await git(seed, ['checkout', '-q', DRAFT]);
    await fs.writeFile(path.join(seed, 'Page.md'), '# by the draft\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'page']);
    const draftTip = (await git(seed, ['rev-parse', 'HEAD'])).trim();
    await git(seed, ['checkout', '-q', primaryBranch('main')]);
    await fs.writeFile(path.join(seed, 'News.md'), '# news on main\n');
    await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n# edited on main\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'main news']);
    const mainOnly = (await git(seed, ['rev-parse', 'HEAD'])).trim();
    await git(seed, ['push', '-q', 'origin', primaryBranch('main'), DRAFT]);

    const { ws, gitService } = services(true);
    await ws.getOrCreateForBranch(primaryBranch('main'));
    // The files are read with the default branch's news.
    expect(await ws.readFile(WS, 'News.md')).toBe('# news on main\n');
    expect(await ws.readFile(WS, 'Page.md')).toBe('# by the draft\n');
    const place = await ws.readPlaceOf(WS);
    expect(place.store!.commit).not.toBe(draftTip);
    expect(place.store!.tip).toBe(draftTip);

    // Its history is its own: the default branch's commit is not on it, nor is the commit it is read at.
    expect(await gitService.logForFile(WS, `${KB_DIR}/roles.yaml`)).toHaveLength(1);
    expect((await gitService.logForFile(WS, `${KB_DIR}/Page.md`)).map((c) => c.sha)).toEqual([draftTip]);
    await expect(gitService.fileContentsAtCommit(WS, `${KB_DIR}/News.md`, mainOnly)).rejects.toMatchObject({ name: 'VersionNotOnBranchError' });
    // Its status is the one its checkout would give: on its own branch, at its published tip.
    expect(await gitService.status(WS)).toEqual({ branch: DRAFT, hasUpstream: true, unmergedFromUpstream: false });
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);
});

describe('branch status and branch list of a draft with no checkout', () => {
  it('answer as its checkout answers, and make no checkout', async () => {
    const { ws, gitService } = services();
    // As on a deployment: the default branch and another draft have checkouts.
    await ws.getOrCreateForBranch(primaryBranch('main'));
    await ws.getOrCreateForBranch(primaryBranch('bob/other'));

    const answers = async () => ({ status: await gitService.status(WS), counts: await gitService.branchCounts(WS), branches: await gitService.listBranches(WS) });
    const fromStore = await answers();
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.status).toEqual({ branch: DRAFT, hasUpstream: true, unmergedFromUpstream: false });
    expect(fromStore.counts).toEqual({ ahead: 0, behind: 0 });
    expect(fromStore.branches.map((b) => b.name)).toEqual(expect.arrayContaining([primaryBranch('main'), DRAFT, primaryBranch('bob/other'), primaryBranch('zed/last')]));

    // A draft has no working copy: opening it makes none, and the answers are the same.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore).toEqual(await answers());
  }, 120_000);
});

describe('the history of a binary file on a draft with no checkout', () => {
  it('serves the bytes of each side of a save exactly, and makes no checkout', async () => {
    const seed = path.join(root, 'seed');
    const v1 = Buffer.from([0, 1, 2, 255, 254, 10, 13, 0]);
    const v2 = Buffer.from([0, 9, 8, 7, 0, 13, 10, 255]);
    await git(seed, ['checkout', '-q', DRAFT]);
    for (const bytes of [v1, v2]) {
      await fs.writeFile(path.join(seed, 'blob.bin'), bytes);
      await git(seed, ['add', '-A']);
      await git(seed, ['commit', '-qm', 'blob']);
    }
    await git(seed, ['rm', '-q', 'blob.bin']);
    await git(seed, ['commit', '-qm', 'no blob']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    const [removed, second, first] = (await git(seed, ['log', '--format=%H', DRAFT, '--', 'blob.bin'])).trim().split('\n');

    const { ws, gitService } = services();
    await ws.getOrCreateForBranch(primaryBranch('main'));
    const bytesOf = async () => {
      const read = async (sha: string, side: 'after' | 'before') => {
        const got = await gitService.fileBytesAtCommit(WS, `${KB_DIR}/blob.bin`, sha, side);
        return got && { hex: got.bytes.toString('hex'), blobId: got.blobId };
      };
      return {
        first: await read(first!, 'after'),
        second: await read(second!, 'after'),
        secondBefore: await read(second!, 'before'),
        removed: await read(removed!, 'after'),
        removedBefore: await read(removed!, 'before'),
      };
    };
    const fromStore = await bytesOf();
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.first?.hex).toBe(v1.toString('hex'));
    expect(fromStore.second?.hex).toBe(v2.toString('hex'));
    expect(fromStore.secondBefore?.hex).toBe(v1.toString('hex'));
    expect(fromStore.removed).toBeNull();
    expect(fromStore.removedBefore?.hex).toBe(v2.toString('hex'));

    // A draft has no working copy: opening it makes none, and the answers are the same.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore).toEqual(await bytesOf());
  }, 120_000);
});
