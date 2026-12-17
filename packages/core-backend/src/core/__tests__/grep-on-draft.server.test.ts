import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * grep on a draft, through the whole server, with two repositories: the first
 * (its spaces KnowledgeBase, Plugins, Skills) and one kept by Hexis for the
 * space "Hand Book". With no path, the spaces of the draft's repository are
 * searched as the draft holds them (its saves and its commits), every other
 * space as its default branch does (e65f0045b). Saves are held (a long bundle
 * window), so a file written to the draft and not shared is a save only.
 */

const run = promisify(execFile);

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 25_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const ok = (res: Answer): Record<string, unknown> => {
  expect(res.status, JSON.stringify(res.body).slice(0, 600)).toBe(200);
  return res.body;
};

const names = (res: Answer): string[] => ((res.body.entries as Array<{ name: string }> | undefined) ?? []).map((e) => e.name);
const paths = (res: Answer): string[] => (ok(res).matches as Array<{ path: string }>).map((m) => m.path);

const HAND_BOOK = 'Hand Book';
const RITA = { email: 'rita@example.com', name: 'Rita Reader' };
const DRAFT_NAME = 'admin/grep-draft';

const SAVED = `${KB}/KnowledgeBase/saved.md`;
const COMMITTED = `${KB}/KnowledgeBase/committed.md`;
const GONE = `${KB}/KnowledgeBase/gone.md`;
const UNTOUCHED = `${KB}/KnowledgeBase/untouched.md`;
const OTHER = `${KB}/${HAND_BOOK}/other.md`;
const SECRET = `${KB}/${HAND_BOOK}/secret.md`;

