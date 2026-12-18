import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { DraftSavesService } from '../../version-control/index.js';
import { DbRepositoryWork } from '../index.js';

/**
 * What is open on a repository, read from the one change queue (D35): the
 * drafts holding saves not in a commit yet, and the default branch's entries
 * still waiting for their commit, which are no draft's saves. Runs where
 * `TEST_DATABASE_URL` names a server.
 */

const BLOB = 'a'.repeat(40);
const ANN = { authorEmail: 'ann@x.io', authorName: 'Ann' };

describe.skipIf(!PG_ADMIN_URL)('DbRepositoryWork and the saves in the change queue', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('repository_work_saves'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it("names the drafts with unsettled saves, not the default branch, and counts the default branch's waiting entries", async () => {
    const saves = new DraftSavesService(db);
    const at = (branch: string) => ({ workspaceId: branch.replace(/\/(?=[^~]*$)/g, '%2F'), branch });
    await saves.record({ ...at('~docs~ann/draft'), path: 'A.md', blobId: BLOB, mode: '100644', ...ANN });
    await saves.record({ ...at('~docs~ann/draft'), path: 'B.md', blobId: BLOB, mode: '100644', ...ANN });
    await saves.record({ ...at('~docs~bob/draft'), path: 'A.md', blobId: null, mode: null, ...ANN });
    // A draft whose saves were all bundled holds nothing.
    await saves.record({ ...at('~docs~cy/draft'), path: 'C.md', blobId: BLOB, mode: '100644', ...ANN });
    const [done] = await saves.savesOf('~docs~cy%2Fdraft');
    await saves.removeBundled('~docs~cy%2Fdraft', [{ path: 'C.md', saveId: done!.saveId }]);
    // Three changes of the default branch wait for the runner; one more is committed already.
    for (const p of ['M1.md', 'M2.md', 'M3.md', 'M4.md']) await saves.record({ ...at('~docs~main'), path: p, blobId: BLOB, mode: '100644', ...ANN });
    await db.execute(sql`update change_queue set status = 'applied' where id = (select max(id) from change_queue where workspace_id = '~docs~main')`);
    // Another repository's draft is not this one's.
    await saves.record({ ...at('~other~dee/draft'), path: 'D.md', blobId: BLOB, mode: '100644', ...ANN });

    const work = await new DbRepositoryWork(db, (key) => `~${key}~main`).of('docs');
    expect(work.draftsWithSaves).toEqual(['ann/draft', 'bob/draft']);
    expect(work.waitingSaves).toBe(3);

    // Once the runner has committed them, nothing waits; a draft's saves are still a draft's.
    await db.execute(sql`update change_queue set status = 'applied' where workspace_id = '~docs~main'`);
    expect(await new DbRepositoryWork(db, (key) => `~${key}~main`).of('docs')).toEqual({ changeRequests: [], draftsWithSaves: ['ann/draft', 'bob/draft'], waitingSaves: 0 });
    expect(await new DbRepositoryWork(db, (key) => `~${key}~main`).of('other')).toMatchObject({ draftsWithSaves: ['dee/draft'], waitingSaves: 0 });
  });
});
