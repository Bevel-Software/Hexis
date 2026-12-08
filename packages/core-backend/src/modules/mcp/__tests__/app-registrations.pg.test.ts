import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { eq, inArray, sql } from 'drizzle-orm';
import { BevelOAuthProvider } from '../oauth/bevel-oauth-provider.js';
import {
  APP_SECRET_LIFETIME_MS,
  AppRegistrationsService,
  COPILOT_REDIRECT_URI,
} from '../oauth/app-registrations.service.js';
import { createAppRegistrationsRoutes } from '../oauth/app-registrations.routes.js';
import { createMcpAuthRouter, mcpAuthSetupValues } from '../oauth/mcp-auth-router.js';
import type { Database } from '../../database/index.js';
import { adminActions, agentConnections, oauthAuthCodes, oauthClients, oauthTokens, users } from '../../database/index.js';
import { AgentAuditService } from '../../audit/index.js';
import { TokenCrypto } from '../../../shared/token-crypto.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger } from '../../../shared/logger.contract.js';
import { capturingLogger } from '../../../__tests__/capturing-logger.js';
import {
  PG_ADMIN_URL,
  PG_TEST_TIMEOUT,
  dropScratchDatabases,
  openMigratedScratchDb,
} from '../../../__tests__/pg-scratch.js';

/**
 * The Deployment page's app registrations, end to end on a real Postgres:
 * the admin routes, the provider that stores and rebuilds clients, and the
 * SDK's own `/register` and `/token` handlers, mounted as the server mounts
 * them. A secret's state is judged by what the SDK's client check answers a
 * token request with a made-up code: `invalid_client` with its reason when
 * the client or its secret is the problem, `invalid_grant` (the code) when
 * the client passed. Skipped without `TEST_DATABASE_URL`.
 */

const ADMIN = 'admin@example.com';
const MEMBER = 'member@example.com';
/** The user id each of them is signed in with: their account, made in `beforeAll`. */
const USER_IDS: Record<string, string> = {};
const DAY = 24 * 60 * 60_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Every line logged while the suite runs, with its fields. */
const { logger: capturing, lines } = capturingLogger();

