import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { NodeGitRunner } from '../index.js';
import { GitDraftStore, KbRepository } from '../../workspace/index.js';
import { DraftBundler } from '../draft-bundler.js';
import { DraftSavesService } from '../draft-saves.service.js';
import { AccountErasureService } from '../../auth/account-erasure.service.js';
import { users, type Database } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';

/**
 * The bundler on real git over the real queue (D35): a draft's saves are
 * entries of the change queue, the bundle makes one commit per person from
 * them, and the entries it committed are settled with no file left. Runs
 * where `TEST_DATABASE_URL` names a server.
 */

const execFileAsync = promisify(execFile);
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Seed', GIT_AUTHOR_EMAIL: 'seed@x', GIT_COMMITTER_NAME: 'Seed', GIT_COMMITTER_EMAIL: 'seed@x' };
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd, env: ENV })).stdout.toString().trim();

const ANN = { authorName: 'Ann', authorEmail: 'ann@x.io' };
const BOB = { authorName: 'Bob', authorEmail: 'bob@x.io' };

describe.skipIf(!PG_ADMIN_URL)('DraftBundler over the change queue', () => {
  let db: Database;
  let close: () => Promise<void>;
  let saves: DraftSavesService;
  let root: string;
  let upstream: string;
  let repo: string;
  let seed: string;
  let n = 0;
  let DRAFT: string;
  let WS: string;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('bundler_queue'));
    saves = new DraftSavesService(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  beforeEach(async () => {
    // Each test its own draft, so the queue of one does not reach the next.
    DRAFT = `ann/draft${++n}`;
    WS = encodeURIComponent(DRAFT);
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bundler-queue-'));
    upstream = path.join(root, 'upstream.git');
    seed = path.join(root, 'seed');
    repo = path.join(root, 'repo.git');
    await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
    await fs.mkdir(path.join(seed, 'KnowledgeBase'), { recursive: true });
    await git(seed, ['init', '-q', '-b', 'main']);
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Guide.md'), '# Guide\n');
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Old.md'), '# Old\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'main']);
    await git(seed, ['checkout', '-q', '-b', DRAFT]);
    await git(seed, ['remote', 'add', 'origin', upstream]);
    await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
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

  const put = (text: string) => new GitDraftStore(new NodeGitRunner(), repo).putContent(Buffer.from(text));
  const save = async (p: string, text: string | null, who: { authorName: string; authorEmail: string; madeBy?: { name: string; email: string } }, baseBlobId: string | null = null) =>
    saves.record({ workspaceId: WS, branch: DRAFT, path: p, blobId: text === null ? null : await put(text), mode: text === null ? null : '100644', ...who, baseBlobId });
  const entries = async () =>
    (await db.execute(sql`select status, (select count(*)::int from change_queue_items i where i.queue_id = q.id) as items
                          from change_queue q where workspace_id = ${WS} order by id`)).rows as Array<{ status: string; items: number }>;
  const log = async (count: number, format = '%an <%ae>|%s') => (await git(upstream, ['log', `--format=${format}`, `-${count}`, DRAFT])).split('\n');

  it('commits the saves of two people on one draft as one commit each, and settles every entry it committed', async () => {
    await save('KnowledgeBase/Guide.md', '# Guide, by Ann\n', ANN);
    await save('KnowledgeBase/Bob.md', '# Bob\n', BOB);
    // Ann saves a file, then Bob saves it again: the file is Bob's in the bundle.
    await save('KnowledgeBase/Shared.md', '# Shared, by Ann\n', ANN);
    await save('KnowledgeBase/Shared.md', '# Shared, by Bob\n', BOB);
    await save('KnowledgeBase/Old.md', null, ANN);
    expect(await entries()).toHaveLength(5);

    const outcome = await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT);
    expect(outcome.kind).toBe('committed');
    expect(await log(3)).toEqual(['Bob <bob@x.io>|Update 2 files', 'Ann <ann@x.io>|Update 2 files', 'Seed <seed@x>|main']);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Shared.md`])).toBe('# Shared, by Bob');
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# Guide, by Ann');
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Old.md'])).toBe('');
    expect(await git(upstream, ['show', '--name-only', '--format=', `${DRAFT}~1`])).not.toContain('Shared.md');
    // Every entry applied, no file left in any; the draft has no save, and a second bundle has nothing to do.
    expect(await entries()).toEqual(Array(5).fill({ status: 'applied', items: 0 }));
    expect(await saves.savesOf(WS)).toEqual([]);
    expect(await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT)).toEqual({ kind: 'nothing' });
    // The default branch is untouched.
    expect(await git(upstream, ['log', '--format=%s', 'main'])).toBe('main');
  });

  it('keeps a save that lands while the bundle is made, for the next one', async () => {
    await save('KnowledgeBase/Guide.md', '# first\n', ANN);
    await save('KnowledgeBase/Other.md', '# other\n', ANN);
    const real = new NodeGitRunner();
    let raced = false;
    const racing = Object.assign(Object.create(Object.getPrototypeOf(real)) as NodeGitRunner, real, {
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'push' && !raced) {
          raced = true;
          await save('KnowledgeBase/Guide.md', '# second, saved during the bundle\n', BOB);
        }
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, opts);
      }) as NodeGitRunner['run'],
    });
    expect((await new DraftBundler({ saves, runner: racing, repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect(raced).toBe(true);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# first');
    // The later save is still a save, its entry still waits; the committed ones are settled.
    expect((await saves.savesOf(WS)).map((s) => [s.path, s.authorName])).toEqual([['KnowledgeBase/Guide.md', 'Bob']]);
    expect(await entries()).toEqual([{ status: 'applied', items: 0 }, { status: 'applied', items: 0 }, { status: 'waiting', items: 1 }]);
    // The draft reads the later save over its commit.
    expect((await new DraftBundler({ saves, runner: real, repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Guide.md`])).toBe('# second, saved during the bundle');
    expect(await log(1)).toEqual(['Bob <bob@x.io>|Update KnowledgeBase/Guide.md']);
    expect(await entries()).toEqual(Array(3).fill({ status: 'applied', items: 0 }));
  });

  it("names the person behind a bot's saves in its commit", async () => {
    const BOT = { authorName: 'Scribe', authorEmail: 'scribe@agent.hexis' };
    await save('KnowledgeBase/Guide.md', '# Guide, by the bot for Ann\n', { ...BOT, madeBy: { name: 'Ann', email: 'ann@x.io' } });
    await save('KnowledgeBase/New.md', '# New, by the bot for Bob\n', { ...BOT, madeBy: { name: 'Bob', email: 'bob@x.io' } });
    expect((await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    expect(await log(2, '%an <%ae>|%(trailers:key=Made-by,valueonly,separator=;)')).toEqual([
      'Scribe <scribe@agent.hexis>|Bob <bob@x.io>',
      'Scribe <scribe@agent.hexis>|Ann <ann@x.io>',
    ]);
    expect(await entries()).toEqual(Array(2).fill({ status: 'applied', items: 0 }));
  });

  it('holds a save made before the default branch moved under the draft, and a removal of its new file even when every save is to become a commit', async () => {
    // The draft and the default branch both rewrote Old.md: no merge without a person.
    await git(seed, ['checkout', '-q', DRAFT]);
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Old.md'), '# Old, by the draft\n');
    await git(seed, ['commit', '-qam', 'the draft’s own']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    await git(seed, ['checkout', '-q', 'main']);
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Old.md'), '# Old, by main\n');
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Added.md'), '# Added on main\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'news on main']);
    await git(seed, ['push', '-q', 'origin', 'main']);
    await git(repo, ['fetch', '-q', 'origin']);
    const defaultBranch = { name: () => 'main', head: async () => git(repo, ['rev-parse', 'refs/remotes/origin/main']) };
    // A removal of the default branch's new file, made over its version: it needs the merge, which cannot be made.
    await save('KnowledgeBase/Added.md', null, ANN, await git(repo, ['rev-parse', 'refs/remotes/origin/main:KnowledgeBase/Added.md']));
    await save('KnowledgeBase/New.md', '# New\n', ANN);
    const bundler = new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo, defaultBranch });

    expect(await bundler.bundle(WS, DRAFT)).toMatchObject({ kind: 'committed', paths: ['KnowledgeBase/New.md'], held: ['KnowledgeBase/Added.md'] });
    expect((await saves.savesOf(WS)).map((s) => s.path)).toEqual(['KnowledgeBase/Added.md']);
    expect(await entries()).toEqual([{ status: 'waiting', items: 1 }, { status: 'applied', items: 0 }]);
    expect(await bundler.bundle(WS, DRAFT)).toEqual({ kind: 'held', paths: ['KnowledgeBase/Added.md'] });
    expect(await entries()).toEqual([{ status: 'waiting', items: 1 }, { status: 'applied', items: 0 }]);

    // Even when every save is to become a commit (`settle`), the removal stays a save: committed as it is it
    // would change nothing, and the draft would read the file again (1592bb893). Its queue entry still waits.
    expect(await bundler.bundle(WS, DRAFT, { settle: true })).toEqual({ kind: 'held', paths: ['KnowledgeBase/Added.md'] });
    expect((await saves.savesOf(WS)).map((s) => s.path)).toEqual(['KnowledgeBase/Added.md']);
    expect(await entries()).toEqual([{ status: 'waiting', items: 1 }, { status: 'applied', items: 0 }]);
  });

  it("authors the bundle's commit of an erased person's waiting save with the placeholder, and lands the content", async () => {
    const email = `erin${n}@x.io`;
    const [erin] = await db.insert(users).values({ email, emailBidx: email, name: 'Erin' }).returning({ id: users.id });
    await save('KnowledgeBase/Theirs.md', '# by Erin\n', { authorName: 'Erin', authorEmail: email });
    await save('KnowledgeBase/Bob.md', '# by Bob\n', BOB);
    const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never);
    expect(await erasure.eraseUser(erin!.id)).toBe(true);

    expect((await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    const lines = await log(2, '%an <%ae>|%cn <%ce>|%B');
    expect(lines.join('\n')).not.toContain('erin');
    expect(lines.join('\n')).not.toContain('Erin');
    expect(await log(2, '%an|%ae')).toEqual(['Bob|bob@x.io', expect.stringMatching(/^Deleted user\|.+@erased\.invalid$/)]);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/Theirs.md`])).toBe('# by Erin');
    expect(await entries()).toEqual(Array(2).fill({ status: 'applied', items: 0 }));
  });

  it('keeps the content of a waiting save through a collection of the repository, and lets it go once committed', async () => {
    const inner = new NodeGitRunner();
    const repository = new KbRepository({ dir: path.join(root, 'kb', 'knowledge-base.git'), kbRepoUrl: () => upstream, gitRunner: inner });
    await repository.ensure();
    const store = new GitDraftStore(inner, repository.dir);
    const blobId = await store.putContent(Buffer.from(`a save not in a commit yet ${n}\n`));
    const onMain = await store.putContent(Buffer.from(`a picture waiting on main ${n}\n`));
    const loose = await store.putContent(Buffer.from(`nothing names this ${n}\n`));
    await saves.record({ workspaceId: WS, branch: DRAFT, path: 'KnowledgeBase/Kept.md', blobId, mode: '100644', ...ANN });
    await saves.record({ workspaceId: 'main', branch: 'main', path: 'KnowledgeBase/Pic.png', blobId: onMain, mode: '100644', ...ANN });
    repository.keepThroughCollection(() => saves.contentIds());
    const has = (id: string) => git(repository.dir, ['cat-file', '-e', id]).then(() => true, () => false);

    await repository.maintain();
    await git(repository.dir, ['prune', '--expire=now']);
    expect(await has(blobId)).toBe(true);
    expect(await has(onMain)).toBe(true);
    expect(await has(loose)).toBe(false);

    const [kept] = await saves.savesOf(WS);
    await saves.removeBundled(WS, [{ path: kept!.path, saveId: kept!.saveId }]);
    await db.execute(sql`update change_queue set status = 'applied' where workspace_id = 'main'`);
    await repository.maintain();
    await git(repository.dir, ['prune', '--expire=now']);
    expect(await has(blobId)).toBe(false);
    expect(await has(onMain)).toBe(false);
  });
});
