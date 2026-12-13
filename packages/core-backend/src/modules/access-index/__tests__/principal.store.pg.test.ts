import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { nodes, principals, users, type Database } from '../../database/index.js';
import { DbAccessGrantStore, DbPrincipalStore, type IAccessGrantStore, type IPrincipalStore } from '../index.js';

/**
 * The access index: principals and group memberships (`principals`,
 * `principal_members`) and the rules on nodes (`access_grants`). Runs where
 * `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('access index', () => {
  let db: Database;
  let close: () => Promise<void>;
  let store: IPrincipalStore;
  let grants: IAccessGrantStore;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('access_index'));
    store = new DbPrincipalStore(db);
    grants = new DbAccessGrantStore(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('DbPrincipalStore', () => {
    it('makes a person once, by their address in any spelling, and seals the address', async () => {
      const made = await Promise.all(['Mia@X.io', 'mia@x.io', ' mia@x.io ', 'MIA@X.IO', 'mia@x.io'].map((email) => store.ensure({ kind: 'person', email })));
      expect(new Set(made.map((p) => p.id)).size).toBe(1);
      expect(made[0]).toMatchObject({ kind: 'person', name: null, email: 'mia@x.io', userId: null });
      expect(await store.find({ kind: 'person', email: 'MIA@x.io' })).toEqual(made[0]);
      expect(await store.byId(made[0].id)).toEqual(made[0]);
      expect(await store.find({ kind: 'person', email: 'nobody@x.io' })).toBeNull();
      const [raw] = (await db.execute(sql`select count(*)::int as n, bool_or(position('mia' in email) > 0) as plain, bool_or(position('mia' in email_bidx) > 0) as plain_index from principals where kind = 'person'`)).rows;
      expect(raw).toEqual({ n: 1, plain: false, plain_index: false });
    });

    it('makes each named principal once per kind, and the two words by themselves', async () => {
      const made = await Promise.all(Array.from({ length: 6 }, () => store.ensure({ kind: 'group', name: 'Sales' })));
      expect(new Set(made.map((p) => p.id)).size).toBe(1);
      expect(made[0]).toMatchObject({ kind: 'group', name: 'Sales', email: null });
      // The same name under another kind is another principal.
      const role = await store.ensure({ kind: 'role', name: 'Sales' });
      expect(role.id).not.toBe(made[0].id);
      expect(await store.find({ kind: 'role', name: 'Sales' })).toEqual(role);
      expect(await store.find({ kind: 'plugin', name: 'Sales' })).toBeNull();

      const everyone = await store.ensure({ kind: 'everyone' });
      expect(everyone).toMatchObject({ kind: 'everyone', name: 'everyone' });
      expect((await store.ensure({ kind: 'everyone' })).id).toBe(everyone.id);
      expect((await store.ensure({ kind: 'agents' })).id).not.toBe(everyone.id);
    });

    it('holds no person without an address index and nothing else without a name, whoever writes it', async () => {
      await expect(db.insert(principals).values({ kind: 'person', name: 'No address' })).rejects.toThrow();
      await expect(db.insert(principals).values({ kind: 'group' })).rejects.toThrow();
      await expect(db.insert(principals).values({ kind: 'team', name: 'x' })).rejects.toThrow();
    });

    it('links a person to their account, and lets go of it with the account', async () => {
      const person = await store.ensure({ kind: 'person', email: 'lee@x.io' });
      const [lee] = await db.insert(users).values({ email: 'lee@x.io', emailBidx: 'lee@x.io', name: 'Lee' }).returning({ id: users.id });
      await store.linkUser(person.id, lee.id);
      expect((await store.byId(person.id))!.userId).toBe(lee.id);
      // Ensuring again keeps the link.
      expect((await store.ensure({ kind: 'person', email: 'lee@x.io' })).userId).toBe(lee.id);
      await db.delete(users).where(sql`${users.id} = ${lee.id}`);
      expect((await store.byId(person.id))!.userId).toBeNull();
      await store.linkUser(person.id, null);
    });

    it('replaces a group\'s members, and answers who is in it and which groups someone is in', async () => {
      const [ann, bob] = await Promise.all(['ann@x.io', 'bob@x.io'].map((email) => store.ensure({ kind: 'person', email })));
      const emea = await store.ensure({ kind: 'group', name: 'EMEA' });
      const field = await store.ensure({ kind: 'group', name: 'Field' });
      const company = await store.ensure({ kind: 'group', name: 'Company' });
      const ids = (list: Array<{ id: string }>) => list.map((p) => p.id).sort();

      await store.setMembers(emea.id, [ann.id, bob.id, ann.id]);
      await store.setMembers(field.id, [emea.id]);
      await store.setMembers(company.id, [field.id, bob.id]);
      expect(ids(await store.membersOf(emea.id))).toEqual(ids([ann, bob]));
      expect(ids(await store.membersOf(field.id))).toEqual([emea.id]);

      // Directly, then through the groups her group is in.
      expect(ids(await store.groupsOf(ann.id))).toEqual([emea.id]);
      expect(ids(await store.groupsOf(ann.id, { transitive: true }))).toEqual(ids([emea, field, company]));
      expect(ids(await store.groupsOf(bob.id))).toEqual(ids([emea, company]));
      expect(await store.groupsOf(company.id, { transitive: true })).toEqual([]);

      // Replaced: Ann is out, and out of everything she was in through it.
      await store.setMembers(emea.id, [bob.id]);
      expect(ids(await store.membersOf(emea.id))).toEqual([bob.id]);
      expect(await store.groupsOf(ann.id, { transitive: true })).toEqual([]);
      await store.setMembers(emea.id, []);
      expect(await store.membersOf(emea.id)).toEqual([]);

      // Groups that contain each other end the walk.
      await store.setMembers(emea.id, [company.id, ann.id]);
      expect(ids(await store.groupsOf(ann.id, { transitive: true }))).toEqual(ids([emea, field, company]));
    });

    it('replaces members inside a caller\'s transaction', async () => {
      const group = await store.ensure({ kind: 'group', name: 'Undone' });
      const member = await store.ensure({ kind: 'person', email: 'kept@x.io' });
      await store.setMembers(group.id, [member.id]);
      await expect(
        db.transaction(async (tx) => {
          await store.setMembers(group.id, [], tx);
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect((await store.membersOf(group.id)).map((p) => p.id)).toEqual([member.id]);
    });
  });

  describe('DbAccessGrantStore', () => {
    const newNode = async (name: string) => (await db.insert(nodes).values({ kind: 'file', name }).returning({ id: nodes.id }))[0].id;

    it('replaces the rules written from one rules file and leaves another file\'s alone', async () => {
      const [folder, page, rulesA, rulesB] = await Promise.all(['folder', 'page', 'access.md', 'other/access.md'].map(newNode));
      const sales = await store.ensure({ kind: 'group', name: 'Grant sales' });
      const mia = await store.ensure({ kind: 'person', email: 'grant-mia@x.io' });
      const shape = (list: Array<{ nodeId: string; principalId: string; verb: string; deny: boolean; sourceNodeId: string | null }>) =>
        list.map((g) => [g.nodeId, g.principalId, g.verb, g.deny, g.sourceNodeId].join('|')).sort();

      await grants.replaceForSource(rulesA, [
        { nodeId: folder, principalId: sales.id, verb: 'read' },
        { nodeId: folder, principalId: sales.id, verb: 'write' },
        { nodeId: folder, principalId: mia.id, verb: 'write', deny: true },
        // Stated twice in the file: one row.
        { nodeId: folder, principalId: sales.id, verb: 'read' },
      ]);
      await grants.replaceForSource(rulesB, [{ nodeId: page, principalId: mia.id, verb: 'owner' }]);
      expect(shape(await grants.forNodes([folder]))).toEqual(
        [`${folder}|${sales.id}|read|false|${rulesA}`, `${folder}|${sales.id}|write|false|${rulesA}`, `${folder}|${mia.id}|write|true|${rulesA}`].sort(),
      );
      expect(shape(await grants.forPrincipal(mia.id))).toEqual([`${folder}|${mia.id}|write|true|${rulesA}`, `${page}|${mia.id}|owner|false|${rulesB}`].sort());
      expect(await grants.forNodes([])).toEqual([]);

      // The file changes: its rows are exactly the new ones; the other file's stay.
      await grants.replaceForSource(rulesA, [{ nodeId: folder, principalId: sales.id, verb: 'download' }]);
      expect(shape(await grants.forNodes([folder, page]))).toEqual([`${folder}|${sales.id}|download|false|${rulesA}`, `${page}|${mia.id}|owner|false|${rulesB}`].sort());
      await grants.replaceForSource(rulesA, []);
      expect(await grants.forNodes([folder])).toEqual([]);
    });

    it('replaces all of a file\'s rules or none', async () => {
      const [folder, rules] = await Promise.all(['f', 'access.md'].map(newNode));
      const who = await store.ensure({ kind: 'role', name: 'Editors' });
      await grants.replaceForSource(rules, [{ nodeId: folder, principalId: who.id, verb: 'read' }]);
      await expect(
        grants.replaceForSource(rules, [
          { nodeId: folder, principalId: who.id, verb: 'write' },
          { nodeId: folder, principalId: who.id, verb: 'admin' as never },
        ]),
      ).rejects.toThrow();
      expect((await grants.forNodes([folder])).map((g) => g.verb)).toEqual(['read']);
    });

    it('lets a rule go with its node, its principal or its rules file', async () => {
      const [folder, rules] = await Promise.all(['g', 'access.md'].map(newNode));
      const who = await store.ensure({ kind: 'agent', name: 'Helper' });
      await grants.replaceForSource(rules, [{ nodeId: folder, principalId: who.id, verb: 'read' }]);
      await db.delete(nodes).where(sql`${nodes.id} = ${rules}`);
      expect(await grants.forPrincipal(who.id)).toEqual([]);
    });
  });

  describe('what the index of roles and groups is written with', () => {
    it('makes many people at once, each once, and more than one statement holds', async () => {
      const emails = Array.from({ length: 1203 }, (_, i) => `many-${i}@x.io`);
      const known = await store.ensure({ kind: 'person', email: 'many-7@x.io' });
      const ids = await store.ensurePeople([...emails, 'MANY-7@x.io']);
      expect(new Set(ids).size).toBe(1203);
      expect(ids).toContain(known.id);
      expect([...(await store.ensurePeople(emails))].sort()).toEqual([...ids].sort());
      const team = await store.ensure({ kind: 'group', name: 'Many' });
      await store.setMembers(team.id, ids);
      expect(await store.membersOf(team.id)).toHaveLength(1203);
      await store.remove(team.id);
    });

    it('takes a principal out with its memberships, and then the people nothing names, keeping one a rule names', async () => {
      const [folder, rules] = await Promise.all(['h', 'access.md'].map(async (name) => (await db.insert(nodes).values({ kind: 'file', name }).returning({ id: nodes.id }))[0].id));
      const crew = await store.ensure({ kind: 'group', name: 'Crew' });
      const [inCrew, inRule] = await store.ensurePeople(['in-crew@x.io']).then(async ([a]) => [a, (await store.ensure({ kind: 'person', email: 'in-rule@x.io' })).id]);
      await store.setMembers(crew.id, [inCrew]);
      await grants.replaceForSource(rules, [{ nodeId: folder, principalId: inRule, verb: 'read' }]);
      expect((await store.ofKind('group')).map((g) => g.name)).toContain('Crew');

      await store.remove(crew.id);
      expect(await store.find({ kind: 'group', name: 'Crew' })).toBeNull();
      await store.dropUnusedPeople();
      expect(await store.find({ kind: 'person', email: 'in-crew@x.io' })).toBeNull();
      expect((await store.find({ kind: 'person', email: 'in-rule@x.io' }))?.id).toBe(inRule);
      // Everyone left is in a group or named by a rule.
      const [left] = (await db.execute(sql`select count(*)::int as n from principals p where p.kind = 'person' and not exists (select 1 from principal_members m where m.member_id = p.id) and not exists (select 1 from access_grants g where g.principal_id = p.id)`)).rows;
      expect(left).toEqual({ n: 0 });
    });
  });
});
