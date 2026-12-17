import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { DbNodeStore } from '../../modules/nodes/index.js';
import { branchForWorkspaceId } from '../../shared/workspace-id.js';
import { KB, startPersonalPlatform, type Answer, type PersonalPlatform, type Person } from './personal-platform.js';

/**
 * Folders and grouped changes through the app (`54944219e`, `7ee4d0d26`):
 * the folder routes of the app on a space's default branch change the nodes,
 * and git follows through the change queue, one commit per change; nothing
 * is written into the working copy by the routes. The plugin rename is the
 * public route over `WorkspaceService.changeTogether`. HTTP, real git and a
 * scratch Postgres (the harness of `personal-platform.ts`).
 */
const run = promisify(execFile);
const WS = '~primary~main';

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Every name in a file tree answer, by its path. */
function pathsIn(tree: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (typeof n.relativePath === 'string') out.push(n.relativePath);
    for (const value of Object.values(n)) if (value && typeof value === 'object') walk(value);
  };
  walk(tree);
  return out;
}

describe.skipIf(!PG_ADMIN_URL)('folders and grouped changes through the app, on a default branch', () => {
  let p: PersonalPlatform;
  let admin: Person;
  let bob: Person;
  let nodes: DbNodeStore;
  let knowledgeId: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    admin = p.admin;
    bob = await p.person('bob@example.com', 'Bob Other');
    nodes = new DbNodeStore(p.core.db);
    const spaces = (await admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string }>;
    knowledgeId = spaces.find((s) => s.name === 'KnowledgeBase')!.id;
    await eventually('the seeded page as a node', () => nodes.byPath(knowledgeId, 'Guide.md'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const ok = (res: Answer): Record<string, unknown> => {
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body;
  };
  const git = async (...args: string[]): Promise<string> => (await run('git', args, { cwd: p.repository })).stdout.trim();
  const settled = () =>
    eventually('every queued change applied', async () => {
      const [{ n }] = (await p.core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows as Array<{ n: number }>;
      return n === 0;
    });
  /** The entries of the queue that are not the access mirror's, which come when the mirror gets to them. */
  const entries = async (): Promise<number> =>
    // Told apart here and not in SQL: a message is encrypted.
    ((await p.core.db.execute(sql`select message from change_queue`)).rows as Array<{ message: string | null }>)
      .filter(({ message }) => message !== 'Update access.md from the access settings').length;
  const listed = async (): Promise<string[]> => pathsIn(ok(await admin.call('GET', `/workspace/${WS}/files`)));
  /** The working copy of the default branch: nothing the routes did is left uncommitted in it. */
  const workingCopyStatus = async (): Promise<string> => {
    const dir = join(await p.core.workspaceService.getWorkspacePath(WS), KB);
    return (await run('git', ['status', '--porcelain'], { cwd: dir })).stdout.trim();
  };
  /**
   * The access mirror writes each space's root access.md once, as a change of
   * its own, whenever its job gets to it: not a change a test makes, and not one to count.
   */
  const MIRROR = '--grep=^Update access\\.md from the access settings$';
  /** The commits in `range` that are not the mirror's. */
  const ownCommits = (range: string): Promise<string> => git('rev-list', '--count', '--invert-grep', MIRROR, range);
  const filesOfCommit = async (sha: string): Promise<string[]> => (await git('show', '--name-only', '--format=', sha)).split('\n').filter(Boolean).sort();
  const lastCommitTouching = (path: string) => git('log', '-n', '1', '--format=%H', 'main', '--', path);

  it(
    'POST directory makes the folder, listed at once with no .gitkeep shown; git gets one commit "Add <path>" with the placeholder; the working copy stays clean',
    async () => {
      const before = await entries();
      ok(await admin.call('POST', `/workspace/${WS}/directory`, { path: `${KB}/KnowledgeBase/NewFolder/Inner` }));
      const now = await listed();
      expect(now.some((path) => path.endsWith('KnowledgeBase/NewFolder/Inner'))).toBe(true);
      expect(now.filter((path) => path.includes('.gitkeep'))).toEqual([]);
      expect(await nodes.byPath(knowledgeId, 'NewFolder/Inner/.gitkeep')).not.toBeNull();
      expect(await entries()).toBe(before + 1);
      await settled();
      const sha = await lastCommitTouching('KnowledgeBase/NewFolder');
      expect(await git('log', '-n', '1', '--format=%s', sha)).toBe('Add NewFolder/Inner');
      expect(await filesOfCommit(sha)).toEqual(['KnowledgeBase/NewFolder/Inner/.gitkeep']);
      expect(await workingCopyStatus()).toBe('');
      // Made again: nothing more.
      ok(await admin.call('POST', `/workspace/${WS}/directory`, { path: `${KB}/KnowledgeBase/NewFolder/Inner` }));
      expect(await entries()).toBe(before + 1);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'deleting the last file of a folder leaves the folder listed; its commit holds the delete and the placeholder',
    async () => {
      ok(await admin.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/Last/only.txt`, content: 'only' }));
      await settled();
      ok(await admin.call('DELETE', `/workspace/${WS}/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/Last/only.txt`)}`));
      const now = await listed();
      expect(now.some((path) => path.endsWith('KnowledgeBase/Last'))).toBe(true);
      expect(now.some((path) => path.endsWith('only.txt'))).toBe(false);
      expect(now.filter((path) => path.includes('.gitkeep'))).toEqual([]);
      await settled();
      const sha = await lastCommitTouching('KnowledgeBase/Last');
      expect(await filesOfCommit(sha)).toEqual(['KnowledgeBase/Last/.gitkeep', 'KnowledgeBase/Last/only.txt']);
      expect(await git('ls-tree', '-r', '--name-only', 'main', 'KnowledgeBase/Last')).toBe('KnowledgeBase/Last/.gitkeep');
      expect(await workingCopyStatus()).toBe('');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'DELETE of a folder is ONE entry and ONE commit, and the folder is gone from the listing and from git',
    async () => {
      ok(
        await admin.tool('write_files', {
          branch: 'main',
          files: ['a.txt', 'b.txt', 'sub/c.txt'].map((f) => ({ path: `${KB}/KnowledgeBase/Box/${f}`, content: f })),
        }),
      );
      await settled();
      const before = await entries();
      const head = await git('rev-parse', 'main');
      const res = ok(await admin.call('DELETE', `/workspace/${WS}/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/Box`)}`));
      expect(res).toMatchObject({ status: 'deleted', count: 3 });
      expect(await entries()).toBe(before + 1);
      expect((await listed()).some((path) => path.includes('KnowledgeBase/Box'))).toBe(false);
      await settled();
      expect(await ownCommits(`${head}..main`)).toBe('1');
      expect(await git('ls-tree', '-r', '--name-only', 'main', 'KnowledgeBase/Box')).toBe('');
      expect(await workingCopyStatus()).toBe('');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a folder made and deleted at once (before git has it) is gone, and git ends without it',
    async () => {
      ok(await admin.call('POST', `/workspace/${WS}/directory`, { path: `${KB}/KnowledgeBase/Quick` }));
      ok(await admin.call('DELETE', `/workspace/${WS}/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/Quick`)}`));
      expect(await nodes.byPath(knowledgeId, 'Quick')).toBeNull();
      expect((await listed()).some((path) => path.includes('KnowledgeBase/Quick'))).toBe(false);
      await settled();
      expect(await git('ls-tree', '-r', '--name-only', 'main', 'KnowledgeBase/Quick')).toBe('');
      expect(await workingCopyStatus()).toBe('');
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'a file in the folder locked by another person refuses the whole delete, with nothing removed and nothing queued',
    async () => {
      ok(
        await admin.tool('write_files', {
          branch: 'main',
          files: ['a.txt', 'b.txt', 'c.txt'].map((f) => ({ path: `${KB}/KnowledgeBase/Held/${f}`, content: f })),
        }),
      );
      // Bob may change the folder, so he may hold a lock in it.
      ok(
        await admin.call('POST', `/workspace/${WS}/access/grant`, {
          path: `${KB}/KnowledgeBase/Held`, kind: 'folder', verb: 'write', principal: { kind: 'user', email: bob.email, displayName: 'Bob Other' },
        }),
      );
      await settled();
      const lock = await bob.call('POST', `/workspace/${WS}/workflow/locks`, { branch: branchForWorkspaceId(WS), path: `${KB}/KnowledgeBase/Held/b.txt` });
      expect(lock.body, JSON.stringify(lock.body)).toMatchObject({ acquired: true });
      const before = await entries();
      const res = await admin.call('DELETE', `/workspace/${WS}/file?path=${encodeURIComponent(`${KB}/KnowledgeBase/Held`)}`);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(JSON.stringify(res.body)).toMatch(/being edited by Bob Other/);
      for (const f of ['a.txt', 'b.txt', 'c.txt']) expect(await nodes.byPath(knowledgeId, `Held/${f}`), f).not.toBeNull();
      expect(await entries()).toBe(before);
    },
    PG_TEST_TIMEOUT,
  );

  it(
    'the plugin rename (changeTogether) is one change and one commit with the rename as its message; the plugin is renamed at once',
    async () => {
      const made = await admin.call('POST', '/plugins', { name: 'folder-test-plugin', in: 'Skills' });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      await settled();
      const head = await git('rev-parse', 'main');
      const before = await entries();
      const renamed = ok(await admin.call('PATCH', '/plugins/folder-test-plugin', { name: 'folder-test-renamed', displayName: 'Folder Test Renamed' }));
      expect(renamed).toMatchObject({ name: 'folder-test-renamed', displayName: 'Folder Test Renamed' });
      expect(await entries()).toBe(before + 1);
      await settled();
      expect(await ownCommits(`${head}..main`)).toBe('1');
      const rename = await git('log', '-n', '1', '--format=%H', '--invert-grep', MIRROR, 'main');
      expect(await git('log', '-n', '1', '--format=%s', rename)).toBe('Rename plugin folder-test-plugin to folder-test-renamed');
      const changed = await filesOfCommit(rename);
      expect(changed.length).toBeGreaterThan(0);
      for (const file of changed) expect(await git('show', `main:${file}`)).toContain('folder-test-renamed');
      expect(await workingCopyStatus()).toBe('');
    },
    PG_TEST_TIMEOUT,
  );
});
