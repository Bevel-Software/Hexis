import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { changeRequests, type Database } from '../../database/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbChangeRequestMirrorStore, DbChangeRequestReader, type IChangeRequestMirrorStore, type IChangeRequestReader } from '../index.js';

/**
 * Which pull request mirrors which change request, in the
 * `change_request_mirrors` table, and the change requests as the mirror reads
 * them. Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('the change request mirrors in Postgres', () => {
  let db: Database;
  let close: () => Promise<void>;
  let store: IChangeRequestMirrorStore;
  let reader: IChangeRequestReader;
  let repositoryId: string;
  let otherRepositoryId: string;

  async function changeRequest(sourceBranch: string, over: Partial<typeof changeRequests.$inferInsert> = {}): Promise<number> {
    const [row] = await db
      .insert(changeRequests)
      .values({
        sourceBranch,
        targetBranch: sourceBranch.startsWith('~docs~') ? '~docs~main' : 'main',
        title: 'New pricing page',
        body: 'Adds the page.',
        authorEmail: 'alice@acme.example',
        authorEmailBidx: 'alice@acme.example',
        authorName: 'Alice',
        ...over,
      })
      .returning({ number: changeRequests.number });
    return row.number;
  }

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('cr_mirrors'));
    store = new DbChangeRequestMirrorStore(db);
    reader = new DbChangeRequestReader(db);
    const repositories = new DbRepositoryStore(db);
    const external = { source: 'external' as const, defaultBranch: 'main', syncDirection: 'both' as const, crMirror: 'github' as const };
    repositoryId = (await repositories.create({ key: 'docs', url: 'https://github.com/acme/docs.git', ...external })).id;
    otherRepositoryId = (await repositories.create({ key: 'other', url: 'https://github.com/acme/other.git', ...external })).id;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('makes the row at the first save and changes only what a later save names', async () => {
    const number = await changeRequest('~docs~alice/pricing');
    const key = { changeRequestNumber: number, repositoryId, host: 'github' as const };
    expect(await store.byNumber(number)).toBeNull();

    const failed = await store.save(key, { lastError: 'GitHub could not be reached' });
    expect(failed).toMatchObject({ ...key, hostId: null, url: null, hostState: null, sentHash: null, lastError: 'GitHub could not be reached' });
    expect(failed.lastErrorAt).toBeInstanceOf(Date);

    const opened = await store.save(key, { hostId: '12', url: 'https://github.com/acme/docs/pull/12', hostState: 'open', sentHash: 'h1', lastError: null });
    expect(opened).toMatchObject({ hostId: '12', url: 'https://github.com/acme/docs/pull/12', hostState: 'open', sentHash: 'h1', lastError: null, lastErrorAt: null });
    expect(opened.createdAt).toEqual(failed.createdAt);

    const merged = await store.save(key, { hostState: 'merged', mergeCommit: 'abc123' });
    expect(merged).toMatchObject({ hostId: '12', url: 'https://github.com/acme/docs/pull/12', hostState: 'merged', mergeCommit: 'abc123', sentHash: 'h1' });
    expect(await store.byNumber(number)).toEqual(merged);
  });

  it('keeps one row per change request, however many save at the same moment', async () => {
    const number = await changeRequest('~docs~bob/typo');
    const key = { changeRequestNumber: number, repositoryId, host: 'github' as const };
    await Promise.all(Array.from({ length: 8 }, () => store.save(key, { hostId: '20', url: 'u', hostState: 'open' })));
    expect(await store.byNumbers([number])).toHaveLength(1);
  });

  it('lists the rows of a repository whose pull request is open or was never opened', async () => {
    const open = await changeRequest('~other~carol/a');
    const never = await changeRequest('~other~carol/b');
    const closed = await changeRequest('~other~carol/c');
    const elsewhere = await changeRequest('~docs~carol/d');
    await store.save({ changeRequestNumber: open, repositoryId: otherRepositoryId, host: 'github' }, { hostId: '1', url: 'u', hostState: 'open' });
    await store.save({ changeRequestNumber: never, repositoryId: otherRepositoryId, host: 'github' }, { lastError: 'refused' });
    await store.save({ changeRequestNumber: closed, repositoryId: otherRepositoryId, host: 'github' }, { hostId: '3', url: 'u', hostState: 'closed' });
    await store.save({ changeRequestNumber: elsewhere, repositoryId, host: 'github' }, { hostId: '4', url: 'u', hostState: 'open' });

    expect((await store.unsettledOf(otherRepositoryId)).map((row) => row.changeRequestNumber).sort()).toEqual([open, never].sort());
    expect((await store.byNumbers([open, closed, 999_999])).map((row) => row.changeRequestNumber).sort()).toEqual([open, closed].sort());
    expect(await store.byNumbers([])).toEqual([]);

    expect(await store.remove(never)).toBe(true);
    expect(await store.remove(never)).toBe(false);
    expect(await store.byNumber(never)).toBeNull();
  });

  it('refuses a host or a state the table does not know', async () => {
    const number = await changeRequest('~docs~dan/x');
    await expect(store.save({ changeRequestNumber: number, repositoryId, host: 'bitbucket' as never }, {})).rejects.toThrow();
    await expect(store.save({ changeRequestNumber: number, repositoryId, host: 'github' }, { hostState: 'draft' as never })).rejects.toThrow();
  });

  it('lets a repository go, and takes the record of its pull requests with it', async () => {
    const repositories = new DbRepositoryStore(db);
    const gone = await repositories.create({ key: 'gone', source: 'external', url: 'https://github.com/acme/gone.git', defaultBranch: 'main' });
    const number = await changeRequest('~gone~erin/x');
    await store.save({ changeRequestNumber: number, repositoryId: gone.id, host: 'github' }, { hostId: '9', url: 'u', hostState: 'open' });
    expect(await repositories.remove(gone.id)).toBe(true);
    expect(await store.byNumber(number)).toBeNull();
  });

  it('reads a change request as its mirror needs it', async () => {
    const number = await changeRequest('~docs~fay/pricing', { title: 'Pricing', body: 'Why.' });
    expect(await reader.byNumber(number)).toEqual({
      number,
      title: 'Pricing',
      description: 'Why.',
      sourceBranch: '~docs~fay/pricing',
      targetBranch: '~docs~main',
      state: 'open',
      settledAt: null,
    });
    const closedAt = new Date('2026-12-01T09:00:00Z');
    const merged = await changeRequest('~docs~fay/done', { state: 'merged', closedAt });
    expect(await reader.byNumber(merged)).toMatchObject({ state: 'merged', settledAt: closedAt });
    expect(await reader.byNumber(999_999)).toBeNull();
  });

  it('lists the open change requests of one repository by their branch references', async () => {
    const first = await changeRequest('~primary~gil/in-the-first-repository');
    const inDocs = await changeRequest('~docs~gil/open');
    const closed = await changeRequest('~docs~gil/closed', { state: 'closed', closedAt: new Date() });
    const numbers = await reader.openNumbersIn('docs');
    expect(numbers).toContain(inDocs);
    expect(numbers).not.toContain(first);
    expect(numbers).not.toContain(closed);
    expect(await reader.openNumbersIn('primary')).toContain(first);
    expect(await reader.openNumbersIn('nobody')).toEqual([]);
  });
});
