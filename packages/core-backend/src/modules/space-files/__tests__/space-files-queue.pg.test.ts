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
import { SPACE_FILE_MAX_BYTES, SpaceFiles, type ChangeBy, type SpaceRepository } from '../index.js';

/**
 * The write path (build note 22): a change to a space in a repository is
 * made to the nodes and, in the same transaction, put on the change queue
 * of the repository's default branch as one entry. Over the real node
 * stores and the real `DbChangeQueue`. Runs where `TEST_DATABASE_URL` names
 * a server. Each test works in spaces and repositories of its own.
 */
const ANN = { name: 'Ann', email: 'ann@x.io' };
const BOT = { name: 'Hexis bot', email: 'bot@x.io' };
const AS: ChangeBy = { author: ANN };

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles: the write path to the change queue', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let queue: DbChangeQueue;
  let spaceStore: DbSpaceStore;
  let repositories: DbRepositoryStore;
  let files: SpaceFiles;
  /** Where each space of a repository is kept; a space not here is kept in the database. */
  const kept = new Map<string, SpaceRepository>();
  /** The workspaces `queued` was told of, in order. */
  const woken: string[] = [];

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('space_files_queue'));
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
    });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const hex = (): string => randomBytes(4).toString('hex');

  /** A repository of its own: the workspace of its default branch, and its place. */
  const newRepository = async (): Promise<Omit<SpaceRepository, 'folder'>> => {
    const key = `repo-${hex()}`;
    const record = await repositories.create({ key, source: 'managed', defaultBranch: 'main' });
    const branch = branchRefFor(key, 'main');
    return { workspaceId: workspaceIdForBranch(branch), repositoryId: record.id, branch };
  };

  /** A space; in `repository` at `folder` when one is given. */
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

  /** The entries of a workspace's queue, in the order they were queued, with their files. */
  const entriesOf = async (workspaceId: string): Promise<Array<ChangeQueueEntry & { items: ChangeQueueItem[] }>> => {
    const rows = (await db.execute(sql`select id from change_queue where workspace_id = ${workspaceId} order by id`)).rows as Array<{
      id: number | string;
    }>;
    const out: Array<ChangeQueueEntry & { items: ChangeQueueItem[] }> = [];
    for (const row of rows) {
      const id = Number(row.id);
      out.push({ ...(await queue.byId(id))!, items: await queue.itemsOf(id) });
    }
    return out;
  };
  const items = (entry: { items: ChangeQueueItem[] }) => entry.items.map((i) => [i.operation, i.path, i.newPath ?? null, i.content ?? null]);

  const refusal = async (run: Promise<unknown>): Promise<{ status?: number; kind: unknown; message: string }> => {
    try {
      await run;
    } catch (err) {
      const e = err as { status?: number; payload?: { kind?: unknown }; message: string };
      return { status: e.status, kind: e.payload?.kind, message: e.message };
    }
    throw new Error('expected a refusal');
  };

  describe('a space in a folder of a repository', () => {
    it('queues one entry per change, with repository paths, author, message and branch, in the order of the changes', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'team/docs');
      woken.length = 0;

      // Write a new file.
      expect(await files.write(space, 'a.md', 'one', null, { author: ANN, madeBy: { name: 'Bob', email: 'bob@x.io' } })).toEqual({
        created: true,
        changed: true,
      });
      const a = (await files.at(space, 'a.md'))!;
      // The same text again: nothing queued, the node as it was.
      expect(await files.write(space, 'a.md', 'one', null, AS)).toEqual({ created: false, changed: false });
      expect((await files.at(space, 'a.md'))!.version).toBe(a.version);
      // Other text.
      expect(await files.write(space, 'a.md', 'two', null, { author: BOT, madeBy: ANN, message: 'Rewrite a' })).toEqual({
        created: false,
        changed: true,
      });
      // A folder with three files, then removed.
      for (const name of ['x', 'y', 'z']) await files.write(space, `box/${name}.md`, name, null, AS);
      expect(await files.remove(space, 'box', AS)).toBe(3);
      // A file removed.
      await files.write(space, 'gone.md', 'bye', null, AS);
      expect(await files.remove(space, 'gone.md', AS)).toBe(1);
      // A file moved, and a folder moved.
      await files.move(space, 'a.md', 'sub/b.md', null, AS);
      await files.write(space, 'old/c.md', 'c', null, AS);
      await files.move(space, 'old', 'new', null, AS);

      // The nodes.
      expect(await files.at(space, 'a.md')).toBeNull();
      expect(await files.at(space, 'sub/b.md')).toMatchObject({ id: a.id, content: 'two' });
      expect((await versions.list(a.id)).length).toBe(1);
      expect(await versions.get(a.id, (await versions.list(a.id))[0]!.version)).toMatchObject({ content: 'one', deleted: false });
      for (const path of ['box', 'box/x.md', 'box/y.md', 'box/z.md', 'gone.md', 'old', 'old/c.md']) expect(await files.at(space, path), path).toBeNull();
      expect(await files.at(space, 'new/c.md')).toMatchObject({ content: 'c' });

      // The queue: one entry per change that changed something, in order.
      const entries = await entriesOf(repo.workspaceId);
      expect(entries.map((e) => e.message)).toEqual([
        'Add a.md',
        'Rewrite a',
        'Add box/x.md',
        'Add box/y.md',
        'Add box/z.md',
        'Delete box',
        'Add gone.md',
        'Delete gone.md',
        'Move a.md to sub/b.md',
        'Add old/c.md',
        'Move old to new',
      ]);
      for (const e of entries) {
        expect(e).toMatchObject({ kind: 'save', status: 'waiting', branch: repo.branch, repositoryId: repo.repositoryId, attempts: 0 });
      }
      expect(entries[0]).toMatchObject({ author: ANN, madeBy: { name: 'Bob', email: 'bob@x.io' } });
      expect(entries[1]).toMatchObject({ author: BOT, madeBy: ANN });
      expect(entries[2]).toMatchObject({ author: ANN });
      expect(entries[2]).not.toHaveProperty('madeBy');
      expect(items(entries[0]!)).toEqual([['write', 'team/docs/a.md', null, 'one']]);
      expect(entries[0]!.items[0]!.nodeId).toBe(a.id);
      expect(items(entries[1]!)).toEqual([['write', 'team/docs/a.md', null, 'two']]);
      // A removed folder is one delete.
      expect(items(entries[5]!)).toEqual([['delete', 'team/docs/box', null, null]]);
      expect(items(entries[7]!)).toEqual([['delete', 'team/docs/gone.md', null, null]]);
      expect(items(entries[8]!)).toEqual([['move', 'team/docs/a.md', 'team/docs/sub/b.md', null]]);
      expect(items(entries[10]!)).toEqual([['move', 'team/docs/old', 'team/docs/new', null]]);
      // Told once per change that changed something, after it was saved.
      expect(woken).toEqual(entries.map(() => repo.workspaceId));
    });

    it('queues nothing for a folder made, a remove of nothing, and a remove of an empty folder', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      await files.makeFolder(space, 'empty/deeper', null);
      expect(await files.remove(space, 'nothing.md', AS)).toBe(0);
      expect(await files.remove(space, 'empty', AS)).toBe(0);
      expect(await entriesOf(repo.workspaceId)).toEqual([]);
    });
  });

  it('a space that is the whole repository queues paths with no folder in front', async () => {
    const repo = await newRepository();
    const space = await newSpace(repo, '');
    await files.write(space, 'top.md', 't', null, AS);
    await files.write(space, 'd/e.md', 'e', null, AS);
    await files.move(space, 'd', 'f', null, AS);
    await files.remove(space, 'top.md', AS);
    expect((await entriesOf(repo.workspaceId)).map(items)).toEqual([
      [['write', 'top.md', null, 't']],
      [['write', 'd/e.md', null, 'e']],
      [['move', 'd', 'f', null]],
      [['delete', 'top.md', null, null]],
    ]);
  });

  describe('who makes the change', () => {
    it('is required for a space in a repository: without it, every change throws and changes nothing', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      await files.write(space, 'here.md', 'h', null, AS);
      const before = await entriesOf(repo.workspaceId);
      woken.length = 0;

      await expect(files.write(space, 'new.md', 'n', null)).rejects.toThrow(/author/);
      await expect(files.write(space, 'here.md', 'changed', null)).rejects.toThrow(/author/);
      await expect(files.remove(space, 'here.md')).rejects.toThrow(/author/);
      await expect(files.move(space, 'here.md', 'there.md', null)).rejects.toThrow(/author/);

      expect(await files.at(space, 'new.md')).toBeNull();
      expect(await files.at(space, 'there.md')).toBeNull();
      expect(await files.at(space, 'here.md')).toMatchObject({ content: 'h' });
      expect(await entriesOf(repo.workspaceId)).toEqual(before);
      expect(woken).toEqual([]);
    });

    it('is not needed for a space kept in the database, which queues nothing', async () => {
      const space = await newSpace();
      woken.length = 0;
      await files.write(space, 'p.md', 'one', null);
      await files.write(space, 'p.md', 'two', null, AS);
      await files.move(space, 'p.md', 'q.md', null);
      await files.remove(space, 'q.md');
      expect(await files.at(space, 'q.md')).toBeNull();
      const [{ n }] = (await db.execute(sql`select count(*)::int as n from change_queue where workspace_id like ${`%${space}%`}`)).rows as Array<{ n: number }>;
      expect(n).toBe(0);
      expect(woken).toEqual([]);
    });
  });

  it('queues nothing, and leaves no half state, for a write it refuses', async () => {
    const repo = await newRepository();
    const space = await newSpace(repo, 'f');
    await files.makeFolder(space, 'docs', null);
    await files.write(space, 'plain.md', 'p', null, AS);
    const before = await entriesOf(repo.workspaceId);
    woken.length = 0;

    expect(await refusal(files.write(space, 'big.md', 'a'.repeat(SPACE_FILE_MAX_BYTES + 1), null, AS))).toMatchObject({ status: 413 });
    expect(await refusal(files.write(space, 'nul.md', 'a\0b', null, AS))).toMatchObject({ kind: 'space-file-not-text' });
    expect(await refusal(files.write(space, 'docs', 'x', null, AS))).toMatchObject({ kind: 'space-path-is-folder' });
    expect(await refusal(files.write(space, 'plain.md/inner.md', 'x', null, AS))).toMatchObject({ kind: 'space-path-is-file' });
    // A refused move and a refused remove of a bad path.
    expect(await refusal(files.move(space, 'plain.md', 'docs', null, AS))).toMatchObject({ kind: 'space-path-taken' });
    expect(await refusal(files.move(space, 'docs', 'docs/in', null, AS))).toMatchObject({ kind: 'space-move-into-itself' });
    expect(await refusal(files.remove(space, '../x', AS))).toMatchObject({ kind: 'node-path-invalid' });

    for (const path of ['big.md', 'nul.md', 'plain.md/inner.md', 'docs/in']) expect(await files.at(space, path), path).toBeNull();
    expect((await files.at(space, 'docs'))!.kind).toBe('folder');
    expect(await files.at(space, 'plain.md')).toMatchObject({ content: 'p' });
    expect(await entriesOf(repo.workspaceId)).toEqual(before);
    expect(woken).toEqual([]);
  });

  it('a write whose Markdown id another node has is queued as written', async () => {
    const id = `taken-${hex()}`;
    const elsewhere = await newSpace();
    await files.write(elsewhere, 'first.md', `---\nid: ${id}\n---\n`, null);
    const repo = await newRepository();
    const space = await newSpace(repo, 'f');
    const text = `---\nid: ${id}\n---\n# Second\n`;
    expect(await files.write(space, 'second.md', text, null, AS)).toEqual({ created: true, changed: true });
    expect((await files.at(space, 'second.md'))!.content).toBe(text);
    expect((await entriesOf(repo.workspaceId)).map(items)).toEqual([[['write', 'f/second.md', null, text]]]);
  });

  it('twenty writes to two files at once: the queue has them in the order of the node versions, and the last entry is the node', async () => {
    const repo = await newRepository();
    const space = await newSpace(repo, 'f');
    const paths = ['one.md', 'two.md'];
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => files.write(space, paths[i % 2]!, `${paths[i % 2]} text ${i}`, null, AS)),
    );
    const entries = await entriesOf(repo.workspaceId);
    expect(entries).toHaveLength(20);
    for (const path of paths) {
      const node = (await files.at(space, path))!;
      // The texts the node held, in the order of its versions, the current last.
      const kept = [...(await versions.list(node.id))].sort((x, y) => x.version - y.version);
      const held: string[] = [];
      for (const v of kept) held.push((await versions.get(node.id, v.version))!.content ?? '');
      held.push(node.content ?? '');
      const queued = entries.filter((e) => e.items[0]!.path === `f/${path}`).map((e) => e.items[0]!.content);
      expect(queued).toEqual(held);
      expect(queued).toHaveLength(10);
      expect(queued.at(-1)).toBe(node.content);
      // The first is an add, every later one an update.
      expect(entries.filter((e) => e.items[0]!.path === `f/${path}`).map((e) => e.message.split(' ')[0])).toEqual(['Add', ...Array(9).fill('Update')]);
    }
  });

  it('two spaces on one repository share its queue; spaces on two repositories each have their own', async () => {
    const repo = await newRepository();
    const other = await newRepository();
    const left = await newSpace(repo, 'left');
    const right = await newSpace(repo, 'right');
    const apart = await newSpace(other, '');
    await Promise.all([
      files.write(left, 'a.md', 'l1', null, AS),
      files.write(right, 'a.md', 'r1', null, AS),
      files.write(apart, 'a.md', 'o1', null, AS),
    ]);
    await files.write(right, 'a.md', 'r2', null, AS);
    await files.write(left, 'a.md', 'l2', null, AS);
    const shared = await entriesOf(repo.workspaceId);
    expect(shared).toHaveLength(4);
    expect(shared.slice(2).map(items)).toEqual([[['write', 'right/a.md', null, 'r2']], [['write', 'left/a.md', null, 'l2']]]);
    expect(new Set(shared.slice(0, 2).map((e) => e.items[0]!.path))).toEqual(new Set(['left/a.md', 'right/a.md']));
    expect((await entriesOf(other.workspaceId)).map(items)).toEqual([[['write', 'a.md', null, 'o1']]]);
  });

  it('a write to one repository does not wait for a transaction held on another', async () => {
    const repo = await newRepository();
    const other = await newRepository();
    const held = await newSpace(repo, 'h');
    const free = await newSpace(other, 'f');
    const second = await newSpace(repo, 'h2');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    // A SpaceFiles whose transaction for `repo` holds its lock until released.
    const slow = new SpaceFiles({
      nodes,
      versions,
      transact: (fn) =>
        db.transaction(async (tx) => {
          const out = await fn(tx);
          entered();
          await gate;
          return out;
        }),
      repositoryOf: (spaceId) => kept.get(spaceId) ?? null,
      queue,
    });
    const blocked = slow.write(held, 'x.md', 'x', null, AS);
    let sameDone = false;
    let same: Promise<unknown> = Promise.resolve();
    try {
      await inside;
      // The same repository waits for the held lock; another one does not.
      same = files.write(second, 'y.md', 'y', null, AS).then(() => (sameDone = true));
      await files.write(free, 'z.md', 'z', null, AS);
      expect((await entriesOf(other.workspaceId)).map(items)).toEqual([[['write', 'f/z.md', null, 'z']]]);
      await new Promise((r) => setTimeout(r, 200));
      expect(sameDone).toBe(false);
    } finally {
      release();
    }
    await blocked;
    await same;
    expect(sameDone).toBe(true);
    expect((await entriesOf(repo.workspaceId)).map((e) => e.items[0]!.path)).toEqual(['h/x.md', 'h2/y.md']);
  });
});
