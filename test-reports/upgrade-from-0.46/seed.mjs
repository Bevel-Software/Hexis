// Part 1-2: set up the OLD (0.46) server and put real content in, through its REST API and MCP tools.
// Also records the 0.46 baselines the checks compare with. Writes $WORK/manifest.json.
// Env: WORK, ADMIN_EMAIL, ADMIN_PASSWORD, BOB_PASSWORD, HX_BASE, BUNDLE_WAIT_MS.
import fs from 'node:fs';
import { api, tool, login, upload, smallPng, sha256, marketplace, sleep } from './lib.mjs';

const WORK = process.env.WORK;
const M = { pages: {}, baseline046: {} };
const must = (what, r, ok = r.ok ?? (r.status >= 200 && r.status < 300)) => {
  if (!ok) throw new Error(`${what} failed: ${r.status ?? ''} ${(r.text ?? '').slice(0, 400)}`);
  console.log(`ok  ${what}`);
  return r;
};
const write = async (path, content, branch = 'main', mode = 'overwrite') => {
  must(`write ${path}@${branch}`, await tool('admin', 'write_file', { branch, path, content, mode }));
  if (branch === 'main') M.pages[path] = content;
};

// 1. Setup and sign-in
await login('admin', process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
must('setup folders', await api('admin', 'POST', '/api/setup/settings', { settings: { knowledgeBaseDir: 'KnowledgeBase', skillsDir: 'Skills', pluginsDir: 'Plugins' } }));
for (let i = 0; i < 30; i++) { const s = await api('admin', 'GET', '/api/setup/status'); if (s.json?.complete) break; await sleep(1000); }
const bob = must('create bob', await api('admin', 'POST', '/api/admin/accounts', { email: 'bob@example.test', name: 'Bob Tester', password: process.env.BOB_PASSWORD }));
M.users = { admin: { email: process.env.ADMIN_EMAIL }, bob: { email: 'bob@example.test', id: bob.json.id } };
await login('bob', 'bob@example.test', process.env.BOB_PASSWORD);

// 2. Content
await write('KnowledgeBase/access.md', '---\nowner:\n  - role/Admin\n---\nread:\n  - everyone\n');
await write('KnowledgeBase/Engineering/Runbook.md', '# Runbook\n\nRestart the service with `systemctl restart demo`.\n\nBack to [Overview](./Overview.md).\n');
await write('KnowledgeBase/Sales/Pricing.md', '# Pricing\n\nStandard plan: 42 EUR per seat per month.\n');
await write('KnowledgeBase/Engineering/Overview.md', '# Engineering overview\n\nSee the [Runbook](Runbook.md) (relative link) and [Pricing](/KnowledgeBase/Sales/Pricing.md) (root-absolute link).\n\n![logo](../Images/logo.png)\n');
await write('KnowledgeBase/Engineering/History.md', '# History\n\nversion 1\n');
await write('KnowledgeBase/Secret/Plan.md', '# Secret plan\n\nCodename: BLUEFIN.\n');
await write('KnowledgeBase/Secret/access.md', '---\nowner:\n  - role/Admin\n---\nread:\n  - deny Bob Tester <bob@example.test>\n  - everyone\n');
// A folder bob may not read that holds one file he may read (the file's own rule names him)
await write('KnowledgeBase/Restricted/access.md', '---\nowner:\n  - role/Admin\n---\nread:\n  - deny Bob Tester <bob@example.test>\n  - everyone\n');
await write('KnowledgeBase/Restricted/Hidden.md', '# Hidden\n\nNot for bob.\n');
await write('KnowledgeBase/Restricted/Inner/ForBob.md', '---\nread:\n  - Bob Tester <bob@example.test>\n---\n# For bob\n\nBob may read this page.\n');
await write('.bevelignore', '# test ignore\n*.tmp\nscratch/\n');
await write('Skills/Engineering/release-notes/SKILL.md', '---\nname: release-notes\ndescription: Write release notes for a demo release.\n---\n\n# Release notes\n\n1. Read the Runbook.\n2. List the changes.\n');
must('create_plugin Weather', await tool('admin', 'create_plugin', { name: 'Weather' }));
await write('Plugins/Weather/skills/forecast/SKILL.md', '---\nname: forecast\ndescription: Give a weather forecast with the weather tool.\n---\n\n# Forecast\n\nCall the weather tool for the city.\n');
const inlineTool = (id, desc, name, url) => `---\nid: ${id}\ntype: inline\ndescription: ${desc}\ntools:\n  - name: ${name}\n    description: ${name}.\n    inputs: { type: object, properties: {} }\n    outputs: { type: object, properties: {} }\n    tool_call_template:\n      call_template_type: http\n      url: ${url}\n      http_method: GET\n---\n\nNotes: a demo tool for the upgrade proof.\n`;
await write('Plugins/Weather/software.bevel.hexis/tools/weather.tool', inlineTool('weather_api', 'Demo weather API.', 'current', 'https://example.invalid/weather'));
const png = smallPng();
const up = must('upload PNG', await upload('admin', 'main', 'KnowledgeBase/Images', 'logo.png', png));
M.png = { path: 'KnowledgeBase/Images/logo.png', bytes: png.length, sha256: sha256(png), applied: up.json };

// Personal plugin and knowledge folder (0.46 routes)
const pp = must('POST /api/plugins/personal', await api('admin', 'POST', '/api/plugins/personal', {}));
const pk = must('POST /api/knowledge/personal', await api('admin', 'POST', '/api/knowledge/personal', {}));
M.personal = { plugin: pp.json.path, knowledge: pk.json.path };
await write(`${pp.json.path}/skills/my-notes/SKILL.md`, "---\nname: my-notes\ndescription: Admin's personal note-taking skill.\n---\n\n# My notes\n\nKeep notes short.\n");
await write(`${pp.json.path}/software.bevel.hexis/tools/mytool.tool`, inlineTool('my_personal_tool', 'Personal demo tool.', 'ping', 'https://example.invalid/ping'));
await write(`${pk.json.path}/Todo.md`, '# My todo\n\n- Finish the upgrade proof.\n');

// Drafts and change requests
for (const b of ['draft-edits', 'open-cr', 'merged-cr']) must(`create_branch admin/${b}`, await tool('admin', 'create_branch', { name: `admin/${b}`, branch: 'main' }));
await write('KnowledgeBase/Engineering/Runbook.md', '# Runbook\n\nRestart the service with `systemctl restart demo`.\n\nDRAFT EDIT: also clear the cache first.\n\nBack to [Overview](./Overview.md).\n', 'admin/draft-edits');
await write('KnowledgeBase/Engineering/DraftOnly.md', '# Draft only\n\nThis page exists only on the draft.\n', 'admin/draft-edits', 'create');
await write('KnowledgeBase/Sales/Discounts.md', '# Discounts\n\nVolume discount: 10% above 50 seats.\n', 'admin/open-cr', 'create');
await write('KnowledgeBase/Sales/Pricing.md', '# Pricing\n\nStandard plan: 42 EUR per seat per month.\n\nEnterprise plan: on request.\n', 'admin/merged-cr');
await sleep(4000);
const cr1 = must('open CR (stays open)', await tool('admin', 'open_change_request', { sourceBranch: 'admin/open-cr', targetBranch: 'main', title: 'Add discounts page' }));
const cr2 = must('open CR (to merge)', await tool('admin', 'open_change_request', { sourceBranch: 'admin/merged-cr', targetBranch: 'main', title: 'Add enterprise plan' }));
must('merge CR', await tool('admin', 'merge_change_request', { number: cr2.json.number }));
M.pages['KnowledgeBase/Sales/Pricing.md'] = '# Pricing\n\nStandard plan: 42 EUR per seat per month.\n\nEnterprise plan: on request.\n';
M.changeRequests = { open: cr1.json.number, merged: cr2.json.number };

// History: a second commit on History.md, and the draft's saves bundled into a commit
const historyCommits = async () => ((await tool('admin', 'list_file_changes', { branch: 'main', path: 'KnowledgeBase/Engineering/History.md' })).json?.changes ?? []).map((c) => c.sha);
for (let i = 0; i < 20 && (await historyCommits()).length < 1; i++) await sleep(2000);
await write('KnowledgeBase/Engineering/History.md', '# History\n\nversion 2\n');
const wait = Number(process.env.BUNDLE_WAIT_MS ?? 240000);
const until = Date.now() + wait;
let draft;
for (;;) {
  draft = (await tool('admin', 'branch_status', { branch: 'admin/draft-edits' })).json;
  if ((await historyCommits()).length >= 2 && draft?.uncommittedPaths?.length === 0) break;
  if (Date.now() > until) throw new Error(`history or draft not committed within ${wait} ms: ${JSON.stringify(draft)}`);
  await sleep(5000);
}
M.history = { page: 'KnowledgeBase/Engineering/History.md', commits: await historyCommits() };
console.log('ok  history has', M.history.commits.length, 'commits; draft saves committed');

// 0.46 baselines
const names = (r) => (r.json?.entries ?? []).map((e) => e.name);
M.baseline046.bobListsPersonal = { call: 'list_files {branch:"main",path:"KnowledgeBase/personal"} as bob', entries: names(await tool('bob', 'list_files', { branch: 'main', path: 'KnowledgeBase/personal' })) };
M.baseline046.bobListsKnowledgeBase = names(await tool('bob', 'list_files', { branch: 'main', path: 'KnowledgeBase' }));
M.baseline046.bobListsRestricted = (await tool('bob', 'list_files', { branch: 'main', path: 'KnowledgeBase/Restricted' })).text.slice(0, 300);
M.baseline046.bobReadsForBob = (await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Restricted/Inner/ForBob.md' })).ok;
M.baseline046.bobReadsHidden = (await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Restricted/Hidden.md' })).ok;
M.baseline046.bobReadsSecret = (await tool('bob', 'read_file', { branch: 'main', path: 'KnowledgeBase/Secret/Plan.md' })).ok;
M.baseline046.skills = ((await tool('admin', 'list_skills', {})).json?.skills ?? []).map((s) => s.name).sort();
M.baseline046.tools = ((await tool('admin', 'list_tool_setup', {})).json?.tools ?? []).map((t) => t.slug).sort();
for (const u of ['admin', 'bob']) { const m = await marketplace(u); M.baseline046[`marketplace_${u}`] = m.error ?? m.skills; }
console.log('ok  baselines', JSON.stringify(M.baseline046));

// A save left uncommitted on the draft when the old server stops
await write('KnowledgeBase/Engineering/PendingSave.md', '# Pending save\n\nSaved on the draft just before the old server stopped.\n', 'admin/draft-edits', 'create');
draft = (await tool('admin', 'branch_status', { branch: 'admin/draft-edits' })).json;
M.draft = { name: 'admin/draft-edits', changed: draft.changedPaths, uncommittedAtStop: draft.uncommittedPaths };
fs.writeFileSync(`${WORK}/manifest.json`, JSON.stringify(M, null, 2));
console.log('seeded; manifest at', `${WORK}/manifest.json`);
