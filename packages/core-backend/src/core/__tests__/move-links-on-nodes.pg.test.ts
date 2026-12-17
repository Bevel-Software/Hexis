import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A move on a default branch rewrites the links that name the old path
 * (92e552ba6), and compare_file sees what is saved and not committed yet
 * (466b24d65), through the whole server on Postgres with real git.
 *
 * The move is run in a space that is a folder of the first repository, in a
 * space kept by Hexis in a repository of its own, and in a personal space.
 */

const run = promisify(execFile);
const git = async (dir: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd: dir, maxBuffer: 16 * 1024 * 1024 })).stdout;

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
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

const ok = (res: Answer, what = ''): Record<string, unknown> => {
  expect(res.status, `${what} ${JSON.stringify(res.body).slice(0, 800)}`).toBe(200);
  return res.body;
};

const UNSEARCHED = 'Links in files you cannot read were not searched, and may still point at the old path.';
const STALE = 'A page changed while the move was being planned, so nothing was moved. Run the move again.';
const WES = { email: 'wes@example.com', name: 'Wes Writer' };

interface RepoSpace {
  name: string;
  id: string;
  workspaceId: string;
  remote: string;
  prefix: string;
  spaceArg: Record<string, string>;
  /** Another space. */
  other: string;
  /** The key of its repository, as a branch reference names it. */
  repoKey: string;
}
type Setup = (p: PersonalPlatform) => Promise<RepoSpace>;

const names = (res: Answer): string[] => ((res.body.entries as Array<{ name: string }> | undefined) ?? []).map((e) => e.name);

const keptByHexis: Setup = async (p) => {
  const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Hand Book' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const space = made.body.space as { id: string; defaultBranch: string };
  await eventually('the space at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Hand Book'));
  return {
    name: 'Hand Book',
    id: space.id,
    workspaceId: space.defaultBranch,
    remote: join(p.backupsRoot, 'managed-repositories', 'hand-book', 'knowledge-base.git'),
    prefix: '',
    spaceArg: { space: 'Hand Book' },
    other: 'KnowledgeBase',
    repoKey: 'hand-book',
  };
};

const folderOfFirst: Setup = async (p) => {
  const spaces = (await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string; defaultBranch: string }>;
  const space = spaces.find((s) => s.name === 'KnowledgeBase')!;
  await eventually('the seeded page as a node', () => p.core.spaces.files.at(space.id, 'Guide.md'));
  return { name: 'KnowledgeBase', id: space.id, workspaceId: space.defaultBranch, remote: p.repository, prefix: 'KnowledgeBase/', spaceArg: {}, other: 'Skills', repoKey: 'primary' };
};

