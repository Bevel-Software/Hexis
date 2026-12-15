import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { closeDb, createDb, type Database } from '../connection.js';
import { runCoreMigrations } from '../migrate.js';
import { coreMigrationsDir } from '../../../assets.js';
import { IndexOnWrite, SealOnWrite } from '../../../shared/column-crypto.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, scratchDatabaseUrl } from '../../../__tests__/pg-scratch.js';

/**
 * Migration 0028 on a real Postgres, from both states a deployment can be in
 * when it starts on this release: an empty database, and one already running
 * the history to 0027. The columns are nullable and carry no backfill, so an
 * upgrade must change nothing about the rows it finds.
 *
 * Runs where `TEST_DATABASE_URL` names a server this role may create
 * databases on, each test in a scratch database of its own.
 */
const KEY = randomBytes(32).toString('base64');
const open: Database[] = [];
const folders: string[] = [];

/** The core history as it stood BEFORE 0028: the packaged folder minus 0028, in a folder of this test's own. */
function historyBefore0028(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'hexis-core-before-0028-'));
  folders.push(folder);
  cpSync(coreMigrationsDir(), folder, { recursive: true });
  rmSync(path.join(folder, '0028_agent_client.sql'), { force: true });
  rmSync(path.join(folder, 'meta', '0028_snapshot.json'), { force: true });
  const journalPath = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx < 28);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  return folder;
}

/** One person, written the way the app does: the PII columns sealed and indexed. */
async function addUser(db: Database): Promise<void> {
  const seal = (plain: string) => new SealOnWrite(plain) as unknown as string;
  const index = (plain: string) => new IndexOnWrite(plain) as unknown as string;
  await db.execute(
    sql`insert into users (email, email_bidx, name) values (${seal('ada@example.com')}, ${index('ada@example.com')}, ${seal('Ada')})`,
  );
}

/** One person with one recorded page call, one key and one connection, written through the columns a 0027 deployment knows. */
async function olderDeployment(): Promise<Database> {
  const db = createDb(await scratchDatabaseUrl('hexis_agent_client'), { piiKey: KEY });
  open.push(db);
  await migrate(db, {
    migrationsFolder: historyBefore0028(),
    migrationsTable: '__drizzle_migrations_core',
  });
  await addUser(db);
  // One row in each table 0028 touches, so the no-backfill claim covers them
  // all: an OAuth client with its connection, a key, and an event of both.
  await db.execute(sql`insert into oauth_clients (client_id) values ('audit-client')`);
  await db.execute(sql`
    insert into api_tokens (user_id, token_hash, label)
    values ((select id from users limit 1), 'hash-before-0028', 'CI pipeline')
  `);
  await db.execute(sql`
    insert into agent_connections (user_id, client_id, agent_key)
    values ((select id from users limit 1), 'audit-client', 'audit-client')
  `);
  await db.execute(sql`
    insert into agent_events (user_id, key_id, kind, name, outcome)
    values ((select id from users limit 1), (select id from api_tokens limit 1), 'capability', 'read_file', 'ok')
  `);
  return db;
}

/** The columns migration 0028 adds, as Postgres reports them: table, column, type. */
const columns = async (db: Database) =>
  (
    await db.execute(sql`
      select table_name, column_name, data_type, is_nullable from information_schema.columns
      where table_name in ('agent_events', 'agent_connections', 'api_tokens')
        and column_name in ('client_name', 'client_version', 'last_client_name', 'last_client_version')
        -- agent_connections.client_name is the REGISTERED name (migration 0012),
        -- older than this change; the client_name this migration adds is the
        -- event's. Keep the pre-existing one out so the query answers exactly
        -- what 0028 added.
        and not (table_name = 'agent_connections' and column_name = 'client_name')
      order by table_name, column_name
    `)
  ).rows.map((r) => Object.values(r).join(':'));

describe.skipIf(!PG_ADMIN_URL)('migration 0028 (the client columns), on a real Postgres', () => {
  afterAll(async () => {
    for (const db of open.splice(0)) await closeDb(db);
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  /** The tables 0028 touches, and the columns it adds to each — the only change it may make to an existing row. */
  const ADDED_BY_0028 = {
    agent_events: ['client_name', 'client_version'],
    agent_connections: ['last_client_name', 'last_client_version'],
    api_tokens: ['last_client_name', 'last_client_version'],
  } as const;

  /** Every row of the three tables, ordered by id for a stable comparison. */
  const snapshot = async (db: Database) =>
    Object.fromEntries(
      await Promise.all(
        (Object.keys(ADDED_BY_0028) as (keyof typeof ADDED_BY_0028)[]).map(async (table) => [
          table,
          (await db.execute(sql`select * from ${sql.identifier(table)} order by id`)).rows,
        ]),
      ),
    ) as Record<keyof typeof ADDED_BY_0028, Record<string, unknown>[]>;

  it(
    'applies on an empty database: the client columns exist, nullable',
    async () => {
      const db = createDb(await scratchDatabaseUrl('hexis_agent_client'), { piiKey: KEY });
      open.push(db);
      await runCoreMigrations(db, coreMigrationsDir());

      expect(await columns(db)).toEqual([
        'agent_connections:last_client_name:text:YES',
        'agent_connections:last_client_version:text:YES',
        'agent_events:client_name:text:YES',
        'agent_events:client_version:text:YES',
        'api_tokens:last_client_name:text:YES',
        'api_tokens:last_client_version:text:YES',
      ]);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'applies on a database at 0027, leaving every recorded row exactly as it was, with null clients',
    async () => {
      const db = await olderDeployment();
      expect(await columns(db)).toEqual([]);
      const before = await snapshot(db);
      for (const rows of Object.values(before)) expect(rows).toHaveLength(1);

      await runCoreMigrations(db, coreMigrationsDir());

      expect(await columns(db)).toHaveLength(6);
      const after = await snapshot(db);
      for (const [table, added] of Object.entries(ADDED_BY_0028)) {
        expect(after[table as keyof typeof ADDED_BY_0028]).toHaveLength(before[table as keyof typeof ADDED_BY_0028].length);
        // Every pre-existing column keeps its value; the added columns arrive
        // null — no backfill.
        expect(
          after[table as keyof typeof ADDED_BY_0028].map((row) =>
            Object.fromEntries(Object.entries(row).filter(([column]) => !(added as readonly string[]).includes(column))),
          ),
        ).toEqual(before[table as keyof typeof ADDED_BY_0028]);
        for (const row of after[table as keyof typeof ADDED_BY_0028]) {
          for (const column of added) expect(row[column]).toBeNull();
        }
      }
    },
    PG_TEST_TIMEOUT,
  );
});
