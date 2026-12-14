import { afterAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq, sql } from 'drizzle-orm';
import { closeDb, createDb, type Database } from '../connection.js';
import { runCoreMigrations } from '../migrate.js';
import { changeQueue } from '../index.js';
import { coreMigrationsDir } from '../../../assets.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, scratchDatabaseUrl } from '../../../__tests__/pg-scratch.js';
import { DraftBundler, DraftSavesService, NodeGitRunner } from '../../version-control/index.js';
import { GitDraftStore } from '../../workspace/index.js';

/**
 * Migration 0041 on a database whose `draft_saves` holds saves: each row
 * becomes one waiting entry of the change queue with one item, in the order
 * they were saved, its author copied sealed as it was and read back the same;
 * the table goes; a bundle then commits them. Runs where `TEST_DATABASE_URL`
 * names a server.
 */

const execFileAsync = promisify(execFile);
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Seed', GIT_AUTHOR_EMAIL: 'seed@x', GIT_COMMITTER_NAME: 'Seed', GIT_COMMITTER_EMAIL: 'seed@x' };
const git = async (cwd: string, args: string[]) => (await execFileAsync('git', args, { cwd, env: ENV })).stdout.toString().trim();

const folders: string[] = [];
const open: Database[] = [];

/** The migrations up to and with 0040: the schema `draft_saves` last had. */
function historyTo0040(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'hexis-before-0041-'));
  folders.push(folder);
  cpSync(coreMigrationsDir(), folder, { recursive: true });
  const journalPath = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 40);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
}

