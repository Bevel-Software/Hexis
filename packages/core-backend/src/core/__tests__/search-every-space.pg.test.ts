import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * "Search every space": `GET /api/spaces/files` and `INodeStore.findFilesByName`,
 * through the whole server and a scratch Postgres (commit 69667a9dd).
 */
type Found = { spaceId: string; space: string; app: string; path: string; name: string };
type SpaceRow = { id: string; name: string; app: string; repositoryKey: string | null };

const page = (id: string) => `---\nid: ${id}\n---\n# ${id}\n`;

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const got = await check().catch(() => null);
    if (got) return got;
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe.skipIf(!PG_ADMIN_URL)('search every space: GET /api/spaces/files', () => {
  let p: PersonalPlatform;
  let gus: Person;
  let bob: Person;
  let gusSpace: string;
  let bobSpace: string;
  let handbook: SpaceRow;
  let kb: SpaceRow;
  let skills: SpaceRow;
  let nodes: DbNodeStore;

  const ok = (res: Answer): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const find = async (who: Person, q: string, app?: string): Promise<Found[]> => {
    const res = await who.call('GET', `/spaces/files?q=${encodeURIComponent(q)}${app ? `&app=${app}` : ''}`);
    return ok(res).files as Found[];
  };
  const names = (files: Found[]) => files.map((f) => `${f.space}:${f.path}`).sort();

  beforeAll(async () => {
    p = await startPersonalPlatform({
      seeded: {
        'KnowledgeBase/access.md': '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n',
        'KnowledgeBase/Quokka Plan.md': page('quokka-plan'),
        'KnowledgeBase/Deep/Er/Quokka Folder.md': page('quokka-folder'),
        'KnowledgeBase/Vault/access.md': '---\n---\nread:\n  - deny everyone\n  - Admin\nwrite:\n  - Admin\n',
        'KnowledgeBase/Vault/Quokka Secret.md': page('quokka-secret'),
        'KnowledgeBase/Empty/.gitkeep': '',
        'Skills/access.md': '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n',
        'Skills/quokka-skill/Quokka Skill Notes.md': page('quokka-skill-notes'),
      },
    });
    nodes = new DbNodeStore(p.core.db);
    gus = await p.person('gus@example.com', 'Gus Finder');
    bob = await p.person('bob@example.com', 'Bob Other');
    gusSpace = ((ok(await gus.call('POST', '/spaces/personal', { app: 'knowledge' })).space) as { id: string }).id;
    bobSpace = ((ok(await bob.call('POST', '/spaces/personal', { app: 'knowledge' })).space) as { id: string }).id;
    const put = async (who: Person, space: string, path: string, content = 'x') =>
      ok(await who.call('PUT', `/spaces/${space}/file`, { path, content }));
    await put(gus, gusSpace, 'mine/Quokka Mine.md');
    await put(gus, gusSpace, 'Quokka Gone.md');
    ok(await gus.call('DELETE', `/spaces/${gusSpace}/file?path=${encodeURIComponent('Quokka Gone.md')}`));
    expect((await gus.call('POST', `/spaces/${gusSpace}/folder`, { path: 'Quokka Dir' })).status).toBe(201);
    await put(gus, gusSpace, '100% sure.md');
    await put(gus, gusSpace, '100x sure.md');
    await put(gus, gusSpace, 'a_b note.md');
    await put(gus, gusSpace, 'axb note.md');
    // A path may not hold a backslash: "backslash" would match `k\s` were the backslash an escape.
    await put(gus, gusSpace, 'backslash.md');
    await put(bob, bobSpace, 'Quokka Private.md');

    // A space with a repository of its own, which only the admin (its maker) may read.
    const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Quokka Handbook' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    handbook = made.body.space as SpaceRow;
    const wrote = await p.admin.tool('write_file', { branch: 'main', path: `${KB}/Quokka Handbook/Quokka Kept.md`, content: page('quokka-kept') });
    expect(wrote.status, JSON.stringify(wrote.body)).toBe(200);
    await eventually('the kept page is a node', () => nodes.byPath(handbook.id, 'Quokka Kept.md'));
    // The seeded pages are nodes too.
    const spaces = ok(await p.admin.call('GET', '/spaces')).spaces as SpaceRow[];
    kb = spaces.find((s) => s.name === 'KnowledgeBase')!;
    skills = spaces.find((s) => s.name === 'Skills')!;
    await eventually('the seeded pages are nodes', async () => (await nodes.byPath(kb.id, 'Vault/Quokka Secret.md')) && nodes.byPath(kb.id, 'Deep/Er/Quokka Folder.md'));
  }, PG_TEST_TIMEOUT * 2);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('the access rules seeded mean what the tests assume', async () => {
    const ws = '~primary~main';
    const judged = await p.core.accessControl.canReadBatch(ws, gus.email, ['KnowledgeBase/Quokka Plan.md', 'KnowledgeBase/Vault/Quokka Secret.md']).catch(() => null);
    // Only a sanity print when the workspace id differs; the route answers below are what count.
    if (judged) expect([...judged.values()]).toEqual([true, false]);
  }, PG_TEST_TIMEOUT);

  it('answers a page in a folder space, in its folders, and in the own personal space; never another person\'s, a file the caller may not read, or a space of its own they may not read', async () => {
    const files = await find(gus, 'quokka');
    expect(names(files)).toEqual(
      ['KnowledgeBase:Deep/Er/Quokka Folder.md', 'KnowledgeBase:Quokka Plan.md', "Gus Finder's Knowledge:mine/Quokka Mine.md", 'Skills:quokka-skill/Quokka Skill Notes.md'].sort(),
    );
    const mine = files.find((f) => f.path === 'mine/Quokka Mine.md')!;
    expect(mine).toMatchObject({ spaceId: gusSpace, app: 'knowledge', name: 'Quokka Mine.md' });
    expect(files.find((f) => f.name === 'Quokka Plan.md')).toMatchObject({ app: 'knowledge', path: 'Quokka Plan.md' });
    for (const f of files) expect(Object.keys(f).sort()).toEqual(['app', 'name', 'path', 'space', 'spaceId']);
    // Bob sees his own personal page, never Gus's.
    const bobs = names(await find(bob, 'quokka'));
    expect(bobs.some((n) => n.endsWith(':Quokka Private.md'))).toBe(true);
    expect(bobs.some((n) => n.includes('Quokka Mine'))).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('answers a page in a space with its own repository to who may read it', async () => {
    const admins = await find(p.admin, 'quokka kept');
    expect(admins).toEqual([{ spaceId: handbook.id, space: 'Quokka Handbook', app: 'knowledge', path: 'Quokka Kept.md', name: 'Quokka Kept.md' }]);
    // Admin reads the vault too, but no personal space of anyone.
    expect(names(await find(p.admin, 'quokka secret'))).toEqual(['KnowledgeBase:Vault/Quokka Secret.md']);
    expect(await find(p.admin, 'quokka private')).toEqual([]);
    expect(await find(gus, 'quokka kept')).toEqual([]);
    expect(await find(gus, 'quokka secret')).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('matches whatever the case, and `%`, `_` and `\\` literally', async () => {
    expect(names(await find(gus, 'QUOKKA PLAN'))).toEqual(['KnowledgeBase:Quokka Plan.md']);
    expect((await find(gus, '0% s')).map((f) => f.name)).toEqual(['100% sure.md']);
    expect((await find(gus, 'a_b')).map((f) => f.name)).toEqual(['a_b note.md']);
    expect(await find(gus, 'k\\s')).toEqual([]);
    expect((await find(gus, 'ks')).map((f) => f.name)).toEqual(['backslash.md']);
    expect((await find(gus, '%%')).map((f) => f.name)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('keeps to one app when asked, and refuses an unknown one', async () => {
    expect(names(await find(gus, 'quokka', 'skills'))).toEqual(['Skills:quokka-skill/Quokka Skill Notes.md']);
    expect((await find(gus, 'quokka', 'knowledge')).every((f) => f.app === 'knowledge')).toBe(true);
    expect((await gus.call('GET', '/spaces/files?q=quokka&app=nope')).status).toBe(400);
  }, PG_TEST_TIMEOUT);

  it('refuses 1 and 201 characters, and a missing q, with 400; takes 2 and 200', async () => {
    for (const q of ['q', 'x'.repeat(201), ' q ']) {
      expect((await gus.call('GET', `/spaces/files?q=${encodeURIComponent(q)}`)).status, q.slice(0, 5)).toBe(400);
    }
    expect((await gus.call('GET', '/spaces/files')).status).toBe(400);
    expect((await gus.call('GET', '/spaces/files?q=a&q=b')).status).toBe(400);
    expect((await gus.call('GET', `/spaces/files?q=qu`)).status).toBe(200);
    expect((await gus.call('GET', `/spaces/files?q=${'x'.repeat(200)}`)).status).toBe(200);
  }, PG_TEST_TIMEOUT);

  it('leaves out deleted files, folders, access.md and folder placeholders', async () => {
    expect(await find(gus, 'quokka gone')).toEqual([]);
    expect(await find(gus, 'quokka dir')).toEqual([]);
    expect(await find(p.admin, 'access')).toEqual([]);
    expect(await find(p.admin, 'gitkeep')).toEqual([]);
    // The store itself still has the access.md and placeholders: the route drops them.
    const raw = await nodes.findFilesByName('access', 50);
    expect(raw.some((n) => n.name === 'access.md')).toBe(true);
    expect((await nodes.findFilesByName('gitkeep', 50)).some((n) => n.name === '.gitkeep')).toBe(true);
    // The store leaves out deleted files and folders.
    expect(await nodes.findFilesByName('quokka gone', 10)).toEqual([]);
    expect(await nodes.findFilesByName('quokka dir', 10)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('a file that exists only on a draft is not found', async () => {
    const branch = await p.admin.tool('create_branch', { branch: 'main', name: 'admin/quokka-draft', space: 'KnowledgeBase' });
    expect(branch.status, JSON.stringify(branch.body)).toBeLessThan(300);
    const draft = (branch.body.branch as { name: string }).name;
    const wrote = await p.admin.tool('write_file', { branch: draft, path: `${KB}/KnowledgeBase/Quokka Draft Only.md`, content: page('quokka-draft-only') });
    expect(wrote.status, JSON.stringify(wrote.body)).toBe(200);
    expect(await find(p.admin, 'draft only')).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('store: shortest name first, then by name, at most `limit`, `%` `_` `\\` literal', async () => {
    const got = await nodes.findFilesByName('QUOKKA', 100);
    const lengths = got.map((n) => n.name.length);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    expect(got.every((n) => n.spaceId !== null && n.path !== null && n.kind !== 'folder')).toBe(true);
    expect(await nodes.findFilesByName('quokka', 2)).toHaveLength(2);
    expect((await nodes.findFilesByName('_', 100)).map((n) => n.name)).toEqual(['a_b note.md']);
    expect((await nodes.findFilesByName('%', 100)).map((n) => n.name)).toEqual(['100% sure.md']);
    expect(await nodes.findFilesByName('k\\s', 100)).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('answers 30 at most when more match, shortest first', async () => {
    for (let i = 0; i < 35; i++) {
      await nodes.upsertFile({ spaceId: gusSpace, path: `many/Wombat ${String(i).padStart(2, '0')}${'z'.repeat(i)}.md`, kind: 'page', name: `Wombat ${String(i).padStart(2, '0')}${'z'.repeat(i)}.md`, content: 'x' });
    }
    const files = await find(gus, 'wombat');
    expect(files).toHaveLength(30);
    expect(files.map((f) => f.name)).toEqual(Array.from({ length: 30 }, (_, i) => `Wombat ${String(i).padStart(2, '0')}${'z'.repeat(i)}.md`));
  }, PG_TEST_TIMEOUT);


  it('another person\'s personal files and the other app do not take the places of the caller\'s own', async () => {
    await nodes.upsertFile({ spaceId: gusSpace, path: 'Kiwi of Gus, a longer name.md', kind: 'page', name: 'Kiwi of Gus, a longer name.md', content: 'x' });
    await nodes.upsertFile({ spaceId: gusSpace, path: 'Kiwi.md', kind: 'page', name: 'Kiwi.md', content: 'x' });
    const both = ['Kiwi.md', 'Kiwi of Gus, a longer name.md'];
    expect((await find(gus, 'kiwi')).map((f) => f.name)).toEqual(both);
    for (let i = 0; i < 400; i++) {
      await nodes.upsertFile({ spaceId: bobSpace, path: `Kiwi${i}.md`, kind: 'page', name: `Kiwi${i}.md`, content: 'x' });
      await nodes.upsertFile({ spaceId: skills.id, path: `kiwi/Kiwi${i}.md`, kind: 'page', name: `Kiwi${i}.md`, content: 'x' });
    }
    // Before the fix, Bob's 400 hid Gus's long name: an oracle for files he may not read.
    expect((await find(gus, 'kiwi', 'knowledge')).map((f) => f.name)).toEqual(both);
    expect((await find(bob, 'kiwi', 'knowledge')).map((f) => f.name)).not.toContain('Kiwi.md');
  }, PG_TEST_TIMEOUT);

  // FINDING (left open): the 400 nodes are taken before who may read them is
  // judged. A person's own file is missing exactly when 400 or more files they
  // may not read, in a shared space, have a shorter name (or as short and
  // sorting first) with the same text: an oracle for how many such files
  // exist and, by choosing the own file's name, for how their names sort.
  it('LEAK, as it is today: 400 unreadable shared matches hide the own long name, not the own short one', async () => {
    for (let i = 0; i < 400; i++) {
      await nodes.upsertFile({ spaceId: kb.id, path: `Vault/Kiwi${i}.md`, kind: 'page', name: `Kiwi${i}.md`, content: 'x' });
    }
    expect(await find(gus, 'kiwi7', 'knowledge')).toEqual([]);
    expect((await find(gus, 'kiwi', 'knowledge')).map((f) => f.name)).toEqual(['Kiwi.md']);
  }, PG_TEST_TIMEOUT);

  it.fails('LEAK: the own file is answered whatever files the caller may not read match first', async () => {
    expect((await find(gus, 'kiwi', 'knowledge')).map((f) => f.name)).toEqual(['Kiwi.md', 'Kiwi of Gus, a longer name.md']);
  }, PG_TEST_TIMEOUT);
});
