import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A draft's saves through the tools on a whole server (D35): each save is a
 * waiting entry of the change queue that the draft reads at once; after the
 * bundle window (shortened here) the bundle makes one commit per person on the
 * draft, every entry is settled with no file left, the draft reads the same
 * and the default branch is untouched. Runs where `TEST_DATABASE_URL` names a server.
 */

const run = promisify(execFile);
const ok = (res: Answer): Record<string, unknown> => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > until) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe.skipIf(!PG_ADMIN_URL)("a draft's saves through the tools, in the one queue", () => {
  let p: PersonalPlatform;
  let bob: Person;
  const before = process.env.KB_SAVE_BUNDLE_WINDOW_MS;

  beforeAll(async () => {
    process.env.KB_SAVE_BUNDLE_WINDOW_MS = '1000';
    // Bob may read and write the knowledge folder as the admin does (seeded files are written after the harness's roles file).
    p = await startPersonalPlatform({ seeded: { 'roles.yaml': 'roles:\n  Admin:\n    - admin@example.com\n    - bob@example.com\n' } });
    bob = await p.person('bob@example.com', 'Bob Builder');
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
    if (before === undefined) delete process.env.KB_SAVE_BUNDLE_WINDOW_MS;
    else process.env.KB_SAVE_BUNDLE_WINDOW_MS = before;
  }, PG_TEST_TIMEOUT);

  const gitOf = async (args: string[]) => (await run('git', ['-C', p.repository, ...args])).stdout.trim();
  const entriesOf = async (branch: string) =>
    (await p.core.db.execute(sql`select q.kind, q.status, (select count(*)::int from change_queue_items i where i.queue_id = q.id) as items
                                 from change_queue q where q.branch like ${`%${branch}`} order by q.id`)).rows as Array<{ kind: string; status: string; items: number }>;

  it('saves, reads at once, moves, deletes, takes a second person on the same draft, and bundles one commit per person', async () => {
    const mainBefore = await gitOf(['rev-parse', 'main']);
    const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/queued' }));
    const draft = (made.branch as { name: string }).name;
    const at = (rel: string) => `${KB}/KnowledgeBase/Queued/${rel}`;

    ok(await p.admin.tool('write_file', { branch: draft, path: at('a.md'), content: 'first\n' }));
    // Read at once: the save is there before any commit.
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('a.md') })).content).toBe('first\n');
    ok(await p.admin.tool('edit_file', { branch: draft, path: at('a.md'), old_string: 'first', new_string: 'second' }));
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('a.md') })).content).toBe('second\n');
    ok(await p.admin.tool('write_file', { branch: draft, path: at('b.md'), content: 'bee\n' }));
    ok(await p.admin.tool('move_file', { branch: draft, src: at('b.md'), dest: at('moved/b.md') }));
    ok(await p.admin.tool('delete_file', { branch: draft, path: `${KB}/KnowledgeBase/Guide.md` }));
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('moved/b.md') })).content).toBe('bee\n');
    expect((await p.admin.tool('read_file', { branch: draft, path: at('b.md') })).status).not.toBe(200);
    expect((await p.admin.tool('read_file', { branch: draft, path: `${KB}/KnowledgeBase/Guide.md` })).status).not.toBe(200);


    // A second person on the same draft: a file of their own, and the admin's file saved again.
    ok(await bob.tool('write_file', { branch: draft, path: at('bob.md'), content: 'by bob\n' }));
    ok(await bob.tool('edit_file', { branch: draft, path: at('a.md'), old_string: 'second', new_string: 'third, by bob' }));
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('a.md') })).content).toBe('third, by bob\n');
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('bob.md') })).content).toBe('by bob\n');

    const waiting = await entriesOf(draft);
    expect(waiting.length).toBeGreaterThanOrEqual(7);
    expect(waiting.every((e) => e.kind === 'save' && e.status === 'waiting' && e.items >= 1)).toBe(true);
    // Nothing of the draft reached git yet. The default branch gets only the server's own commits at start (access.md).
    const draftOnHost = () => gitOf(['rev-parse', '--verify', `refs/heads/${draft.replace(/^~[^~]+~/, '')}`]).catch(() => null);
    const atStart = await draftOnHost();
    const mainOnlyOwn = async () => {
      const files = (await gitOf(['log', '--format=', '--name-only', 'main', `^${mainBefore}`])).split('\n').filter(Boolean);
      return files.every((file) => file.endsWith('access.md'));
    };
    expect(await mainOnlyOwn()).toBe(true);

    // After the window: the bundle's commits on the draft, one per person.
    await eventually('the draft bundled', async () => (await entriesOf(draft)).every((e) => e.status === 'applied'));
    const ref = await eventually('the draft moved on the host', async () => { const now = await draftOnHost(); return now !== atStart && now; });
    const log = (await gitOf(['log', '--format=%an <%ae>|%s', ref, ...(atStart ? [`^${atStart}`] : [`^${mainBefore}`])])).split('\n');
    expect(log).toEqual([
      expect.stringMatching(/^Bob Builder <bob@example\.com>\|Update 2 files$/),
      expect.stringMatching(/^.+ <admin@example\.com>\|Update 3 files$/),
    ]);
    const filesOf = async (rev: string) => (await gitOf(['show', '--name-only', '--format=', rev])).split('\n').filter(Boolean).sort();
    expect(await filesOf(ref)).toEqual(['KnowledgeBase/Queued/a.md', 'KnowledgeBase/Queued/bob.md']);
    // The admin's: the move's new file and the removal of the guide (the move's old end was never committed, and a.md is Bob's now).
    expect(await filesOf(`${ref}~1`)).toEqual(['KnowledgeBase/Guide.md', 'KnowledgeBase/Queued/moved/b.md']);
    expect(await entriesOf(draft)).toEqual(waiting.map((e) => ({ ...e, status: 'applied', items: 0 })));

    // The draft reads the same from its commits; the default branch has none of it.
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('a.md') })).content).toBe('third, by bob\n');
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('moved/b.md') })).content).toBe('bee\n');
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('bob.md') })).content).toBe('by bob\n');
    expect((await p.admin.tool('read_file', { branch: draft, path: at('b.md') })).status).not.toBe(200);
    expect((await p.admin.tool('read_file', { branch: draft, path: `${KB}/KnowledgeBase/Guide.md` })).status).not.toBe(200);
    expect(await gitOf(['show', `${ref}:KnowledgeBase/Queued/a.md`])).toBe('third, by bob');
    expect(await mainOnlyOwn()).toBe(true);
    expect(await gitOf(['ls-tree', '--name-only', 'main', 'KnowledgeBase/Queued'])).toBe('');
    expect(await gitOf(['show', 'main:KnowledgeBase/Guide.md'])).toContain('# Guide');
    expect(ok(await p.admin.tool('read_file', { branch: 'main', path: `${KB}/KnowledgeBase/Guide.md` })).content).toContain('# Guide');
  }, PG_TEST_TIMEOUT * 2);
});
