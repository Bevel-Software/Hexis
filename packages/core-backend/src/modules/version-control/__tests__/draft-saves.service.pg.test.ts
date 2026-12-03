import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DraftSavesService } from '../draft-saves.service.js';
import { draftSaves, type Database } from '../../database/index.js';

/**
 * The saves of a draft with no checkout, held in `draft_saves` until a bundle
 * commits them: one row per file, the latest save; a bundle removes only the
 * saves it committed. Runs where `TEST_DATABASE_URL` names a server.
 */

const BLOB_A = 'a'.repeat(40);
const BLOB_B = 'b'.repeat(40);
const WS = 'ann%2Fdraft';
const ANN = { authorEmail: 'Ann@X.io', authorName: 'Ann' };
const BOB = { authorEmail: 'bob@x.io', authorName: 'Bob' };

describe.skipIf(!PG_ADMIN_URL)('DraftSavesService', () => {
  let db: Database;
  let close: () => Promise<void>;
  let saves: DraftSavesService;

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

    // Bob saves the same file: one row, his content and his name, a new save id.
    await saves.record({ workspaceId: WS, branch: 'ann/draft', path: 'Plan.md', blobId: BLOB_B, mode: '100755', ...BOB });
    const second = await saves.saveAt(WS, 'Plan.md');
    expect(second).toMatchObject({ blobId: BLOB_B, mode: '100755', authorEmail: 'bob@x.io', authorName: 'Bob' });
    expect(second!.saveId).not.toBe(first!.saveId);

    // A removal, and a second file; the decoded spelling of the id is the same draft.
    await saves.record({ workspaceId: 'ann/draft', branch: 'ann/draft', path: 'Old.md', blobId: null, mode: null, ...ANN });
    expect((await saves.savesOf(WS)).map((s) => [s.path, s.blobId])).toEqual([
      ['Old.md', null],
      ['Plan.md', BLOB_B],
    ]);
    // The author is sealed at rest, as in pending_commits: asked of the stored
    // text in the database (a result's sealed values are opened on the way out).
    const [raw] = (await db.execute(
      sql`select position('bob' in author_email) > 0 as plain_email, position('Bob' in author_name) > 0 as plain_name from draft_saves where path = 'Plan.md'`,
    )).rows as Array<{ plain_email: boolean; plain_name: boolean }>;
    expect(raw).toEqual({ plain_email: false, plain_name: false });
  });

  it('removes only the saves a bundle committed: one saved again meanwhile stays', async () => {
    const ws = 'bob%2Fdraft';
    await saves.record({ workspaceId: ws, branch: 'bob/draft', path: 'A.md', blobId: BLOB_A, mode: '100644', ...BOB });
    await saves.record({ workspaceId: ws, branch: 'bob/draft', path: 'B.md', blobId: BLOB_A, mode: '100644', ...BOB });
    const bundled = await saves.savesOf(ws);
    // B.md is saved again while the bundle is made.
    await saves.record({ workspaceId: ws, branch: 'bob/draft', path: 'B.md', blobId: BLOB_B, mode: '100644', ...BOB });
    expect(await saves.removeBundled(ws, bundled.map((s) => ({ path: s.path, saveId: s.saveId })))).toBe(1);
    expect((await saves.savesOf(ws)).map((s) => [s.path, s.blobId])).toEqual([['B.md', BLOB_B]]);
    expect(await saves.removeBundled(ws, [])).toBe(0);
  });

  it('keeps what a file held before its first save through the saves that follow, and starts again once the row is gone', async () => {
    const ws = 'eve%2Fdraft';
    const save = (blobId: string | null, baseBlobId: string | null) =>
      saves.record({ workspaceId: ws, branch: 'eve/draft', path: 'E.md', blobId, mode: blobId === null ? null : '100644', ...ANN, baseBlobId });
    const base = async () => (await saves.saveAt(ws, 'E.md'))!.baseBlobId;
    await save(BLOB_A, 'c'.repeat(40));
    expect(await base()).toBe('c'.repeat(40));
    // A second save was made over the first; what the draft read before either is still the first's to say.
    await save(BLOB_B, BLOB_A);
    await save(null, BLOB_B);
    expect(await base()).toBe('c'.repeat(40));
    expect((await saves.savesOf(ws)).map((s) => s.baseBlobId)).toEqual(['c'.repeat(40)]);
    // Bundled (the row gone): the next save of the file says what it was made over afresh, a new file included.
    await saves.forget(ws, 'E.md');
    await save(BLOB_A, null);
    expect(await base()).toBeNull();
  });

  it('keeps a file\'s waiting change marked as touching access through a later plain save of it, until the row is gone', async () => {
    const ws = 'ann%2Faccess';
    const save = (touchesAccess: boolean) =>
      saves.record({ workspaceId: ws, branch: 'ann/access', path: 'Page.md', blobId: BLOB_A, mode: '100644', touchesAccess, ...ANN });
    await save(true);
    await save(false);
    expect((await saves.saveAt(ws, 'Page.md'))!.touchesAccess).toBe(true);
    // Committed, the row goes; the next save of the file says for itself.
    await saves.removeBundled(ws, await saves.savesOf(ws));
    await save(false);
    expect((await saves.saveAt(ws, 'Page.md'))!.touchesAccess).toBe(false);
  });

  it('names the drafts with a save older than a moment, for the bundler', async () => {
    const ws = 'cy%2Fdraft';
    await saves.record({ workspaceId: ws, branch: 'cy/draft', path: 'C.md', blobId: BLOB_A, mode: '100644', ...ANN });
    // By the database's own clock, which also stamps the save: a minute old it is not, older than "a second from now" it is.
    expect(await saves.draftsWithSavesOlderThan(60_000)).not.toContainEqual({ workspaceId: ws, branch: 'cy/draft' });
    expect(await saves.draftsWithSavesOlderThan(-1_000)).toContainEqual({ workspaceId: ws, branch: 'cy/draft' });
  });

  it('holds no row with content and no mode, whoever writes it', async () => {
    // The service refuses such a save itself; the table refuses it of any other writer.
    const row = { workspaceId: 'dee%2Fdraft', branch: 'dee/draft', path: 'D.md', authorEmail: 'dee@x.io', authorEmailBidx: 'dee@x.io', authorName: 'Dee' };
    await expect(db.insert(draftSaves).values({ ...row, blobId: BLOB_A, mode: null })).rejects.toThrow();
    await expect(db.insert(draftSaves).values({ ...row, blobId: null, mode: '100644' })).rejects.toThrow();
    await expect(db.insert(draftSaves).values({ ...row, blobId: BLOB_A, mode: '100666' })).rejects.toThrow();
    await db.insert(draftSaves).values({ ...row, blobId: null, mode: null });
  });

  it('refuses a save the commit could not hold', async () => {
    const base = { workspaceId: WS, branch: 'ann/draft', ...ANN };
    await expect(saves.record({ ...base, path: 'X.md', blobId: BLOB_A, mode: null })).rejects.toThrow(/content and a mode/);
    await expect(saves.record({ ...base, path: 'X.md', blobId: BLOB_A, mode: '100666' as never })).rejects.toThrow(/mode/);
    for (const path of ['', '/abs.md', 'a/../b.md', 'a\\b.md', 'dir/', './x.md']) {
      await expect(saves.record({ ...base, path, blobId: BLOB_A, mode: '100644' })).rejects.toThrow(/repository root/);
    }
    // The database refuses one that slipped past, too.
    const refused = await db
      .execute(sql`insert into draft_saves (workspace_id, branch, path, blob_id, mode, author_email, author_email_bidx, author_name)
                   values ('x', 'x', 'x.md', ${BLOB_A}, '100666', 'e', 'b', 'n')`)
      .then(() => null, (err: Error & { cause?: { constraint?: string } }) => err.cause?.constraint);
    expect(refused).toBe('draft_saves_content');
  });
});
