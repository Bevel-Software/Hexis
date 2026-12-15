// Part 5a: every page/skill/tool from manifest.json readable with the same text on the NEW server.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const M = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url)));
const hx = (...a) => execFileSync('/workspace/scratch/hx', a, { encoding: 'utf8' });
const read = (path) => { const o = hx('mcp', 'admin', 'read_file', JSON.stringify({ body: { branch: 'main', path } })); try { return JSON.parse(o).content; } catch { return { error: o.trim() }; } };
const strip = (t) => t.replace(/^---\n(id: [^\n]+\n)---\n/, '').replace(/^(---\n(?:.*\n)*?)id: [^\n]+\n((?:.*\n)*?---\n)/, '$1$2');
const files = { ...M.pages };
for (const p of [M.skills['release-notes'], M.skills.forecast, M.tools.weather_api]) files[p] = null;
for (const [path, want] of Object.entries(files)) {
  const got = read(path);
  if (typeof got !== 'string') { console.log('FAIL', path, JSON.stringify(got)); continue; }
  if (want === null) { console.log('READ', path, JSON.stringify(got.slice(0, 120))); continue; }
  console.log(got === want ? 'PASS same' : strip(got) === want ? 'DIFF only-id-frontmatter' : 'FAIL differs', path, got === want ? '' : JSON.stringify(got.slice(0, 200)));
}
