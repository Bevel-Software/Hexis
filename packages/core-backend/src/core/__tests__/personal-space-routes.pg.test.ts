import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { MAKER_EMAIL, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * The files of a personal space over HTTP, for the app, and the
 * `my_knowledge_folder` tool, through the whole server. The routes are the
 * owner's alone: to anyone else, and for a space that has a repository, they
 * answer 404 `space-not-found`.
 */
describe.skipIf(!PG_ADMIN_URL)('the files of a personal space over HTTP', () => {
  let p: PersonalPlatform;
  let gus: Person;
  let bob: Person;
  let maker: Person;
  let base: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    gus = await p.person('gus@example.com', 'Gus Routes');
    bob = await p.person('bob@example.com', 'Bob Other');
    maker = await p.person(MAKER_EMAIL, 'Mia Maker');
    const made = await gus.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(made.status).toBe(200);
    base = `/spaces/${(made.body.space as { id: string }).id}`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer, status = 200): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body;
  };
  const q = (path: string) => `path=${encodeURIComponent(path)}`;

  // Since f47a75533 a Markdown file is saved with its id (`withItsId`), in a personal space too.
  it('saves, lists and reads a file, and keeps the earlier text as a version', async () => {
    expect(ok(await gus.call('PUT', `${base}/file`, { path: 'notes/a.md', content: 'first' }))).toEqual({ created: true, changed: true });
    const top = ok(await gus.call('GET', `${base}/files`));
    expect(top).toMatchObject({ path: '', entries: [{ name: 'notes', path: 'notes', type: 'directory', size: null }] });
    const inside = ok(await gus.call('GET', `${base}/files?${q('notes')}`));
    expect(inside.entries).toEqual([expect.objectContaining({ name: 'a.md', path: 'notes/a.md', type: 'file', size: 19 })]);
    const read = ok(await gus.call('GET', `${base}/file?${q('notes/a.md')}`));
    expect(read).toMatchObject({ path: 'notes/a.md', content: '---\nid: a\n---\nfirst' });

    expect(ok(await gus.call('PUT', `${base}/file`, { path: 'notes/a.md', content: 'second' }))).toEqual({ created: false, changed: true });
    const versions = ok(await gus.call('GET', `${base}/versions?${q('notes/a.md')}`));
    const list = versions.versions as Array<{ version: number }>;
    expect(list).toHaveLength(1);
    expect(versions.current).toBeGreaterThan(list[0]!.version);
    const old = ok(await gus.call('GET', `${base}/versions/${list[0]!.version}?${q('notes/a.md')}`));
    expect(old).toMatchObject({ path: 'notes/a.md', version: list[0]!.version, content: '---\nid: a\n---\nfirst' });
    expect((await gus.call('GET', `${base}/versions/999?${q('notes/a.md')}`)).body).toMatchObject({ kind: 'space-version-not-found' });
  }, PG_TEST_TIMEOUT);

  it('makes a folder, moves into it, and removes a folder with what is in it', async () => {
    ok(await gus.call('PUT', `${base}/file`, { path: 'm/one.md', content: '1' }));
    expect(ok(await gus.call('POST', `${base}/folder`, { path: 'archive' }), 201)).toEqual({ path: 'archive' });
    expect(ok(await gus.call('POST', `${base}/move`, { from: 'm/one.md', to: 'archive/one.md' }))).toEqual({ from: 'm/one.md', to: 'archive/one.md' });
    expect(ok(await gus.call('GET', `${base}/file?${q('archive/one.md')}`))).toMatchObject({ content: '---\nid: one\n---\n1' });
    expect((await gus.call('GET', `${base}/file?${q('m/one.md')}`)).status).toBe(404);
    expect(ok(await gus.call('DELETE', `${base}/file?${q('archive')}`))).toEqual({ path: 'archive', removed: 1 });
    expect((await gus.call('GET', `${base}/files?${q('archive')}`)).body).toMatchObject({ kind: 'space-folder-not-found' });
  }, PG_TEST_TIMEOUT);

  it('passes the storage refusals through with their status', async () => {
    ok(await gus.call('PUT', `${base}/file`, { path: 'r/a.md', content: 'a' }));
    ok(await gus.call('PUT', `${base}/file`, { path: 'r/b.md', content: 'b' }));
    const taken = await gus.call('POST', `${base}/move`, { from: 'r/a.md', to: 'r/b.md' });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ kind: 'space-path-taken' });
    const nul = await gus.call('PUT', `${base}/file`, { path: 'r/nul.md', content: 'a\u0000b' });
    expect(nul.status).toBe(400);
    expect(nul.body).toMatchObject({ kind: 'space-file-not-text' });
    expect((await gus.call('DELETE', `${base}/file?${q('r/none.md')}`)).body).toMatchObject({ kind: 'space-file-not-found' });
  }, PG_TEST_TIMEOUT);

  it('answers bad input with 400', async () => {
    const bad = async (method: string, url: string, body?: unknown) => {
      const res = await gus.call(method, url, body);
      expect(res.status, `${method} ${url} ${JSON.stringify(body)}: ${JSON.stringify(res.body)}`).toBe(400);
    };
    await bad('PUT', `${base}/file`, { path: 'x.md' });
    await bad('PUT', `${base}/file`, { path: 'x.md', content: 3 });
    await bad('PUT', `${base}/file`, { content: 'x' });
    await bad('PUT', `${base}/file`, { path: '/', content: 'x' });
    await bad('GET', `${base}/file`);
    await bad('POST', `${base}/folder`, {});
    await bad('POST', `${base}/move`, { from: 'a.md' });
    await bad('POST', `${base}/move`, { to: 'a.md' });
    await bad('DELETE', `${base}/file`);
    await bad('GET', `${base}/versions`);
    await bad('PUT', `${base}/file`, { path: '../escape.md', content: 'x' });
  }, PG_TEST_TIMEOUT);

  describe('to anyone else, and for a space with a repository', () => {
    const routes = (at: string): Array<[string, string, unknown?]> => [
      ['GET', `${at}/files`],
      ['GET', `${at}/file?path=secret.md`],
      ['PUT', `${at}/file`, { path: 'secret.md', content: 'taken over' }],
      ['POST', `${at}/folder`, { path: 'theirs' }],
      ['POST', `${at}/move`, { from: 'secret.md', to: 'moved.md' }],
      ['DELETE', `${at}/file?path=secret.md`],
      ['GET', `${at}/versions?path=secret.md`],
      ['GET', `${at}/versions/1?path=secret.md`],
    ];

    it('answers 404 space-not-found to another person, an Admin and a holder of Create Spaces, and changes nothing', async () => {
      ok(await gus.call('PUT', `${base}/file`, { path: 'secret.md', content: 'the secret' }));
      for (const other of [bob, p.admin, maker]) {
        for (const [method, url, body] of routes(base)) {
          const res = await other.call(method, url, body);
          expect(res.status, `${other.email} ${method} ${url}`).toBe(404);
          expect(res.body).toEqual({ error: 'There is no such space.', kind: 'space-not-found' });
        }
      }
      expect(ok(await gus.call('GET', `${base}/file?path=secret.md`))).toMatchObject({ content: '---\nid: secret\n---\nthe secret' });
      expect((await gus.call('GET', `${base}/file?path=moved.md`)).status).toBe(404);
      expect((await gus.call('GET', `${base}/files?path=theirs`)).status).toBe(404);
    }, PG_TEST_TIMEOUT);

    it('answers 404 space-not-found for a space that has a repository, even to an Admin', async () => {
      const first = ((await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string }>).find((s) => s.name === 'KnowledgeBase')!;
      for (const [method, url, body] of routes(`/spaces/${first.id}`)) {
        const res = await p.admin.call(method, url, body);
        expect(res.status, `${method} ${url}`).toBe(404);
        expect(res.body).toMatchObject({ kind: 'space-not-found' });
      }
    }, PG_TEST_TIMEOUT);

    it('answers 404 space-not-found for a space that does not exist', async () => {
      const res = await gus.call('GET', '/spaces/00000000-0000-0000-0000-000000000000/files');
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ kind: 'space-not-found' });
    }, PG_TEST_TIMEOUT);
  });

  describe('my_knowledge_folder', () => {
    // The tool is hosted at POST /api/knowledge/personal-space, called with the connection key.
    it('makes the personal Knowledge space on the first call and answers the same one after', async () => {
      const hana = await p.person('hana@example.com', 'Hana First');
      const first = await hana.toolAt('/knowledge/personal-space', {});
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toEqual({ path: "Hana First's Knowledge", created: true });
      const again = await hana.toolAt('/knowledge/personal-space', {});
      expect(again.body).toEqual({ path: "Hana First's Knowledge", created: false });
      const listed = ((await hana.call('GET', '/spaces?app=knowledge')).body.spaces as Array<{ name: string; kind: string }>).filter((s) => s.kind === 'personal');
      expect(listed.map((s) => s.name)).toEqual(["Hana First's Knowledge"]);
      // The answer is where the file tools address it.
      const written = await hana.tool('write_file', { branch: 'main', path: `knowledge-base/${first.body.path}/private.md`, content: 'mine', mode: 'create' });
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
