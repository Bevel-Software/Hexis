// Client for the upgrade proof: REST + MCP (/api/mcp) as a signed-in user, and a result recorder.
// No secret is ever printed: tokens and keys stay in memory.
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const BASE = process.env.HX_BASE ?? 'http://127.0.0.1:3101';
const tokens = {};
const sessions = {};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function login(user, email, password) {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const j = await r.json().catch(() => ({}));
  if (!j.token) throw new Error(`login ${user} failed: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  tokens[user] = j.token;
  delete sessions[user];
  return j.user;
}

/** REST call. Returns { status, json, text }. */
export async function api(user, method, path, body, { raw = false, headers = {} } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(user ? { authorization: `Bearer ${tokens[user]}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
  });
  if (raw) return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

function parseRpc(text) {
  if (text.trimStart().startsWith('{')) return JSON.parse(text);
  const datas = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
  return JSON.parse(datas[datas.length - 1]);
}

async function rpc(user, method, params) {
  const headers = { authorization: `Bearer ${tokens[user]}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const post = (body, sid) => fetch(`${BASE}/api/mcp`, { method: 'POST', headers: { ...headers, ...(sid ? { 'mcp-session-id': sid } : {}) }, body: JSON.stringify(body) });
  const init = async () => {
    const r = await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'upgrade-proof', version: '2' } } });
    sessions[user] = r.headers.get('mcp-session-id');
    await r.text();
    if (sessions[user]) await (await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessions[user])).text();
  };
  if (!sessions[user]) await init();
  let r = await post({ jsonrpc: '2.0', id: 1, method, params }, sessions[user]);
  if (r.status === 404 || r.status === 400) { await r.text(); await init(); r = await post({ jsonrpc: '2.0', id: 1, method, params }, sessions[user]); }
  return parseRpc(await r.text());
}

/** MCP tool call with `{ body }`. Returns { ok, json, text }: json when the answer parses, text always. */
export async function tool(user, name, body = {}) {
  const j = await rpc(user, 'tools/call', { name, arguments: { body } });
  if (j.error) return { ok: false, json: null, text: `RPC ERROR ${JSON.stringify(j.error)}` };
  const text = (j.result.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: !j.result.isError, json, text };
}

export async function toolNames(user) {
  const j = await rpc(user, 'tools/list', {});
  return (j.result?.tools ?? []).map((t) => t.name);
}

/** Upload bytes through request_file_upload + apply_file_upload. */
export async function upload(user, branch, destination, filename, bytes) {
  const t = await tool(user, 'request_file_upload', {});
  const { uploadUrl, token } = t.json;
  const r = await fetch(`${uploadUrl}?filename=${encodeURIComponent(filename)}`, { method: 'POST', body: bytes });
  await r.text();
  return tool(user, 'apply_file_upload', { branch, token, destination });
}

/** Download one file through request_file_download. */
export async function download(user, branch, path) {
  const t = await tool(user, 'request_file_download', { branch, paths: [path] });
  const f = t.json?.files?.[0];
  if (!f) return { error: t.text };
  const r = await fetch(f.downloadUrl);
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
}

export const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** A 4x4 RGB PNG, the same bytes every run. */
export function smallPng() {
  const table = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  const crc = (b) => { let r = 0xffffffff; for (const x of b) r = table[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
  const chunk = (ty, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(ty), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(4, 0); ih.writeUInt32BE(4, 4); ih[8] = 8; ih[9] = 2;
  const raw = Buffer.alloc(13 * 4); for (let i = 0; i < raw.length; i++) raw[i] = (i * 37) % 256; for (let y = 0; y < 4; y++) raw[y * 13] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** File names in a zip, from its central directory. */
export function zipNames(b) {
  const names = []; let i = 0; const sig = Buffer.from([0x50, 0x4b, 1, 2]);
  while ((i = b.indexOf(sig, i)) >= 0) { const n = b.readUInt16LE(i + 28), e = b.readUInt16LE(i + 30), c = b.readUInt16LE(i + 32); names.push(b.slice(i + 46, i + 46 + n).toString()); i += 46 + n + e + c; }
  return names;
}

/** A person's marketplace, through the GitHub-shaped zipball route, with a connection key minted for them. */
export async function marketplace(user) {
  const k = await api(user, 'POST', '/api/mcp/external-api-keys', { label: `upgrade-proof-${Date.now()}` });
  if (k.status !== 200) return { error: `mint key → ${k.status} ${k.text.slice(0, 200)}` };
  const z = await api(null, 'GET', '/api/v3/repos/git/marketplace/zipball/HEAD', undefined, { raw: true, headers: { authorization: `Bearer ${k.json.plaintext}` } });
  if (z.status !== 200) return { error: `zipball → ${z.status}` };
  const names = zipNames(z.bytes).map((n) => n.replace(/^[^/]+\//, ''));
  return { skills: names.filter((n) => n.endsWith('SKILL.md')).sort(), names, text: z.bytes.toString('latin1') };
}

/** Result recorder: appends to a markdown table file. */
export function recorder(file) {
  let fails = 0;
  const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ⏎ ').slice(0, 900);
  return {
    head(title) { fs.appendFileSync(file, `\n### ${title}\n| Result | Check | Detail |\n|---|---|---|\n`); },
    rec(ok, check, detail = '') {
      const word = ok === true ? 'PASS' : ok === false ? 'FAIL' : ok;
      if (word === 'FAIL') fails++;
      fs.appendFileSync(file, `| ${word} | ${esc(check)} | ${esc(detail)} |\n`);
      console.log(`${word.padEnd(5)} ${check}${word === 'FAIL' ? ` — ${String(detail).slice(0, 300)}` : ''}`);
    },
    get fails() { return fails; },
  };
}
