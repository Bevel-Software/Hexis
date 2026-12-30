import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { nodes as nodesTable, spaces, type Database } from '../../database/index.js';
import { DbNodeStore, type INodeStore, type UpsertFileInput } from '../index.js';

/**
 * The nodes, in the `nodes` table. Runs where `TEST_DATABASE_URL` names a
 * server. Each test works in a space of its own.
 */
describe.skipIf(!PG_ADMIN_URL)('DbNodeStore', () => {
  let db: Database;
  let close: () => Promise<void>;
  let store: INodeStore;
  let made = 0;

  /** A space with no repository, straight in the tables: the spaces module is tested on its own. */
  async function newSpace(): Promise<string> {
    const name = `Space ${++made}`;
    const [node] = await db.insert(nodesTable).values({ kind: 'space', name }).returning({ id: nodesTable.id });
    await db.insert(spaces).values({ id: node.id, app: 'knowledge', name });
    return node.id;
  }

  const file = (spaceId: string, path: string, content = `# ${path}`): UpsertFileInput => ({
    spaceId,
    path,
    kind: 'file',
    name: path.split('/').pop()!,
    content,
    blobId: null,
    mode: '100644',
  });

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('nodes'));
    store = new DbNodeStore(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('makes a file the first time and changes it after, raising its version', async () => {
    const space = await newSpace();
    const first = await store.upsertFile({ ...file(space, 'Plans/Q3.md', 'one'), meta: { title: 'Q3' }, sizeBytes: 3, publicId: 'q3-plan' });
    expect(first).toMatchObject({ created: true, changed: true, contentChanged: true });
    expect(first.node).toMatchObject({ spaceId: space, path: 'Plans/Q3.md', name: 'Q3.md', content: 'one', version: 1, meta: { title: 'Q3' }, publicId: 'q3-plan', deletedAt: null });

    const second = await store.upsertFile({ ...file(space, 'Plans/Q3.md', 'two'), meta: { title: 'Q3' }, sizeBytes: 3, publicId: 'q3-plan' });
    expect(second).toMatchObject({ created: false, changed: true, contentChanged: true });
    expect(second.node).toMatchObject({ id: first.node.id, content: 'two', version: 2 });

    // Only the metadata: the row changes, the content does not.
    const third = await store.upsertFile({ ...file(space, 'Plans/Q3.md', 'two'), meta: { title: 'Third quarter' }, sizeBytes: 3, publicId: 'q3-plan' });
    expect(third).toMatchObject({ created: false, changed: true, contentChanged: false });
    expect(third.node.version).toBe(3);

    // Exactly what it already is: nothing is written.
    const fourth = await store.upsertFile({ ...file(space, 'Plans/Q3.md', 'two'), meta: { title: 'Third quarter' }, sizeBytes: 3, publicId: 'q3-plan' });
    expect(fourth).toMatchObject({ created: false, changed: false, contentChanged: false });
    expect(fourth.node.version).toBe(3);

    // A new blob with no text is a change of content too.
    const fifth = await store.upsertFile({ ...file(space, 'Plans/Q3.md', 'two'), blobId: 'b'.repeat(40), meta: { title: 'Third quarter' }, sizeBytes: 3, publicId: 'q3-plan' });
    expect(fifth).toMatchObject({ changed: true, contentChanged: true });

    expect(await store.byPath(space, 'Plans/Q3.md')).toEqual(fifth.node);
    expect(await store.byPublicId('q3-plan')).toEqual(fifth.node);
    expect(await store.get(first.node.id)).toEqual(fifth.node);
    expect(await store.byPath(space, 'Plans/Q4.md')).toBeNull();
  });

  it('keeps the size of a file larger than an integer holds, and reads it back as the number it is', async () => {
    const space = await newSpace();
    for (const sizeBytes of [3 * 1024 ** 3, 20_480 * 1024 ** 2]) {
      await store.upsertFile({ ...file(space, 'Masters/cover.psd'), content: null, sizeBytes });
      expect((await store.byPath(space, 'Masters/cover.psd'))!.sizeBytes).toBe(sizeBytes);
    }
  });

  it('keeps one live node per path, and lets a new file take the path of a removed one', async () => {
    const space = await newSpace();
    const { node: old } = await store.upsertFile(file(space, 'Note.md', 'old'));
    // The table refuses a second live row at the path, whoever writes it.
    await expect(db.insert(nodesTable).values({ spaceId: space, path: 'Note.md', kind: 'file', name: 'Note.md' })).rejects.toThrow();

    expect(await store.softDelete(old.id)).toBe(true);
    expect(await store.softDelete(old.id)).toBe(false);
    expect(await store.byPath(space, 'Note.md')).toBeNull();
    // Still there by its id, marked removed, one version on.
    expect(await store.get(old.id)).toMatchObject({ content: 'old', version: 2 });
    expect((await store.get(old.id))!.deletedAt).toBeInstanceOf(Date);

    const again = await store.upsertFile(file(space, 'Note.md', 'new'));
    expect(again).toMatchObject({ created: true });
    expect(again.node.id).not.toBe(old.id);
    expect(again.node.version).toBe(1);
    expect((await store.byPath(space, 'Note.md'))!.content).toBe('new');

    // The removed one cannot come back while its path is taken; once free, it can.
    await expect(store.restore(old.id)).rejects.toMatchObject({ status: 409, payload: { kind: 'node-path-taken' } });
    await store.softDelete(again.node.id);
    expect(await store.restore(old.id)).toMatchObject({ id: old.id, content: 'old', deletedAt: null, version: 3 });
    // Live, it is not restored again.
    expect(await store.restore(old.id)).toBeNull();
  });

  it('makes one node of the same new file saved from several places at once', async () => {
    const space = await newSpace();
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => store.upsertFile(file(space, 'Raced.md', `v${i}`))));
    expect(new Set(results.map((r) => r.node.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect((await store.listUnder(space, '', { recursive: true })).nodes).toHaveLength(1);
  });

  it('refuses a public id a live node already has, and a path that is not one', async () => {
    const space = await newSpace();
    await store.upsertFile({ ...file(space, 'A.md'), publicId: 'shared-id' });
    await expect(store.upsertFile({ ...file(space, 'B.md'), publicId: 'shared-id' })).rejects.toMatchObject({ status: 409, payload: { kind: 'node-public-id-taken' } });
    expect(await store.byPath(space, 'B.md')).toBeNull();
    for (const path of ['', '/abs.md', 'a/../b.md', 'dir/']) {
      await expect(store.upsertFile(file(space, path)), path).rejects.toMatchObject({ status: 400, payload: { kind: 'node-path-invalid' } });
    }
  });

  it('lists a folder by path, directly or with everything below, a page at a time', async () => {
    const space = await newSpace();
    const other = await newSpace();
    const paths = ['README.md', 'a/1.md', 'a/2.md', 'a/b/3.md', 'a/b/c/4.md', 'a_b/5.md', 'ab/6.md', 'Z.md', 'a%/7.md'];
    for (const path of paths) await store.upsertFile(file(space, path));
    await store.upsertFile(file(other, 'a/elsewhere.md'));
    const removed = await store.upsertFile(file(space, 'a/gone.md'));
    await store.softDelete(removed.node.id);

    const list = async (prefix: string, recursive: boolean) => (await store.listUnder(space, prefix, { recursive })).nodes.map((n) => n.path);
    // Byte order: capitals before lowercase, `%` and `/` before letters.
    expect(await list('', true)).toEqual(['README.md', 'Z.md', 'a%/7.md', 'a/1.md', 'a/2.md', 'a/b/3.md', 'a/b/c/4.md', 'a_b/5.md', 'ab/6.md']);
    expect(await list('', false)).toEqual(['README.md', 'Z.md']);
    expect(await list('a', false)).toEqual(['a/1.md', 'a/2.md']);
    expect(await list('a/', true)).toEqual(['a/1.md', 'a/2.md', 'a/b/3.md', 'a/b/c/4.md']);
    expect(await list('a/b', true)).toEqual(['a/b/3.md', 'a/b/c/4.md']);
    // `_` and `%` in a folder's name are themselves, not wildcards.
    expect(await list('a_b', true)).toEqual(['a_b/5.md']);
    expect(await list('a%', true)).toEqual(['a%/7.md']);
    expect(await list('none', true)).toEqual([]);

    // The outline names the same nodes, and nothing else of them.
    for (const [prefix, recursive] of [['', true], ['', false], ['a', false], ['a/', true], ['a_b', true], ['a%', true], ['none', true]] as const) {
      const outline = await store.outlineUnder(space, prefix, { recursive });
      expect(outline.map((n) => n.path).sort(), prefix).toEqual((await list(prefix, recursive)).sort());
    }
    expect(await store.outlineUnder(space, 'a/b')).toEqual([{ path: 'a/b/3.md', name: '3.md', kind: 'file' }]);

    expect(await store.foldersUnder(space, '')).toEqual(['a', 'a%', 'a_b', 'ab']);
    expect(await store.foldersUnder(space, 'a')).toEqual(['b']);
    expect(await store.foldersUnder(space, 'a/b')).toEqual(['c']);
    expect(await store.foldersUnder(space, 'a/b/c')).toEqual([]);

    // Pages: each starts after the last path of the one before.
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await store.listUnder(space, '', { recursive: true, limit: 4, after });
      seen.push(...page.nodes.map((n) => n.path!));
      after = page.next ?? undefined;
      pages++;
    } while (after !== undefined);
    expect(seen).toEqual(await list('', true));
    expect(pages).toBe(3);
  });

  it('moves a file, and a folder with everything below it', async () => {
    const space = await newSpace();
    for (const path of ['docs/a.md', 'docs/sub/b.md', 'docs/sub/deep/c.md', 'docs-old/d.md', 'docsx.md', 'top.md']) {
      await store.upsertFile(file(space, path));
    }
    const before = (await store.byPath(space, 'docs/sub/b.md'))!;

    expect(await store.move(space, 'top.md', 'moved/top.md')).toBe(1);
    expect(await store.byPath(space, 'top.md')).toBeNull();
    expect(await store.byPath(space, 'moved/top.md')).toMatchObject({ name: 'top.md', version: 1 });

    // The folder: its three files, and nothing whose path only starts the same.
    expect(await store.move(space, 'docs', 'archive/2026')).toBe(3);
    const all = (await store.listUnder(space, '', { recursive: true })).nodes.map((n) => n.path);
    expect(all).toEqual(['archive/2026/a.md', 'archive/2026/sub/b.md', 'archive/2026/sub/deep/c.md', 'docs-old/d.md', 'docsx.md', 'moved/top.md']);
    // The same node, at the same version: a move makes none.
    expect(await store.byPath(space, 'archive/2026/sub/b.md')).toMatchObject({ id: before.id, version: before.version, content: before.content });

    // Another name and the kind it says make none either; another kind alone does.
    const top = file(space, 'moved/top.md', (await store.byPath(space, 'moved/top.md'))!.content!);
    const renamed = (await store.upsertFile({ ...top, name: 'top.txt', kind: 'renamed-kind' })).node;
    expect(renamed).toMatchObject({ name: 'top.txt', kind: 'renamed-kind', version: 1 });
    expect((await store.upsertFile({ ...top, name: 'top.txt', kind: 'other-kind' })).node).toMatchObject({ kind: 'other-kind', version: 2 });

    expect(await store.move(space, 'nothing/here', 'somewhere')).toBe(0);
    expect(await store.move(space, 'docsx.md', 'docsx.md')).toBe(0);
  });

  it('refuses a move onto a live file or into the folder itself, and moves nothing then', async () => {
    const space = await newSpace();
    for (const path of ['a/x.md', 'a/y.md', 'b/x.md']) await store.upsertFile(file(space, path));
    await expect(store.move(space, 'a', 'b')).rejects.toMatchObject({ status: 409, payload: { kind: 'node-path-taken' } });
    await expect(store.move(space, 'a', 'a/inner')).rejects.toMatchObject({ status: 400, payload: { kind: 'node-move-into-itself' } });
    expect((await store.listUnder(space, '', { recursive: true })).nodes.map((n) => n.path)).toEqual(['a/x.md', 'a/y.md', 'b/x.md']);
  });

  it('removes a file or everything below a folder, softly', async () => {
    const space = await newSpace();
    for (const path of ['keep.md', 'drop/a.md', 'drop/in/b.md', 'dropped.md']) await store.upsertFile(file(space, path));
    expect(await store.softDeleteUnder(space, 'drop')).toBe(2);
    expect((await store.listUnder(space, '', { recursive: true })).nodes.map((n) => n.path)).toEqual(['dropped.md', 'keep.md']);
    expect(await store.softDeleteUnder(space, 'dropped.md')).toBe(1);
    expect(await store.softDeleteUnder(space, '')).toBe(1);
    expect((await store.listUnder(space, '', { recursive: true })).nodes).toEqual([]);
    // The space's own node is not one of its files.
    expect((await store.get(space))!.deletedAt).toBeNull();
  });

  it('makes and changes a node outside any space', async () => {
    const node = await store.create({ kind: 'agent', name: 'Researcher', content: 'You research.', meta: { model: 'x' }, publicId: 'agent-researcher' });
    expect(node).toMatchObject({ spaceId: null, path: null, kind: 'agent', version: 1 });
    const changed = await store.update(node.id, { name: 'Senior researcher', meta: { model: 'y' } });
    expect(changed).toMatchObject({ name: 'Senior researcher', meta: { model: 'y' }, content: 'You research.', version: 2 });
    await expect(store.create({ kind: 'agent', name: 'Twin', publicId: 'agent-researcher' })).rejects.toMatchObject({ payload: { kind: 'node-public-id-taken' } });
    await store.softDelete(node.id);
    expect(await store.update(node.id, { name: 'Late' })).toBeNull();
    expect(await store.byPublicId('agent-researcher')).toBeNull();
  });

  it('composes several writes in a caller\'s transaction', async () => {
    const space = await newSpace();
    await store.upsertFile(file(space, 'stays.md'));
    await expect(
      db.transaction(async (tx) => {
        await store.upsertFile(file(space, 'new.md'), tx);
        await store.move(space, 'stays.md', 'went.md', tx);
        expect(await store.byPath(space, 'went.md', tx)).not.toBeNull();
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect((await store.listUnder(space, '', { recursive: true })).nodes.map((n) => n.path)).toEqual(['stays.md']);
  });

  describe('an earlier id keeps resolving (D85)', () => {
    it('keeps every former id of a file whose id changes, and finds the file by each', async () => {
      const space = await newSpace();
      const { node } = await store.upsertFile({ ...file(space, 'Plan.md'), meta: { title: 'Plan' }, publicId: 'plan-a' });
      await store.upsertFile({ ...file(space, 'Plan.md'), meta: { title: 'Plan' }, publicId: 'plan-b' });
      const now = await store.upsertFile({ ...file(space, 'Plan.md'), meta: { title: 'Plan' }, publicId: 'plan-c' });
      expect(now.node.meta).toMatchObject({ title: 'Plan', formerIds: ['plan-a', 'plan-b'] });
      for (const id of ['plan-a', 'plan-b', 'plan-c']) expect((await store.byPublicId(id))?.id, id).toBe(node.id);
      // A save that keeps the id keeps the former ids, whatever meta it passes.
      const same = await store.upsertFile({ ...file(space, 'Plan.md', 'changed'), meta: { title: 'New title' }, publicId: 'plan-c' });
      expect(same.node.meta).toEqual({ title: 'New title', formerIds: ['plan-a', 'plan-b'] });
    });

    it('drops an id from the former ones when the file takes it back, and keeps it once', async () => {
      const space = await newSpace();
      await store.upsertFile({ ...file(space, 'Back.md'), publicId: 'back-a' });
      await store.upsertFile({ ...file(space, 'Back.md'), publicId: 'back-b' });
      const back = await store.upsertFile({ ...file(space, 'Back.md'), publicId: 'back-a' });
      expect(back.node.meta).toMatchObject({ formerIds: ['back-b'] });
      const again = await store.upsertFile({ ...file(space, 'Back.md'), publicId: 'back-b' });
      expect(again.node.meta).toMatchObject({ formerIds: ['back-a'] });
    });

    it('keeps the former id of a file whose id is taken away', async () => {
      const space = await newSpace();
      const { node } = await store.upsertFile({ ...file(space, 'Lost.md'), publicId: 'lost-id' });
      const lost = await store.upsertFile({ ...file(space, 'Lost.md') });
      expect(lost.node.publicId).toBeNull();
      expect((await store.byPublicId('lost-id'))?.id).toBe(node.id);
    });

    it('answers the node that has an id now before one that had it, and nothing for a removed node', async () => {
      const space = await newSpace();
      const old = await store.upsertFile({ ...file(space, 'Old.md'), publicId: 'shared-later' });
      await store.upsertFile({ ...file(space, 'Old.md'), publicId: 'old-renamed' });
      // Another file takes the id the first one gave up.
      const taker = await store.upsertFile({ ...file(space, 'Taker.md'), publicId: 'shared-later' });
      expect((await store.byPublicId('shared-later'))?.id).toBe(taker.node.id);
      // Removed: neither its id nor its former id finds it.
      await store.softDelete(old.node.id);
      expect(await store.byPublicId('old-renamed')).toBeNull();
      const gone = await newSpace();
      const g = await store.upsertFile({ ...file(gone, 'G.md'), publicId: 'g-1' });
      await store.upsertFile({ ...file(gone, 'G.md'), publicId: 'g-2' });
      await store.softDelete(g.node.id);
      expect(await store.byPublicId('g-1')).toBeNull();
    });

    it('answers the node changed last among several that had an id before', async () => {
      const space = await newSpace();
      const a = await store.upsertFile({ ...file(space, 'A1.md'), publicId: 'dup-former' });
      await store.upsertFile({ ...file(space, 'A1.md'), publicId: 'a1-now' });
      const b = await store.upsertFile({ ...file(space, 'B1.md'), publicId: 'dup-former' });
      await store.upsertFile({ ...file(space, 'B1.md'), publicId: 'b1-now' });
      expect((await store.byPublicId('dup-former'))?.id).toBe(b.node.id);
      await store.upsertFile({ ...file(space, 'A1.md', 'touched'), publicId: 'a1-now' });
      expect((await store.byPublicId('dup-former'))?.id).toBe(a.node.id);
    });

    it('is indexed: the migrations make the GIN index on the former ids', async () => {
      const rows = await db.execute<{ indexdef: string }>(
        sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'nodes' AND indexname = 'nodes_by_former_id'`,
      );
      const defs = (Array.isArray(rows) ? rows : (rows as { rows: Array<{ indexdef: string }> }).rows).map((r) => r.indexdef);
      expect(defs).toHaveLength(1);
      expect(defs[0]).toMatch(/USING gin/);
      expect(defs[0]).toMatch(/formerIds/);
    });
  });
});
