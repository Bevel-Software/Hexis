import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { DbChangeQueue } from '../../modules/change-queue/index.js';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import { startPersonalPlatform, KB, ADMIN_EMAIL, type Answer, type PersonalPlatform } from './personal-platform.js';

/**
 * Plugins, tools and personal folders on the nodes, through the whole
 * server: HTTP, real git and a scratch Postgres. Each change is checked four
 * ways: the answer, what is listed at once, the one queue entry (author,
 * message, items), and, after the change runner, the commit on the git host
 * and a clean working tree.
 */
const run = promisify(execFile);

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

const ok = (res: Answer): Record<string, unknown> => {
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
};

const SKILL = (id: string) => `---\nid: ${id}\nname: ${id}\ndescription: The ${id} skill\n---\n# ${id}\n\nDo it.\n`;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const SEEDED = {
  'Skills/Eng/deploy/SKILL.md': SKILL('deploy'),
  'Plugins/GTM/plugin.json': json({
    name: 'gtm',
    displayName: 'GTM',
    extensions: { 'software.bevel.hexis': { mcpServers: { vendor: { headers: { Authorization: 'Bearer ${VENDOR_KEY}' }, variables: [{ name: 'VENDOR_KEY', scope: 'user' }] } } } },
  }),
  'Plugins/GTM/mcp.json': json({
    mcpServers: {
      vendor: { type: 'streamable-http', url: 'https://v.example/mcp' },
      other: { type: 'streamable-http', url: 'https://o.example/mcp' },
    },
  }),
  'Plugins/GTM/tools/weather.tool': '---\nid: weather\ntype: http\nurl: https://weather.example/utcp\n---\n',
  // The admin owns GTM: deleting a tool of a plugin is its owners' alone.
  'Plugins/GTM/access.md': '---\n---\nowner:\n  - Admin <admin@example.com>\n',
  // Two pages with one id: the id repair gives the second an id of its own.
  'KnowledgeBase/Twin One.md': '---\nid: twin\n---\n# One\n',
  'KnowledgeBase/Twin Two.md': '---\nid: twin\n---\n# Two\n',
};

