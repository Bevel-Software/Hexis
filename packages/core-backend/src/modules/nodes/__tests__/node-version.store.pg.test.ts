import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { DbEdgeStore, DbNodeStore, DbNodeVersionStore, type IEdgeStore, type INodeStore, type INodeVersionStore } from '../index.js';

/**
 * The earlier versions of nodes (`node_versions`) and the links between
 * nodes (`edges`). Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('node versions and edges', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: INodeStore;
  let versions: INodeVersionStore;
  let edges: IEdgeStore;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('node_versions'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    edges = new DbEdgeStore(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('DbNodeVersionStore', () => {
    it('keeps what a node was at each version, and lists them newest first without content', async () => {
      const node = await nodes.create({ kind: 'note', name: 'Note', content: 'one' });
      await versions.record(node.id, { version: 1, name: 'Note', content: 'one', meta: { a: 1 } });
      await versions.record(node.id, { version: 2, name: 'Note 2', content: 'two' });
      await versions.record(node.id, { version: 3, name: 'Note 2', deleted: true });
      // The same version again keeps the first.
      await versions.record(node.id, { version: 2, name: 'Other', content: 'other' });

      const list = await versions.list(node.id);
      expect(list.map((v) => [v.version, v.name, v.deleted])).toEqual([[3, 'Note 2', true], [2, 'Note 2', false], [1, 'Note', false]]);
      expect(list[0]).not.toHaveProperty('content');
      expect(await versions.get(node.id, 1)).toMatchObject({ version: 1, name: 'Note', content: 'one', meta: { a: 1 }, deleted: false, savedBy: null });
      expect(await versions.get(node.id, 2)).toMatchObject({ content: 'two', meta: {} });
      expect(await versions.get(node.id, 3)).toMatchObject({ content: null, deleted: true });
      expect(await versions.get(node.id, 9)).toBeNull();
    });

    it('prunes the versions saved before a date and keeps the rest', async () => {
      const node = await nodes.create({ kind: 'note', name: 'Old' });
      await versions.record(node.id, { version: 1, name: 'Old' });
      await versions.record(node.id, { version: 2, name: 'Old' });
      await db.execute(sql`update node_versions set saved_at = now() - interval '40 days' where node_id = ${node.id} and version = 1`);
      const [{ cutoff }] = (await db.execute(sql`select now() - interval '30 days' as cutoff`)).rows as Array<{ cutoff: Date }>;
      expect(await versions.pruneOlderThan(new Date(cutoff))).toBe(1);
      expect((await versions.list(node.id)).map((v) => v.version)).toEqual([2]);
      expect(await versions.pruneOlderThan(new Date(cutoff))).toBe(0);
    });

    it('records a version in the transaction that changes the node', async () => {
      const node = await nodes.create({ kind: 'note', name: 'Tx', content: 'before' });
      await db.transaction(async (tx) => {
        await versions.record(node.id, { version: node.version, name: node.name, content: node.content }, tx);
        await nodes.update(node.id, { content: 'after' }, tx);
      });
      expect(await versions.get(node.id, 1)).toMatchObject({ content: 'before' });
      expect(await nodes.get(node.id)).toMatchObject({ content: 'after', version: 2 });
    });
  });

  describe('DbEdgeStore', () => {
    it('links nodes by kind, once, and reads the links from either end', async () => {
      const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((name) => nodes.create({ kind: 'note', name })));
      await edges.link(a.id, b.id, 'mentions');
      await edges.link(a.id, b.id, 'mentions');
      await edges.link(a.id, b.id, 'parent');
      await edges.link(a.id, c.id, 'mentions');
      await edges.link(c.id, b.id, 'mentions');

      const pairs = (list: Array<{ fromNode: string; toNode: string; kind: string }>) => list.map((e) => [e.fromNode, e.toNode, e.kind]).sort();
      expect(pairs(await edges.outgoing(a.id))).toEqual([[a.id, b.id, 'mentions'], [a.id, b.id, 'parent'], [a.id, c.id, 'mentions']].sort());
      expect(pairs(await edges.outgoing(a.id, 'parent'))).toEqual([[a.id, b.id, 'parent']]);
      expect(pairs(await edges.incoming(b.id, 'mentions'))).toEqual([[a.id, b.id, 'mentions'], [c.id, b.id, 'mentions']].sort());
      expect(await edges.incoming(a.id)).toEqual([]);

      expect(await edges.unlink(a.id, b.id, 'parent')).toBe(true);
      expect(await edges.unlink(a.id, b.id, 'parent')).toBe(false);
      expect(pairs(await edges.outgoing(a.id))).toEqual([[a.id, b.id, 'mentions'], [a.id, c.id, 'mentions']].sort());
    });
  });
});
