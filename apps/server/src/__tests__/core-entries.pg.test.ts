import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import { closeDb, coreMigrationsDir, createAccessServices, createDb, runCoreMigrations, type Database } from '@bevel-software/platform-core-backend';
import { DbAccessRules, DbPrincipalStore } from '@bevel-software/platform-core-backend/modules/access-index/index.js';
import type { HolderList } from '@bevel-software/platform-core-backend/modules/access/index.js';
import type { FileChangeNotifier, FilesChange } from '@bevel-software/platform-core-backend/modules/kb-fs/index.js';
import { DbNodeStore, DbNodeVersionStore } from '@bevel-software/platform-core-backend/modules/nodes/index.js';
import { DbRolesGroupsStore, RolesGroups } from '@bevel-software/platform-core-backend/modules/roles-groups/index.js';

/**
 * What a distribution imports of the core backend, imported as it does: from
 * the built package, through its export map. A type that goes missing fails
 * this app's typecheck; the function fails here too.
 *
 * Needs a Postgres it may create a database on (`TEST_DATABASE_URL`).
 */
const ADMIN_URL = process.env.TEST_DATABASE_URL;
const DB_NAME = `core_entries_${randomBytes(6).toString('hex')}`;
const OWNER = 'owner@example.com';
const ADA = 'ada@example.com';

describe.skipIf(!ADMIN_URL)('the core backend’s public entries', () => {
  let db: Database | undefined;

  const asAdmin = async (query: string): Promise<void> => {
    const client = new pg.Client({ connectionString: ADMIN_URL });
    await client.connect();
    await client.query(query).finally(() => client.end());
  };

  beforeAll(async () => {
    await asAdmin(`create database ${DB_NAME}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${DB_NAME}`;
    db = createDb(url.toString(), { piiKey: randomBytes(32).toString('base64') });
    await runCoreMigrations(db, coreMigrationsDir());
  }, 120_000);

  afterAll(async () => {
    if (db) await closeDb(db);
    await asAdmin(`drop database if exists ${DB_NAME} with (force)`);
  }, 120_000);

  it('builds the real access service and its write side over a consumer’s database', async () => {
    const nodes = new DbNodeStore(db!);
    const people = new DbPrincipalStore(db!);
    const { accessControl, accessMutation } = createAccessServices({
      rules: new DbAccessRules(db!, nodes, people),
      principals: new RolesGroups(new DbRolesGroupsStore(db!, nodes, new DbNodeVersionStore(db!), people)),
      spaces: () => [],
      deploymentOwners: [OWNER],
    });

    expect(await accessControl.canOnKind(OWNER, 'role', 'write')).toBe(true);
    expect(await accessControl.canOnKind(ADA, 'role', 'read')).toBe(false);

    // A grant by the one service is what the other answers with next.
    await accessMutation.changeOnKind('role', 'grant', 'read', { kind: 'user', email: ADA, displayName: 'Ada' }, { userId: null });
    expect(await accessControl.canOnKind(ADA, 'role', 'read')).toBe(true);
    expect(await accessControl.canOnKind(ADA, 'role', 'write')).toBe(false);
  });

  it('names the types a distribution’s own contracts use', () => {
    type AccessControl = ReturnType<typeof createAccessServices>['accessControl'];
    expectTypeOf<Awaited<ReturnType<AccessControl['holdersOnNode']>>>().toExtend<HolderList>();
    type Listener = Parameters<FileChangeNotifier['onFilesChanged']>[0];
    expectTypeOf<Parameters<Listener>[0]>().toEqualTypeOf<FilesChange>();
  });
});