describe.skipIf(!PG_ADMIN_URL)('grep on a draft, with two repositories', () => {
  let p: PersonalPlatform;
  let rita: Person;
  let ritasSpace: string;
  let draft: string;
  const before = process.env.KB_SAVE_BUNDLE_WINDOW_MS;
  const gitOf = async (args: string[]) => (await run('git', ['-C', p.repository, ...args])).stdout.trim();
  const plain = (ref: string) => ref.replace(/^~[^~]+~/, '');

  beforeAll(async () => {
    process.env.KB_SAVE_BUNDLE_WINDOW_MS = '600000';
    p = await startPersonalPlatform();
    const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: HAND_BOOK });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await eventually('the space at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes(HAND_BOOK));
    for (const [path, content] of [
      [OTHER, 'zebra in the other repository\n'],
      [SECRET, 'zebra kept secret\n'],
      [UNTOUCHED, 'zebra the draft did not touch\n'],
      [GONE, 'zebra the draft deletes\n'],
    ]) {
      ok(await p.admin.tool('write_file', { branch: 'main', path, content }));
    }
    // The default branch's writes are on the host before the draft is made from it.
    await eventually('main on the host', async () => (await gitOf(['show', 'main:KnowledgeBase/gone.md']).catch(() => '')).includes('zebra'));

    rita = await p.person(RITA.email, RITA.name);
    const grant = async (path: string, action: string) =>
      eventually(`${action} read on ${path}`, async () => {
        const got = await p.admin.tool('set_access', { path: `${KB}/${path}`, action, verb: 'read', principal: `${RITA.name} <${RITA.email}>` });
        return got.status === 200 ? got : null;
      });
    await grant(HAND_BOOK, 'grant');
    await grant(`${HAND_BOOK}/secret.md`, 'deny');
    const own = await rita.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(own.status, JSON.stringify(own.body)).toBeLessThan(300);
    ritasSpace = (own.body.space as { name: string }).name;
    ok(await rita.tool('write_file', { branch: 'main', path: `${KB}/${ritasSpace}/mine.md`, content: 'zebra of my own\n' }));

    draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: DRAFT_NAME, space: 'KnowledgeBase' })).branch as { name: string }).name;
    // Committed on the draft: a new file and a deletion, shared (bundled) at once.
    ok(await p.admin.tool('write_file', { branch: draft, path: COMMITTED, content: 'zebra committed on the draft\n' }));
    ok(await p.admin.tool('delete_file', { branch: draft, path: GONE }));
    ok(await p.admin.call('POST', `/workspace/${encodeURIComponent(draft.startsWith('~') ? draft : `~primary~${draft}`)}/workflow/share`));
    // Only a save on the draft.
    ok(await p.admin.tool('write_file', { branch: draft, path: SAVED, content: 'zebra only saved on the draft\n' }));
  }, PG_TEST_TIMEOUT * 2);

  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
    if (before === undefined) delete process.env.KB_SAVE_BUNDLE_WINDOW_MS;
    else process.env.KB_SAVE_BUNDLE_WINDOW_MS = before;
  }, PG_TEST_TIMEOUT);

  it('the draft is as the cases need: one file committed, one deleted, one only a save', async () => {
    expect(await gitOf(['show', `${plain(draft)}:KnowledgeBase/committed.md`])).toBe('zebra committed on the draft');
    await expect(gitOf(['show', `${plain(draft)}:KnowledgeBase/gone.md`])).rejects.toThrow();
    await expect(gitOf(['show', `${plain(draft)}:KnowledgeBase/saved.md`])).rejects.toThrow();
    expect(String(ok(await p.admin.tool('read_file', { branch: draft, path: SAVED })).content)).toBe('zebra only saved on the draft\n');
  }, PG_TEST_TIMEOUT);

  // The lead's Windows machine answered no match here, for a committed file too.
  it('with a path, on Linux: finds the committed file, the saved file and the untouched one, not the deleted one', async () => {
    const found = paths(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', path: `${KB}/KnowledgeBase` }));
    expect(found.sort()).toEqual([COMMITTED, SAVED, UNTOUCHED].sort());
    expect(paths(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', path: COMMITTED }))).toEqual([COMMITTED]);
    expect(paths(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', path: SAVED }))).toEqual([SAVED]);
  }, PG_TEST_TIMEOUT);

  it('with no path, by a plain draft name and by a branch reference: the draft as it holds the first repository, the other repository from its default branch, each file once', async () => {
    for (const branch of [plain(draft), `~primary~${plain(draft)}`]) {
      const res = await p.admin.tool('grep', { branch, pattern: 'zebra' });
      expect(ok(res).truncated, branch).toBe(false);
      const found = paths(res);
      // Spaces in the order of their names: Hand Book (the other repository), then KnowledgeBase (the draft's).
      expect(found.slice(0, 2).sort(), branch).toEqual([OTHER, SECRET].sort());
      expect(found.slice(2).sort(), branch).toEqual([COMMITTED, SAVED, UNTOUCHED].sort());
      expect(found, branch).not.toContain(GONE);
    }
    // The default branch still has the deleted file, and neither of the draft's.
    const onMain = paths(await p.admin.tool('grep', { branch: 'main', pattern: 'zebra' }));
    expect(onMain).toContain(GONE);
    expect(onMain).not.toContain(SAVED);
    expect(onMain).not.toContain(COMMITTED);
  }, PG_TEST_TIMEOUT);

  it('max_results caps the whole answer across the two kinds of space, and truncated says when the cap cuts', async () => {
    const all = 5; // other, secret (Hand Book) + committed, saved, untouched (the draft)
    const cut = ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', max_results: 3 }));
    expect(cut.truncated).toBe(true);
    const three = (cut.matches as Array<{ path: string }>).map((m) => m.path);
    expect(three).toHaveLength(3);
    expect(three.slice(0, 2).sort()).toEqual([OTHER, SECRET].sort());
    expect([COMMITTED, SAVED, UNTOUCHED]).toContain(three[2]);
    const inside = ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', max_results: 1 }));
    expect(inside.truncated).toBe(true);
    expect(inside.matches as unknown[]).toHaveLength(1);
    const over = ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', max_results: all + 10 }));
    expect(over.truncated).toBe(false);
    expect(over.matches as unknown[]).toHaveLength(all);
  }, PG_TEST_TIMEOUT);

  // Was pinned with the root search below: a search of a draft's space said truncated when it reached the cap,
  // not when more was left. Fixed in 5c0eecd0d.
  it('max_results equal to the number of matches in a space of a draft: all of them, and truncated is false (as on the default branch)', async () => {
    const inSpace = ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', path: `${KB}/KnowledgeBase`, max_results: 3 }));
    expect(inSpace.matches as unknown[]).toHaveLength(3);
    expect(inSpace.truncated).toBe(false);
  }, PG_TEST_TIMEOUT);

  // ACCEPTED (lead, after 5c0eecd0d): a ROOT search on a draft that reaches the cap still says truncated
  // (database-space-tools.ts, `|| matches.length >= max`), where the default branch says false. Kept pinned.
  it.fails('max_results equal to the number of matches on a draft, from the root: all of them, and truncated is false (as on the default branch)', async () => {
    const exact = ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', max_results: 5 }));
    expect(exact.matches as unknown[]).toHaveLength(5);
    expect(exact.truncated).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('max_results equal to the number of matches on the default branch: truncated is false', async () => {
    const onMain = paths(await p.admin.tool('grep', { branch: 'main', pattern: 'zebra' }));
    const exact = ok(await p.admin.tool('grep', { branch: 'main', pattern: 'zebra', max_results: onMain.length }));
    expect(exact.truncated).toBe(false);
  }, PG_TEST_TIMEOUT);

  it('for a member: not a space she may not read, not a file she may not read, and her own personal space', async () => {
    const res = await rita.tool('grep', { branch: draft, pattern: 'zebra' });
    const found = paths(res);
    expect(found).toContain(OTHER);
    expect(found).toContain(`${KB}/${ritasSpace}/mine.md`);
    expect(found).not.toContain(SECRET);
    for (const path of [COMMITTED, SAVED, UNTOUCHED, GONE]) expect(found, path).not.toContain(path);
    expect(found).toHaveLength(2);
  }, PG_TEST_TIMEOUT);
});
