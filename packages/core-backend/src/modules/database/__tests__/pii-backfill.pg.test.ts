import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { eq, inArray, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, createDb, type Database } from '../connection.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCoreMigrations, runEnterpriseMigrations, runPiiBackfill, type PiiBackfillSpec, type PiiBlindIndex } from '../migrate.js';
import { prFileApprovals, users } from '../core-schema.js';
import { coreMigrationsDir } from '../../../assets.js';
import { PII_CIPHERTEXT_PREFIX, derivePiiKeys, isEncryptedBlob } from '../../../shared/column-crypto.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, scratchDatabaseUrl } from '../../../__tests__/pg-scratch.js';

/**
 * Personal data in a real Postgres: what a database handle stores under its
 * key, and the backfill that seals what an older version left in clear. The
 * backfill rewrites every personal-data row of a deployment once, with no
 * second chance, and deletes rows on the way (the duplicate collapse) — so
 * what it does is pinned here through the one entry point a start uses,
 * `runCoreMigrations`, and read back over a plain connection that holds no
 * key, which sees what a dump would.
 *
 * Runs where `TEST_DATABASE_URL` names a server this role may create
 * databases on, each test in a scratch database of its own (`pg-scratch.ts`).
 */
const ADMIN_URL = PG_ADMIN_URL;
const TIMEOUT = PG_TEST_TIMEOUT;
const KEY = randomBytes(32).toString('base64');
const keys = derivePiiKeys(KEY);

const TABLES = [
  'users',
  'pr_file_approvals',
  'pr_merge_log',
  'change_requests',
  'file_locks',
] as const;

type Row = Record<string, unknown>;
type Query = (text: string) => Promise<Row[]>;

const open: Database[] = [];
const plain: pg.Pool[] = [];
/** Temporary folders a test made (an overlay's migration history); removed in `afterAll`. */
const folders: string[] = [];

/** A scratch database of this test's own; dropped in `afterAll`. */
const scratchDatabase = () => scratchDatabaseUrl('hexis_pii');

/** The application's handle on a schema, holding `key`. */
function handle(url: string, opts: { schema?: string; key?: string | null } = {}): Database {
  const piiKey = opts.key === null ? undefined : (opts.key ?? KEY);
  const db = createDb(url, { ...(opts.schema ? { schema: opts.schema } : {}), ...(piiKey ? { piiKey } : {}) });
  open.push(db);
  return db;
}

/** What is STORED, read over a connection that holds no key — as a dump would show it. */
function stored(url: string, schema?: string): Query {
  const pool = new pg.Pool({ connectionString: url, ...(schema ? { options: `-c search_path=${schema}` } : {}) });
  plain.push(pool);
  return async (text) => (await pool.query(text)).rows as Row[];
}

/**
 * A schema as an upgrade finds it: the SQL history applied — migration
 * 0016's nullable blind-index columns included — and nothing sealed yet. That
 * is the state between the history and the backfill, and the one rows of an
 * older version can be planted in.
 */
async function beforeTheBackfill(
  url: string,
  opts: { schema?: string; key?: string } = {},
): Promise<{ db: Database; q: Query }> {
  const db = handle(url, opts);
  if (opts.schema) await db.execute(sql.raw(`create schema if not exists "${opts.schema}"`));
  await migrate(db, {
    migrationsFolder: coreMigrationsDir(),
    migrationsTable: '__drizzle_migrations_core',
    migrationsSchema: opts.schema,
  });
  return { db, q: stored(url, opts.schema) };
}

/** Rows as an older version wrote them: plaintext, no blind index. */
async function plantLegacyRows(q: Query): Promise<void> {
  await q(`insert into users (email, name, avatar_url) values
    ('Ada@Example.com', 'Ada', null),
    ('bo@example.com', 'Bo', 'https://img.example.com/bo.png')`);
  await q(`insert into change_requests
      (source_branch, target_branch, title, author_email, author_name, apply_failure_reason, apply_failed_by_name, apply_failed_at)
    values ('d', 'main', 'A title', 'ada@example.com', 'Ada', 'bo@example.com is not an approver', 'Bo', now())`);
  await q(`insert into pr_merge_log (pr_number, triggered_by_email, triggered_by_name, head_sha_at_merge, merge_method, succeeded, error)
    values (1, 'ada@example.com', 'Ada', 'abc', 'merge', true, null),
           (1, 'bo@example.com', 'Bo', 'abc', 'merge', false, 'Bo has no push right')`);
  await q(`insert into file_locks (workspace_id, branch, path, holder_user_id, holder_name, expires_at)
    select 'w', 'main', 'a.md', id, 'Ada', now() + interval '1 hour' from users where email = 'Ada@Example.com'`);
  // One person's approval and join request, twice, under two spellings of
  // the address: distinct rows to the old unique index, one row to the new.
  await q(`insert into pr_file_approvals (pr_number, path, approver_email, approver_name, head_sha, approved_at)
    values (1, 'a.md', 'ada@example.com', 'Ada', 'abc', now() - interval '2 hours'),
           (1, 'a.md', 'ADA@example.com', 'Ada later', 'abc', now() - interval '1 hour')`);
}

