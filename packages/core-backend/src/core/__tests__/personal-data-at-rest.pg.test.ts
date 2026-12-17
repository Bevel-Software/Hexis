import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { AccountErasureService } from '../../modules/auth/account-erasure.service.js';
import { DbAccessRequestStore, DbAccessRules, DbPrincipalStore } from '../../modules/access-index/index.js';
import { DbChangeQueue } from '../../modules/change-queue/index.js';
import { users, type Database } from '../../modules/database/index.js';
import { fileNodeInput } from '../../modules/node-projection/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../modules/nodes/index.js';
import { DbRolesGroupsStore, RolesGroups, principalHistoryErasure } from '../../modules/roles-groups/index.js';
import { DbSpaceStore } from '../../modules/spaces/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../__tests__/pg-scratch.js';

/**
 * Personal data as somebody sees it who holds the database and not the key:
 * no table shows an address, or the text of a page.
 */
describe.skipIf(!PG_ADMIN_URL)('personal data in the database', () => {
  const ANN = 'ann.example@example.com';
  const BOB = 'bob.example@example.com';
  const TEXT = `---\nid: salaries\nowner: ${ANN}\n---\nAnn Example earns a lot.\n`;

  let db: Database;
  let url: string;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let rolesGroups: RolesGroups;
  let annId: string;

  beforeAll(async () => {
    ({ db, url, close } = await openMigratedScratchDb('at_rest'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    const principals = new DbPrincipalStore(db);
    rolesGroups = new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, principals));
    annId = (await db.insert(users).values({ email: ANN, emailBidx: ANN, name: 'Ann Example' }).returning({ id: users.id }))[0]!.id;
    const actor = { id: annId };
    await rolesGroups.edit(actor, (draft) => {
      draft.roles.push({ name: 'Admin', members: [ANN, BOB], groups: [] });
      draft.groups.push({ name: 'Sales', members: [ANN, BOB], synced: false });
      draft.groups.push({ name: 'Old', members: [ANN], synced: false });
    });
    await rolesGroups.edit(actor, (draft) => void (draft.groups = draft.groups.filter((group) => group.name !== 'Old')));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  /** The tables that show one of `needles`, read whole over a connection with no key. */
  const tablesShowing = async (needles: readonly string[]): Promise<string[]> => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const tables = await client.query<{ name: string }>(`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`);
      const showing: string[] = [];
      for (const { name } of tables.rows) {
        const { rows } = await client.query<{ row: string }>(`select t::text as row from "${name}" t`);
        if (rows.some(({ row }) => needles.some((needle) => row.toLowerCase().includes(needle.toLowerCase())))) showing.push(name);
      }
      return showing;
    } finally {
      await client.end();
    }
  };

  it('shows no address and no page text, in any table', async () => {
    const space = await new DbSpaceStore(db, nodes).create({ app: 'knowledge', name: 'Team', createdBy: annId });
    const { node } = await nodes.upsertFile({ ...fileNodeInput(space.id, 'salaries.md', TEXT), extractedText: TEXT, updatedBy: annId });
    await versions.record(node.id, { version: node.version, name: node.name, content: TEXT, savedBy: annId });
    const author = { name: 'Ann Example', email: ANN };
    const queue = new DbChangeQueue(db);
    const queued = await queue.enqueue({
      workspaceId: `space:${space.id}`,
      kind: 'save',
      author,
      message: `Raise for ${ANN}`,
      items: [{ operation: 'write', path: 'salaries.md', content: TEXT }],
    });
    const rules = new DbAccessRules(db, nodes, new DbPrincipalStore(db));
    await rules.write({ userId: annId, bot: ANN }, (writer) =>
      writer.edit({ target: { nodeId: node.id }, principal: { kind: 'person', email: ANN, displayName: 'Ann Example' }, next: () => [{ verb: 'owner', deny: false }], action: 'create', verb: 'owner' }),
    );
    await new DbAccessRequestStore(db).open({ requesterEmail: ANN, requesterName: 'Ann Example', nodeId: node.id, verb: 'write', note: `Please, ${ANN}` });

    expect(await tablesShowing([ANN, BOB, 'Ann Example', 'earns a lot'])).toEqual([]);

    // And through the handle that holds the key, all of it reads as it was written.
    expect(await nodes.get(node.id)).toMatchObject({ content: TEXT, extractedText: TEXT });
    expect((await versions.get(node.id, node.version))!.content).toBe(TEXT);
    expect((await queue.byId(queued))!.message).toBe(`Raise for ${ANN}`);
    expect((await queue.itemsOf(queued))[0]!.content).toBe(TEXT);
    expect((await rolesGroups.current()).roles[0]!.members).toEqual([ANN, BOB]);
  }, PG_TEST_TIMEOUT);

  it('an erased person is in no earlier version of a role or a group, nor in a removed one; everyone else stays', async () => {
    const sales = (await nodes.byPublicId('sales'))!;
    const contentOf = async () => (await versions.get(sales.id, 1))!.content;
    expect(await contentOf()).toContain(ANN);

    const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never, [], [principalHistoryErasure()]);
    expect(await erasure.eraseUser(annId)).toBe(true);

    expect(await contentOf()).toBe(`name: Sales\nmembers:\n  - ${BOB}\n`);
    const { rows } = await db.execute(`select n.public_id, v.content as earlier, case when n.deleted_at is not null then n.content end as removed from node_versions v join nodes n on n.id = v.node_id where n.kind in ('role', 'group')`);
    expect(rows.length).toBeGreaterThan(3);
    expect(JSON.stringify(rows)).not.toContain(ANN);
    expect(JSON.stringify(rows)).toContain(BOB);
    // The roles and groups as they stand are the admin's to change, with the option beside the erasure.
    const readAnew = new RolesGroups(new DbRolesGroupsStore(db, nodes, versions, new DbPrincipalStore(db)));
    expect((await readAnew.current()).groups[0]!.members).toEqual([ANN, BOB]);
  }, PG_TEST_TIMEOUT);
});