describe.skipIf(!PG_ADMIN_URL)('migration 0041 on a draft_saves with saves', () => {
  afterAll(async () => {
    for (const db of open) await closeDb(db);
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('moves each save into one entry with one item, in the order saved, with its author as it was, and a bundle commits them', async () => {
    const piiKey = randomBytes(32).toString('base64');
    const db = createDb(await scratchDatabaseUrl('draft_saves_0041'), { piiKey });
    open.push(db);
    await migrate(db, { migrationsFolder: historyTo0040(), migrationsTable: '__drizzle_migrations_core' });
    expect((await db.execute(sql`select to_regclass('public.draft_saves') is not null as there`)).rows).toEqual([{ there: true }]);

    // The git side: a draft on a remote, and the shared repository holding the saves' content.
    const root = await fs.mkdtemp(path.join(tmpdir(), 'draft-saves-0041-'));
    folders.push(root);
    const DRAFT = 'ann/draft';
    const WS = encodeURIComponent(DRAFT);
    const upstream = path.join(root, 'upstream.git');
    const seed = path.join(root, 'seed');
    const repo = path.join(root, 'repo.git');
    await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
    await fs.mkdir(path.join(seed, 'KnowledgeBase'), { recursive: true });
    await git(seed, ['init', '-q', '-b', 'main']);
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
    const store = new GitDraftStore(new NodeGitRunner(), repo);
    const oldBase = await git(repo, ['rev-parse', `refs/remotes/origin/${DRAFT}:KnowledgeBase/Old.md`]);

    // A save of the old table, its author sealed and indexed as the application
    // seals them: written through the queue's own columns, which use the same
    // keys, then copied over as stored text.
    const oldSave = async (row: { ws: string; branch: string; path: string; text: string | null; base?: string | null; savedAt: string; author: { name: string; email: string }; madeBy?: { name: string; email: string } }) => {
      const [sealed] = await db.insert(changeQueue).values({
        workspaceId: 'sealing', kind: 'save',
        authorEmail: row.author.email, authorEmailBidx: row.author.email, authorName: row.author.name,
        madeByEmail: row.madeBy?.email ?? null, madeByEmailBidx: row.madeBy?.email ?? null, madeByName: row.madeBy?.name ?? null,
      }).returning({ id: changeQueue.id });
      const blob = row.text === null ? null : await store.putContent(Buffer.from(row.text));
      await db.execute(sql`insert into draft_saves (workspace_id, branch, path, blob_id, mode, base_blob_id, author_email, author_email_bidx, author_name, made_by_email, made_by_email_bidx, made_by_name, saved_at)
        select ${row.ws}, ${row.branch}, ${row.path}, ${blob}, ${blob === null ? null : '100644'}, ${row.base ?? null}, author_email, author_email_bidx, author_name, made_by_email, made_by_email_bidx, made_by_name, ${row.savedAt}::timestamp
        from change_queue where id = ${sealed!.id}`);
      await db.delete(changeQueue).where(eq(changeQueue.id, sealed!.id));
      return blob;
    };
    const ann = { name: 'Ann', email: 'ann@x.io' };
    const bob = { name: 'Bob', email: 'bob@x.io' };
    // Inserted out of the order they were saved in.
    const third = await oldSave({ ws: WS, branch: DRAFT, path: 'KnowledgeBase/C.md', text: '# C, by the bot for Bob\n', savedAt: '2026-12-01 10:03:00', author: { name: 'Scribe', email: 'scribe@agent.hexis' }, madeBy: bob });
    const first = await oldSave({ ws: WS, branch: DRAFT, path: 'KnowledgeBase/A.md', text: '# A, by Ann\n', savedAt: '2026-12-01 10:01:00', author: ann });
    await oldSave({ ws: WS, branch: DRAFT, path: 'KnowledgeBase/Old.md', text: null, base: oldBase, savedAt: '2026-12-01 10:02:00', author: bob });
    const other = await oldSave({ ws: 'cy%2Fdraft', branch: 'cy/draft', path: 'KnowledgeBase/A.md', text: '# A, on another draft\n', savedAt: '2026-12-01 10:00:00', author: ann });
    // An entry already in the queue, of a default branch, with a message of its own: left as it is.
    const [kept] = await db.insert(changeQueue).values({ workspaceId: 'main', branch: 'main', kind: 'save', message: 'A change of its own', authorEmail: 'ann@x.io', authorEmailBidx: 'ann@x.io', authorName: 'Ann' }).returning({ id: changeQueue.id });

    await runCoreMigrations(db, coreMigrationsDir());

    expect((await db.execute(sql`select to_regclass('public.draft_saves') is null as gone`)).rows).toEqual([{ gone: true }]);
    const moved = (await db.execute(sql`select q.id::int as id, q.workspace_id, q.branch, q.kind, q.status, q.message, q.created_at::text as at,
        i.seq, i.operation, i.path, i.blob_id, i.mode, i.base_blob_id
        from change_queue q join change_queue_items i on i.queue_id = q.id where q.id <> ${kept!.id} order by q.id, i.seq`)).rows as Array<Record<string, unknown>>;
    expect(moved.map((row) => { const rest = { ...row }; delete rest.id; return rest; })).toEqual([
      { workspace_id: 'cy%2Fdraft', branch: 'cy/draft', kind: 'save', status: 'waiting', message: null, at: '2026-12-01 10:00:00', seq: 0, operation: 'write', path: 'KnowledgeBase/A.md', blob_id: other, mode: '100644', base_blob_id: null },
      { workspace_id: WS, branch: DRAFT, kind: 'save', status: 'waiting', message: null, at: '2026-12-01 10:01:00', seq: 0, operation: 'write', path: 'KnowledgeBase/A.md', blob_id: first, mode: '100644', base_blob_id: null },
      { workspace_id: WS, branch: DRAFT, kind: 'save', status: 'waiting', message: null, at: '2026-12-01 10:02:00', seq: 0, operation: 'delete', path: 'KnowledgeBase/Old.md', blob_id: null, mode: null, base_blob_id: oldBase },
      { workspace_id: WS, branch: DRAFT, kind: 'save', status: 'waiting', message: null, at: '2026-12-01 10:03:00', seq: 0, operation: 'write', path: 'KnowledgeBase/C.md', blob_id: third, mode: '100644', base_blob_id: null },
    ]);
    // Ids in the order saved; nothing else in the queue but the entry that was there.
    const ids = moved.map((r) => r.id as number);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    expect((await db.execute(sql`select count(*)::int as n from change_queue`)).rows).toEqual([{ n: 5 }]);
    const [own] = await db.select().from(changeQueue).where(eq(changeQueue.id, kept!.id));
    expect(own).toMatchObject({ message: 'A change of its own', status: 'waiting', authorName: 'Ann' });

    // Read back through the service: authors opened and equal to what was sealed.
    const saves = new DraftSavesService(db);
    const read = await saves.savesOf(WS);
    expect(read.map((s) => [s.path, s.authorName, s.authorEmail, s.madeBy ?? null, s.blobId, s.baseBlobId])).toEqual([
      ['KnowledgeBase/A.md', 'Ann', 'ann@x.io', null, first, null],
      ['KnowledgeBase/C.md', 'Scribe', 'scribe@agent.hexis', { name: 'Bob', email: 'bob@x.io' }, third, null],
      ['KnowledgeBase/Old.md', 'Bob', 'bob@x.io', null, null, oldBase],
    ]);
    // The blind index still finds them: it is what erasure looks a person up by.
    const [byBidx] = (await db.select({ id: changeQueue.id }).from(changeQueue).where(eq(changeQueue.madeByEmailBidx, 'bob@x.io')));
    expect(byBidx).toBeDefined();
    expect(await saves.draftsWithSavesOlderThan(60_000)).toEqual(expect.arrayContaining([{ workspaceId: WS, branch: DRAFT }, { workspaceId: 'cy%2Fdraft', branch: 'cy/draft' }]));

    // A bundle commits them, one commit per person, and settles them.
    expect((await new DraftBundler({ saves, runner: new NodeGitRunner(), repoDir: repo }).bundle(WS, DRAFT)).kind).toBe('committed');
    const log = (await git(upstream, ['log', '--format=%an <%ae>|%(trailers:key=Made-by,valueonly,separator=;)|%s', '-4', DRAFT])).split('\n').map((l) => l.trim());
    expect(log).toEqual([
      'Scribe <scribe@agent.hexis>|Bob <bob@x.io>|Update KnowledgeBase/C.md',
      'Bob <bob@x.io>||Update KnowledgeBase/Old.md',
      'Ann <ann@x.io>||Update KnowledgeBase/A.md',
      'Seed <seed@x>||main',
    ]);
    expect(await git(upstream, ['show', `${DRAFT}:KnowledgeBase/A.md`])).toBe('# A, by Ann');
    expect(await git(upstream, ['ls-tree', DRAFT, 'KnowledgeBase/Old.md'])).toBe('');
    expect(await saves.savesOf(WS)).toEqual([]);
    expect((await db.execute(sql`select count(*)::int as n from change_queue where workspace_id = ${WS} and status = 'applied'`)).rows).toEqual([{ n: 3 }]);
    expect((await saves.savesOf('cy%2Fdraft')).map((s) => s.blobId)).toEqual([other]);
  }, PG_TEST_TIMEOUT);
});