/** Every row of every table the backfill touches, as stored. */
async function everything(q: Query): Promise<string> {
  const out: Record<string, unknown> = {};
  for (const table of TABLES) {
    out[table] = (await q(`select to_jsonb(t) as row from "${table}" t order by to_jsonb(t)::text`)).map((r) => r.row);
  }
  return JSON.stringify(out);
}

/** {@link everything} with the blobs masked: random base64 spells a planted name by chance often enough. */
const everythingReadable = async (q: Query) => (await everything(q)).replace(/"pii:v1:[^"]*"/g, '"sealed"');

const opened = (value: unknown) => keys.read(String(value));
const sealed = (value: unknown) => typeof value === 'string' && isEncryptedBlob(value);

describe.skipIf(!ADMIN_URL)('personal data, on a real Postgres', () => {
  afterEach(async () => {
    await Promise.all(open.splice(0).map((db) => closeDb(db)));
    await Promise.all(plain.splice(0).map((pool) => pool.end()));
  });

  // With the tests' own timeout: every test leaves a scratch database, and
  // dropping them one after the other outlasts the default for a hook.
  afterAll(async () => {
    await dropScratchDatabases();
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  }, TIMEOUT);

  describe('what a handle stores', () => {
    it(
      'seals and indexes what the application writes, and reads it back, a transaction included',
      async () => {
        const url = await scratchDatabase();
        const db = handle(url);
        const q = stored(url);
        await runCoreMigrations(db, coreMigrationsDir());

        await db.insert(users).values({ email: 'Ada@Example.com', emailBidx: 'Ada@Example.com', name: 'Ada' });
        await db.transaction(async (tx) => {
          await tx.insert(users).values({ email: 'bo@example.com', emailBidx: 'bo@example.com', name: 'Bo', avatarUrl: '' });
          // Inside the transaction the handle's key is the one at work too.
          const [bo] = await tx.select().from(users).where(eq(users.emailBidx, ' BO@example.com'));
          expect(bo).toMatchObject({ email: 'bo@example.com', name: 'Bo', avatarUrl: '' });
        });

        const rows = await q(`select email, email_bidx, name, avatar_url from users order by created_at`);
        expect(rows.every((r) => sealed(r.email) && sealed(r.name))).toBe(true);
        expect(rows.map((r) => r.email_bidx)).toEqual([keys.index('ada@example.com'), keys.index('bo@example.com')]);
        // NULL stays NULL and the empty string stays itself.
        expect(rows.map((r) => r.avatar_url)).toEqual([null, '']);

        const found = await db.select().from(users).where(inArray(users.emailBidx, ['ADA@example.com', 'nobody@x.co']));
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ email: 'Ada@Example.com', name: 'Ada', avatarUrl: null });

        await db.update(users).set({ name: 'Ada L.' }).where(eq(users.emailBidx, 'ada@example.com'));
        const [renamed] = await q(`select name from users where email_bidx = '${keys.index('ada@example.com')}'`);
        expect(sealed(renamed!.name)).toBe(true);
        expect(opened(renamed!.name)).toBe('Ada L.');

        // A copied row carries the address its index is made from; the stored
        // index read back beside it is refused as a value to write.
        await db.insert(prFileApprovals).values({
          prNumber: 1, path: 'a.md', approverEmail: 'ada@example.com', approverEmailBidx: 'ada@example.com', approverName: 'Ada', headSha: 'abc',
        });
        const [approval] = await db.select().from(prFileApprovals);
        expect(approval!.approverEmailBidx).toBe(keys.index('ada@example.com'));
        await expect(async () => {
          await db.insert(prFileApprovals).values({ ...approval!, id: undefined, headSha: 'def' });
        }).rejects.toThrow(/stored index/);

        // Raw SQL through the handle reads plaintext as well; the stored form
        // is there for whoever asks for the bytes.
        const [viaSql] = (
          await db.execute(sql`select email, convert_to(email, 'UTF8') as kept from users where email_bidx = ${keys.index('bo@example.com')}`)
        ).rows as Array<{ email: string; kept: Buffer }>;
        expect(viaSql!.email).toBe('bo@example.com');
        expect(sealed(viaSql!.kept.toString('utf8'))).toBe(true);
      },
      TIMEOUT,
    );

    it(
      'a handle that holds no key writes no personal data, and is refused a start',
      async () => {
        const url = await scratchDatabase();
        await runCoreMigrations(handle(url), coreMigrationsDir());
        const keyless = handle(url, { key: null });
        const q = stored(url);

        // drizzle reports the statement that failed; the reason is its cause.
        const refused = { cause: { message: expect.stringMatching(/holds no key/) } };
        await expect(
          keyless.insert(users).values({ email: 'ada@example.com', emailBidx: 'ada@example.com', name: 'Ada' }),
        ).rejects.toMatchObject(refused);
        await expect(
          keyless.select().from(users).where(eq(users.emailBidx, 'ada@example.com')),
        ).rejects.toMatchObject(refused);
        expect(await q(`select 1 from users`)).toHaveLength(0);
        await expect(runCoreMigrations(keyless, coreMigrationsDir())).rejects.toThrow(/holds no personal-data key/);
        // "No key" is the key left out. A blank or malformed one was meant to
        // be a key, and no handle is built with it.
        expect(() => createDb(url, { piiKey: '' })).toThrow(/SECRETS_ENC_KEY/);
        expect(() => createDb(url, { piiKey: 'not-a-key' })).toThrow(/SECRETS_ENC_KEY/);
      },
      TIMEOUT,
    );

    it(
      'two knowledge bases in one database are sealed under their own keys',
      async () => {
        const url = await scratchDatabase();
        const acmeKey = randomBytes(32).toString('base64');
        const zetaKey = randomBytes(32).toString('base64');
        const acme = handle(url, { schema: 't_acme', key: acmeKey });
        const zeta = handle(url, { schema: 't_zeta', key: zetaKey });
        for (const [db, schema] of [[acme, 't_acme'], [zeta, 't_zeta']] as const) {
          await db.execute(sql.raw(`create schema if not exists "${schema}"`));
          await runCoreMigrations(db, coreMigrationsDir());
          await db.insert(users).values({ email: 'ada@example.com', emailBidx: 'ada@example.com', name: `Ada of ${schema}` });
        }

        // The same address, a different index in each: knowing one tenant's
        // says nothing about the other's.
        const q = stored(url);
        const [a] = await q(`select email, email_bidx from t_acme.users`);
        const [z] = await q(`select email, email_bidx from t_zeta.users`);
        expect(a!.email_bidx).toBe(derivePiiKeys(acmeKey).index('ada@example.com'));
        expect(z!.email_bidx).toBe(derivePiiKeys(zetaKey).index('ada@example.com'));
        expect(a!.email_bidx).not.toBe(z!.email_bidx);

        // Each reads its own, in the same process, at the same time.
        const [[mine], [theirs]] = await Promise.all([
          acme.select().from(users).where(eq(users.emailBidx, 'ada@example.com')),
          zeta.select().from(users).where(eq(users.emailBidx, 'ada@example.com')),
        ]);
        expect(mine!.name).toBe('Ada of t_acme');
        expect(theirs!.name).toBe('Ada of t_zeta');

        // And neither opens the other's, even handed the row.
        const [crossed] = (await acme.execute(sql`select name from t_zeta.users`)).rows as Array<{ name: string }>;
        expect(sealed(crossed!.name)).toBe(true);
        // A tenant's dump opens with the tenant's key alone.
        expect(derivePiiKeys(zetaKey).read(String(z!.email))).toBe('ada@example.com');
      },
      TIMEOUT,
    );
  });

  describe('the backfill at start', () => {
    it(
      'seals what an older version wrote, indexes it, and moves the unique constraints',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);

        await runCoreMigrations(db, coreMigrationsDir());

        // users: ciphertext with the spelling kept, the index over the canonical
        // address, and a NULL left a NULL.
        const people = await q(`select email, email_bidx, name, avatar_url from users`);
        expect(people.every((u) => sealed(u.email) && sealed(u.name))).toBe(true);
        const ada = people.find((u) => opened(u.email) === 'Ada@Example.com')!;
        const bo = people.find((u) => opened(u.email) === 'bo@example.com')!;
        expect(ada.email_bidx).toBe(keys.index('ada@example.com'));
        expect(ada.avatar_url).toBeNull();
        expect(opened(bo.avatar_url)).toBe('https://img.example.com/bo.png');
        expect(sealed(bo.avatar_url)).toBe(true);

        // change_requests: the text, the author, the recorded refusal; the
        // body the database defaulted to '' stays ''. The NAME on the refusal
        // goes: an older version kept no address beside it, so nothing could
        // ever find it again for the person it names.
        const [cr] = await q(`select * from change_requests`);
        expect([cr!.title, cr!.author_email, cr!.author_name, cr!.apply_failure_reason].every(sealed)).toBe(true);
        expect(cr!.apply_failed_by_name).toBeNull();
        expect(cr!.apply_failed_by_email_bidx).toBeNull();
        expect(cr!.apply_failed_at).not.toBeNull();
        expect(cr!.body).toBe('');
        expect(opened(cr!.apply_failure_reason)).toBe('bo@example.com is not an approver');
        expect(cr!.author_email_bidx).toBe(keys.index('ada@example.com'));

        const log = await q(`select * from pr_merge_log`);
        expect(log.every((r) => sealed(r.triggered_by_email) && sealed(r.triggered_by_name))).toBe(true);
        expect(log.map((r) => (r.error === null ? null : opened(r.error))).sort()).toEqual(['Bo has no push right', null]);
        expect(log.every((r) => r.error === null || sealed(r.error))).toBe(true);
        expect(log.every((r) => r.triggered_by_email_bidx === keys.index(opened(r.triggered_by_email)))).toBe(true);

        const [lock] = await q(`select * from file_locks`);
        expect(sealed(lock!.holder_name)).toBe(true);
        expect(opened(lock!.holder_name)).toBe('Ada');

        // The two spellings were one person's: the earliest row of each stays.
        const approvals = await q(`select * from pr_file_approvals`);
        expect(approvals).toHaveLength(1);
        expect(opened(approvals[0]!.approver_name)).toBe('Ada');
        expect(approvals[0]!.approver_email_bidx).toBe(keys.index('ada@example.com'));

        // Nothing a dump would show names anyone.
        expect(await everythingReadable(q)).not.toMatch(/example\.com|Ada|Bo /);

        // Uniqueness moved from the raw columns to the blind indexes.
        const indexes = (await q(`select indexname from pg_indexes where schemaname = current_schema()`)).map(
          (r) => r.indexname,
        );
        expect(indexes).toEqual(
          expect.arrayContaining([
            'users_email_bidx_unq',
            'pr_file_approvals_bidx_unq',
          ]),
        );
        expect(indexes).not.toContain('users_email_unique');
        expect(indexes).not.toContain('pr_file_approvals_unq');
        await expect(
          q(`insert into users (email, email_bidx, name) values ('x', '${keys.index('ADA@example.com')}', 'x')`),
        ).rejects.toThrow();
        await expect(q(`insert into users (email, name) values ('x', 'x')`)).rejects.toThrow();

        // Change-request comments are gone, storage and all (migration 0018).
        const [comments] = await q(`select to_regclass('pr_comments')::text as t`);
        expect(comments!.t).toBeNull();

        // And the application reads it back as it was written.
        const [read] = await db.select().from(users).where(eq(users.emailBidx, 'ADA@EXAMPLE.COM '));
        expect(read).toMatchObject({ email: 'Ada@Example.com', name: 'Ada', avatarUrl: null });
      },
      TIMEOUT,
    );

    /**
     * A blob is recognised by its shape, and a title or a name is text a
     * person chose. Before the first backfill nothing is sealed, so a value in
     * that shape is plaintext: trusted, it stayed in clear for good, and the
     * one the key check sampled refused the start under the right key.
     */
    it(
      'seals a value an older version stored in the very shape of a sealed one, and starts',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);
        // Shaped exactly like a blob, under no key at all — and the same with
        // its tag written unpadded, which the two predicates used to disagree
        // about.
        const exact = `pii:v1:${'A'.repeat(16)}:${'B'.repeat(22)}==:Q2xlYXI=`;
        const unpadded = `pii:v1:${'A'.repeat(16)}:${'B'.repeat(22)}:Q2xlYXI=`;
        await q(`update users set name = '${exact}' where email = 'bo@example.com'`);
        await q(`update change_requests set title = '${unpadded}'`);
        await q(`update file_locks set holder_name = '${exact}'`);

        await runCoreMigrations(db, coreMigrationsDir());

        const [bo] = await q(`select name from users where email_bidx = '${keys.index('bo@example.com')}'`);
        expect(bo!.name).not.toBe(exact);
        expect(opened(bo!.name)).toBe(exact);
        const [cr] = await q(`select title from change_requests`);
        expect(cr!.title).not.toBe(unpadded);
        expect(opened(cr!.title)).toBe(unpadded);
        const [lock] = await q(`select holder_name from file_locks`);
        expect(opened(lock!.holder_name)).toBe(exact);
        // And what the application reads back is what was typed.
        const [read] = await db.select().from(users).where(eq(users.emailBidx, 'bo@example.com'));
        expect(read!.name).toBe(exact);
        // A second start finds nothing left to do, and is not refused.
        const after = await everything(q);
        await runCoreMigrations(db, coreMigrationsDir());
        expect(await everything(q)).toBe(after);
      },
      TIMEOUT,
    );

    it(
      'seals a table larger than one batch, every row of it',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);
        await q(`insert into pr_merge_log (pr_number, triggered_by_email, triggered_by_name, head_sha_at_merge, merge_method, succeeded, error)
          select n, 'ada@example.com', 'Ada', 'abc', 'merge', false, 'refusal ' || n from generate_series(2, 1300) n`);

        await runCoreMigrations(db, coreMigrationsDir());

        const [left] = await q(`select count(*)::int as n from pr_merge_log where triggered_by_name not like 'pii:v1:%' or triggered_by_email_bidx is null`);
        expect(left!.n).toBe(0);
        const [all] = await q(`select count(*)::int as n from pr_merge_log`);
        expect(all!.n).toBe(1301);
        const [one] = await q(`select error from pr_merge_log where pr_number = 1300`);
        expect(opened(one!.error)).toBe('refusal 1300');
      },
      TIMEOUT,
    );

    it(
      'keeps the name on a refusal that has its index, and takes it off one that has none',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);
        await runCoreMigrations(db, coreMigrationsDir());
        // Recorded on this release: the name with the index of its address.
        await q(`update change_requests set apply_failed_by_name = '${keys.seal('Bo')}', apply_failed_by_email_bidx = '${keys.index('bo@example.com')}'`);
        // And one an older version, still running, wrote beside it: a name alone.
        await q(`insert into change_requests (source_branch, target_branch, title, author_email, author_email_bidx, author_name, apply_failure_reason, apply_failed_by_name, apply_failed_at)
          values ('e', 'main', '${keys.seal('Another')}', '${keys.seal('ada@example.com')}', '${keys.index('ada@example.com')}', '${keys.seal('Ada')}', 'refused', 'Bo', now())`);

        await runCoreMigrations(db, coreMigrationsDir());

        const rows = await q(`select source_branch, apply_failed_by_name, apply_failure_reason from change_requests order by source_branch`);
        expect(opened(rows[0]!.apply_failed_by_name)).toBe('Bo');
        expect(rows[1]!.apply_failed_by_name).toBeNull();
        expect(opened(rows[1]!.apply_failure_reason)).toBe('refused');
      },
      TIMEOUT,
    );

    it(
      'writes nothing on a second start',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);
        await runCoreMigrations(db, coreMigrationsDir());
        const after = await everything(q);

        await runCoreMigrations(db, coreMigrationsDir());

        expect(await everything(q)).toBe(after);
      },
      TIMEOUT,
    );

    it(
      'stops the start on two accounts with one address, names both, and writes nothing',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);
        await q(`insert into users (email, name) values ('BO@example.com', 'Bo too')`);
        const before = await everything(q);
        const ids = (await q(`select id from users where lower(email) = 'bo@example.com'`)).map((r) => String(r.id));

        const refusal = await runCoreMigrations(db, coreMigrationsDir()).then(
          () => '',
          (err: Error) => err.message,
        );

        expect(refusal).toMatch(/share the same email/);
        for (const id of ids) expect(refusal).toContain(id);
        // One transaction: the rows already rewritten when the conflict was
        // found are rolled back with it, the duplicate collapse included.
        expect(await everything(q)).toBe(before);
      },
      TIMEOUT,
    );

    it(
      'refuses a start under a key that does not open what is sealed, and changes nothing',
      async () => {
        const url = await scratchDatabase();
        const { db, q } = await beforeTheBackfill(url);
        await plantLegacyRows(q);
        await runCoreMigrations(db, coreMigrationsDir());
        const after = await everything(q);

        const rekeyed = handle(url, { key: randomBytes(32).toString('base64') });
        await expect(runCoreMigrations(rekeyed, coreMigrationsDir())).rejects.toThrow(/does not open/);
        expect(await everything(q)).toBe(after);

        await expect(runCoreMigrations(db, coreMigrationsDir())).resolves.toBeUndefined();
      },
      TIMEOUT,
    );

    it(
      'recomputes the index of an address an older writer replaced in clear',
      async () => {
        const { db, q } = await beforeTheBackfill(await scratchDatabase());
        await plantLegacyRows(q);
        await runCoreMigrations(db, coreMigrationsDir());
        // A version from before the upgrade, still running, renames the account:
        // it knows nothing of the index beside the column.
        await q(`update users set email = 'Bo.New@Example.com' where email_bidx = '${keys.index('bo@example.com')}'`);

        await runCoreMigrations(db, coreMigrationsDir());

        const [row] = await q(`select email, email_bidx from users where email_bidx = '${keys.index('bo.new@example.com')}'`);
        expect(sealed(row?.email)).toBe(true);
        expect(opened(row?.email)).toBe('Bo.New@Example.com');
        expect(await q(`select 1 from users where email_bidx = '${keys.index('bo@example.com')}'`)).toHaveLength(0);
      },
      TIMEOUT,
    );

    it(
      "works in a tenant's schema, under the tenant's key, and leaves the default schema alone",
      async () => {
        const url = await scratchDatabase();
        const main = await beforeTheBackfill(url);
        await plantLegacyRows(main.q);
        const untouched = await everything(main.q);
        const tenantKey = randomBytes(32).toString('base64');
        const tenantKeys = derivePiiKeys(tenantKey);
        const tenant = await beforeTheBackfill(url, { schema: 't_acme', key: tenantKey });
        await plantLegacyRows(tenant.q);

        await runCoreMigrations(tenant.db, coreMigrationsDir());

        const people = await tenant.q(`select email, email_bidx from users`);
        expect(people).toHaveLength(2);
        expect(
          people.every((u) => sealed(u.email) && u.email_bidx === tenantKeys.index(tenantKeys.read(String(u.email)))),
        ).toBe(true);
        // Under the tenant's key and no other.
        expect(people.every((u) => !keys.open(String(u.email)).ok)).toBe(true);
        expect(await tenant.q(`select 1 from pr_file_approvals`)).toHaveLength(1);
        expect(await everythingReadable(tenant.q)).not.toMatch(/example\.com/);
        const indexes = (await tenant.q(`select indexname from pg_indexes where schemaname = 't_acme'`)).map((r) => r.indexname);
        expect(indexes).toContain('users_email_bidx_unq');
        expect(indexes).not.toContain('users_email_unique');

        expect(await everything(main.q)).toBe(untouched);
      },
      TIMEOUT,
    );
  });

  /**
   * An overlay seals columns of its own schema with the same backfill, by
   * handing `runEnterpriseMigrations` a spec. Its table here has what core's
   * own do not: two indexed addresses in one row, and one of them optional.
   */
  describe("an overlay's own tables", () => {
    const NOTES: PiiBackfillSpec = {
      name: 'overlay',
      tables: [
        {
          table: 'team_notes',
          key: ['id'],
          encrypted: ['author_email', 'reviewer_email', 'body'],
          bidx: [
            { source: 'author_email', column: 'author_email_bidx' },
            { source: 'reviewer_email', column: 'reviewer_email_bidx' },
          ],
        },
      ],
      marker: { table: 'team_notes', column: 'author_email_bidx' },
      finalize: ['ALTER TABLE "team_notes" ALTER COLUMN "author_email_bidx" SET NOT NULL'],
      keyName: 'OVERLAY_KEY',
    };
    // Typed before anything was sealed, in the very shape of a sealed value.
    const shapedLikeSealed = `${PII_CIPHERTEXT_PREFIX}${'A'.repeat(16)}:${'A'.repeat(22)}==:AAAA`;

    /** The overlay's migration history: the table, its index columns nullable as a SQL history must add them. */
    function overlayHistory(): string {
      const dir = mkdtempSync(path.join(tmpdir(), 'overlay-migrations-'));
      folders.push(dir);
      mkdirSync(path.join(dir, 'meta'));
      writeFileSync(
        path.join(dir, 'meta', '_journal.json'),
        JSON.stringify({ version: '7', dialect: 'postgresql', entries: [{ idx: 0, version: '7', when: 1, tag: '0000_notes', breakpoints: true }] }),
      );
      writeFileSync(
        path.join(dir, '0000_notes.sql'),
        `CREATE TABLE "team_notes" (
           "id" serial PRIMARY KEY,
           "author_email" text NOT NULL,
           "author_email_bidx" text,
           "reviewer_email" text,
           "reviewer_email_bidx" text,
           "body" text
         );`,
      );
      return dir;
    }

    /** A database an older version of the overlay wrote to: its history applied, its rows in clear. */
    async function overlayBeforeTheBackfill(key?: string): Promise<{ url: string; db: Database; q: Query; history: string }> {
      const url = await scratchDatabase();
      const db = handle(url, key ? { key } : {});
      const history = overlayHistory();
      await runEnterpriseMigrations(db, history);
      const q = stored(url);
      await q(`insert into team_notes (author_email, reviewer_email, body) values
                 ('Ada@Example.com', ' Bo@example.com', 'hello'),
                 ('cy@example.com', null, '${shapedLikeSealed}')`);
      return { url, db, q, history };
    }
    const notes = (q: Query) => q(`select * from team_notes order by id`);

    it(
      'are sealed right after its history, with every index it declares, and a second start changes nothing',
      async () => {
        const { db, q, history } = await overlayBeforeTheBackfill();

        await runEnterpriseMigrations(db, history, { piiBackfill: NOTES });

        const [first, second] = await notes(q);
        expect([first!.author_email, first!.reviewer_email, first!.body, second!.author_email].every(sealed)).toBe(true);
        expect(opened(first!.author_email)).toBe('Ada@Example.com');
        // Both addresses of a row are indexed, each under its own column.
        expect(first!.author_email_bidx).toBe(keys.index('ada@example.com'));
        expect(first!.reviewer_email_bidx).toBe(keys.index('bo@example.com'));
        expect(second!.author_email_bidx).toBe(keys.index('cy@example.com'));
        // An address that is not there has no index: not the index of the
        // empty string, which every such row would share.
        expect(second!.reviewer_email).toBeNull();
        expect(second!.reviewer_email_bidx).toBeNull();
        // A first backfill believes no shape: the text typed in the shape of
        // a sealed value is sealed like any other, and reads back as typed.
        expect(second!.body).not.toBe(shapedLikeSealed);
        expect(opened(second!.body)).toBe(shapedLikeSealed);
        // The marker is closed: no later row can be without its index.
        await expect(q(`insert into team_notes (author_email) values ('x@example.com')`)).rejects.toThrow(/author_email_bidx/);

        const after = JSON.stringify(await notes(q));
        await runEnterpriseMigrations(db, history, { piiBackfill: NOTES });
        expect(JSON.stringify(await notes(q))).toBe(after);
      },
      TIMEOUT,
    );

    it(
      'are refused under a key that does not open them, named as the overlay names it',
      async () => {
        const { url, db, q, history } = await overlayBeforeTheBackfill();
        await runEnterpriseMigrations(db, history, { piiBackfill: NOTES });
        const before = JSON.stringify(await notes(q));

        const rekeyed = handle(url, { key: randomBytes(32).toString('base64') });
        await expect(runEnterpriseMigrations(rekeyed, history, { piiBackfill: NOTES })).rejects.toThrow(/OVERLAY_KEY does not open/);
        expect(JSON.stringify(await notes(q))).toBe(before);
      },
      TIMEOUT,
    );

    it(
      'are refused under a wrong key even where the first column of a table holds nothing sealed',
      async () => {
        const { url, db, q, history } = await overlayBeforeTheBackfill();
        await runEnterpriseMigrations(db, history, { piiBackfill: NOTES });
        // Nobody has a reviewer: that column has no sealed value to try a key
        // on, and it is the column this spec lists first. The authors' do.
        await q(`update team_notes set reviewer_email = null, reviewer_email_bidx = null`);
        const table = NOTES.tables[0]!;
        const reviewerFirst: PiiBackfillSpec = {
          ...NOTES,
          tables: [{ ...table, encrypted: ['reviewer_email', 'author_email', 'body'], bidx: [...(table.bidx as PiiBlindIndex[])].reverse() }],
        };
        const before = JSON.stringify(await notes(q));

        const rekeyed = handle(url, { key: randomBytes(32).toString('base64') });
        await expect(runPiiBackfill(rekeyed, reviewerFirst)).rejects.toThrow(/team_notes\.author_email is sealed with a key the configured OVERLAY_KEY does not open/);
        expect(JSON.stringify(await notes(q))).toBe(before);
        // The right key is still let through.
        await runPiiBackfill(db, reviewerFirst);
      },
      TIMEOUT,
    );

    it(
      'keep an index exactly where its source is, and equal where the sources are',
      async () => {
        const { db, q, history } = await overlayBeforeTheBackfill();
        // An empty string is a value: two rows that hold it hold the same one.
        await q(`insert into team_notes (author_email, reviewer_email) values ('di@example.com', ''), ('ed@example.com', '')`);
        await runEnterpriseMigrations(db, history, { piiBackfill: NOTES });

        const rows = await notes(q);
        // A NULL source has no index; an empty one has the index the handle
        // itself writes for an empty value, so a row is found by it whoever
        // wrote it; and it stays the empty string, which seals to itself.
        expect(rows.map((r) => r.reviewer_email_bidx)).toEqual([keys.index('bo@example.com'), null, keys.index(''), keys.index('')]);
        expect(rows.slice(2).map((r) => r.reviewer_email)).toEqual(['', '']);

        // A source emptied to NULL behind the application's back leaves its
        // index answering for an address the row no longer holds. The next
        // start takes it away, and touches nothing else.
        await q(`update team_notes set reviewer_email = null where id = 1`);
        const untouched = JSON.stringify((await notes(q)).slice(1));
        await runEnterpriseMigrations(db, history, { piiBackfill: NOTES });
        const after = await notes(q);
        expect(after[0]).toMatchObject({ reviewer_email: null, reviewer_email_bidx: null, author_email_bidx: keys.index('ada@example.com') });
        expect(JSON.stringify(after.slice(1))).toBe(untouched);
      },
      TIMEOUT,
    );

    it(
      'are left untouched by a spec whose finalize does not close its marker',
      async () => {
        const { db, q } = await overlayBeforeTheBackfill();
        const before = JSON.stringify(await notes(q));

        // Committed, the next start would take these rows for unsealed again
        // and seal the sealed. So it does not commit.
        await expect(runPiiBackfill(db, { ...NOTES, finalize: [] })).rejects.toThrow(/left the marker column team_notes\.author_email_bidx nullable/);
        expect(JSON.stringify(await notes(q))).toBe(before);
      },
      TIMEOUT,
    );

    it(
      'are not read at all for a spec that could not be carried through',
      async () => {
        const { url, db, q } = await overlayBeforeTheBackfill();
        const before = JSON.stringify(await notes(q));
        const table = NOTES.tables[0]!;
        // Everything the backfill asks the database, it asks inside the one
        // transaction it opens. So "not read" is checked where it would
        // happen: these refusals must come before any transaction is opened,
        // which unchanged rows alone would not show.
        const keyless = handle(url, { key: null });
        const opened = [vi.spyOn(db, 'transaction'), vi.spyOn(db, 'execute'), vi.spyOn(keyless, 'transaction'), vi.spyOn(keyless, 'execute')];

        // A marker that is no index of the spec's tables.
        await expect(runPiiBackfill(db, { ...NOTES, marker: { table: 'team_notes', column: 'body' } })).rejects.toThrow(/is not a blind-index column/);
        // An index of a column that is not sealed: its plaintext is never read.
        await expect(
          runPiiBackfill(db, { ...NOTES, tables: [{ ...table, encrypted: ['reviewer_email', 'body'] }] }),
        ).rejects.toThrow(/indexes "author_email", which is not one of the table's encrypted columns/);
        // A handle that holds no key.
        await expect(runPiiBackfill(keyless, NOTES)).rejects.toThrow(/holds no personal-data key/);
        for (const spy of opened) {
          expect(spy).not.toHaveBeenCalled();
          spy.mockRestore();
        }
        expect(JSON.stringify(await notes(q))).toBe(before);

        // And a database the history was never applied to: nothing says the
        // rows are sealed, so nothing is assumed.
        const empty = handle(await scratchDatabase());
        await expect(runPiiBackfill(empty, NOTES)).rejects.toThrow(/marker column team_notes\.author_email_bidx does not exist/);
      },
      TIMEOUT,
    );
  });
});

