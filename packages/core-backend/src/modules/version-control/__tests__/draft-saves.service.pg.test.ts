import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DraftSavesService } from '../draft-saves.service.js';
import { changeQueue, type Database } from '../../database/index.js';

/**
 * The saves of a draft with no checkout, held as entries of the one change
 * queue until a bundle commits them (plan D35): the saves of one draft by one
 * author are one entry, each file an item; a draft reads, for each file, its
 * latest item not in a commit yet; a bundle removes only the saves it
 * committed and those before them. Runs where `TEST_DATABASE_URL` names a server.
 */

const BLOB_A = 'a'.repeat(40);
const BLOB_B = 'b'.repeat(40);
const BLOB_C = 'c'.repeat(40);
const WS = 'ann%2Fdraft';
const ANN = { authorEmail: 'Ann@X.io', authorName: 'Ann' };
const BOB = { authorEmail: 'bob@x.io', authorName: 'Bob' };

type Row = { id: number; status: string; kind: string; branch: string; items: number };

describe.skipIf(!PG_ADMIN_URL)('DraftSavesService', () => {
  let db: Database;
  let close: () => Promise<void>;
  let saves: DraftSavesService;

  /** The workspace's entries in the queue, oldest first, with how many items each holds. */
  const entriesOf = async (ws: string): Promise<Row[]> =>
    (await db.execute(sql`select q.id::int as id, q.status, q.kind, q.branch, (select count(*)::int from change_queue_items i where i.queue_id = q.id) as items
                          from change_queue q where q.workspace_id = ${ws} order by q.id`)).rows as Row[];

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('draft_saves'));
    saves = new DraftSavesService(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('keeps the latest save of each file, with who made it, and a new id per save', async () => {
    await saves.record({ workspaceId: WS, branch: 'ann/draft', path: 'Plan.md', blobId: BLOB_A, mode: '100644', ...ANN });
    const first = await saves.saveAt(WS, 'Plan.md');
    expect(first).toMatchObject({ path: 'Plan.md', blobId: BLOB_A, mode: '100644', authorEmail: 'ann@x.io', authorName: 'Ann' });
    expect(first!.saveId).toMatch(/^\d+:0$/);

    // Bob saves the same file: one save read, his content and his name, a new save id.
    await saves.record({ workspaceId: WS, branch: 'ann/draft', path: 'Plan.md', blobId: BLOB_B, mode: '100755', ...BOB });
    const second = await saves.saveAt(WS, 'Plan.md');
    expect(second).toMatchObject({ blobId: BLOB_B, mode: '100755', authorEmail: 'bob@x.io', authorName: 'Bob' });
    expect(second!.saveId).not.toBe(first!.saveId);

    // A removal, and a second file; the decoded spelling of the id is the same draft.
    await saves.record({ workspaceId: 'ann/draft', branch: 'ann/draft', path: 'Old.md', blobId: null, mode: null, ...ANN });
    expect((await saves.savesOf(WS)).map((s) => [s.path, s.blobId, s.mode])).toEqual([
      ['Old.md', null, null],
      ['Plan.md', BLOB_B, '100755'],
    ]);
    // Three saves, three waiting entries of kind `save` on the draft's workspace and branch.
    const entries = await entriesOf(WS);
    expect(entries.map((e) => [e.kind, e.status, e.branch, e.items])).toEqual([
      ['save', 'waiting', 'ann/draft', 1],
      ['save', 'waiting', 'ann/draft', 1],
      ['save', 'waiting', 'ann/draft', 1],
    ]);
    const [removal] = (await db.execute(sql`select operation, blob_id, mode from change_queue_items where queue_id = ${entries[2]!.id}`)).rows;
    expect(removal).toEqual({ operation: 'delete', blob_id: null, mode: null });
    // The author is sealed at rest: asked of the stored text in the database.
    const [raw] = (await db.execute(
      sql`select position('bob' in author_email) > 0 as plain_email, position('Bob' in author_name) > 0 as plain_name from change_queue where id = ${entries[1]!.id}`,
    )).rows as Array<{ plain_email: boolean; plain_name: boolean }>;
    expect(raw).toEqual({ plain_email: false, plain_name: false });
    // The savedAt is the entry's created_at.
    const [stamp] = await db.select({ at: changeQueue.createdAt }).from(changeQueue).where(sql`${changeQueue.id} = ${entries[1]!.id}`);
    expect(second!.savedAt.getTime()).toBe(stamp!.at.getTime());
  });

  it('records the saves of one draft by one author as one entry, of two authors as two, all or none', async () => {
    const ws = 'fay%2Fdraft';
    const at = { workspaceId: ws, branch: 'fay/draft' };
    await saves.recordMany([
      { ...at, path: 'From.md', blobId: null, mode: null, ...ANN, baseBlobId: BLOB_C },
      { ...at, path: 'To.md', blobId: BLOB_C, mode: '100644', ...ANN },
      { ...at, path: 'Bob.md', blobId: BLOB_A, mode: '100644', ...BOB },
      // The same person spelled with another case of the address is the same author.
      { ...at, path: 'Third.md', blobId: BLOB_B, mode: '100644', authorEmail: 'ann@x.io', authorName: 'Ann' },
    ]);
    const entries = await entriesOf(ws);
    expect(entries.map((e) => e.items)).toEqual([3, 1]);
    const items = (await db.execute(sql`select queue_id::int as q, seq, operation, path, blob_id, mode, base_blob_id from change_queue_items
                                         where queue_id in (${entries[0]!.id}, ${entries[1]!.id}) order by queue_id, seq`)).rows;
    expect(items).toEqual([
      { q: entries[0]!.id, seq: 0, operation: 'delete', path: 'From.md', blob_id: null, mode: null, base_blob_id: BLOB_C },
      { q: entries[0]!.id, seq: 1, operation: 'write', path: 'To.md', blob_id: BLOB_C, mode: '100644', base_blob_id: null },
      { q: entries[0]!.id, seq: 2, operation: 'write', path: 'Third.md', blob_id: BLOB_B, mode: '100644', base_blob_id: null },
      { q: entries[1]!.id, seq: 0, operation: 'write', path: 'Bob.md', blob_id: BLOB_A, mode: '100644', base_blob_id: null },
    ]);
    expect((await saves.savesOf(ws)).map((s) => [s.path, s.authorName, s.saveId])).toEqual([
      ['Bob.md', 'Bob', `${entries[1]!.id}:0`],
      ['From.md', 'Ann', `${entries[0]!.id}:0`],
      ['Third.md', 'Ann', `${entries[0]!.id}:2`],
      ['To.md', 'Ann', `${entries[0]!.id}:1`],
    ]);

    // One save the commit could not hold: none of them is recorded.
    await expect(saves.recordMany([
      { ...at, path: 'Fine.md', blobId: BLOB_A, mode: '100644', ...ANN },
      { ...at, path: '../escape.md', blobId: BLOB_A, mode: '100644', ...BOB },
    ])).rejects.toThrow(/repository root/);
    expect(await entriesOf(ws)).toHaveLength(2);
    expect(await saves.saveAt(ws, 'Fine.md')).toBeNull();
    await saves.recordMany([]);
    expect(await entriesOf(ws)).toHaveLength(2);
  });

  it("keeps a bot's saves apart by the person behind it, and names that person", async () => {
    const ws = 'bot%2Fdraft';
    const bot = { workspaceId: ws, branch: 'bot/draft', authorEmail: 'scribe@agent.hexis', authorName: 'Scribe' };
    await saves.recordMany([
      { ...bot, path: 'A.md', blobId: BLOB_A, mode: '100644', madeBy: { name: 'Ann', email: 'Ann@X.io' } },
      { ...bot, path: 'B.md', blobId: BLOB_B, mode: '100644', madeBy: { name: 'Bob', email: 'bob@x.io' } },
      { ...bot, path: 'C.md', blobId: BLOB_C, mode: '100644' },
    ]);
    expect((await entriesOf(ws)).map((e) => e.items)).toEqual([1, 1, 1]);
    const byPath = Object.fromEntries((await saves.savesOf(ws)).map((s) => [s.path, s]));
    expect(byPath['A.md']).toMatchObject({ authorEmail: 'scribe@agent.hexis', authorName: 'Scribe', madeBy: { name: 'Ann' } });
    expect(byPath['B.md']!.madeBy).toEqual({ name: 'Bob', email: 'bob@x.io' });
    expect(byPath['C.md']!.madeBy).toBeUndefined();
  });

  it('removes only the saves a bundle committed: one saved again meanwhile stays', async () => {
    const ws = 'bob%2Fdraft';
    await saves.record({ workspaceId: ws, branch: 'bob/draft', path: 'A.md', blobId: BLOB_A, mode: '100644', ...BOB });
    await saves.record({ workspaceId: ws, branch: 'bob/draft', path: 'B.md', blobId: BLOB_A, mode: '100644', ...BOB });
    const bundled = await saves.savesOf(ws);
    // B.md is saved again while the bundle is made.
    await saves.record({ workspaceId: ws, branch: 'bob/draft', path: 'B.md', blobId: BLOB_B, mode: '100644', ...BOB });
    expect(await saves.removeBundled(ws, bundled.map((s) => ({ path: s.path, saveId: s.saveId })))).toBe(2);
    expect((await saves.savesOf(ws)).map((s) => [s.path, s.blobId])).toEqual([['B.md', BLOB_B]]);
    // The two committed entries are applied and hold nothing; the later one waits.
    expect((await entriesOf(ws)).map((e) => [e.status, e.items])).toEqual([['applied', 0], ['applied', 0], ['waiting', 1]]);
    const [stamped] = (await db.execute(sql`select count(*)::int as n from change_queue where workspace_id = ${ws} and status = 'applied' and applied_at is not null`)).rows;
    expect(stamped).toEqual({ n: 2 });
    expect(await saves.removeBundled(ws, [])).toBe(0);
    // A save named again, or named by an id that is not one, removes nothing.
    expect(await saves.removeBundled(ws, bundled.map((s) => ({ path: s.path, saveId: s.saveId })))).toBe(0);
    expect(await saves.removeBundled(ws, [{ path: 'B.md', saveId: 'not-a-save' }])).toBe(0);
    expect((await saves.savesOf(ws)).map((s) => s.blobId)).toEqual([BLOB_B]);
  });

  it('removes, with the save a bundle names, the earlier saves of the same file and no other file', async () => {
    const ws = 'gus%2Fdraft';
    const at = { workspaceId: ws, branch: 'gus/draft', mode: '100644' as const, ...ANN };
    await saves.recordMany([{ ...at, path: 'A.md', blobId: BLOB_A }, { ...at, path: 'K.md', blobId: BLOB_A }]);
    await saves.record({ ...at, path: 'A.md', blobId: BLOB_B });
    await saves.record({ ...at, path: 'A.md', blobId: BLOB_C });
    const [a] = await saves.savesOf(ws);
    expect(a!.blobId).toBe(BLOB_C);
    // Only A.md is named: K.md, in the first entry with A.md's oldest save, stays.
    expect(await saves.removeBundled(ws, [{ path: 'A.md', saveId: a!.saveId }])).toBe(1);
    expect((await saves.savesOf(ws)).map((s) => [s.path, s.blobId])).toEqual([['K.md', BLOB_A]]);
    expect((await entriesOf(ws)).map((e) => [e.status, e.items])).toEqual([['waiting', 1], ['applied', 0], ['applied', 0]]);
  });

  it('names an earlier save of a file saved again since: removes it and the ones before, keeps the later', async () => {
    const ws = 'hal%2Fdraft';
    const at = { workspaceId: ws, branch: 'hal/draft', path: 'H.md', mode: '100644' as const, ...ANN };
    await saves.record({ ...at, blobId: BLOB_A });
    await saves.record({ ...at, blobId: BLOB_B });
    const [middle] = await saves.savesOf(ws);
    await saves.record({ ...at, blobId: BLOB_C });
    expect(await saves.removeBundled(ws, [{ path: 'H.md', saveId: middle!.saveId }])).toBe(1);
    expect((await saves.savesOf(ws)).map((s) => s.blobId)).toEqual([BLOB_C]);
    expect((await entriesOf(ws)).map((e) => e.status)).toEqual(['applied', 'applied', 'waiting']);
  });

  it('keeps what a file held before its first save through the saves that follow, and starts again once the saves are gone', async () => {
    const ws = 'eve%2Fdraft';
    const save = (blobId: string | null, baseBlobId: string | null) =>
      saves.record({ workspaceId: ws, branch: 'eve/draft', path: 'E.md', blobId, mode: blobId === null ? null : '100644', ...ANN, baseBlobId });
    const base = async () => (await saves.saveAt(ws, 'E.md'))!.baseBlobId;
    await save(BLOB_A, BLOB_C);
    expect(await base()).toBe(BLOB_C);
    // A second save was made over the first; what the draft read before either is still the first's to say.
    await save(BLOB_B, BLOB_A);
    await save(null, BLOB_B);
    expect(await base()).toBe(BLOB_C);
    expect((await saves.savesOf(ws)).map((s) => s.baseBlobId)).toEqual([BLOB_C]);
    // Gone: the next save of the file says what it was made over afresh, a new file included.
    await saves.forget(ws, 'E.md');
    await save(BLOB_A, null);
    expect(await base()).toBeNull();
  });

  it('forgets every unsettled save of a file, across entries, and settles the entries it empties', async () => {
    const ws = 'ida%2Fdraft';
    const at = { workspaceId: ws, branch: 'ida/draft', mode: '100644' as const };
    await saves.recordMany([{ ...at, path: 'F.md', blobId: BLOB_A, ...ANN }, { ...at, path: 'G.md', blobId: BLOB_A, ...ANN }]);
    await saves.record({ ...at, path: 'F.md', blobId: BLOB_B, ...BOB });
    await saves.forget(ws, 'F.md');
    expect((await saves.savesOf(ws)).map((s) => s.path)).toEqual(['G.md']);
    expect((await entriesOf(ws)).map((e) => [e.status, e.items])).toEqual([['waiting', 1], ['applied', 0]]);
    // Of the same path on another draft, nothing goes.
    await saves.record({ ...at, workspaceId: 'ida%2Fother', branch: 'ida/other', path: 'G.md', blobId: BLOB_C, ...ANN });
    await saves.forget(ws, 'G.md');
    expect(await saves.savesOf(ws)).toEqual([]);
    expect((await saves.savesOf('ida%2Fother')).map((s) => s.blobId)).toEqual([BLOB_C]);
    await saves.forget(ws, 'Nothing.md');
  });

  it('reads saves of entries left failed, in conflict or being applied, and none of applied entries or of other kinds', async () => {
    const ws = 'jo%2Fdraft';
    for (const [path, status] of [['W.md', 'waiting'], ['F.md', 'failed'], ['C.md', 'conflict'], ['P.md', 'applying'], ['D.md', 'applied']] as const) {
      await saves.record({ workspaceId: ws, branch: 'jo/draft', path, blobId: BLOB_A, mode: '100644', ...ANN });
      await db.execute(sql`update change_queue set status = ${status} where id = (select max(id) from change_queue where workspace_id = ${ws})`);
    }
    await db.execute(sql`update change_queue set kind = 'merge' where id = (select id from change_queue where workspace_id = ${ws} and status = 'waiting')`);
    expect((await saves.savesOf(ws)).map((s) => s.path)).toEqual(['C.md', 'F.md', 'P.md']);
  });

  it("answers no saves for a workspace that is not a draft's, and leaves its entries to the runner", async () => {
    const main = '~primary~main';
    const isDraft = (ws: string) => ws !== main;
    const scoped = new DraftSavesService(db, isDraft);
    await scoped.record({ workspaceId: main, branch: main, path: 'Main.md', blobId: BLOB_A, mode: '100644', ...ANN });
    expect(await scoped.savesOf(main)).toEqual([]);
    expect(await scoped.saveAt(main, 'Main.md')).toBeNull();
    expect(await scoped.draftsWithSavesOlderThan(-60_000)).not.toContainEqual({ workspaceId: main, branch: main });
    // Its blob is still kept: a file that is not text waits there for its commit.
    expect(await scoped.contentIds()).toContain(BLOB_A);
  });

  it("keeps the content of every unsettled entry, of drafts and default branches, of the repository asked for", async () => {
    const fresh = await openMigratedScratchDb('draft_saves_content');
    try {
      const s = new DraftSavesService(fresh.db);
      const blob = (n: number) => String(n).repeat(40);
      await s.record({ workspaceId: '~primary~ann%2Fdraft', branch: '~primary~ann/draft', path: 'A.md', blobId: blob(1), mode: '100644', ...ANN });
      await s.record({ workspaceId: '~primary~main', branch: '~primary~main', path: 'Pic.png', blobId: blob(2), mode: '100644', ...ANN });
      await s.record({ workspaceId: '~docs~ann%2Fdraft', branch: '~docs~ann/draft', path: 'D.md', blobId: blob(3), mode: '100644', ...ANN });
      await s.record({ workspaceId: '~primary~ann%2Fdraft', branch: '~primary~ann/draft', path: 'Gone.md', blobId: null, mode: null, ...ANN });
      await s.record({ workspaceId: '~primary~bo%2Fdraft', branch: '~primary~bo/draft', path: 'Done.md', blobId: blob(4), mode: '100644', ...ANN });
      const [done] = await s.savesOf('~primary~bo%2Fdraft');
      await s.removeBundled('~primary~bo%2Fdraft', [{ path: 'Done.md', saveId: done!.saveId }]);
      expect((await s.contentIds()).sort()).toEqual([blob(1), blob(2), blob(3)]);
      expect((await s.contentIds('primary')).sort()).toEqual([blob(1), blob(2)]);
      expect(await s.contentIds('docs')).toEqual([blob(3)]);
      expect(await s.contentIds('none')).toEqual([]);
    } finally {
      await fresh.close();
    }
  });

  it('names the drafts with a save older than a moment, for the bundler', async () => {
    const ws = 'cy%2Fdraft';
    await saves.record({ workspaceId: ws, branch: 'cy/draft', path: 'C.md', blobId: BLOB_A, mode: '100644', ...ANN });
    // By the database's own clock, which also stamps the save: a minute old it is not, older than "a second from now" it is.
    expect(await saves.draftsWithSavesOlderThan(60_000)).not.toContainEqual({ workspaceId: ws, branch: 'cy/draft' });
    expect(await saves.draftsWithSavesOlderThan(-1_000)).toContainEqual({ workspaceId: ws, branch: 'cy/draft' });
    await db.execute(sql`update change_queue set created_at = now() - interval '5 minutes' where workspace_id = ${ws}`);
    expect(await saves.draftsWithSavesOlderThan(180_000)).toContainEqual({ workspaceId: ws, branch: 'cy/draft' });
    // Once bundled, the draft is not named again.
    const [save] = await saves.savesOf(ws);
    await saves.removeBundled(ws, [{ path: 'C.md', saveId: save!.saveId }]);
    expect(await saves.draftsWithSavesOlderThan(-1_000)).not.toContainEqual({ workspaceId: ws, branch: 'cy/draft' });
  });

  it('keeps every save of two writers saving one file at once, and reads the last recorded', async () => {
    const ws = 'kim%2Fdraft';
    const blobs = Array.from({ length: 20 }, (_, n) => n.toString(16).padStart(40, '0'));
    await Promise.all(blobs.map((blobId, n) =>
      saves.record({ workspaceId: ws, branch: 'kim/draft', path: 'Same.md', blobId, mode: '100644', ...(n % 2 ? ANN : BOB) })));
    const entries = await entriesOf(ws);
    expect(entries).toHaveLength(20);
    expect(entries.every((e) => e.status === 'waiting' && e.items === 1)).toBe(true);
    const last = entries[entries.length - 1]!;
    const [[lastBlob]] = [(await db.execute(sql`select blob_id from change_queue_items where queue_id = ${last.id}`)).rows.map((r) => (r as { blob_id: string }).blob_id)];
    const read = await saves.savesOf(ws);
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ blobId: lastBlob, saveId: `${last.id}:0` });
    expect(await saves.removeBundled(ws, [{ path: 'Same.md', saveId: read[0]!.saveId }])).toBe(1);
    expect((await entriesOf(ws)).every((e) => e.status === 'applied' && e.items === 0)).toBe(true);
  });

  it('never removes a save that lands while the bundle removes what it committed', async () => {
    for (let round = 0; round < 15; round++) {
      const ws = `race${round}%2Fdraft`;
      const at = { workspaceId: ws, branch: `race${round}/draft`, path: 'R.md', mode: '100644' as const, ...ANN };
      await saves.record({ ...at, blobId: BLOB_A });
      await saves.record({ ...at, path: 'S.md', blobId: BLOB_A });
      const bundled = await saves.savesOf(ws);
      await Promise.all([
        saves.removeBundled(ws, bundled.map((s) => ({ path: s.path, saveId: s.saveId }))),
        saves.record({ ...at, blobId: BLOB_B }),
        saves.record({ ...at, path: 'S.md', blobId: BLOB_C, ...BOB }),
      ]);
      expect((await saves.savesOf(ws)).map((s) => [s.path, s.blobId])).toEqual([['R.md', BLOB_B], ['S.md', BLOB_C]]);
      // No entry is left unsettled without a file, none settled with one.
      for (const e of await entriesOf(ws)) expect(e.status === 'applied').toBe(e.items === 0);
    }
  });

  it('refuses a save the commit could not hold', async () => {
    const base = { workspaceId: WS, branch: 'ann/draft', ...ANN };
    await expect(saves.record({ ...base, path: 'X.md', blobId: BLOB_A, mode: null })).rejects.toThrow(/content and a mode/);
    await expect(saves.record({ ...base, path: 'X.md', blobId: null, mode: '100644' })).rejects.toThrow(/content and a mode/);
    await expect(saves.record({ ...base, path: 'X.md', blobId: BLOB_A, mode: '100666' as never })).rejects.toThrow(/mode/);
    for (const path of ['', '/abs.md', 'a/../b.md', 'a\\b.md', 'dir/', './x.md']) {
      await expect(saves.record({ ...base, path, blobId: BLOB_A, mode: '100644' })).rejects.toThrow(/repository root/);
    }
    expect(await saves.saveAt(WS, 'X.md')).toBeNull();
    // The queue refuses an item that is no operation it knows, of any writer.
    const [entry] = await entriesOf(WS);
    const refused = await db
      .execute(sql`insert into change_queue_items (queue_id, seq, operation, path) values (${entry!.id}, 99, 'chmod', 'x.md')`)
      .then(() => null, (err: Error & { cause?: { constraint?: string } }) => err.cause?.constraint);
    expect(refused).toBe('change_queue_items_operation');
  });

  it('has no table draft_saves any more', async () => {
    const [found] = (await db.execute(sql`select to_regclass('public.draft_saves') is null as gone`)).rows;
    expect(found).toEqual({ gone: true });
  });
});
