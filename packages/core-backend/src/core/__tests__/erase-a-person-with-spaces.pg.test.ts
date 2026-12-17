import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { AccountErasureService } from '../../modules/auth/account-erasure.service.js';
import { DbAccessRules, DbPrincipalStore } from '../../modules/access-index/index.js';
import { accessChanges, nodes, principals, repositories, spaces, users, type Database } from '../../modules/database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../modules/nodes/index.js';
import { DbSpaceStore, personalSpaceErasure } from '../../modules/spaces/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../__tests__/pg-scratch.js';

/**
 * Erasing a person who used spaces, wired as the composition root wires it:
 * their personal spaces go with everything in them, and what they made for
 * others stays without their name.
 */
describe.skipIf(!PG_ADMIN_URL)('erasing an account that has spaces', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('erase_spaces'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('deletes their personal spaces for good, keeps what they made for others, and leaves no address behind', async () => {
    const person = async (name: string) => {
      const email = `${name.toLowerCase()}@example.com`;
      const [row] = await db.insert(users).values({ email, emailBidx: email, name }).returning({ id: users.id });
      return { id: row!.id, email };
    };
    const [ann, bob] = [await person('Ann'), await person('Bob')];
    const nodeStore = new DbNodeStore(db);
    const versions = new DbNodeVersionStore(db);
    const store = new DbSpaceStore(db, nodeStore);
    const principalStore = new DbPrincipalStore(db);
    const rules = new DbAccessRules(db, nodeStore, principalStore);
    const own = (spaceId: string, email: string, userId: string) =>
      rules.write({ userId }, (writer) => writer.edit({ target: { spaceId, path: '' }, principal: { kind: 'person', email }, next: () => [{ verb: 'owner', deny: false }], action: 'create', verb: 'owner' }));

    const mine = await store.create({ app: 'knowledge', name: "Ann's Knowledge", kind: 'personal', ownerUserId: ann.id, createdBy: ann.id });
    const binned = await store.create({ app: 'skills', name: "Ann's Skills", kind: 'personal', ownerUserId: ann.id, createdBy: ann.id });
    const his = await store.create({ app: 'knowledge', name: "Bob's Knowledge", kind: 'personal', ownerUserId: bob.id, createdBy: bob.id });
    for (const [space, who] of [[mine, ann], [binned, ann], [his, bob]] as const) await own(space.id, who.email, who.id);
    const { node } = await nodeStore.upsertFile({ spaceId: mine.id, path: 'Diary.md', name: 'Diary.md', kind: 'file', content: 'private', updatedBy: ann.id });
    await versions.record(node.id, { version: 1, name: 'Diary.md', content: 'earlier', savedBy: ann.id });
    await store.softDelete(binned.id);
    // For everyone: a repository, its space, and a file Ann saved last.
    const [repository] = await db.insert(repositories).values({ key: 'team', source: 'managed', defaultBranch: 'main', createdBy: ann.id }).returning({ id: repositories.id });
    const team = await store.create({ app: 'knowledge', name: 'Team', repositoryId: repository!.id, createdBy: ann.id });
    const shared = await nodeStore.upsertFile({ spaceId: team.id, path: 'Plan.md', name: 'Plan.md', kind: 'file', content: 'plan', updatedBy: ann.id });

    const gone: string[] = [];
    const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never, [], [
      personalSpaceErasure({ spaces: store, principals: principalStore, gone: async (ids) => void gone.push(...ids) }),
    ]);
    expect(await erasure.eraseUser(ann.id)).toBe(true);

    expect((await store.list({ includeDeleted: true })).map((space) => space.name).sort()).toEqual(["Bob's Knowledge", 'Team']);
    expect(await db.select().from(nodes).where(eq(nodes.spaceId, mine.id))).toEqual([]);
    expect((await db.execute(sql`select count(*)::int as n from node_versions where node_id = ${node.id}`)).rows).toEqual([{ n: 0 }]);
    expect(gone.sort()).toEqual([mine.id, binned.id].sort());
    // Others' content stays, with nobody named as its maker.
    expect((await db.select().from(spaces).where(eq(spaces.id, team.id)))[0]).toMatchObject({ createdBy: null });
    expect((await db.select().from(nodes).where(eq(nodes.id, shared.node.id)))[0]).toMatchObject({ content: 'plan', updatedBy: null });
    expect((await db.select().from(repositories))[0]).toMatchObject({ key: 'team', createdBy: null });
    // Her address, and the name of her space, are in no record of the access rules.
    expect((await db.select().from(principals)).map((p) => p.email)).toEqual([bob.email]);
    const record = await db.select().from(accessChanges);
    expect(record.map((change) => change.principalEmail)).toEqual([bob.email]);
    expect(JSON.stringify(record)).not.toContain('Ann');
  }, PG_TEST_TIMEOUT);
});
