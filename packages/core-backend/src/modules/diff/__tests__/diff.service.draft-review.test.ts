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
import { DraftWriter, FloatingReads, GitDraftStore, GitStoreObjects, type DraftReviewSink, type DraftSaveRecord } from '../../workspace/index.js';
import { oneDefaultBranch, newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { DiffService, type DraftReviewRows } from '../diff.service.js';
import { isDiffable } from '../diff.config.js';

/**
 * The review of a draft with no checkout: a row per file an agent changed,
 * holding what it was before, instead of a copy of every file. Only a file
 * with a row is a change to review, so what the default branch changes under
 * the draft never is one. Real git; the rows are held in a list with the
 * table's rules (`DraftReviewLedger`'s own test runs it against Postgres).
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
const DRAFT = primaryBranch('ann/draft');
const WS = encodeURIComponent(DRAFT);
const ANN = { email: 'ann@example.com', name: 'Ann' };
const K = `${KB_DIR}/KnowledgeBase`;

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', gitArgsWithBranchNames('primary', args), { cwd, env })).stdout.toString();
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

async function commit(branch: string, files: Record<string, string>): Promise<void> {
  await git(seed, ['checkout', '-q', branch]);
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await fs.writeFile(path.join(seed, rel), text);
  }
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', `on ${branch}`]);
  await git(seed, ['push', '-q', 'origin', branch]);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'diff-draft-review-'));
  upstream = path.join(root, 'upstream.git');
  seed = path.join(root, 'seed');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await fs.writeFile(path.join(seed, 'roles.yaml'), 'roles: {}\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'roles']);
  await commit('main', {
    'KnowledgeBase/Guide.md': '# Guide\n\nline one\n',
    'KnowledgeBase/Old.md': '# Old\n',
    'KnowledgeBase/Other.md': '# Other\n',
    'KnowledgeBase/data.csv': 'a,b\n',
  });
  await git(seed, ['branch', DRAFT]);
  await commit(DRAFT, { 'KnowledgeBase/Mine.md': '# Mine\n' });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const repositoryDir = () => path.join(root, 'workspaces.repository', '.kb-repositories', 'primary', 'knowledge-base.git');
const exists = (p: string) => fs.access(p).then(() => true, () => false);

/** What outlives a process: the saves and the review rows, with their tables' rules. */
function tables() {
  type Save = DraftSaveRecord & { workspaceId: string; branch: string; saveId: string };
  const saves = new Map<string, Save>();
  const rows = new Map<string, { blobId: string | null; notedAt: Date; stamp: number }>();
  /** The table's clock, as a count: each change of a row is later than every `clock()` read before it. */
  let tick = 0;
  let n = 0;
  const store = () => new GitDraftStore(new NodeGitRunner(), repositoryDir());
  const objects = () => new GitStoreObjects(new NodeGitRunner(), repositoryDir());
  /** The rows are this draft's: a caller that names another draft (a row leaking between drafts) fails the test. */
  const own = (ws: string) => {
    if (decodeURIComponent(ws) !== DRAFT) throw new Error(`the review ledger was asked of another draft: ${ws}`);
  };
  const review: DraftReviewSink & DraftReviewRows = {
    noteBefore: async (ws, entries) => {
      own(ws);
      const made: string[] = [];
      for (const e of entries) {
        if (!isDiffable(e.path)) continue;
        const held = rows.get(e.path);
        // A row that stands is stamped as changed again, as the table's is.
        if (held) {
          held.stamp = ++tick;
          continue;
        }
        rows.set(e.path, { blobId: e.before === null ? null : await store().putContent(e.before), notedAt: new Date(), stamp: ++tick });
        made.push(e.path);
      }
      return made;
    },
    // Only the rows no agent changed again since `asOf`, as the table's `confirm` removes them.
    confirm: async (ws, paths, asOf?: { readonly at: string }) => {
      own(ws);
      for (const p of paths) if (asOf === undefined || (rows.get(p)?.stamp ?? 0) <= Number(asOf.at)) rows.delete(p);
    },
    clock: async () => ({ at: String(tick) }),
    rows: async (ws) => (own(ws), new Map(rows)),
    before: async (ws, p) => {
      own(ws);
      const row = rows.get(p);
      return row ? { before: row.blobId === null ? null : await objects().blob(row.blobId) } : undefined;
    },
    bytesOf: (id) => objects().blob(id),
    clear: async (ws) => (own(ws), rows.clear()),
  };
  return {
    rows,
    review,
    saves: {
      recordMany: async (inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>) => {
        for (const r of inputs) saves.set(`${r.workspaceId} ${r.path}`, { ...r, saveId: `s${++n}` });
      },
      saveAt: async (ws: string, p: string) => saves.get(`${ws} ${p}`) ?? null,
      forget: async (ws: string, p: string) => void saves.delete(`${ws} ${p}`),
      savesOf: async (ws: string) => [...saves.values()].filter((r) => r.workspaceId === ws).sort((a, b) => (a.path < b.path ? -1 : 1)),
    },
  };
}

/** A process: the workspace and review services over what `kept` holds. */
function services(kept: ReturnType<typeof tables>) {
  const runner = new NodeGitRunner();
  const workspacesRoot = path.join(root, 'workspaces');
  const ws = newWorkspaceService(workspacesRoot, upstream, { kbDirName: KB_DIR, ...oneDefaultBranch(primaryBranch('main')) }, realDisk(), runner);
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(runner, repositoryDir()), kept.saves);
  const deps = { store: new GitDraftStore(runner, repositoryDir()), saves: kept.saves, pluginsDir: 'Plugins', review: kept.review };
  ws.writeDraftsToStoreWith(deps);
  ws.readDraftsOverDefaultBranch(new FloatingReads(runner, repositoryDir()));
  const diff = new DiffService(ws, new WorkspaceMutex(), workspacesRoot, path.join(root, 'backups'), KB_DIR, realDisk());
  diff.readCheckoutlessFromStore();
  diff.reviewDraftsWith(kept.review);
  /** An agent's change of files of the draft (null removes one), as its filesystem records it. */
  const agent = async (files: Record<string, string | null>) => {
    const place = (await ws.storeWritePlaceOf(WS))!;
    const writer = new DraftWriter({ workspaceId: WS, branch: DRAFT, repoDir: place.repoDir, read: place.read }, deps, 'agent');
    const changes = [];
    for (const [rel, text] of Object.entries(files)) {
      const abs = path.join(place.repoDir, rel);
      const now = await writer.at(abs, rel);
      changes.push({ abs, bytes: text === null ? null : Buffer.from(text), mode: text === null ? null : '100644', before: now.bytes });
    }
    await writer.record(changes, ANN);
  };
  const pending = async () => ((await diff.currentSession(WS))?.changes ?? []).map((c) => `${c.kind} ${c.path}`);
  return { ws, diff, agent, pending };
}

