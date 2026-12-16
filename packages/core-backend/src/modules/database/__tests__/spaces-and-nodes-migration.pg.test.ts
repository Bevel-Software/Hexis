import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../connection.js';
import { runCoreMigrations } from '../migrate.js';
import { changeQueue } from '../index.js';
import { coreMigrationsDir } from '../../../assets.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DraftBundler, DraftSavesService, NodeGitRunner } from '../../version-control/index.js';
import { GitDraftStore } from '../../workspace/index.js';

/**
 * Migration 0028 on a database the release before spaces left, with rows in
 * it: every stored branch names its repository, and each save of a draft
 * becomes one waiting entry of the change queue with one item. Runs where
 * `TEST_DATABASE_URL` names a server.
 */

const execFileAsync = promisify(execFile);
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Seed', GIT_AUTHOR_EMAIL: 'seed@x', GIT_COMMITTER_NAME: 'Seed', GIT_COMMITTER_EMAIL: 'seed@x' };
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd, env: ENV })).stdout.toString().trim();

const folders: string[] = [];
const closes: Array<() => Promise<void>> = [];

/** A database as the release before spaces left it. */
async function before(piiKey?: string): Promise<Database> {
  const { db, close } = await openMigratedScratchDb('before_spaces', { before: 28, ...(piiKey ? { piiKey } : {}) });
  closes.push(close);
  return db;
}

