import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { DbChangeQueue, type EnqueueChangeInput, type IChangeQueue } from '../index.js';

/**
 * The change queue, in `change_queue` and `change_queue_items`: one queue
 * per workspace, applied strictly in order. Runs where `TEST_DATABASE_URL`
 * names a server. Each test works in a workspace of its own.
 */
const ANN = { name: 'Ann', email: 'Ann@X.io' };

describe.skipIf(!PG_ADMIN_URL)('DbChangeQueue', () => {
  let db: Database;
  let close: () => Promise<void>;
  let queue: IChangeQueue;

  const save = (workspaceId: string, path = 'Plan.md'): EnqueueChangeInput => ({
    workspaceId,
    branch: 'main',
    kind: 'save',
    author: ANN,
    message: `Save ${path}`,
    items: [{ operation: 'write', path, content: 'text', mode: '100644' }],
  });

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('change_queue'));
    queue = new DbChangeQueue(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('queues a change with its files in order, and seals who made it', async () => {
    const id = await queue.enqueue({
      workspaceId: 'ws-queue',
      branch: 'main',
      kind: 'save',
      author: ANN,
      madeBy: { name: 'Bob', email: 'BOB@x.io' },
      message: 'Three files',
      items: [
        { operation: 'write', path: 'a.md', content: 'A', mode: '100644' },
        { operation: 'move', path: 'old.md', newPath: 'new.md' },
        { operation: 'delete', path: 'gone.md' },
        { operation: 'write', path: 'img.png', blobId: 'c'.repeat(40), mode: '100644' },
      ],
    });
    expect(await queue.byId(id)).toMatchObject({
      id,
      workspaceId: 'ws-queue',
      branch: 'main',
      kind: 'save',
      status: 'waiting',
      attempts: 0,
      author: { name: 'Ann', email: 'ann@x.io' },
      madeBy: { name: 'Bob', email: 'bob@x.io' },
      message: 'Three files',
      commitSha: null,
      appliedAt: null,
    });
    expect((await queue.itemsOf(id)).map((i) => [i.operation, i.path, i.newPath, i.content, i.blobId])).toEqual([
      ['write', 'a.md', null, 'A', null],
      ['move', 'old.md', 'new.md', null, null],
      ['delete', 'gone.md', null, null, null],
      ['write', 'img.png', null, null, 'c'.repeat(40)],
    ]);
    // Sealed at rest, as in pending_commits.
    const [raw] = (await db.execute(
      sql`select position('ann' in author_email) > 0 as plain_email, position('Ann' in author_name) > 0 as plain_name, position('bob' in made_by_email) > 0 as plain_maker from change_queue where id = ${id}`,
    )).rows;
    expect(raw).toEqual({ plain_email: false, plain_name: false, plain_maker: false });
    // A person's own change names nobody behind it.
    expect(await queue.byId(await queue.enqueue(save('ws-queue')))).not.toHaveProperty('madeBy');
  });

  it('queues nothing of a change one of whose files cannot be queued', async () => {
    const before = await queue.pendingCount('ws-broken');
    await expect(
      queue.enqueue({ ...save('ws-broken'), items: [{ operation: 'write', path: 'ok.md', content: 'x' }, { operation: 'move', path: 'no-target.md' }] }),
    ).rejects.toThrow(/where the file goes/);
    await expect(
      queue.enqueue({ ...save('ws-broken'), items: [{ operation: 'write', path: 'ok.md', content: 'x' }, { operation: 'rename' as never, path: 'x' }] }),
    ).rejects.toThrow();
    expect(await queue.pendingCount('ws-broken')).toBe(before);
  });

  it('hands out one workspace\'s entries in order, one at a time', async () => {
    const ws = 'ws-order';
    const [first, second, third] = [await queue.enqueue(save(ws, '1.md')), await queue.enqueue(save(ws, '2.md')), await queue.enqueue(save(ws, '3.md'))];
    expect(await queue.pendingCount(ws)).toBe(3);

    const a = await queue.claimNext(ws);
    expect(a).toMatchObject({ id: first, status: 'applying' });
    // The first is still being applied: nothing overtakes it.
    expect(await queue.claimNext(ws)).toBeNull();
    expect(await queue.markApplied(first, { commitSha: 'd'.repeat(40) })).toBe(true);
    expect(await queue.byId(first)).toMatchObject({ status: 'applied', commitSha: 'd'.repeat(40) });
    expect((await queue.byId(first))!.appliedAt).toBeInstanceOf(Date);
    // Settled once: a second settlement of the same entry changes nothing.
    expect(await queue.markFailed(first, 'late')).toBe(false);

    expect(await queue.claimNext(ws)).toMatchObject({ id: second });
    expect(await queue.markApplied(second, {})).toBe(true);
    expect(await queue.claimNext(ws)).toMatchObject({ id: third });
    expect(await queue.markApplied(third, {})).toBe(true);
    expect(await queue.claimNext(ws)).toBeNull();
    expect(await queue.pendingCount(ws)).toBe(0);
  });

  it('keeps a failed entry\'s place until it is queued again, and lets later entries pass a conflict', async () => {
    const ws = 'ws-failed';
    const first = await queue.enqueue(save(ws, '1.md'));
    const second = await queue.enqueue(save(ws, '2.md'));

    await queue.claimNext(ws);
    expect(await queue.markFailed(first, 'push refused for ann@x.io')).toBe(true);
    expect(await queue.byId(first)).toMatchObject({ status: 'failed', attempts: 1, lastError: 'push refused for ann@x.io' });
    // The error is sealed at rest: it can quote a person.
    const [raw] = (await db.execute(sql`select position('ann' in last_error) > 0 as plain from change_queue where id = ${first}`)).rows;
    expect(raw).toEqual({ plain: false });
    expect(await queue.claimNext(ws)).toBeNull();
    expect(await queue.pendingCount(ws)).toBe(2);

    expect(await queue.requeue(first)).toBe(true);
    expect(await queue.requeue(first)).toBe(false);
    expect(await queue.claimNext(ws)).toMatchObject({ id: first, attempts: 1 });
    await queue.markFailed(first, 'again');
    expect((await queue.byId(first))!.attempts).toBe(2);
    await queue.requeue(first);
    await queue.claimNext(ws);

    // A conflict is a person's to decide: the queue goes on past it.
    expect(await queue.markConflict(first, 'both changed 1.md')).toBe(true);
    expect(await queue.byId(first)).toMatchObject({ status: 'conflict', lastError: 'both changed 1.md' });
    expect(await queue.pendingCount(ws)).toBe(1);
    expect(await queue.claimNext(ws)).toMatchObject({ id: second });
    // Queued again, the conflicted entry waits behind nothing older and is taken once the second is settled.
    expect(await queue.requeue(first)).toBe(true);
    expect(await queue.claimNext(ws)).toBeNull();
    await queue.markApplied(second, {});
    expect(await queue.claimNext(ws)).toMatchObject({ id: first });
    await queue.markApplied(first, {});
  });

  it('never gives two claimers the same entry, and keeps the order, under two claimers at once', async () => {
    const ws = 'ws-race';
    const ids: number[] = [];
    for (let i = 0; i < 25; i++) ids.push(await queue.enqueue(save(ws, `${i}.md`)));

    // Asked at the same moment, one caller gets the oldest entry and the other gets nothing.
    const pair = await Promise.all([queue.claimNext(ws), queue.claimNext(ws), queue.claimNext(ws)]);
    expect(pair.filter((e) => e !== null).map((e) => e!.id)).toEqual([ids[0]]);
    await queue.markApplied(ids[0], {});

    const claimed: number[] = [];
    let applying = 0;
    let mostAtOnce = 0;
    const claimer = async () => {
      while ((await queue.pendingCount(ws)) > 0) {
        const entry = await queue.claimNext(ws);
        if (!entry) continue;
        claimed.push(entry.id);
        mostAtOnce = Math.max(mostAtOnce, ++applying);
        await new Promise((resolve) => setTimeout(resolve, 1));
        applying--;
        await queue.markApplied(entry.id, {});
      }
    };
    await Promise.all([claimer(), claimer()]);
    expect(claimed).toEqual(ids.slice(1));
    expect(mostAtOnce).toBe(1);
  }, PG_TEST_TIMEOUT);

  it('keeps the workspaces apart: one being applied does not hold another', async () => {
    const one = await queue.enqueue(save('ws-one'));
    const two = await queue.enqueue(save('ws-two'));
    expect(await queue.claimNext('ws-one')).toMatchObject({ id: one });
    expect(await queue.claimNext('ws-two')).toMatchObject({ id: two });
    await queue.markApplied(one, {});
    await queue.markApplied(two, {});
  });

  it('names a workspace one way, however its id is spelled, and a space\'s own queue as it is written', async () => {
    const id = await queue.enqueue(save('ann/draft'));
    expect((await queue.byId(id))!.workspaceId).toBe('ann%2Fdraft');
    expect(await queue.pendingCount('ann%2Fdraft')).toBe(1);
    expect(await queue.claimNext('ann%2Fdraft')).toMatchObject({ id });
    await queue.markApplied(id, {});

    const spaceQueue = 'space:0b9d2f3e-1c4a-4e8b-9f6d-2a7c5e1b3d90';
    const inSpace = await queue.enqueue({ ...save(spaceQueue), branch: undefined });
    expect(await queue.byId(inSpace)).toMatchObject({ workspaceId: spaceQueue, branch: '', repositoryId: null });
    expect(await queue.workspacesWithWaiting()).toContain(spaceQueue);
    expect(await queue.claimNext(spaceQueue)).toMatchObject({ id: inSpace });
    await queue.markApplied(inSpace, {});
    expect(await queue.workspacesWithWaiting()).not.toContain(spaceQueue);
  });

  it('puts what a gone runner had taken back in the queue at a start', async () => {
    const ws = 'ws-revive';
    const first = await queue.enqueue(save(ws, '1.md'));
    await queue.enqueue({ ...save(ws, '2.md'), kind: 'merge', crNumber: 7, commits: 'abc..def', items: [] });
    await queue.claimNext(ws);
    expect(await queue.workspacesWithWaiting()).toContain(ws);

    // A claim is a moment in time (`40bf61b0b`): a fresh one is a live runner's and stays.
    expect(await queue.reviveApplying(60_000)).toBe(0);
    await db.execute(sql`update change_queue set claimed_at = now() - interval '3 minutes' where id = ${first}`);
    expect(await queue.reviveApplying(60_000)).toBe(1);
    expect(await queue.reviveApplying(60_000)).toBe(0);
    // The runner that had it settles nothing now; the entry is claimed afresh, first as before.
    const again = await queue.claimNext(ws);
    expect(again).toMatchObject({ id: first, status: 'applying' });
    await queue.markApplied(first, {});
    const merge = await queue.claimNext(ws);
    expect(merge).toMatchObject({ kind: 'merge', crNumber: 7, commits: 'abc..def' });
    expect(await queue.itemsOf(merge!.id)).toEqual([]);
    await queue.markApplied(merge!.id, {});
    expect(await queue.pendingCount()).toBe(await queue.pendingCount('ws-queue'));
  });

  it('queues inside a caller\'s transaction', async () => {
    await expect(
      db.transaction(async (tx) => {
        await queue.enqueue(save('ws-undone'), tx);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await queue.pendingCount('ws-undone')).toBe(0);
  });
  describe('oldestWaitingAt: how far behind git is', () => {
    /** Set an entry's queue time: the test reads it back exactly. */
    const queuedAt = (id: number, at: string) => db.execute(sql`update change_queue set created_at = ${at}::timestamp where id = ${id}`);
    const OLD = '2001-02-03T04:05:06.000Z';

    it('answers the oldest entry not committed yet of the workspaces named, in either spelling of a workspace id', async () => {
      // Queued under the decoded spelling, asked in both.
      const draftLike = '~primary~ow/slashed';
      const id = await queue.enqueue(save(draftLike));
      await queuedAt(id, '2001-02-03 04:05:06');
      const later = await queue.enqueue(save(draftLike, 'later.md'));
      await queuedAt(later, '2002-01-01 00:00:00');
      for (const spelling of ['~primary~ow/slashed', '~primary~ow%2Fslashed']) {
        expect((await queue.oldestWaitingAt([spelling]))?.toISOString(), spelling).toBe(OLD);
      }
      // Both spellings at once: still the one entry.
      expect((await queue.oldestWaitingAt(['~primary~ow/slashed', '~primary~ow%2Fslashed']))?.toISOString()).toBe(OLD);
    });

    it('answers null for an empty list, whatever waits elsewhere, and for workspaces with nothing waiting', async () => {
      await queue.enqueue(save('ws-oldest-elsewhere'));
      expect(await queue.oldestWaitingAt([])).toBeNull();
      expect(await queue.oldestWaitingAt(['ws-oldest-nothing'])).toBeNull();
    });

    it('counts what waits, is being applied or failed; not what is applied or was a conflict', async () => {
      const ws = 'ws-oldest-states';
      const [applied, conflict, failed] = [await queue.enqueue(save(ws, 'a.md')), await queue.enqueue(save(ws, 'b.md')), await queue.enqueue(save(ws, 'c.md'))];
      await queuedAt(applied, '2001-01-01 00:00:00');
      await queuedAt(conflict, '2001-01-02 00:00:00');
      await queuedAt(failed, '2001-01-03 00:00:00');
      await queue.claimNext(ws);
      await queue.markApplied(applied, {});
      await queue.claimNext(ws);
      await queue.markConflict(conflict, 'both changed b.md');
      await queue.claimNext(ws);
      // Being applied: counted.
      expect((await queue.oldestWaitingAt([ws]))?.toISOString()).toBe('2001-01-03T00:00:00.000Z');
      await queue.markFailed(failed, 'refused');
      // Failed, and holding its place: counted.
      expect((await queue.oldestWaitingAt([ws]))?.toISOString()).toBe('2001-01-03T00:00:00.000Z');
      await queue.requeue(failed);
      await queue.claimNext(ws);
      await queue.markApplied(failed, {});
      expect(await queue.oldestWaitingAt([ws])).toBeNull();
    });

    it('with no ids, answers the oldest of every workspace', async () => {
      const id = await queue.enqueue(save('ws-oldest-of-all'));
      await queuedAt(id, '1999-12-31 23:59:59');
      expect((await queue.oldestWaitingAt())?.toISOString()).toBe('1999-12-31T23:59:59.000Z');
      const [row] = (await db.execute(sql`select min(created_at) as at from change_queue where status in ('waiting', 'applying', 'failed')`)).rows as Array<{ at: Date }>;
      expect((await queue.oldestWaitingAt())?.getTime()).toBe(new Date(row!.at).getTime());
    });
  });
});
