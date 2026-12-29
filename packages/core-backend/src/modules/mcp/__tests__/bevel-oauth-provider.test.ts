import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { InvalidGrantError, InvalidScopeError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BevelOAuthProvider, REFRESH_REUSE_GRACE_MS, agentKeyFor } from '../oauth/bevel-oauth-provider.js';
import { signAuthRequest, verifyAuthRequest } from '../oauth/oauth-state.js';
import type { Database } from '../../database/index.js';
import { agentConnections, oauthTokens } from '../../database/index.js';

const STATE_SECRET = 'test-state-secret';
const PREFIX = 'bevel-mcp_';
const FRONTEND = 'https://app.example.com';

/** Same fake drizzle chain as external-api-key.service.test.ts: every
 * chainable method returns the chain, the chain is thenable, and each
 * db.insert/select/update pops the next queued result. What the provider
 * WRITES and WHERE it writes it are captured too — `set`, `values`, the
 * `update` target, every `where` predicate (rendered to SQL by
 * {@link render}) and every row-lock mode passed to `.for` — so a test can
 * pin the row a statement lands on and how it is locked, not merely that a
 * statement ran. */
/** A row a statement was given, by column: each column as the service wrote it, read by the assertions as that. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a column holds whatever the service wrote; the assertions pass it on as the type they expect.
type Row = Record<string, any>;

function makeFakeDb(queue: unknown[]) {
  const captured: {
    values: Row[];
    set: Row[];
    where: SQL[];
    updateTargets: unknown[];
    onConflict: Row[];
    lockModes: unknown[];
  } = { values: [], set: [], where: [], updateTargets: [], onConflict: [], lockModes: [] };

  function nextChain() {
    const result = queue.shift();
    const chain: Record<string, unknown> = {};
    const passthrough = (recorder?: (args: unknown[]) => void) =>
      vi.fn((...args: unknown[]) => {
        recorder?.(args);
        return chain;
      });
    chain.values = passthrough((a) => captured.values.push(a[0] as Row));
    chain.set = passthrough((a) => captured.set.push(a[0] as Row));
    chain.where = passthrough((a) => captured.where.push(a[0] as SQL));
    chain.limit = passthrough();
    chain.for = passthrough((a) => captured.lockModes.push(a[0]));
    chain.innerJoin = passthrough();
    chain.leftJoin = passthrough();
    chain.from = passthrough();
    chain.returning = passthrough();
    chain.onConflictDoNothing = passthrough((a) => captured.onConflict.push(a[0] as Row));
    chain.then = (onF?: (value: unknown) => unknown, onR?: (reason: unknown) => unknown) => Promise.resolve(result).then(onF, onR);
    return chain;
  }

  const db = {
    insert: vi.fn(() => nextChain()),
    select: vi.fn(() => nextChain()),
    update: vi.fn((table: unknown) => {
      captured.updateTargets.push(table);
      return nextChain();
    }),
    // The mint-time prune of expired token rows; nothing here queues for it.
    delete: vi.fn(() => nextChain()),
  } as unknown as Database;
  // A transaction is the same fake, so the queue is consumed in statement
  // order whether or not a statement ran inside one; what ran inside one is
  // pinned by the call count.
  (db as unknown as { transaction: unknown }).transaction = vi.fn(async (fn: (tx: Database) => Promise<unknown>) => fn(db));

  return { db, captured };
}

/** A captured predicate as the SQL it would send, with its parameters. */
function render(fragment: SQL): { sql: string; params: unknown[] } {
  const q = new PgDialect().sqlToQuery(fragment);
  return { sql: q.sql, params: q.params };
}

function providerDeps(db: Database) {
  return {
    db,
    crypto: null,
    stateSecret: STATE_SECRET,
    publicFrontendUrl: FRONTEND,
    tokenPrefix: PREFIX,
  };
}

function makeProvider(queue: unknown[] = []) {
  const { db, captured } = makeFakeDb(queue);
  const provider = new BevelOAuthProvider(providerDeps(db));
  return { provider, captured, db };
}

