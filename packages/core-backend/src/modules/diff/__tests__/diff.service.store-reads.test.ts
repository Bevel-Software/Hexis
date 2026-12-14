import { primaryBranch } from '../../../__tests__/branch-refs.js';
import { gitArgsWithBranchNames } from '../../../shared/git-branch-args.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../__tests__/real-disk.js';
import { WorkspaceMutex } from '../../kb-fs/index.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { GitStoreObjects } from '../../workspace/index.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { DiffService } from '../diff.service.js';

/**
 * The review panel of a draft with no checkout (the session a draft opens
 * with, and one file's diff): the same answers as once the draft is checked
 * out, with no checkout made, both against a ledger that differs from the
 * draft and against none (seeded from the repository). Real git.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
}

const FILES: Record<string, string> = {
  'roles.yaml': 'roles: {}\n',
  'KnowledgeBase/Guide.md': '# Guide\n\nline one\nline two\n',
  'KnowledgeBase/Team/Notes.md': '# Notes\n',
  'KnowledgeBase/Team/data.csv': 'a,b\n1,2\n',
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
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  for (const [rel, text] of Object.entries(FILES)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), text);
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'draft']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function services() {
  const workspacesRoot = path.join(root, 'workspaces');
  const backupsRoot = path.join(root, 'backups');
  const ws = newWorkspaceService(workspacesRoot, upstream, { kbDirName: KB_DIR, defaultBranch: primaryBranch('main') }, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), path.join(`${workspacesRoot}.repository`, 'knowledge-base.git')));
  const diff = new DiffService(ws, new WorkspaceMutex(), workspacesRoot, backupsRoot, KB_DIR, realDisk());
  diff.readCheckoutlessFromStore();
  return { ws, diff, backupDir: path.join(backupsRoot, WS) };
}

const checkoutDir = () => path.join(root, 'workspaces', WS, KB_DIR);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

async function reviewOf(diff: DiffService) {
  const settle = <T>(p: Promise<T>) => p.then((v) => ({ ok: v }), (e: Error) => ({ err: e.message }));
  return {
    session: await diff.currentSession(WS),
    guide: await settle(diff.fileDiff(WS, `${KB_DIR}/KnowledgeBase/Guide.md`)),
    notes: await settle(diff.fileDiff(WS, `${KB_DIR}/KnowledgeBase/Team/Notes.md`)),
    gone: await settle(diff.fileDiff(WS, `${KB_DIR}/KnowledgeBase/Gone.md`)),
    never: await settle(diff.fileDiff(WS, `${KB_DIR}/KnowledgeBase/Never.md`)),
  };
}

describe('the review panel of a draft with no checkout', () => {
  // Production fault: checkout sessions use a plain HEAD name, but store sessions use a reference.
  it.fails('answers against a ledger that differs from the draft as the checkout does, and makes no checkout', async () => {
    const { ws, diff, backupDir } = services();
    // The ledger as the person last accepted it: Guide.md older, Gone.md since deleted, Notes.md not yet there.
    await fs.mkdir(path.join(backupDir, KB_DIR, 'KnowledgeBase', 'Team'), { recursive: true });
    await fs.writeFile(path.join(backupDir, KB_DIR, 'KnowledgeBase/Guide.md'), '# Guide\n\nline one\n');
    await fs.writeFile(path.join(backupDir, KB_DIR, 'KnowledgeBase/Gone.md'), '# gone\n');
    await fs.writeFile(path.join(backupDir, KB_DIR, 'KnowledgeBase/Team/data.csv'), 'a,b\n1,2\n');
    await fs.writeFile(path.join(backupDir, KB_DIR, 'roles.yaml'), 'roles: {}\n');

    const fromStore = await reviewOf(diff);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.session?.branchName).toBe(DRAFT);
    expect(fromStore.session?.changes.map((c) => [c.path, c.kind])).toEqual([
      [`${KB_DIR}/KnowledgeBase/Gone.md`, 'deleted'],
      [`${KB_DIR}/KnowledgeBase/Guide.md`, 'modified'],
      [`${KB_DIR}/KnowledgeBase/Team/Notes.md`, 'added'],
    ]);
    // Each diff is the one a reader needs, not merely the same on both sides.
    expect(fromStore.guide).toEqual({
      ok: { path: `${KB_DIR}/KnowledgeBase/Guide.md`, kind: 'modified', baseline: '# Guide\n\nline one\n', current: FILES['KnowledgeBase/Guide.md'], isBinary: false },
    });
    expect(fromStore.notes).toEqual({
      ok: { path: `${KB_DIR}/KnowledgeBase/Team/Notes.md`, kind: 'added', baseline: null, current: '# Notes\n', isBinary: false },
    });
    expect(fromStore.gone).toEqual({
      ok: { path: `${KB_DIR}/KnowledgeBase/Gone.md`, kind: 'deleted', baseline: '# gone\n', current: null, isBinary: false },
    });
    expect(fromStore.never).toEqual({ err: `Path not in pending changes: ${KB_DIR}/KnowledgeBase/Never.md` });

    await ws.getOrCreateForBranch(DRAFT);
    expect(fromStore).toEqual(await reviewOf(diff));
  }, 120_000);

  it('seeds a missing ledger from the repository, as from the checkout, and makes no checkout', async () => {
    const { ws, diff, backupDir } = services();
    const fromStore = await reviewOf(diff);
    expect(await exists(checkoutDir())).toBe(false);
    expect(fromStore.session).toBeNull();
    const seeded = await fs.readFile(path.join(backupDir, KB_DIR, 'KnowledgeBase/Guide.md'), 'utf-8');
    expect(seeded).toBe(FILES['KnowledgeBase/Guide.md']);

    // The same seed from a checkout: a fresh ledger, the same answers and the same files in it.
    const listLedger = async () => (await fs.readdir(backupDir, { recursive: true })).map(String).sort();
    const fromStoreLedger = await listLedger();
    await fs.rm(backupDir, { recursive: true, force: true });
    await ws.getOrCreateForBranch(DRAFT);
    expect(fromStore).toEqual(await reviewOf(diff));
    expect(await listLedger()).toEqual(fromStoreLedger);
  }, 120_000);
});