describe.skipIf(!PG_ADMIN_URL)('app registrations, on a real Postgres', () => {
  let db: Database;
  let close: () => Promise<void>;
  let server: Server;
  let base: string;
  let provider: BevelOAuthProvider;
  let restoreLogger: ILogger;
  let audit: AgentAuditService;
  let auditClock = Date.UTC(2026, 11, 8, 12, 0, 0);

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('hexis_app_reg'));
    restoreLogger = setLogger(capturing);
    for (const [email, name] of [
      [ADMIN, 'Dana Admin'],
      [MEMBER, 'Member'],
    ] as const) {
      const [row] = await db.insert(users).values({ email, emailBidx: email, name }).returning({ id: users.id });
      USER_IDS[email] = row!.id;
    }
    audit = new AgentAuditService(
      db,
      { listForUser: async () => [], listForDeployment: async () => [], ownerOf: async () => null },
      () => null,
      // A clock a second further on at each read, so "newest first" is
      // decided by the time, never by the random ids of two rows written in
      // the same millisecond.
      () => (auditClock += 1000),
    );
    const crypto = new TokenCrypto(randomBytes(32).toString('base64'));
    provider = new BevelOAuthProvider({
      db,
      crypto,
      stateSecret: 'test-state-secret',
      publicFrontendUrl: 'http://localhost:5173',
      tokenPrefix: 'bevel-mcp_',
    });
    const service = new AppRegistrationsService({ db, crypto, clients: provider.clientsStore });
    const noKey = new AppRegistrationsService({ db, crypto: null, clients: provider.clientsStore });
    const app = express();
    app.set('trust proxy', false);
    app.use('/api', express.json(), (req, _res, next) => {
      // The signed-in person, as the auth middleware would set them.
      const who = req.header('x-test-user');
      if (who) {
        req.userEmail = who;
        req.userId = USER_IDS[who];
      }
      next();
    });
    const adminAccess = { isAdmin: async (email: string | undefined) => email === ADMIN };
    const issuerUrl = new URL('http://localhost');
    const setup = mcpAuthSetupValues({ provider, issuerUrl });
    app.use('/api', createAppRegistrationsRoutes({ service, adminAccess, setup, adminActions: audit }));
    app.use('/nokey/api', express.json(), (req, _res, next) => {
      req.userEmail = ADMIN;
      req.userId = USER_IDS[ADMIN];
      next();
    });
    app.use('/nokey/api', createAppRegistrationsRoutes({ service: noKey, adminAccess, setup, adminActions: audit }));
    app.use(createMcpAuthRouter({ provider, issuerUrl, resourceServerUrl: new URL('http://localhost/api/mcp') }));
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    // Each step guarded: a `beforeAll` that failed part-way leaves some unset,
    // and the scratch databases are dropped whatever happened before.
    try {
      if (restoreLogger) setLogger(restoreLogger);
      if (server) await new Promise((resolve) => server.close(resolve));
      if (close) await close();
    } finally {
      await dropScratchDatabases();
    }
  }, PG_TEST_TIMEOUT);

  afterEach(() => {
    lines.length = 0;
  });

  const call = (method: string, path: string, opts: { as?: string | null; body?: unknown; prefix?: string } = {}) =>
    fetch(`${base}${opts.prefix ?? ''}/api${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.as === null ? {} : { 'x-test-user': opts.as ?? ADMIN }),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

  /** What the token endpoint says to a code exchange with a made-up code: the client check's reason, or the code's. */
  async function tokenAnswer(clientId: string, secret?: string, grant: Record<string, string> = {}): Promise<string> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'made-up',
      code_verifier: 'x'.repeat(43),
      redirect_uri: COPILOT_REDIRECT_URI,
      client_id: clientId,
      ...(secret ? { client_secret: secret } : {}),
      ...grant,
    });
    const res = await fetch(`${base}/token`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    const json = (await res.json()) as { error: string; error_description?: string };
    return json.error === 'invalid_client' ? `invalid_client: ${json.error_description}` : json.error;
  }

  /** A client made by hand through the SDK's `/register`, as the customer's was: a secret for 30 days. */
  async function registerByHand(name: string): Promise<{ client_id: string; client_secret: string }> {
    const res = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [COPILOT_REDIRECT_URI],
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { client_id: string; client_secret: string };
  }

  async function registerHere(name: string, redirectUrl?: string) {
    const res = await call('POST', '/admin/app-registrations', { body: { name, ...(redirectUrl ? { redirectUrl } : {}) } });
    expect(res.status).toBe(201);
    return (await res.json()) as { registration: { clientId: string; name: string; secretExpiresAt: string; forCopilot: boolean }; secret: string };
  }

  async function list() {
    const res = await call('GET', '/admin/app-registrations');
    expect(res.status).toBe(200);
    return (await res.json()) as {
      registrations: Array<{ clientId: string; name: string | null; secretExpiresAt: string | null; people: number; lastUsedAt: string | null }>;
      setup: Record<string, string>;
    };
  }

  async function rowOf(clientId: string) {
    const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId));
    return row!;
  }

  /** Move a client's secret expiry, in both places it is kept, as Manual QA step 5 does by hand. */
  async function expireYesterday(clientId: string) {
    const seconds = Math.floor((Date.now() - DAY) / 1000);
    await db
      .update(oauthClients)
      .set({
        clientSecretExpiresAt: new Date(seconds * 1000),
        metadata: sql`jsonb_set(${oauthClients.metadata}, '{client_secret_expires_at}', to_jsonb(${seconds}::bigint))`,
      })
      .where(eq(oauthClients.clientId, clientId));
  }

  const aYearOut = (iso: string | Date | null) => {
    const at = iso instanceof Date ? iso.getTime() : new Date(iso!).getTime();
    expect(Math.abs(at - (Date.now() + APP_SECRET_LIFETIME_MS))).toBeLessThan(60_000);
  };

  it('refuses every route to anyone but an admin, and changes nothing', async () => {
    const { registration } = await registerHere('Admins only');
    const before = await rowOf(registration.clientId);
    for (const as of [MEMBER, null]) {
      const answers = await Promise.all([
        call('GET', '/admin/app-registrations', { as }),
        call('POST', '/admin/app-registrations', { as, body: { name: 'Sneaky' } }),
        call('POST', `/admin/app-registrations/${registration.clientId}/extend`, { as }),
        call('POST', `/admin/app-registrations/${registration.clientId}/secret`, { as }),
        call('DELETE', `/admin/app-registrations/${registration.clientId}`, { as }),
      ]);
      expect(answers.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
      for (const r of answers) expect(await r.json()).toEqual({ error: 'Admins only' });
    }
    expect(await rowOf(registration.clientId)).toEqual(before);
    const sneaky = await db.select().from(oauthClients).where(eq(oauthClients.clientName, 'Sneaky'));
    expect(sneaky).toEqual([]);
  });

  it('lists every client with a secret that was not removed, however registered, newest first, and never a secret', async () => {
    const byHand = await registerByHand('Made by hand');
    const here = await registerHere('Made here');
    const unnamed = await registerHere('to be unnamed');
    await db.update(oauthClients).set({ clientName: null }).where(eq(oauthClients.clientId, unnamed.registration.clientId));
    const gone = await registerHere('Removed');
    expect((await call('DELETE', `/admin/app-registrations/${gone.registration.clientId}`)).status).toBe(200);
    // An agent that registered itself, without a secret.
    const publicClient = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/cb'], token_endpoint_auth_method: 'none' }),
    }).then((r) => r.json() as Promise<{ client_id: string }>);
    // Make the order unambiguous: by hand oldest, then here, then unnamed.
    const at = (id: string, minutesAgo: number) =>
      db.update(oauthClients).set({ createdAt: new Date(Date.now() - minutesAgo * 60_000) }).where(eq(oauthClients.clientId, id));
    await at(byHand.client_id, 30);
    await at(here.registration.clientId, 20);
    await at(unnamed.registration.clientId, 10);

    const res = await call('GET', '/admin/app-registrations');
    const text = await res.text();
    const { registrations, setup } = JSON.parse(text) as Awaited<ReturnType<typeof list>>;
    const ids = registrations.map((r) => r.clientId);
    expect(ids).not.toContain(gone.registration.clientId);
    expect(ids).not.toContain(publicClient.client_id);
    const mine = [unnamed.registration.clientId, here.registration.clientId, byHand.client_id];
    expect(ids.filter((id) => mine.includes(id))).toEqual(mine);
    expect(registrations.find((r) => r.clientId === unnamed.registration.clientId)!.name).toBeNull();
    // The one made by hand keeps the SDK's 30 days, and is listed with them.
    const hand = registrations.find((r) => r.clientId === byHand.client_id)!;
    expect(Math.abs(new Date(hand.secretExpiresAt!).getTime() - (Date.now() + 30 * DAY))).toBeLessThan(5 * 60_000);
    for (const secret of [byHand.client_secret, here.secret, unnamed.secret]) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/secret"\s*:/i);
    expect(setup).toEqual({
      baseUrl: 'http://localhost',
      authorizationEndpoint: 'http://localhost/authorize',
      tokenEndpoint: 'http://localhost/token',
      scope: 'mcp',
    });
  });

  const person = async (tag: string) =>
    (
      await db
        .insert(users)
        .values({ email: `${tag}@example.com`, emailBidx: `${tag}@example.com`, name: tag })
        .returning({ id: users.id })
    )[0]!.id;

  /** A token pair of `clientId` held by `userId`, on `connectionId` when given. */
  const tokenOf = (clientId: string, userId: string, extra: Partial<typeof oauthTokens.$inferInsert> = {}) => ({
    accessTokenHash: sha256(randomBytes(16).toString('hex')),
    refreshTokenHash: sha256(randomBytes(16).toString('hex')),
    clientId,
    userId,
    scope: 'mcp',
    expiresAt: new Date(Date.now() + 60 * 60_000),
    refreshExpiresAt: new Date(Date.now() + 30 * DAY),
    ...extra,
  });

  it('counts the people holding a live token of a client, read off its tokens, and their latest use', async () => {
    const counted = await registerHere('Counted');
    // A second registration with the same name: it shares the connections.
    const twin = await registerHere('Counted');
    const [a, b, c, d, e, f] = [
      await person('count-a'), await person('count-b'), await person('count-c'),
      await person('count-d'), await person('count-e'), await person('count-f'),
    ];
    const used = new Date(Date.now() - 2 * 60 * 60_000);
    const ago = (ms: number) => new Date(Date.now() - ms);
    // Every connection was made by the first registration; d signs in through the twin.
    const conns = await db
      .insert(agentConnections)
      .values([a, b, c, d, e, f].map((userId) => ({ userId, clientId: counted.registration.clientId, clientName: 'Counted', agentKey: 'counted' })))
      .returning({ id: agentConnections.id });
    await db.insert(oauthTokens).values([
      tokenOf(counted.registration.clientId, a, { connectionId: conns[0]!.id, lastUsedAt: used }),
      // Two pairs of one person: one person.
      tokenOf(counted.registration.clientId, a, { connectionId: conns[0]!.id }),
      tokenOf(counted.registration.clientId, b, { connectionId: conns[1]!.id }),
      // Revoked, and past both windows: not one of the people who use it.
      tokenOf(counted.registration.clientId, c, { connectionId: conns[2]!.id, revokedAt: new Date() }),
      tokenOf(counted.registration.clientId, c, { connectionId: conns[2]!.id, expiresAt: ago(1000), refreshExpiresAt: ago(1000) }),
      tokenOf(twin.registration.clientId, d, { connectionId: conns[3]!.id }),
      // Rotated past the reuse grace with its access hour over: its refresh
      // window is still open, but the refresh is refused. Not counted.
      tokenOf(counted.registration.clientId, e, { connectionId: conns[4]!.id, rotatedAt: ago(2 * 60_000), expiresAt: ago(60_000) }),
      // Rotated past the grace, its access token still good for its hour: counted.
      tokenOf(counted.registration.clientId, f, { connectionId: conns[5]!.id, rotatedAt: ago(2 * 60_000) }),
    ]);
    const { registrations } = await list();
    const row = registrations.find((r) => r.clientId === counted.registration.clientId)!;
    // a, b and f.
    expect(row.people).toBe(3);
    expect(row.lastUsedAt).toBe(used.toISOString());
    // The twin counts d, though d's connection was made by the first one.
    expect(registrations.find((r) => r.clientId === twin.registration.clientId)!.people).toBe(1);
  });

  it('a removal ends only the connections no other registration still holds a live token on', async () => {
    const first = await registerHere('Shared name');
    const second = await registerHere('Shared name');
    const [a, b, c] = [await person('shared-a'), await person('shared-b'), await person('shared-c')];
    const conns = await db
      .insert(agentConnections)
      .values([a, b, c].map((userId) => ({ userId, clientId: first.registration.clientId, clientName: 'Shared name', agentKey: 'shared name' })))
      .returning({ id: agentConnections.id });
    const aSecond = 'bevel-mcp_shared-a-second';
    const ago = (ms: number) => new Date(Date.now() - ms);
    await db.insert(oauthTokens).values([
      tokenOf(first.registration.clientId, a, { connectionId: conns[0]!.id }),
      // a also signs in through the second registration, on the same connection.
      { ...tokenOf(second.registration.clientId, a, { connectionId: conns[0]!.id }), accessTokenHash: sha256(aSecond) },
      tokenOf(first.registration.clientId, b, { connectionId: conns[1]!.id }),
      tokenOf(first.registration.clientId, c, { connectionId: conns[2]!.id }),
      // c's token of the second registration was rotated past the reuse grace
      // and its access hour is over: it can do nothing, so it keeps nothing.
      tokenOf(second.registration.clientId, c, { connectionId: conns[2]!.id, rotatedAt: ago(2 * 60_000), expiresAt: ago(60_000) }),
    ]);

    expect((await call('DELETE', `/admin/app-registrations/${first.registration.clientId}`)).status).toBe(200);

    const states = await db.select().from(agentConnections).where(inArray(agentConnections.id, conns.map((c) => c.id)));
    const byId = new Map(states.map((s) => [s.id, s]));
    expect(byId.get(conns[0]!.id)!.revokedAt).toBeNull();
    expect(byId.get(conns[1]!.id)!.revokedBy).toBe('admin');
    expect(byId.get(conns[2]!.id)!.revokedBy).toBe('admin');
    // a still signs in through the second registration.
    await expect(provider.verifyAccessToken(aSecond)).resolves.toBeTruthy();
    expect((await list()).registrations.find((r) => r.clientId === second.registration.clientId)!.people).toBe(1);
  });

  it("registers with Microsoft's redirect when the field is empty, with the given one otherwise, a secret for a year, and refuses a bad address", async () => {
    const copilot = await registerHere('Acme Copilot (EU)');
    expect(copilot.registration.forCopilot).toBe(true);
    aYearOut(copilot.registration.secretExpiresAt);
    const row = await rowOf(copilot.registration.clientId);
    expect(row.redirectUris).toEqual([COPILOT_REDIRECT_URI]);
    expect(row.tokenEndpointAuthMethod).toBe('client_secret_post');
    expect(row.metadata).toMatchObject({
      client_name: 'Acme Copilot (EU)',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'mcp',
    });
    // Kept encrypted, and nowhere in plaintext.
    expect(row.clientSecretEncrypted).not.toContain(copilot.secret);
    expect(JSON.stringify(row.metadata)).not.toContain(copilot.secret);
    // The secret works: the client check passes and the made-up code is the complaint.
    expect(await tokenAnswer(copilot.registration.clientId, copilot.secret)).toBe('invalid_grant');

    const other = await registerHere('Helpdesk assistant', 'https://helpdesk.acme.com/callback');
    expect(other.registration.forCopilot).toBe(false);
    expect((await rowOf(other.registration.clientId)).redirectUris).toEqual(['https://helpdesk.acme.com/callback']);
    expect((await registerHere('Local agent', 'http://localhost:8080/cb')).registration.forCopilot).toBe(false);

    for (const bad of [42, ['https://x.example.com'], 'helpdesk', 'http://helpdesk.acme.com/cb', 'ftp://x.example.com', 'http://localhost/cb', 'https://x.example.com/#frag']) {
      const res = await call('POST', '/admin/app-registrations', { body: { name: 'Bad address', redirectUrl: bad } });
      expect(res.status, String(bad)).toBe(400);
      expect(await res.json()).toEqual({ error: 'Enter a full address that starts with https://', field: 'redirectUrl' });
    }
    for (const name of ['', '   ', 'x'.repeat(201), 42]) {
      const res = await call('POST', '/admin/app-registrations', { body: { name } });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { field: string }).field).toBe('name');
    }
    expect(await db.select().from(oauthClients).where(eq(oauthClients.clientName, 'Bad address'))).toEqual([]);
  });

  it('says so when the deployment has no encryption key, and registers nothing', async () => {
    const res = await call('POST', '/admin/app-registrations', { prefix: '/nokey', body: { name: 'No key here' } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { kind: string }).kind).toBe('no-encryption-key');
    expect(await db.select().from(oauthClients).where(eq(oauthClients.clientName, 'No key here'))).toEqual([]);
  });

  it('extends an expired secret by a year in both places, and the same secret signs in again', async () => {
    const { client_id, client_secret } = await registerByHand('Acme Copilot');
    await expireYesterday(client_id);
    expect(await tokenAnswer(client_id, client_secret)).toBe('invalid_client: Client secret has expired');

    const res = await call('POST', `/admin/app-registrations/${client_id}/extend`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(client_secret);
    const { registration } = JSON.parse(text) as { registration: { secretExpiresAt: string } };
    aYearOut(registration.secretExpiresAt);
    const row = await rowOf(client_id);
    aYearOut(row.clientSecretExpiresAt);
    aYearOut(new Date((row.metadata as { client_secret_expires_at: number }).client_secret_expires_at * 1000));
    // What the SDK enforces is the registration the provider rebuilds.
    const client = await provider.clientsStore.getClient(client_id);
    aYearOut(new Date(client!.client_secret_expires_at! * 1000));
    expect(client!.client_secret).toBe(client_secret);
    expect(await tokenAnswer(client_id, client_secret)).toBe('invalid_grant');
  });

  it('replaces the secret: the old one is refused at once, the new one works and lasts a year', async () => {
    const made = await registerHere('Replaced');
    const res = await call('POST', `/admin/app-registrations/${made.registration.clientId}/secret`);
    expect(res.status).toBe(200);
    const { secret, registration } = (await res.json()) as { secret: string; registration: { secretExpiresAt: string } };
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).not.toBe(made.secret);
    aYearOut(registration.secretExpiresAt);
    aYearOut(new Date(((await rowOf(made.registration.clientId)).metadata as { client_secret_expires_at: number }).client_secret_expires_at * 1000));
    expect(await tokenAnswer(made.registration.clientId, made.secret)).toBe('invalid_client: Invalid client_secret');
    expect(await tokenAnswer(made.registration.clientId, secret)).toBe('invalid_grant');
    // Neither secret is ever answered again.
    const after = await (await call('GET', '/admin/app-registrations')).text();
    expect(after).not.toContain(secret);
    expect(after).not.toContain(made.secret);
  });

  it('removes a client for good: no sign-in, no refresh, its connections ended by an admin, gone from the list', async () => {
    const made = await registerHere('Removed for good');
    const clientId = made.registration.clientId;
    const [person] = await db
      .insert(users)
      .values({ email: 'removed-user@example.com', emailBidx: 'removed-user@example.com', name: 'r' })
      .returning({ id: users.id });
    const [connection] = await db
      .insert(agentConnections)
      .values({ userId: person!.id, clientId, clientName: 'Removed for good', agentKey: 'removed for good' })
      .returning({ id: agentConnections.id });
    const access = 'bevel-mcp_access-removed';
    const refresh = 'bevel-mcp_r_refresh-removed';
    await db.insert(oauthTokens).values([
      {
        accessTokenHash: sha256(access),
        refreshTokenHash: sha256(refresh),
        clientId,
        userId: person!.id,
        connectionId: connection!.id,
        scope: 'mcp',
        expiresAt: new Date(Date.now() + 60 * 60_000),
        refreshExpiresAt: new Date(Date.now() + 30 * DAY),
      },
      // A pair from before connections existed: no connection to end, revoked all the same.
      {
        accessTokenHash: sha256(`${access}-legacy`),
        clientId,
        userId: person!.id,
        scope: 'mcp',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    ]);
    // Both work before, so their refusal after is the removal's doing.
    await expect(provider.verifyAccessToken(access)).resolves.toBeTruthy();
    await expect(provider.verifyAccessToken(`${access}-legacy`)).resolves.toBeTruthy();
    // The client as a token request had it, checked before the removal.
    const asChecked = (await provider.clientsStore.getClient(clientId))!;

    expect((await call('DELETE', `/admin/app-registrations/${clientId}`)).status).toBe(200);

    // A token request that passed the client check before the removal and
    // reaches the mint after it gets nothing: the mint re-reads the client
    // under a lock the removal also takes.
    const code = 'code-after-removal';
    await db.insert(oauthAuthCodes).values({
      codeHash: sha256(code),
      clientId,
      userId: person!.id,
      redirectUri: COPILOT_REDIRECT_URI,
      codeChallenge: 'x',
      scope: 'mcp',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const tokensBefore = (await db.select().from(oauthTokens).where(eq(oauthTokens.clientId, clientId))).length;
    await expect(provider.exchangeAuthorizationCode(asChecked, code)).rejects.toThrow('The client was removed');
    expect((await db.select().from(oauthTokens).where(eq(oauthTokens.clientId, clientId))).length).toBe(tokensBefore);
    // Nor a connection: the lock comes before the connection is found or made.
    const live = await db.select().from(agentConnections).where(eq(agentConnections.userId, person!.id));
    expect(live.filter((c) => c.revokedAt === null)).toEqual([]);

    expect(await tokenAnswer(clientId, made.secret)).toBe('invalid_client: Invalid client_id');
    // Not a client without a secret, authenticating by its ID alone: no client at all.
    expect(await tokenAnswer(clientId)).toBe('invalid_client: Invalid client_id');
    expect(await provider.clientsStore.getClient(clientId)).toBeUndefined();
    expect(
      await tokenAnswer(clientId, made.secret, { grant_type: 'refresh_token', refresh_token: refresh }),
    ).toBe('invalid_client: Invalid client_id');
    await expect(provider.verifyAccessToken(access)).rejects.toThrow();
    await expect(provider.verifyAccessToken(`${access}-legacy`)).rejects.toThrow();
    const [ended] = await db.select().from(agentConnections).where(eq(agentConnections.id, connection!.id));
    expect(ended!.revokedBy).toBe('admin');
    expect(ended!.revokedAt).not.toBeNull();
    // The row stays, so the Audit log keeps the connection's history.
    expect((await rowOf(clientId)).clientSecretEncrypted).toBeNull();
    expect((await list()).registrations.map((r) => r.clientId)).not.toContain(clientId);
    // Gone for every action after.
    for (const [method, path] of [
      ['DELETE', `/admin/app-registrations/${clientId}`],
      ['POST', `/admin/app-registrations/${clientId}/extend`],
      ['POST', `/admin/app-registrations/${clientId}/secret`],
    ] as const) {
      expect((await call(method, path)).status).toBe(404);
    }
  });

  it("logs one line per action with the admin's user id, the action, the client ID and name, and never a secret or an email address", async () => {
    const made = await registerHere('Logged');
    const clientId = made.registration.clientId;
    await call('POST', `/admin/app-registrations/${clientId}/extend`);
    const replaced = (await (await call('POST', `/admin/app-registrations/${clientId}/secret`)).json()) as { secret: string };
    await call('DELETE', `/admin/app-registrations/${clientId}`);
    // Refused and listed: no line.
    await call('GET', '/admin/app-registrations');
    await call('POST', `/admin/app-registrations/${clientId}/extend`, { as: MEMBER });

    const ours = lines.filter((l) => l.fields.module === 'app-registrations');
    expect(ours.map((l) => [l.level, l.fields.action, l.fields.actorUserId, l.fields.clientId, l.fields.name])).toEqual([
      ['info', 'register', USER_IDS[ADMIN], clientId, 'Logged'],
      ['info', 'extend', USER_IDS[ADMIN], clientId, 'Logged'],
      ['info', 'new-secret', USER_IDS[ADMIN], clientId, 'Logged'],
      ['info', 'remove', USER_IDS[ADMIN], clientId, 'Logged'],
    ]);
    // Log lines carry no names or email addresses: the admin is their id.
    expect(JSON.stringify(ours)).not.toContain('@');
    const all = JSON.stringify(lines);
    expect(all).not.toContain(made.secret);
    expect(all).not.toContain(replaced.secret);
  });

  it('records one Audit log entry per successful action, with the admin, the action, the client ID and its name, and never a secret', async () => {
    await db.delete(adminActions);
    const made = await registerHere('Recorded');
    const clientId = made.registration.clientId;
    await expireYesterday(clientId);
    expect((await call('POST', `/admin/app-registrations/${clientId}/extend`)).status).toBe(200);
    const replaced = (await (await call('POST', `/admin/app-registrations/${clientId}/secret`)).json()) as { secret: string };
    expect((await call('DELETE', `/admin/app-registrations/${clientId}`)).status).toBe(200);

    // Read back as the page reads them: newest first, the registration's name
    // kept after it was removed.
    const { actions } = await audit.listAdminActions({ limit: 20 });
    expect(actions.map((a) => [a.actor, a.action, a.target])).toEqual([
      ['Dana Admin', 'app_registration.removed', 'Recorded'],
      ['Dana Admin', 'app_registration.secret_replaced', 'Recorded'],
      ['Dana Admin', 'app_registration.extended', 'Recorded'],
      ['Dana Admin', 'app_registration.registered', 'Recorded'],
    ]);
    const rows = await db.select().from(adminActions);
    expect(rows.every((r) => r.targetId === clientId && r.actorEmail === ADMIN)).toBe(true);
    // No secret in any column, decrypted or as stored.
    const stored = await db.execute(sql`select * from admin_actions`);
    for (const text of [JSON.stringify(rows), JSON.stringify(stored)]) {
      expect(text).not.toContain(made.secret);
      expect(text).not.toContain(replaced.secret);
    }
  });

  it('records nothing for an action that fails or is refused', async () => {
    const { registration } = await registerHere('Failing');
    await call('DELETE', `/admin/app-registrations/${registration.clientId}`);
    await db.delete(adminActions);
    const answers = await Promise.all([
      // Gone: each of the three answers not found.
      call('POST', `/admin/app-registrations/${registration.clientId}/extend`),
      call('POST', `/admin/app-registrations/${registration.clientId}/secret`),
      call('DELETE', `/admin/app-registrations/${registration.clientId}`),
      // A bad name, and a deployment with no key.
      call('POST', '/admin/app-registrations', { body: { name: '' } }),
      call('POST', '/admin/app-registrations', { body: { name: 'No key' }, prefix: '/nokey' }),
      // Not an admin.
      call('POST', '/admin/app-registrations', { as: MEMBER, body: { name: 'Sneaky' } }),
    ]);
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 400, 409, 403]);
    expect(await db.select().from(adminActions)).toEqual([]);
  });
});
