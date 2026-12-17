import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { SPACE_FILE_MAX_BYTES, SpaceFiles } from '../index.js';

/**
 * The files of a space kept in the database, over the real node stores.
 * Each test works in a space of its own. Runs where `TEST_DATABASE_URL`
 * names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('SpaceFiles', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let files: SpaceFiles;
  let spaceStore: DbSpaceStore;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('space_files'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    spaceStore = new DbSpaceStore(db, nodes);
    files = new SpaceFiles({ nodes, versions, transact: (fn) => db.transaction((tx) => fn(tx)) });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  /** A new space with no repository: its id. */
  const newSpace = async (): Promise<string> =>
    (await spaceStore.create({ app: 'knowledge', name: `Space ${randomBytes(4).toString('hex')}` })).id;

  /** The refusal `run` ends with, or a failure when it ends without one. */
  const refusal = async (run: Promise<unknown>): Promise<{ status: number; kind: unknown; message: string }> => {
    try {
      await run;
    } catch (err) {
      const e = err as { status: number; payload?: { kind?: unknown }; message: string };
      return { status: e.status, kind: e.payload?.kind, message: e.message };
    }
    throw new Error('expected a refusal');
  };
  /**
   * A Markdown file's text without the id the platform adds on its first save
   * (D87, d9817426e). Ids are unique across spaces, so the id itself may be numbered.
   */
  const body = (text: string | null | undefined): string => (text ?? '').replace(/^---\nid: [^\n]+\n---\n/, '');

  it('makes the folder nodes above a file it writes', async () => {
    const space = await newSpace();
    expect(await files.write(space, 'a/b/c.md', '# C\n', null)).toEqual({ created: true, changed: true });
    expect(await files.at(space, 'a')).toMatchObject({ kind: 'folder', name: 'a', path: 'a' });
    expect(await files.at(space, 'a/b')).toMatchObject({ kind: 'folder', name: 'b', path: 'a/b' });
    const c = (await files.at(space, 'a/b/c.md'))!;
    expect(c).toMatchObject({ kind: 'page', name: 'c.md', sizeBytes: Buffer.byteLength(c.content ?? '', 'utf-8') });
    expect(body(c.content)).toBe('# C\n');
    expect((await files.list(space, '')).map((n) => n.path)).toEqual(['a']);
    expect((await files.list(space, 'a')).map((n) => n.path)).toEqual(['a/b']);
  });

  it('keeps the earlier text as a version when the text changes, and nothing when it is the same', async () => {
    const space = await newSpace();
    await files.write(space, 'note.md', 'one', null);
    const node = (await files.at(space, 'note.md'))!;
    expect(await files.write(space, 'note.md', 'two', null)).toEqual({ created: false, changed: true });
    const kept = await versions.list(node.id);
    expect(kept).toHaveLength(1);
    const one = (await versions.get(node.id, kept[0]!.version))!;
    expect(one).toMatchObject({ deleted: false });
    expect(body(one.content)).toBe('one');

    expect(await files.write(space, 'note.md', 'two', null)).toEqual({ created: false, changed: false });
    expect(await versions.list(node.id)).toHaveLength(1);
    expect(body((await files.at(space, 'note.md'))!.content)).toBe('two');
  });

  it('refuses to write over a folder, and under a file', async () => {
    const space = await newSpace();
    await files.makeFolder(space, 'docs', null);
    await files.write(space, 'plain.md', 'x', null);
    expect(await refusal(files.write(space, 'docs', 'x', null))).toMatchObject({ status: 409, kind: 'space-path-is-folder' });
    expect(await refusal(files.write(space, 'plain.md/inner.md', 'x', null))).toMatchObject({ status: 409, kind: 'space-path-is-file' });
    expect(await files.at(space, 'plain.md/inner.md')).toBeNull();
    expect((await files.at(space, 'docs'))!.kind).toBe('folder');
  });

  it('refuses text over 4 MiB and text with a NUL, and keeps nothing of either', async () => {
    const space = await newSpace();
    const big = 'a'.repeat(SPACE_FILE_MAX_BYTES + 1);
    expect(await refusal(files.write(space, 'big.md', big, null))).toMatchObject({ status: 413, kind: 'space-file-too-large' });
    expect(await refusal(files.write(space, 'nul.md', 'a\0b', null))).toMatchObject({ status: 400, kind: 'space-file-not-text' });
    expect(await files.list(space, '')).toEqual([]);
    // Exactly 4 MiB is still text it keeps (a file that is no page: nothing is added to it).
    expect(await files.write(space, 'edge.txt', 'a'.repeat(SPACE_FILE_MAX_BYTES), null)).toMatchObject({ created: true });
  });

  // The limit is judged on the text the caller sent, before the id is added (bdcbc38d1).
  it('keeps a page of exactly 4 MiB as sent, though the id it adds makes it longer; one byte more is refused', async () => {
    const space = await newSpace();
    expect(await files.write(space, 'edge.md', 'a'.repeat(SPACE_FILE_MAX_BYTES), null)).toMatchObject({ created: true });
    const edge = (await files.at(space, 'edge.md'))!;
    expect(Buffer.byteLength(edge.content ?? '', 'utf-8')).toBeGreaterThan(SPACE_FILE_MAX_BYTES);
    expect(body(edge.content)).toBe('a'.repeat(SPACE_FILE_MAX_BYTES));
    expect(await refusal(files.write(space, 'over.md', 'a'.repeat(SPACE_FILE_MAX_BYTES + 1), null))).toMatchObject({ status: 413, kind: 'space-file-too-large' });
    expect(await files.at(space, 'over.md')).toBeNull();
  });

  it('keeps a last version marked deleted when it removes a file', async () => {
    const space = await newSpace();
    await files.write(space, 'gone.md', 'last words', null);
    const node = (await files.at(space, 'gone.md'))!;
    expect(await files.remove(space, 'gone.md')).toBe(1);
    expect(await files.at(space, 'gone.md')).toBeNull();
    const kept = await versions.list(node.id);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ deleted: true });
    const last = (await versions.get(node.id, kept[0]!.version))!;
    expect(last).toMatchObject({ deleted: true });
    expect(body(last.content)).toBe('last words');
    // Nothing at a path removes nothing.
    expect(await files.remove(space, 'gone.md')).toBe(0);
  });

  it('takes everything in a folder when it removes the folder', async () => {
    const space = await newSpace();
    await files.write(space, 'box/one.md', '1', null);
    await files.write(space, 'box/inner/two.md', '2', null);
    await files.write(space, 'keep.md', 'k', null);
    const two = (await files.at(space, 'box/inner/two.md'))!;
    expect(await files.remove(space, 'box')).toBe(2);
    for (const path of ['box', 'box/one.md', 'box/inner', 'box/inner/two.md']) expect(await files.at(space, path), path).toBeNull();
    expect((await files.list(space, '')).map((n) => n.path)).toEqual(['keep.md']);
    expect((await versions.list(two.id))[0]).toMatchObject({ deleted: true });
  });

  it('keeps the node id through a move, and makes the folders the destination needs', async () => {
    const space = await newSpace();
    await files.write(space, 'from.md', 'text', null);
    const before = (await files.at(space, 'from.md'))!;
    await files.move(space, 'from.md', 'deep/to.md', null);
    expect(await files.at(space, 'from.md')).toBeNull();
    const after = (await files.at(space, 'deep/to.md'))!;
    expect(after.id).toBe(before.id);
    expect(after).toMatchObject({ name: 'to.md' });
    expect(body(after.content)).toBe('text');
    expect((await files.at(space, 'deep'))!.kind).toBe('folder');
  });

  it('moves a folder with what is in it, under the same nodes', async () => {
    const space = await newSpace();
    await files.write(space, 'old/a.md', 'a', null);
    const folder = (await files.at(space, 'old'))!;
    const file = (await files.at(space, 'old/a.md'))!;
    await files.move(space, 'old', 'new', null);
    expect(await files.at(space, 'old')).toBeNull();
    expect(await files.at(space, 'new')).toMatchObject({ id: folder.id, name: 'new', kind: 'folder' });
    const moved = (await files.at(space, 'new/a.md'))!;
    expect(moved).toMatchObject({ id: file.id });
    expect(body(moved.content)).toBe('a');
  });

  it('refuses a move to a place that is taken, a move into itself, and a move of nothing', async () => {
    const space = await newSpace();
    await files.write(space, 'a.md', 'a', null);
    await files.write(space, 'b.md', 'b', null);
    await files.makeFolder(space, 'dir', null);
    expect(await refusal(files.move(space, 'a.md', 'b.md', null))).toMatchObject({ status: 409, kind: 'space-path-taken' });
    expect(await refusal(files.move(space, 'dir', 'dir/sub', null))).toMatchObject({ status: 400, kind: 'space-move-into-itself' });
    expect(await refusal(files.move(space, 'dir', 'dir', null))).toMatchObject({ status: 400, kind: 'space-move-into-itself' });
    expect(await refusal(files.move(space, 'none.md', 'x.md', null))).toMatchObject({ status: 404, kind: 'space-path-missing' });
    expect(body((await files.at(space, 'a.md'))!.content)).toBe('a');
    expect(body((await files.at(space, 'b.md'))!.content)).toBe('b');
  });

  it('reads the kind again from the new name: a.md to a.txt is no longer a page', async () => {
    const space = await newSpace();
    await files.write(space, 'a.md', '# A\n', null);
    expect((await files.at(space, 'a.md'))!.kind).toBe('page');
    await files.move(space, 'a.md', 'a.txt', null);
    const txt = (await files.at(space, 'a.txt'))!;
    expect(txt).toMatchObject({ kind: 'file', name: 'a.txt' });
    expect(body(txt.content)).toBe('# A\n');
  });

  it("makes a Markdown file's id its public id, and gives a file whose id another node has the next free number", async () => {
    const id = `mine-${randomBytes(4).toString('hex')}`;
    const space = await newSpace();
    await files.write(space, 'first.md', `---\nid: ${id}\n---\n# First\n`, null);
    expect((await files.at(space, 'first.md'))!.publicId).toBe(id);

    const other = await newSpace();
    expect(await files.write(other, 'second.md', `---\nid: ${id}\n---\n# Second\n`, null)).toMatchObject({ created: true });
    const second = (await files.at(other, 'second.md'))!;
    expect(second.publicId).toBe(`${id}2`);
    expect(second.content).toContain(`id: ${id}2\n`);
    expect(second.content).toContain('# Second');
    // The first keeps it.
    expect((await nodes.byPublicId(id))!.id).toBe((await files.at(space, 'first.md'))!.id);
  });

  describe('tells its listener what changed', () => {
    let told: Array<[string, string[]]>;
    let watched: SpaceFiles;
    beforeAll(() => {
      watched = new SpaceFiles({
        nodes,
        versions,
        transact: (fn) => db.transaction((tx) => fn(tx)),
        onChanged: (spaceId, paths) => told.push([spaceId, [...paths]]),
      });
    });
    beforeEach(() => {
      told = [];
    });

    it('after a write that changed the text, and not after one that did not', async () => {
      const space = await newSpace();
      await watched.write(space, 'tools/w.tool', 'one', null);
      await watched.write(space, 'tools/w.tool', 'two', null);
      await watched.write(space, 'tools/w.tool', 'two', null);
      expect(told).toEqual([[space, ['tools/w.tool']], [space, ['tools/w.tool']]]);
    });

    it('never after a write it refused', async () => {
      const space = await newSpace();
      await watched.makeFolder(space, 'dir', null);
      told = [];
      await refusal(watched.write(space, 'dir', 'x', null));
      await refusal(watched.write(space, 'n.tool', 'a\0b', null));
      expect(told).toEqual([]);
    });

    it('after a remove that removed something, with the path asked, and not after one that removed nothing', async () => {
      const space = await newSpace();
      await watched.write(space, 'box/a.tool', 'a', null);
      await watched.write(space, 'single.tool', 's', null);
      told = [];
      expect(await watched.remove(space, 'box')).toBe(1);
      expect(await watched.remove(space, 'single.tool')).toBe(1);
      expect(await watched.remove(space, 'nothing.tool')).toBe(0);
      expect(told).toEqual([[space, ['box']], [space, ['single.tool']]]);
    });

    it('after a move, with both paths, and not after a move it refused', async () => {
      const space = await newSpace();
      await watched.write(space, 'a.tool', 'a', null);
      await watched.write(space, 'b.tool', 'b', null);
      told = [];
      await watched.move(space, 'a.tool', 'tools/a.tool', null);
      await refusal(watched.move(space, 'b.tool', 'tools/a.tool', null));
      expect(told).toEqual([[space, ['a.tool', 'tools/a.tool']]]);
    });
  });

  it('refuses a path that is no path inside a space', async () => {
    const space = await newSpace();
    expect(await refusal(files.write(space, '../out.md', 'x', null))).toMatchObject({ status: 400, kind: 'node-path-invalid' });
    expect(await refusal(files.write(space, '/abs.md', 'x', null))).toMatchObject({ status: 400, kind: 'node-path-invalid' });
  });
});