describe.skipIf(!PG_ADMIN_URL).each([
  ['a folder of the first repository', folderOfFirst],
  ['kept by Hexis in a repository of its own', keptByHexis],
] as Array<[string, Setup]>)('move_file on a default branch rewrites links, in a space %s', (label, setup) => {
  let p: PersonalPlatform;
  let s: RepoSpace;
  let wes: Person;
  let top: string;
  const tag = label.startsWith('a folder') ? 'first' : 'kept';
  const before = process.env.KB_SAVE_BUNDLE_WINDOW_MS;

  const at = (rel: string) => `${top}/${rel}`;
  const nodeAt = (path: string) => p.core.spaces.files.at(s.id, path);
  const textOf = async (path: string) => (await nodeAt(path))?.content ?? null;
  const committed = (path: string) => git(s.remote, 'show', `main:${s.prefix}${path}`).then((out) => out, () => null);
  // The access mirror commits on its own time ('Update access.md from the access settings', after a grant), so one
  // can land between a count and the change it measures: counted are the other commits only.
  const commitCount = async (ref = 'main') =>
    Number((await git(s.remote, 'rev-list', '--count', '--invert-grep', '--grep=^Update access.md from the access settings$', ref)).trim());
  const queueEntries = async (): Promise<number> => {
    const res = (await p.core.db.execute(
      sql`select count(*)::int as n from change_queue q where q.workspace_id = ${s.workspaceId} and exists (select 1 from change_queue_items i where i.queue_id = q.id and i.path not like ${'%access.md'})`,
    )) as unknown as { rows: Array<{ n: number }> };
    return res.rows[0]!.n;
  };
  const settled = () =>
    eventually('the queue drained', async () => {
      const res = (await p.core.db.execute(
        sql`select count(*)::int as n from change_queue where workspace_id = ${s.workspaceId} and status in ('waiting', 'applying')`,
      )) as unknown as { rows: Array<{ n: number }> };
      return res.rows[0]!.n === 0;
    });
  /** Write these pages on main as the admin, and wait until git has them and nothing waits. */
  const seed = async (files: Record<string, string>) => {
    for (const [rel, content] of Object.entries(files)) ok(await p.admin.tool('write_file', { branch: 'main', path: at(rel), content }), `write ${rel}`);
    for (const rel of Object.keys(files)) await eventually(`${rel} in git`, async () => (await committed(rel)) !== null);
    await settled();
  };
  const grant = async (path: string, verb: string, who: { email: string; name: string }, action = 'grant') =>
    eventually(`${action} ${verb} on ${path}`, async () => {
      const got = await p.admin.tool('set_access', { path: at(path), action, verb, principal: `${who.name} <${who.email}>` });
      return got.status === 200 ? got : null;
    });
  const draftOf = async (name: string) => (ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/${name}-${tag}`, ...s.spaceArg }), 'create_branch').branch as { name: string }).name;
  const plain = (ref: string) => ref.replace(/^~[^~]+~/, '');
  const refOf = (branch: string) => (branch.startsWith('~') ? branch : `~${s.repoKey}~${branch}`);
  const mainRef = () => `~${s.repoKey}~main`;
  /** A page's body, without the frontmatter the nodes give a page. */
  const body = (text: string | null) => (text ?? '').replace(/^---\n[\s\S]*?\n---\n/, '');

  beforeAll(async () => {
    // A draft's saves are not bundled by the window during a test: only what a call commits is.
    process.env.KB_SAVE_BUNDLE_WINDOW_MS = '600000';
    p = await startPersonalPlatform();
    s = await setup(p);
    top = `${KB}/${s.name}`;
    wes = await p.person(WES.email, WES.name);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
    if (before === undefined) delete process.env.KB_SAVE_BUNDLE_WINDOW_MS;
    else process.env.KB_SAVE_BUNDLE_WINDOW_MS = before;
  }, PG_TEST_TIMEOUT);

  it('A1 a file moved to another folder and renamed: the link to it and the link out of it are rewritten, in the one commit of the move, and the nodes hold it at once', async () => {
    await seed({
      'M1/Stay/index.md': '# Index\n[t](../Docs/target.md) and [h](../Docs/target.md#part)\n',
      'M1/Docs/target.md': '# Target\nBack to [i](../Stay/index.md).\n',
    });
    const commits = await commitCount();
    const queued = await queueEntries();
    const moved = ok(await p.admin.tool('move_file', { branch: 'main', src: at('M1/Docs/target.md'), dest: at('M1/Archive/2026/renamed.md') }));
    expect(moved).toMatchObject({ moved: true, message: 'Moved.', kind: 'file' });
    expect(moved.links).toEqual({
      filesEdited: 2,
      linksRewritten: 3,
      edits: [
        { path: at('M1/Archive/2026/renamed.md'), from: '../Stay/index.md', to: '../../Stay/index.md' },
        { path: at('M1/Stay/index.md'), from: '../Docs/target.md', to: '../Archive/2026/renamed.md' },
        { path: at('M1/Stay/index.md'), from: '../Docs/target.md#part', to: '../Archive/2026/renamed.md#part' },
      ],
      notRewritten: [],
    });
    // The nodes at once.
    expect(body(await textOf('M1/Stay/index.md'))).toBe('# Index\n[t](../Archive/2026/renamed.md) and [h](../Archive/2026/renamed.md#part)\n');
    expect(body(await textOf('M1/Archive/2026/renamed.md'))).toBe('# Target\nBack to [i](../../Stay/index.md).\n');
    expect(await nodeAt('M1/Docs/target.md')).toBeNull();
    // One queue entry, one commit, holding the move and the edit.
    await eventually('the move in git', async () => (await committed('M1/Archive/2026/renamed.md')) !== null);
    await settled();
    expect(await queueEntries()).toBe(queued + 1);
    expect(await commitCount()).toBe(commits + 1);
    // The last commit that is not the access mirror's, which may land after the move (see commitCount).
    const moveCommit = (await git(s.remote, 'log', '-1', '--format=%H', '--invert-grep', '--grep=^Update access.md from the access settings$', 'main')).trim();
    const show = (await git(s.remote, 'show', '--name-status', '--no-renames', '--format=%s', moveCommit)).trim().split('\n').filter(Boolean);
    expect(show[0]).toBe('Move M1/Docs/target.md to M1/Archive/2026/renamed.md');
    // The folder the file left is kept by a .gitkeep (a folder is a node of its own since 54944219e).
    expect(show.slice(1).sort()).toEqual([
      `A\t${s.prefix}M1/Archive/2026/renamed.md`,
      `A\t${s.prefix}M1/Docs/.gitkeep`,
      `D\t${s.prefix}M1/Docs/target.md`,
      `M\t${s.prefix}M1/Stay/index.md`,
    ]);
    expect(await committed('M1/Stay/index.md')).toBe(await textOf('M1/Stay/index.md'));
    expect(await committed('M1/Archive/2026/renamed.md')).toBe(await textOf('M1/Archive/2026/renamed.md'));
  }, PG_TEST_TIMEOUT);

  it('A2 a folder moved: links between its files stay, links into it and out of it are rewritten', async () => {
    await seed({
      'M2/Box/a.md': '[b](b.md) [o](../Out/o.md)\n',
      'M2/Box/b.md': '[a](./a.md)\n',
      'M2/Out/o.md': '[a](../Box/a.md)\n',
    });
    const commits = await commitCount();
    const moved = ok(await p.admin.tool('move_file', { branch: 'main', src: at('M2/Box'), dest: at('M2/Deep/Crate') }));
    expect(moved).toMatchObject({ moved: true, kind: 'folder', descendants: 2 });
    expect(moved.links).toMatchObject({ filesEdited: 2, linksRewritten: 2 });
    expect(body(await textOf('M2/Deep/Crate/a.md'))).toBe('[b](b.md) [o](../../Out/o.md)\n');
    expect(body(await textOf('M2/Deep/Crate/b.md'))).toBe('[a](./a.md)\n');
    expect(body(await textOf('M2/Out/o.md'))).toBe('[a](../Deep/Crate/a.md)\n');
    await eventually('the folder move in git', async () => (await committed('M2/Deep/Crate/a.md')) !== null);
    await settled();
    expect(await commitCount()).toBe(commits + 1);
    expect(await committed('M2/Out/o.md')).toBe(await textOf('M2/Out/o.md'));
  }, PG_TEST_TIMEOUT);

  // Was pinned for a space kept in a repository of its own (a default branch left the repository form a draft
  // rewrites); fixed by becfa1dfb, which translates that form on a default branch as on a draft.
  it('A3 every link form gives the same report and the same text on a default branch as on a draft', async () => {
    const enc = encodeURI(s.name);
    const repoPath = `${s.prefix}`;
    const links = [
      '# Links',
      '[rel](my%20target.md)',
      '[angle](<my target.md>)',
      '[anchor](my%20target.md#part)',
      `[abs](/${KB}/${repoPath}F3/my%20target.md)`,
      `[abs-name](/${KB}/${enc}/F3/my%20target.md)`,
      '[ref][r]',
      '![img](diagram.svg)',
      '![img-title](./diagram.svg "Diagram")',
      '',
      '[r]: my%20target.md',
      '',
    ].join('\n');
    await seed({
      'F3/my target.md': '# Target\n[home](links.md)\n',
      'F3/diagram.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
      'F3/links.md': links,
      'Far3/far.md': '[far](../F3/my%20target.md) ![d](../F3/diagram.svg)\n',
    });
    const draft = await draftOf('forms');
    const moves = [
      { src: at('F3/my target.md'), dest: at('F3/Sub/your target.md') },
      { src: at('F3/diagram.svg'), dest: at('Art3/diagram.svg') },
    ];
    const pages = ['F3/links.md', 'Far3/far.md', 'F3/Sub/your target.md'];
    const onDraft: unknown[] = [];
    for (const m of moves) onDraft.push(ok(await p.admin.tool('move_file', { branch: draft, ...m }), `draft move ${m.src}`).links);
    const draftText: Record<string, string> = {};
    for (const rel of pages) draftText[rel] = String(ok(await p.admin.tool('read_file', { branch: draft, path: at(rel) }), `draft read ${rel}`).content);
    const onMain: unknown[] = [];
    for (const m of moves) onMain.push(ok(await p.admin.tool('move_file', { branch: 'main', ...m }), `main move ${m.src}`).links);
    for (const rel of pages) console.info(`A3 ${tag} ${rel} draft=${JSON.stringify(draftText[rel])} main=${JSON.stringify(ok(await p.admin.tool("read_file", { branch: "main", path: at(rel) })).content)}`);
    expect(onMain).toEqual(onDraft);
    for (const rel of pages) {
      expect(String(ok(await p.admin.tool('read_file', { branch: 'main', path: at(rel) })).content), rel).toBe(draftText[rel]);
    }
    // Each form was rewritten (not left as it was): the old name is gone from every link.
    const after = body(draftText['F3/links.md']!);
    console.info(`A3 ${tag} links.md after the move: ${JSON.stringify(after)}; report ${JSON.stringify(onMain)}`);
    expect(after).not.toMatch(/my%20target|my target|\(diagram\.svg|\.\/diagram\.svg/);
    expect(body(draftText['Far3/far.md']!)).toBe('[far](../F3/Sub/your%20target.md) ![d](../Art3/diagram.svg)\n');
  }, PG_TEST_TIMEOUT);

  it('A4 rewriteLinks false moves without touching links; dryRun answers the same report, moves nothing, queues nothing, commits nothing', async () => {
    await seed({ 'M4/t.md': '# T\n', 'M4/in.md': '[t](t.md)\n', 'M4/d.md': '# D\n', 'M4/din.md': '[d](d.md)\n' });
    const noRewrite = ok(await p.admin.tool('move_file', { branch: 'main', src: at('M4/t.md'), dest: at('M4/Sub/t.md'), rewriteLinks: false }));
    expect(noRewrite).toMatchObject({ moved: true, message: 'Moved.' });
    expect(noRewrite.links).toBeUndefined();
    expect(body(await textOf('M4/in.md'))).toBe('[t](t.md)\n');
    expect(await nodeAt('M4/Sub/t.md')).not.toBeNull();
    await settled();

    const commits = await commitCount();
    const queued = await queueEntries();
    const dry = ok(await p.admin.tool('move_file', { branch: 'main', src: at('M4/d.md'), dest: at('M4/Sub/d.md'), dryRun: true }));
    expect(dry).toMatchObject({ dryRun: true, allowed: true, message: 'Nothing was moved: this was a dry run.' });
    expect(dry.moved).toBeUndefined();
    expect(dry.links).toMatchObject({ filesEdited: 1, linksRewritten: 1 });
    expect(await nodeAt('M4/d.md')).not.toBeNull();
    expect(await nodeAt('M4/Sub/d.md')).toBeNull();
    expect(body(await textOf('M4/din.md'))).toBe('[d](d.md)\n');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await settled();
    expect(await queueEntries()).toBe(queued);
    expect(await commitCount()).toBe(commits);
    const real = ok(await p.admin.tool('move_file', { branch: 'main', src: at('M4/d.md'), dest: at('M4/Sub/d.md') }));
    expect(real.links).toEqual(dry.links);
    expect(body(await textOf('M4/din.md'))).toBe('[d](Sub/d.md)\n');
  }, PG_TEST_TIMEOUT);

  it('A5 a page the caller may not write is named under notRewritten and the move happens; a page the caller may not read is named nowhere', async () => {
    await seed({
      'A5/Open/t.md': '# T\n',
      'A5/Open/in.md': '[t](t.md)\n',
      'A5/Locked/refs.md': '[t](../Open/t.md)\n',
      'A5/Hidden/secret-refs.md': '[t](../Open/t.md)\n',
    });
    await grant('A5/Open', 'write', WES);
    await grant('A5/Locked', 'read', WES);
    await settled();
    const moved = ok(await wes.tool('move_file', { branch: 'main', src: at('A5/Open/t.md'), dest: at('A5/Open/Sub/t.md') }));
    expect(moved).toMatchObject({ moved: true });
    expect(moved.links).toMatchObject({
      filesEdited: 1,
      notRewritten: [{ path: at('A5/Locked/refs.md'), reason: 'no write access', links: ['../Open/t.md'] }],
      unsearched: UNSEARCHED,
    });
    expect(JSON.stringify(moved)).not.toContain('Hidden');
    expect(JSON.stringify(moved)).not.toContain('secret-refs');
    expect(body(await textOf('A5/Open/in.md'))).toBe('[t](Sub/t.md)\n');
    expect(body(await textOf('A5/Locked/refs.md'))).toBe('[t](../Open/t.md)\n');
    expect(body(await textOf('A5/Hidden/secret-refs.md'))).toBe('[t](../Open/t.md)\n');
    await settled();
  }, PG_TEST_TIMEOUT);

  // A 409 is seen when the edit lands between the plan and the change (round 0 in every run so far), and the
  // edit is never lost. Was pinned: when edit_file read the page before the move's change and wrote after it,
  // its write dropped the link the move rewrote. Since 5a55c8104 edit_file writes only over the text it edited
  // and answers 409 (space-file-stale) when the page changed since: the edit is then made again, as an agent
  // told so would, and is never lost.
  it('A6 a page edited at the same moment as the move: the edit is never lost, a 409 moves nothing, and a move that lands leaves the page linking to where the file is', async () => {
    // Many pages that name the file make the plan take a while, so an edit can land between the plan and the change.
    const files: Record<string, string> = { 'A6/t.md': '# T\n', 'A6/in.md': '[t](t.md) tail\n' };
    for (let i = 0; i < 60; i++) files[`A6/pages/p${i}.md`] = `${'Mentions t.md in prose. '.repeat(40)}\n`;
    await seed(files);
    const outcomes: string[] = [];
    const broken: string[] = [];
    let from = 'A6/t.md';
    let linkedAs = 't.md';
    for (let round = 0; round < 8; round++) {
      const to = `A6/r${round}/t.md`;
      const stamp = `stamp${round}`;
      const [mv, ed] = await Promise.all([
        p.admin.tool('move_file', { branch: 'main', src: at(from), dest: at(to) }),
        new Promise((r) => setTimeout(r, round * 15)).then(() => p.admin.tool('edit_file', { branch: 'main', path: at('A6/in.md'), old_string: 'tail', new_string: `${stamp} tail` })),
      ]);
      if (ed.status === 409) {
        expect(ed.body.kind, JSON.stringify(ed.body)).toBe('space-file-stale');
        const again = await p.admin.tool('edit_file', { branch: 'main', path: at('A6/in.md'), old_string: 'tail', new_string: `${stamp} tail` });
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        outcomes.push('edit refused, made again');
      } else expect(ed.status, JSON.stringify(ed.body)).toBe(200);
      const page = body(await textOf('A6/in.md'));
      expect(page, `round ${round}: the edit is never lost`).toContain(stamp);
      if (mv.status === 409) {
        expect(mv.body.error).toBe(STALE);
        expect(await nodeAt(from)).not.toBeNull();
        expect(await nodeAt(to)).toBeNull();
        outcomes.push('409');
        continue;
      }
      expect(mv.status, JSON.stringify(mv.body)).toBe(200);
      outcomes.push(`moved, ${(mv.body.links as { filesEdited: number }).filesEdited} edited`);
      from = to;
      const now = `r${round}/t.md`;
      if (!page.includes(`[t](${now})`)) broken.push(`round ${round}: moved to ${now}, the page says ${JSON.stringify(page)}`);
      // Go on from what the page says, so one lost rewrite is counted once.
      linkedAs = page.match(/\[t\]\(([^)]*)\)/)![1]!;
      if (linkedAs !== now) {
        ok(await p.admin.tool('edit_file', { branch: 'main', path: at('A6/in.md'), old_string: `[t](${linkedAs})`, new_string: `[t](${now})` }));
        linkedAs = now;
      }
    }
    console.info(`A6 ${tag} outcomes: ${outcomes.join(', ')}; broken: ${JSON.stringify(broken)}`);
    await settled();
    expect(await committed('A6/in.md')).toBe(await textOf('A6/in.md'));
    // The two met at least once: the move refused (409), or the edit refused and made again.
    expect(outcomes.some((o) => o === '409' || o.startsWith('edit refused')), outcomes.join(', ')).toBe(true);
    expect(broken).toEqual([]);
  }, PG_TEST_TIMEOUT * 2);

  it('A7 more than 200 pages linking to the file: refused with the cap sentence, nothing moved', async () => {
    const files = Array.from({ length: 201 }, (_, i) => ({ path: at(`A7/pages/p${i}.md`), content: '[c](../c.md)\n' }));
    for (let i = 0; i < files.length; i += 50) ok(await p.admin.tool('write_files', { branch: 'main', files: files.slice(i, i + 50) }), 'write_files');
    await seed({ 'A7/c.md': '# C\n' });
    const commits = await commitCount();
    const queued = await queueEntries();
    const cap = 'This move would edit links in 201 files, more than the 200 one move may edit, so nothing was moved. Move fewer files at a time (a subfolder, then the rest), or pass `rewriteLinks: false` to move without rewriting links.';
    const dry = ok(await p.admin.tool('move_file', { branch: 'main', src: at('A7/c.md'), dest: at('A7/d.md'), dryRun: true }));
    expect(dry).toMatchObject({ allowed: false, reason: cap });
    const res = await p.admin.tool('move_file', { branch: 'main', src: at('A7/c.md'), dest: at('A7/d.md') });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(cap);
    expect(await nodeAt('A7/c.md')).not.toBeNull();
    expect(await nodeAt('A7/d.md')).toBeNull();
    expect(body(await textOf('A7/pages/p0.md'))).toBe('[c](../c.md)\n');
    await settled();
    expect(await queueEntries()).toBe(queued);
    expect(await commitCount()).toBe(commits);
  }, PG_TEST_TIMEOUT * 2);

  it('A8 transcripts/ and probes/ folders are not searched or rewritten; A9 an HTML page is named under notRewritten as html page', async () => {
    await seed({
      'A8/t.md': '# T\n',
      'A8/transcripts/01.md': '[t](../t.md)\n',
      'A8/probes/p.md': '[t](../t.md)\n',
      'A8/page.html': '<p><a href="t.md">t</a></p>\n',
    });
    const moved = ok(await p.admin.tool('move_file', { branch: 'main', src: at('A8/t.md'), dest: at('A8/Sub/t.md') }));
    expect(moved.links).toEqual({
      filesEdited: 0,
      linksRewritten: 0,
      edits: [],
      notRewritten: [{ path: at('A8/page.html'), reason: 'html page', links: ['t.md'] }],
    });
    expect(body(await textOf('A8/transcripts/01.md'))).toBe('[t](../t.md)\n');
    expect(body(await textOf('A8/probes/p.md'))).toBe('[t](../t.md)\n');
    expect(await textOf('A8/page.html')).toBe('<p><a href="t.md">t</a></p>\n');
  }, PG_TEST_TIMEOUT);

  it('A10 the id in a moved page stays its own, and a link by id still resolves after the move', async () => {
    const id = `keep-${tag}`;
    await seed({ [`A10/${id}.md`]: '# Keep\n', 'A10/by-id.md': `[k](${id})\n` });
    expect(await textOf(`A10/${id}.md`)).toBe(`---\nid: ${id}\n---\n# Keep\n`);
    const resolve = async () => p.admin.call('GET', `/workspace/${encodeURIComponent(s.workspaceId)}/resolve-id/${id}`);
    const beforeMove = ok(await resolve()).workspacePath as string;
    ok(await p.admin.tool('move_file', { branch: 'main', src: at(`A10/${id}.md`), dest: at('A10/Sub/renamed.md') }));
    expect(await textOf('A10/Sub/renamed.md')).toBe(`---\nid: ${id}\n---\n# Keep\n`);
    expect(body(await textOf('A10/by-id.md'))).toBe(`[k](${id})\n`);
    const afterMove = ok(await resolve()).workspacePath as string;
    expect(afterMove).toBe(beforeMove.replace(`A10/${id}.md`, 'A10/Sub/renamed.md'));
    expect(afterMove.endsWith('A10/Sub/renamed.md')).toBe(true);
  }, PG_TEST_TIMEOUT);

  it('A11 a move into another space is refused with cross_space_move; a link from another space is not rewritten (intended for now)', async () => {
    await seed({ 'A11/t.md': '# T\n' });
    const refused = await p.admin.tool('move_file', { branch: 'main', src: at('A11/t.md'), dest: `${KB}/${s.other}/t.md` });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'cross_space_move' });
    const linkText = `[t](/${KB}/${s.prefix}A11/t.md) [u](/${KB}/${encodeURI(s.name)}/A11/t.md)\n`;
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/${s.other}/a11-links.md`, content: linkText }));
    const moved = ok(await p.admin.tool('move_file', { branch: 'main', src: at('A11/t.md'), dest: at('A11/Sub/t.md') }));
    expect(moved.links).toMatchObject({ filesEdited: 0 });
    const there = ok(await p.admin.tool('read_file', { branch: 'main', path: `${KB}/${s.other}/a11-links.md` })).content as string;
    expect(body(there)).toBe(linkText);
  }, PG_TEST_TIMEOUT);

  describe('B compare_file sees what is saved and not committed yet', () => {
    const compare = async (branch: string, path: string, from: string, to: string) => {
      const res = await p.admin.tool('compare_file', { branch, path, from, to });
      return String(ok(res, `compare_file ${from}..${to} on ${branch}`).diff);
    };
    /** The app names a file by its path in the workspace of its repository: `knowledge-base/<path in the repository>`. */
    const route = async (branch: string, path: string, from: string, to: string) =>
      String(ok(await p.admin.call('GET', `/workspace/${encodeURIComponent(refOf(branch))}/workflow/compare-file?path=${encodeURIComponent(`${KB}/${s.prefix}${path.slice(top.length + 1)}`)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), `route ${from}..${to}`).diff);
    const onDraftInGit = (draft: string, rel: string) => git(s.remote, 'show', `${plain(draft)}:${s.prefix}${rel}`).then(() => true, () => false);
    const changes: Array<[string, string, (draft: string) => Promise<Answer>, string[]]> = [
      ['a new file', 'B/new.txt', (d) => p.admin.tool('write_file', { branch: d, path: at('B/new.txt'), content: 'new line\n' }), ['+new line']],
      ['an edit', 'B/old.txt', (d) => p.admin.tool('edit_file', { branch: d, path: at('B/old.txt'), old_string: 'old line', new_string: 'edited line' }), ['-old line', '+edited line']],
      ['a delete', 'B/gone.txt', (d) => p.admin.tool('delete_file', { branch: d, path: at('B/gone.txt') }), ['-gone line']],
    ];
    type How = 'tool, plain names' | 'tool, references' | 'route, plain names' | 'route, references';
    const ask: Record<How, (draft: string, path: string) => Promise<string>> = {
      'tool, plain names': (d, path) => compare(d, path, 'main', plain(d)),
      'tool, references': (d, path) => compare(refOf(d), path, mainRef(), refOf(d)),
      'route, plain names': (d, path) => route(d, path, 'main', plain(d)),
      'route, references': (d, path) => route(d, path, mainRef(), refOf(d)),
    };
    beforeAll(async () => {
      await seed({ 'B/old.txt': 'old line\n', 'B/gone.txt': 'gone line\n' });
    }, PG_TEST_TIMEOUT);

    // Every way of asking answers, in both kinds of space: a plain `main` beside a draft named plainly is
    // settled in the draft's repository (9f56f9f8a).
    for (const how of Object.keys(ask) as How[]) {
      it(`${how}: a new file, an edit and a delete saved on a draft show at once`, async () => {
        for (const [what, rel, change, expected] of changes) {
          const draft = await draftOf(`cmp-${how.replace(/\W+/g, '-')}-${rel.replace(/\W/g, '')}`);
          ok(await change(draft), `${what} on the draft`);
          const committedYet = await onDraftInGit(draft, rel);
          const diff = await ask[how](draft, at(rel));
          for (const line of expected) expect(diff, `${what} (on the draft in git before the compare: ${committedYet})`).toContain(line);
        }
      }, PG_TEST_TIMEOUT * 2);
    }

    it('on a default branch: a write then at once a compare from a draft made before it shows the write, by tool and route', async () => {
      await seed({ 'B2/base.txt': 'base\n' });
      const draft = await draftOf('cmp-main');
      ok(await p.admin.tool('write_file', { branch: 'main', path: at('B2/fresh.txt'), content: 'fresh on main\n' }));
      const inGitYet = (await committed('B2/fresh.txt')) !== null;
      expect(await compare('main', at('B2/fresh.txt'), refOf(draft), mainRef()), `committed before the compare: ${inGitYet}`).toContain('+fresh on main');
      ok(await p.admin.tool('edit_file', { branch: 'main', path: at('B2/base.txt'), old_string: 'base', new_string: 'rebased' }));
      expect(await route(mainRef(), at('B2/base.txt'), refOf(draft), mainRef())).toContain('+rebased');
    }, PG_TEST_TIMEOUT);

    it('a compare when nothing waits makes no commit', async () => {
      await seed({ 'B3/x.txt': 'x\n' });
      const draft = await draftOf('cmp-idle');
      ok(await p.admin.tool('write_file', { branch: draft, path: at('B3/x.txt'), content: 'y\n', mode: 'overwrite' }));
      await compare(refOf(draft), at('B3/x.txt'), mainRef(), refOf(draft));
      await settled();
      const mainCommits = await commitCount();
      const draftCommits = await commitCount(plain(draft));
      expect(await compare(refOf(draft), at('B3/x.txt'), mainRef(), refOf(draft))).toContain('+y');
      expect(await route(mainRef(), at('B3/x.txt'), refOf(draft), mainRef())).toContain('+x');
      await settled();
      expect(await commitCount()).toBe(mainCommits);
      expect(await commitCount(plain(draft))).toBe(draftCommits);
    }, PG_TEST_TIMEOUT);
  });
});

