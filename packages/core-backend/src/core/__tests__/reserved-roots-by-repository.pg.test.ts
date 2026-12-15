import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, KB, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * The top folders the platform owns (`KnowledgeBase`, `Skills`, `Plugins`, …)
 * are the repository's from before spaces, and no other's. Through the whole
 * server: on a draft of a space with its own repository a folder called
 * `Plugins` is a person's, deleted and moved like any; on a deployment from
 * before spaces the old top folders are still refused by the app and the
 * tools, and still shown in the tree to a person denied them.
 *
 * A test pinned with `it.fails` is a fault: its comment gives the call and
 * the answer.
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
  expect(res.status, `${what} ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
};
const names = (res: Answer) => ((ok(res).entries ?? []) as Array<{ name: string }>).map((e) => e.name);
const RITA = { email: 'rita@example.com', name: 'Rita' };
describe.skipIf(!PG_ADMIN_URL)('a new deployment: a top folder called Plugins on a draft of a space with its own repository', () => {
  let p: PersonalPlatform;
  const D = `${KB}/Docs`;
  let draft: string;

  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
    ok(await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Docs' }), 'make space');
    await eventually('Docs at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Docs'));
    draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/plugins-folder', space: 'Docs' })).branch as { name: string }).name;
    for (const folder of ['Plugins', 'Skills']) {
      ok(await p.admin.tool('write_file', { branch: draft, path: `${D}/${folder}/note.md`, content: `${folder} of mine\n` }));
    }
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('move_file moves it', async () => {
    const moved = ok(await p.admin.tool('move_file', { branch: draft, src: `${D}/Skills`, dest: `${D}/Skills moved` }), 'move_file');
    expect(moved).toMatchObject({ moved: true });
    expect(names(await p.admin.tool('list_files', { branch: draft, path: D }))).toEqual(expect.arrayContaining(['Skills moved']));
  }, PG_TEST_TIMEOUT);

  it('delete_folder deletes it', async () => {
    const dry = ok(await p.admin.tool('delete_folder', { branch: draft, path: `${D}/Plugins` }), 'dry run');
    expect(dry).toMatchObject({ allowed: true });
    ok(await p.admin.tool('delete_folder', { branch: draft, path: `${D}/Plugins`, confirm: true }), 'delete_folder');
    expect(names(await p.admin.tool('list_files', { branch: draft, path: D }))).not.toContain('Plugins');
  }, PG_TEST_TIMEOUT);
});

describe.skipIf(!PG_ADMIN_URL)('a deployment from before spaces: the old top folders stay the platform\'s', () => {
  let p: PersonalPlatform;
  let rita: Person;
  let draft: string;
  const WS = encodeURIComponent('~primary~main');

  beforeAll(async () => {
    p = await startPersonalPlatform({
      seeded: { 'Skills/Eng/deploy/SKILL.md': '---\nname: deploy\ndescription: Deploy\n---\nDo it.\n', 'Plugins/GTM/plugin.json': '{"name":"gtm"}\n' },
    });
    rita = await p.person(RITA.email, RITA.name);
    draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/old-roots' })).branch as { name: string }).name;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it.each(['KnowledgeBase', 'Skills', 'Plugins'])('the app refuses to delete %s', async (folder) => {
    const res = await p.admin.call('DELETE', `/workspace/${WS}/file?path=${encodeURIComponent(`${KB}/${folder}`)}`);
    expect(res, JSON.stringify(res.body)).toEqual({ status: 409, body: { error: `${folder}/ is a platform folder and cannot be moved or deleted.` } });
  }, PG_TEST_TIMEOUT);

  for (const branch of ['main', 'draft']) {
    it.each(['KnowledgeBase', 'Skills', 'Plugins'])(`delete_folder and move_file refuse %s on ${branch}`, async (folder) => {
      const on = branch === 'main' ? 'main' : draft;
      const del = await p.admin.tool('delete_folder', { branch: on, path: `${KB}/${folder}`, confirm: true });
      // Refused: an error, or a dry answer that does not allow it. On this deployment the old top folders are spaces, refused as such.
      expect(del.status >= 400 || del.body.allowed === false, `delete ${folder} on ${on}: ${JSON.stringify(del.body)}`).toBe(true);
      console.log(`REFUSAL delete ${folder} on ${branch}: ${del.status} ${JSON.stringify(del.body).slice(0, 200)}`);
      const mv = await p.admin.tool('move_file', { branch: on, src: `${KB}/${folder}`, dest: `${KB}/${folder === 'Skills' ? 'Plugins' : 'Skills'}/${folder} moved` });
      expect(mv.status >= 400 || mv.body.allowed === false, `move ${folder} on ${on}: ${JSON.stringify(mv.body)}`).toBe(true);
      console.log(`REFUSAL move ${folder} on ${branch}: ${mv.status} ${JSON.stringify(mv.body).slice(0, 200)}`);
      expect(names(await p.admin.tool('list_files', { branch: on, path: KB }))).toContain(folder);
    }, PG_TEST_TIMEOUT);
  }

  it('the tree still shows the old top folders to a person denied them', async () => {
    for (const folder of ['KnowledgeBase', 'Skills', 'Plugins']) {
      await eventually(`${folder} denied to Rita`, async () => (await p.admin.tool('set_access', { path: `${KB}/${folder}`, action: 'deny', verb: 'read', principal: `${RITA.name} <${RITA.email}>` })).status === 200);
    }
    await eventually('the rule in effect', async () => (await rita.tool('read_file', { branch: 'main', path: `${KB}/Skills/Eng/deploy/SKILL.md` })).status !== 200);
    type Node = { name: string; children?: Node[] };
    const tree = ok(await rita.call('GET', `/workspace/${WS}/files`), 'tree') as Node;
    const top = (tree.children ?? []).find((c) => c.name === KB)?.children ?? [];
    expect(top.map((c) => c.name)).toEqual(expect.arrayContaining(['KnowledgeBase', 'Skills', 'Plugins']));
  }, PG_TEST_TIMEOUT);
});

describe.skipIf(!PG_ADMIN_URL)('a new deployment: what was written answers before its commit', () => {
  let p: PersonalPlatform;
  const D = `${KB}/Docs`;
  /** Other saves of the space queued just before, as when people are working in it: the queue is not empty. */
  const busy = async (tag: string) => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => p.admin.tool('write_file', { branch: 'main', path: `${D}/Busy/${tag}-${i}.md`, content: `${i}\n` })));
  };
  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
    ok(await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Docs' }), 'make space');
    await eventually('Docs at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Docs'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  // FAULT (write queue). request_file_upload, POST the bytes, apply_file_upload { branch: 'main', destination:
  // 'knowledge-base/Docs' } answers 200 { files: [{ path: 'knowledge-base/Docs/up.txt', outcome: 'created' }] }; at
  // once request_file_download { branch: 'main', paths: ['knowledge-base/Docs/up.txt'] } answers 200 { files: [],
  // refused: [{ path: 'knowledge-base/Docs/up.txt', reason: 'not found' }] }. It is offered once the queued change is
  // committed: the download reads git, not what was just written.
  it.fails('a file just uploaded is offered for download at once', async () => {
    await busy('up');
    const issued = ok(await p.admin.tool('request_file_upload', {}));
    const sent = await fetch(`${String(issued.uploadUrl)}?filename=up.txt`, { method: 'POST', body: new Uint8Array(Buffer.from('uploaded\n')) });
    expect(sent.status).toBeLessThan(300);
    ok(await p.admin.tool('apply_file_upload', { branch: 'main', token: issued.token, destination: D }), 'apply_file_upload');
    const download = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [`${D}/up.txt`] }), 'request_file_download');
    expect(download).toMatchObject({ files: [expect.objectContaining({ path: `${D}/up.txt` })], refused: [] });
  }, PG_TEST_TIMEOUT);

  // Seen once as 409 "Conflicts merging main into suggestions/…" at 8e7dc4f5d; not reproduced at 20d25d206 in 7 runs, a busy queue
  // included. Kept as a guard: the embed propose of a page just written answers 200.
  it('a page just written is proposed from its embed at once', async () => {
    await busy('fresh');
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Fresh.md`, content: '# Fresh\n' }));
    const { token } = await p.core.embedService.mintForUser({ userId: p.admin.id, reference: 'Docs/Fresh.md' });
    const proposed = ok(await p.admin.call('POST', '/embed/propose', { token, content: '# Fresh, proposed\n' }), 'embed propose');
    expect(String(proposed.branch)).toMatch(/^~docs~suggestions\//);
  }, PG_TEST_TIMEOUT);
});
