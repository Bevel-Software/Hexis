import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import { realDisk } from '../../../__tests__/real-disk.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { NodeGitRunner, DraftBundler } from '../../version-control/index.js';
import { GitDraftStore, GitStoreObjects, StoreLockingFilesystem, type DraftSaveRecord, type WorkspaceService } from '../index.js';

/**
 * The lock-aware filesystem of a draft with no checkout: every agent write is
 * a save held in the database (a list here, with the table's rules), its
 * content in the shared repository; reads see the saves; nothing is written to
 * a disk; a failed batch puts each file's earlier save back; and a bundle
 * makes the saves a commit. Real git, the real workspace service.
 */

const execFileAsync = promisify(execFile);
const KB = { kbDirName: 'knowledge-base', defaultBranch: 'main' };
const DRAFT = 'ann/draft';
const WS = encodeURIComponent(DRAFT);
const ANN = { id: 'u-ann', email: 'ann@x.io', name: 'Ann', role: 'member' };
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd, env: ENV })).stdout.toString().trim();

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
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'store-locking-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(path.join(seed, 'KnowledgeBase', 'Team'), { recursive: true });
  await fs.mkdir(path.join(seed, 'tools'));
  await git(seed, ['init', '-q', '-b', 'main']);
  await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Guide.md'), '# Guide\n');
  await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Team', 'Alpha.md'), '---\nread:\n  - everyone\n---\n# Alpha\n');
  await fs.writeFile(path.join(seed, 'tools', 'run.sh'), '#!/bin/sh\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['update-index', '--chmod=+x', 'tools/run.sh']);
  // A link the repository holds, made with plumbing so no filesystem need hold one.
  await fs.writeFile(path.join(root, 'link-target'), 'KnowledgeBase');
  const linkBlob = await git(seed, ['hash-object', '-w', path.join(root, 'link-target')]);
  await git(seed, ['update-index', '--add', '--cacheinfo', `120000,${linkBlob},docs`]);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const repositoryDir = () => path.join(root, 'workspaces.repository', 'knowledge-base.git');
const checkoutDir = () => path.join(root, 'workspaces', WS, KB.kbDirName);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

/** The saves table, as a list with its rules: one row per file, a new id per save. */
function savesTable() {
  const rows = new Map<string, DraftSaveRecord & { workspaceId: string; branch: string; saveId: string; savedAt: Date }>();
  let n = 0;
  const put = (r: DraftSaveRecord & { workspaceId: string; branch: string }) =>
    rows.set(`${r.workspaceId} ${r.path}`, { ...r, saveId: `s${++n}`, savedAt: new Date(Date.now() - 1_000_000 + n) });
  const table = {
    rows,
    recordMany: async (inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>) => {
      for (const r of inputs) put(r);
    },
    saveAt: async (ws: string, p: string) => rows.get(`${ws} ${p}`) ?? null,
    forget: async (ws: string, p: string) => void rows.delete(`${ws} ${p}`),
    savesOf: async (ws: string) => [...rows.values()].filter((r) => r.workspaceId === ws).sort((a, b) => a.path.localeCompare(b.path)),
    removeBundled: async (ws: string, list: ReadonlyArray<{ path: string; saveId: string }>) => {
      let k = 0;
      for (const s of list) if (rows.get(`${ws} ${s.path}`)?.saveId === s.saveId && rows.delete(`${ws} ${s.path}`)) k++;
      return k;
    },
    draftsWithSavesOlderThan: async () => [...new Map([...rows.values()].map((r) => [r.workspaceId, { workspaceId: r.workspaceId, branch: r.branch }])).values()],
  };
  return table;
}

function versionControl(): IVersionControlService & {
  releaseLock: ReturnType<typeof vi.fn>;
  releaseLockNoCommit: ReturnType<typeof vi.fn>;
  releaseLockUntouched: ReturnType<typeof vi.fn>;
  commitChanges: ReturnType<typeof vi.fn>;
} {
  return {
    acquireLock: vi.fn(async (_w: string, b: string, p: string) => ({
      acquired: true,
      lock: { branch: b, path: p, holderUserId: ANN.id, holderName: ANN.name, acquiredAt: 'a', lastHeartbeatAt: 'a', expiresAt: 'b' },
    })),
    heartbeatLock: vi.fn(async () => ({ acquiredAt: 'a' })),
    releaseLock: vi.fn(async () => undefined),
    releaseLockNoCommit: vi.fn(async () => undefined),
    releaseLockUntouched: vi.fn(async () => undefined),
    commitChanges: vi.fn(async () => ({})),
  } as never;
}

async function setUp() {
  const table = savesTable();
  const ws: WorkspaceService = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), repositoryDir()), table);
  const place = await ws.storeWritePlaceOf(WS);
  if (!place) throw new Error('expected a draft with no checkout');
  const vc = versionControl();
  const fsys = new StoreLockingFilesystem(
    place.workspaceDir,
    { versionControl: vc, workspaceId: WS, branch: DRAFT, user: ANN as never, kbDirName: KB.kbDirName },
    { repoDir: place.repoDir, store: new GitDraftStore(new NodeGitRunner(), repositoryDir()), saves: table, read: place.read, pluginsDir: 'Plugins' },
  );
  return { ws, table, vc, fsys };
}

