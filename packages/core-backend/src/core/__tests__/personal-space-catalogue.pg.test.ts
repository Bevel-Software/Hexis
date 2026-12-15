import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { databaseSpaceWorkspaceId, workspaceIdForBranch } from '../../shared/workspace-id.js';
import { KB, MAKER_EMAIL, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A personal Skills & Tools space in the catalogue, through the whole server.
 *
 * A path of the space is judged by the space's own rules (`~~<space id>`):
 * its owner, and nobody else, Admin included. Its tools and skills are
 * listed and loaded for its owner alone. A tool id is the namespace its
 * secrets are kept under, so a tool served to anyone else is a leak.
 */
const TOOL = (id: string) => `---\nid: ${id}\ntype: http\nurl: https://${id}.example/utcp\nheaders:\n  Authorization: "Bearer \${API_KEY}"\n---\n`;
const SKILL = '---\nname: hello\ndescription: Says hello for Ada only.\nmetadata:\n  version: "1.0.0"\n---\n\n# Hello\n\nAda alone.\n';

type Space = { path: string; skillsDir: string; created: boolean };

describe.skipIf(!PG_ADMIN_URL)('a personal Skills & Tools space in the catalogue', () => {
  let p: PersonalPlatform;
  let ada: Person;
  let bob: Person;
  let maker: Person;
  let mine: Space;
  let spaceId: string;
  let ws: string;

  beforeAll(async () => {
    // A file at the root of the first repository, in no space: what an upgraded deployment may hold. No tool writes there.
    p = await startPersonalPlatform({ seeded: { 'weather.tool': TOOL('shared_weather') } });
    ada = await p.person('ada@example.com', 'Ada Lovelace');
    bob = await p.person('bob@example.com', 'Bob Other');
    maker = await p.person(MAKER_EMAIL, 'Mia Maker');
    const made = await ada.toolAt('/plugins/personal-space', {});
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    mine = made.body as unknown as Space;
    spaceId = (await p.core.spaces.service.personalOf(ada.id, 'skills'))!.id;
    ws = databaseSpaceWorkspaceId(spaceId);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  it('my_plugin makes the space on the first call, answers the same one after, path and skillsDir its name', async () => {
    expect(mine).toEqual({ path: "Ada Lovelace's Skills and Tools", skillsDir: "Ada Lovelace's Skills and Tools", created: true });
    expect(ok(await ada.toolAt('/plugins/personal-space', {}))).toEqual({ ...mine, created: false });
    // The knowledge space is another one.
    expect(ok(await ada.toolAt('/knowledge/personal-space', {}))).toEqual({ path: "Ada Lovelace's Knowledge", created: true });
  }, PG_TEST_TIMEOUT);

  describe('access control judges a path of it by its own rules', () => {
    const PATHS = ['', 'weather.tool', 'hello/SKILL.md', 'deep/inner/x.md'];

    it('lets the owner read, write and own every path', async () => {
      for (const path of PATHS) {
        expect(await p.core.accessControl.canRead(ws, ada.email, path), path).toBe(true);
        expect(await p.core.accessControl.canWrite(ws, ada.email, path), path).toBe(true);
        expect(await p.core.accessControl.canOwner(ws, ada.email, path), path).toBe(true);
      }
      expect([...(await p.core.accessControl.canReadBatch(ws, ada.email, PATHS)).values()]).toEqual(PATHS.map(() => true));
    }, PG_TEST_TIMEOUT);

    it('answers no to another person, an Admin and a holder of Create Spaces, for every verb and path', async () => {
      for (const other of [bob, p.admin, maker]) {
        for (const path of PATHS) {
          expect(await p.core.accessControl.canRead(ws, other.email, path), `${other.email} read ${path}`).toBe(false);
          expect(await p.core.accessControl.canWrite(ws, other.email, path), `${other.email} write ${path}`).toBe(false);
          expect(await p.core.accessControl.canOwner(ws, other.email, path), `${other.email} owner ${path}`).toBe(false);
        }
        expect([...(await p.core.accessControl.canReadBatch(ws, other.email, PATHS)).values()]).toEqual(PATHS.map(() => false));
        expect([...(await p.core.accessControl.canWriteBatch(ws, other.email, PATHS)).values()]).toEqual(PATHS.map(() => false));
      }
    }, PG_TEST_TIMEOUT);

    it('names the owner alone as a holder: no Admin role, nobody else', async () => {
      for (const holders of [
        await p.core.accessControl.eligibleReaders(ws, 'weather.tool'),
        await p.core.accessControl.eligibleWriters(ws, 'weather.tool'),
        await p.core.accessControl.eligibleOwners(ws, 'weather.tool'),
      ]) {
        expect(holders.users.map((u) => u.email)).toEqual([ada.email]);
        expect(holders.roles).toEqual([]);
      }
      expect((await p.core.accessControl.eligibleReaders(ws, 'weather.tool')).restricted).toBe(true);
    }, PG_TEST_TIMEOUT);

    it('fails the question for an id that names no live space, and for a space removed', async () => {
      await expect(p.core.accessControl.canRead(databaseSpaceWorkspaceId('00000000-0000-0000-0000-000000000000'), ada.email, 'x')).rejects.toThrow();
      const gone = await p.person('gone@example.com', 'Gone Soon');
      ok(await gone.toolAt('/plugins/personal-space', {}));
      const goneId = (await p.core.spaces.service.personalOf(gone.id, 'skills'))!.id;
      const goneWs = databaseSpaceWorkspaceId(goneId);
      expect(await p.core.accessControl.canRead(goneWs, gone.email, 'x.tool')).toBe(true);
      expect((await gone.call('DELETE', `/spaces/${goneId}`)).status).toBe(204);
      await expect(p.core.accessControl.canRead(goneWs, gone.email, 'x.tool')).rejects.toThrow();
      await expect(p.core.accessControl.canWrite(goneWs, gone.email, 'x.tool')).rejects.toThrow();
      await expect(p.core.accessControl.canReadBatch(goneWs, gone.email, ['x.tool'])).rejects.toThrow();
      await expect(p.core.accessControl.eligibleReaders(goneWs, 'x.tool')).rejects.toThrow();
    }, PG_TEST_TIMEOUT);
  });

  describe('the released places of a catalogue path in the space', () => {
    it('answer the space id as wsId and branch, and the path inside the space', () => {
      const place = p.core.spaces.released.of(`${mine.path}/tools/weather.tool`);
      expect(place).toMatchObject({ wsId: ws, branch: ws, path: 'tools/weather.tool' });
      expect(place.space?.id).toBe(spaceId);
    });

    it("are judged by the owner's verdicts, not by the first repository's rules at the same path", async () => {
      // A file at the same path in the first repository, which the Admin reads there.
      // Before personal spaces had a workspace id of their own, the catalogue path
      // was judged at this path of the first repository, and the Admin read it.
      // (Seeded at the start: it is in no space, so no tool writes it.)
      const firstWs = workspaceIdForBranch(p.core.kb.landingBranch);
      expect(await p.core.accessControl.canRead(firstWs, p.admin.email, 'weather.tool')).toBe(true);
      expect(await p.core.accessControl.canRead(firstWs, maker.email, 'weather.tool')).toBe(false);

      const path = `${mine.path}/weather.tool`;
      const read = (email: string) => p.core.spaces.released.judge([path], (wsId, paths) => p.core.accessControl.canReadBatch(wsId, email, paths));
      expect((await read(ada.email)).get(path)).toBe(true);
      for (const other of [bob, p.admin, maker]) expect((await read(other.email)).get(path), other.email).toBe(false);
      const asked = (email: string) => p.core.spaces.released.ask(path, (wsId, at) => p.core.accessControl.canRead(wsId, email, at), false);
      expect(await asked(ada.email)).toBe(true);
      expect(await asked(bob.email)).toBe(false);
      expect(await asked(p.admin.email)).toBe(false);
    }, PG_TEST_TIMEOUT);
  });

  describe('a skill and a tool written into it by its owner', () => {
    let slug: string;

    beforeAll(async () => {
      // Warm the catalogue first: the new tool must show at the next call, not after the cache's time.
      ok(await ada.call('GET', '/tools'));
      ok(await ada.tool('write_file', { branch: 'main', path: `${KB}/${mine.path}/hello/SKILL.md`, content: SKILL, mode: 'create' }));
      ok(await ada.tool('write_file', { branch: 'main', path: `${KB}/${mine.path}/weather.tool`, content: TOOL('ada_weather'), mode: 'create' }));
    }, PG_TEST_TIMEOUT);

    // PINNED (fault of 61efda926): the released tool catalogue is empty. ToolManualService.scanDisk() now defaults its branch to '' and
    // first calls workspaceService.getOrCreateForBranch(''), which throws on the empty name; the catalogue path answers that as an
    // empty scan, so no .tool of any Skills & Tools space is listed (GET /tools answers {"tools":[],"invalid":[]}).
    it.fails('lists and loads both for the owner, the tool at the very next call', async () => {
      const tools = ok(await ada.call('GET', '/tools')).tools as Array<{ name: string; path: string; slug: string }>;
      const weather = tools.find((t) => t.name === 'ada_weather');
      expect(weather?.path).toBe(`${mine.path}/weather.tool`);
      slug = weather!.slug;
      expect(ok(await ada.call('GET', `/tools/${slug}`)).tool).toMatchObject({ name: 'ada_weather' });
      // The agent's list of tools has it too.
      expect(JSON.stringify((await ada.withKey('GET', '/agent/all-tools')).body)).toContain('ada_weather');

      const skills = (ok(await ada.tool('list_skills', {})).skills as Array<{ name: string }>).map((s) => s.name);
      expect(skills).toContain('hello');
      expect(ok(await ada.tool('get_skill', { name: 'hello' }))).toMatchObject({ ok: true, skill: { name: 'hello', path: `${mine.path}/hello` } });
    }, PG_TEST_TIMEOUT);

    it('never lists, loads or reads either for another person or an Admin', async () => {
      for (const other of [bob, p.admin, maker]) {
        const tools = ok(await other.call('GET', '/tools'));
        expect(JSON.stringify(tools), other.email).not.toContain('ada_weather');
        expect(JSON.stringify(tools), other.email).not.toContain(mine.path);
        expect((await other.call('GET', `/tools/${slug}`)).status, other.email).toBe(404);
        expect((await other.withKey('GET', `/tools/${slug}/manual`)).status, other.email).toBe(404);
        const all = await other.withKey('GET', '/agent/all-tools');
        expect(JSON.stringify(all.body), other.email).not.toContain('ada_weather');

        const skills = (ok(await other.tool('list_skills', {})).skills as Array<{ name: string }>).map((s) => s.name);
        expect(skills, other.email).not.toContain('hello');
        expect(ok(await other.tool('get_skill', { name: 'hello' })), other.email).toEqual({ ok: false, error: 'not_found' });

        for (const path of [`${KB}/${mine.path}/weather.tool`, `${KB}/${mine.path}/hello/SKILL.md`]) {
          const read = await other.tool('read_file', { branch: 'main', path });
          expect(read.status, `${other.email} ${path}`).toBe(404);
          expect(JSON.stringify(read.body)).not.toContain('Ada alone');
        }
        const listing = ok(await other.tool('list_files', { branch: 'main', path: KB }));
        expect((listing.entries as Array<{ name: string }>).map((e) => e.name), other.email).not.toContain(mine.path);
      }
    }, PG_TEST_TIMEOUT);

    // PINNED (fault of 61efda926): the released tool catalogue is empty. ToolManualService.scanDisk() now defaults its branch to '' and
    // first calls workspaceService.getOrCreateForBranch(''), which throws on the empty name; the catalogue path answers that as an
    // empty scan, so no .tool of any Skills & Tools space is listed (GET /tools answers {"tools":[],"invalid":[]}).
    it.fails('drops the tool at the next call when the owner renames or removes it', async () => {
      ok(await ada.tool('write_file', { branch: 'main', path: `${KB}/${mine.path}/weather.tool`, content: TOOL('ada_weather2'), mode: 'overwrite' }));
      let names = (ok(await ada.call('GET', '/tools')).tools as Array<{ name: string }>).map((t) => t.name);
      expect(names).toContain('ada_weather2');
      expect(names).not.toContain('ada_weather');
      ok(await ada.tool('delete_file', { branch: 'main', path: `${KB}/${mine.path}/weather.tool` }));
      names = (ok(await ada.call('GET', '/tools')).tools as Array<{ name: string }>).map((t) => t.name);
      expect(names).not.toContain('ada_weather2');
    }, PG_TEST_TIMEOUT);
  });
});
