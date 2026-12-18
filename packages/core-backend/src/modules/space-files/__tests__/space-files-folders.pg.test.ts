import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { DbChangeQueue, type ChangeQueueEntry, type ChangeQueueItem } from '../../change-queue/index.js';
import type { Database } from '../../database/index.js';
import { DbNodeStore, DbNodeVersionStore } from '../../nodes/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbSpaceStore } from '../../spaces/index.js';
import { SpaceFiles, type ChangeBy, type SpaceRepository } from '../index.js';

/**
 * Folders on a default branch (`54944219e`): a folder exists until someone
 * removes it. In a repository space an empty folder holds `.gitkeep`, written
 * by `makeFolder`, and by `remove` and `move` into the folder they emptied,
 * in the same queue entry. A database space has folder nodes only. Over the
 * real node stores and the real `DbChangeQueue`.
 */
const ANN = { name: 'Ann', email: 'ann@x.io' };
const AS: ChangeBy = { author: ANN };
const BLOB = 'a'.repeat(40);

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles: folders and their placeholder', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let queue: DbChangeQueue;
  let spaceStore: DbSpaceStore;
  let repositories: DbRepositoryStore;
  let files: SpaceFiles;
  const kept = new Map<string, SpaceRepository>();
  const told: Array<[string, string[]]> = [];
  const woken: string[] = [];

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('space_files_folders'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    queue = new DbChangeQueue(db);
    spaceStore = new DbSpaceStore(db, nodes);
    repositories = new DbRepositoryStore(db);
    files = new SpaceFiles({
      nodes,
      versions,
      transact: (fn) => db.transaction((tx) => fn(tx)),
      repositoryOf: (spaceId) => kept.get(spaceId) ?? null,
      queue,
      queued: (workspaceId) => woken.push(workspaceId),
      onChanged: (spaceId, paths) => told.push([spaceId, [...paths]]),
      keepBytes: async () => BLOB,
    });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const hex = (): string => randomBytes(4).toString('hex');
  const newRepository = async (): Promise<Omit<SpaceRepository, 'folder'>> => {
    const key = `repo-${hex()}`;
    const record = await repositories.create({ key, source: 'managed', defaultBranch: 'main' });
    const branch = branchRefFor(key, 'main');
    return { workspaceId: workspaceIdForBranch(branch), repositoryId: record.id, branch };
  };
  const newSpace = async (repository?: Omit<SpaceRepository, 'folder'>, folder = ''): Promise<string> => {
    const id = (
      await spaceStore.create({
        app: 'knowledge',
        name: `Space ${hex()}`,
        ...(repository ? { repositoryId: repository.repositoryId, folder } : {}),
      })
    ).id;
    if (repository) kept.set(id, { ...repository, folder });
    return id;
  };
  const entriesOf = async (workspaceId: string): Promise<Array<ChangeQueueEntry & { items: ChangeQueueItem[] }>> => {
    const rows = (await db.execute(sql`select id from change_queue where workspace_id = ${workspaceId} order by id`)).rows as Array<{ id: number | string }>;
    const out: Array<ChangeQueueEntry & { items: ChangeQueueItem[] }> = [];
    for (const row of rows) out.push({ ...(await queue.byId(Number(row.id)))!, items: await queue.itemsOf(Number(row.id)) });
    return out;
  };
  const allEntries = async (): Promise<number> => Number(((await db.execute(sql`select count(*)::int as n from change_queue`)).rows[0] as { n: number }).n);
  const items = (entry: { items: ChangeQueueItem[] }) => entry.items.map((i) => [i.operation, i.path, i.newPath ?? null, i.content ?? null]);
  const names = async (space: string, folder: string) => (await files.list(space, folder)).map((n) => n.name);

  describe('makeFolder', () => {
    it('in a repository space: needs an author, then makes the folders and ONE entry "Add <path>" with the one placeholder write', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'team');
      await expect(files.makeFolder(space, 'a/b', null)).rejects.toThrow(/needs its author/);
      expect(await files.at(space, 'a')).toBeNull();
      woken.length = 0;
      told.length = 0;
      await files.makeFolder(space, 'a/b', null, AS);
      expect(await files.at(space, 'a')).toMatchObject({ kind: 'folder' });
      expect(await files.at(space, 'a/b')).toMatchObject({ kind: 'folder' });
      const keep = await files.at(space, 'a/b/.gitkeep');
      expect(keep).toMatchObject({ content: '' });
      // Only the innermost folder is empty: `a` holds `b`.
      expect(await files.at(space, 'a/.gitkeep')).toBeNull();
      const entries = await entriesOf(repo.workspaceId);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.message).toBe('Add a/b');
      expect(entries[0]!.author).toMatchObject(ANN);
      expect(items(entries[0]!)).toEqual([['write', 'team/a/b/.gitkeep', null, '']]);
      expect(entries[0]!.items[0]!.nodeId).toBe(keep!.id);
      expect(woken).toEqual([repo.workspaceId]);
      expect(told).toEqual([[space, ['a/b']]]);
    });

    it('a folder that already holds something, or is already there with its placeholder: no entry', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.write(space, 'full/x.txt', 'x', null, AS);
      await files.makeFolder(space, 'full', null, AS);
      await files.makeFolder(space, 'empty', null, AS);
      await files.makeFolder(space, 'empty', null, AS);
      expect(await files.at(space, 'full/.gitkeep')).toBeNull();
      expect((await entriesOf(repo.workspaceId)).map(items)).toEqual([
        [['write', 'full/x.txt', null, 'x']],
        [['write', 'empty/.gitkeep', null, '']],
      ]);
    });

    it('in a database space: folder nodes only, no placeholder, no entry, no author needed', async () => {
      const space = await newSpace();
      const before = await allEntries();
      await files.makeFolder(space, 'p/q', null);
      expect(await files.at(space, 'p/q')).toMatchObject({ kind: 'folder' });
      expect(await files.at(space, 'p/q/.gitkeep')).toBeNull();
      expect(await allEntries()).toBe(before);
    });
  });

  describe('list, filesBelow and at', () => {
    it('leave the placeholder out of list and filesBelow; at still finds it', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.makeFolder(space, 'd/e', null, AS);
      await files.write(space, 'd/f.txt', 'f', null, AS);
      expect(await names(space, 'd')).toEqual(['e', 'f.txt']);
      expect(await names(space, 'd/e')).toEqual([]);
      expect((await files.filesBelow(space, 'd')).map((n) => n.path)).toEqual(['d/f.txt']);
      expect((await files.filesBelow(space, '')).map((n) => n.path)).toEqual(['d/f.txt']);
      expect(await files.at(space, 'd/e/.gitkeep')).not.toBeNull();
    });
  });

  describe('remove', () => {
    it('removing the last file of a folder gives the folder its placeholder as the second item of the SAME entry', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'kb');
      await files.write(space, 'docs/only.txt', 'o', null, AS);
      told.length = 0;
      expect(await files.remove(space, 'docs/only.txt', AS)).toBe(1);
      expect(await names(space, 'docs')).toEqual([]);
      expect(await files.at(space, 'docs')).toMatchObject({ kind: 'folder' });
      const entries = await entriesOf(repo.workspaceId);
      expect(entries).toHaveLength(2);
      expect(entries[1]!.message).toBe('Delete docs/only.txt');
      expect(items(entries[1]!)).toEqual([
        ['delete', 'kb/docs/only.txt', null, null],
        ['write', 'kb/docs/.gitkeep', null, ''],
      ]);
      expect(told).toEqual([[space, ['docs/only.txt']]]);
    });

    it('a folder that still holds something gets no placeholder; the top of a space never does', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.write(space, 'docs/a.txt', 'a', null, AS);
      await files.write(space, 'docs/b.txt', 'b', null, AS);
      await files.write(space, 'top.txt', 't', null, AS);
      await files.remove(space, 'docs/a.txt', AS);
      await files.remove(space, 'top.txt', AS);
      await files.remove(space, 'docs', AS);
      const entries = await entriesOf(repo.workspaceId);
      expect(entries.slice(3).map(items)).toEqual([
        [['delete', 'docs/a.txt', null, null]],
        [['delete', 'top.txt', null, null]],
        [['delete', 'docs', null, null]],
      ]);
      expect(await files.at(space, '.gitkeep')).toBeNull();
    });

    it('removing a folder from a folder that then holds nothing gives the outer folder its placeholder', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.write(space, 'outer/inner/x.txt', 'x', null, AS);
      expect(await files.remove(space, 'outer/inner', AS)).toBe(1);
      const entries = await entriesOf(repo.workspaceId);
      expect(items(entries.at(-1)!)).toEqual([
        ['delete', 'outer/inner', null, null],
        ['write', 'outer/.gitkeep', null, ''],
      ]);
      expect(await files.at(space, 'outer')).toMatchObject({ kind: 'folder' });
    });

    it('a folder with only its placeholder answers 0, still queues its delete, keeps no version of the placeholder, and onChanged is told', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.makeFolder(space, 'lone', null, AS);
      const keep = (await files.at(space, 'lone/.gitkeep'))!;
      told.length = 0;
      expect(await files.remove(space, 'lone', AS)).toBe(0);
      expect(await files.at(space, 'lone')).toBeNull();
      expect(await files.at(space, 'lone/.gitkeep')).toBeNull();
      expect(await versions.list(keep.id)).toEqual([]);
      const entries = await entriesOf(repo.workspaceId);
      expect(entries).toHaveLength(2);
      expect(items(entries[1]!)).toEqual([['delete', 'lone', null, null]]);
      expect(told).toEqual([[space, ['lone']]]);
    });

    it('counts the files of a removed folder without the placeholders inside it, and keeps a version of each real file only', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.write(space, 'box/a.txt', 'a', null, AS);
      await files.makeFolder(space, 'box/empty', null, AS);
      const a = (await files.at(space, 'box/a.txt'))!;
      const keep = (await files.at(space, 'box/empty/.gitkeep'))!;
      expect(await files.remove(space, 'box', AS)).toBe(1);
      expect(await versions.list(a.id)).toHaveLength(1);
      expect(await versions.list(keep.id)).toEqual([]);
    });

    it('in a database space: nothing queued, no placeholder, the emptied folder stays', async () => {
      const space = await newSpace();
      await files.write(space, 'd/x.txt', 'x', null);
      const before = await allEntries();
      told.length = 0;
      expect(await files.remove(space, 'd/x.txt')).toBe(1);
      expect(await files.at(space, 'd')).toMatchObject({ kind: 'folder' });
      expect(await files.at(space, 'd/.gitkeep')).toBeNull();
      expect(await allEntries()).toBe(before);
      expect(told).toEqual([[space, ['d/x.txt']]]);
    });

    it('a remove of nothing: 0, no entry, nobody told', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      told.length = 0;
      expect(await files.remove(space, 'nothing.txt', AS)).toBe(0);
      expect(await entriesOf(repo.workspaceId)).toEqual([]);
      expect(told).toEqual([]);
    });
  });

  describe('move', () => {
    it('the folder a file left gets the placeholder in the move\'s entry; the place it went has none', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'r');
      await files.write(space, 'from/a.txt', 'a', null, AS);
      await files.makeFolder(space, 'to', null, AS);
      await files.move(space, 'from/a.txt', 'to/a.txt', null, AS);
      const entries = await entriesOf(repo.workspaceId);
      expect(entries).toHaveLength(3);
      expect(entries[2]!.message).toBe('Move from/a.txt to to/a.txt');
      expect(items(entries[2]!)).toEqual([
        ['move', 'r/from/a.txt', 'r/to/a.txt', null],
        ['write', 'r/from/.gitkeep', null, ''],
      ]);
      expect(await files.at(space, 'from')).toMatchObject({ kind: 'folder' });
      expect(await names(space, 'from')).toEqual([]);
      expect(await names(space, 'to')).toEqual(['a.txt']);
    });

    it('the folder a folder left gets the placeholder too', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.write(space, 'p/sub/x.txt', 'x', null, AS);
      await files.move(space, 'p/sub', 'q', null, AS);
      const entries = await entriesOf(repo.workspaceId);
      expect(items(entries.at(-1)!)).toEqual([
        ['move', 'p/sub', 'q', null],
        ['write', 'p/.gitkeep', null, ''],
      ]);
      expect((await files.at(space, 'q/x.txt'))?.content).toBe('x');
    });

    it('a moved file that is not text keeps its blobId and mode', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo);
      await files.writeBytes(space, 'bin/pic.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), null, AS);
      const before = (await files.at(space, 'bin/pic.png'))!;
      expect(before.blobId).toBe(BLOB);
      // An executable mode, set through the node store, so the test sees it carried.
      await nodes.upsertFile({ spaceId: space, path: 'bin/pic.png', kind: before.kind, name: before.name, content: null, blobId: BLOB, mode: '100755', sizeBytes: 8 });
      await files.move(space, 'bin/pic.png', 'img/pic.png', null, AS);
      const after = (await files.at(space, 'img/pic.png'))!;
      expect(after.id).toBe(before.id);
      expect(after).toMatchObject({ blobId: BLOB, mode: '100755', content: null });
    });

    it('in a database space: no placeholder, no entry', async () => {
      const space = await newSpace();
      await files.write(space, 'm/a.txt', 'a', null);
      const before = await allEntries();
      await files.move(space, 'm/a.txt', 'n/a.txt', null);
      expect(await files.at(space, 'm/.gitkeep')).toBeNull();
      expect(await files.at(space, 'm')).toMatchObject({ kind: 'folder' });
      expect(await allEntries()).toBe(before);
    });
  });
});
