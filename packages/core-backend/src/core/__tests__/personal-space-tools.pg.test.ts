import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * The file tools over a personal space, through the whole server, where
 * `registerWorkspaceTools` is given the spaces and the space files. A path
 * into the space is answered from its nodes: at once, whatever branch is
 * named. To anyone but its owner, Admin included, every path into it answers
 * as a path to nothing does.
 */
describe.skipIf(!PG_ADMIN_URL)('the file tools over a personal space', () => {
  let p: PersonalPlatform;
  let fay: Person;
  let bob: Person;
  /** Fay's space, as the tools address it. */
  let top: string;
  let spaceId: string;
  let spaceName: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    fay = await p.person('fay@example.com', 'Fay Files');
    bob = await p.person('bob@example.com', 'Bob Other');
    const made = await fay.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(made.status).toBe(200);
    ({ id: spaceId, name: spaceName } = made.body.space as { id: string; name: string });
    top = `${KB}/${spaceName}`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const write = (path: string, content: string, mode = 'overwrite') => fay.tool('write_file', { branch: 'main', path: `${top}/${path}`, content, mode });
  const nodeAt = (path: string) => p.core.spaces.files.at(spaceId, path);

  it('write_file makes a file at once, on any branch named, and keeps its mode', async () => {
    const made = ok(await fay.tool('write_file', { branch: 'main', path: `${top}/w/one.md`, content: '# One\n', mode: 'create' }));
    expect(made).toMatchObject({ path: `${top}/w/one.md`, outcome: 'created' });
    expect(String(made.note)).toContain('no drafts');
    expect((await nodeAt('w/one.md'))!.content).toBe('# One\n');

    // A draft named changes nothing: it applies at once.
    const replaced = ok(await fay.tool('write_file', { branch: 'fay/some-draft', path: `${top}/w/one.md`, content: '# One again\n', mode: 'overwrite' }));
    expect(replaced).toMatchObject({ outcome: 'replaced' });
    expect((await nodeAt('w/one.md'))!.content).toBe('# One again\n');

    // `create` over a file that is there is refused, and the text stays.
    const refused = await write('w/one.md', 'other', 'create');
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect((await nodeAt('w/one.md'))!.content).toBe('# One again\n');

    // The earlier text is a version.
    const node = (await nodeAt('w/one.md'))!;
    expect((await p.core.spaces.versions.list(node.id)).length).toBe(1);
  }, PG_TEST_TIMEOUT);

  it('read_file, list_files, file_stat and grep read it', async () => {
    ok(await write('r/page.md', 'alpha\nbeta needle\ngamma\n'));
    ok(await write('r/sub/deep.md', 'needle down here\n'));

    const read = ok(await fay.tool('read_file', { branch: 'main', path: `${top}/r/page.md` }));
    expect(read).toMatchObject({ path: `${top}/r/page.md`, content: 'alpha\nbeta needle\ngamma\n' });

    const listing = ok(await fay.tool('list_files', { branch: 'main', path: `${top}/r` }));
    expect((listing.entries as Array<{ name: string; type: string }>).map((e) => [e.name, e.type])).toEqual([
      ['page.md', 'file'],
      ['sub', 'directory'],
    ]);
    const topListing = ok(await fay.tool('list_files', { branch: 'main', path: top }));
    expect((topListing.entries as Array<{ name: string }>).map((e) => e.name)).toContain('r');

    expect(ok(await fay.tool('file_stat', { branch: 'main', path: `${top}/r/page.md` }))).toMatchObject({ name: 'page.md', type: 'file', contentMode: 'text' });
    expect(ok(await fay.tool('file_stat', { branch: 'main', path: `${top}/r/sub` }))).toMatchObject({ name: 'sub', type: 'directory' });
    expect(ok(await fay.tool('file_stat', { branch: 'main', path: top }))).toMatchObject({ name: spaceName, type: 'directory', movable: false, deletable: false });

    const found = ok(await fay.tool('grep', { branch: 'main', path: `${top}/r`, pattern: 'needle' }));
    expect(found.matches).toEqual([
      { path: `${top}/r/page.md`, line: 2, text: 'beta needle' },
      { path: `${top}/r/sub/deep.md`, line: 1, text: 'needle down here' },
    ]);
  }, PG_TEST_TIMEOUT);

  it('edit_file changes the text in place', async () => {
    ok(await write('e/edit.md', 'one two two\n'));
    expect(ok(await fay.tool('edit_file', { branch: 'main', path: `${top}/e/edit.md`, old_string: 'one', new_string: 'ONE' }))).toMatchObject({ replaced: 1 });
    // Not unique: refused unless replace_all.
    expect((await fay.tool('edit_file', { branch: 'main', path: `${top}/e/edit.md`, old_string: 'two', new_string: '2' })).status).toBe(400);
    expect(ok(await fay.tool('edit_file', { branch: 'main', path: `${top}/e/edit.md`, old_string: 'two', new_string: '2', replace_all: true }))).toMatchObject({ replaced: 2 });
    expect((await nodeAt('e/edit.md'))!.content).toBe('ONE 2 2\n');
  }, PG_TEST_TIMEOUT);

  it('mkdir, move_file, delete_file and delete_folder change it', async () => {
    ok(await fay.tool('mkdir', { branch: 'main', path: `${top}/m/empty` }));
    expect((await nodeAt('m/empty'))!.kind).toBe('folder');

    ok(await write('m/a.md', 'a'));
    const before = (await nodeAt('m/a.md'))!;
    const dry = ok(await fay.tool('move_file', { branch: 'main', src: `${top}/m/a.md`, dest: `${top}/m/b.md`, dryRun: true }));
    expect(dry).toMatchObject({ dryRun: true, kind: 'file' });
    expect(await nodeAt('m/a.md')).not.toBeNull();
    expect(ok(await fay.tool('move_file', { branch: 'main', src: `${top}/m/a.md`, dest: `${top}/m/b.md` }))).toMatchObject({ moved: true });
    expect(await nodeAt('m/a.md')).toBeNull();
    expect((await nodeAt('m/b.md'))!.id).toBe(before.id);

    expect(ok(await fay.tool('delete_file', { branch: 'main', path: `${top}/m/b.md` }))).toMatchObject({ deleted: true });
    expect(await nodeAt('m/b.md')).toBeNull();

    ok(await write('d/x.md', 'x'));
    ok(await write('d/in/y.md', 'y'));
    const preview = ok(await fay.tool('delete_folder', { branch: 'main', path: `${top}/d`, dryRun: true }));
    expect(preview).toMatchObject({ dryRun: true, descendants: 2, files: [`${top}/d/in/y.md`, `${top}/d/x.md`] });
    const unconfirmed = ok(await fay.tool('delete_folder', { branch: 'main', path: `${top}/d` }));
    expect(unconfirmed).toMatchObject({ confirmationRequired: true });
    expect(await nodeAt('d/x.md')).not.toBeNull();
    expect(ok(await fay.tool('delete_folder', { branch: 'main', path: `${top}/d`, confirm: true }))).toMatchObject({ deleted: true, descendants: 2 });
    for (const path of ['d', 'd/x.md', 'd/in', 'd/in/y.md']) expect(await nodeAt(path), path).toBeNull();
  }, PG_TEST_TIMEOUT);

  it('refuses a move out of the space', async () => {
    ok(await write('stay.md', 's'));
    const refused = await fay.tool('move_file', { branch: 'main', src: `${top}/stay.md`, dest: `${KB}/KnowledgeBase/stay.md` });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'cross_space_move' });
    expect(await nodeAt('stay.md')).not.toBeNull();
  }, PG_TEST_TIMEOUT);

  it('refuses any other file tool with code database_space', async () => {
    ok(await write('other.md', 'o'));
    const copy = await fay.tool('copy_file', { branch: 'main', src: `${top}/other.md`, dest: `${top}/copy.md` });
    expect(copy.status).toBe(400);
    expect(copy.body).toMatchObject({ code: 'database_space', path: `${top}/other.md` });
    const many = await fay.tool('write_files', { branch: 'main', files: [{ path: `${top}/many.md`, content: 'm' }], mode: 'overwrite' });
    expect(many.status).toBe(400);
    expect(many.body).toMatchObject({ code: 'database_space' });
    expect(await nodeAt('copy.md')).toBeNull();
    expect(await nodeAt('many.md')).toBeNull();
  }, PG_TEST_TIMEOUT);

  it("shows the owner their own spaces at the root, and nobody else's", async () => {
    const names = async (who: Person) =>
      (ok(await who.tool('list_files', { branch: 'main', path: KB })).entries as Array<{ name: string }>).map((e) => e.name);
    const bobsSpace = (await bob.call('POST', '/spaces/personal', { app: 'knowledge' })).body.space as { name: string };
    const fays = await names(fay);
    expect(fays).toContain(spaceName);
    expect(fays).not.toContain(bobsSpace.name);
    const bobs = await names(bob);
    expect(bobs).toContain(bobsSpace.name);
    expect(bobs).not.toContain(spaceName);
    expect(await names(p.admin)).not.toContain(spaceName);
    expect(await names(p.admin)).not.toContain(bobsSpace.name);
  }, PG_TEST_TIMEOUT);

  describe('to anyone but the owner, Admin included', () => {
    /** The answer with the path asked for put back as `<path>`, so two answers compare. */
    const shape = (res: Answer, path: string) => ({ status: res.status, body: JSON.parse(JSON.stringify(res.body).split(path).join('<path>')) });

    const calls: Array<[string, (path: string) => Record<string, unknown>]> = [
      ['read_file', (path) => ({ path })],
      ['list_files', (path) => ({ path })],
      ['file_stat', (path) => ({ path })],
      ['grep', (path) => ({ path, pattern: 'secret' })],
      ['write_file', (path) => ({ path, content: 'taken over', mode: 'overwrite' })],
      ['edit_file', (path) => ({ path, old_string: 'secret', new_string: 'gone' })],
      ['mkdir', (path) => ({ path })],
      ['move_file', (path) => ({ src: path, dest: `${path}-moved` })],
      ['delete_file', (path) => ({ path })],
      ['delete_folder', (path) => ({ path, confirm: true })],
    ];

    /** The tool's call at the hidden place, and at a missing place in the first space. */
    const places = (tool: string) => {
      const folder = tool === 'list_files' || tool === 'delete_folder';
      return {
        at: folder ? `${top}/private` : tool === 'mkdir' ? `${top}/private/new-folder` : `${top}/private/secret.md`,
        nowhere: folder ? `${KB}/KnowledgeBase/no-such-folder` : `${KB}/KnowledgeBase/no-such-file.md`,
      };
    };

    /** The one answer for a path with nothing at it. */
    const NOT_FOUND = {
      status: 404,
      body: { error: 'There is no file or directory at "<path>" in this workspace. Check the path with list_files.', kind: 'not_found', path: '<path>' },
    };

    it.each(['bob', 'admin'])('answers %s on every tool with the not-found of a path with nothing at it, and changes nothing', async (who) => {
      ok(await write('private/secret.md', 'the secret\n'));
      const caller = who === 'admin' ? p.admin : bob;
      for (const [tool, args] of calls) {
        const { at } = places(tool);
        const there = await caller.tool(tool, { branch: 'main', ...args(at) });
        expect(shape(there, at), tool).toEqual(NOT_FOUND);
      }
      expect((await nodeAt('private/secret.md'))!.content).toBe('the secret\n');
      expect(await nodeAt('private/new-folder')).toBeNull();
      expect(await nodeAt('private/secret.md-moved')).toBeNull();
    }, PG_TEST_TIMEOUT);

    const sameAsMissing = async (tool: string) => {
      ok(await write('private/secret.md', 'the secret\n'));
      const args = calls.find(([name]) => name === tool)![1];
      const { at, nowhere } = places(tool);
      const there = await p.admin.tool(tool, { branch: 'main', ...args(at) });
      const absent = await p.admin.tool(tool, { branch: 'main', ...args(nowhere) });
      expect(shape(there, at)).toEqual(shape(absent, nowhere));
    };

    it.each(['read_file', 'file_stat', 'edit_file'])(
      '%s answers a hidden place exactly as a missing place, for an Admin who may read the first space',
      sameAsMissing,
      PG_TEST_TIMEOUT,
    );

    // Production fault: a path into somebody else's personal space answers
    // these tools with the plain not-found sentence, but a missing place in a
    // repository answers them otherwise: list_files, grep, move_file and
    // delete_file start with "Nothing to list:", "Nothing to search:",
    // "Nothing to move:" and "Nothing to delete:", and delete_folder says
    // only '"<path>" does not exist.' with no kind. So the answer tells a
    // caller a personal space is there. It should be the same as for a missing place.
    it.fails.each(['list_files', 'grep', 'delete_folder', 'move_file', 'delete_file'])(
      '%s answers a hidden place exactly as a missing place, for an Admin who may read the first space',
      sameAsMissing,
      PG_TEST_TIMEOUT,
    );
  });
});