describe.skipIf(!PG_ADMIN_URL)('migration 0028 on the rows of the release before spaces', () => {
  afterEach(async () => {
    for (const close of closes.splice(0)) await close();
  });
  afterAll(async () => {
    for (const folder of folders) await fs.rm(folder, { recursive: true, force: true });
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('names the repository in every stored branch once, and keeps the rest of each row', async () => {
    const db = await before();
    await db.execute(sql`insert into users (id, email, email_bidx, name) values ('00000000-0000-4000-8000-000000000001', 'test@example.com', 'index', 'Test')`);
    for (const branch of ['main', 'alice/a']) {
      const id = encodeURIComponent(branch);
      await db.execute(sql`insert into change_requests (source_branch, target_branch, title, author_email, author_email_bidx, author_name) values (${branch}, 'main', 'Kept', 'test@example.com', 'index', 'Test')`);
      await db.execute(sql`insert into file_locks (workspace_id, branch, path, holder_user_id, holder_name, expires_at) values (${id}, ${branch}, 'a.md', '00000000-0000-4000-8000-000000000001', 'Test', now() + interval '1 hour')`);
      await db.execute(sql`insert into draft_review_baselines (workspace_id, path, blob_id) values (${id}, 'a.md', 'blob')`);
    }

    const rows = async () => ({
      requests: (await db.execute(sql`select source_branch, target_branch, title from change_requests order by number`)).rows,
      locks: (await db.execute(sql`select workspace_id, branch, path, holder_name from file_locks order by workspace_id`)).rows,
      baselines: (await db.execute(sql`select workspace_id, path, blob_id from draft_review_baselines order by workspace_id`)).rows,
    });
    await runCoreMigrations(db, coreMigrationsDir());
    const after = await rows();
    expect(after).toEqual({
      requests: [
        { source_branch: '~primary~main', target_branch: '~primary~main', title: 'Kept' },
        { source_branch: '~primary~alice/a', target_branch: '~primary~main', title: 'Kept' },
      ],
      locks: [
        { workspace_id: '~primary~alice%2Fa', branch: '~primary~alice/a', path: 'a.md', holder_name: 'Test' },
        { workspace_id: '~primary~main', branch: '~primary~main', path: 'a.md', holder_name: 'Test' },
      ],
      baselines: [
        { workspace_id: '~primary~alice%2Fa', path: 'a.md', blob_id: 'blob' },
        { workspace_id: '~primary~main', path: 'a.md', blob_id: 'blob' },
      ],
    });
    await runCoreMigrations(db, coreMigrationsDir());
    expect(await rows()).toEqual(after);
  }, PG_TEST_TIMEOUT);

  it('moves each save of a draft into one entry with one item, in the order saved, with its author as it was, and a bundle commits them', async () => {
    const piiKey = randomBytes(32).toString('base64');
    const db = await before(piiKey);

    // The git side: a draft on a remote, and the shared repository holding the saves' content.
    const root = await fs.mkdtemp(path.join(tmpdir(), 'draft-saves-'));
    folders.push(root);
    const GIT_DRAFT = 'ann/draft';
    const DRAFT = `~primary~${GIT_DRAFT}`;
    const WS = encodeURIComponent(DRAFT);
    const OTHER_WS = '~primary~cy%2Fdraft';
    const upstream = path.join(root, 'upstream.git');
    const seed = path.join(root, 'seed');
    const repo = path.join(root, 'repo.git');
    await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
    await fs.mkdir(path.join(seed, 'KnowledgeBase'), { recursive: true });
    await git(seed, ['init', '-q', '-b', 'main']);
    await fs.writeFile(path.join(seed, 'KnowledgeBase', 'Old.md'), '# Old\n');
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'main']);
    await git(seed, ['checkout', '-q', '-b', GIT_DRAFT]);
    await git(seed, ['remote', 'add', 'origin', upstream]);
    await git(seed, ['push', '-q', 'origin', 'main', GIT_DRAFT]);
    await git(root, ['init', '-q', '--bare', repo]);
    await git(repo, ['remote', 'add', 'origin', upstream]);
    await git(repo, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
    await git(repo, ['config', 'user.name', 'Bevel Workflow']);
    await git(repo, ['config', 'user.email', 'workflow@bevel']);
    await git(repo, ['fetch', '-q', 'origin']);
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const oldBase = await git(repo, ['rev-parse', `refs/remotes/origin/${GIT_DRAFT}:KnowledgeBase/Old.md`]);

    // Authors are stored sealed and indexed with the deployment's keys. A database of today under the same key
    // seals them, and what it stored is copied into the old table as text.
    const sealer = await openMigratedScratchDb('sealer', { piiKey });
    closes.push(sealer.close);
    const oldSave = async (row: { ws: string; branch: string; path: string; text: string | null; base?: string; savedAt: string; author: { name: string; email: string }; madeBy?: { name: string; email: string } }) => {
      const [made] = await sealer.db.insert(changeQueue).values({
        workspaceId: 'sealing', kind: 'save',
        authorEmail: row.author.email, authorEmailBidx: row.author.email, authorName: row.author.name,
        madeByEmail: row.madeBy?.email ?? null, madeByEmailBidx: row.madeBy?.email ?? null, madeByName: row.madeBy?.name ?? null,
      }).returning({ id: changeQueue.id });
      const [by] = (await sealer.db.execute(sql`select * from change_queue where id = ${made!.id}`)).rows as Array<Record<string, string | null>>;
      const blob = row.text === null ? null : await store.putContent(Buffer.from(row.text));
      await db.execute(sql`insert into draft_saves (workspace_id, branch, path, blob_id, mode, base_blob_id, author_email, author_email_bidx, author_name, made_by_email, made_by_email_bidx, made_by_name, saved_at)
        values (${row.ws}, ${row.branch}, ${row.path}, ${blob}, ${blob === null ? null : '100644'}, ${row.base ?? null}, ${by!.author_email}, ${by!.author_email_bidx}, ${by!.author_name}, ${by!.made_by_email}, ${by!.made_by_email_bidx}, ${by!.made_by_name}, ${row.savedAt}::timestamp)`);
      return blob;
    };
    const ann = { name: 'Ann', email: 'ann@x.io' };
    const bob = { name: 'Bob', email: 'bob@x.io' };
    const draft = { ws: encodeURIComponent(GIT_DRAFT), branch: GIT_DRAFT };
    // Inserted out of the order they were saved in.
    const third = await oldSave({ ...draft, path: 'KnowledgeBase/C.md', text: '# C, by the bot for Bob\n', savedAt: '2026-12-01 10:03:00', author: { name: 'Scribe', email: 'scribe@agent.hexis' }, madeBy: bob });
    const first = await oldSave({ ...draft, path: 'KnowledgeBase/A.md', text: '# A, by Ann\n', savedAt: '2026-12-01 10:01:00', author: ann });
    await oldSave({ ...draft, path: 'KnowledgeBase/Old.md', text: null, base: oldBase, savedAt: '2026-12-01 10:02:00', author: bob });
    const other = await oldSave({ ws: 'cy%2Fdraft', branch: 'cy/draft', path: 'KnowledgeBase/A.md', text: '# A, on another draft\n', savedAt: '2026-12-01 10:00:00', author: ann });

    await runCoreMigrations(db, coreMigrationsDir());

    expect((await db.execute(sql`select to_regclass('public.draft_saves') is null as gone`)).rows).toEqual([{ gone: true }]);
    const moved = (await db.execute(sql`select q.workspace_id, q.branch, q.kind, q.status, q.message, q.created_at::text as at,
        i.seq, i.operation, i.path, i.blob_id, i.mode, i.base_blob_id
        from change_queue q join change_queue_items i on i.queue_id = q.id order by q.id, i.seq`)).rows;
    const entry = { kind: 'save', status: 'waiting', message: null, seq: 0 };
    expect(moved).toEqual([
      { ...entry, workspace_id: OTHER_WS, branch: '~primary~cy/draft', at: '2026-12-01 10:00:00', operation: 'write', path: 'KnowledgeBase/A.md', blob_id: other, mode: '100644', base_blob_id: null },
      { ...entry, workspace_id: WS, branch: DRAFT, at: '2026-12-01 10:01:00', operation: 'write', path: 'KnowledgeBase/A.md', blob_id: first, mode: '100644', base_blob_id: null },
      { ...entry, workspace_id: WS, branch: DRAFT, at: '2026-12-01 10:02:00', operation: 'delete', path: 'KnowledgeBase/Old.md', blob_id: null, mode: null, base_blob_id: oldBase },
      { ...entry, workspace_id: WS, branch: DRAFT, at: '2026-12-01 10:03:00', operation: 'write', path: 'KnowledgeBase/C.md', blob_id: third, mode: '100644', base_blob_id: null },
    ]);
    expect((await db.execute(sql`select count(*)::int as n from change_queue`)).rows).toEqual([{ n: 4 }]);

    // Read back through the service: authors opened and equal to what was sealed.
    const saves = new DraftSavesService(db);
    const read = await saves.savesOf(WS);
    expect(read.map((s) => [s.path, s.authorName, s.authorEmail, s.madeBy ?? null, s.blobId, s.baseBlobId])).toEqual([
      ['KnowledgeBase/A.md', 'Ann', 'ann@x.io', null, first, null],
      ['KnowledgeBase/C.md', 'Scribe', 'scribe@agent.hexis', { name: 'Bob', email: 'bob@x.io' }, third, null],
      ['KnowledgeBase/Old.md', 'Bob', 'bob@x.io', null, null, oldBase],
    ]);
    // The blind index still finds them: it is what erasure looks a person up by.
    const [byBidx] = await db.select({ id: changeQueue.id }).from(changeQueue).where(eq(changeQueue.madeByEmailBidx, 'bob@x.io'));
    expect(byBidx).toBeDefined();
    expect(await saves.draftsWithSavesOlderThan(60_000)).toEqual(expect.arrayContaining([{ workspaceId: WS, branch: DRAFT }, { workspaceId: OTHER_WS, branch: '~primary~cy/draft' }]));

    // A bundle commits them, one commit per person, and settles them.
    expect((await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, GIT_DRAFT)).kind).toBe('committed');
    const log = (await git(upstream, ['log', '--format=%an <%ae>|%(trailers:key=Made-by,valueonly,separator=;)|%s', '-4', GIT_DRAFT])).split('\n').map((l) => l.trim());
    expect(log).toEqual([
      'Scribe <scribe@agent.hexis>|Bob <bob@x.io>|Update KnowledgeBase/C.md',
      'Bob <bob@x.io>||Update KnowledgeBase/Old.md',
      'Ann <ann@x.io>||Update KnowledgeBase/A.md',
      'Seed <seed@x>||main',
    ]);
    expect(await git(upstream, ['show', `${GIT_DRAFT}:KnowledgeBase/A.md`])).toBe('# A, by Ann');
    expect(await git(upstream, ['ls-tree', GIT_DRAFT, 'KnowledgeBase/Old.md'])).toBe('');
    expect(await saves.savesOf(WS)).toEqual([]);
    expect((await db.execute(sql`select count(*)::int as n from change_queue where workspace_id = ${WS} and status = 'applied'`)).rows).toEqual([{ n: 3 }]);
    expect((await saves.savesOf(OTHER_WS)).map((s) => s.blobId)).toEqual([other]);
  }, PG_TEST_TIMEOUT);
});
