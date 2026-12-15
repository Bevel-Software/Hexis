import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { createAgentRestAuditMiddleware } from '../agent-rest-audit.middleware.js';
import type { AgentEventInput } from '../audit.contract.js';
import type { ToolAuth } from '../../tool-auth/index.js';

const KB = 'KNOWLEDGE_BASE';

/**
 * The REST recorder, on a real router: a stand-in auth stamps whatever
 * `toolAuth` a test wants (the way the real gate does, per route), a couple
 * of routes answer as the platform tools do, and the recorder is watched.
 */
function makeApp(
  auth: ToolAuth | null,
  skills: { name: string; path: string }[] = [],
  clientDeps: {
    noteLastClient?: (connectionId: string, client: { name: string; version: string | null }) => void;
  } = {},
) {
  const events: AgentEventInput[] = [];
  const skillFolders = vi.fn(async () => skills);
  const app = express();
  app.use(express.json());
  const router = express.Router();
  router.use(
    '/agent/tools/:name',
    createAgentRestAuditMiddleware({
      recorder: { record: (e) => void events.push(e) },
      kbManualName: KB,
      skillFolders,
      ...clientDeps,
    }),
  );
  const stampAuth: express.RequestHandler = (req, res, next) => {
    if (!auth) {
      res.status(401).json({ error: 'nope' });
      return;
    }
    req.toolAuth = auth;
    next();
  };
  router.post('/agent/tools/get_skill', stampAuth, (_req, res) => res.json({ ok: true }));
  router.post('/agent/tools/read_file', stampAuth, (_req, res) => res.json({ content: 'x' }));
  router.post('/agent/tools/list_skills', stampAuth, (_req, res) => res.json({ skills }));
  router.post('/agent/tools/boom', stampAuth, (_req, res) => res.status(500).json({ error: 'kaboom' }));
  app.use('/api', router);
  return { app, events, skillFolders };
}

let server: Server;
afterEach(() => server?.close());

