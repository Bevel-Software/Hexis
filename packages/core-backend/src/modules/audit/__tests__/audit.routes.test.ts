import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { createAuditRoutes } from '../audit.routes.js';
import {
  AuditPrincipalNotFoundError,
  InvalidCursorError,
  pagePrincipalId,
  type AgentEventPage,
  type AuditPrincipal,
  type IAgentAuditService,
} from '../audit.contract.js';
import { TokenNotFoundError } from '../../tool-auth/external-api-key.errors.js';
import type { IAdminAccessService } from '../../admin/admin.interface.js';

const ALICE = { id: 'u-alice', email: 'alice@example.com', name: 'Alice' };
const BOB = { id: 'u-bob', email: 'bob@example.com', name: 'Bob' };
const KEY_ID = '0f1e2d3c-4b5a-4697-8877-665544332211';
const AGENT_ID = '11111111-2222-4333-8444-555555555555';
const ALICE_AGENT_ID = '22222222-3333-4444-8555-666666666666';

const ALICE_KEY: AuditPrincipal = {
  kind: 'key',
  id: KEY_ID,
  label: 'CI pipeline',
  keyKind: 'key',
  createdAt: Date.UTC(2026, 0, 1),
  lastUsedAt: null,
  revokedAt: null,
  revokedBy: null,
  eventCount: 2,
  user: ALICE,
};

/** Who owns what, as the fake service answers `ownerOf`. */
/** A page Alice's views have called tools from; its id names a person by uuid, so it is minted for one. */
const ALICE_PAGE_ID = pagePrincipalId('33333333-4444-4555-8666-777777777777', 'Dashboards/Roadmap.html');
const OWNERS: Record<string, string> = { [KEY_ID]: ALICE.id, [AGENT_ID]: BOB.id, [ALICE_AGENT_ID]: ALICE.id, [ALICE_PAGE_ID]: ALICE.id };

const audit = {
  listPrincipals: vi.fn(async () => [ALICE_KEY]),
  ownerOf: vi.fn(async (p: { id: string }) => OWNERS[p.id] ?? null),
  listEvents: vi.fn(async (): Promise<AgentEventPage> => ({ events: [], total: 0, nextCursor: null })),
  revokeConnection: vi.fn(async () => {}),
} satisfies IAgentAuditService;

const keys = {
  revoke: vi.fn(async () => {}),
  revokeAny: vi.fn(async () => {}),
};

function makeApp(opts: { admin: boolean; as?: { id: string; email: string } }) {
  const adminAccess: IAdminAccessService = { isAdmin: vi.fn(async () => opts.admin) };
  const app = express();
  app.use(express.json());
  // Stand-in auth middleware: stamps the caller identity the way the real JWT middleware does.
  app.use((req, _res, next) => {
    req.userId = opts.as?.id ?? ALICE.id;
    req.userEmail = opts.as?.email ?? ALICE.email;
    next();
  });
  app.use('/api', createAuditRoutes(audit, keys, adminAccess));
  return app;
}

let server: Server;
afterEach(() => {
  server?.close();
  vi.clearAllMocks();
});

