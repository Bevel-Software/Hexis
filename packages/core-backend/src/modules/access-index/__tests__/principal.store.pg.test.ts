import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { nodes, principals, users, type Database } from '../../database/index.js';
import { DbAccessRequestStore, DbAccessRules, DbPrincipalStore, type IPrincipalStore } from '../index.js';
import { DbNodeStore } from '../../nodes/index.js';
import { DbSpaceStore } from '../../spaces/index.js';

/**
 * The access index: principals and group memberships (`principals`,
 * `principal_members`) and the rules on nodes (`access_grants`). Runs where
 * `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('access index', () => {
  let db: Database;
  let close: () => Promise<void>;
  let store: IPrincipalStore;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('access_index'));
    store = new DbPrincipalStore(db);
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

  describe('DbAccessRules', () => {
    let rules: DbAccessRules;
    let nodeStore: DbNodeStore;
    let spaceId: string;
    const by = { userId: null };
    const person = (email: string) => ({ kind: 'person' as const, email, displayName: email.split('@')[0] });

    beforeAll(async () => {
      nodeStore = new DbNodeStore(db);
      rules = new DbAccessRules(db, nodeStore, store);
      spaceId = (await new DbSpaceStore(db, nodeStore).create({ app: 'knowledge', name: 'Rules space' })).id;
      await nodeStore.upsertFile({ spaceId, path: 'Deals', kind: 'folder', name: 'Deals' });
      await nodeStore.upsertFile({ spaceId, path: 'Deals/Acme.md', kind: 'page', name: 'Acme.md' });
    }, PG_TEST_TIMEOUT);

    it('writes a rule on a node, reads it back, and records the change', async () => {
      const target = { spaceId, path: 'Deals' };
      const { value, nodeIds } = await rules.write(by, (writer) =>
        writer.edit({ target, principal: person('Row-Mia@x.io'), next: () => [{ verb: 'read', deny: false }, { verb: 'write', deny: true }], action: 'grant' }),
      );
      expect(value).toMatchObject({ ok: true, before: [] });
      expect(nodeIds).toHaveLength(1);
      const mine = (await rules.snapshot()).rules.filter((rule) => rule.node.id === nodeIds[0]);
      expect(mine.map((rule) => `${rule.deny ? 'deny ' : ''}${rule.verb}`).sort()).toEqual(['deny write', 'read']);
      expect(mine[0]).toMatchObject({ node: { spaceId, path: 'Deals', kind: 'folder' }, principal: { kind: 'person', email: 'row-mia@x.io' } });
      const [change] = await rules.changes({ nodeId: nodeIds[0], limit: 5 });
      expect(change).toMatchObject({ action: 'grant', before: [], principalEmail: 'row-mia@x.io' });
      expect([...change.after].sort()).toEqual(['deny write', 'read']);
      // The address is sealed in both tables.
      const [raw] = (await db.execute(sql`select bool_or(position('row-mia' in principal_email) > 0) as plain from access_changes`)).rows;
      expect(raw).toEqual({ plain: false });
    });

    it('records nothing for a change that changes nothing, and refuses a path with no node', async () => {
      const same = await rules.write(by, (writer) =>
        writer.edit({ target: { spaceId, path: 'Deals' }, principal: person('row-mia@x.io'), next: (now) => now, action: 'grant' }),
      );
      expect(same.nodeIds).toEqual([]);
      const none = await rules.write(by, (writer) =>
        writer.edit({ target: { spaceId, path: 'Nowhere' }, principal: person('row-mia@x.io'), next: () => [{ verb: 'read', deny: false }], action: 'grant' }),
      );
      expect(none.value).toEqual({ ok: false, reason: 'no-node' });
    });

    it('writes all of one change or none', async () => {
      await expect(
        rules.write(by, async (writer) => {
          await writer.edit({ target: { spaceId, path: 'Deals/Acme.md' }, principal: { kind: 'everyone' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' });
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect((await rules.snapshot()).rules.some((rule) => rule.node.path === 'Deals/Acme.md')).toBe(false);
    });

    it('stands a rule on the top of a space and on the node of a kind, made when first named', async () => {
      await rules.write(by, async (writer) => {
        await writer.edit({ target: { spaceId, path: '' }, principal: { kind: 'everyone' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' });
        await writer.edit({ target: { kind: 'role' }, principal: { kind: 'agents' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' });
      });
      const snapshot = await rules.snapshot();
      expect(snapshot.rules.find((rule) => rule.node.id === spaceId)).toMatchObject({ node: { kind: 'space' }, principal: { kind: 'everyone' } });
      expect(snapshot.rules.find((rule) => rule.node.kind === 'node-kind')).toMatchObject({ node: { name: 'role' }, principal: { kind: 'agents' } });
      expect(await rules.nodeAt({ kind: 'group' })).toBeNull();
    });

    it('reserves a folder, makes it a plugin with three permission groups, and renames them', async () => {
      const at = { spaceId, path: 'Plugins/GTM' };
      await rules.write(by, async (writer) => {
        await writer.reserveFolder(spaceId, 'Plugins/GTM');
        expect(await writer.setPlugin(at, 'gtm')).toBe(true);
        await writer.edit({ target: { spaceId, path: 'Deals' }, principal: { kind: 'plugin', plugin: 'gtm', verb: 'read' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' });
      });
      expect((await rules.snapshot()).plugins).toContainEqual(expect.objectContaining({ plugin: 'gtm', spaceId, path: 'Plugins/GTM' }));
      await rules.write(by, (writer) => writer.setPlugin(at, 'go-to-market'));
      const snapshot = await rules.snapshot();
      expect(snapshot.plugins.map((p) => p.plugin)).toEqual(['go-to-market']);
      expect(snapshot.rules.find((rule) => rule.principal.kind === 'plugin')).toMatchObject({ principal: { name: 'go-to-market/read' }, node: { path: 'Deals' } });
    });

    it('takes a person out with their rules, and records it without the address', async () => {
      const changed = await rules.erasePerson('ROW-mia@x.io', by);
      expect(changed).toHaveLength(1);
      expect((await rules.snapshot()).rules.some((rule) => rule.principal.email === 'row-mia@x.io')).toBe(false);
      const log = await rules.changes({ limit: 50 });
      expect(log.find((change) => change.action === 'erase')).toMatchObject({ principalEmail: null });
      expect(log.some((change) => change.principalEmail === 'row-mia@x.io')).toBe(false);
    });

    it('leaves a rule out once its node is gone', async () => {
      const node = await nodeStore.byPath(spaceId, 'Deals');
      await nodeStore.softDelete(node!.id);
      expect((await rules.snapshot()).rules.some((rule) => rule.node.path === 'Deals')).toBe(false);
    });
  });

  describe('DbAccessRequestStore', () => {
    it('keeps one pending request per requester, node and verb, and answers it once', async () => {
      const requests = new DbAccessRequestStore(db);
      const nodeId = (await db.insert(nodes).values({ kind: 'file', name: 'asked' }).returning({ id: nodes.id }))[0].id;
      const ask = { requesterEmail: 'Ask@x.io', requesterName: 'Ask', nodeId, verb: 'write' as const, note: ' please ' };
      const [first, second] = await Promise.all([requests.open(ask), requests.open(ask)]);
      expect(second.id).toBe(first.id);
      expect(first).toMatchObject({ requesterEmail: 'ask@x.io', status: 'pending', note: 'please' });
      expect((await requests.pendingOn(nodeId)).map((r) => r.id)).toEqual([first.id]);
      expect((await requests.pendingOf('ASK@x.io')).map((r) => r.id)).toEqual([first.id]);
      expect(await requests.decide(first.id, 'declined', null)).toBe(true);
      expect(await requests.decide(first.id, 'approved', null)).toBe(false);
      // An answered request is over: the next ask is a new one.
      const again = await requests.open(ask);
      expect(again.id).not.toBe(first.id);
      expect((await requests.ofRequester('ask@x.io', nodeId)).map((r) => r.status).sort()).toEqual(['declined', 'pending']);
      await requests.eraseRequester('ask@x.io');
      expect(await requests.ofRequester('ask@x.io', nodeId)).toEqual([]);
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
      const nodeStore = new DbNodeStore(db);
      const spaceId = (await new DbSpaceStore(db, nodeStore).create({ app: 'knowledge', name: 'Kept people' })).id;
      const crew = await store.ensure({ kind: 'group', name: 'Crew' });
      const [inCrew, inRule] = await store.ensurePeople(['in-crew@x.io']).then(async ([a]) => [a, (await store.ensure({ kind: 'person', email: 'in-rule@x.io' })).id]);
      await store.setMembers(crew.id, [inCrew]);
      await new DbAccessRules(db, nodeStore, store).write({ userId: null }, (writer) =>
        writer.edit({ target: { spaceId, path: '' }, principal: { kind: 'person', email: 'in-rule@x.io' }, next: () => [{ verb: 'read', deny: false }], action: 'grant' }),
      );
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