describe.skipIf(!PG_ADMIN_URL)('plugins, tools and personal folders on the nodes, through the whole server', () => {
  let p: PersonalPlatform;
  /** The server's checkout of the first repository's default branch. */
  let repo: string;
  let queue: DbChangeQueue;

  const host = async (...args: string[]) => (await run('git', args, { cwd: p.repository, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const hostHead = async () => (await host('rev-parse', 'main')).trim();
  const status = async () => (await run('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo })).stdout;
  const lastId = async () => ((await p.core.db.execute(sql`select coalesce(max(id), 0)::int as n from change_queue`)).rows[0] as { n: number }).n;

  /** The queue entries made after `mark`, each as author, message and items. */
  const entriesAfter = async (mark: number) => {
    const ids = ((await p.core.db.execute(sql`select id from change_queue where id > ${mark} order by id`)).rows as Array<{ id: string | number }>).map((r) => Number(r.id));
    const out: Array<{ author: string; name: string; madeBy: string | null; message: string | null; items: string[] }> = [];
    for (const id of ids) {
      const entry = (await queue.byId(id))!;
      const items = await queue.itemsOf(id);
      out.push({
        author: entry.author.email,
        name: entry.author.name,
        madeBy: entry.madeBy?.email ?? null,
        message: entry.message,
        items: items.map((item) => `${item.operation} ${item.path}${item.newPath ? ` -> ${item.newPath}` : ''}`),
      });
    }
    return out;
  };

  /** Every queued change applied, and the checkout has stopped moving. */
  const settled = async () => {
    await eventually('every queued change applied', async () =>
      ((await p.core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows[0] as { n: number }).n === 0,
    );
  };

  /**
   * The commits on the git host since `from`: author and subject, oldest
   * first. The access mirror's own commit of the access.md files, which a
   * rule change earlier may bring at any moment, is a change of its own and
   * left out.
   */
  const commitsSince = async (from: string) =>
    (await host('log', '--reverse', '--format=%ae%x09%s', `${from}..main`)).split('\n').filter(Boolean).map((line) => {
      const [author, subject] = line.split('\t');
      return { author, subject };
    }).filter((commit) => commit.subject !== 'Update access.md from the access settings');
  const onHost = (path: string) => host('cat-file', '-e', `main:${path}`).then(() => true, () => false);
  const hostText = (path: string) => host('show', `main:${path}`).then((out) => out, () => null);

  /** Run a change: its answer, then the entries it queued and, after the runner, its commits. */
  const change = async <T>(make: () => Promise<T>) => {
    await settled();
    const mark = await lastId();
    const from = await hostHead();
    const answer = await make();
    // The access mirror's own entry may land in the same moment: a change of its own, as above.
    const entries = (await entriesAfter(mark)).filter((entry) => entry.message !== 'Update access.md from the access settings');
    return {
      answer,
      entries,
      committed: async () => {
        await settled();
        return commitsSince(from);
      },
    };
  };

  const pluginsListed = async () => ((ok(await p.admin.call('GET', '/plugins')).plugins ?? []) as Array<{ name: string; displayName?: string; linkedRoots?: string[] }>);

  beforeAll(async () => {
    p = await startPersonalPlatform({ seeded: SEEDED });
    repo = join(await p.core.workspaceService.getWorkspacePath(p.core.kb.landingBranch), KB);
    queue = new DbChangeQueue(p.core.db);
    // The id repair of the twins runs after the start: let it land before the first case counts entries.
    await eventually('the id repair of the twins', async () => (await entriesAfter(0)).some((entry) => entry.message?.endsWith('an id of its own')));
    await settled();
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('a plugin made in the first repository\'s Skills space is listed at once, every time', async () => {
    for (const n of [1, 2, 3, 4, 5]) {
      const name = `Quick ${n}`;
      const made = await change(() => p.admin.call('POST', '/plugins', { name, in: 'Skills' }));
      expect(made.answer.status, JSON.stringify(made.answer.body)).toBe(201);
      expect((await pluginsListed()).map((plugin) => plugin.displayName), `listed at once, try ${n}`).toContain(name);
      expect(made.entries).toEqual([{ author: ADMIN_EMAIL, name: expect.any(String), madeBy: null, message: `Add Quick ${n}/plugin.json`, items: [`write Skills/Quick ${n}/plugin.json`] }]);
    }
    await settled();
    expect(await status()).toBe('');
  }, PG_TEST_TIMEOUT);

  describe('plugin links', () => {
    it('link: answered, listed at once, one change as the person, its commit, a clean tree', async () => {
      const linked = await change(() => p.admin.call('POST', '/plugins/gtm/links', { skillPath: 'Skills/Eng/deploy' }));
      expect(ok(linked.answer)).toMatchObject({ root: 'Skills/Eng/deploy' });
      expect((await pluginsListed()).find((plugin) => plugin.name === 'gtm')?.linkedRoots).toEqual(['Skills/Eng/deploy']);
      expect(linked.entries).toEqual([{ author: ADMIN_EMAIL, name: expect.any(String), madeBy: null, message: 'Update GTM/plugin.json', items: ['write Plugins/GTM/plugin.json'] }]);
      expect(await linked.committed()).toEqual([{ author: ADMIN_EMAIL, subject: 'Update GTM/plugin.json' }]);
      expect(JSON.parse((await hostText('Plugins/GTM/plugin.json'))!).extensions['software.bevel.hexis'].skills).toEqual(['deploy']);
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);

    it('repair: writes rules and no file, so nothing is queued', async () => {
      const repaired = await change(() => p.admin.call('POST', '/plugins/gtm/links/repair', { skillPath: 'Skills/Eng/deploy' }));
      expect(repaired.answer.status, JSON.stringify(repaired.answer.body)).toBe(200);
      expect(repaired.entries).toEqual([]);
      expect(await repaired.committed()).toEqual([]);
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);

    it('unlink: answered, gone from the list at once, one change as the person, its commit, a clean tree', async () => {
      const unlinked = await change(() => p.admin.call('DELETE', `/plugins/gtm/links?skillPath=${encodeURIComponent('Skills/Eng/deploy')}`));
      expect(ok(unlinked.answer)).toMatchObject({ root: 'Skills/Eng/deploy' });
      expect((await pluginsListed()).find((plugin) => plugin.name === 'gtm')?.linkedRoots ?? []).toEqual([]);
      expect(unlinked.entries).toEqual([{ author: ADMIN_EMAIL, name: expect.any(String), madeBy: null, message: 'Update GTM/plugin.json', items: ['write Plugins/GTM/plugin.json'] }]);
      expect(await unlinked.committed()).toEqual([{ author: ADMIN_EMAIL, subject: 'Update GTM/plugin.json' }]);
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);
  });

  describe('MCP servers and tools', () => {
    it('an MCP server edit writes mcp.json and plugin.json as one change and one commit', async () => {
      const edited = await change(() =>
        p.admin.call('PUT', '/tools/vendor/server', {
          transport: 'streamable-http',
          url: 'https://v2.example/mcp',
          authHeaders: { Authorization: 'Bearer ${VENDOR_TOKEN}' },
          variables: [{ name: 'VENDOR_TOKEN', scope: 'user' }],
        }),
      );
      expect(edited.answer.status, JSON.stringify(edited.answer.body)).toBeLessThan(300);
      expect(JSON.stringify(ok(await p.admin.call('GET', '/tools/vendor/server')))).toContain('https://v2.example/mcp');
      expect(edited.entries).toEqual([
        { author: ADMIN_EMAIL, name: expect.any(String), madeBy: null, message: 'Update Plugins/GTM/mcp.json', items: ['write Plugins/GTM/mcp.json', 'write Plugins/GTM/plugin.json'] },
      ]);
      expect(await edited.committed()).toEqual([{ author: ADMIN_EMAIL, subject: 'Update Plugins/GTM/mcp.json' }]);
      expect(await hostText('Plugins/GTM/mcp.json')).toContain('https://v2.example/mcp');
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);

    it('a server removed with DELETE /tools/:slug leaves its sibling, as one change and one commit', async () => {
      const removed = await change(() => p.admin.call('DELETE', '/tools/vendor'));
      expect(removed.answer.status, JSON.stringify(removed.answer.body)).toBeLessThan(300);
      expect((await p.admin.call('GET', '/tools/vendor/server')).status).toBe(404);
      expect(removed.entries).toEqual([
        { author: ADMIN_EMAIL, name: expect.any(String), madeBy: null, message: 'Remove vendor from Plugins/GTM/mcp.json', items: ['write Plugins/GTM/mcp.json', 'write Plugins/GTM/plugin.json'] },
      ]);
      expect(await removed.committed()).toEqual([{ author: ADMIN_EMAIL, subject: 'Remove vendor from Plugins/GTM/mcp.json' }]);
      expect(Object.keys(JSON.parse((await hostText('Plugins/GTM/mcp.json'))!).mcpServers)).toEqual(['other']);
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);

    it('a .tool file removed with DELETE /tools/:slug is gone at once, one removal and one commit, nothing parked', async () => {
      const removed = await change(() => p.admin.call('DELETE', '/tools/weather'));
      expect(removed.answer.status, JSON.stringify(removed.answer.body)).toBeLessThan(300);
      expect(JSON.stringify(ok(await p.admin.call('GET', '/tools')))).not.toContain('"weather"');
      // The folder it leaves empty stays a folder: git keeps it by a .gitkeep, in the same change.
      expect(removed.entries).toEqual([
        { author: ADMIN_EMAIL, name: expect.any(String), madeBy: null, message: 'Delete GTM/tools/weather.tool', items: ['delete Plugins/GTM/tools/weather.tool', 'write Plugins/GTM/tools/.gitkeep'] },
      ]);
      expect(await removed.committed()).toEqual([{ author: ADMIN_EMAIL, subject: 'Delete GTM/tools/weather.tool' }]);
      expect(await onHost('Plugins/GTM/tools/weather.tool')).toBe(false);
      expect((await host('ls-tree', '-r', '--name-only', 'main', '--', 'Plugins/GTM')).includes('.deleting-')).toBe(false);
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);
  });

  describe('personal folders', () => {
    it('POST /plugins/personal makes the personal plugin as one change by the person, and a clean tree', async () => {
      const kai = await p.person('kai@example.com', 'Kai Own');
      const made = await change(() => kai.call('POST', '/plugins/personal'));
      const body = ok(made.answer);
      expect(made.entries.length, JSON.stringify(made.entries)).toBe(1);
      expect(made.entries[0]).toMatchObject({ author: kai.email, madeBy: null });
      const commits = await made.committed();
      expect(commits.map((c) => c.author)).toEqual([kai.email]);
      expect(commits[0]!.subject).toBe(made.entries[0]!.message);
      console.log('[plugins-on-nodes] personal plugin', JSON.stringify({ body, entries: made.entries, commits }));
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);

    it('POST /knowledge/personal makes the personal folder as one change by the person, and a clean tree', async () => {
      const lea = await p.person('lea@example.com', 'Lea Own');
      const made = await change(() => lea.call('POST', '/knowledge/personal'));
      const body = ok(made.answer);
      expect(made.entries.length, JSON.stringify(made.entries)).toBe(1);
      expect(made.entries[0]).toMatchObject({ author: lea.email, madeBy: null });
      const commits = await made.committed();
      expect(commits.map((c) => c.author)).toEqual([lea.email]);
      console.log('[plugins-on-nodes] personal folder', JSON.stringify({ body, entries: made.entries, commits }));
      // Asked again: nothing more.
      const again = await change(() => lea.call('POST', '/knowledge/personal'));
      expect(ok(again.answer)).toMatchObject({ created: false });
      expect(again.entries).toEqual([]);
      expect(await status()).toBe('');
    }, PG_TEST_TIMEOUT);
  });

  it('the id repair gives the second twin an id of its own, as the platform, in one commit', async () => {
    await settled();
    const commits = (await host('log', '--format=%ae%x09%an%x09%s', 'main', '--', 'KnowledgeBase/Twin Two.md', 'KnowledgeBase/Twin One.md')).split('\n').filter(Boolean);
    const repairs = commits.filter((line) => line.endsWith('an id of its own'));
    expect(repairs, commits.join(' | ')).toHaveLength(1);
    const [email, name, subject] = repairs[0]!.split('\t');
    expect(name).toBe('Bevel Workflow');
    // The path is the file's path in its space.
    expect(subject).toMatch(/^Give Twin (One|Two)\.md an id of its own$/);
    const texts = [await hostText('KnowledgeBase/Twin One.md'), await hostText('KnowledgeBase/Twin Two.md')];
    const ids = texts.map((text) => /\nid: ([^\n]+)\n/.exec(`\n${text}`)?.[1]);
    expect(new Set(ids).size, JSON.stringify(ids)).toBe(2);
    // The queue entry says the same: the platform, the message, the one file.
    const entries = (await entriesAfter(0)).filter((entry) => entry.message?.endsWith('an id of its own'));
    expect(entries).toEqual([{ author: email, name: 'Bevel Workflow', madeBy: null, message: subject, items: [expect.stringMatching(/^write KnowledgeBase\/Twin (One|Two)\.md$/)] }]);
    expect(await status()).toBe('');
  }, PG_TEST_TIMEOUT);
});

describe.skipIf(!PG_ADMIN_URL)('the first-run note after a starter pack, read from the nodes', () => {
  let p: PersonalPlatform;
  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('answers the pack, gives the note at once from the nodes, commits the pages into clean trees, and drops the note once a page is the person\'s', async () => {
    const mark = ((await p.core.db.execute(sql`select coalesce(max(id), 0)::int as n from change_queue`)).rows[0] as { n: number }).n;
    const pack = ok(await p.admin.call('POST', '/onboarding/starter-pack', { id: 'sales' }));
    expect(pack).toMatchObject({ id: 'sales', pages: 6, skills: 36, spaces: ['Sales', 'Sales Skills and Tools'] });
    // At once, whatever git has yet: the pages are the space's nodes, untouched starter pages.
    const first = ok(await p.admin.tool('start_session', {}));
    expect(first.firstRun).toEqual(expect.stringContaining('the space `Sales/` holds the Sales starter pages'));
    // The pack's changes are queued, and the runner commits them all.
    const entries = ((await p.core.db.execute(sql`select id, status from change_queue where id > ${mark} order by id`)).rows as Array<{ id: number }>).length;
    expect(entries).toBeGreaterThan(0);
    await eventually('every queued change applied', async () =>
      ((await p.core.db.execute(sql`select count(*)::int as n from change_queue where status <> 'applied'`)).rows[0] as { n: number }).n === 0,
    );
    for (const key of ['sales', 'sales-skills-and-tools']) {
      const dir = join(await p.core.workspaceService.getWorkspacePath(workspaceIdForBranch(p.core.kb.defaultBranchOfRepository(key))), KB);
      const tree = (await run('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir })).stdout;
      expect(tree, key).toBe('');
      const files = (await run('git', ['ls-files'], { cwd: dir })).stdout.split('\n').filter(Boolean);
      expect(files.length, key).toBeGreaterThan(0);
    }
    // Still the note after git has the pages: nothing of the person's is there yet.
    expect(ok(await p.admin.tool('start_session', {})).firstRun).toEqual(expect.any(String));
    // A page of the person's: the knowledge base is no longer new, at once.
    ok(await p.admin.tool('write_file', { branch: 'main', path: 'Sales/Our notes.md', content: '---\nid: our-notes\n---\n# Our notes\n' }));
    expect(ok(await p.admin.tool('start_session', {})).firstRun).toBeUndefined();
  }, PG_TEST_TIMEOUT);
});
