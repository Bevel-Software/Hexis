import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, MAKER_EMAIL, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * What a space kept in the database answers where a space in a repository
 * answers from git: the history of a file, and its deleted files. And the
 * `my_knowledge_folder` tool. Through the whole server.
 */
describe.skipIf(!PG_ADMIN_URL)('the history and the deleted files of a personal space', () => {
  let p: PersonalPlatform;
  let gus: Person;
  let bob: Person;
  let maker: Person;
  let id: string;
  let ws: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    gus = await p.person('gus@example.com', 'Gus Routes');
    bob = await p.person('bob@example.com', 'Bob Other');
    maker = await p.person(MAKER_EMAIL, 'Mia Maker');
    const made = ok(await gus.call('POST', '/spaces/personal', { app: 'knowledge' })).space as { id: string; defaultBranch: string };
    id = made.id;
    ws = `/workspace/${encodeURIComponent(made.defaultBranch)}`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer, status = 200): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body;
  };
  const q = (path: string) => `path=${encodeURIComponent(`${KB}/${path}`)}`;
  const put = async (who: Person, path: string, content: string) => ok(await who.call('PUT', `${ws}/file?${q(path)}`, { content }));
  const share = async (path: string, verb: string) =>
    ok(await gus.call('POST', `${ws}/access/grant`, { path: `${KB}/${path}`, kind: 'folder', verb, principal: { kind: 'user', email: bob.email, displayName: 'Bob Other' } }));

  it('lists the saves of a file with who made them, and what each changed', async () => {
    await put(gus, 'team/a.md', 'first\n');
    await share('team', 'write');
    await put(bob, 'team/a.md', '---\nid: a\n---\nsecond\n');

    const changes = ok(await gus.call('GET', `${ws}/workflow/changes?${q('team/a.md')}`)).changes as Array<{ sha: string; authorName: string; authorEmail: string }>;
    expect(changes.map((c) => [c.authorName, c.authorEmail])).toEqual([['Bob Other', bob.email], ['Gus Routes', gus.email]]);
    const at = async (n: number) => ok(await gus.call('GET', `${ws}/workflow/file-at-change?${q('team/a.md')}&sha=${changes[n]!.sha}`));
    expect(await at(0)).toEqual({ baseline: '---\nid: a\n---\nfirst\n', current: '---\nid: a\n---\nsecond\n' });
    expect(await at(1)).toEqual({ baseline: null, current: '---\nid: a\n---\nfirst\n' });

    expect((await gus.call('GET', `${ws}/workflow/file-at-change?${q('team/a.md')}&sha=${'9'.repeat(40)}`)).status).toBe(404);
    // Read by who may read the file.
    expect((await maker.call('GET', `${ws}/workflow/changes?${q('team/a.md')}`)).status).toBe(403);
  }, PG_TEST_TIMEOUT);

  it('answers the deleted files to who may write where they were, and they bring them back', async () => {
    await put(gus, 'team/gone.md', 'bring me back\n');
    await put(gus, 'private.md', 'his alone\n');
    for (const path of ['team/gone.md', 'private.md']) ok(await gus.call('DELETE', `${ws}/file?${q(path)}`));

    type Removed = Array<{ id: string; path: string }>;
    const removed = async (who: Person) => ok(await who.call('GET', `/spaces/${id}/removed`)).removed as Removed;
    const his = await removed(gus);
    expect(his.map((file) => file.path).sort()).toEqual(['private.md', 'team/gone.md']);
    expect((await removed(bob)).map((file) => file.path)).toEqual(['team/gone.md']);

    const restore = (who: Person, path: string) => who.call('POST', `/spaces/${id}/removed/${his.find((file) => file.path === path)!.id}/restore`);
    expect((await restore(bob, 'private.md')).status).toBe(404);
    expect(ok(await restore(bob, 'team/gone.md'))).toEqual({ path: 'team/gone.md' });
    expect(String(ok(await gus.call('GET', `${ws}/file?${q('team/gone.md')}`)).content)).toContain('bring me back');

    for (const other of [maker, p.admin]) {
      expect((await other.call('GET', `/spaces/${id}/removed`)).body).toEqual({ error: 'There is no such space.', kind: 'space-not-found' });
      expect((await restore(other, 'private.md')).status).toBe(404);
    }
  }, PG_TEST_TIMEOUT);

  it('a space in a repository has no deleted files here, even for an Admin: they are in its history', async () => {
    const first = (ok(await p.admin.call('GET', '/spaces')).spaces as Array<{ id: string; name: string }>).find((s) => s.name === 'KnowledgeBase')!;
    expect((await p.admin.call('GET', `/spaces/${first.id}/removed`)).body).toMatchObject({ kind: 'space-not-found' });
  }, PG_TEST_TIMEOUT);

  describe('my_knowledge_folder', () => {
    // The tool is hosted at POST /api/knowledge/personal-space, called with the connection key.
    it('makes the personal Knowledge space on the first call and answers the same one after', async () => {
      const hana = await p.person('hana@example.com', 'Hana First');
      const first = await hana.toolAt('/knowledge/personal-space', {});
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      // The path is the space's stored name, which holds nothing of its owner's name.
      expect(first.body).toEqual({ path: expect.stringMatching(/^Personal Knowledge [0-9a-f]{6}$/), created: true });
      const again = await hana.toolAt('/knowledge/personal-space', {});
      expect(again.body).toEqual({ path: first.body.path, created: false });
      const listed = ((await hana.call('GET', '/spaces?app=knowledge')).body.spaces as Array<{ name: string; label: string; kind: string }>).filter((s) => s.kind === 'personal');
      expect(listed.map((s) => [s.name, s.label])).toEqual([[first.body.path, "Hana First's Knowledge"]]);
      // The answer is where the file tools address it.
      const written = await hana.tool('write_file', { branch: 'main', path: `${KB}/${first.body.path}/private.md`, content: 'mine', mode: 'create' });
      expect(written.status, JSON.stringify(written.body)).toBe(200);
    }, PG_TEST_TIMEOUT);

    it('answers the space the app already made', async () => {
      const ivo = await p.person('ivo@example.com', 'Ivo Before');
      const made = await ivo.call('POST', '/spaces/personal', { app: 'knowledge' });
      const res = await ivo.toolAt('/knowledge/personal-space', {});
      expect(res.body).toEqual({ path: (made.body.space as { name: string }).name, created: false });
    }, PG_TEST_TIMEOUT);
  });
});
