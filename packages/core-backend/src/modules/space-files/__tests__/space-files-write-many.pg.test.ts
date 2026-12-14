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
 * `SpaceFiles.writeMany` (several files as one change, one queue entry) and
 * the numbering of a Markdown id another node already has (commit
 * `d9817426e`). Over the real node stores and the real `DbChangeQueue`.
 * Runs where `TEST_DATABASE_URL` names a server.
 */
const ANN = { name: 'Ann', email: 'ann@x.io' };
const AS: ChangeBy = { author: ANN };

describe.skipIf(!PG_ADMIN_URL)('SpaceFiles.writeMany and id numbering', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: DbNodeStore;
  let versions: DbNodeVersionStore;
  let queue: DbChangeQueue;
  let spaceStore: DbSpaceStore;
  let repositories: DbRepositoryStore;
  let files: SpaceFiles;
  const kept = new Map<string, SpaceRepository>();
  const woken: string[] = [];
  const told: Array<[string, string[]]> = [];

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('space_files_many'));
    nodes = new DbNodeStore(db);
    versions = new DbNodeVersionStore(db);
    queue = new DbChangeQueue(db);
    spaceStore = new DbSpaceStore(db, nodes);
    repositories = new DbRepositoryStore(db);
    files = new SpaceFiles({
      nodes,
      versions,
      transact: (fn) => db.transaction((tx) => fn(tx)),
      onChanged: (spaceId, paths) => told.push([spaceId, [...paths]]),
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
  const newRepository = async (): Promise<Omit<SpaceRepository, 'folder'>> => {
    const key = `repo-${hex()}`;
    const record = await repositories.create({ key, source: 'managed', defaultBranch: 'main' });
    const branch = branchRefFor(key, 'main');
    return { workspaceId: workspaceIdForBranch(branch), repositoryId: record.id, branch };
  };
  const newSpace = async (repository?: Omit<SpaceRepository, 'folder'>, folder = ''): Promise<string> => {
    const id = (
      await spaceStore.create({ app: 'knowledge', name: `Space ${hex()}`, ...(repository ? { repositoryId: repository.repositoryId, folder } : {}) })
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
  const items = (entry: { items: ChangeQueueItem[] }) => entry.items.map((i) => [i.operation, i.path, i.content ?? null]);
  const refusal = async (run: Promise<unknown>): Promise<{ status?: number; kind: unknown; message: string }> => {
    try {
      await run;
    } catch (err) {
      const e = err as { status?: number; payload?: { kind?: unknown }; message: string };
      return { status: e.status, kind: e.payload?.kind, message: e.message };
    }
    throw new Error('expected a refusal');
  };
  const idLine = (text: string | null | undefined): string | null => /^id: (.*)$/m.exec(text ?? '')?.[1] ?? null;

  describe('writeMany', () => {
    it('writes several files as one change: one result per file in order, one entry with one write per changed file', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'docs');
      await files.write(space, 'old.txt', 'old', null, AS);
      await files.write(space, 'same.txt', 'same', null, AS);
      const before = (await entriesOf(repo.workspaceId)).length;
      woken.length = 0;
      told.length = 0;

      const results = await files.writeMany(
        space,
        [
          { path: 'new/a.txt', content: 'A' },
          { path: 'same.txt', content: 'same' },
          { path: 'old.txt', content: 'old, changed' },
          { path: 'b.txt', content: 'B' },
        ],
        null,
        { author: ANN, message: 'Bulk' },
      );
      expect(results).toEqual([
        { created: true, changed: true },
        { created: false, changed: false },
        { created: false, changed: true },
        { created: true, changed: true },
      ]);
      const entries = (await entriesOf(repo.workspaceId)).slice(before);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ kind: 'save', message: 'Bulk', author: ANN, branch: repo.branch, repositoryId: repo.repositoryId });
      expect(items(entries[0]!)).toEqual([
        ['write', 'docs/new/a.txt', 'A'],
        ['write', 'docs/old.txt', 'old, changed'],
        ['write', 'docs/b.txt', 'B'],
      ]);
      expect(woken).toEqual([repo.workspaceId]);
      expect(told).toEqual([[space, ['new/a.txt', 'old.txt', 'b.txt']]]);
      expect((await files.at(space, 'old.txt'))!.content).toBe('old, changed');
      expect((await files.at(space, 'new'))!.kind).toBe('folder');
    });

    it('names the change by its count, or by the one file when exactly one changed, and queues nothing when none did', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, '');
      await files.writeMany(space, [{ path: 'x.txt', content: 'x' }, { path: 'y.txt', content: 'y' }], null, AS);
      await files.writeMany(space, [{ path: 'x.txt', content: 'x' }, { path: 'z.txt', content: 'z' }], null, AS);
      await files.writeMany(space, [{ path: 'x.txt', content: 'x2' }, { path: 'y.txt', content: 'y' }], null, AS);
      woken.length = 0;
      expect(await files.writeMany(space, [{ path: 'x.txt', content: 'x2' }, { path: 'y.txt', content: 'y' }], null, AS)).toEqual([
        { created: false, changed: false },
        { created: false, changed: false },
      ]);
      expect(await files.writeMany(space, [], null, AS)).toEqual([]);
      expect(woken).toEqual([]);
      expect((await entriesOf(repo.workspaceId)).map((e) => e.message)).toEqual(['Update 2 files', 'Add z.txt', 'Update x.txt']);
    });

    it('writes all or none: a file refused anywhere in the call leaves every file as it was, and queues nothing', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      await files.write(space, 'keep.txt', 'keep', null, AS);
      await files.makeFolder(space, 'docs', null, AS);
      const before = await entriesOf(repo.workspaceId);
      woken.length = 0;
      // Refused inside the transaction, after two files were written in it.
      expect(
        await refusal(
          files.writeMany(space, [{ path: 'keep.txt', content: 'changed' }, { path: 'n.txt', content: 'n' }, { path: 'docs', content: 'x' }], null, AS),
        ),
      ).toMatchObject({ kind: 'space-path-is-folder' });
      // Refused before it: a NUL, a size, a path.
      expect(await refusal(files.writeMany(space, [{ path: 'n.txt', content: 'n' }, { path: 'z.txt', content: 'a\0b' }], null, AS))).toMatchObject({
        kind: 'space-file-not-text',
      });
      expect(
        await refusal(files.writeMany(space, [{ path: 'n.txt', content: 'n' }, { path: 'big.txt', content: 'a'.repeat(SPACE_FILE_MAX_BYTES + 1) }], null, AS)),
      ).toMatchObject({ status: 413 });
      expect(await refusal(files.writeMany(space, [{ path: 'n.txt', content: 'n' }, { path: '../x.txt', content: 'x' }], null, AS))).toMatchObject({
        kind: 'node-path-invalid',
      });
      expect((await files.at(space, 'keep.txt'))!.content).toBe('keep');
      expect(await files.at(space, 'n.txt')).toBeNull();
      expect(await entriesOf(repo.workspaceId)).toEqual(before);
      expect(woken).toEqual([]);
    });

    it('a later file at the path of an earlier one is the one that stays, in the node and last in the entry', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      await files.writeMany(space, [{ path: 'twice.txt', content: 'first' }, { path: 'twice.txt', content: 'second' }], null, AS);
      expect((await files.at(space, 'twice.txt'))!.content).toBe('second');
      const [entry] = await entriesOf(repo.workspaceId);
      // The runner writes the items in order: git ends with the later text.
      expect(entry!.items.filter((i) => i.path === 'f/twice.txt').at(-1)!.content).toBe('second');
    });

    it('a space kept in the database needs no author and queues nothing', async () => {
      const space = await newSpace();
      woken.length = 0;
      const { n: before } = (await db.execute(sql`select count(*)::int as n from change_queue`)).rows[0] as { n: number };
      expect(await files.writeMany(space, [{ path: 'a.txt', content: 'a' }, { path: 'b.txt', content: 'b' }], null)).toHaveLength(2);
      expect(woken).toEqual([]);
      expect(((await db.execute(sql`select count(*)::int as n from change_queue`)).rows[0] as { n: number }).n).toBe(before);
    });

    it('without an author, a repository space writes nothing', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      await expect(files.writeMany(space, [{ path: 'a.txt', content: 'a' }], null)).rejects.toThrow(/author/);
      expect(await files.at(space, 'a.txt')).toBeNull();
      expect(await entriesOf(repo.workspaceId)).toEqual([]);
    });
  });

  describe('writeMany in a space kept in the database', () => {
    it('keeps the earlier text of each changed file as a version, and none for an unchanged or new one', async () => {
      const space = await newSpace();
      await files.writeMany(space, [{ path: 'a.txt', content: 'a1' }, { path: 'b.txt', content: 'b1' }], null);
      const a = (await files.at(space, 'a.txt'))!;
      const b = (await files.at(space, 'b.txt'))!;
      expect(
        await files.writeMany(space, [{ path: 'a.txt', content: 'a2' }, { path: 'b.txt', content: 'b1' }, { path: 'c.txt', content: 'c1' }], null),
      ).toEqual([
        { created: false, changed: true },
        { created: false, changed: false },
        { created: true, changed: true },
      ]);
      const kept = await versions.list(a.id);
      expect(kept).toHaveLength(1);
      expect(await versions.get(a.id, kept[0]!.version)).toMatchObject({ content: 'a1', deleted: false });
      expect(await versions.list(b.id)).toEqual([]);
      expect(await versions.list((await files.at(space, 'c.txt'))!.id)).toEqual([]);
    });

    it('writes all or none: a refusal in the transaction leaves the earlier files of the call unwritten, and tells nobody', async () => {
      const space = await newSpace();
      await files.write(space, 'keep.txt', 'keep', null);
      await files.makeFolder(space, 'docs', null);
      told.length = 0;
      expect(
        await refusal(files.writeMany(space, [{ path: 'keep.txt', content: 'changed' }, { path: 'new/n.txt', content: 'n' }, { path: 'docs', content: 'x' }], null)),
      ).toMatchObject({ status: 409, kind: 'space-path-is-folder' });
      expect(
        await refusal(files.writeMany(space, [{ path: 'keep.txt', content: 'changed' }, { path: 'keep.txt/in.txt', content: 'x' }], null)),
      ).toMatchObject({ status: 409, kind: 'space-path-is-file' });
      expect((await files.at(space, 'keep.txt'))!.content).toBe('keep');
      expect(await files.at(space, 'new')).toBeNull();
      expect(await files.at(space, 'new/n.txt')).toBeNull();
      expect(await versions.list((await files.at(space, 'keep.txt'))!.id)).toEqual([]);
      expect(told).toEqual([]);
    });

    it('a later file at the path of an earlier one wins; the result is one per file given', async () => {
      const space = await newSpace();
      const results = await files.writeMany(space, [{ path: 'd.txt', content: 'one' }, { path: 'd.txt', content: 'two' }], null);
      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ created: true, changed: true });
      expect(results[1]!.changed).toBe(true);
      expect((await files.at(space, 'd.txt'))!.content).toBe('two');
      expect((await files.list(space, '')).map((n) => n.path)).toEqual(['d.txt']);
    });

    it('gives a Markdown file its id at its first save, and keeps one it carries', async () => {
      const space = await newSpace();
      const name = `fresh-${hex()}`;
      const own = `own-${hex()}`;
      await files.writeMany(space, [{ path: `${name}.md`, content: '# Fresh\n' }, { path: 'carries.md', content: `---\nid: ${own}\n---\n# Own\n` }, { path: 'plain.txt', content: 'no id' }], null);
      const fresh = (await files.at(space, `${name}.md`))!;
      expect(fresh.publicId).toBe(name);
      expect(fresh.content).toBe(`---\nid: ${name}\n---\n# Fresh\n`);
      expect((await files.at(space, 'carries.md'))!.publicId).toBe(own);
      expect((await files.at(space, 'plain.txt'))!).toMatchObject({ publicId: null, content: 'no id' });
    });
  });

  describe('a Markdown id', () => {
    it('is given from the file name on the first save, in the text, the node and the queued item', async () => {
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      const name = `page-${hex()}`;
      await files.write(space, `${name}.md`, '# Page\n', null, AS);
      const node = (await files.at(space, `${name}.md`))!;
      expect(node.publicId).toBe(name);
      expect(idLine(node.content)).toBe(name);
      const [entry] = await entriesOf(repo.workspaceId);
      expect(entry!.items[0]!.content).toBe(node.content);
    });

    it('another node already has: numbered 2, then 3, in the text, the node and the queued item', async () => {
      const id = `one-${hex()}`;
      const text = `---\nid: ${id}\n---\n# One\n`;
      await files.write(await newSpace(), 'first.md', text, null);
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      await files.write(space, 'second.md', text, null, AS);
      await files.write(space, 'third.md', text, null, AS);
      const second = (await files.at(space, 'second.md'))!;
      const third = (await files.at(space, 'third.md'))!;
      expect([second.publicId, idLine(second.content)]).toEqual([`${id}2`, `${id}2`]);
      expect([third.publicId, idLine(third.content)]).toEqual([`${id}3`, `${id}3`]);
      expect(second.content).toBe(`---\nid: ${id}2\n---\n# One\n`);
      const entries = await entriesOf(repo.workspaceId);
      expect(entries.map((e) => e.items[0]!.content)).toEqual([second.content, third.content]);
    });

    it('is kept when a file that holds it is overwritten with it', async () => {
      const id = `kept-${hex()}`;
      await files.write(await newSpace(), 'a.md', `---\nid: ${id}\n---\n`, null);
      const space = await newSpace();
      await files.write(space, 'b.md', `---\nid: ${id}\n---\nB\n`, null);
      expect((await files.at(space, 'b.md'))!.publicId).toBe(`${id}2`);
      await files.write(space, 'b.md', `---\nid: ${id}2\n---\nB again\n`, null);
      expect((await files.at(space, 'b.md'))!.publicId).toBe(`${id}2`);
      // The first holder overwritten with its own id keeps it too.
      const first = await newSpace();
      await files.write(first, 'c.md', `---\nid: ${id}-c\n---\n`, null);
      await files.write(first, 'c.md', `---\nid: ${id}-c\n---\nmore\n`, null);
      expect((await files.at(first, 'c.md'))!.publicId).toBe(`${id}-c`);
    });

    it('is kept when a numbered file is saved again with text that has no id', async () => {
      // An agent's write_file sends the page without its frontmatter: the id it was given must not move.
      const name = `notes-${hex()}`;
      await files.write(await newSpace(), `${name}.md`, '# Theirs\n', null);
      const space = await newSpace();
      await files.write(space, `${name}.md`, '# Mine\n', null);
      expect((await files.at(space, `${name}.md`))!.publicId).toBe(`${name}2`);
      await files.write(space, `${name}.md`, '# Mine, again\n', null);
      await files.write(space, `${name}.md`, '# Mine, once more\n', null);
      const node = (await files.at(space, `${name}.md`))!;
      expect(node.publicId).toBe(`${name}2`);
      expect(idLine(node.content)).toBe(`${name}2`);
    });

    it('past 1,000 is refused, and nothing is written or queued', async () => {
      const id = `full-${hex()}`;
      const holder = await newSpace();
      const taken = [{ path: 'p.md', content: `---\nid: ${id}\n---\n` }];
      for (let n = 2; n <= 1000; n++) taken.push({ path: `p${n}.md`, content: `---\nid: ${id}${n}\n---\n` });
      await files.writeMany(holder, taken, null);
      expect((await nodes.byPublicId(`${id}1000`))).not.toBeNull();
      const repo = await newRepository();
      const space = await newSpace(repo, 'f');
      const refused = await refusal(files.write(space, 'q.md', `---\nid: ${id}\n---\n`, null, AS));
      expect(refused.message).toMatch(/id/i);
      expect(await files.at(space, 'q.md')).toBeNull();
      expect(await entriesOf(repo.workspaceId)).toEqual([]);
    }, 60_000);

    it('numbered at once by writers in two repositories: each gets a free one, none is refused', async () => {
      const id = `race-${hex()}`;
      const text = `---\nid: ${id}\n---\n`;
      await files.write(await newSpace(), 'first.md', text, null);
      const spaces = await Promise.all(Array.from({ length: 4 }, async () => newSpace(await newRepository(), 'f')));
      const settled = await Promise.allSettled(spaces.map((space) => files.write(space, 'page.md', text, null, AS)));
      expect(settled.map((s) => (s.status === 'rejected' ? String((s.reason as Error).message) : 'ok'))).toEqual(['ok', 'ok', 'ok', 'ok']);
      const ids = await Promise.all(spaces.map(async (space) => (await files.at(space, 'page.md'))!.publicId));
      expect(new Set(ids).size).toBe(4);
    });

    it('a text within the size limit as sent is kept, though its numbered id makes it longer (bdcbc38d1)', async () => {
      const id = `big-${hex()}`;
      await files.write(await newSpace(), 'a.md', `---\nid: ${id}\n---\n`, null);
      const head = `---\nid: ${id}\n---\n`;
      const text = head + 'a'.repeat(SPACE_FILE_MAX_BYTES - Buffer.byteLength(head));
      expect(Buffer.byteLength(text)).toBe(SPACE_FILE_MAX_BYTES);
      const space = await newSpace();
      await expect(files.write(space, 'b.md', text, null)).resolves.toMatchObject({ created: true });
      const kept = (await files.at(space, 'b.md'))!;
      // The limit is judged on what was sent; the id it was given is the next free number.
      expect(kept.content).toBe(text.replace(`id: ${id}\n`, `id: ${id}2\n`));
      expect(kept.sizeBytes).toBe(SPACE_FILE_MAX_BYTES + 1);
      // One byte more than the limit, as sent, is still refused.
      await expect(files.write(space, 'c.md', `${text}a`, null)).rejects.toMatchObject({ status: 413 });
    });
  });
});
