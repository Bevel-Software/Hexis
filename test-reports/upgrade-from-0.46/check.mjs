// Part 5: checks on the NEW server, against $WORK/manifest.json. Appends to $WORK/results.md.
// Usage: node check.mjs first|post
//   first — after the first start (before and after my_plugin)
//   post  — after the second start: new page, move with links, new draft and change request, new .tool
// Env: WORK, ADMIN_EMAIL, ADMIN_PASSWORD, BOB_PASSWORD, HX_BASE.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { api, tool, login, download, sha256, marketplace, recorder, sleep, BASE } from './lib.mjs';

const WORK = process.env.WORK;
const phase = process.argv[2];
const M = JSON.parse(fs.readFileSync(`${WORK}/manifest.json`, 'utf8'));
const R = recorder(`${WORK}/results.md`);
await login('admin', process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
await login('bob', 'bob@example.test', process.env.BOB_PASSWORD);
const show = (r) => (r.text ?? '').slice(0, 300);
const stripId = (t) => t.replace(/^---\nid: [^\n]+\n---\n/, '');
const slugs = async (u) => ((await tool(u, 'list_tool_setup', {})).json?.tools ?? []).map((t) => t.slug).sort();
const restSlugs = async (u) => ((await api(u, 'GET', '/api/tools')).json?.tools ?? []).map((t) => t.slug).sort();
const skillNames = async (u) => ((await tool(u, 'list_skills', {})).json?.skills ?? []).map((s) => s.name).sort();

if (phase === 'first') {
  R.head('After the first start');
  const spaces = (await api('admin', 'GET', '/api/spaces')).json?.spaces ?? [];
  const sn = spaces.map((s) => s.name);
  R.rec(['KnowledgeBase', 'Skills', 'Plugins'].every((n) => sn.includes(n)), 'spaces for KnowledgeBase, Skills, Plugins', `GET /api/spaces → ${sn.join(', ')}`);

  for (const [path, want] of Object.entries(M.pages)) {
    if (path.startsWith(M.personal.knowledge) || path.startsWith(M.personal.plugin)) continue;
    if (path === '.bevelignore') continue;
    const r = await tool('admin', 'read_file', { branch: 'main', path });
    const got = r.json?.content;
    if (path.endsWith('access.md')) { R.rec(typeof got === 'string' ? 'NOTE' : false, `read ${path}`, typeof got === 'string' ? 'rewritten from the access settings (intended)' : show(r)); continue; }
    if (path.endsWith('SKILL.md') || (path.endsWith('.md') && want.startsWith('---\n'))) { R.rec(typeof got === 'string' && got.replace(/^(---\n)id: [^\n]+\n/, '$1') === want, `read ${path} (same, apart from an id line)`, show(r)); continue; }
    R.rec(got === want ? true : typeof got === 'string' && stripId(got) === want ? true : false, `read ${path} (same body; id block allowed)`, got === want ? 'identical' : typeof got === 'string' && stripId(got) === want ? 'id block added' : `read_file → ${show(r)}`);
  }
  const png = await download('admin', 'main', M.png.path);
  R.rec(png.bytes && sha256(png.bytes) === M.png.sha256, 'PNG byte for byte', png.bytes ? `${png.bytes.length} bytes sha256 ${sha256(png.bytes).slice(0, 16)}…` : png.error);

  const sk = await skillNames('admin');
  R.rec(['forecast', 'my-notes', 'release-notes'].every((s) => sk.includes(s)), 'list_skills (admin)', sk.join(', '));
  for (const s of ['forecast', 'my-notes', 'release-notes']) { const g = await tool('admin', 'get_skill', { name: s }); R.rec(!!g.json?.skill?.body, `get_skill ${s}`, g.json?.skill ? g.json.skill.path : show(g)); }
  const ts = await slugs('admin');
  R.rec(ts.includes('weather_api') && ts.includes('my_personal_tool'), 'list_tool_setup (admin) has weather_api, my_personal_tool', ts.join(', ') || '(empty)');
  const rs = await restSlugs('admin');
  R.rec(rs.includes('weather_api'), 'GET /api/tools has weather_api', rs.join(', ') || '(empty)');
  const man = await api('admin', 'GET', '/api/tools/weather_api/manual');
  R.rec(man.status === 200 && !!man.json?.tools, 'GET /api/tools/weather_api/manual', `${man.status}`);

  const sec = await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Secret/Plan.md' });
  R.rec(!sec.ok, 'access rule denies bob KnowledgeBase/Secret/Plan.md', show(sec));
  R.rec((await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Sales/Pricing.md' })).ok, 'bob reads KnowledgeBase/Sales/Pricing.md');
  R.rec((await tool('admin', 'read_file', { branch: 'main', path: 'KnowledgeBase/Secret/Plan.md' })).ok, 'admin reads KnowledgeBase/Secret/Plan.md');
  const bl = await tool('bob', 'list_files', { branch: 'main', path: 'KnowledgeBase/personal' });
  const blNames = (bl.json?.entries ?? []).map((e) => e.name);
  R.rec(JSON.stringify(blNames) === JSON.stringify(M.baseline046.bobListsPersonal.entries), 'bob: list_files KnowledgeBase/personal shows what it showed on 0.46', `0.46: ${JSON.stringify(M.baseline046.bobListsPersonal.entries)}; now: ${bl.ok ? JSON.stringify(blNames) : show(bl)}`);
  const own = await tool('admin', 'list_files', { branch: 'main', path: 'KnowledgeBase/personal' });
  const ownNames = (own.json?.entries ?? []).map((e) => e.name);
  R.rec(ownNames.some((n) => M.personal.knowledge.endsWith(n)), 'admin: list_files KnowledgeBase/personal still shows their own folder', own.ok ? JSON.stringify(ownNames) : show(own));

  // A folder bob may not read, holding one file he may read, is still listed for him
  const kbNames = ((await tool('bob', 'list_files', { branch: 'main', path: 'KnowledgeBase' })).json?.entries ?? []).map((e) => e.name);
  R.rec(kbNames.includes('Restricted'), 'bob: list_files KnowledgeBase lists Restricted (denied folder holding a file he may read)', `now: ${JSON.stringify(kbNames)}; 0.46: ${JSON.stringify(M.baseline046.bobListsKnowledgeBase)}`);
  const rsl = await tool('bob', 'list_files', { branch: 'main', path: 'KnowledgeBase/Restricted' });
  const rsNames = (rsl.json?.entries ?? []).map((e) => e.name);
  R.rec(rsNames.includes('Inner') && !rsNames.includes('Hidden.md'), 'bob: list_files KnowledgeBase/Restricted lists Inner and not Hidden.md', `now: ${rsl.ok ? JSON.stringify(rsNames) : show(rsl)}; 0.46: ${M.baseline046.bobListsRestricted}`);
  const fb = await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Restricted/Inner/ForBob.md' });
  R.rec(fb.ok, 'bob reads KnowledgeBase/Restricted/Inner/ForBob.md', fb.ok ? `0.46: ${M.baseline046.bobReadsForBob}` : `${show(fb)}; 0.46: ${M.baseline046.bobReadsForBob}`);
  const hd = await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Restricted/Hidden.md' });
  R.rec(!hd.ok, 'bob is refused KnowledgeBase/Restricted/Hidden.md', show(hd));

  // grep and a recursive listing as bob name nothing under admin's personal folder
  const adminDir = M.personal.knowledge.split('/').pop();
  const leaks = (t) => t.includes(adminDir) || /Finish the upgrade proof|My todo/.test(t);
  for (const [pattern, path] of [['todo', undefined], ['Finish the upgrade proof', undefined], ['.', 'KnowledgeBase/personal'], ['.', M.personal.knowledge]]) {
    const g = await tool('bob', 'grep', { branch: 'main', pattern, ignore_case: true, ...(path ? { path } : {}) });
    // A refusal names only the path that was asked for; a match or a listing would be a leak.
    const named = g.ok ? leaks(g.text) : false;
    R.rec(!named, `bob: grep ${JSON.stringify(pattern)}${path ? ` in ${path}` : ''} names nothing under admin's personal folder`, g.text.slice(0, 200));
  }
  // Does a refusal tell an existing folder from a missing one?
  const ghost = M.personal.knowledge.replace(/[0-9a-f]{8}-/, '00000000-');
  const gReal = await tool('bob', 'grep', { branch: 'main', pattern: '.', path: M.personal.knowledge });
  const gGhost = await tool('bob', 'grep', { branch: 'main', pattern: '.', path: ghost });
  const norm = (t) => t.replaceAll(M.personal.knowledge, '<P>').replaceAll(ghost, '<P>');
  R.rec(norm(gReal.text) === norm(gGhost.text) ? true : 'NOTE', "bob: grep in admin's folder answers as for a folder that does not exist", `real: ${gReal.text.slice(0, 160)} / missing: ${gGhost.text.slice(0, 160)}`);
  const walked = [];
  const walk = async (p, depth) => {
    const r = await tool('bob', 'list_files', { branch: 'main', path: p });
    for (const e of r.json?.entries ?? []) { const q = `${p}/${e.name}`; walked.push(q); if (e.type === 'directory' && depth < 8) await walk(q, depth + 1); }
  };
  await walk('KnowledgeBase', 0);
  R.rec(!walked.some(leaks), 'bob: recursive list_files walk of KnowledgeBase names nothing under admin\'s personal folder', `${walked.length} entries; under personal: ${JSON.stringify(walked.filter((p) => p.includes('/personal')))}`);
  R.rec(walked.includes('KnowledgeBase/Restricted/Inner/ForBob.md') && !walked.includes('KnowledgeBase/Restricted/Hidden.md') ? true : 'NOTE', 'bob: the walk reaches ForBob.md and not Hidden.md (same cause as the Restricted listing)', JSON.stringify(walked.filter((p) => p.includes('Restricted'))));
  const kbf = await api('bob', 'GET', '/api/workspace/~primary~main/kb-files');
  R.rec(!leaks(kbf.text), 'bob: GET /api/workspace/~primary~main/kb-files names nothing under admin\'s personal folder', `${kbf.status}`);
  const tree = await api('bob', 'GET', '/api/workspace/~primary~main/files');
  R.rec(!/admin-[0-9a-f-]{36}/.test(tree.text), 'bob: app tree GET /api/workspace/~primary~main/files shows no admin-<id>', `${tree.status}`);

  for (const u of ['admin', 'bob']) {
    const m = await marketplace(u);
    const want = M.baseline046[`marketplace_${u}`];
    R.rec(!m.error && JSON.stringify(m.skills) === JSON.stringify(want), `marketplace (${u}) before my_plugin = 0.46`, m.error ?? `${m.skills.length} SKILL.md: ${m.skills.join(', ') || '(none)'}`);
  }

  const st = (await tool('admin', 'branch_status', { branch: M.draft.name })).json;
  const has = [...(st?.changedPaths ?? []), ...(st?.uncommittedPaths ?? [])];
  R.rec(['Runbook.md', 'DraftOnly.md', 'PendingSave.md'].every((f) => has.includes(`KnowledgeBase/Engineering/${f}`)), 'draft holds its edits (incl. the save uncommitted at stop)', JSON.stringify({ changed: st?.changedPaths, uncommitted: st?.uncommittedPaths }));
  const crs = (await tool('admin', 'list_change_requests', { state: 'all' })).json?.changeRequests ?? [];
  const state = (n) => crs.find((c) => c.number === n)?.state;
  R.rec(state(M.changeRequests.open) === 'open', `CR #${M.changeRequests.open} still open`, state(M.changeRequests.open));
  R.rec(state(M.changeRequests.merged) === 'merged', `CR #${M.changeRequests.merged} still merged`, state(M.changeRequests.merged));
  const od = await tool('admin', 'open_change_request', { sourceBranch: M.draft.name, targetBranch: 'main', title: 'Merge pre-upgrade draft' });
  const md = od.json ? await tool('admin', 'merge_change_request', { number: od.json.number }) : od;
  R.rec(md.json?.outcome?.kind === 'merged', 'draft merges (as a change request)', show(md));
  const mo = await tool('admin', 'merge_change_request', { number: M.changeRequests.open });
  R.rec(mo.json?.outcome?.kind === 'merged', `open CR #${M.changeRequests.open} merges`, show(mo));
  await sleep(3000);
  for (const p of ['Engineering/PendingSave.md', 'Sales/Discounts.md']) { const r = await tool('admin', 'read_file', { branch: 'main', path: `KnowledgeBase/${p}` }); R.rec(r.ok, `after merge, main has KnowledgeBase/${p}`, r.ok ? '' : show(r)); }

  const cfg = (await api('admin', 'GET', '/api/config')).json;
  const ws = encodeURIComponent(cfg?.branchModel?.defaultBranch ?? 'main');
  for (const [p, id] of [['Engineering/Runbook.md', 'runbook'], ['Sales/Pricing.md', 'pricing']]) {
    const r = await api('admin', 'GET', `/api/workspace/${ws}/resolve-path?path=knowledge-base/KnowledgeBase/${p}`);
    R.rec(r.json?.id === id, `link target KnowledgeBase/${p} resolves`, `${r.status} ${r.text.slice(0, 100)}`);
  }
  const hist = ((await tool('admin', 'list_file_changes', { branch: 'main', path: M.history.page })).json?.changes ?? []).map((c) => c.sha);
  R.rec(M.history.commits.every((s) => hist.includes(s)), 'history keeps the old commits', `${hist.length} commits: ${hist.map((s) => s.slice(0, 8)).join(' ')}`);

  R.head('Personal space move (my_plugin, my_knowledge_folder)');
  const mp = await tool('admin', 'my_plugin', {});
  const mk = await tool('admin', 'my_knowledge_folder', {});
  R.rec(mp.ok ? 'NOTE' : false, 'my_plugin', show(mp));
  R.rec(mk.ok ? 'NOTE' : false, 'my_knowledge_folder', show(mk));
  await sleep(3000);
  const personal = ((await api('admin', 'GET', '/api/spaces')).json?.spaces ?? []).filter((s) => s.kind === 'personal');
  const files = [];
  for (const s of personal) { const l = await api('admin', 'GET', `/api/spaces/${s.id}/files`); for (const e of l.json?.entries ?? []) files.push(`${s.name}/${e.path}`); }
  const read = async (s, p) => (await api('admin', 'GET', `/api/spaces/${s.id}/file?path=${encodeURIComponent(p)}`)).json?.content;
  const kn = personal.find((s) => s.app === 'knowledge'), sp = personal.find((s) => s.app === 'skills');
  const todo = kn && (await read(kn, 'Todo.md'));
  R.rec(typeof todo === 'string' && stripId(todo) === M.pages[`${M.personal.knowledge}/Todo.md`], 'old personal page is in the personal knowledge space', `spaces: ${personal.map((s) => s.name).join(', ')}; top: ${files.join(', ')}`);
  R.rec(!!(sp && (await read(sp, 'skills/my-notes/SKILL.md')) && (await read(sp, 'software.bevel.hexis/tools/mytool.tool'))), 'old personal skill and tool are in the personal skills space');
  const gone = await tool('admin', 'read_file', { branch: 'main', path: `${M.personal.knowledge}/Todo.md` });
  R.rec('NOTE', 'old personal path in the repository after the move', gone.ok ? 'still there' : 'gone from the repository');
  const ts2 = await slugs('admin');
  R.rec(ts2.includes('my_personal_tool') && ts2.includes('weather_api'), 'list_tool_setup (admin) after the move', ts2.join(', '));
  const man2 = await api('admin', 'GET', '/api/tools/my_personal_tool/manual');
  R.rec(man2.status === 200, 'GET /api/tools/my_personal_tool/manual', `${man2.status}`);
  const ma = await marketplace('admin');
  R.rec(!ma.error && ma.skills.some((s) => s.includes('my-notes')) && ma.skills.some((s) => s.includes('release-notes')) && ma.skills.some((s) => s.includes('forecast')), 'marketplace (admin) after the move has my-notes and the shared skills', ma.error ?? ma.skills.join(', '));
  const mb = await marketplace('bob');
  R.rec(!mb.error && !/my-notes|my_personal_tool/.test(mb.text) && JSON.stringify(mb.skills) === JSON.stringify(M.baseline046.marketplace_bob), 'marketplace (bob) has nothing of admin\'s', mb.error ?? `${mb.skills.length} SKILL.md`);
  const keyRes = await api('admin', 'POST', '/api/mcp/external-api-keys', { label: 'upgrade-proof-git' });
  try {
    const dir = `${WORK}/mp-admin-git`;
    fs.rmSync(dir, { recursive: true, force: true });
    execFileSync('git', ['-c', 'credential.helper=', '-c', `http.extraHeader=Authorization: Bearer ${keyRes.json.plaintext}`, 'clone', '-q', `${BASE}/git/marketplace.git`, dir], { stdio: 'pipe' });
    const ls = execFileSync('git', ['-C', dir, 'ls-files'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('SKILL.md'));
    R.rec(ls.some((f) => f.includes('my-notes')), 'marketplace (admin) through git clone /git/marketplace.git', `${ls.length} SKILL.md`);
  } catch (e) { R.rec(false, 'marketplace (admin) through git clone /git/marketplace.git', String(e.stderr ?? e.message).replace(keyRes.json?.plaintext ?? '#', '***')); }

  R.head('Bob sees nothing of admin\'s');
  const bs = await skillNames('bob');
  R.rec(!bs.includes('my-notes'), 'list_skills (bob) has no my-notes', bs.join(', ') || '(empty)');
  const bt = await slugs('bob');
  R.rec(!bt.includes('my_personal_tool'), 'list_tool_setup (bob) has no my_personal_tool', bt.join(', ') || '(empty)');
  const bm = await api('bob', 'GET', '/api/tools/my_personal_tool/manual');
  R.rec(bm.status === 404, 'GET /api/tools/my_personal_tool/manual (bob) → 404', `${bm.status}`);

  R.head('App endpoints (as the frontend calls them)');
  for (const u of ['admin', 'bob']) {
    const def = encodeURIComponent((await api(u, 'GET', '/api/config')).json?.branchModel?.defaultBranch ?? '');
    for (const p of ['/api/config', '/api/spaces', '/api/auth/me', '/api/workspace', `/api/workspace?branch=${def}`, `/api/workspace/${def}/files`, `/api/workspace/${def}/kb-files`, `/api/workspace/${def}/workflow/branches`, `/api/workspace/${def}/file?path=${encodeURIComponent('knowledge-base/KnowledgeBase/Engineering/Overview.md')}`]) {
      const r = await api(u, 'GET', p);
      R.rec(r.status === 200, `${u}: GET ${decodeURIComponent(p)}`, r.status === 200 ? '200' : `${r.status} ${r.text.slice(0, 200)}`);
    }
    const old = await api(u, 'GET', '/api/workspace?branch=main');
    R.rec(old.status === 200 ? true : 'NOTE', `${u}: GET /api/workspace?branch=main (a 0.46 URL's branch)`, `${old.status} ${old.text.slice(0, 160)}`);
  }
} else if (phase === 'post') {
  R.head('After the second start: new work');
  const r1 = await tool('admin', 'write_file', { branch: 'main', path: 'KnowledgeBase/Engineering/AfterUpgrade.md', content: '# After upgrade\n\nLinks to [Runbook](Runbook.md) and [Pricing](/KnowledgeBase/Sales/Pricing.md).\n' });
  R.rec(r1.ok, 'new page', show(r1));
  const mv = await tool('admin', 'move_file', { branch: 'main', src: 'KnowledgeBase/Engineering/Runbook.md', dest: 'KnowledgeBase/Ops/Runbook.md' });
  R.rec(mv.json?.moved === true && mv.json?.links?.notRewritten?.length === 0, 'move with links', `${mv.json?.links?.linksRewritten ?? '?'} links rewritten; ${show(mv).slice(0, 200)}`);
  await sleep(2000);
  const ov = (await tool('admin', 'read_file', { branch: 'main', path: 'KnowledgeBase/Engineering/Overview.md' })).json?.content ?? '';
  R.rec(ov.includes('](../Ops/Runbook.md)'), 'Overview links to the moved page', ov.match(/\[Runbook\]\([^)]*\)/)?.[0]);
  const b = await tool('admin', 'create_branch', { name: 'admin/after-upgrade', branch: 'main' });
  R.rec(b.ok, 'new draft', show(b));
  const w = await tool('admin', 'write_file', { branch: 'admin/after-upgrade', path: 'KnowledgeBase/Sales/Starter.md', content: '# Starter\n\nStarter plan: free.\n' });
  R.rec(w.ok, 'write on the new draft', show(w));
  const o = await tool('admin', 'open_change_request', { sourceBranch: 'admin/after-upgrade', targetBranch: 'main', title: 'Add starter plan' });
  const m = o.json ? await tool('admin', 'merge_change_request', { number: o.json.number }) : o;
  R.rec(m.json?.outcome?.kind === 'merged', 'change request opens and merges', show(m));
  const t = await tool('admin', 'write_file', { branch: 'main', path: 'Plugins/Weather/software.bevel.hexis/tools/after.tool', content: '---\nid: after_upgrade_tool\ntype: inline\ndescription: Written after the upgrade.\ntools:\n  - name: ping\n    description: Ping.\n    inputs: { type: object, properties: {} }\n    outputs: { type: object, properties: {} }\n    tool_call_template:\n      call_template_type: http\n      url: https://example.invalid/ping\n      http_method: GET\n---\n' });
  await sleep(5000);
  const ts = await slugs('admin'), rs = await restSlugs('admin');
  const mm = await api('admin', 'GET', '/api/tools/after_upgrade_tool/manual');
  R.rec(t.ok && ts.includes('after_upgrade_tool') && rs.includes('after_upgrade_tool') && mm.status === 200, 'a .tool written after the upgrade is listed (MCP, REST) and its manual opens', `list_tool_setup: ${ts.join(', ')}; /api/tools: ${rs.join(', ')}; manual ${mm.status}`);
}
console.log(`${phase}: ${R.fails} FAIL`);
