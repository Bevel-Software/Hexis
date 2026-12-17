import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users, type Database } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { DraftSavesService } from '../../version-control/index.js';
import { AccountErasureService } from '../account-erasure.service.js';
import { ChangeRunner, DbChangeQueue } from '../../change-queue/index.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);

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

  it("takes the erased person off a bot's saves they were behind, recorded before or while the erasure ran, and keeps the bot", async () => {
    const [dan] = await db.insert(users).values({ email: 'dan@x.io', emailBidx: 'dan@x.io', name: 'Dan' }).returning({ id: users.id });
    const saves = new DraftSavesService(db);
    const blob = 'c'.repeat(40);
    const byBot = { workspaceId: 'bot%2Fdraft', branch: 'bot/draft', blobId: blob, mode: '100644' as const, authorEmail: 'scribe@agent.hexis', authorName: 'Scribe' };
    await saves.record({ ...byBot, path: 'Before.md', madeBy: { name: 'Dan', email: 'Dan@X.io' } });
    await saves.record({ ...byBot, path: 'Others.md', madeBy: { name: 'Bob', email: 'bob@x.io' } });
    const late = {
      inTransaction: async () => {
        await saves.record({ ...byBot, path: 'Late.md', madeBy: { name: 'Dan', email: 'dan@x.io' } });
      },
    };

    const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never, [late]);
    expect(await erasure.eraseUser(dan!.id)).toBe(true);

    const byPath = Object.fromEntries((await saves.savesOf('bot%2Fdraft')).map((s) => [s.path, s]));
    for (const path of ['Before.md', 'Late.md']) {
      expect(byPath[path]).toMatchObject({ blobId: blob, authorEmail: 'scribe@agent.hexis', authorName: 'Scribe', madeBy: { name: 'Deleted user' } });
      expect(byPath[path]!.madeBy!.email).not.toContain('dan');
    }
    expect(byPath['Others.md']).toMatchObject({ authorEmail: 'scribe@agent.hexis', madeBy: { name: 'Bob', email: 'bob@x.io' } });
  });

  describe('and the change queue', () => {
    /** A change of one file, as the nodes queue it. */
    const change = (workspaceId: string, path: string, author: { name: string; email: string }, madeBy?: { name: string; email: string }) => ({
      workspaceId,
      branch: 'main',
      kind: 'save' as const,
      author,
      ...(madeBy ? { madeBy } : {}),
      message: `Add ${path}`,
      items: [{ operation: 'write' as const, path, content: `# ${path}\n` }],
    });

    it('names the placeholder on a waiting, an applied and a bot entry of the person, leaves others alone, and the runner commits the waiting one as the placeholder', async () => {
      const [eve] = await db.insert(users).values({ email: 'eve@x.io', emailBidx: 'eve@x.io', name: 'Eve' }).returning({ id: users.id });
      const queue = new DbChangeQueue(db);
      const ws = 'erasure-queue-1';
      // Applied first: committed before the erasure, its row still names her.
      const applied = await queue.enqueue(change(ws, 'Applied.md', { name: 'Eve', email: 'Eve@X.io' }));
      const claimed = await queue.claimNext(ws);
      expect(claimed!.id).toBe(applied);
      await queue.markApplied(applied, { commitSha: 'a'.repeat(40) });
      const waiting = await queue.enqueue(change(ws, 'Waiting.md', { name: 'Eve', email: 'eve@x.io' }));
      const byBot = await queue.enqueue(change(ws, 'Bot.md', { name: 'Scribe', email: 'scribe@agent.hexis' }, { name: 'Eve', email: 'eve@x.io' }));
      const bobs = await queue.enqueue(change(ws, 'Bob.md', { name: 'Bob', email: 'bob@x.io' }, { name: 'Bob', email: 'bob@x.io' }));

      const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never);
      expect(await erasure.eraseUser(eve!.id)).toBe(true);

      for (const id of [applied, waiting]) {
        const entry = (await queue.byId(id))!;
        expect(entry.author.name, `entry ${id}`).toBe('Deleted user');
        expect(entry.author.email.toLowerCase(), `entry ${id}`).not.toContain('eve');
      }
      const bot = (await queue.byId(byBot))!;
      expect(bot.author).toEqual({ name: 'Scribe', email: 'scribe@agent.hexis' });
      expect(bot.madeBy!.name).toBe('Deleted user');
      expect(bot.madeBy!.email.toLowerCase()).not.toContain('eve');
      const bob = (await queue.byId(bobs))!;
      expect(bob.author).toEqual({ name: 'Bob', email: 'bob@x.io' });
      expect(bob.madeBy).toEqual({ name: 'Bob', email: 'bob@x.io' });
      const placeholder = (await queue.byId(waiting))!.author;

      // The runner commits the waiting entries, each as its row says now. The
      // commit is made as the composition root makes it: the entry's author.
      const dir = await mkdtemp(join(tmpdir(), 'erasure-queue-'));
      try {
        await run('git', ['init', '-q', '-b', 'main'], { cwd: dir });
        const runner = new ChangeRunner({
          queue,
          checkoutDir: async () => dir,
          commit: async (entry, paths, put) => {
            await put(null);
            await run('git', ['add', '--', ...paths], { cwd: dir });
            const by = entry.madeBy ? ['-m', `Made-by: ${entry.madeBy.name} <${entry.madeBy.email}>`] : [];
            await run('git', ['-c', 'user.name=Hexis', '-c', 'user.email=hexis@x.io', 'commit', '-q', `--author=${entry.author.name} <${entry.author.email}>`, '-m', entry.message ?? 'Update', ...by], { cwd: dir });
            return (await run('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
          },
          bytes: async () => Buffer.alloc(0),
        });
        await runner.drain(ws);
        const log = (await run('git', ['log', '--reverse', '--format=%an <%ae>%x09%s%x09%b'], { cwd: dir })).stdout.trim().split('\n').filter(Boolean);
        expect(log.map((line) => line.split('\t').slice(0, 2).join(' | '))).toEqual([
          `${placeholder.name} <${placeholder.email}> | Add Waiting.md`,
          'Scribe <scribe@agent.hexis> | Add Bot.md',
          'Bob <bob@x.io> | Add Bob.md',
        ]);
        expect(log.join('\n').toLowerCase()).not.toContain('eve');
        expect((await queue.byId(waiting))!.status).toBe('applied');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('names the placeholder on an entry queued while the erasure ran, as author and as the person behind a bot', async () => {
      const [fay] = await db.insert(users).values({ email: 'fay@x.io', emailBidx: 'fay@x.io', name: 'Fay' }).returning({ id: users.id });
      const queue = new DbChangeQueue(db);
      const ws = 'erasure-queue-2';
      let own = 0;
      let behind = 0;
      // A change in flight: queued on another connection after the erasure
      // rewrote the rows it could see, and before it commits.
      const late = {
        inTransaction: async () => {
          own = await queue.enqueue(change(ws, 'Late.md', { name: 'Fay', email: 'fay@x.io' }));
          behind = await queue.enqueue(change(ws, 'LateBot.md', { name: 'Scribe', email: 'scribe@agent.hexis' }, { name: 'Fay', email: 'Fay@x.io' }));
        },
      };
      const erasure = new AccountErasureService(db, { eraseApprover: async () => undefined } as never, [late]);
      expect(await erasure.eraseUser(fay!.id)).toBe(true);
      const mine = (await queue.byId(own))!;
      expect(mine.author.name).toBe('Deleted user');
      expect(mine.author.email.toLowerCase()).not.toContain('fay');
      const bot = (await queue.byId(behind))!;
      expect(bot.author).toEqual({ name: 'Scribe', email: 'scribe@agent.hexis' });
      expect(bot.madeBy!.name).toBe('Deleted user');
      expect(bot.madeBy!.email.toLowerCase()).not.toContain('fay');
    });
  });
});
