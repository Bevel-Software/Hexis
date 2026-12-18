import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeGitRunner } from '../index.js';
import { GitDraftStore } from '../../workspace/index.js';
import { DraftBundleWorker, DraftBundler, bundleWindowMs, commitMessage } from '../draft-bundler.js';
import { VersionControlHooks } from '../version-control-hooks.js';
import { realGitService } from '../../../__tests__/real-version-control.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import type { DraftSave, DraftSavesService } from '../draft-saves.service.js';

/**
 * The bundler on real git: a draft's saves held in the database become one
 * commit per person on the draft, published, and only what it committed is
 * removed. The saves table is stood in for by a list with the same rules.
 */

const execFileAsync = promisify(execFile);
const DRAFT = 'ann/draft';
const WS = encodeURIComponent(DRAFT);
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Seed', GIT_AUTHOR_EMAIL: 'seed@x', GIT_COMMITTER_NAME: 'Seed', GIT_COMMITTER_EMAIL: 'seed@x' };
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd, env: ENV })).stdout.toString().trim();

let root: string;
let upstream: string;
let repo: string;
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

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-bundler-'));
  upstream = path.join(root, 'upstream.git');
  seed = path.join(root, 'seed');
  repo = path.join(root, 'repo.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await fs.mkdir(path.join(seed, 'KnowledgeBase'));
  await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Guide.md'), '# Guide\n');
  await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Old.md'), '# Old\n');
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
  // The shared repository, as KbRepository keeps it: bare, with origin's branches as remote-tracking refs.
  await git(root, ['init', '-q', '--bare', repo]);
  await git(repo, ['remote', 'add', 'origin', upstream]);
  await git(repo, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
  await git(repo, ['config', 'user.name', 'Bevel Workflow']);
  await git(repo, ['config', 'user.email', 'workflow@bevel']);
  await git(repo, ['fetch', '-q', 'origin']);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** The saves table, as a list with its rules: one row per file, a new id per save, removal by id. */
function savesTable() {
  const rows = new Map<string, DraftSave & { workspaceId: string; branch: string }>();
  let n = 0;
  const saves: Pick<DraftSavesService, 'savesOf' | 'removeBundled' | 'draftsWithSavesOlderThan'> = {
    savesOf: async (ws) => [...rows.values()].filter((r) => r.workspaceId === ws).sort((a, b) => a.path.localeCompare(b.path)),
    removeBundled: async (ws, list) => {
      let removed = 0;
      for (const { path: p, saveId } of list) {
        const row = rows.get(`${ws} ${p}`);
        if (row && row.saveId === saveId) {
          rows.delete(`${ws} ${p}`);
          removed++;
        }
      }
      return removed;
    },
    draftsWithSavesOlderThan: async (ageMs) => {
      const out = new Map<string, { workspaceId: string; branch: string }>();
      for (const r of rows.values()) if (r.savedAt.getTime() < Date.now() - ageMs) out.set(r.workspaceId, { workspaceId: r.workspaceId, branch: r.branch });
      return [...out.values()];
    },
  };
  const record = (p: string, blobId: string | null, who: { authorName: string; authorEmail: string; madeBy?: { name: string; email: string } }, mode: '100644' | '100755' = '100644', at = new Date(Date.now() + n), base: string | null = null) => {
    // `base`: what the file held when it was saved (its content id), null for a file that was not there.
    // Kept from the first save of a path, as `DraftSavesService.record` keeps it.
    const key = `${WS} ${p}`;
    const first = rows.get(key);
    rows.set(key, { workspaceId: WS, branch: DRAFT, path: p, blobId, mode: blobId === null ? null : mode, ...who, savedAt: at, saveId: `save-${++n}`, baseBlobId: first === undefined ? base : first.baseBlobId });
  };
  return { saves, record, rows };
}

const ANN = { authorName: 'Ann', authorEmail: 'ann@x.io' };
const BOB = { authorName: 'Bob', authorEmail: 'bob@x.io' };

describe('DraftBundler', () => {
  it('makes one commit per person, in the order of their first saves, publishes them, and removes what it committed', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, by Ann\n')), ANN);
    record('KnowledgeBase/Run.sh', await store.putContent(Buffer.from([0, 1, 2, 255])), BOB, '100755');
    record('KnowledgeBase/Old.md', null, BOB);
    record('KnowledgeBase/New.md', await store.putContent(Buffer.from('# New\n')), ANN);
    const landed: unknown[] = [];
    const bundler = new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, landed: (e) => landed.push(e) });

    const outcome = await bundler.bundle(WS, DRAFT);
    expect(outcome.kind).toBe('committed');
    expect(rows.size).toBe(0);

    // On the remote: Ann's commit, then Bob's, each authored by its person.
    const log = (await git(upstream, ['log', '--format=%an <%ae>|%cn|%s', '-3', DRAFT])).split('\n');
    expect(log).toEqual(['Bob <bob@x.io>|Bevel Workflow|Update 2 files', 'Ann <ann@x.io>|Bevel Workflow|Update 2 files', 'Seed <seed@x>|Seed|main']);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, by Ann');
    expect(await git(upstream, ['show', `${DRAFT}~1:KnowledgeBase/New.md`])).toBe('# New');
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Run.sh'])).toMatch(/^100755 blob/);
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Old.md'])).toBe('');
    // The shared repository reads the draft at what was published.
    expect(await git(repo, ['rev-parse', `refs/remotes/origin/${DRAFT}`])).toBe(await git(upstream, ['rev-parse', DRAFT]));
    // One announcement per person's commit, with that person and only their paths.
    expect(landed).toEqual([
      { workspaceId: WS, branch: DRAFT, commit: await git(upstream, ['rev-parse', `${DRAFT}~1`]), paths: ['KnowledgeBase/Guide.md', 'KnowledgeBase/New.md'], ...ANN },
      { workspaceId: WS, branch: DRAFT, commit: await git(upstream, ['rev-parse', DRAFT]), paths: ['KnowledgeBase/Run.sh', 'KnowledgeBase/Old.md'], ...BOB },
    ]);

    // Nothing left: a second bundle does nothing.
    expect(await bundler.bundle(WS, DRAFT)).toEqual({ kind: 'nothing' });
  });

  it("names the person behind a bot's saves in its commit, one commit per person behind it", async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record } = savesTable();
    const BOT = { authorName: 'Scribe', authorEmail: 'scribe@agent.hexis' };
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, by the bot for Ann\n')), { ...BOT, madeBy: { name: 'Ann', email: 'ann@x.io' } });
    record('KnowledgeBase/New.md', await store.putContent(Buffer.from('# New, by the bot for Bob\n')), { ...BOT, madeBy: { name: 'Bob', email: 'bob@x.io' } });
    record('KnowledgeBase/Old.md', null, ANN);
    const bundler = new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo });

    expect((await bundler.bundle(WS, DRAFT)).kind).toBe('committed');

    const log = (await git(upstream, ['log', '--format=%an <%ae>|%(trailers:key=Made-by,valueonly,separator=;)', '-3', DRAFT])).split('\n');
    expect(log).toEqual([
      // A person's own commit carries no trailer.
      'Ann <ann@x.io>|',
      'Scribe <scribe@agent.hexis>|Bob <bob@x.io>',
      'Scribe <scribe@agent.hexis>|Ann <ann@x.io>',
    ]);
  });

  it('makes the bundle again on a commit someone else published first', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, saved\n')), ANN);
    // Someone else's commit reaches the remote between the bundle's fetch and its push.
    const real = new NodeGitRunner();
    let raced = false;
    const racing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'push' && !raced) {
          raced = true;
          await fs.writeFile(path.join(seed, 'Other.md'), 'from elsewhere\n');
          await git(seed, ['add', '-A']);
          await git(seed, ['commit', '-qm', 'elsewhere']);
          await git(seed, ['push', '-q', 'origin', DRAFT]);
        }
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    expect((await new DraftBundler({ saves, runner: racing, repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect((await git(upstream, ['log', '--format=%s', '-2', DRAFT])).split('\n')).toEqual(['Update KnowledgeBase/Guide.md', 'elsewhere']);
    expect(await git(upstream, ['show', `${DRAFT}:Other.md`])).toBe('from elsewhere');
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, saved');
  });

  it('never lays a save over the newer one another server-worker committed meanwhile', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# first\n')), ANN);
    // While this bundle asks for the draft's tip, the person saves the file
    // again and another worker's bundle commits that save, publishes it and
    // removes its row.
    const real = new NodeGitRunner();
    let raced = false;
    const racing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'fetch' && !raced) {
          raced = true;
          record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# second\n')), ANN);
          expect((await new DraftBundler({ saves, runner: real, repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
          expect(rows.size).toBe(0);
        }
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    const outcome = await new DraftBundler({ saves, runner: racing, repoDir: repo }).bundle(WS, DRAFT);
    // The save it started from is gone, replaced and committed: it commits nothing.
    expect(outcome).toEqual({ kind: 'nothing' });
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# second');
    expect((await git(upstream, ['log', '--format=%s', '-2', DRAFT])).split('\n')).toEqual(['Update KnowledgeBase/Guide.md', 'main']);
  });

  it('keeps a save that lands while the bundle is made, for the next one', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# first\n')), ANN);
    const second = await store.putContent(Buffer.from('# second\n'));
    const real = new NodeGitRunner();
    const saving = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'push') record('KnowledgeBase/Guide.md', second, ANN);
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    await new DraftBundler({ saves, runner: saving, repoDir: repo }).bundle(WS, DRAFT);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# first');
    expect([...rows.values()].map((r) => r.blobId)).toEqual([second]);
  });

  it('publishes no commit in the name of an account erased while the bundle was made', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# by Ann\n')), ANN);
    // The erasure rewrites the row (same save, the placeholder for its author) once the commit has been made, before it is published.
    const real = new NodeGitRunner();
    let erased = false;
    const erasing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        const out = await (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
        if (args[0] === 'commit-tree' && !erased) {
          erased = true;
          for (const [key, row] of rows) rows.set(key, { ...row, authorName: 'Deleted user', authorEmail: 'deleted-1@erased.invalid' });
        }
        return out;
      }) as NodeGitRunner['run'],
    });
    expect((await new DraftBundler({ saves, runner: erasing, repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect(await git(upstream, ['log', '--format=%an <%ae>', '-1', DRAFT])).toBe('Deleted user <deleted-1@erased.invalid>');
    expect(await git(upstream, ['log', '--format=%an', DRAFT])).not.toContain('Ann');
    expect(rows.size).toBe(0);
  });

  it('commits nothing for saves the draft already holds, and keeps the saves of a draft the remote does not have', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    const tip = await git(upstream, ['rev-parse', DRAFT]);
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide\n')), ANN);
    expect(await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT)).toEqual({ kind: 'unchanged' });
    expect(await git(upstream, ['rev-parse', DRAFT])).toBe(tip);
    expect(rows.size).toBe(0);

    const gone = savesTable();
    gone.rows.set('x', { workspaceId: 'zed%2Fgone', branch: 'zed/gone', path: 'A.md', blobId: await store.putContent(Buffer.from('a')), mode: '100644', baseBlobId: null, ...ANN, savedAt: new Date(), saveId: 's' });
    expect(await new DraftBundler({ saves: gone.saves, runner: new NodeGitRunner(), repoDir: repo }).bundle('zed%2Fgone', 'zed/gone')).toEqual({ kind: 'no-branch' });
    expect(gone.rows.size).toBe(1);
  });

  it('bundles only the drafts whose oldest save is past the window', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# saved\n')), ANN, '100644', new Date());
    const bundler = new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo });
    await bundler.bundleDue(60_000);
    expect(rows.size).toBe(1);
    // A minute later by the table's clock, which is the one that judges a save's age.
    const held = rows.entries().next().value!;
    rows.set(held[0], { ...held[1], savedAt: new Date(Date.now() - 61_000) });
    await bundler.bundleDue(60_000);
    expect(rows.size).toBe(0);
  });

  it('names a bundle as a save names its commit', () => {
    expect(commitMessage(['A.md'])).toBe('Update A.md\n');
    expect(commitMessage(['b.md', 'a.md'])).toBe('Update 2 files\n\n- a.md\n- b.md\n');
  });
});

