import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { closeDb, createDb, type Database } from '../modules/database/connection.js';
import { runCoreMigrations } from '../modules/database/migrate.js';
import { coreMigrationsDir } from '../assets.js';

/**
 * The one fixture for tests that cross a real Postgres. They run where
 * `TEST_DATABASE_URL` names a server this role may create databases on (CI
 * carries one as a service container) and are skipped elsewhere
 * (`describe.skipIf(!PG_ADMIN_URL)`). Each test works in a scratch database
 * of its own, made by {@link scratchDatabaseUrl} and dropped by
 * {@link dropScratchDatabases}; the database the URL names is only connected
 * to, never written.
 *
 * A test that wants the schema as a deployment has it opens the database
 * through {@link openMigratedScratchDb}: this fixture is the one place
 * outside the database module that knows how a core database is connected
 * to and migrated, so a module's test need not import those files itself.
 */
export const PG_ADMIN_URL = process.env.TEST_DATABASE_URL;

/** Long enough for migrations, and for dropping every scratch database one after another. */
export const PG_TEST_TIMEOUT = 120_000;

const created: string[] = [];

/** Run `fn` on a connection to the admin URL, closed afterwards. */
export async function withPgAdmin<T>(fn: (admin: pg.Client) => Promise<T>): Promise<T> {
  const admin = new pg.Client({ connectionString: PG_ADMIN_URL });
  await admin.connect();
  try {
    return await fn(admin);
  } finally {
    await admin.end();
  }
}

/** A fresh database for this test, named with `prefix`; its URL. */
export async function scratchDatabaseUrl(prefix: string): Promise<string> {
  const name = `${prefix}_${randomBytes(6).toString('hex')}`;
  await withPgAdmin((admin) => admin.query(`create database ${name}`));
  created.push(name);
  const url = new URL(PG_ADMIN_URL!);
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * A scratch database at the current core schema — created, connected to with
 * the PII key given (a fresh random one when none is), and every core
 * migration run — as a module's test wants it. `url` reaches the same
 * database, for a test that opens a connection of its own. `close` ends the connection;
 * {@link dropScratchDatabases} drops the database afterwards as for any other.
 * With `before`, only the steps before that number are applied: the database
 * an earlier release left.
 */
export async function openMigratedScratchDb(
  prefix: string,
  opts: { piiKey?: string; before?: number } = {},
): Promise<{ db: Database; url: string; close: () => Promise<void> }> {
  const piiKey = opts.piiKey ?? randomBytes(32).toString('base64');
  const url = await scratchDatabaseUrl(prefix);
  const db = createDb(url, { piiKey });
  try {
    if (opts.before === undefined) await runCoreMigrations(db, coreMigrationsDir());
    else await migrateBefore(db, opts.before);
  } catch (err) {
    // The caller never receives the handle on this path, so the pool is
    // closed here; the database itself is dropped with the others.
    await closeDb(db);
    throw err;
  }
  return { db, url, close: () => closeDb(db) };
}

/** The core history up to, and without, step number `before`. */
async function migrateBefore(db: Database, before: number): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), 'core-history-'));
  try {
    await cp(coreMigrationsDir(), folder, { recursive: true });
    const file = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(file, 'utf8')) as { entries: { idx: number }[] };
    await writeFile(file, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < before) }));
    await migrate(db, { migrationsFolder: folder, migrationsTable: '__drizzle_migrations_core' });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Drop every scratch database this file made; for `afterAll`, with {@link PG_TEST_TIMEOUT}. */
export async function dropScratchDatabases(): Promise<void> {
  const names = created.splice(0);
  if (names.length === 0) return;
  await withPgAdmin(async (admin) => {
    for (const name of names) await admin.query(`drop database if exists ${name} with (force)`);
  });
}
