import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { startPersonalPlatform, KB, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A deployment made today, with no repository from before spaces: every
 * feature tried in a Skills & Tools space and a Knowledge space, each kept in
 * a repository of its OWN, through the whole server (HTTP, the agent tools,
 * real git and a scratch Postgres). Nothing sits under `KnowledgeBase/`,
 * `Skills/` or `Plugins/` of a `primary` repository, so whatever passes here
 * works off the old layout.
 *
 * A test pinned with `it.fails` is a fault: its comment gives the call and
 * the answer.
 */
const run = promisify(execFile);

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

const TOOLS = 'Field Tools';
const DOCS = 'Docs';
const RITA = { email: 'rita@example.com', name: 'Rita' };
const SKILL_MD = (name: string, text: string) => `---\nname: ${name}\ndescription: ${text}\n---\n\n${text}.\n`;

describe.skipIf(!PG_ADMIN_URL)('a new deployment: every feature in spaces of their own repositories', () => {
  let p: PersonalPlatform;
  let rita: Person;
  let toolsWs: string;
  let docsWs: string;
  const T = `${KB}/${TOOLS}`;
  const D = `${KB}/${DOCS}`;

  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
    // Before any space: the starter packs are offered.
    expect(ok(await p.admin.call('GET', '/onboarding/starter-packs')).offered).toBe(true);
    const tools = ok(await p.admin.call('POST', '/spaces', { app: 'skills', name: TOOLS }), 'make skills space').space as { repositoryKey: string; defaultBranch: string; folder: string };
    const docs = ok(await p.admin.call('POST', '/spaces', { app: 'knowledge', name: DOCS }), 'make knowledge space').space as { repositoryKey: string; defaultBranch: string; folder: string };
    // Each its own repository, at its root: no `primary`, no old folders.
    expect(tools).toMatchObject({ repositoryKey: 'field-tools', folder: '' });
    expect(docs).toMatchObject({ repositoryKey: 'docs', folder: '' });
    toolsWs = tools.defaultBranch;
    docsWs = docs.defaultBranch;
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

  it('first-run / setup status: complete for the admin and a member', async () => {
    expect(ok(await p.admin.call('GET', '/setup/status'))).toMatchObject({ complete: true, isAdmin: true });
    expect(ok(await rita.call('GET', '/setup/status'))).toMatchObject({ complete: true, isAdmin: false });
  }, PG_TEST_TIMEOUT);

  it('a plugin is made in the Skills & Tools space, listed, its MCP server edited and removed', async () => {
    const made = ok(await p.admin.call('POST', '/plugins', { name: 'Acme', in: TOOLS }), 'POST /plugins');
    expect(made).toMatchObject({ folder: `${TOOLS}/Acme`, name: 'acme', created: true });
    const listed = ok(await p.admin.call('GET', '/plugins')).plugins as Array<{ name: string; folders: string[] }>;
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'acme', folders: [`${TOOLS}/Acme`] })]));

    ok(await p.admin.tool('write_file', {
      branch: 'main',
      path: `${T}/Acme/mcp.json`,
      content: JSON.stringify({ mcpServers: { vendor: { type: 'streamable-http', url: 'https://v.example/mcp' }, other: { type: 'streamable-http', url: 'https://o.example/mcp' } } }),
    }));
    expect(ok(await p.admin.call('GET', '/tools/vendor/server'))).toMatchObject({ url: 'https://v.example/mcp', canWrite: true });
    ok(await p.admin.call('PUT', '/tools/vendor/server', {
      transport: 'streamable-http',
      url: 'https://v2.example/mcp',
      authHeaders: { Authorization: 'Bearer ${VENDOR_TOKEN}' },
      variables: [{ name: 'VENDOR_TOKEN', scope: 'user' }],
    }), 'PUT server');
    expect(ok(await p.admin.call('GET', '/tools/vendor/server'))).toMatchObject({ url: 'https://v2.example/mcp', variables: [{ name: 'VENDOR_TOKEN', scope: 'user' }] });
    expect(String(ok(await p.admin.tool('read_file', { branch: 'main', path: `${T}/Acme/mcp.json` })).content)).toContain('https://v2.example/mcp');

    ok(await p.admin.call('DELETE', '/tools/vendor'), 'DELETE server');
    expect((await p.admin.call('GET', '/tools/vendor/server')).status).toBe(404);
    const left = JSON.parse(String(ok(await p.admin.tool('read_file', { branch: 'main', path: `${T}/Acme/mcp.json` })).content)) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(left.mcpServers)).toEqual(['other']);
  }, PG_TEST_TIMEOUT);

  it('a .tool file is listed, its secret set, and its connection checked', async () => {
    ok(await p.admin.tool('write_file', {
      branch: 'main',
      path: `${T}/Acme/tools/weather.tool`,
      content: '---\nid: weather\ntype: http\nurl: https://weather.example/utcp\nheaders:\n  X-Key: ${WEATHER_KEY}\nvariables:\n  - name: WEATHER_KEY\n    scope: user\n---\n',
    }));
    const tools = ok(await p.admin.call('GET', '/tools')).tools as Array<{ slug: string; path: string }>;
    expect(tools).toEqual(expect.arrayContaining([expect.objectContaining({ slug: 'weather', path: `${TOOLS}/Acme/tools/weather.tool` })]));
    expect(ok(await p.admin.call('GET', '/tools/weather')).tool).toMatchObject({ slug: 'weather', variables: [{ name: 'WEATHER_KEY', scope: 'user' }] });
    const set = await p.admin.call('PUT', '/secrets/tools/weather/vars/WEATHER_KEY/user', { value: 'not-a-real-key' });
    expect(set.status, JSON.stringify(set.body)).toBe(201);
    const listed = ok(await p.admin.call('GET', '/secrets/tools')).tools as Array<{ slug: string; variables: Array<{ name: string; userConfigured: boolean }> }>;
    expect(listed.find((t) => t.slug === 'weather')?.variables).toEqual([expect.objectContaining({ name: 'WEATHER_KEY', userConfigured: true })]);
    // The tool is found for the check: a verdict, not a 404.
    expect(ok(await p.admin.call('POST', '/secrets/tools/weather/check', {}))).toHaveProperty('verdict');
  }, PG_TEST_TIMEOUT);

  it('a skill proposed on a draft is pending, then merged through a change request and listed', async () => {
    const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/ship-skill', space: TOOLS }), 'create_branch');
    const draft = (made.branch as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: draft, path: `${T}/Acme/skills/ship/SKILL.md`, content: SKILL_MD('ship', 'Ship it') }));
    expect(JSON.stringify(ok(await p.admin.tool('list_skills', { branch: draft })))).toContain('"unmerged":true');
    expect(JSON.stringify(ok(await p.admin.call('GET', '/skills'))) ).not.toContain('"ship"');
    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'Ship skill', space: TOOLS }), 'open_change_request');
    expect(JSON.stringify(ok(await p.admin.call('GET', '/skills/pending')))).toContain(`${TOOLS}/Acme/skills/ship`);
    const forMe = ok(await p.admin.call('GET', '/workflow/change-requests/for-me')) as unknown as Array<{ number: number; base: string }>;
    expect(forMe).toEqual(expect.arrayContaining([expect.objectContaining({ number: cr.number, base: toolsWs })]));
    const merged = ok(await p.admin.tool('merge_change_request', { number: cr.number }), 'merge_change_request');
    expect(merged).toMatchObject({ outcome: { kind: 'merged' } });
    const skills = ok(await p.admin.call('GET', '/skills')).skills as Array<{ name: string; path: string }>;
    expect(skills).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'ship', path: `${TOOLS}/Acme/skills/ship` })]));
  }, PG_TEST_TIMEOUT);

  it('a .tool proposed on a draft is a pending tool of its change request', async () => {
    const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/pending-tool', space: TOOLS }), 'create_branch');
    const draft = (made.branch as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: draft, path: `${T}/Acme/tools/tide.tool`, content: '---\nid: tide\ntype: http\nurl: https://tide.example/utcp\n---\n' }));
    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'Tide tool', space: TOOLS }), 'open_change_request');
    const pending = ok(await p.admin.call('GET', '/tools/pending')) as unknown as { tools?: Array<{ slug: string; changeRequestNumber: number }> } | Array<{ slug: string; changeRequestNumber: number }>;
    const list = Array.isArray(pending) ? pending : pending.tools ?? [];
    expect(list).toEqual(expect.arrayContaining([expect.objectContaining({ slug: 'tide', changeRequestNumber: cr.number })]));
  }, PG_TEST_TIMEOUT);

  it('a change request in the Knowledge space is opened, reviewed by a second person and merged', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Policy.md`, content: '# Policy\n\nOld rule.\n' }));
    const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/policy', space: DOCS }), 'create_branch');
    const draft = (made.branch as { name: string }).name;
    ok(await p.admin.tool('edit_file', { branch: draft, path: `${D}/Policy.md`, old_string: 'Old rule.', new_string: 'New rule.' }));
    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'New rule', space: DOCS }), 'open_change_request');
    expect(JSON.stringify(ok(await p.admin.tool('list_change_request_files', { number: cr.number })))).toContain('Policy.md');
    const all = ok(await p.admin.call('GET', '/workflow/change-requests?fresh=1')) as unknown as Array<{ number: number; base: string }>;
    expect(all).toEqual(expect.arrayContaining([expect.objectContaining({ number: cr.number, base: docsWs })]));
    const merged = ok(await p.admin.tool('merge_change_request', { number: cr.number }), 'merge_change_request');
    expect(merged).toMatchObject({ outcome: { kind: 'merged' } });
    expect(String(ok(await p.admin.tool('read_file', { branch: 'main', path: `${D}/Policy.md` })).content)).toContain('New rule.');
  }, PG_TEST_TIMEOUT);

  it("a file's history and a compare", async () => {
    const page = `${D}/History.md`;
    ok(await p.admin.tool('write_file', { branch: 'main', path: page, content: 'first\n' }));
    await eventually('the first version committed', async () => {
      const changes = ok(await p.admin.tool('list_file_changes', { branch: 'main', path: page })).changes as unknown[];
      return changes.length >= 1;
    });
    ok(await p.admin.tool('write_file', { branch: 'main', path: page, content: 'second\n', mode: 'overwrite' }));
    const changes = await eventually('two versions in the history', async () => {
      const got = ok(await p.admin.tool('list_file_changes', { branch: 'main', path: page })).changes as Array<{ sha: string }>;
      return got.length >= 2 ? got : null;
    });
    // What the last commit changed in the file.
    const cmp = ok(await p.admin.tool('compare_file', { branch: 'main', path: page, at: changes[0]!.sha }), 'compare_file at');
    expect(String(cmp.diff)).toContain('+second');
    expect(String(cmp.diff)).toContain('-first');
    // Between the default branch and a draft of the space's repository.
    const draft = (ok(await p.admin.tool('create_branch', { branch: 'main', name: 'admin/history', space: DOCS })).branch as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: draft, path: page, content: 'third\n', mode: 'overwrite' }));
    const between = ok(await p.admin.tool('compare_file', { branch: draft, path: page, from: 'main', to: draft }), 'compare_file from/to');
    expect(String(between.diff)).toContain('+third');
    expect(String(between.diff)).toContain('-second');
  }, PG_TEST_TIMEOUT);

  it('grep and document search find a page of the Knowledge space and a skill of the Skills & Tools space', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Zebra.md`, content: '# Zebra\n\nA striped quokka.\n' }));
    const hits = (ok(await p.admin.tool('grep', { branch: 'main', pattern: 'quokka' })).matches as Array<{ path: string }>).map((m) => m.path);
    expect(hits).toContain(`${D}/Zebra.md`);
    const found = ok(await p.admin.call('GET', `/spaces/files?q=${encodeURIComponent('Zebra')}`));
    expect(JSON.stringify(found)).toContain('Zebra.md');
  }, PG_TEST_TIMEOUT);

  it('an upload into the Knowledge space, and a download of it', async () => {
    const issued = ok(await p.admin.tool('request_file_upload', {}));
    const sent = await fetch(`${String(issued.uploadUrl)}?filename=up.txt`, { method: 'POST', body: new Uint8Array(Buffer.from('uploaded\n')) });
    expect(sent.status).toBeLessThan(300);
    const applied = ok(await p.admin.tool('apply_file_upload', { branch: 'main', token: issued.token, destination: D }), 'apply_file_upload');
    expect(applied).toMatchObject({ files: [{ path: `${D}/up.txt`, outcome: 'created' }] });
    const first = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [`${D}/up.txt`] }), 'request_file_download');
    if ((first.files as unknown[]).length === 0) console.log('DOWNLOAD right after the upload was refused:', JSON.stringify(first.refused));
    const download = await eventually('the uploaded file offered for download', async () => {
      const got = ok(await p.admin.tool('request_file_download', { branch: 'main', paths: [`${D}/up.txt`] }), 'request_file_download');
      return (got.files as unknown[]).length === 1 ? got : null;
    });
    const [file] = download.files as Array<{ downloadUrl: string }>;
    const got = await fetch(file!.downloadUrl);
    expect(got.status).toBe(200);
    expect(await got.text()).toBe('uploaded\n');
  }, PG_TEST_TIMEOUT);

  it('an embed page of the Knowledge space loads and proposes onto a draft of its repository', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Embedded.md`, content: '# Embedded\n' }));
    // Committed first: a draft cut before the page is in git would meet it again as a conflict.
    await eventually('the page committed', async () => ((ok(await p.admin.tool('list_file_changes', { branch: 'main', path: `${D}/Embedded.md` })).changes as unknown[]).length >= 1));
    const { token } = await p.core.embedService.mintForUser({ userId: p.admin.id, reference: `${DOCS}/Embedded.md` });
    const loaded = ok(await p.admin.call('GET', `/embed/load?token=${encodeURIComponent(token)}`), 'embed load');
    expect(loaded).toMatchObject({ repoRelative: `${DOCS}/Embedded.md`, branch: docsWs, canRead: true });
    expect(String(loaded.content)).toContain('# Embedded');
    const proposed = ok(await p.admin.call('POST', '/embed/propose', { token, content: '# Embedded, proposed\n' }), 'embed propose');
    expect(String(proposed.branch)).toMatch(/^~docs~suggestions\//);
  }, PG_TEST_TIMEOUT);

  it('an access rule set on a folder of the Knowledge space is enforced for a second person', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Open/a.md`, content: 'open\n' }));
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Closed/s.md`, content: 'hush\n' }));
    await eventually('Rita reads Docs', async () => (await p.admin.tool('set_access', { path: D, action: 'grant', verb: 'read', principal: `${RITA.name} <${RITA.email}>` })).status === 200);
    await eventually('Closed denied to Rita', async () => (await p.admin.tool('set_access', { path: `${D}/Closed`, action: 'deny', verb: 'read', principal: `${RITA.name} <${RITA.email}>` })).status === 200);
    await eventually('the rule in effect', async () => (await rita.tool('read_file', { branch: 'main', path: `${D}/Closed/s.md` })).status !== 200);
    expect(ok(await rita.tool('read_file', { branch: 'main', path: `${D}/Open/a.md` })).content).toContain('open');
    expect(names(await rita.tool('list_files', { branch: 'main', path: D }))).not.toContain('Closed');
    expect(JSON.stringify(ok(await rita.tool('grep', { branch: 'main', pattern: 'hush' })))).not.toContain('Closed');
    expect((await rita.tool('write_file', { branch: 'main', path: `${D}/Open/r.md`, content: 'r\n' })).status).toBe(403);
  }, PG_TEST_TIMEOUT);

  // Was a FAULT, fixed in the commit before this one. The app's file tree, GET /workspace/~docs~main/files, lists a top folder of the Knowledge space named
  // `Skills` to Rita although a rule denies it to her. Answer: an entry `knowledge-base/Skills` in the tree. Its reason:
  // workspace.routes.ts buildTreeReadFilter forces every name of reservedRootDirNames(kb.layout) (KnowledgeBase,
  // Skills, Plugins, Data, Agents, Workflows) visible at the repository root, and in a space of its own repository that
  // root is the space's own top, holding the person's own folders.
  it('the app tree hides a denied folder of the Knowledge space whatever it is called', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Skills/hidden.md`, content: 'not for Rita\n' }));
    await eventually('Rita reads Docs', async () => (await p.admin.tool('set_access', { path: D, action: 'grant', verb: 'read', principal: `${RITA.name} <${RITA.email}>` })).status === 200);
    await eventually('Skills denied to Rita', async () => (await p.admin.tool('set_access', { path: `${D}/Skills`, action: 'deny', verb: 'read', principal: `${RITA.name} <${RITA.email}>` })).status === 200);
    await eventually('the rule in effect', async () => (await rita.tool('read_file', { branch: 'main', path: `${D}/Skills/hidden.md` })).status !== 200);
    // The agent tools hide it.
    expect(names(await rita.tool('list_files', { branch: 'main', path: D }))).not.toContain('Skills');
    // The app's tree does not.
    const tree = JSON.stringify(ok(await rita.call('GET', `/workspace/${encodeURIComponent(docsWs)}/files`), 'tree'));
    expect(tree).toContain('Open');
    expect(tree).not.toContain('Skills');
  }, PG_TEST_TIMEOUT);

  // Was a FAULT, fixed in the commit before this one. DELETE /workspace/~docs~main/file?path=knowledge-base/Plugins (the app's delete of a folder `Plugins` the
  // person made at the top of their Knowledge space) answers 409 {"error":"Plugins/ is a platform folder and cannot be
  // moved or deleted."}; a folder `Plain` beside it is deleted (200). workspace.routes.ts checks
  // isPlatformFolder(folderRel, kb.layout) on the path in the space's own repository, whose top is the space, not the
  // old repository's root. The agent tool delete_folder on the same folder is allowed.
  it('the app deletes a folder called Plugins at the top of a Knowledge space of its own repository', async () => {
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Plugins/note.md`, content: 'my own folder\n' }));
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${D}/Plain/note.md`, content: 'my own folder\n' }));
    // Both folders committed, so on the checkout's disk: the route judges a folder it finds there.
    for (const folder of ['Plugins', 'Plain']) {
      await eventually(`${folder} committed`, async () => ((ok(await p.admin.tool('list_file_changes', { branch: 'main', path: `${D}/${folder}/note.md` })).changes as unknown[]).length >= 1));
    }
    const ws = encodeURIComponent(docsWs);
    const plain = await p.admin.call('DELETE', `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/Plain`)}`);
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    const plugins = await p.admin.call('DELETE', `/workspace/${ws}/file?path=${encodeURIComponent(`${KB}/Plugins`)}`);
    expect(plugins.status, JSON.stringify(plugins.body)).toBe(200);
    expect(names(await p.admin.tool('list_files', { branch: 'main', path: D }))).not.toContain('Plugins');
  }, PG_TEST_TIMEOUT);

  it('the marketplace serves the plugin of the Skills & Tools space to a git client', async () => {
    const { plaintext: key } = await p.core.externalApiKeyService.mint(p.admin.id, 'marketplace-test');
    const config = (await (await fetch(`${p.core.config.publicBackendUrl}/api/config`)).json()) as { marketplaceGitUrl: string };
    const url = new URL(config.marketplaceGitUrl);
    url.username = 'x';
    url.password = key;
    const dir = await mkdtemp(join(tmpdir(), 'marketplace-'));
    try {
      await run('git', ['clone', '-q', url.toString(), join(dir, 'm')], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      const top = await readdir(join(dir, 'm'), { recursive: true });
      expect(top.map(String).join('\n')).toMatch(/acme/i);
      expect(top.map(String).join('\n')).toContain('ship');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, PG_TEST_TIMEOUT);

  it('teams: a plugin opened to everyone is listed for the team with its skill', async () => {
    await eventually('Acme readable by everyone', async () => (await p.admin.tool('set_access', { path: `${T}/Acme`, action: 'grant', verb: 'read', principal: 'role/Everyone' })).status === 200);
    const teams = ok(await p.admin.call('GET', '/teams')).teams as Array<{ name: string; plugins: string[]; skills: string[] }>;
    expect(teams.find((t) => t.name === 'Everyone')).toMatchObject({ plugins: expect.arrayContaining(['acme']), skills: expect.arrayContaining(['ship']) });
  }, PG_TEST_TIMEOUT);
});

describe.skipIf(!PG_ADMIN_URL)('a new deployment: a starter pack', () => {
  let p: PersonalPlatform;
  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('is offered, makes its spaces in repositories of their own, and its skills are listed', async () => {
    expect(ok(await p.admin.call('GET', '/onboarding/starter-packs')).offered).toBe(true);
    const pack = ok(await p.admin.call('POST', '/onboarding/starter-pack', { id: 'engineering' }), 'starter pack');
    const spaces = ok(await p.admin.call('GET', '/spaces')).spaces as Array<{ name: string; repositoryKey: string; app: string }>;
    for (const name of pack.spaces as string[]) {
      const space = spaces.find((s) => s.name === name);
      expect(space, name).toBeDefined();
      expect(space!.repositoryKey).not.toBe('primary');
    }
    const skills = ok(await p.admin.call('GET', '/skills')).skills as unknown[];
    expect(skills.length).toBe(pack.skills);
    expect(ok(await p.admin.call('GET', '/onboarding/starter-packs')).offered).toBe(false);
  }, PG_TEST_TIMEOUT);
});