describe('the bundling window and its worker', () => {
  it('reads the window from its setting, three minutes when unset or not a whole number of milliseconds', () => {
    expect(bundleWindowMs(undefined)).toBe(180_000);
    expect(bundleWindowMs('60000')).toBe(60_000);
    for (const bad of ['', 'soon', '-5', '0', '1.5']) expect(bundleWindowMs(bad)).toBe(180_000);
  });

  it('bundles what is due on each tick while started, one pass at a time, and stops after the pass in flight', async () => {
    vi.useFakeTimers();
    try {
      let release: () => void = () => undefined;
      const calls: number[] = [];
      const worker = new DraftBundleWorker(
        { bundleDue: (windowMs: number) => (calls.push(windowMs), new Promise<void>((r) => (release = r))) },
        5_000,
        1_000,
      );
      worker.start();
      await vi.advanceTimersByTimeAsync(3_500);
      // The first pass is still running: no second one beside it.
      expect(calls).toEqual([5_000]);
      release();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(calls).toEqual([5_000, 5_000]);
      const stopping = worker.stop();
      release();
      await stopping;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('looks every thirty seconds, twice a window when the window is short, and never more than once a second', async () => {
    vi.useFakeTimers();
    try {
      for (const [windowMs, everyMs] of [[180_000, 30_000], [10_000, 5_000], [10, 1_000]] as const) {
        let passes = 0;
        const worker = new DraftBundleWorker({ bundleDue: async () => void (passes += 1) }, windowMs);
        worker.start();
        await vi.advanceTimersByTimeAsync(everyMs - 1);
        expect(passes, `a window of ${windowMs} ms`).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(passes, `a window of ${windowMs} ms`).toBe(1);
        await worker.stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DraftBundler, for a draft read over the default branch as it stands now', () => {
  /** The default branch moves on after the draft left it: it edits the guide and adds a file. Fetched, as the service fetches. */
  async function mainMovesOn(extra: Record<string, string> = {}): Promise<string> {
    await git(seed, ['checkout', '-q', 'main']);
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Guide.md'), '# Guide, by main\n');
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Added.md'), '# Added on main\n');
    for (const [rel, content] of Object.entries(extra)) await fs.writeFile(path.join(seed, rel), content);
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'news on main']);
    await git(seed, ['push', '-q', 'origin', 'main']);
    await git(repo, ['fetch', '-q', 'origin']);
    return git(seed, ['rev-parse', 'HEAD']);
  }
  /** A commit of the draft's own, published and fetched. */
  async function draftCommits(files: Record<string, string>): Promise<void> {
    await git(seed, ['checkout', '-q', DRAFT]);
    for (const [rel, content] of Object.entries(files)) await fs.writeFile(path.join(seed, rel), content);
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'the draft’s own']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    await git(repo, ['fetch', '-q', 'origin']);
  }
  const defaultBranch = { name: () => 'main', head: async () => git(repo, ['rev-parse', 'refs/remotes/origin/main']) };
  /** The content id of a file as a branch holds it now: what a save made over that version says it was made over. */
  const heldBy = (branch: string, p: string) => git(repo, ['rev-parse', `refs/remotes/origin/${branch}:${p}`]);
  /** A runner that counts the fetches made through it. */
  function counting() {
    const real = new NodeGitRunner();
    const seen = { fetches: 0 };
    const runner = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'fetch') seen.fetches++;
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    return { runner, seen };
  }

  it('merges the default branch in before a save that puts a file back to what it was when the draft left, so the save is kept', async () => {
    await draftCommits({ 'Mine.md': '# Mine\n' });
    const main = await mainMovesOn();
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    // Ann removes the file the default branch added, and puts the guide back to what it was when the draft left.
    record('KnowledgeBase/Added.md', null, ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Added.md'));
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide\n')), ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Guide.md'));
    // Bob's save is an ordinary one.
    record('KnowledgeBase/New.md', await store.putContent(Buffer.from('# New\n')), BOB);
    const landed: Array<{ paths: string[] }> = [];
    const bundler = new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch, landed: (e) => landed.push(e) });

    const outcome = await bundler.bundle(WS, DRAFT);
    expect(outcome).toMatchObject({ kind: 'committed', paths: ['KnowledgeBase/Added.md', 'KnowledgeBase/Guide.md', 'KnowledgeBase/New.md'] });
    expect(outcome).not.toHaveProperty('held');
    expect(rows.size).toBe(0);
    // Bob's ordinary save, then the default branch merged in as Ann, then Ann's saves over it.
    expect((await git(upstream, ['log', '--first-parent', '--format=%an|%s', '-4', DRAFT])).split('\n')).toEqual([
      'Ann|Update 2 files',
      `Ann|Merge branch 'main' into ${DRAFT}`,
      'Bob|Update KnowledgeBase/New.md',
      'Seed|the draft’s own',
    ]);
    expect(await git(upstream, ['merge-base', DRAFT, 'main'])).toBe(main);
    // The draft now holds what Ann saved, as a change against the default branch of today.
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide');
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Added.md'])).toBe('');
    expect((await git(upstream, ['diff', '--name-only', 'main', DRAFT])).split('\n').sort()).toEqual([
      'KnowledgeBase/Added.md',
      'KnowledgeBase/Guide.md',
      'KnowledgeBase/New.md',
      'Mine.md',
    ]);
    // Every commit the bundle landed is told, in order: Bob's save, the merge (the default branch's
    // files it brought onto the draft, as Ann, whose save asked for it), then Ann's saves.
    expect(landed.map((e) => [(e as { authorName?: string }).authorName, [...e.paths].sort()])).toEqual([
      ['Bob', ['KnowledgeBase/New.md']],
      ['Ann', ['KnowledgeBase/Added.md', 'KnowledgeBase/Guide.md']],
      ['Ann', ['KnowledgeBase/Added.md', 'KnowledgeBase/Guide.md']],
    ]);
    expect((landed[1] as { commit?: string }).commit).toBe(await git(upstream, ['rev-parse', `${DRAFT}~1`]));
  });

  it("merges the default branch in before an edit of its version of a file, so the edit meets no conflict later", async () => {
    await draftCommits({ 'Mine.md': '# Mine\n' });
    const main = await mainMovesOn();
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    // Ann edited the guide as the default branch has it today: the very line the default branch changed.
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, by main, edited by Ann\n')), ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Guide.md'));
    await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch }).bundle(WS, DRAFT);
    expect(rows.size).toBe(0);
    expect((await git(upstream, ['log', '--first-parent', '--format=%s', '-2', DRAFT])).split('\n')).toEqual([
      'Update KnowledgeBase/Guide.md',
      `Merge branch 'main' into ${DRAFT}`,
    ]);
    expect(await git(upstream, ['merge-base', DRAFT, 'main'])).toBe(main);
    // Against the default branch, the draft changed the guide by Ann's edit alone, and a merge of the two is clean.
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, by main, edited by Ann');
    await git(upstream, ['merge-tree', '--write-tree', 'main', DRAFT]);
  });

  it('commits a save made BEFORE the default branch changed the file on the draft as it is, so the two meet as a conflict and neither replaces the other', async () => {
    // Ann saved the guide as the draft had it (the version from when it left). Then the default branch changed the same line.
    const asTheDraftHadIt = await heldBy('main', 'KnowledgeBase/Guide.md');
    await mainMovesOn();
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, by Ann, before main moved\n')), ANN, '100644', undefined, asTheDraftHadIt);
    await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch }).bundle(WS, DRAFT);
    expect(rows.size).toBe(0);
    // On the draft, with the default branch not merged in: its change to the guide is not written over.
    expect(await git(upstream, ['rev-list', '--merges', '--count', DRAFT])).toBe('0');
    expect(await git(upstream, ['merge-base', DRAFT, 'main'])).not.toBe(await git(upstream, ['rev-parse', 'main']));
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, by Ann, before main moved');
    // The two versions of the line meet when the branches are merged, as a conflict a person settles.
    await expect(git(upstream, ['merge-tree', '--write-tree', 'main', DRAFT])).rejects.toThrow();
  });

  it('commits a save made before the default branch changed only the mode of the file on the draft as it is, so the new mode is kept', async () => {
    // Ann saved Old.md as an ordinary file. Then the default branch made it executable, its content as it was.
    await draftCommits({ 'Mine.md': '# Mine\n' });
    const asItWas = await heldBy('main', 'KnowledgeBase/Old.md');
    await mainMovesOn();
    await git(seed, ['update-index', '--chmod=+x', 'KnowledgeBase/Old.md']);
    await git(seed, ['commit', '-qm', 'Old.md is run']);
    await git(seed, ['push', '-q', 'origin', 'main']);
    await git(repo, ['fetch', '-q', 'origin']);
    expect(await heldBy('main', 'KnowledgeBase/Old.md')).toBe(asItWas);
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Old.md', await store.putContent(Buffer.from('# Old, edited by Ann\n')), ANN, '100644', undefined, asItWas);
    await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch }).bundle(WS, DRAFT);
    expect(rows.size).toBe(0);
    // Not committed over a merge of the default branch, where the save's old mode would replace the new one:
    // on the draft alone, so a merge of the two takes Ann's content and the default branch's mode.
    expect(await git(upstream, ['rev-list', '--merges', '--count', DRAFT])).toBe('0');
    const merged = await git(upstream, ['merge-tree', '--write-tree', 'main', DRAFT]);
    expect(await git(upstream, ['ls-tree', merged, 'KnowledgeBase/Old.md'])).toMatch(/^100755 blob /);
    expect(await git(upstream, ['show', `${merged}:KnowledgeBase/Old.md`])).toBe('# Old, edited by Ann');
  });

  it('commits a save of a file the draft had already changed, and a save that leaves a file as the default branch has it, with no merge', async () => {
    // The draft rewrote Old.md; the default branch did other things.
    await draftCommits({ 'KnowledgeBase/Old.md': '# Old, rewritten\n' });
    await mainMovesOn();
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    // Old.md is the draft's own already; Added.md is saved as the default branch has it.
    record('KnowledgeBase/Old.md', await store.putContent(Buffer.from('# Old, rewritten, again\n')), ANN, '100644', undefined, await heldBy(DRAFT, 'KnowledgeBase/Old.md'));
    record('KnowledgeBase/Added.md', await store.putContent(Buffer.from('# Added on main\n')), ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Added.md'));
    await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch }).bundle(WS, DRAFT);
    expect(rows.size).toBe(0);
    expect(await git(upstream, ['rev-list', '--merges', '--count', DRAFT])).toBe('0');
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Old.md`])).toBe('# Old, rewritten, again');
  });

  it('moves a draft with no commit of its own on to the default branch before such a save', async () => {
    const main = await mainMovesOn();
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Added.md', null, ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Added.md'));
    expect((await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect(rows.size).toBe(0);
    expect(await git(upstream, ['rev-parse', `${DRAFT}~1`])).toBe(main);
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Added.md'])).toBe('');
  });

  it('keeps such a save a save while the merge has a conflict, lands the rest, and does not fetch again for the same', async () => {
    // The draft and the default branch both rewrote Old.md: no merge without a person.
    await draftCommits({ 'KnowledgeBase/Old.md': '# Old, by the draft\n' });
    await mainMovesOn({ 'KnowledgeBase/Old.md': '# Old, by main\n' });
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Added.md', null, ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Added.md'));
    record('KnowledgeBase/New.md', await store.putContent(Buffer.from('# New\n')), ANN);
    // An edit of the default branch's version of the guide: it would have gone after the merge, and lands without it.
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, by main, edited by Ann\n')), ANN, '100644', undefined, await heldBy('main', 'KnowledgeBase/Guide.md'));
    const { runner, seen } = counting();
    const bundler = new DraftBundler({ saves, runner, repoDir: repo, defaultBranch });

    expect(await bundler.bundle(WS, DRAFT)).toMatchObject({
      kind: 'committed',
      paths: ['KnowledgeBase/Guide.md', 'KnowledgeBase/New.md'],
      held: ['KnowledgeBase/Added.md'],
    });
    expect([...rows.values()].map((r) => r.path)).toEqual(['KnowledgeBase/Added.md']);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/New.md`])).toBe('# New');
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, by main, edited by Ann');
    expect(await git(upstream, ['rev-list', '--merges', '--count', DRAFT])).toBe('0');

    // The same again: held, with no fetch spent on it.
    const fetched = seen.fetches;
    expect(await bundler.bundle(WS, DRAFT)).toEqual({ kind: 'held', paths: ['KnowledgeBase/Added.md'] });
    expect(seen.fetches).toBe(fetched);
    expect(rows.size).toBe(1);
    // Only for a while: the draft may have moved on the remote without this repository hearing of it, so it is asked again.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    try {
      expect(await bundler.bundle(WS, DRAFT)).toEqual({ kind: 'held', paths: ['KnowledgeBase/Added.md'] });
      expect(seen.fetches).toBeGreaterThan(fetched);
    } finally {
      clock.mockRestore();
    }

    // Even when every save is to become a commit (`settle`), a removal of the default branch's new file stays a
    // save: committed as it is it would change nothing, and the draft would read the file again (1592bb893).
    expect(await bundler.bundle(WS, DRAFT, { settle: true })).toEqual({ kind: 'held', paths: ['KnowledgeBase/Added.md'] });
    expect([...rows.values()].map((r) => r.path)).toEqual(['KnowledgeBase/Added.md']);
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Added.md'])).toBe('');
  });

  it('weighs no save against the default branch when it is not told of one, as before', async () => {
    await mainMovesOn();
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Added.md', null, ANN);
    expect(await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT)).toEqual({ kind: 'unchanged' });
    expect(rows.size).toBe(0);
  });
});

