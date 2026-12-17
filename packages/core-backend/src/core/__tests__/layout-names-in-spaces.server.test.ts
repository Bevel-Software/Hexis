import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, KB, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * Rules keyed on the old layout's names (`Plugins`, `personal`, `personal-…`)
 * on a NEW deployment, through the whole server. A space there may be called
 * anything, `Plugins` included, and each space is the top of its own
 * repository: a name the old layout reserved is a person's own there. Every
 * check is made twice: in a Skills & Tools space called `Plugins`, and in one
 * called `Field Tools` as the control.
 *
 * A test pinned with `it.fails` is a fault: its comment gives the call and
 * the answer.
 */
async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
const ok = (res: Answer, what = ''): Record<string, unknown> => {
  expect(res.status, `${what} ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
};
const names = (res: Answer) => ((ok(res).entries ?? []) as Array<{ name: string }>).map((e) => e.name);
const RITA = { email: 'rita@example.com', name: 'Rita' };
const SKILL_MD = (name: string) => `---\nname: ${name}\ndescription: The ${name} skill\n---\n\nDo ${name}.\n`;
const TOOL = (id: string) => `---\nid: ${id}\ntype: http\nurl: https://${id}.example/utcp\n---\n`;

describe.skipIf(!PG_ADMIN_URL)('a new deployment: the old layout\'s names are a person\'s own in a space', () => {
  let p: PersonalPlatform;
  let rita: Person;

  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
    for (const [app, name] of [['knowledge', 'Docs'], ['skills', 'Plugins'], ['skills', 'Field Tools']] as const) {
      ok(await p.admin.call('POST', '/spaces', { app, name }), `make ${name}`);
    }
    await eventually('the spaces at the root', async () => {
      const root = names(await p.admin.tool('list_files', { branch: 'main', path: KB }));
      return ['Docs', 'Plugins', 'Field Tools'].every((n) => root.includes(n));
    });
    rita = await p.person(RITA.email, RITA.name);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('a folder Plugins/personal is made in a Knowledge space, by the tools and by the app', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/Docs/Plugins/personal/by-tool.md`, content: 'tool\n' }), 'write_file');
    ok(await p.admin.call('PUT', `/workspace/${encodeURIComponent('~docs~main')}/file?path=${encodeURIComponent(`${KB}/Plugins/personal/by-app.md`)}`, { content: 'app\n' }), 'PUT file');
    expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${KB}/Docs/Plugins/personal` }))).toEqual(expect.arrayContaining(['by-tool.md', 'by-app.md']));
  }, PG_TEST_TIMEOUT);

  it('a folder personal is made at the top of a Skills & Tools space called Plugins', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/Plugins/personal/n.md`, content: 'n\n' }), 'write_file');
    expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${KB}/Plugins` }))).toContain('personal');
  }, PG_TEST_TIMEOUT);

  describe.each([
    ['Field Tools', 'ft'],
    ['Plugins', 'pl'],
  ])('a skill proposed at the top of the space %s', (space, tag) => {
    // Was a FAULT in the space called Plugins (pending-skills.service.ts `isSkillDoc` took any first segment `Plugins` for the
    // old Plugins folder), fixed in the commit before this test was unpinned.
    it('is a pending skill of its change request', async () => {
      const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/pend-${tag}`, space })).branch as { name: string }).name;
      ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/${space}/pend-${tag}/SKILL.md`, content: SKILL_MD(`pend-${tag}`) }));
      const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: `pend ${tag}`, space }), 'open_change_request');
      const pending = ok(await p.admin.call('GET', '/skills/pending')).skills as Array<{ name: string; path: string; changeRequestNumber: number }>;
      expect(pending).toEqual(expect.arrayContaining([expect.objectContaining({ path: `${space}/pend-${tag}`, changeRequestNumber: cr.number })]));
    }, PG_TEST_TIMEOUT);
  });

  describe.each([
    ['Field Tools', 'ft'],
    ['Plugins', 'pl'],
  ])('a folder personal-finance in the space %s, opened to everyone', (space, tag) => {
    const folder = `${KB}/${space}/personal-finance`;
    const skill = `budget-${tag}`;
    const tool = `fin_${tag}`;
    beforeAll(async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${folder}/skills/${skill}/SKILL.md`, content: SKILL_MD(skill) }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${folder}/tools/${tool}.tool`, content: TOOL(tool) }));
      await eventually(`${space}/personal-finance opened to everyone`, async () => (await p.admin.tool('set_access', { path: folder, action: 'grant', verb: 'read', principal: 'role/Everyone' })).status === 200);
      await eventually('Rita reads the skill file', async () => (await rita.tool('read_file', { branch: 'main', path: `${folder}/skills/${skill}/SKILL.md` })).status === 200);
    }, PG_TEST_TIMEOUT);

    it('its skill and tool are listed for a second person', async () => {
      expect(((ok(await rita.call('GET', '/skills')).skills ?? []) as Array<{ name: string }>).map((s) => s.name)).toContain(skill);
      expect(JSON.stringify(ok(await rita.tool('list_skills', {})))).toContain(skill);
      expect(((ok(await rita.call('GET', '/tools')).tools ?? []) as Array<{ slug: string }>).map((t) => t.slug)).toContain(tool);
      expect(ok(await rita.tool('get_skill', { name: skill }), 'get_skill')).toBeTruthy();
    }, PG_TEST_TIMEOUT);

    // FAULT, ACCEPTED (lead, pinned-faults round), in the space called Plugins only. GET /api/teams answers { teams: [{ name: 'Everyone', skills: [...],
    // tools: [...] }] } without `budget-pl` and `fin_pl`, though Everyone reads them and GET /skills and /tools list them
    // to Rita; in `Field Tools` they are listed. teams.routes.ts:90-91 drops every path personalPluginFolderOf(path,
    // kb.layout) names, which reads `Plugins/personal-…` as the old Plugins folder's personal plugin.
    const pinned = tag === 'pl' ? it.fails : it;
    pinned('the team Everyone lists its skill and tool', async () => {
      const teams = ok(await p.admin.call('GET', '/teams')).teams as Array<{ name: string; skills: string[]; tools: string[] }>;
      const everyone = teams.find((t) => t.name === 'Everyone');
      expect(everyone?.skills).toContain(skill);
      expect(everyone?.tools).toContain(tool);
    }, PG_TEST_TIMEOUT);
  });

  describe.each([
    ['Field Tools', 'ft'],
    ['Plugins', 'pl'],
  ])('a plugin in a folder personal-team of the space %s, opened to everyone', (space, tag) => {
    const folder = `${KB}/${space}/personal-team`;
    const plugin = `team-${tag}`;
    beforeAll(async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${folder}/plugin.json`, content: `${JSON.stringify({ name: plugin, displayName: `Team ${tag}` })}\n` }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${folder}/skills/team-skill-${tag}/SKILL.md`, content: SKILL_MD(`team-skill-${tag}`) }));
      await eventually(`${space}/personal-team opened to everyone`, async () => (await p.admin.tool('set_access', { path: folder, action: 'grant', verb: 'read', principal: 'role/Everyone' })).status === 200);
      await eventually('Rita reads the manifest', async () => (await rita.tool('read_file', { branch: 'main', path: `${folder}/plugin.json` })).status === 200);
    }, PG_TEST_TIMEOUT);

    // FAULT, ACCEPTED (lead, pinned-faults round), in the space called Plugins only, the teams fault again: GET /api/plugins lists `team-pl` to Rita, GET
    // /api/teams answers Everyone with plugins ['team-ft'] only. teams.routes.ts:89 drops a plugin whose folders all pass
    // isPersonalPluginDir(folder, kb.layout), which reads `Plugins/personal-team` as the old Plugins folder's personal plugin.
    const pinned = tag === 'pl' ? it.fails : it;
    pinned('is listed as a plugin to a second person, and to the team', async () => {
      const listed = (ok(await rita.call('GET', '/plugins')).plugins ?? []) as Array<{ name: string }>;
      expect(listed.map((x) => x.name)).toContain(plugin);
      const teams = ok(await p.admin.call('GET', '/teams')).teams as Array<{ name: string; plugins: string[] }>;
      expect(teams.find((t) => t.name === 'Everyone')?.plugins).toContain(plugin);
    }, PG_TEST_TIMEOUT);
  });

  // FAULT (agent text). On a new deployment (spaces Docs, Plugins, Field Tools; no KnowledgeBase, no Skills):
  // get_agent_guide {} answers a guide whose path example is `knowledge-base/KnowledgeBase/Overview.md` (start-here.md:19,30),
  // whose sections are titled "Skills (`Skills/<scope>/…/<skill>/SKILL.md`, or `Plugins/<Plugin>/skills/<skill>/SKILL.md`)"
  // and "Tool Manuals (`Plugins/<Plugin>/software.bevel.hexis/tools/*.tool`)" (skills.md:1, tool-manuals.md:1,
  // directory-structure.md:37,45, where-a-new-file-goes.md:21); GET /api/agent/instructions says "A platform folder (the
  // root, or a reserved one like `KnowledgeBase/`)" (shared-file-rules.ts:195). The templates are filled from kb.layout on
  // every deployment. An agent that follows the example reads a space that does not exist.
  it.fails('the agent guide and instructions name no folder of the old layout', async () => {
    const guide = JSON.stringify(ok(await p.admin.tool('get_agent_guide', {}), 'get_agent_guide'));
    const instructions = JSON.stringify(ok(await p.admin.withKey('GET', '/agent/instructions'), 'instructions'));
    for (const [what, text] of [['guide', guide], ['instructions', instructions]] as const) {
      expect(text, what).not.toContain('KnowledgeBase/');
      expect(text, what).not.toContain('Skills/<scope>');
      expect(text, what).not.toContain('Plugins/<Plugin>');
    }
  }, PG_TEST_TIMEOUT);
});