const nothingOnDisk = async () =>
  !(await exists(path.join(root, 'workspaces', WS, KB_DIR))) && !(await exists(path.join(root, 'backups', WS)));

describe('the review of a draft with no checkout', () => {
  it("shows what an agent changed against what it was before, and nothing the default branch changed", async () => {
    const kept = tables();
    const { diff, agent, pending } = services(kept);
    expect(await pending()).toEqual([]);

    await agent({
      'KnowledgeBase/Guide.md': '# Guide\n\nline one\nline two, by the agent\n',
      'KnowledgeBase/New.md': '# New, by the agent\n',
      'KnowledgeBase/Old.md': null,
      // Not a file the review shows.
      'KnowledgeBase/data.csv': 'a,b\n1,2\n',
    });
    expect(await pending()).toEqual([`modified ${K}/Guide.md`, `added ${K}/New.md`, `deleted ${K}/Old.md`]);
    // A row of a file the review does not show (from a rule since changed) is not listed either.
    kept.rows.set('KnowledgeBase/data.csv', { blobId: null, notedAt: new Date(), stamp: 0 });
    expect(await pending()).toHaveLength(3);
    kept.rows.delete('KnowledgeBase/data.csv');
    expect(await diff.fileDiff(WS, `${K}/Guide.md`)).toEqual({
      path: `${K}/Guide.md`,
      kind: 'modified',
      baseline: '# Guide\n\nline one\n',
      current: '# Guide\n\nline one\nline two, by the agent\n',
      isBinary: false,
    });
    expect(await diff.fileDiff(WS, `${K}/New.md`)).toMatchObject({ kind: 'added', baseline: null, current: '# New, by the agent\n' });
    expect(await diff.fileDiff(WS, `${K}/Old.md`)).toMatchObject({ kind: 'deleted', baseline: '# Old\n', current: null });
    // A file nobody changed diffs as itself.
    expect(await diff.fileDiff(WS, `${K}/Mine.md`)).toMatchObject({ kind: 'modified', baseline: '# Mine\n', current: '# Mine\n' });

    // The default branch moves on: the draft reads its news, and none of it is a change to review.
    await commit('main', { 'KnowledgeBase/Other.md': '# Other, by main\n', 'KnowledgeBase/News.md': '# News\n' });
    const later = services(kept);
    expect(await later.ws.readFile(WS, 'KnowledgeBase/Other.md')).toBe('# Other, by main\n');
    expect(await later.pending()).toEqual([`modified ${K}/Guide.md`, `added ${K}/New.md`, `deleted ${K}/Old.md`]);

    // Nothing was made on disk for any of it: no checkout, no copy of the draft's files.
    expect(await nothingOnDisk()).toBe(true);
  }, 120_000);

  it('keeps what a file was before the FIRST change, and drops a file that is as it was again', async () => {
    const kept = tables();
    const { diff, agent, pending } = services(kept);
    await agent({ 'KnowledgeBase/Guide.md': 'first\n' });
    await agent({ 'KnowledgeBase/Guide.md': 'second\n' });
    expect(await diff.fileDiff(WS, `${K}/Guide.md`)).toMatchObject({ baseline: '# Guide\n\nline one\n', current: 'second\n' });

    // The agent puts it back: nothing to review. Its row stays a minute (a save may be on its way), then goes.
    await agent({ 'KnowledgeBase/Guide.md': '# Guide\n\nline one\n' });
    expect(await pending()).toEqual([]);
    expect([...kept.rows.keys()]).toEqual(['KnowledgeBase/Guide.md']);
    kept.rows.get('KnowledgeBase/Guide.md')!.notedAt = new Date(Date.now() - 61_000);
    expect(await pending()).toEqual([]);
    expect(kept.rows.size).toBe(0);
  }, 120_000);

  it("confirms a file by the person's own save of it, by an accept, and by an accept of all the caller may", async () => {
    const kept = tables();
    const { ws, diff, agent, pending } = services(kept);
    await agent({ 'KnowledgeBase/Guide.md': 'by the agent\n', 'KnowledgeBase/New.md': 'new\n', 'KnowledgeBase/Old.md': null, 'KnowledgeBase/Other.md': 'other\n' });
    expect(await pending()).toHaveLength(4);

    // The person edits the guide themself: it is theirs now.
    await ws.writeFile(WS, 'KnowledgeBase/Guide.md', 'by the agent, then by Ann\n', { author: ANN });
    expect(await pending()).toEqual([`added ${K}/New.md`, `deleted ${K}/Old.md`, `modified ${K}/Other.md`]);

    expect((await diff.acceptOne(WS, `${K}/New.md`))?.changes.map((c) => c.path)).toEqual([`${K}/Old.md`, `${K}/Other.md`]);
    expect(await ws.readFile(WS, 'KnowledgeBase/New.md')).toBe('new\n');

    // Accept all, of the paths the caller may read: the other stays.
    await diff.acceptAll(WS, [`${K}/Old.md`]);
    expect(await pending()).toEqual([`modified ${K}/Other.md`]);
    await diff.acceptAll(WS);
    expect(await pending()).toEqual([]);
    expect(await nothingOnDisk()).toBe(true);
  }, 120_000);

  it('plans a revert from the rows: the content before, or a removal of what the agent added', async () => {
    const kept = tables();
    const { diff, agent } = services(kept);
    await agent({ 'KnowledgeBase/Guide.md': 'by the agent\n', 'KnowledgeBase/New.md': 'new\n', 'KnowledgeBase/Old.md': null });
    // Added by the agent and removed by it again: nothing to put back, and nothing to remove.
    await agent({ 'KnowledgeBase/Brief.md': 'brief\n' });
    await agent({ 'KnowledgeBase/Brief.md': null });

    const plan = await diff.revertPlan(WS, [`${K}/Guide.md`, `${K}/New.md`, `${K}/Old.md`, `${K}/Brief.md`, `${K}/Mine.md`, `${K}/data.csv`]);
    expect(plan.writes.map((w) => [w.path, w.content.toString()])).toEqual([
      [`${K}/Guide.md`, '# Guide\n\nline one\n'],
      [`${K}/Old.md`, '# Old\n'],
    ]);
    expect(plan.deletes).toEqual([`${K}/New.md`]);
    expect(kept.rows.has('KnowledgeBase/Brief.md')).toBe(false);
    await expect(diff.revertPlan(WS, ['.git/config'])).rejects.toThrow();
    expect(await nothingOnDisk()).toBe(true);
  }, 120_000);

  it('removes copies left from when the draft had a checkout, and forgets a draft that is deleted', async () => {
    const kept = tables();
    const { diff, agent, pending } = services(kept);
    const stale = path.join(root, 'backups', WS, KB_DIR, 'KnowledgeBase');
    await fs.mkdir(stale, { recursive: true });
    await fs.writeFile(path.join(stale, 'Guide.md'), 'a copy from long ago\n');
    expect(await pending()).toEqual([]);
    expect(await exists(path.join(root, 'backups', WS))).toBe(false);

    await agent({ 'KnowledgeBase/Guide.md': 'by the agent\n' });
    expect(kept.rows.size).toBe(1);
    await diff.forgetDraft(WS);
    expect(kept.rows.size).toBe(0);
  }, 120_000);
});
