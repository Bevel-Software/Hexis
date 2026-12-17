import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, KB, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * The backend hunt's leftovers, through the whole server on a deployment
 * made today: two spaces, each a repository of its own (`Docs`, a Knowledge
 * space; `Field Tools`, a Skills & Tools space). No `primary` repository
 * holds any file of theirs, so a path of a request's repository names no space.
 */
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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
const ok = (res: Answer, what = ''): Record<string, unknown> => {
  expect(res.status, `${what} ${JSON.stringify(res.body).slice(0, 600)}`).toBeLessThan(300);
  return res.body;
};
const names = (res: Answer) => ((ok(res).entries ?? []) as Array<{ name: string }>).map((e) => e.name);

const TOOLS = 'Field Tools';
const DOCS = 'Docs';
const RITA = { email: 'rita@example.com', name: 'Rita' };

describe.skipIf(!PG_ADMIN_URL)('a new deployment, two spaces of their own repositories: the hunt\'s leftovers', () => {
  let p: PersonalPlatform;
  let rita: Person;
  const D = `${KB}/${DOCS}`;

  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
    const tools = ok(await p.admin.call('POST', '/spaces', { app: 'skills', name: TOOLS }), 'make skills space').space as { repositoryKey: string; folder: string };
    const docs = ok(await p.admin.call('POST', '/spaces', { app: 'knowledge', name: DOCS }), 'make knowledge space').space as { repositoryKey: string; folder: string };
    expect(tools).toMatchObject({ repositoryKey: 'field-tools', folder: '' });
    expect(docs).toMatchObject({ repositoryKey: 'docs', folder: '' });
    await eventually('both spaces at the root', async () => {
      const root = names(await p.admin.tool('list_files', { branch: 'main', path: KB }));
      return root.includes(TOOLS) && root.includes(DOCS);
    });
    rita = await p.person(RITA.email, RITA.name);
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  // c371c926c: a request's files are named by their space in every agent tool that answers one.
  it('change requests name their files by their space in every agent tool, the merge sentences and unownedPaths too', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Team/Plan.md`, content: '# Plan\n\nOld.\n' }));
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Loose.md`, content: '# Loose\n\nOld.\n' }));
    // Rita may write Team: an approver of its files. Loose.md has no owner at all.
    ok(await p.admin.tool('set_access', { path: `${D}/Team`, action: 'grant', verb: 'write', principal: `${RITA.name} <${RITA.email}>` }), 'grant');
    ok(await p.admin.tool('set_access', { path: `${D}/Loose.md`, action: 'deny', verb: 'owner', principal: 'Admin' }), 'deny owner');
    const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/cr-paths', space: DOCS }), 'create_branch');
    const draft = (made.branch as { name: string }).name;
    ok(await p.admin.tool('edit_file', { branch: draft, path: `${D}/Team/Plan.md`, old_string: 'Old.', new_string: 'New.' }));
    ok(await p.admin.tool('edit_file', { branch: draft, path: `${D}/Loose.md`, old_string: 'Old.', new_string: 'New.' }));
    const plan = `${DOCS}/Team/Plan.md`;
    const loose = `${DOCS}/Loose.md`;
    const waiting = [
      `Waiting on approval for ${loose} from Admin; admin@example.com.`,
      `Waiting on approval for ${plan} from Admin; admin@example.com, rita@example.com.`,
    ];

    const opened = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'Paths', space: DOCS }), 'open_change_request');
    expect((opened.files as Array<{ path: string }>).map((f) => f.path)).toEqual([loose, plan]);
    expect((opened.approvals as Array<{ path: string }>).map((a) => a.path)).toEqual([loose, plan]);
    expect(opened.mergeBlockedReasons).toEqual(waiting);
    expect(opened).toMatchObject({ unownedPaths: [loose], unownedPathsTotal: 1 });
    const n = opened.number as number;

    const got = ok(await p.admin.tool('get_change_request', { number: n }), 'get_change_request');
    expect(got.mergeBlockedReasons).toEqual(waiting);
    const listed = ok(await p.admin.tool('list_change_requests', {}), 'list_change_requests').changeRequests as Array<{ number: number; changedFiles: number }>;
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ number: n, changedFiles: 2 })]));
    const files = ok(await p.admin.tool('list_change_request_files', { number: n }), 'list_change_request_files').files as Array<{ path: string }>;
    expect(files.map((f) => f.path)).toEqual([loose, plan]);

    // Rita approves the plan (the app's route takes the request's repository path); the review names it by its space.
    ok(await rita.call('POST', `/workflow/change-requests/${n}/files/approve`, { path: 'Team/Plan.md' }), 'approve');
    const reviews = ok(await p.admin.tool('list_change_request_reviews', { number: n }), 'list_change_request_reviews').reviews as Array<{ reviewer: { email: string }; files: string[] }>;
    expect(reviews.map((r) => [r.reviewer.email, r.files])).toEqual([[RITA.email, [plan]]]);
    expect(ok(await p.admin.tool('get_change_request', { number: n })).mergeBlockedReasons).toEqual([waiting[0]]);

    // Each path an answer named is one a file tool takes.
    for (const path of [loose, plan]) {
      expect(String(ok(await p.admin.tool('read_file', { branch: draft, path }), `read_file ${path}`).content)).toContain('New.');
    }
  }, PG_TEST_TIMEOUT);

  // becfa1dfb: open_page refuses what no chat may be shown, in its own words.
  it('open_page of a path in no space is 404 space-not-found, and of a personal page 400', async () => {
    const nowhere = await p.admin.tool('open_page', { path: `${KB}/Nowhere/x.md` });
    expect(nowhere.status, JSON.stringify(nowhere.body)).toBe(404);
    expect(nowhere.body.kind).toBe('space-not-found');

    const own = ok(await p.admin.call('POST', '/spaces/personal', { app: 'knowledge' }), 'personal space');
    const space = (own.space as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/${space}/mine.md`, content: 'my own page\n' }), 'write personal');
    // read_file reads it, as the refusal says.
    expect(String(ok(await p.admin.tool('read_file', { branch: 'main', path: `${KB}/${space}/mine.md` })).content)).toContain('my own page');
    const personal = await p.admin.tool('open_page', { path: `${KB}/${space}/mine.md` });
    expect(personal.status, JSON.stringify(personal.body)).toBe(400);
    expect(personal.body.error).toBe('A page of a personal space is not shown in a chat. Read it with read_file.');
  }, PG_TEST_TIMEOUT);

  // bef2c7c9a: a folder of a space's default branch is walked through its nodes, as the tree is.
  it('a folder written a moment ago downloads with its new files', async () => {
    const folder = `${D}/Fresh`;
    const written = ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'].map((name) => `${folder}/${name}`);
    for (const path of written) ok(await p.admin.tool('write_file', { branch: 'main', path, content: `# ${path}\n` }), `write ${path}`);
    // At once, with the writes still going to git.
    const res = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [folder] }), 'request_file_download');
    const folders = res.folders as Array<{ path: string; files: string[]; downloadUrl: string }>;
    expect(folders.map((f) => [f.path, [...f.files].sort()])).toEqual([[folder, written]]);
    expect(res.refused ?? []).toEqual([]);
    const zip = new AdmZip(Buffer.from(await (await fetch(folders[0]!.downloadUrl)).arrayBuffer()));
    expect(zip.getEntries().map((e) => e.entryName).filter((name) => !name.endsWith('/')).sort()).toEqual(written.map((path) => path.slice(KB.length + 1)));
  }, PG_TEST_TIMEOUT);

  it('GET /workspace/<unknown>/files is 404', async () => {
    for (const id of ['main', '~nope~main', 'no-such-workspace']) {
      const res = await p.admin.call('GET', `/workspace/${encodeURIComponent(id)}/files`);
      expect(res.status, `${id} ${JSON.stringify(res.body)}`).toBe(404);
    }
  }, PG_TEST_TIMEOUT);
});