/**
 * A database from before sealing, as the release before 0016 left it, with
 * rows waiting in `pending_commits` (one of them given up on). One start
 * takes it to the current schema: the rest of the history (0043 drops the
 * table), then the backfill, whose list no longer names the table.
 */
describe.skipIf(!ADMIN_URL)('personal data, on a database from before sealing that still has pending_commits rows', () => {
  afterEach(async () => {
    await Promise.all(open.splice(0).map((db) => closeDb(db)));
    await Promise.all(plain.splice(0).map((pool) => pool.end()));
  });
  afterAll(async () => {
    await dropScratchDatabases();
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  }, TIMEOUT);

  /** The core history before migration number `beforeIdx`: an older release's database. */
  function historyBefore(beforeIdx: number): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'core-history-'));
    folders.push(dir);
    const journal = JSON.parse(readFileSync(path.join(coreMigrationsDir(), 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
    const entries = journal.entries.filter((e) => e.idx < beforeIdx);
    mkdirSync(path.join(dir, 'meta'));
    writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const e of entries) writeFileSync(path.join(dir, `${e.tag}.sql`), readFileSync(path.join(coreMigrationsDir(), `${e.tag}.sql`)));
    return dir;
  }

  it(
    'applies the rest of the history and the backfill in one start, drops the table, and a second start writes nothing',
    async () => {
      const url = await scratchDatabase();
      const db = handle(url);
      const q = stored(url);
      await migrate(db, { migrationsFolder: historyBefore(16), migrationsTable: '__drizzle_migrations_core' });
      await q(`insert into users (email, name) values ('Ada@Example.com', 'Ada')`);
      await q(`insert into pending_commits (workspace_id, branch, path, author_email, author_name)
        values ('main', 'main', 'a.md', 'ada@example.com', 'Ada')`);
      await q(`insert into pending_commits (workspace_id, branch, path, author_email, author_name, status, last_error)
        values ('main', 'main', 'b.md', 'ada@example.com', 'Ada', 'needs_attention', 'push rejected for Ada')`);
      expect(await q(`select count(*)::int as n from pending_commits`)).toEqual([{ n: 2 }]);

      await runCoreMigrations(db, coreMigrationsDir());

      expect(await q(`select to_regclass('pending_commits') as t`)).toEqual([{ t: null }]);
      const [ada] = await q(`select * from users`);
      expect(sealed(ada!.email) && sealed(ada!.name)).toBe(true);
      expect(ada!.email_bidx).toBe(keys.index('ada@example.com'));
      const before = await everything(q);
      await runCoreMigrations(handle(url), coreMigrationsDir());
      expect(await everything(q)).toBe(before);
    },
    TIMEOUT,
  );
});