async function listen(app: express.Express): Promise<string> {
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

describe('audit routes — principals', () => {
  it("lists the caller's own rows by default, and refuses scope=all to a member", async () => {
    const base = await listen(makeApp({ admin: false }));
    const mine = await fetch(`${base}/api/audit/principals`);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({ principals: [ALICE_KEY] });
    expect(audit.listPrincipals).toHaveBeenCalledWith({ userId: ALICE.id });

    expect((await fetch(`${base}/api/audit/principals?scope=all`)).status).toBe(403);
    expect(audit.listPrincipals).toHaveBeenCalledTimes(1);
  });

  it('lists every account for an admin asking for scope=all', async () => {
    const base = await listen(makeApp({ admin: true }));
    const res = await fetch(`${base}/api/audit/principals?scope=all`);
    expect(res.status).toBe(200);
    expect(audit.listPrincipals).toHaveBeenCalledWith('all');
  });

  it('serves each principal with its last reported client, a revoked one included, and none where none was reported', async () => {
    const revoked: AuditPrincipal = {
      ...ALICE_KEY,
      id: AGENT_ID,
      kind: 'agent',
      revokedAt: Date.UTC(2026, 5, 1),
      lastClient: { name: 'pi', version: '0.52.0' },
    };
    audit.listPrincipals.mockResolvedValueOnce([revoked, { ...ALICE_KEY, lastClient: null }]);
    const base = await listen(makeApp({ admin: false }));
    const { principals } = (await (await fetch(`${base}/api/audit/principals`)).json()) as {
      principals: AuditPrincipal[];
    };
    // The read API carries the stored value verbatim, revoked or not — the
    // page shows "last seen with" from exactly these fields.
    expect(principals[0].lastClient).toEqual({ name: 'pi', version: '0.52.0' });
    expect(principals[1].lastClient).toBeNull();
  });
});

describe('audit routes — events', () => {
  it('serves each event with the client it was recorded with, and null for one recorded before this change', async () => {
    audit.listEvents.mockResolvedValueOnce({
      events: [
        {
          id: 'e-1',
          kind: 'tool',
          manual: 'notion',
          name: 'ask',
          outcome: 'ok',
          at: Date.UTC(2026, 0, 2),
          client: { name: 'codex-mcp-client', version: '0.9.0' },
        },
        { id: 'e-2', kind: 'tool', manual: null, name: 'ask', outcome: 'ok', at: Date.UTC(2026, 0, 1), client: null },
      ],
      total: 2,
      nextCursor: null,
    });
    const base = await listen(makeApp({ admin: false }));
    const { events } = (await (await fetch(`${base}/api/audit/principals/key/${KEY_ID}/events`)).json()) as {
      events: Array<{ id: string; client: unknown }>;
    };
    expect(events[0].client).toEqual({ name: 'codex-mcp-client', version: '0.9.0' });
    // An old row: the columns did not exist when it was written, and the read
    // API names that `client: null`, not a missing field the page would guess at.
    expect(events[1].client).toBeNull();
  });
  it('serves the owner their events, with the page parameters passed through and clamped', async () => {
    const base = await listen(makeApp({ admin: false }));
    const res = await fetch(`${base}/api/audit/principals/key/${KEY_ID}/events?before=123.e-9&limit=5000`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ events: [], total: 0, nextCursor: null });
    expect(audit.listEvents).toHaveBeenCalledWith({ kind: 'key', id: KEY_ID }, { before: '123.e-9', limit: 200 });
  });

  it("serves a page's events to its viewer, and 404s an id that names no page", async () => {
    const base = await listen(makeApp({ admin: false }));
    const res = await fetch(`${base}/api/audit/principals/page/${ALICE_PAGE_ID}/events`);
    expect(res.status).toBe(200);
    expect(audit.listEvents).toHaveBeenCalledWith({ kind: 'page', id: ALICE_PAGE_ID }, { before: undefined, limit: 50 });
    const notAPage = await fetch(`${base}/api/audit/principals/page/not-a-page/events`);
    expect(notAPage.status).toBe(404);
    expect(await notAPage.json()).toEqual({ error: 'No such agent, key or page' });
  });

  it('404s a page id whose path carries a line break of any kind', async () => {
    const base = await listen(makeApp({ admin: false }));
    for (const brk of ['\n', '\r', '\u0085', '\u2028', '\u2029']) {
      const id = pagePrincipalId('33333333-4444-4555-8666-777777777777', `Dashboards/Road${brk}map.html`);
      expect((await fetch(`${base}/api/audit/principals/page/${id}/events`)).status).toBe(404);
    }
  });

  it('answers a cursor the service does not recognise with 400, not 500', async () => {
    const base = await listen(makeApp({ admin: false }));
    audit.listEvents.mockRejectedValueOnce(new InvalidCursorError());
    const res = await fetch(`${base}/api/audit/principals/key/${KEY_ID}/events?before=123.bad`);
    expect(res.status).toBe(400);
  });

  it("refuses another person's principal to a member exactly as one that does not exist, and serves it to an admin", async () => {
    const asBob = await listen(makeApp({ admin: false, as: BOB }));
    const missingPage = pagePrincipalId('33333333-4444-4555-8666-777777777777', 'Dashboards/Nothing.html');
    const refusals = [];
    const missing = '00000000-0000-4000-8000-000000000000';
    for (const path of [
      `page/${ALICE_PAGE_ID}`,
      `page/${missingPage}`,
      `key/${KEY_ID}`,
      `key/${missing}`,
      `agent/${ALICE_AGENT_ID}`,
      `agent/${missing}`,
    ]) {
      const res = await fetch(`${asBob}/api/audit/principals/${path}/events`);
      refusals.push({ status: res.status, body: await res.json() });
    }
    expect(refusals).toEqual(Array(6).fill({ status: 404, body: { error: 'No such agent, key or page' } }));
    expect(audit.listEvents).not.toHaveBeenCalled();
    server.close();

    const asAdmin = await listen(makeApp({ admin: true }));
    expect((await fetch(`${asAdmin}/api/audit/principals/agent/${AGENT_ID}/events`)).status).toBe(200);
  });

  it('404s an unknown kind, a malformed id, and a principal nobody owns', async () => {
    const base = await listen(makeApp({ admin: true }));
    expect((await fetch(`${base}/api/audit/principals/robot/${KEY_ID}/events`)).status).toBe(404);
    expect((await fetch(`${base}/api/audit/principals/key/not-a-uuid/events`)).status).toBe(404);
    expect(
      (await fetch(`${base}/api/audit/principals/key/00000000-0000-4000-8000-000000000000/events`)).status,
    ).toBe(404);
    expect(audit.listEvents).not.toHaveBeenCalled();
  });
});

