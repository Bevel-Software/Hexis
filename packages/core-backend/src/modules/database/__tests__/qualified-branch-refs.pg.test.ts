import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { closeDb, createDb, type Database } from '../connection.js';
import { coreMigrationsDir } from '../../../assets.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, scratchDatabaseUrl } from '../../../__tests__/pg-scratch.js';

const tables = ['change_requests', 'file_locks', 'pending_commits', 'draft_review_baselines', 'draft_saves', 'change_queue'] as const;
const folders: string[] = [];
const open: Database[] = [];

function oldHistory(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'hexis-before-0036-'));
  folders.push(folder);
  cpSync(coreMigrationsDir(), folder, { recursive: true });
  const journalPath = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx < 36);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
}

const snapshot = async (db: Database) => Promise.all(tables.map(async (table) =>
  (await db.execute(sql.raw(`select * from "${table}" order by 1, 2`))).rows,
));

describe.skipIf(!PG_ADMIN_URL)('migration 0036 on old branch rows', () => {
  afterAll(async () => {
    for (const db of open) await closeDb(db);
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('qualifies all stored names once and keeps the rest of each row', async () => {
    const db = createDb(await scratchDatabaseUrl('qualified_branches'), { piiKey: randomBytes(32).toString('base64') });
    open.push(db);
    await migrate(db, { migrationsFolder: oldHistory(), migrationsTable: '__drizzle_migrations_core' });
    await db.execute(sql`insert into users (id, email, name) values ('00000000-0000-4000-8000-000000000001', 'test@example.com', 'Test')`);
    for (const branch of ['main', 'alice/a', '~docs~alice/a']) {
      const id = encodeURIComponent(branch);
      await db.execute(sql`insert into change_requests (source_branch, target_branch, title, author_email, author_name) values (${branch}, 'main', 'Kept', 'test@example.com', 'Test')`);
      await db.execute(sql`insert into file_locks (workspace_id, branch, path, holder_user_id, holder_name, expires_at) values (${id}, ${branch}, 'a.md', '00000000-0000-4000-8000-000000000001', 'Test', now() + interval '1 hour')`);
      await db.execute(sql`insert into pending_commits (workspace_id, branch, path, author_email, author_name) values (${id}, ${branch}, 'a.md', 'test@example.com', 'Test')`);
      await db.execute(sql`insert into draft_review_baselines (workspace_id, path, blob_id) values (${id}, 'a.md', 'blob')`);
      await db.execute(sql`insert into draft_saves (workspace_id, branch, path, author_email, author_email_bidx, author_name) values (${id}, ${branch}, 'a.md', 'test@example.com', 'index', 'Test')`);
      await db.execute(sql`insert into change_queue (workspace_id, branch, kind, author_email, author_email_bidx, author_name) values (${id}, ${branch}, 'save', 'test@example.com', 'index', 'Test')`);
    }
    await db.execute(sql`insert into change_queue (workspace_id, branch, kind, author_email, author_email_bidx, author_name) values ('main', '', 'incoming', 'test@example.com', 'index', 'Test')`);
    const before = await snapshot(db);
    const qualify = (name: string) => name.startsWith('~') ? name : `~primary~${name}`;
    const expected = before.map((rows, i) => rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value];
      if (['source_branch', 'target_branch', 'workspace_id'].includes(key) || (key === 'branch' && (tables[i] !== 'change_queue' || value !== ''))) return [key, qualify(value)];
      return [key, value];
    }))));
    const migration = readFileSync(path.join(coreMigrationsDir(), '0036_qualified_branch_refs.sql'), 'utf8');
    const run = async () => {
      for (const statement of migration.split('--> statement-breakpoint')) await db.execute(sql.raw(statement));
    };
    await run();
    const first = await snapshot(db);
    // Rows whose primary keys changed can sort differently after qualification.
    const sorted = (rows: unknown[][]) => rows.map((table) => table.map((row) => JSON.stringify(row)).sort());
    expect(sorted(first)).toEqual(sorted(expected));
    await run();
    expect(await snapshot(db)).toEqual(first);
  }, PG_TEST_TIMEOUT);
});
