import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users, type Database } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DraftSavesService } from '../../version-control/index.js';
import { AccountErasureService } from '../account-erasure.service.js';

/**
 * Erasing an account takes the person's name and address off the saves of a
 * draft held in the database (a draft with no checkout), as it does off the
 * queued saves of a draft with one: the bundle's commit is authored with the
 * placeholder, and the content still lands. Runs where `TEST_DATABASE_URL`
 * names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('account erasure and a draft\'s saves held in the database', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('erasure_draft_saves'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('authors the erased person\'s saves with the placeholder, keeps their content, and leaves others\' alone', async () => {
    const [ann] = await db.insert(users).values({ email: 'ann@x.io', emailBidx: 'ann@x.io', name: 'Ann' }).returning({ id: users.id });
    const saves = new DraftSavesService(db);
    const blob = 'a'.repeat(40);
    await saves.record({ workspaceId: 'ann%2Fdraft', branch: 'ann/draft', path: 'Plan.md', blobId: blob, mode: '100644', authorEmail: 'Ann@X.io', authorName: 'Ann' });
    await saves.record({ workspaceId: 'ann%2Fdraft', branch: 'ann/draft', path: 'Other.md', blobId: blob, mode: '100644', authorEmail: 'bob@x.io', authorName: 'Bob' });

    const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never);
    expect(await erasure.eraseUser(ann!.id)).toBe(true);

    const byPath = Object.fromEntries((await saves.savesOf('ann%2Fdraft')).map((s) => [s.path, s]));
    expect(byPath['Plan.md']).toMatchObject({ blobId: blob, authorName: 'Deleted user' });
    expect(byPath['Plan.md']!.authorEmail).not.toContain('ann');
    expect(byPath['Other.md']).toMatchObject({ authorEmail: 'bob@x.io', authorName: 'Bob' });
  });

  it('rewrites a save the person was inside when the erasure committed', async () => {
    const [cat] = await db.insert(users).values({ email: 'cat@x.io', emailBidx: 'cat@x.io', name: 'Cat' }).returning({ id: users.id });
    const saves = new DraftSavesService(db);
    const blob = 'b'.repeat(40);
    // A write in flight: its save is recorded on another connection, after the
    // erasure has rewritten the rows it could see and before it commits.
    const late = {
      inTransaction: async () => {
        await saves.record({ workspaceId: 'cat%2Fdraft', branch: 'cat/draft', path: 'Late.md', blobId: blob, mode: '100644', authorEmail: 'cat@x.io', authorName: 'Cat' });
      },
    };
    const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never, [late]);
    expect(await erasure.eraseUser(cat!.id)).toBe(true);
    const [save] = await saves.savesOf('cat%2Fdraft');
    expect(save).toMatchObject({ path: 'Late.md', blobId: blob, authorName: 'Deleted user' });
    expect(save!.authorEmail).not.toContain('cat');
  });
});
