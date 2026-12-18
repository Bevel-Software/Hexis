import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { MAKER_EMAIL, startPersonalPlatform, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A person's personal space, through the whole server: made on first ask,
 * one per person per app, shown under their name and stored under a neutral
 * one, and listed for its owner alone.
 * Its owner may rename and remove it; to anyone else it is not there.
 */
type Space = { id: string; name: string; label: string; app: string; kind: string; source: string; description: string };

describe.skipIf(!PG_ADMIN_URL)('personal spaces through the whole server', () => {
  let p: PersonalPlatform;
  let maker: Person;
  let bob: Person;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    maker = await p.person(MAKER_EMAIL, 'Mia Maker');
    bob = await p.person('bob@example.com', 'Bob Other');
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ask = async (who: Person, app: 'knowledge' | 'skills'): Promise<Space> => {
    const res = await who.call('POST', '/spaces/personal', { app });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.space as Space;
  };
  const listedFor = async (who: Person): Promise<string[]> => {
    const res = await who.call('GET', '/spaces');
    expect(res.status).toBe(200);
    return (res.body.spaces as Space[]).map((s) => s.id);
  };

  it('holds the roles the tests rely on', async () => {
    expect(await p.core.accessControl.holdsCapability(MAKER_EMAIL, 'manage-spaces')).toBe(true);
    expect(await p.core.accessControl.isAdmin(p.admin.email)).toBe(true);
    expect(await p.core.accessControl.holdsCapability(bob.email, 'manage-spaces')).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('makes the space once and answers the same one again', async () => {
    const ada = await p.person('ada@example.com', 'Ada Lovelace');
    const first = await ask(ada, 'knowledge');
    expect(first).toMatchObject({ label: "Ada Lovelace's Knowledge", app: 'knowledge', kind: 'personal', source: 'database' });
    const again = await ask(ada, 'knowledge');
    expect(again.id).toBe(first.id);
    const mine = (await p.core.spaces.service.list('knowledge')).filter((s) => s.kind === 'personal' && s.label.startsWith('Ada Lovelace'));
    expect(mine.map((s) => s.id)).toEqual([first.id]);
  }, PG_TEST_TIMEOUT);

  it("stores and addresses the space under a name that holds nothing of its owner's", async () => {
    const nora = await p.person('nora.neutral@example.com', 'Nora Neutral');
    const space = await ask(nora, 'knowledge');
    expect(space.name).toMatch(/^Personal Knowledge [0-9a-f]{6}$/);
    expect(space.label).toBe("Nora Neutral's Knowledge");
    // The path every tool and address uses is the stored name.
    expect((await nora.toolAt('/knowledge/personal-space', {})).body).toEqual({ path: space.name, created: false });
  }, PG_TEST_TIMEOUT);

  it('shows a name its owner gave the space in place of theirs', async () => {
    const rita = await p.person('rita.renamed@example.com', 'Rita Renamed');
    const space = await ask(rita, 'knowledge');
    const renamed = await rita.call('PATCH', `/spaces/${space.id}`, { name: 'Field notes' });
    expect(renamed.body.space).toMatchObject({ name: 'Field notes', label: 'Field notes' });
  }, PG_TEST_TIMEOUT);

  it('gives one space for two calls at the same moment', async () => {
    const cleo = await p.person('cleo@example.com', 'Cleo Twice');
    const [a, b] = await Promise.all([ask(cleo, 'knowledge'), ask(cleo, 'knowledge')]);
    expect(a.id).toBe(b.id);
    const hers = (await p.core.spaces.service.list('knowledge')).filter((s) => s.kind === 'personal' && s.label.startsWith('Cleo Twice'));
    expect(hers).toHaveLength(1);
  }, PG_TEST_TIMEOUT);

  it('gives two people of the same name the same label and a space each', async () => {
    const one = await p.person('dora.one@example.com', 'Dora Same');
    const two = await p.person('dora.two@example.com', 'Dora Same');
    const [first, second] = [await ask(one, 'knowledge'), await ask(two, 'knowledge')];
    expect([first.label, second.label]).toEqual(["Dora Same's Knowledge", "Dora Same's Knowledge"]);
    expect(second.id).not.toBe(first.id);
    expect(second.name).not.toBe(first.name);
    expect(second.name).toMatch(/^Personal Knowledge [0-9a-f]{6}$/);
  }, PG_TEST_TIMEOUT);

  it('shows the space under its own name when the person has no name', async () => {
    const nameless = await p.person('dan.k@example.com', '');
    const space = await p.core.spaces.service.ensurePersonal({ userId: nameless.id, email: nameless.email, fullName: '' }, 'knowledge');
    expect(space.name).toMatch(/^Personal Knowledge [0-9a-f]{6}$/);
    expect(space.label).toBe(space.name);
  }, PG_TEST_TIMEOUT);

  it('gives the owner the owner rule at the top of the space', async () => {
    const olga = await p.person('olga@example.com', 'Olga Owner');
    const space = await ask(olga, 'knowledge');
    const rules = (await p.core.accessRules.snapshot()).rules.filter((r) => r.node.id === space.id);
    expect(rules).toEqual([
      expect.objectContaining({ verb: 'owner', deny: false, principal: expect.objectContaining({ kind: 'person', email: olga.email }) }),
    ]);
  }, PG_TEST_TIMEOUT);

  it('lists the space for its owner and for nobody else, an Admin and a holder of Create Spaces included', async () => {
    const pia = await p.person('pia@example.com', 'Pia Private');
    const space = await ask(pia, 'knowledge');
    expect(await listedFor(pia)).toContain(space.id);
    for (const other of [bob, p.admin, maker]) expect(await listedFor(other), other.email).not.toContain(space.id);
    // Nor by the app it belongs to.
    const byApp = await p.admin.call('GET', '/spaces?app=knowledge');
    expect((byApp.body.spaces as Space[]).map((s) => s.id)).not.toContain(space.id);
  }, PG_TEST_TIMEOUT);

  it('keeps knowledge and skills as two spaces', async () => {
    const kim = await p.person('kim@example.com', 'Kim Both');
    const knowledge = await ask(kim, 'knowledge');
    const skills = await ask(kim, 'skills');
    expect(skills.id).not.toBe(knowledge.id);
    expect(skills).toMatchObject({ app: 'skills', label: "Kim Both's Skills and Tools", kind: 'personal' });
    expect(skills.name).toMatch(/^Personal Skills and Tools [0-9a-f]{6}$/);
    expect((await ask(kim, 'skills')).id).toBe(skills.id);
  }, PG_TEST_TIMEOUT);

  it("lists and loads the owner's own skill through the tools, and never for another person or an Admin", async () => {
    const vera = await p.person('vera@example.com', 'Vera Skills');
    const space = await ask(vera, 'skills');
    await p.core.spaces.files.write(space.id, 'my-private-skill/SKILL.md', '---\ndescription: Only Vera.\n---\n\n# Vera only\n', null);
    await p.core.spaces.files.write(space.id, 'my-private-skill/notes.md', 'private notes\n', null);
    const listed = async (who: Person) => {
      const res = await who.tool('list_skills', {});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.skills as Array<{ name: string }>).map((s) => s.name);
    };
    expect(await listed(vera)).toContain('my-private-skill');
    const loaded = await vera.tool('get_skill', { name: 'my-private-skill' });
    expect(loaded.body).toMatchObject({ ok: true, kind: 'skill', skill: { name: 'my-private-skill', path: `${space.name}/my-private-skill` } });
    // The id repair (e152e6f8d) may already have written an `id:` frontmatter into the page.
    expect((await vera.tool('get_skill', { name: 'my-private-skill', file: 'notes.md' })).body).toMatchObject({ ok: true, file: { content: expect.stringMatching(/(^|\n)private notes\n$/) } });
    for (const other of [bob, p.admin, maker]) {
      expect(await listed(other), other.email).not.toContain('my-private-skill');
      const res = await other.tool('get_skill', { name: 'my-private-skill' });
      expect(res.body, other.email).toEqual({ ok: false, error: 'not_found' });
      const file = await other.tool('get_skill', { name: 'my-private-skill', file: 'notes.md' });
      expect(JSON.stringify(file.body), other.email).not.toContain('private notes');
    }
  }, PG_TEST_TIMEOUT);

  describe('renamed and removed by its owner', () => {
    it('lets the owner change the name and the description, and nothing else', async () => {
      const rhea = await p.person('rhea@example.com', 'Rhea Rename');
      const space = await ask(rhea, 'knowledge');
      const renamed = await rhea.call('PATCH', `/spaces/${space.id}`, { name: 'Rhea Notes', description: 'Mine.' });
      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
      expect(renamed.body.space).toMatchObject({ id: space.id, name: 'Rhea Notes', description: 'Mine.', kind: 'personal' });
      for (const body of [{ app: 'skills' }, { syncDirection: 'both' }, { crMirror: null }, { token: 'x' }, { name: 'Ok', app: 'skills' }]) {
        const refused = await rhea.call('PATCH', `/spaces/${space.id}`, body);
        expect(refused.status, JSON.stringify(body)).toBe(400);
      }
      expect((await p.core.spaces.service.get(space.id))!.name).toBe('Rhea Notes');
    }, PG_TEST_TIMEOUT);

    it('answers 404 space-not-found to anyone else, an Admin and a holder of Create Spaces included, and changes nothing', async () => {
      const ines = await p.person('ines@example.com', 'Ines Kept');
      const space = await ask(ines, 'knowledge');
      for (const other of [bob, p.admin, maker]) {
        const patch = await other.call('PATCH', `/spaces/${space.id}`, { name: 'Taken over' });
        expect(patch.status, other.email).toBe(404);
        expect(patch.body).toMatchObject({ kind: 'space-not-found' });
        const del = await other.call('DELETE', `/spaces/${space.id}`);
        expect(del.status, other.email).toBe(404);
        expect(del.body).toMatchObject({ kind: 'space-not-found' });
      }
      expect(await p.core.spaces.service.get(space.id)).toMatchObject({ name: space.name, label: "Ines Kept's Knowledge" });
    }, PG_TEST_TIMEOUT);

    it('lets the owner remove it, and make a new one after', async () => {
      const remy = await p.person('remy@example.com', 'Remy Remove');
      const space = await ask(remy, 'knowledge');
      const removed = await remy.call('DELETE', `/spaces/${space.id}`);
      expect(removed.status, JSON.stringify(removed.body)).toBe(204);
      expect(await listedFor(remy)).not.toContain(space.id);
      expect(await p.core.spaces.service.get(space.id)).toBeNull();
      const fresh = await ask(remy, 'knowledge');
      expect(fresh.id).not.toBe(space.id);
      expect(fresh.label).toBe("Remy Remove's Knowledge");
    }, PG_TEST_TIMEOUT);

    it('still asks Create Spaces for a space that is not personal', async () => {
      // Found by an Admin: a space is listed only for whoever may read its folder (c4fe85ba9).
      const first = ((await p.admin.call('GET', '/spaces')).body.spaces as Space[]).find((s) => s.name === 'KnowledgeBase')!;
      const refused = await bob.call('PATCH', `/spaces/${first.id}`, { description: 'x' });
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ kind: 'space-role-missing' });
      expect((await bob.call('DELETE', `/spaces/${first.id}`)).status).toBe(403);
    }, PG_TEST_TIMEOUT);
  });
});
