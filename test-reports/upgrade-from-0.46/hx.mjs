// Scratch helper for the 0.46 -> spaces upgrade proof.
// Usage:
//   node hx.mjs login <user>                       (reads EMAIL_<user>/PASS_<user> or ADMIN_* from env; stores token in $HX_STATE/tok-<user>)
//   node hx.mjs api <user> <METHOD> <path> [json]  REST call, prints status + body
//   node hx.mjs mcp <user> <tool> [json-args]      MCP tools/call on /api/mcp, prints result text
//   node hx.mjs tools <user>                       list MCP tool names
import fs from 'node:fs';
const BASE = process.env.HX_BASE ?? 'http://127.0.0.1:3101';
const STATE = process.env.HX_STATE ?? '/workspace/scratch/state';
fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
const [cmd, user, ...rest] = process.argv.slice(2);
const tokFile = `${STATE}/tok-${user}`;
const tok = () => fs.readFileSync(tokFile, 'utf8').trim();
async function api(method, path, body, raw = false) {
  const r = await fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${tok()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  return { status: r.status, text: raw ? Buffer.from(await r.arrayBuffer()) : await r.text() };
}
function parseRpc(text) {
  if (text.trimStart().startsWith('{')) return JSON.parse(text);
  const datas = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
  return JSON.parse(datas[datas.length - 1]);
}
async function mcp(method, params) {
  const sidFile = `${STATE}/sid-${user}-${new URL(BASE).port}`;
  const headers = { authorization: `Bearer ${tok()}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  let sid = fs.existsSync(sidFile) ? fs.readFileSync(sidFile, 'utf8') : null;
  const call = async (body, s) => fetch(BASE + '/api/mcp', { method: 'POST', headers: { ...headers, ...(s ? { 'mcp-session-id': s } : {}) }, body: JSON.stringify(body) });
  const init = async () => {
    const r = await call({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'upgrade-proof', version: '1' } } });
    sid = r.headers.get('mcp-session-id'); await r.text();
    if (sid) { fs.writeFileSync(sidFile, sid); await (await call({ jsonrpc: '2.0', method: 'notifications/initialized' }, sid)).text(); }
  };
  if (!sid) await init();
  let r = await call({ jsonrpc: '2.0', id: 1, method, params }, sid);
  if (r.status === 404 || r.status === 400) { await r.text(); await init(); r = await call({ jsonrpc: '2.0', id: 1, method, params }, sid); }
  return parseRpc(await r.text());
}
if (cmd === 'login') {
  const email = process.env[`EMAIL_${user}`] ?? process.env.ADMIN_EMAIL;
  const password = process.env[`PASS_${user}`] ?? process.env.ADMIN_PASSWORD;
  const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const j = await r.json();
  if (!j.token) { console.log('login failed', r.status, JSON.stringify(j)); process.exit(1); }
  fs.writeFileSync(tokFile, j.token, { mode: 0o600 });
  console.log('login ok', JSON.stringify(j.user));
} else if (cmd === 'api') {
  const [method, path, body] = rest;
  const r = await api(method, path, body);
  console.log(r.status, r.text);
} else if (cmd === 'get-bytes') {
  const [path, out] = rest;
  const r = await api('GET', path, undefined, true);
  fs.writeFileSync(out, r.text); console.log(r.status, r.text.length);
} else if (cmd === 'mcp') {
  const [tool, args] = rest;
  const j = await mcp('tools/call', { name: tool, arguments: args ? JSON.parse(args) : {} });
  if (j.error) { console.log('RPC ERROR', JSON.stringify(j.error)); process.exit(0); }
  const res = j.result;
  for (const c of res.content ?? []) console.log(c.type === 'text' ? c.text : `[${c.type} ${c.mimeType ?? ''} ${(c.data ?? '').length}b64]`);
  if (res.isError) console.log('(isError)');
} else if (cmd === 'tools') {
  const j = await mcp('tools/list', {});
  console.log((j.result?.tools ?? []).map((t) => t.name).join(' '));
} else if (cmd === 'desc') {
  const j = await mcp('tools/list', {});
  for (const t of j.result.tools.filter((t) => rest.includes(t.name))) console.log(t.name, '::', t.description?.slice(0, 600), '\n', JSON.stringify(t.inputSchema));
}