describe('audit routes — revoke an agent', () => {
  it("scopes a member's revoke to their own connections and records it as the owner's", async () => {
    const base = await listen(makeApp({ admin: false, as: BOB }));
    const res = await fetch(`${base}/api/audit/agents/${AGENT_ID}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(audit.revokeConnection).toHaveBeenCalledWith(AGENT_ID, 'owner', BOB.id);
  });

  it("revokes anyone else's connection for an admin, recorded as an admin's doing", async () => {
    const base = await listen(makeApp({ admin: true }));
    const res = await fetch(`${base}/api/audit/agents/${AGENT_ID}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(audit.revokeConnection).toHaveBeenCalledWith(AGENT_ID, 'admin');
  });

  it("records an admin revoking their OWN agent as the owner's doing, like anyone else's", async () => {
    const base = await listen(makeApp({ admin: true }));
    const res = await fetch(`${base}/api/audit/agents/${ALICE_AGENT_ID}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(audit.revokeConnection).toHaveBeenCalledWith(ALICE_AGENT_ID, 'owner', ALICE.id);
  });

  it("refuses another person's agent to a member, and 404s a malformed or unknown id, all without revoking", async () => {
    const base = await listen(makeApp({ admin: false }));
    expect((await fetch(`${base}/api/audit/agents/nope`, { method: 'DELETE' })).status).toBe(404);
    expect((await fetch(`${base}/api/audit/agents/${AGENT_ID}`, { method: 'DELETE' })).status).toBe(403);
    expect(
      (await fetch(`${base}/api/audit/agents/00000000-0000-4000-8000-000000000000`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect(audit.revokeConnection).not.toHaveBeenCalled();
  });

  it('404s when the connection vanished between the ownership check and the revoke', async () => {
    const base = await listen(makeApp({ admin: false, as: BOB }));
    audit.revokeConnection.mockRejectedValueOnce(new AuditPrincipalNotFoundError());
    const res = await fetch(`${base}/api/audit/agents/${AGENT_ID}`, { method: 'DELETE' });
    expect(res.status).toBe(404);
    // Only an agent revoke throws it, so it names an agent, as the route's other 404s do.
    expect(await res.json()).toEqual({ error: 'No such agent' });
  });
});

describe('audit routes — revoke a key', () => {
  it("revokes the caller's own key through the owner path", async () => {
    const base = await listen(makeApp({ admin: false }));
    const res = await fetch(`${base}/api/audit/keys/${KEY_ID}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(keys.revoke).toHaveBeenCalledWith(KEY_ID, ALICE.id);
    expect(keys.revokeAny).not.toHaveBeenCalled();
  });

  it("revokes someone else's key only for an admin, through the admin path", async () => {
    const asBob = await listen(makeApp({ admin: false, as: BOB }));
    expect((await fetch(`${asBob}/api/audit/keys/${KEY_ID}`, { method: 'DELETE' })).status).toBe(403);
    expect(keys.revoke).not.toHaveBeenCalled();
    expect(keys.revokeAny).not.toHaveBeenCalled();
    server.close();

    const asAdmin = await listen(makeApp({ admin: true, as: BOB }));
    expect((await fetch(`${asAdmin}/api/audit/keys/${KEY_ID}`, { method: 'DELETE' })).status).toBe(200);
    expect(keys.revokeAny).toHaveBeenCalledWith(KEY_ID);
  });

  it('404s an unknown key, for members and admins alike', async () => {
    const base = await listen(makeApp({ admin: true }));
    const ghost = '00000000-0000-4000-8000-000000000000';
    keys.revokeAny.mockRejectedValueOnce(new TokenNotFoundError());
    expect((await fetch(`${base}/api/audit/keys/${ghost}`, { method: 'DELETE' })).status).toBe(404);
    expect((await fetch(`${base}/api/audit/keys/garbage`, { method: 'DELETE' })).status).toBe(404);
  });
});