async function listen(app: express.Express): Promise<string> {
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

const post = (base: string, name: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/agent/tools/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

/** Recording lands after the response; give it a turn. */
const settle = () => new Promise((r) => setTimeout(r, 20));

const EXCHANGED_GRANT: ToolAuth = { source: 'external', userId: 'u-1', connectionId: 'conn-1', scope: 'write' };

describe('the REST recorder for the local server', () => {
  it("records a skill read made with an exchanged grant as that agent's skill event, with the outcome", async () => {
    const { app, events } = makeApp(EXCHANGED_GRANT, [{ name: 'rfi', path: 'Plugins/Sales/rfi' }]);
    const base = await listen(app);
    expect((await post(base, 'get_skill', { name: 'rfi' })).status).toBe(200);
    expect((await post(base, 'boom', {})).status).toBe(500);
    await settle();
    expect(events).toEqual([
      expect.objectContaining({
        userId: 'u-1',
        principal: { kind: 'agent', id: 'conn-1' },
        kind: 'skill',
        manual: 'Plugins/Sales/rfi',
        name: 'rfi',
        outcome: 'ok',
      }),
      expect.objectContaining({ kind: 'capability', name: 'boom', outcome: 'error' }),
    ]);
    expect(typeof events[0]!.durationMs).toBe('number');
  });

  it('names both the person and the bot for a bot call, and the bot it was made as for a call the bot could not make', async () => {
    const asBot = makeApp({ ...EXCHANGED_GRANT, userId: 'u-bot', madeBy: { id: 'u-1', email: 'dana@acme.com' } });
    let base = await listen(asBot.app);
    await post(base, 'boom', {});
    await settle();
    expect(asBot.events[0]).toMatchObject({ userId: 'u-1', botUserId: 'u-bot' });
    server.close();

    // Stopped: the person is the identity, the connection loads nothing, and the bot is still named.
    const stopped = makeApp({ ...EXCHANGED_GRANT, stoppedBotUserId: 'u-bot' });
    base = await listen(stopped.app);
    await post(base, 'boom', {});
    await settle();
    expect(stopped.events[0]).toMatchObject({ userId: 'u-1', botUserId: 'u-bot', outcome: 'error' });
  });

  it('fetches the skill catalog only for a read that names a path, and classifies the read by it', async () => {
    const { app, events, skillFolders } = makeApp(EXCHANGED_GRANT, [{ name: 'rfi', path: 'Plugins/Sales/rfi' }]);
    const base = await listen(app);
    await post(base, 'list_skills', {});
    await post(base, 'read_file', { path: 'Plugins/Sales/rfi/SKILL.md', branch: 'main' });
    await settle();
    expect(skillFolders).toHaveBeenCalledTimes(1);
    expect(events.map((e) => `${e.kind}:${e.name}`)).toEqual(['capability:list_skills', 'skill:rfi']);
  });

  it('records nothing for a connection key, a loopback token, or a refused call — those are the proxy\'s to record, or nobody\'s', async () => {
    const key = makeApp({ source: 'external', userId: 'u-1', tokenId: 'k-1', scope: 'write' });
    let base = await listen(key.app);
    await post(base, 'get_skill', { name: 'rfi' });
    server.close();
    const loopback = makeApp({ source: 'external', userId: 'u-1', scope: 'write' });
    base = await listen(loopback.app);
    await post(base, 'get_skill', { name: 'rfi' });
    server.close();
    const refused = makeApp(null);
    base = await listen(refused.app);
    expect((await post(base, 'get_skill', { name: 'rfi' })).status).toBe(401);
    await settle();
    expect(key.events).toEqual([]);
    expect(loopback.events).toEqual([]);
    expect(refused.events).toEqual([]);
  });
});

/**
 * The client (harness) behind a REST call. The route has no handshake, so one
 * source exists here: the `X-Bevel-Client` header the proxy sends. A request
 * that names no client records none — the connection's last reported client
 * is never written into an event.
 */
describe('the REST recorder — the client behind a call', () => {
  it('names the harness a skill read through REST carries in its header, and reports it to the connection', async () => {
    const noted: Array<[string, { name: string; version: string | null }]> = [];
    const { app, events } = makeApp(EXCHANGED_GRANT, [{ name: 'rfi', path: 'Guides/rfi' }], {
      noteLastClient: (connectionId, client) => void noted.push([connectionId, client]),
    });
    const base = await listen(app);
    const res = await post(base, 'get_skill', { name: 'rfi' }, { 'x-bevel-client': 'claude-code/2.1.3' });
    expect(res.status).toBe(200);
    await settle();
    expect(events[0]).toMatchObject({
      kind: 'skill',
      name: 'rfi',
    });
    expect(events[0].client).toEqual({ name: 'claude-code', version: '2.1.3' });
    expect(noted).toEqual([['conn-1', { name: 'claude-code', version: '2.1.3' }]]);
  });

  it('names the harness a Claude Code User-Agent carries when the request has no header', async () => {
    const noted: Array<[string, { name: string; version: string | null }]> = [];
    const { app, events } = makeApp(EXCHANGED_GRANT, [], {
      noteLastClient: (connectionId, client) => void noted.push([connectionId, client]),
    });
    const base = await listen(app);
    await post(base, 'read_file', { path: 'a.md' }, {
      'user-agent': 'claude-code/2.1.332 (sdk-cli, agent-sdk/0.3.326)',
    });
    await settle();
    expect(events[0].client).toEqual({ name: 'claude-code', version: '2.1.332' });
    expect(noted).toEqual([['conn-1', { name: 'claude-code', version: '2.1.332' }]]);
  });

  it('records the client the request names, from that request alone: a later call without one records none', async () => {
    const { app, events } = makeApp(EXCHANGED_GRANT);
    const base = await listen(app);
    await post(base, 'read_file', { path: 'a.md' }, { 'x-bevel-client': 'claude-code/2.1.3' });
    await post(base, 'read_file', { path: 'b.md' });
    await settle();
    // The connection reported a client on the first call; the second call
    // names none, and the last reported client is never copied into it.
    expect(events.map((e) => e.client)).toEqual([{ name: 'claude-code', version: '2.1.3' }, null]);
  });

  it('prefers the header over a User-Agent that also names a harness, on the event and in the report', async () => {
    const noted: Array<[string, { name: string; version: string | null }]> = [];
    const { app, events } = makeApp(EXCHANGED_GRANT, [], {
      noteLastClient: (connectionId, client) => void noted.push([connectionId, client]),
    });
    const base = await listen(app);
    await post(base, 'read_file', { path: 'a.md' }, {
      'x-bevel-client': 'pi/0.52.0',
      'user-agent': 'claude-code/2.1.332 (sdk-cli, agent-sdk/0.3.326)',
    });
    await settle();
    expect(events[0].client).toEqual({ name: 'pi', version: '0.52.0' });
    expect(noted).toEqual([['conn-1', { name: 'pi', version: '0.52.0' }]]);
  });

  it('records no client when the header is unusable, and reports nothing to the connection', async () => {
    const noted: unknown[] = [];
    const { app, events } = makeApp(EXCHANGED_GRANT, [], {
      noteLastClient: (id, client) => void noted.push([id, client]),
    });
    const base = await listen(app);
    await post(base, 'read_file', { path: 'a.md' });
    await post(base, 'read_file', { path: 'b.md' }, { 'x-bevel-client': 'claude%0Acode/1' });
    await settle();
    expect(events.map((e) => e.client)).toEqual([null, null]);
    expect(noted).toEqual([]);
  });
});