const P = (rel: string) => `knowledge-base/${rel}`;

describe('the lock-aware filesystem of a draft with no checkout', () => {
  it('saves every change as the person whose lock it is, reads what it saved, and makes no checkout', async () => {
    const { table, vc, fsys } = await setUp();
    await fsys.writeFile(P('KnowledgeBase/Guide.md'), '# Guide, saved\n');
    await fsys.writeFile(P('KnowledgeBase/New/page.md'), '# New\n');
    await fsys.writeFile(P('tools/run.sh'), '#!/bin/sh\necho saved\n');
    await fsys.appendFile(P('KnowledgeBase/New/page.md'), 'more\n');
    await fsys.copyFile(P('KnowledgeBase/Guide.md'), P('KnowledgeBase/Copy.md'));
    await fsys.moveFile(P('KnowledgeBase/Team'), P('KnowledgeBase/Squad'));
    await fsys.deleteFile(P('KnowledgeBase/Copy.md'));
    await fsys.mkdir(P('KnowledgeBase/Empty'));

    expect(await fsys.readFile(P('KnowledgeBase/Guide.md'), { encoding: 'utf-8' })).toBe('# Guide, saved\n');
    expect(await fsys.readFile(P('KnowledgeBase/New/page.md'), { encoding: 'utf-8' })).toBe('# New\nmore\n');
    expect(await fsys.exists(P('KnowledgeBase/Team/Alpha.md'))).toBe(false);
    expect(await fsys.readFile(P('KnowledgeBase/Squad/Alpha.md'), { encoding: 'utf-8' })).toContain('# Alpha');
    expect(await fsys.exists(P('KnowledgeBase/Copy.md'))).toBe(false);
    expect(await fsys.exists(P('KnowledgeBase/Empty/.gitkeep'))).toBe(true);

    const byPath = Object.fromEntries([...table.rows.values()].map((r) => [r.path, r]));
    expect(Object.keys(byPath).sort()).toEqual(
      ['KnowledgeBase/Copy.md', 'KnowledgeBase/Empty/.gitkeep', 'KnowledgeBase/Guide.md', 'KnowledgeBase/New/page.md', 'KnowledgeBase/Squad/Alpha.md', 'KnowledgeBase/Team/Alpha.md', 'tools/run.sh'].sort(),
    );
    expect(byPath['KnowledgeBase/Copy.md']).toMatchObject({ blobId: null, mode: null });
    expect(byPath['KnowledgeBase/Team/Alpha.md']).toMatchObject({ blobId: null });
    // The executable stays executable; every save is Ann's.
    expect(byPath['tools/run.sh']).toMatchObject({ mode: '100755', authorEmail: 'ann@x.io', authorName: 'Ann' });
    // Moving a page whose own frontmatter carries rules touches access at both ends; a plain page does not.
    expect(byPath['KnowledgeBase/Squad/Alpha.md']!.touchesAccess).toBe(true);
    expect(byPath['KnowledgeBase/Team/Alpha.md']!.touchesAccess).toBe(true);
    expect(byPath['KnowledgeBase/Guide.md']!.touchesAccess).toBe(false);
    // Every lock of a change that stands is let go as a person's save to the draft is (`releaseLock`: no
    // commit queued, the bundler commits the saves); a file's tells every open page of it, the delete too.
    // One release per change, in the order the changes were made, so each change's own release is pinned.
    expect(vc.releaseLock.mock.calls.map((c) => c[2] as string)).toEqual([
      P('KnowledgeBase/Guide.md'),
      P('KnowledgeBase/New/page.md'),
      P('tools/run.sh'),
      P('KnowledgeBase/New/page.md'), // the append
      P('KnowledgeBase/Copy.md'), // the copy
      // The folder move holds, and lets go, one lock at each end: the folders, not the file under them.
      P('KnowledgeBase/Team'),
      P('KnowledgeBase/Squad'),
      P('KnowledgeBase/Copy.md'), // the delete
      P('KnowledgeBase/Empty/.gitkeep'),
    ]);
    expect(vc.releaseLock).toHaveBeenNthCalledWith(8, WS, DRAFT, P('KnowledgeBase/Copy.md'), ANN);
    expect(vc.commitChanges).not.toHaveBeenCalled();
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);

  it('refuses what the disk refuses: a taken name, a missing file, a folder, a path through a link', async () => {
    const { table, fsys } = await setUp();
    await expect(fsys.writeFile(P('KnowledgeBase/Guide.md'), 'x', { overwrite: false })).rejects.toMatchObject({ name: 'DestinationTakenError' });
    await expect(fsys.copyFile(P('KnowledgeBase/Guide.md'), P('KnowledgeBase/Team/Alpha.md'))).rejects.toMatchObject({ name: 'DestinationTakenError' });
    await expect(fsys.moveFile(P('KnowledgeBase/Guide.md'), P('KnowledgeBase/Team'))).rejects.toMatchObject({ name: 'DestinationTakenError' });
    await expect(fsys.deleteFile(P('KnowledgeBase/Nope.md'))).rejects.toThrow();
    await expect(fsys.deleteFile(P('KnowledgeBase/Team'))).rejects.toThrow();
    await expect(fsys.writeFile(P('KnowledgeBase/Guide.md/below.md'), 'x')).rejects.toThrow();
    await expect(fsys.writeFile(P('docs/Guide.md'), 'x')).rejects.toThrow();
    expect(table.rows.size).toBe(0);
  }, 120_000);

  it('puts each file’s earlier save back when a batch fails, keeping a save that was there before it', async () => {
    const { table, vc, fsys } = await setUp();
    await fsys.writeFile(P('KnowledgeBase/Guide.md'), '# v1\n');
    const v1 = table.rows.get(`${WS} KnowledgeBase/Guide.md`)!.blobId;
    // A batch that writes Guide.md and New.md, then fails on a delete of nothing.
    await expect(
      fsys.writeFiles([{ path: P('KnowledgeBase/Guide.md'), content: '# v2\n' }, { path: P('KnowledgeBase/New.md'), content: '# new\n' }], 'batch', [P('KnowledgeBase/Nope.md')]),
    ).rejects.toThrow();
    expect(table.rows.get(`${WS} KnowledgeBase/Guide.md`)!.blobId).toBe(v1);
    expect(table.rows.has(`${WS} KnowledgeBase/New.md`)).toBe(false);
    expect(await fsys.readFile(P('KnowledgeBase/Guide.md'), { encoding: 'utf-8' })).toBe('# v1\n');
    // A failed batch tells nobody of a change: only the single write before it was let go as a save.
    expect(vc.releaseLock.mock.calls.map((c) => c[2])).toEqual([P('KnowledgeBase/Guide.md')]);
    vc.releaseLock.mockClear();
    // A batch that lands keeps all of it.
    await fsys.writeFiles([{ path: P('KnowledgeBase/Guide.md'), content: '# v3\n' }, { path: P('access.md'), content: '---\nread:\n  - everyone\n---\n' }], 'batch');
    expect(await fsys.readFile(P('KnowledgeBase/Guide.md'), { encoding: 'utf-8' })).toBe('# v3\n');
    expect(table.rows.get(`${WS} access.md`)!.touchesAccess).toBe(true);
    // …and lets each of its files go as a save, so an open page of one hears of it.
    expect(vc.releaseLock.mock.calls.map((c) => c[2]).sort()).toEqual([P('KnowledgeBase/Guide.md'), P('access.md')].sort());
  }, 120_000);

  it('lets a batch’s deleted file go as a save, so a page showing it hears of the delete', async () => {
    const { table, vc, fsys } = await setUp();
    await fsys.writeFiles([], 'delete', [P('KnowledgeBase/Guide.md')]);
    expect(table.rows.get(`${WS} KnowledgeBase/Guide.md`)).toMatchObject({ blobId: null });
    expect(vc.releaseLock).toHaveBeenCalledWith(WS, DRAFT, P('KnowledgeBase/Guide.md'), ANN);
    expect(vc.releaseLockNoCommit).not.toHaveBeenCalled();
  }, 120_000);

  it('removes a link itself, and refuses a removal through one or below a file', async () => {
    const { table, fsys } = await setUp();
    // `docs` is a link the repository holds: removed as the entry it is, never followed.
    await fsys.deleteFile(P('docs'));
    expect(table.rows.get(`${WS} docs`)).toMatchObject({ blobId: null });
    expect(await fsys.exists(P('KnowledgeBase/Guide.md'))).toBe(true);
    table.rows.clear();
    await expect(fsys.deleteFile(P('docs/Guide.md'))).rejects.toThrow();
    await expect(fsys.deleteFile(P('KnowledgeBase/Guide.md/below.md'))).rejects.toMatchObject({ name: 'NotDirectoryError' });
    await expect(fsys.deleteFile(P('KnowledgeBase/Guide.md/below.md'), { force: true })).rejects.toMatchObject({ name: 'NotDirectoryError' });
    expect(table.rows.size).toBe(0);
  }, 120_000);

  it('refuses a move a disk refuses: a folder into itself, a folder onto a file, anything onto a folder, even when told to overwrite', async () => {
    const { table, fsys } = await setUp();
    await expect(fsys.moveFile(P('KnowledgeBase'), P('KnowledgeBase/Team/Inside'))).rejects.toThrow('into itself');
    await expect(fsys.moveFile(P('KnowledgeBase/Team'), P('KnowledgeBase/Guide.md'), { overwrite: true })).rejects.toMatchObject({ name: 'DestinationTakenError' });
    await expect(fsys.moveFile(P('KnowledgeBase/Guide.md'), P('KnowledgeBase/Team'), { overwrite: true })).rejects.toMatchObject({ name: 'DestinationTakenError' });
    await expect(fsys.moveFile(P('tools'), P('KnowledgeBase/Team'), { overwrite: true })).rejects.toMatchObject({ name: 'DestinationTakenError' });
    expect(table.rows.size).toBe(0);
    // A file over a file, when asked for, is the one replacement there is.
    await fsys.moveFile(P('tools/run.sh'), P('KnowledgeBase/Guide.md'), { overwrite: true });
    expect(await fsys.readFile(P('KnowledgeBase/Guide.md'), { encoding: 'utf-8' })).toBe('#!/bin/sh\n');
  }, 120_000);

  it('leaves every save as it was when a move with edits fails and is undone, another person’s among them', async () => {
    const { table, fsys } = await setUp();
    // A save of Bob's is there already, on a file the move takes along.
    await fsys.writeFile(P('KnowledgeBase/Team/Notes.md'), '# Notes, by Bob\n');
    const notes = table.rows.get(`${WS} KnowledgeBase/Team/Notes.md`)!;
    Object.assign(notes, { authorEmail: 'bob@x.io', authorName: 'Bob' });
    // What a save says: its file, content, mode and person (a save put back is a new row saying the same).
    const said = () => [...table.rows.values()].map((row) => ({ path: row.path, blobId: row.blobId, mode: row.mode, authorEmail: row.authorEmail, authorName: row.authorName, touchesAccess: row.touchesAccess }));
    const before = said();

    // The folder moves, then an edit lands where nothing can (below a file): everything is undone.
    await expect(
      fsys.moveWithEdits(P('KnowledgeBase/Team'), P('KnowledgeBase/Squad'), [{ path: P('KnowledgeBase/Guide.md/below.md'), lockAt: P('KnowledgeBase/Guide.md'), content: 'x' }], 'move'),
    ).rejects.toThrow();

    // Not "moved and moved back" as saves of Ann's: the very saves that were there, and no other.
    expect(said()).toEqual(before);
    expect(table.rows.get(`${WS} KnowledgeBase/Team/Notes.md`)).toMatchObject({ authorEmail: 'bob@x.io', authorName: 'Bob' });
    expect(await fsys.exists(P('KnowledgeBase/Squad/Alpha.md'))).toBe(false);
    expect(await fsys.readFile(P('KnowledgeBase/Team/Notes.md'), { encoding: 'utf-8' })).toBe('# Notes, by Bob\n');

    // A move that lands keeps all of it, and a later failure on one of its files undoes only that failure.
    await fsys.moveWithEdits(P('KnowledgeBase/Team'), P('KnowledgeBase/Squad'), [], 'move');
    await expect(fsys.writeFiles([{ path: P('KnowledgeBase/Squad/Alpha.md'), content: '# changed\n' }], 'batch', [P('KnowledgeBase/Nope.md')])).rejects.toThrow();
    expect(await fsys.exists(P('KnowledgeBase/Team/Alpha.md'))).toBe(false);
    expect(await fsys.readFile(P('KnowledgeBase/Squad/Alpha.md'), { encoding: 'utf-8' })).toContain('# Alpha');
  }, 120_000);

  it('becomes a commit of Ann’s when the draft is bundled, with nothing left to bundle', async () => {
    const { table, fsys } = await setUp();
    await fsys.writeFile(P('KnowledgeBase/Guide.md'), '# Guide, saved\n');
    await fsys.deleteFile(P('KnowledgeBase/Team/Alpha.md'));
    await git(repositoryDir(), ['config', 'user.name', 'Bevel Workflow']);
    await git(repositoryDir(), ['config', 'user.email', 'workflow@bevel']);
    expect((await new DraftBundler({ saves: table, runner: new NodeGitRunner(), repoDir: repositoryDir() }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect(await git(upstream, ['log', '-1', '--format=%an|%s', DRAFT])).toBe('Ann|Update 2 files');
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, saved');
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Team/Alpha.md'])).toBe('');
    expect(table.rows.size).toBe(0);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);
});
