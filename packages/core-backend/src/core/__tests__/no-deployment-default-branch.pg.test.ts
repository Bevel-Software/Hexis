import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { eventually } from './agent-tool-space-paths-platform.js';
import { KB, startPersonalPlatform, type Answer, type PersonalPlatform } from './personal-platform.js';

/**
 * The deployment has no default branch of its own (61efda926): "the default
 * branch" is the default of the repository a path's space is in. Through the
 * whole server, on a deployment from before spaces and on a new one.
 */

const PG_TEST_TIMEOUT = 180_000;
const TOOL_FILE = (id: string) => `---\nid: ${id}\ntype: http\nurl: https://${id}.example/utcp\n---\n`;
const ok = (a: Answer): Record<string, unknown> => {
  if (a.status >= 300) throw new Error(`answered ${a.status}: ${JSON.stringify(a.body).slice(0, 400)}`);
  return a.body;
};
const names = (a: Answer) => ((a.body.entries ?? []) as Array<{ name: string }>).map((e) => e.name);
const toolNames = (body: Record<string, unknown>, key: 'tools' | 'onBranchOnly') =>
  JSON.stringify(body[key] ?? []);

describe.skipIf(!PG_ADMIN_URL).each([
  ['from before spaces', true],
  ['new', false],
] as Array<[string, boolean]>)('a deployment %s: the released tool catalogue and the root', (_label, existing) => {
  let p: PersonalPlatform;
  let space: string;
  let spaceArg: Record<string, string>;
  const released = `released_${existing ? 'old' : 'new'}`;
  const onDraft = `drafted_${existing ? 'old' : 'new'}`;
  let draft: string;

  beforeAll(async () => {
    p = await startPersonalPlatform({ existing });
    if (existing) {
      space = 'Skills';
      spaceArg = {};
    } else {
      const made = await p.admin.call('POST', '/spaces', { app: 'skills', name: 'Field Skills' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      space = 'Field Skills';
      spaceArg = { space };
      await eventually('the space at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes(space));
    }
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/${space}/tools/${released}.tool`, content: TOOL_FILE(released) }));
    draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/tools-${existing ? 'old' : 'new'}`, ...spaceArg })).branch as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/${space}/tools/${onDraft}.tool`, content: TOOL_FILE(onDraft) }));
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('list_tool_setup lists a released .tool with no branch and with main', async () => {
    for (const args of [{}, { branch: 'main' }]) {
      const got = ok(await p.admin.tool('list_tool_setup', args));
      expect(toolNames(got, 'tools'), JSON.stringify(args)).toContain(released);
      expect(toolNames(got, 'tools'), JSON.stringify(args)).not.toContain(onDraft);
    }
  }, PG_TEST_TIMEOUT);

  it('list_tool_setup on a draft lists the released .tool, and the draft one under onBranchOnly', async () => {
    const got = ok(await p.admin.tool('list_tool_setup', { branch: draft }));
    expect(toolNames(got, 'tools')).toContain(released);
    expect(toolNames(got, 'tools')).not.toContain(onDraft);
    expect(toolNames(got, 'onBranchOnly')).toContain(onDraft);
  }, PG_TEST_TIMEOUT);

  it('GET /api/tools lists it and GET /api/tools/:slug answers it', async () => {
    expect(JSON.stringify(ok(await p.admin.call('GET', '/tools')))).toContain(released);
    // (`/tools/:slug/manual` serves inline manuals only: an http `.tool` is a 404 there by design.)
    const one = await p.admin.call('GET', `/tools/${released}`);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(JSON.stringify(one.body)).toContain(released);
  }, PG_TEST_TIMEOUT);

  it('the root lists the spaces (with main; with no branch, list_files answers branch-required)', async () => {
    const noBranch = await p.admin.tool('list_files', { path: KB });
    expect(noBranch.status).toBe(400);
    expect(noBranch.body.kind).toBe('branch-required');
    for (const args of [{ branch: 'main', path: KB }]) {
      const listed = await p.admin.tool('list_files', args);
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      expect(names(listed), JSON.stringify(args)).toContain(space);
      if (existing) expect(names(listed)).toEqual(expect.arrayContaining(['KnowledgeBase', 'Skills', 'Plugins']));
      // Never a repository's own files: the seeded roles file is at the first repository's root.
      expect(names(listed)).not.toContain('roles.yaml');
    }
  }, PG_TEST_TIMEOUT);
});

describe.skipIf(!PG_ADMIN_URL)('a deployment from before spaces: a call naming main and no path', () => {
  let p: PersonalPlatform;

  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: true });
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const draftWithAChange = async (name: string, extra: Record<string, string> = {}, page = `${KB}/KnowledgeBase/${name.replace('/', '-')}.md`) => {
    const made = await p.admin.tool('create_branch', { branch: 'main', name, ...extra });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const draft = (made.body.branch as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: draft, path: page, content: `# ${name}\n` }));
    return draft;
  };

  it('with ONE repository: list_branches, create_branch, branch_status and open_change_request work as before', async () => {
    const branches = JSON.stringify(ok(await p.admin.tool('list_branches', {})));
    expect(branches).toContain('"main"');
    const draft = await draftWithAChange('admin/one-repo');
    expect(draft).toBe('admin/one-repo');
    expect((await p.admin.tool('branch_status', { branch: 'main' })).status).toBe(200);
    expect((await p.admin.tool('branch_status', { branch: draft })).status).toBe(200);
    const cr = await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'One repository' });
    expect(cr.status, JSON.stringify(cr.body)).toBe(200);
  }, PG_TEST_TIMEOUT);

  it('open_page of a page in a space answers the default branch of its repository', async () => {
    const got = await p.admin.tool('open_page', { path: `${KB}/KnowledgeBase/Guide.md` });
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.body.branch).toBe('main');
  }, PG_TEST_TIMEOUT);

  // PIN (head after "roles and groups are read one query at a time; open_page
  // of a path in no space"): open_page hands `branch || kb.defaultBranchName`,
  // the PLAIN name `main`, to `readForTool`, the read below the space layer,
  // so no repository is found for it: 404 branch-not-found "There is no branch
  // named main. A branch belongs to the repository of a space: ...", on a
  // deployment with ONE repository. read_file { branch: 'main' } of the same
  // path answers space-not-found.
  // Was a pin; fixed in becfa1dfb.
  it('open_page of a path in no space is refused in read_file\'s own words', async () => {
    const read = await p.admin.tool('read_file', { branch: 'main', path: `${KB}/roles.yaml` });
    expect(read.body.kind).toBe('space-not-found');
    const opened = await p.admin.tool('open_page', { path: `${KB}/roles.yaml` });
    expect(opened.status, JSON.stringify(opened.body)).toBe(404);
    expect(opened.body.kind).toBe('space-not-found');
    expect(opened.body.error).toBe(read.body.error);
  }, PG_TEST_TIMEOUT);

  // Was a pin that expected the page read with branch ''. Decided in becfa1dfb:
  // a page shown in a chat has an address anyone in the chat could open, and a
  // personal space has none, so open_page refuses it and points at read_file.
  it('open_page of a page of a personal space is refused, pointing at read_file', async () => {
    const own = await p.admin.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(own.status, JSON.stringify(own.body)).toBeLessThan(300);
    const space = (own.body.space as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/${space}/mine.md`, content: 'my own page\n' }));
    const opened = await p.admin.tool('open_page', { path: `${KB}/${space}/mine.md` });
    expect(opened.status, JSON.stringify(opened.body)).toBe(400);
    expect(opened.body.error).toBe('A page of a personal space is not shown in a chat. Read it with read_file.');
  }, PG_TEST_TIMEOUT);

  describe('with SEVERAL repositories (a space kept by Hexis added)', () => {
    const refusals: Record<string, string> = {};

    beforeAll(async () => {
      const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Team Notes' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await eventually('the space at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Team Notes'));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/Team Notes/page.md`, content: 'of the team notes\n' }));
    }, PG_TEST_TIMEOUT);

    it('create_branch from main with no space is refused, and with space it works', async () => {
      const refused = await p.admin.tool('create_branch', { branch: 'main', name: 'admin/no-space' });
      refusals.create_branch = `${refused.status} ${JSON.stringify(refused.body)}`;
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
      await draftWithAChange('admin/first-space', { space: 'KnowledgeBase' });
      await draftWithAChange('admin/team-space', { space: 'Team Notes' }, `${KB}/Team Notes/draft.md`);
    }, PG_TEST_TIMEOUT);

    it('branch_status of main, and open_change_request into main, need space; with it they work', async () => {
      const status = await p.admin.tool('branch_status', { branch: 'main' });
      refusals.branch_status = `${status.status} ${JSON.stringify(status.body)}`;
      expect((await p.admin.tool('branch_status', { branch: 'main', space: 'Team Notes' })).status).toBe(200);
      const draft = await draftWithAChange('admin/team-cr', { space: 'Team Notes' }, `${KB}/Team Notes/cr.md`);
      const cr = await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'No space' });
      refusals.open_change_request = `${cr.status} ${JSON.stringify(cr.body)}`;
      const withSpace = await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'Team', space: 'Team Notes' });
      expect([200, 409]).toContain(withSpace.status);
      // list_branches with no space lists every repository's; with one, that repository's.
      expect(JSON.stringify(ok(await p.admin.tool('list_branches', { space: 'Team Notes' })))).toContain('admin/team-cr');
      // A plain name says what to name (cc34d39db).
      expect(refusals.create_branch).toBe(`404 ${JSON.stringify({ kind: 'branch-not-found', branch: 'main', error: 'There is no branch named main. A branch belongs to the repository of a space: when several spaces could hold it, name the space (`space`) or a file in it.' })}`);
      expect(refusals.branch_status).toBe(`404 ${JSON.stringify({ kind: 'branch-not-found', branch: 'main', error: 'There is no branch named main. A branch belongs to the repository of a space: when several spaces could hold it, name the space (`space`) or a file in it.' })}`);
      // open_change_request needs no space: its source draft names the repository.
      expect(refusals.open_change_request.startsWith('200 ')).toBe(true);
    }, PG_TEST_TIMEOUT);

    it("~primary~main passed for a path of another repository reads that repository's default", async () => {
      const read = await p.admin.tool('read_file', { branch: '~primary~main', path: `${KB}/Team Notes/page.md` });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(JSON.stringify(read.body)).toContain('of the team notes');
      const plain = await p.admin.tool('read_file', { branch: 'main', path: `${KB}/Team Notes/page.md` });
      expect(JSON.stringify(plain.body)).toContain('of the team notes');
    }, PG_TEST_TIMEOUT);
  });
});
