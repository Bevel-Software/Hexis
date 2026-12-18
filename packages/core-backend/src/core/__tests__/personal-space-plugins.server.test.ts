import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, MAKER_EMAIL, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * Plugins in a personal Skills & Tools space, through the whole server.
 *
 * A personal space is a space like any other: a plugin is made in it with
 * the same tool, its skills, tools and MCP servers are read by the same
 * catalogues, and its owner's installs carry it. What differs is who may
 * read it: its owner, and nobody else, Admin included.
 */
const TOOL = (id: string) => `---\nid: ${id}\ntype: http\nurl: https://${id}.example/utcp\n---\n`;
const SKILL = (name: string, line: string) => `---\nname: ${name}\ndescription: ${line}\nmetadata:\n  version: "1.0.0"\n---\n\n# ${name}\n\n${line}\n`;
const MCP = (server: string) => `${JSON.stringify({ mcpServers: { [server]: { type: 'streamable-http', url: `https://${server}.example.com/mcp` } } })}\n`;

type Space = { path: string };
type Listed = { name: string; canRead: boolean; isOwner: boolean; folders: string[] };

describe.skipIf(!PG_ADMIN_URL)('plugins in a personal Skills & Tools space', () => {
  let p: PersonalPlatform;
  let ada: Person;
  let bob: Person;
  let maker: Person;
  let adas: Space;
  let bobs: Space;

  const ok = (res: Answer): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const write = async (who: Person, path: string, content: string) =>
    ok(await who.tool('write_file', { branch: 'main', path: `${KB}/${path}`, content, mode: 'create' }));
  const pluginsOf = async (who: Person) => ok(await who.call('GET', '/plugins')).plugins as Listed[];
  const toolNamesOf = async (who: Person) => (ok(await who.call('GET', '/tools')).tools as Array<{ name: string }>).map((t) => t.name);

  beforeAll(async () => {
    p = await startPersonalPlatform();
    ada = await p.person('ada@example.com', 'Ada Lovelace');
    bob = await p.person('bob@example.com', 'Bob Other');
    maker = await p.person(MAKER_EMAIL, 'Mia Maker');
    adas = ok(await ada.toolAt('/plugins/personal-space', {})) as unknown as Space;
    bobs = ok(await bob.toolAt('/plugins/personal-space', {})) as unknown as Space;
    // Warm the catalogues: what is made below must show at the next call.
    ok(await ada.call('GET', '/tools'));
    ok(await ada.call('GET', '/plugins'));

    const made = await ada.toolAt('/plugins', { name: 'Crm Kit', in: adas.path });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ path: `${adas.path}/Crm Kit`, name: 'crm-kit', created: true });
    await write(ada, `${adas.path}/Crm Kit/skills/pipeline/SKILL.md`, SKILL('pipeline', 'Ada pipeline only.'));
    await write(ada, `${adas.path}/Crm Kit/deals.tool`, TOOL('ada_deals'));
    await write(ada, `${adas.path}/Crm Kit/mcp.json`, MCP('adacrm'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('lists the plugin for its owner, who owns it', async () => {
    const mine = (await pluginsOf(ada)).find((plugin) => plugin.name === 'crm-kit');
    expect(mine).toMatchObject({ canRead: true, isOwner: true, folders: [`${adas.path}/Crm Kit`] });
  }, PG_TEST_TIMEOUT);

  it('serves its skill, its tool and its MCP server to the owner', async () => {
    const names = await toolNamesOf(ada);
    expect(names).toContain('ada_deals');
    expect(names).toContain('adacrm');
    const skills = (ok(await ada.tool('list_skills', {})).skills as Array<{ name: string }>).map((s) => s.name);
    expect(skills).toContain('pipeline');
    expect(ok(await ada.tool('get_skill', { name: 'pipeline' }))).toMatchObject({
      ok: true,
      skill: { name: 'pipeline', path: `${adas.path}/Crm Kit/skills/pipeline` },
    });
  }, PG_TEST_TIMEOUT);

  it('tells nobody else that the plugin, or anything in it, is there: not another person, an Admin or a maker of spaces', async () => {
    for (const other of [bob, p.admin, maker]) {
      const plugins = JSON.stringify(await pluginsOf(other));
      expect(plugins, other.email).not.toContain('crm-kit');
      expect(plugins, other.email).not.toContain(adas.path);
      const tools = JSON.stringify(ok(await other.call('GET', '/tools')));
      expect(tools, other.email).not.toContain('ada_deals');
      expect(tools, other.email).not.toContain('adacrm');
      expect(JSON.stringify((await other.withKey('GET', '/agent/all-tools')).body), other.email).not.toContain('adacrm');
      const skills = (ok(await other.tool('list_skills', {})).skills as Array<{ name: string }>).map((s) => s.name);
      expect(skills, other.email).not.toContain('pipeline');
      expect(ok(await other.tool('get_skill', { name: 'pipeline' })), other.email).toEqual({ ok: false, error: 'not_found' });
    }
  }, PG_TEST_TIMEOUT);

  it("carries the plugin in its owner's installs, and in nobody else's", async () => {
    const holds = (tree: { files: Map<string, Buffer> }, text: string) => [...tree.files.values()].some((bytes) => bytes.toString('utf-8').includes(text));
    expect(holds(await p.core.marketplaceCompiler.compileFor({ userEmail: ada.email }), 'Ada pipeline only.')).toBe(true);
    expect(holds(await p.core.marketplaceCompiler.compileFor({ userEmail: bob.email }), 'Ada pipeline only.')).toBe(false);
    expect(holds(await p.core.marketplaceCompiler.compileFor({ everyone: true }), 'Ada pipeline only.')).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('two people may each hold a second plugin, and a tool name two of them say is kept by the one who said it first', async () => {
    const second = await ada.toolAt('/plugins', { name: 'Notes Kit', in: adas.path });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const bobsOwn = await bob.toolAt('/plugins', { name: 'Bob Kit', in: bobs.path });
    expect(bobsOwn.status, JSON.stringify(bobsOwn.body)).toBe(201);
    expect((await pluginsOf(ada)).map((plugin) => plugin.name)).toEqual(expect.arrayContaining(['crm-kit', 'notes-kit']));
    expect((await pluginsOf(bob)).map((plugin) => plugin.name)).toContain('bob-kit');

    // Bob says a tool name Ada said before him: Ada keeps it, and Bob's file serves nothing.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await write(bob, `${bobs.path}/Bob Kit/deals.tool`, TOOL('ada_deals'));
    expect(await toolNamesOf(ada)).toContain('ada_deals');
    expect(await toolNamesOf(bob)).not.toContain('ada_deals');

    // And the other way round, so it is the time that decides and not whose space sorts first.
    await write(bob, `${bobs.path}/Bob Kit/leads.tool`, TOOL('bob_leads'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await write(ada, `${adas.path}/Notes Kit/leads.tool`, TOOL('bob_leads'));
    expect(await toolNamesOf(bob)).toContain('bob_leads');
    expect(await toolNamesOf(ada)).not.toContain('bob_leads');
  }, PG_TEST_TIMEOUT);

  it('removes the plugin with everything in it when its owner deletes it', async () => {
    const gone = await ada.call('DELETE', `/plugins/crm-kit`);
    expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
    expect((await pluginsOf(ada)).map((plugin) => plugin.name)).not.toContain('crm-kit');
    const names = await toolNamesOf(ada);
    expect(names).not.toContain('ada_deals');
    expect(names).not.toContain('adacrm');
    const skills = (ok(await ada.tool('list_skills', {})).skills as Array<{ name: string }>).map((s) => s.name);
    expect(skills).not.toContain('pipeline');
    expect((await ada.tool('read_file', { branch: 'main', path: `${KB}/${adas.path}/Crm Kit/mcp.json` })).status).toBe(404);
  }, PG_TEST_TIMEOUT);
});