describe.skipIf(!PG_ADMIN_URL)('move_file rewrites links in a personal space (no git)', () => {
  let p: PersonalPlatform;
  let fay: Person;
  let top: string;
  let spaceId: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    fay = await p.person('fay@example.com', 'Fay Files');
    const made = await fay.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(made.status).toBe(200);
    const space = made.body.space as { id: string; name: string };
    spaceId = space.id;
    top = `${KB}/${space.name}`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const at = (rel: string) => `${top}/${rel}`;
  const textOf = async (path: string) => (await p.core.spaces.files.at(spaceId, path))?.content ?? null;
  const body = (text: string | null) => (text ?? '').replace(/^---\n[\s\S]*?\n---\n/, '');
  const write = async (files: Record<string, string>) => {
    for (const [rel, content] of Object.entries(files)) ok(await fay.tool('write_file', { branch: 'main', path: at(rel), content }), rel);
  };
  const queued = async () =>
    ((await p.core.db.execute(sql`select count(*)::int as n from change_queue_items where path like ${'%P1/%'}`)) as unknown as { rows: Array<{ n: number }> }).rows[0]!.n;

  it('A1 a file moved and renamed: links in and out rewritten at once, the personal-space sentence, nothing queued', async () => {
    await write({ 'P1/Stay/index.md': '[t](../Docs/target.md)\n', 'P1/Docs/target.md': '[i](../Stay/index.md)\n' });
    const moved = ok(await fay.tool('move_file', { branch: 'main', src: at('P1/Docs/target.md'), dest: at('P1/Archive/2026/renamed.md') }));
    console.info(`P1 ${JSON.stringify(moved)} ${JSON.stringify(await textOf('P1/Stay/index.md'))}`);
    expect(moved).toMatchObject({ moved: true });
    expect(String(moved.message)).toMatch(/^Moved\. .*applies at once/);
    expect(moved.links).toMatchObject({ filesEdited: 2, linksRewritten: 2, notRewritten: [] });
    expect(body(await textOf('P1/Stay/index.md'))).toBe('[t](../Archive/2026/renamed.md)\n');
    expect(body(await textOf('P1/Archive/2026/renamed.md'))).toBe('[i](../../Stay/index.md)\n');
    expect(await queued()).toBe(0);
  }, PG_TEST_TIMEOUT);

  it('A2 a folder moved; A4 rewriteLinks false and dryRun; A8 transcripts; A9 html; A10 the id stays', async () => {
    await write({
      'P2/Box/a.md': '[b](b.md) [o](../Out/o.md)\n',
      'P2/Box/b.md': '[a](a.md)\n',
      'P2/Out/o.md': '[a](../Box/a.md)\n',
      'P2/transcripts/t.md': '[a](../Box/a.md)\n',
      'P2/page.html': '<a href="Box/a.md">a</a>\n',
    });
    const dry = ok(await fay.tool('move_file', { branch: 'main', src: at('P2/Box'), dest: at('P2/Crate'), dryRun: true }));
    expect(dry).toMatchObject({ dryRun: true });
    expect(await textOf('P2/Box/a.md')).not.toBeNull();
    const moved = ok(await fay.tool('move_file', { branch: 'main', src: at('P2/Box'), dest: at('P2/Crate') }));
    expect(moved.links).toEqual(dry.links);
    expect(moved.links).toMatchObject({ filesEdited: 1, notRewritten: [{ path: at('P2/page.html'), reason: 'html page', links: ['Box/a.md'] }] });
    expect(body(await textOf('P2/Crate/a.md'))).toBe('[b](b.md) [o](../Out/o.md)\n');
    expect(body(await textOf('P2/Out/o.md'))).toBe('[a](../Crate/a.md)\n');
    expect(body(await textOf('P2/transcripts/t.md'))).toBe('[a](../Box/a.md)\n');
    expect(await textOf('P2/Crate/a.md')).toMatch(/^---\nid: a\n---\n/);
    const plainMove = ok(await fay.tool('move_file', { branch: 'main', src: at('P2/Crate/b.md'), dest: at('P2/b.md'), rewriteLinks: false }));
    expect(plainMove.links).toBeUndefined();
    expect(body(await textOf('P2/Crate/a.md'))).toBe('[b](b.md) [o](../Out/o.md)\n');
  }, PG_TEST_TIMEOUT);

  it('A7 over 200 linking pages: refused with the cap sentence, nothing moved', async () => {
    const files = Array.from({ length: 201 }, (_, i) => ({ path: at(`P7/pages/p${i}.md`), content: '[c](../c.md)\n' }));
    for (let i = 0; i < files.length; i += 50) ok(await fay.tool('write_files', { branch: 'main', files: files.slice(i, i + 50) }), 'write_files');
    await write({ 'P7/c.md': '# C\n' });
    const res = await fay.tool('move_file', { branch: 'main', src: at('P7/c.md'), dest: at('P7/d.md') });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/^This move would edit links in 201 files, more than the 200/);
    expect(await textOf('P7/c.md')).not.toBeNull();
    expect(await textOf('P7/d.md')).toBeNull();
  }, PG_TEST_TIMEOUT);
});
