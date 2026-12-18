import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DraftReviewLedger } from '../draft-review-ledger.js';

/**
 * The review ledger of a draft with no checkout, on its table: what a file
 * was before an agent first changed it, kept until its person confirms it.
 * Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('DraftReviewLedger', () => {
  let db: Database;
  let close: () => Promise<void>;
  const WS = 'ann%2Fdraft';

  /** Content kept by a made-up id, as the repository keeps it by its own. */
  function content() {
    const held = new Map<string, Buffer>();
    return {
      held,
      put: async (bytes: Buffer) => {
        const id = `id-of:${bytes.toString()}`;
        held.set(id, bytes);
        return id;
      },
      get: async (id: string) => held.get(id)!,
    };
  }

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('draft_review_ledger'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('keeps what a file was before its first change, only for files the review shows, and per draft', async () => {
    const store = content();
    const ledger = new DraftReviewLedger(db, store);
    await ledger.noteBefore(WS, [
      { path: 'Guide.md', before: Buffer.from('as it was') },
      { path: 'New.md', before: null },
      { path: 'data.csv', before: Buffer.from('not shown') },
    ]);
    // A second change of the same files, and a first of another: the rows that are there stand.
    await ledger.noteBefore(WS, [
      { path: 'Guide.md', before: Buffer.from('after the first change') },
      { path: 'New.md', before: Buffer.from('after the first change') },
      { path: 'Team/Notes.md', before: Buffer.from('notes') },
    ]);
    // Either spelling of the draft's id is the one draft; another draft is another.
    await ledger.noteBefore('bob%2Fdraft', [{ path: 'Guide.md', before: Buffer.from("bob's") }]);

    const rows = await ledger.rows('ann/draft');
    expect([...rows.keys()].sort()).toEqual(['Guide.md', 'New.md', 'Team/Notes.md']);
    expect(rows.get('New.md')!.blobId).toBeNull();
    expect(rows.get('Guide.md')!.notedAt).toBeInstanceOf(Date);
    expect((await ledger.before(WS, 'Guide.md'))!.before!.toString()).toBe('as it was');
    expect(await ledger.before(WS, 'New.md')).toEqual({ before: null });
    expect(await ledger.before(WS, 'data.csv')).toBeUndefined();
    expect((await ledger.bytesOf(rows.get('Team/Notes.md')!.blobId!, WS)).toString()).toBe('notes');
    // Content is put once per row made, never for a file that had one.
    expect([...store.held.keys()].sort()).toEqual(["id-of:as it was", "id-of:bob's", 'id-of:notes']);
  });

  it('keeps the row of a file an agent changed again after the review read it, and removes the ones it did not', async () => {
    const ledger = new DraftReviewLedger(db, content());
    const ws = 'eve%2Fdraft';
    await ledger.noteBefore(ws, [
      { path: 'Seen.md', before: Buffer.from('before') },
      { path: 'Again.md', before: Buffer.from('before') },
    ]);
    // The review reads both files now...
    const asOf = await ledger.clock();
    await new Promise((r) => setTimeout(r, 20));
    // ...and an agent saves one of them again before the review confirms.
    await ledger.noteBefore(ws, [{ path: 'Again.md', before: Buffer.from('what the person saw') }]);

    await ledger.confirm(ws, ['Seen.md', 'Again.md'], asOf);
    expect([...(await ledger.rows(ws)).keys()]).toEqual(['Again.md']);
    // Its row still holds what the file was before the first change: the whole change is shown again.
    expect((await ledger.before(ws, 'Again.md'))!.before!.toString()).toBe('before');
    // A person's own save confirms the file whatever came before.
    await ledger.confirm(ws, ['Again.md']);
    expect((await ledger.rows(ws)).size).toBe(0);
  });

  it('removes the rows a person confirms: by path, below a folder, and all of a draft, and no other', async () => {
    const ledger = new DraftReviewLedger(db, content());
    const ws = 'cat%2Fdraft';
    const files = ['a.md', 'Team/b.md', 'Team/deep/c.md', 'Team%/d.md', 'Teams/e.md', 'Team.md'];
    await ledger.noteBefore(ws, files.map((path) => ({ path, before: null })));
    await ledger.noteBefore('dan%2Fdraft', [{ path: 'Team/b.md', before: null }]);

    await ledger.confirm(ws, ['a.md', 'not-there.md']);
    await ledger.confirm(ws, []);
    expect([...(await ledger.rows(ws)).keys()].sort()).toEqual(['Team%/d.md', 'Team.md', 'Team/b.md', 'Team/deep/c.md', 'Teams/e.md']);

    // A folder: every file below it, and nothing that only starts with its name.
    await ledger.confirmUnder(ws, 'Team');
    expect([...(await ledger.rows(ws)).keys()].sort()).toEqual(['Team%/d.md', 'Team.md', 'Teams/e.md']);
    // A name with a wildcard character is that name.
    await ledger.confirmUnder(ws, 'Team%');
    expect([...(await ledger.rows(ws)).keys()].sort()).toEqual(['Team.md', 'Teams/e.md']);
    await ledger.confirmUnder(ws, 'Team.md');
    expect([...(await ledger.rows(ws)).keys()]).toEqual(['Teams/e.md']);

    await ledger.clear(ws);
    expect((await ledger.rows(ws)).size).toBe(0);
    expect((await ledger.rows('dan%2Fdraft')).size).toBe(1);
  });
});