describe('a bundle that fails, and the next that lands', () => {
  it('are told, each once, with the draft; the saves stay through the failure, and a draft that only waits is told of neither', async () => {
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const { saves, record, rows } = savesTable();
    record('KnowledgeBase/Guide.md', await store.putContent(Buffer.from('# Guide, saved\n')), ANN);
    const real = new NodeGitRunner();
    let down = true;
    const runner = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'push' && down) throw new Error('the remote is not answering');
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    const told: string[] = [];
    const bundler = new DraftBundler({
      saves,
      runner,
      repoDir: repo,
      failed: (e) => told.push(`failed ${e.workspaceId} ${e.branch}: ${(e.err as Error).message}`),
      published: (e) => {
        told.push(`published ${e.workspaceId} ${e.branch}`);
        // A listener that throws is its own trouble, never the bundle's.
        throw new Error('listener');
      },
    });
    const settled = () => new Promise((r) => setTimeout(r, 0));

    await expect(bundler.bundle(WS, DRAFT)).rejects.toThrow('not answering');
    await settled();
    expect(told).toEqual([`failed ${WS} ${DRAFT}: the remote is not answering`]);
    expect(rows.size).toBe(1);

    down = false;
    expect((await bundler.bundle(WS, DRAFT)).kind).toBe('committed');
    await settled();
    expect(told).toEqual([`failed ${WS} ${DRAFT}: the remote is not answering`, `published ${WS} ${DRAFT}`]);

    // Nothing to bundle, and a draft the remote does not have: neither a failure nor a landing.
    await bundler.bundle(WS, DRAFT);
    const gone = savesTable();
    gone.rows.set('x', { workspaceId: 'zed%2Fgone', branch: 'zed/gone', path: 'A.md', blobId: await store.putContent(Buffer.from('a')), mode: '100644', baseBlobId: null, ...ANN, savedAt: new Date(), saveId: 's' });
    await new DraftBundler({ saves: gone.saves, runner: real, repoDir: repo, failed: () => told.push('failed'), published: () => told.push('published') }).bundle('zed%2Fgone', 'zed/gone');
    await settled();
    expect(told).toHaveLength(2);
  });
});

describe('a bundle’s commit, announced', () => {
  it('goes out from the git service, as a save’s commit does: the person, and the paths under the repository folder', () => {
    const hooks = new VersionControlHooks();
    const heard: unknown[] = [];
    hooks.onCommitLanded((change) => void heard.push(change));
    const ann = { id: 'u-ann', email: 'ann@x.io', name: 'Ann', role: 'member' } as never;
    realGitService({} as never, hooks, testKbContext({ kbDirName: 'knowledge-base' })).reportBundleLanded(WS, DRAFT, ann, ['KnowledgeBase/Guide.md']);
    expect(heard).toEqual([{ workspaceId: WS, branch: DRAFT, paths: ['knowledge-base/KnowledgeBase/Guide.md'], byUser: ann }]);
  });
});