const CLIENT: OAuthClientInformationFull = {
  client_id: 'client-1',
  redirect_uris: ['https://agent.example.com/callback'],
  token_endpoint_auth_method: 'none',
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

describe('oauth-state', () => {
  it('round-trips a signed authorization request', () => {
    const token = signAuthRequest(STATE_SECRET, {
      c: 'client-1',
      r: 'https://agent.example.com/callback',
      cc: 'challenge',
      s: 'client-state',
      sc: 'mcp',
    });
    const parsed = verifyAuthRequest(STATE_SECRET, token);
    expect(parsed).toMatchObject({ c: 'client-1', cc: 'challenge', s: 'client-state' });
  });

  it('rejects a tampered or wrong-secret state', () => {
    const token = signAuthRequest(STATE_SECRET, { c: 'c', r: 'https://x', cc: 'ch' });
    expect(verifyAuthRequest('other-secret', token)).toBeNull();
    expect(verifyAuthRequest(STATE_SECRET, `${token}x`)).toBeNull();
    expect(verifyAuthRequest(STATE_SECRET, 'garbage')).toBeNull();
  });

  it('rejects an expired state', () => {
    vi.useFakeTimers();
    try {
      const token = signAuthRequest(STATE_SECRET, { c: 'c', r: 'https://x', cc: 'ch' });
      vi.advanceTimersByTime(31 * 60_000); // past the 30-min max age
      expect(verifyAuthRequest(STATE_SECRET, token)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('BevelOAuthProvider', () => {
  it('routes bearers by prefix (access tokens yes, connection keys / JWTs no)', () => {
    const { provider } = makeProvider();
    expect(provider.looksLikeAccessToken('bevel-mcp_abc')).toBe(true);
    expect(provider.looksLikeAccessToken('bevel_abc')).toBe(false);
    expect(provider.looksLikeAccessToken('eyJhbGciOiJIUzI1NiJ9.x.y')).toBe(false);
  });

  it('authorize signs the request into state and redirects to /connect', async () => {
    const { provider } = makeProvider();
    const redirect = vi.fn();
    const res = { redirect } as unknown as Response;

    await provider.authorize(
      CLIENT,
      {
        codeChallenge: 'the-challenge',
        redirectUri: 'https://agent.example.com/callback',
        state: 'client-state',
        scopes: ['mcp'],
      },
      res,
    );

    expect(redirect).toHaveBeenCalledWith(302, expect.stringContaining(`${FRONTEND}/connect?oauth=`));
    const url = new URL(redirect.mock.calls[0][1]);
    const st = verifyAuthRequest(STATE_SECRET, url.searchParams.get('oauth') ?? '');
    // The state must pin exactly what the SDK validated — the Finish endpoint
    // binds the auth code to these values.
    expect(st).toMatchObject({
      c: 'client-1',
      r: 'https://agent.example.com/callback',
      cc: 'the-challenge',
      s: 'client-state',
      sc: 'mcp',
    });
  });

  it('issueAuthCode stores the code hashed and returns the client redirect with code + state', async () => {
    const { provider, captured } = makeProvider([undefined /* insert */]);
    const st = { c: 'client-1', r: 'https://agent.example.com/callback', cc: 'ch', s: 'cs', iat: Date.now() };

    const { redirectTo } = await provider.issueAuthCode('user-1', st);

    const url = new URL(redirectTo);
    const code = url.searchParams.get('code')!;
    expect(code.startsWith(PREFIX)).toBe(true);
    expect(url.searchParams.get('state')).toBe('cs');
    expect(url.origin + url.pathname).toBe('https://agent.example.com/callback');
    // Hashed at rest, bound to the user + request.
    expect(captured.values[0]).toMatchObject({
      codeHash: sha256(code),
      clientId: 'client-1',
      userId: 'user-1',
      codeChallenge: 'ch',
    });
  });

  it('challengeForAuthorizationCode returns the stored challenge and rejects foreign/consumed/expired codes', async () => {
    const future = new Date(Date.now() + 60_000);
    const row = (over: object) => ({
      codeHash: 'h', clientId: 'client-1', userId: 'u', redirectUri: 'r',
      codeChallenge: 'the-challenge', consumedAt: null, expiresAt: future, ...over,
    });

    await expect(
      makeProvider([[row({})]]).provider.challengeForAuthorizationCode(CLIENT, 'code'),
    ).resolves.toBe('the-challenge');
    await expect(
      makeProvider([[]]).provider.challengeForAuthorizationCode(CLIENT, 'unknown'),
    ).rejects.toBeInstanceOf(InvalidGrantError);
    await expect(
      makeProvider([[row({ clientId: 'other' })]]).provider.challengeForAuthorizationCode(CLIENT, 'code'),
    ).rejects.toBeInstanceOf(InvalidGrantError);
    await expect(
      makeProvider([[row({ consumedAt: new Date() })]]).provider.challengeForAuthorizationCode(CLIENT, 'code'),
    ).rejects.toBeInstanceOf(InvalidGrantError);
    await expect(
      makeProvider([[row({ expiresAt: new Date(Date.now() - 1000) })]]).provider.challengeForAuthorizationCode(CLIENT, 'code'),
    ).rejects.toBeInstanceOf(InvalidGrantError);
  });

  it('exchangeAuthorizationCode consumes the code and mints a hashed token pair', async () => {
    const consumed = {
      clientId: 'client-1', userId: 'user-1', redirectUri: 'https://agent.example.com/callback',
      scope: 'mcp', resource: null,
    };
    const { provider, captured } = makeProvider([
      [consumed] /* update.returning */,
      undefined /* prune: expired tokens */,
      undefined /* prune: expired codes */,
      [{ metadata: {} }] /* the client's row, locked for the mint, in its transaction: not removed */,
      [{ clientName: 'Claude' }] /* the client's registration */,
      [] /* no live agent connection yet for (user, "claude") */,
      [{ id: 'conn-1' }] /* connection insert.returning */,
      undefined /* token insert */,
    ]);

    const tokens = await provider.exchangeAuthorizationCode(
      CLIENT, 'the-code', undefined, 'https://agent.example.com/callback',
    );

    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.access_token.startsWith(PREFIX)).toBe(true);
    expect(tokens.refresh_token!.startsWith(`${PREFIX}r_`)).toBe(true);
    expect(tokens.expires_in).toBe(3600);
    expect(tokens.scope).toBe('mcp');
    // A first mint for (user, agent) makes the durable agent connection,
    // keyed by the client's folded name and snapshotting the name shown…
    expect(captured.values[0]).toEqual({ userId: 'user-1', clientId: 'client-1', clientName: 'Claude', agentKey: 'claude' });
    // …looked up by that key, so a later registration of "Claude" by this
    // person lands on the same row instead of making a sixth one.
    // (where[0] consumed the code, [1]/[2] are the prunes, [3] locked the client, [4] read it.)
    // The one row lock is a SHARE lock: mints never wait on each other, only on a removal.
    expect(captured.lockModes).toEqual(['share']);
    expect(render(captured.where[5])).toMatchObject({ params: ['user-1', 'claude'] });
    expect(render(captured.where[5]).sql).toMatch(/"agent_connections"."agent_key" = \$2/);
    // …and the token row stores hashes of exactly what was returned, bound to it.
    expect(captured.values[1]).toMatchObject({
      accessTokenHash: sha256(tokens.access_token),
      refreshTokenHash: sha256(tokens.refresh_token!),
      clientId: 'client-1',
      userId: 'user-1',
      connectionId: 'conn-1',
    });
  });

  it('a mint that loses the race for the first connection re-reads the winner instead of failing', async () => {
    const consumed = { clientId: 'client-1', userId: 'user-1', redirectUri: 'https://agent.example.com/callback', scope: null, resource: null };
    const { provider, captured } = makeProvider([
      [consumed],
      undefined, undefined, /* prunes */
      [{ metadata: {} }] /* the client's lock */,
      [{ clientName: 'Claude' }],
      [] /* no live connection at first look */,
      [] /* insert: ON CONFLICT DO NOTHING returned no row */,
      [{ id: 'conn-winner' }] /* the re-read finds the other mint's row */,
      undefined /* token insert */,
    ]);
    await provider.exchangeAuthorizationCode(CLIENT, 'the-code', undefined, 'https://agent.example.com/callback');
    expect(captured.values[1]).toMatchObject({ connectionId: 'conn-winner' });
    // The insert really did stand down on the conflict — on the live-agent
    // index, not any other — rather than the fake merely answering "no row".
    expect(captured.onConflict).toHaveLength(1);
    expect(captured.onConflict[0].target).toEqual([agentConnections.userId, agentConnections.agentKey]);
    expect(render(captured.onConflict[0].where).sql).toMatch(/"revoked_at" is null/);
  });

  it('mints nothing for a client removed between its check and the mint: the lock is read first, in the transaction', async () => {
    const oldRow = {
      clientId: 'client-1', userId: 'user-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
      refreshExpiresAt: new Date(Date.now() + 60_000),
    };
    const { provider, captured } = makeProvider([
      [oldRow],
      [{ id: 'conn-1' }],
      undefined, undefined, /* prunes */
      [{ metadata: { removed_at: '2026-12-07T12:00:00.000Z' } }] /* the client's lock: removed */,
    ]);
    await expect(provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).rejects.toThrow('The client was removed');
    // Refused before the token was retired, and no pair inserted.
    expect(captured.set).toEqual([]);
    expect(captured.values).toEqual([]);
  });

  it('keys a connection by the folded client name, so re-registrations of one agent share a row; a nameless client keys by its id', () => {
    expect(agentKeyFor('Claude', 'c-1')).toBe('claude');
    expect(agentKeyFor('  Claude Code ', 'c-2')).toBe('claude code');
    expect(agentKeyFor(null, 'c-3')).toBe('c-3');
    expect(agentKeyFor('   ', 'c-4')).toBe('c-4');
  });

  it('exchangeAuthorizationCode rejects a spent/unknown code and a redirect_uri mismatch', async () => {
    await expect(
      makeProvider([[]]).provider.exchangeAuthorizationCode(CLIENT, 'spent'),
    ).rejects.toBeInstanceOf(InvalidGrantError);

    const consumed = { clientId: 'client-1', userId: 'u', redirectUri: 'https://agent.example.com/callback', scope: null, resource: null };
    await expect(
      makeProvider([[consumed]]).provider.exchangeAuthorizationCode(CLIENT, 'code', undefined, 'https://evil.example.com/cb'),
    ).rejects.toBeInstanceOf(InvalidGrantError);
  });

  it('exchangeRefreshToken rotates (retires the old row, mints a new pair) and only narrows scope', async () => {
    const oldRow = {
      clientId: 'client-1', userId: 'user-1', connectionId: 'conn-1', scope: 'mcp extra', resource: null,
      refreshExpiresAt: new Date(Date.now() + 60_000),
    };
    const { provider, captured, db } = makeProvider([
      [oldRow] /* the row behind the hash, for this client */,
      [{ id: 'conn-1' }] /* the token's connection, still live */,
      undefined, undefined, /* prunes — on the pool, before the transaction */
      [{ metadata: {} }] /* the client's row, locked first in the transaction: not removed */,
      [oldRow] /* retire.returning — inside the transaction with the mint */,
      undefined /* token insert */,
      [] /* the (throttled) use stamp's first-use claim, after the commit: stamped before */,
      undefined /* the ordinary use stamp */,
    ]);
    const tokens = await provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old', ['mcp']);
    // The consume and the mint landed in one transaction.
    expect((db as unknown as { transaction: ReturnType<typeof vi.fn> }).transaction).toHaveBeenCalledTimes(1);
    expect(tokens.scope).toBe('mcp');
    // Read by hash AND client first, judged, and only then consumed.
    expect(render(captured.where[0]).sql).toMatch(/"oauth_tokens"."refresh_token_hash" = .* and "oauth_tokens"."client_id" = /);
    // The old row is RETIRED, not revoked: its access token keeps working for
    // its own hour, so a runner still holding it is not cut off by a refresh
    // another runner made. Only a fresh row is retired — one already rotated
    // or revoked is the replay path's business.
    expect(Object.keys(captured.set[0])).toEqual(['rotatedAt']);
    // (where[4] locked the client first, in the transaction, with a share lock.)
    expect(render(captured.where[4])).toMatchObject({ params: ['client-1'] });
    expect(captured.lockModes).toEqual(['share']);
    expect(render(captured.where[5]).sql).toMatch(/"oauth_tokens"."revoked_at" is null and "oauth_tokens"."rotated_at" is null/);
    // A refresh STAYS on its token's connection: one connection spans every
    // token the agent holds, nothing is looked up by (user, agent) and no
    // second row is inserted for it.
    expect(captured.values).toHaveLength(1);
    expect(captured.values[0]).toMatchObject({ connectionId: 'conn-1' });
    // The liveness check is a read of THAT connection, live rows only…
    // (three reads: the token, its connection, and the client's lock)
    expect(vi.mocked(db.select)).toHaveBeenCalledTimes(3);
    expect(render(captured.where[1])).toMatchObject({ params: ['conn-1'] });
    expect(render(captured.where[1]).sql).toMatch(/"agent_connections"."revoked_at" is null/);
    // …and the use is stamped separately, off the refresh's own path: the
    // first-use claim, then (stamped before) the ordinary stamp.
    await new Promise((r) => setTimeout(r, 0));
    expect(captured.updateTargets).toEqual([oauthTokens, agentConnections, agentConnections]);
    expect(Object.keys(captured.set[1])).toEqual(['lastUsedAt']);
    // The refresh's prune — on the pool, before the transaction opened —
    // keeps a retired row for a day (the client that lost the answer to its
    // refresh can come back with it until then) and removes it after: the
    // third term of the delete, cut off a day ago.
    const prune = captured.where.map(render).find((w) => /"oauth_tokens"."rotated_at" < /.test(w.sql));
    expect(prune, 'the refresh prunes retired rows').toBeDefined();
    // Third statement: after the read and the liveness check, before the retire.
    expect(render(captured.where[2]).sql).toMatch(/"oauth_tokens"."rotated_at" < /);
    // The dialect renders a Date parameter as its ISO string.
    const rotatedCutoff = new Date(prune!.params.at(-1) as string | Date);
    expect(Date.now() - rotatedCutoff.getTime()).toBeGreaterThanOrEqual(24 * 60 * 60_000);
    expect(Date.now() - rotatedCutoff.getTime()).toBeLessThan(24 * 60 * 60_000 + 5_000);

    // Widening is refused — invalid_scope to the client, in the log like
    // every other refusal, and BEFORE anything is consumed: the same token
    // still refreshes with the scope it was granted.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const widening = makeProvider([[oldRow]]);
      await expect(
        widening.provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old', ['mcp', 'admin']),
      ).rejects.toBeInstanceOf(InvalidScopeError);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/refresh refused: requested scope exceeds the originally granted scope/), expect.anything());
      expect(widening.captured.updateTargets).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('exchangeRefreshToken honours the loser of a rotation race: read fresh, retired under it, replayed', async () => {
    // Two refreshes of one fresh token at the same instant. Both read it
    // fresh; one retire lands, the other matches nothing — and is then the
    // loser of a double refresh, replayable within the grace like any other.
    const oldRow = {
      clientId: 'client-1', userId: 'user-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
      refreshExpiresAt: new Date(Date.now() + 60_000), revokedAt: null, rotatedAt: null,
    };
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { provider, captured } = makeProvider([
      [oldRow] /* read fresh */,
      [{ id: 'conn-1' }] /* its connection, live */,
      undefined, undefined, /* prunes — before the transaction */
      [{ metadata: {} }] /* the client's row, locked first in the transaction: not removed */,
      [] /* the retire matches nothing: rotated under this request */,
      [{ ...oldRow, rotatedAt: new Date() }] /* the replay admits it */,
      undefined /* token insert */,
      [] /* first-use claim, after the commit */,
      undefined /* the ordinary use stamp */,
    ]);
    try {
      const tokens = await provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old');
      expect(tokens.refresh_token).toMatch(/^bevel-mcp_r_/);
      expect(captured.values).toHaveLength(1);
      expect(Object.keys(captured.set[0])).toEqual(['rotatedAt']);
      // The replay locks the row and leaves it as it is: never a revoke.
      expect(Object.keys(captured.set[1])).toEqual(['rotatedAt']);
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/refresh replayed 0 s after its rotation/), expect.anything());
    } finally {
      info.mockRestore();
    }
  });

  it('a retired pair\'s access token verifies until its own expiry, and dies with a revoke like any other', async () => {
    // Rotation sets `rotated_at` and leaves `revoked_at` null, and the
    // verification predicate asks about `revoked_at` and `expires_at` only:
    // so a runner still holding the old pair is served for the rest of its
    // hour. The same predicate is what a revoke, a sign-out or a connection
    // revoke then falsify, since all of those set `revoked_at` (or the
    // connection's), none of which this change touched.
    const row = {
      id: 't-1', clientId: 'client-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
      expiresAt: new Date(Date.now() + 30 * 60_000), userId: 'user-1', userEmail: 'u@x.io',
    };
    const { provider, captured } = makeProvider([[row], undefined /* touch */, [] /* claim lost */, undefined /* stamp */]);
    const info = await provider.verifyAccessToken('bevel-mcp_live');
    expect(info.clientId).toBe('client-1');
    const verify = render(captured.where[0]).sql;
    expect(verify).toMatch(/"oauth_tokens"."revoked_at" is null/);
    expect(verify).toMatch(/"oauth_tokens"."expires_at" > /);
    expect(verify).toMatch(/"agent_connections"."revoked_at" is null/);
    expect(verify).not.toMatch(/rotated_at/);
  });

  /** A row the rotation did not match, as the replay path then reads it. */
  const rotatedRow = (ago: number) => ({
    clientId: 'client-1', userId: 'user-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
    refreshExpiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    rotatedAt: new Date(Date.now() - ago),
  });

  it('exchangeRefreshToken honours a refresh token rotated within the reuse grace — the loser of a double refresh gets a pair too', async () => {
    // Claude's hosted apps refresh proactively and reactively, and a
    // scheduled task refreshes beside the chat that shares its connector:
    // the same token arrives twice. The second arrival, 10 s after the first
    // rotated it, is answered with a fresh pair on the same connection rather
    // than the invalid_grant a client reads as "re-authorize".
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { provider, captured } = makeProvider([
      [rotatedRow(10_000)] /* the row behind the hash: retired 10 s ago */,
      [{ id: 'conn-1' }] /* its connection, live */,
      undefined, undefined, /* prunes — before the transaction */
      [{ metadata: {} }] /* the client's row, locked first in the transaction: not removed */,
      [rotatedRow(10_000)] /* the replay admits it — inside the transaction with the mint */,
      undefined /* token insert */,
      [] /* first-use claim, after the commit */,
      undefined /* the ordinary use stamp */,
    ]);
    try {
      const tokens = await provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old');
      expect(tokens.refresh_token).toMatch(/^bevel-mcp_r_/);
      expect(captured.values).toHaveLength(1);
      expect(captured.values[0]).toMatchObject({ connectionId: 'conn-1', userId: 'user-1' });
      // The replay admits the retired row by hash AND client, unrevoked,
      // rotated within the grace, so another client's token is never
      // honoured. It locks the row and leaves it as it is: a replay is never
      // a revoke, which only a revoke may write.
      expect(Object.keys(captured.set[0])).toEqual(['rotatedAt']);
      expect(captured.set.flatMap((s) => Object.keys(s))).not.toContain('revokedAt');
      expect(render(captured.where[5]).sql).toMatch(
        /"oauth_tokens"."refresh_token_hash" = .* and "oauth_tokens"."client_id" = .* and "oauth_tokens"."revoked_at" is null and "oauth_tokens"."rotated_at" >= /,
      );
      // Said once the pair is minted, not before the checks that could still refuse.
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/refresh replayed 10 s after its rotation, within the reuse grace; a fresh pair is minted/), expect.anything());
    } finally {
      info.mockRestore();
    }
  });

  it('exchangeRefreshToken honours a retired token past the grace while nothing issued since is in use: the client lost the answer', async () => {
    // A refresh is answered, the client never stores the pair, and the
    // same token comes back half an hour later. Nothing issued since was
    // sent or refreshed, so nobody else holds a later pair: the token is
    // retired again from now, the unused pairs are revoked, a pair is minted.
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const retired = { ...rotatedRow(30 * 60_000), id: 't-old' };
    const { provider, captured } = makeProvider([
      [retired] /* the row behind the hash: retired 30 minutes ago */,
      [] /* nothing issued since is in use */,
      [{ id: 'conn-1' }] /* its connection, live */,
      undefined, undefined, /* prunes — before the transaction */
      [{ metadata: {} }] /* the client's row, locked first in the transaction: not removed */,
      [retired] /* retired again, on the rotation it was judged at */,
      [
        { lastUsedAt: null, rotatedAt: null, revokedAt: null },
        { lastUsedAt: null, rotatedAt: null, revokedAt: null },
      ] /* the two pairs issued since, locked: still none in use */,
      [{ id: 't-lost-1' }, { id: 't-lost-2' }] /* the unused pairs, revoked */,
      undefined /* token insert */,
      [] /* first-use claim, after the commit */,
      undefined /* the ordinary use stamp */,
    ]);
    try {
      const tokens = await provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old');
      expect(tokens.refresh_token).toMatch(/^bevel-mcp_r_/);
      expect(captured.values).toHaveLength(1);
      expect(captured.values[0]).toMatchObject({ connectionId: 'conn-1', userId: 'user-1' });
      expect(Object.keys(captured.set[0])).toEqual(['rotatedAt']);
      expect(Object.keys(captured.set[1])).toEqual(['revokedAt']);
      // Only pairs of this client and person, issued since, never sent and never refreshed.
      const revoke = captured.where.map(render).find((w) => /"oauth_tokens"."last_used_at" is null and "oauth_tokens"."rotated_at" is null/.test(w.sql));
      expect(revoke?.sql).toMatch(/"oauth_tokens"."client_id" = .* and "oauth_tokens"."user_id" = .* and "oauth_tokens"."id" <> .* and "oauth_tokens"."created_at" >= /);
      // The second look locks EVERY pair issued since, used or not, before the
      // revoke: a first-use stamp on one of them then lands before the look
      // (and is seen) or waits for this commit. It cannot slip in between.
      expect(captured.lockModes).toContain('update');
      const locked = captured.where.map(render).find((w) => /"oauth_tokens"."created_at" >= /.test(w.sql) && !/is null|is not null/.test(w.sql));
      expect(locked?.sql).toMatch(/"oauth_tokens"."client_id" = .* and "oauth_tokens"."user_id" = .* and "oauth_tokens"."id" <> /);
      expect(info).toHaveBeenCalledWith(
        expect.stringMatching(/refresh honoured 1800 s after its rotation: nothing issued since was used, so it is taken as a client that lost the answer; 2 unused pair\(s\) revoked/),
        expect.anything(),
      );
    } finally {
      info.mockRestore();
    }
  });

  it('exchangeRefreshToken refuses a recovery when a pair issued since comes into use during the request, and revokes nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const retired = { ...rotatedRow(30 * 60_000), id: 't-old' };
    const { provider, captured } = makeProvider([
      [retired] /* the row behind the hash */,
      [] /* nothing in use at the first look */,
      [{ id: 'conn-1' }] /* its connection, live */,
      undefined, undefined, /* prunes */
      [{ metadata: {} }] /* the client's lock */,
      [retired] /* retired again */,
      [{ lastUsedAt: null, rotatedAt: null, revokedAt: null }, { lastUsedAt: null, rotatedAt: new Date(), revokedAt: null }] /* the pairs issued since, locked: one was refreshed meanwhile */,
    ]);
    try {
      await expect(provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).rejects.toBeInstanceOf(InvalidGrantError);
      expect(captured.values).toHaveLength(0);
      expect(captured.set.flatMap((s) => Object.keys(s))).not.toContain('revokedAt');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/came into use during this request/), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  it("verifyAccessToken records a pair's first use before it answers: recovery reads that stamp", async () => {
    // The refresh recovery asks `last_used_at` whether the client still holds
    // a newer pair. The first use decides that, so it is recorded before the
    // verify returns; with the stamp still unwritten, a recovery could read
    // "nothing issued since was used" while the client was mid-request.
    const row = {
      id: 'tok-row-1', clientId: 'client-1', connectionId: null, scope: 'mcp', resource: null,
      expiresAt: new Date(Date.now() + 60_000), userId: 'user-1', userEmail: 'u@x.io', lastUsedAt: null,
    };
    let release: (() => void) | undefined;
    const stamp = new Promise<void>((r) => (release = r));
    const { provider, captured } = makeProvider([[row], stamp /* the first-use stamp, held until released */]);
    const pending = provider.verifyAccessToken('bevel-mcp_live');
    let answered = false;
    pending.then(
      () => (answered = true),
      () => (answered = true),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(answered).toBe(false); // the verify waits for the first-use stamp
    release!();
    await expect(pending).resolves.toMatchObject({ clientId: 'client-1' });
    expect(captured.set[0]).toEqual({ lastUsedAt: expect.any(Date) });
    // The write is conditional on the row still being unstamped, so of two
    // concurrent first uses one lands and the other is a no-op.
    expect(render(captured.where[1]).sql).toMatch(/"oauth_tokens"."last_used_at" is null/);
  });

  it("a failed first-use stamp does not fail the verify: it is logged, and the verify answers", async () => {
    // Recovery reads a missing stamp as "possibly unused", the same risk a
    // failed write always carried: a failed stamp must not fail the request.
    const row = {
      id: 'tok-row-1', clientId: 'client-1', connectionId: null, scope: 'mcp', resource: null,
      expiresAt: new Date(Date.now() + 60_000), userId: 'user-1', userEmail: 'u@x.io', lastUsedAt: null,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { provider } = makeProvider([[row], Promise.reject(new Error('db down')) /* the first-use stamp fails */]);
      await expect(provider.verifyAccessToken('bevel-mcp_live')).resolves.toMatchObject({ clientId: 'client-1' });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/touch lastUsedAt failed/), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  it("a verify of an already-used pair does not wait for its freshness stamp", async () => {
    // Only the first use decides anything; later stamps are audit freshness
    // and stay off the critical path.
    const row = {
      id: 'tok-row-1', clientId: 'client-1', connectionId: null, scope: 'mcp', resource: null,
      expiresAt: new Date(Date.now() + 60_000), userId: 'user-1', userEmail: 'u@x.io', lastUsedAt: new Date(),
    };
    let release: (() => void) | undefined;
    const stamp = new Promise<void>((r) => (release = r));
    const { provider } = makeProvider([[row], stamp /* the freshness stamp, held until released */]);
    const pending = provider.verifyAccessToken('bevel-mcp_live');
    let answered = false;
    pending.then(
      () => (answered = true),
      () => (answered = true),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(answered).toBe(true); // the freshness stamp is fire-and-forget
    release!();
    await expect(pending).resolves.toMatchObject({ clientId: 'client-1' });
  });

  it('exchangeRefreshToken admits a replay at exactly the grace boundary', async () => {
    // One inclusive boundary: a token rotated exactly REFRESH_REUSE_GRACE_MS
    // ago is still within the grace, on the read and in the replay statement.
    vi.useFakeTimers({ toFake: ['Date'] });
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      vi.setSystemTime(new Date('2026-10-19T10:01:00Z'));
      const boundary = {
        clientId: 'client-1', userId: 'user-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
        refreshExpiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        rotatedAt: new Date(Date.now() - REFRESH_REUSE_GRACE_MS),
      };
      const { provider, captured } = makeProvider([
        [boundary] /* the row behind the hash: rotated exactly 60 s ago */,
        [{ id: 'conn-1' }] /* its connection, live */,
        undefined, undefined, /* prunes — before the transaction */
        [{ metadata: {} }] /* the client's row, locked first in the transaction: not removed */,
        [boundary] /* the replay admits it at the boundary */,
        undefined /* token insert */,
        [] /* first-use claim, after the commit */,
        undefined /* the ordinary use stamp */,
      ]);
      await expect(provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).resolves.toMatchObject({ token_type: 'Bearer' });
      // The fake does not evaluate predicates, so the boundary itself is
      // pinned on the replay statement's rendered SQL: a row rotated exactly
      // 60 s ago is admitted (`>=`), not refused as a concurrent loss (`>`).
      expect(render(captured.where[5]).sql).toMatch(/"oauth_tokens"."rotated_at" >= /);
      // The replay locks the row and leaves it as it is: never a revoke.
      expect(Object.keys(captured.set[0])).toEqual(['rotatedAt']);
      expect(captured.set.flatMap((s) => Object.keys(s))).not.toContain('revokedAt');
    } finally {
      info.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([
    ['unknown to this client', [[]], /refresh refused: unknown refresh token for this client/],
    ['revoked', [[{ ...rotatedRow(10_000), rotatedAt: null, revokedAt: new Date() }]], /refresh refused: refresh token revoked/],
    ['rotated past the grace while a pair issued since is in use', [[rotatedRow(120_000)], [{ id: 'successor' }] /* a later pair was sent or refreshed */], /refresh refused: refresh token rotated 120 s ago, past the 60 s reuse grace, and a pair issued since is in use/],
    ['rotated and revoked since', [[{ ...rotatedRow(10_000), revokedAt: new Date() }]], /refresh refused: refresh token rotated 10 s ago and revoked since/],
    [
      'rotated and replayed by concurrent requests between the read and the consume',
      [[{ ...rotatedRow(0), rotatedAt: null }], [{ id: 'conn-1' }], undefined, undefined, /* prunes */ [{ metadata: {} }] /* the client's lock */, [] /* retire misses */, [] /* replay misses too */],
      /refresh refused: refresh token rotated or revoked by a concurrent request/,
    ],
  ])('exchangeRefreshToken refuses a refresh token that is %s, mints nothing, and says why in the log', async (_what, queue, said) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { provider, captured } = makeProvider([...queue]);
      await expect(provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).rejects.toBeInstanceOf(InvalidGrantError);
      expect(captured.values).toHaveLength(0);
      // The reason is in the log, never the token.
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(said), expect.anything());
      expect(JSON.stringify(warn.mock.calls)).not.toContain('bevel-mcp_r_old');
    } finally {
      warn.mockRestore();
    }
  });

  it('exchangeRefreshToken logs the two refusals that come after a token was accepted: expired, and its agent revoked', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const expired = { ...rotatedRow(0), rotatedAt: null, refreshExpiresAt: new Date(Date.now() - 1_000) };
      await expect(makeProvider([[expired]]).provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).rejects.toBeInstanceOf(InvalidGrantError);
      expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/refresh refused: refresh token expired/), expect.anything());

      const live = { ...rotatedRow(0), rotatedAt: null };
      await expect(makeProvider([[live], [] /* its connection: revoked or gone */]).provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).rejects.toBeInstanceOf(InvalidGrantError);
      expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/refresh refused: access for this agent was revoked/), expect.anything());
      expect(JSON.stringify(warn.mock.calls)).not.toContain('bevel-mcp_r_old');
    } finally {
      warn.mockRestore();
    }
  });

  it('exchangeRefreshToken refuses a token whose agent connection was revoked, minting nothing', async () => {
    // The race a revoke cannot otherwise win: the refresh consumed its old
    // token a moment before the revoke landed. Looking the connection up
    // afresh would find none live and make a new one; staying on the token's
    // own connection finds it revoked and stops.
    const oldRow = {
      clientId: 'client-1', userId: 'user-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
      refreshExpiresAt: new Date(Date.now() + 60_000),
    };
    const { provider, captured } = makeProvider([[oldRow], [] /* connection revoked or gone */]);
    await expect(provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old')).rejects.toBeInstanceOf(InvalidGrantError);
    expect(captured.values).toHaveLength(0);
    expect(captured.onConflict).toHaveLength(0);
  });

  it('exchangeRefreshToken places a token from before connections existed under one, as a first mint would', async () => {
    const oldRow = {
      clientId: 'client-1', userId: 'user-1', connectionId: null, scope: 'mcp', resource: null,
      refreshExpiresAt: new Date(Date.now() + 60_000),
    };
    const { provider, captured } = makeProvider([
      [oldRow] /* the row behind the hash: no connection to check */,
      // Placed under a connection BEFORE the transaction, as a first mint would place it.
      [{ clientName: 'Claude' }],
      [] /* no live connection */,
      [{ id: 'conn-new' }] /* connection insert.returning */,
      undefined, undefined, /* prunes — before the transaction */
      [{ metadata: {} }] /* the client's row, locked first in the transaction: not removed */,
      [oldRow] /* retire.returning */,
      undefined /* token insert */,
    ]);
    await provider.exchangeRefreshToken(CLIENT, 'bevel-mcp_r_old');
    expect(captured.values[0]).toEqual({ userId: 'user-1', clientId: 'client-1', clientName: 'Claude', agentKey: 'claude' });
    expect(captured.values[1]).toMatchObject({ connectionId: 'conn-new' });
  });

  it('verifyAccessToken resolves a live token to AuthInfo carrying the Bevel user', async () => {
    const row = {
      id: 'tok-row-1', clientId: 'client-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
      expiresAt: new Date(Date.now() + 60_000), userId: 'user-1', userEmail: 'alice@example.com', lastUsedAt: null,
    };
    const { provider, captured } = makeProvider([
      [row] /* select: a pair never used, so its first use is awaited below */,
      undefined /* the awaited first-use stamp */,
      [] /* the connection's first-use claim: stamped before */,
      undefined /* connection lastUsedAt touch */,
      [{ ...row, lastUsedAt: new Date() }] /* a second verify a moment later: already used */,
      undefined /* its token touch — and NO second connection touch */,
    ]);

    const info = await provider.verifyAccessToken('bevel-mcp_live');

    expect(info.clientId).toBe('client-1');
    expect(info.scopes).toEqual(['mcp']);
    // The agent connection rides along, for the auth middleware to bind.
    expect(info.extra).toMatchObject({ userId: 'user-1', userEmail: 'alice@example.com', connectionId: 'conn-1' });
    // The lookup admits a token only while its connection is unrevoked — or
    // has none to be revoked (a token from before connections existed).
    const lookup = render(captured.where[0]).sql;
    expect(lookup).toMatch(/"oauth_tokens"."connection_id" is null or "agent_connections"."revoked_at" is null/);
    // Both "last used" marks are touched: the token's row, and THIS token's
    // agent connection.
    await new Promise((r) => setTimeout(r, 0));
    // The connection's stamp is two statements: the first-use claim (its
    // id, and never stamped), then — stamped before — the ordinary stamp.
    expect(captured.updateTargets).toEqual([oauthTokens, agentConnections, agentConnections]);
    expect(captured.set.map((s) => Object.keys(s))).toEqual([['lastUsedAt'], ['lastUsedAt'], ['lastUsedAt']]);
    expect(render(captured.where[1])).toMatchObject({ params: ['tok-row-1'] });
    expect(render(captured.where[2])).toMatchObject({ params: ['conn-1'] });
    expect(render(captured.where[2]).sql).toMatch(/"agent_connections"."id" = \$1 and "agent_connections"."last_used_at" is null/);
    expect(render(captured.where[3])).toMatchObject({ params: ['conn-1'] });
    expect(render(captured.where[3]).sql).toMatch(/"agent_connections"."id" = \$1/);
    // The connection's stamp is throttled: a verify a moment later touches
    // the token row again but not the connection — a minute has not passed.
    await provider.verifyAccessToken('bevel-mcp_live');
    await new Promise((r) => setTimeout(r, 0));
    expect(captured.updateTargets).toEqual([oauthTokens, agentConnections, agentConnections, oauthTokens]);
  });

  /**
   * The FIRST stamp of a connection is the agent arriving — what the
   * onboarding waits for — so the owner is told, once: the claim that took
   * the row from never-used to now is the one that announces, and it is
   * the only statement that run makes. A connection stamped before loses
   * the claim, is stamped the ordinary way, and nobody is told.
   */
  it('announces an agent connection to its owner on its first use, and never again', async () => {
    const row = {
      id: 'tok-row-1', clientId: 'client-1', connectionId: 'conn-1', scope: 'mcp', resource: null,
      expiresAt: new Date(Date.now() + 60_000), userId: 'user-1', userEmail: 'alice@example.com',
    };
    const events = { emit: vi.fn() };
    const fresh = makeProvider([
      [row],
      undefined /* token touch */,
      [{ userId: 'user-1', client: 'Claude' }] /* the claim: this request took the first stamp */,
    ]);
    const freshProvider = new BevelOAuthProvider({ ...providerDeps(fresh.db), events });
    await freshProvider.verifyAccessToken('bevel-mcp_live');
    await new Promise((r) => setTimeout(r, 0));
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith({
      kind: 'agent-connected',
      forUserId: 'user-1',
      client: 'Claude',
      agentKind: 'agent',
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    // The claim WAS the stamp: no second write for the winner.
    expect(fresh.captured.updateTargets).toEqual([oauthTokens, agentConnections]);

    const used = makeProvider([
      [row],
      undefined,
      [] /* the claim lost: stamped before (or by a racing request) */,
      undefined /* the ordinary stamp */,
    ]);
    const usedEvents = { emit: vi.fn() };
    await new BevelOAuthProvider({ ...providerDeps(used.db), events: usedEvents }).verifyAccessToken('bevel-mcp_live');
    await new Promise((r) => setTimeout(r, 0));
    expect(usedEvents.emit).not.toHaveBeenCalled();
    expect(used.captured.updateTargets).toEqual([oauthTokens, agentConnections, agentConnections]);
  });

  it('revokeToken (RFC 7009) ends the agent connection once no live token remains on it, as the owner\'s doing', async () => {
    const { provider, captured } = makeProvider([
      [{ connectionId: 'conn-1' }] /* the revoked pair's row */,
      [{ live: 0 }] /* nothing else live on the connection */,
      undefined /* connection close */,
    ]);
    await provider.revokeToken(CLIENT, { token: 'bevel-mcp_r_old', token_type_hint: 'refresh_token' });
    expect(captured.updateTargets).toEqual([oauthTokens, agentConnections]);
    // "Live" excludes a retired row: its successor is the live token, and a
    // sign-out must not keep the connection open on a refresh token nobody
    // can use any more.
    expect(render(captured.where[1]).sql).toMatch(/"oauth_tokens"."revoked_at" is null and "oauth_tokens"."rotated_at" is null/);
    expect(captured.set[1]).toMatchObject({ revokedBy: 'owner' });
    expect(captured.set[1].revokedAt).toBeInstanceOf(Date);
    expect(render(captured.where[2])).toMatchObject({ params: ['conn-1'] });
    expect(render(captured.where[2]).sql).toMatch(/"agent_connections"."revoked_at" is null/);

    // Another live pair on the connection (the agent signed in twice): the
    // connection stays.
    const busy = makeProvider([[{ connectionId: 'conn-1' }], [{ live: 1 }]]);
    await busy.provider.revokeToken(CLIENT, { token: 'bevel-mcp_r_other' });
    expect(busy.captured.updateTargets).toEqual([oauthTokens]);

    // An unknown or foreign token revokes nothing and touches no connection.
    const unknown = makeProvider([[]]);
    await unknown.provider.revokeToken(CLIENT, { token: 'bevel-mcp_r_gone' });
    expect(unknown.captured.updateTargets).toEqual([oauthTokens]);
  });

  it('verifyAccessToken throws InvalidTokenError for unknown/revoked/expired tokens', async () => {
    // The WHERE already filters revoked/expired, so any miss surfaces the same way.
    await expect(
      makeProvider([[]]).provider.verifyAccessToken('bevel-mcp_dead'),
    ).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it('revokeByAccessToken revokes our own bearers and no-ops on foreign shapes', async () => {
    const { provider, db } = makeProvider([undefined /* revoke update */]);
    await provider.revokeByAccessToken('bevel-mcp_live');
    expect(vi.mocked(db.update)).toHaveBeenCalledTimes(1);

    const foreign = makeProvider([]);
    await foreign.provider.revokeByAccessToken('bevel_connectionkey'); // connection key
    await foreign.provider.revokeByAccessToken('eyJhbGciOiJIUzI1NiJ9.x.y'); // JWT
    expect(vi.mocked(foreign.db.update)).not.toHaveBeenCalled();
  });

  it('registerClient refuses a confidential client when no encryption key is configured', async () => {
    const { provider } = makeProvider();
    await expect(
      provider.clientsStore.registerClient!({
        ...CLIENT,
        token_endpoint_auth_method: 'client_secret_post',
        client_secret: 'shhh',
      } as never),
    ).rejects.toThrow(/encryption key/i);
  });

  it('registerClient stores a public client and never persists a plaintext secret in metadata', async () => {
    const { provider, captured } = makeProvider([undefined /* insert */]);
    const returned = await provider.clientsStore.registerClient!({ ...CLIENT } as never);
    expect(returned).toMatchObject({ client_id: 'client-1' });
    expect(captured.values[0].clientSecretEncrypted).toBeNull();
    expect(JSON.stringify(captured.values[0].metadata)).not.toContain('client_secret');
  });
});
