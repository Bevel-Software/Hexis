import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { DraftSavesService } from '../../version-control/index.js';
import { ChangeRunner, DbChangeQueue, type ChangeRunnerDeps } from '../index.js';

/**
 * One queue, two takers (D35): a draft's saves wait in the change queue for
 * the draft's bundle, and the runner leaves them alone however it is woken;
 * a default branch's entries are the runner's, one commit each. Runs where
 * `TEST_DATABASE_URL` names a server.
 */

const MAIN = '~primary~main';
const DRAFT = '~primary~ann%2Fdraft';
const DRAFT_BRANCH = '~primary~ann/draft';
const ANN = { name: 'Ann', email: 'ann@x.io' };
const BLOB = 'a'.repeat(40);

describe.skipIf(!PG_ADMIN_URL)("the change runner and a draft's saves in the one queue", () => {
  let db: Database;
  let close: () => Promise<void>;
  let work: string;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('runner_draft_saves'));
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'runner-draft-'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
    await fs.rm(work, { recursive: true, force: true });
  }, PG_TEST_TIMEOUT);

  const statusOf = async (ws: string) =>
    (await db.execute(sql`select status, attempts, claimed_at is null as unclaimed, commit_sha,
                          (select count(*)::int from change_queue_items i where i.queue_id = q.id) as items
                          from change_queue q where workspace_id = ${ws} order by id`)).rows;

  it('never claims nor commits a draft\'s waiting save, by drain, wake, drainAll or its job; commits each of the default branch\'s', async () => {
    const queue = new DbChangeQueue(db);
    const saves = new DraftSavesService(db, (ws) => ws !== MAIN);
    await saves.record({ workspaceId: DRAFT, branch: DRAFT_BRANCH, path: 'Plan.md', blobId: BLOB, mode: '100644', authorEmail: 'ann@x.io', authorName: 'Ann' });
    await saves.record({ workspaceId: DRAFT, branch: DRAFT_BRANCH, path: 'Two.md', blobId: null, mode: null, authorEmail: 'bob@x.io', authorName: 'Bob' });
    await queue.enqueue({ workspaceId: MAIN, branch: MAIN, kind: 'save', author: ANN, message: 'One', items: [{ operation: 'write', path: 'one.md', content: 'one' }] });
    await queue.enqueue({ workspaceId: MAIN, branch: MAIN, kind: 'save', author: ANN, message: 'Two', items: [{ operation: 'write', path: 'two.md', content: 'two' }] });

    const commits: Array<{ workspaceId: string; message: string | null; paths: string[] }> = [];
    const touched: string[] = [];
    const deps: ChangeRunnerDeps = {
      queue,
      checkoutDir: async (entry) => {
        touched.push(entry.workspaceId);
        return work;
      },
      bytes: async () => {
        throw new Error('no bytes are read in this test');
      },
      commit: async (entry, paths) => {
        commits.push({ workspaceId: entry.workspaceId, message: entry.message, paths });
        return `${'c'.repeat(39)}${commits.length}`;
      },
      // As the server wires it: only a default branch's entries are the runner's.
      handles: (ws) => ws === MAIN,
    };
    const runner = new ChangeRunner(deps);

    await runner.drain(DRAFT);
    runner.wake(DRAFT);
    await runner.drain(DRAFT);
    expect(touched).toEqual([]);
    expect(await statusOf(DRAFT)).toEqual([
      { status: 'waiting', attempts: 0, unclaimed: true, commit_sha: null, items: 1 },
      { status: 'waiting', attempts: 0, unclaimed: true, commit_sha: null, items: 1 },
    ]);

    // The slow look, which reads every workspace with something waiting, the draft's included.
    expect(await queue.workspacesWithWaiting()).toEqual(expect.arrayContaining([DRAFT, MAIN]));
    await runner.drainAll();
    const [job] = runner.jobs();
    await job!.run(new AbortController().signal);

    expect(touched.every((ws) => ws === MAIN)).toBe(true);
    expect(commits).toEqual([
      { workspaceId: MAIN, message: 'One', paths: ['one.md'] },
      { workspaceId: MAIN, message: 'Two', paths: ['two.md'] },
    ]);
    expect((await statusOf(MAIN)).map((r) => (r as { status: string }).status)).toEqual(['applied', 'applied']);
    expect(await statusOf(DRAFT)).toEqual([
      { status: 'waiting', attempts: 0, unclaimed: true, commit_sha: null, items: 1 },
      { status: 'waiting', attempts: 0, unclaimed: true, commit_sha: null, items: 1 },
    ]);
    // The draft still reads its saves, for its bundle.
    expect((await saves.savesOf(DRAFT)).map((s) => s.path)).toEqual(['Plan.md', 'Two.md']);
  }, PG_TEST_TIMEOUT);
});
