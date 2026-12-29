import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { BevelOAuthProvider } from '../oauth/bevel-oauth-provider.js';
import { agentConnections, oauthClients, oauthTokens, users, type Database } from '../../database/index.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';

/**
 * The provider mints its tokens from `randomBytes`. One case below needs a
 * mint to FAIL after the consume, with the database as the one saying no:
 * while `forced` is set, every random draw is this buffer, so the minted
 * access token's hash is one a seeded row already holds and the insert hits
 * the unique index. Null the rest of the time, when the real generator runs.
 */
const { forcedRandom } = vi.hoisted(() => ({ forcedRandom: { bytes: null as Buffer | null } }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomBytes: (size: number) => forcedRandom.bytes ?? actual.randomBytes(size) };
});

/**
 * Refresh-token rotation as the DATABASE ends up holding it — on a real
 * Postgres, through the provider's public surface alone (a sign-in's pair
 * seeded as the token endpoint leaves one, then `exchangeRefreshToken`,
 * `verifyAccessToken` and `revokeToken`), with the clock moved by hand.
 *
 * The fake-database suite beside this pins which statements run and what
 * their predicates say; this one pins what those statements DO to a row over
 * time: a retired pair's access token verifying for the rest of its hour and
 * not after, the one replay a retired refresh token gets, a revoke ending a
 * retired pair at once, and the prune keeping a retired row for exactly as
 * long as it can still authenticate. Skipped without `TEST_DATABASE_URL`, as
 * every `*.pg.test.ts` is; CI provides one.
 */

const PREFIX = 'bevel-mcp_';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const T0 = new Date('2026-10-19T10:00:00Z');
const HOUR = 60 * 60_000;

describe.skipIf(!PG_ADMIN_URL)('refresh-token rotation, on a real Postgres', () => {
  let db: Database;
  let close: () => Promise<void>;
  let provider: BevelOAuthProvider;

  beforeAll(async () => {
    // The fixture's handle holds a personal-data key, as the application's
    // does: the seeded person's email and name are encrypted columns.
    ({ db, close } = await openMigratedScratchDb('hexis_oauth'));
    provider = new BevelOAuthProvider({
      db,
      crypto: null,
      stateSecret: 'test-state-secret',
      publicFrontendUrl: 'https://app.example.com',
      tokenPrefix: PREFIX,
    });
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  beforeEach(() => {
    // Only the clock is faked: the driver's own timers keep running.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Move the clock `n` minutes on. */
  const minutes = (n: number) => vi.setSystemTime(new Date(Date.now() + n * 60_000));

  /**
   * The mint refused by the unique index on `access_token_hash`, and by
   * nothing else: Drizzle's wrapper around the insert, with Postgres's
   * unique-violation code (23505) as the cause.
   */
  async function expectRefusedByUniqueIndex(call: Promise<unknown>): Promise<void> {
    const err = await call.then(
      () => {
        throw new Error('the mint was not refused');
      },
      (e: unknown) => e as Error & { cause?: { code?: string } },
    );
    expect(err.message).toMatch(/Failed query: insert into "oauth_tokens"/);
    expect(err.cause?.code).toBe('23505');
  }

  /** The row a refresh token's hash resolves to, or undefined once pruned. */
  const rowOf = async (refreshToken: string) =>
    (await db.select().from(oauthTokens).where(eq(oauthTokens.refreshTokenHash, sha256(refreshToken))))[0];

  /**
   * A person, a registered client, the agent connection their sign-in made,
   * and the pair that sign-in minted — one of each per case, named by `tag`.
   */
  async function seed(tag: string) {
    const [user] = await db
      .insert(users)
      .values({ email: `${tag}@example.com`, emailBidx: `${tag}@example.com`, name: tag })
      .returning({ id: users.id });
    const clientId = `client-${tag}`;
    await db.insert(oauthClients).values({ clientId, redirectUris: ['https://agent.example.com/callback'] });
    const [connection] = await db
      .insert(agentConnections)
      .values({ userId: user!.id, clientId, clientName: 'Claude', agentKey: 'claude' })
      .returning({ id: agentConnections.id });
    const access = `${PREFIX}a-${tag}`;
    const refresh = `${PREFIX}r_${tag}`;
    await db.insert(oauthTokens).values({
      accessTokenHash: sha256(access),
      refreshTokenHash: sha256(refresh),
      clientId,
      userId: user!.id,
      connectionId: connection!.id,
      scope: 'mcp',
      expiresAt: new Date(Date.now() + HOUR),
      refreshExpiresAt: new Date(Date.now() + 30 * 24 * HOUR),
    });
    const client: OAuthClientInformationFull = {
      client_id: clientId,
      redirect_uris: ['https://agent.example.com/callback'],
      token_endpoint_auth_method: 'none',
    };
    return { client, access, refresh };
  }

  it("a retired pair's access token verifies for the rest of its hour, and not after", async () => {
    const { client, access, refresh } = await seed('hour');
    await expect(provider.verifyAccessToken(access)).resolves.toMatchObject({ clientId: client.client_id });

    const next = await provider.exchangeRefreshToken(client, refresh);
    const retired = await rowOf(refresh);
    expect(retired?.rotatedAt).toBeInstanceOf(Date);
    expect(retired?.revokedAt).toBeNull();
    // Retired, not revoked: the old access token is still served…
    await expect(provider.verifyAccessToken(access)).resolves.toMatchObject({ clientId: client.client_id });
    minutes(59);
    await expect(provider.verifyAccessToken(access)).resolves.toMatchObject({ clientId: client.client_id });
    // …until its own expiry, like any access token.
    minutes(2);
    await expect(provider.verifyAccessToken(access)).rejects.toBeInstanceOf(InvalidTokenError);
    // The pair the rotation minted carries on: its refresh token is good for 30 days.
    await expect(provider.exchangeRefreshToken(client, next.refresh_token!)).resolves.toMatchObject({ token_type: 'Bearer' });
  }, PG_TEST_TIMEOUT);

  it('a retired refresh token is honoured again within the grace, and stays retired, not revoked', async () => {
    const { client, access, refresh } = await seed('replay');
    const winner = await provider.exchangeRefreshToken(client, refresh);
    // The loser of a double refresh, a moment later: a fresh pair of its own.
    const loser = await provider.exchangeRefreshToken(client, refresh);
    expect(loser.refresh_token).not.toBe(winner.refresh_token);
    // A replay is not a revoke: the row stays retired, and its access token keeps its hour.
    const row = await rowOf(refresh);
    expect(row?.rotatedAt).toBeInstanceOf(Date);
    expect(row?.revokedAt).toBeNull();
    await expect(provider.verifyAccessToken(access)).resolves.toMatchObject({ clientId: client.client_id });
    // Both pairs are live and refresh on their own.
    await expect(provider.exchangeRefreshToken(client, winner.refresh_token!)).resolves.toMatchObject({ token_type: 'Bearer' });
    await expect(provider.exchangeRefreshToken(client, loser.refresh_token!)).resolves.toMatchObject({ token_type: 'Bearer' });
  }, PG_TEST_TIMEOUT);

  it('three refreshes of one token at the same instant: three pairs — the row lock serialises them', async () => {
    // What a client refreshing from several places at once actually sends.
    // All three read the token fresh; the row lock serialises their retires,
    // so one wins and the other two find it retired under them, within the
    // grace. Nothing here is mocked: the database's own locking is the
    // mechanism, and this is the one place it is exercised.
    const { client, refresh } = await seed('race');
    const outcomes = await Promise.all([
      provider.exchangeRefreshToken(client, refresh),
      provider.exchangeRefreshToken(client, refresh),
      provider.exchangeRefreshToken(client, refresh),
    ]);
    expect(new Set(outcomes.map((o) => o.refresh_token)).size).toBe(3);
    const row = await rowOf(refresh);
    expect(row?.rotatedAt).toBeInstanceOf(Date);
    expect(row?.revokedAt).toBeNull();
  }, PG_TEST_TIMEOUT);

  it('a client that lost the answers to its refresh comes back with the retired token: honoured, and the unused pairs are revoked', async () => {
    // Two refreshes a second apart, neither pair ever used, and the same
    // token again half an hour later — twice.
    const { client, refresh } = await seed('lost');
    const first = await provider.exchangeRefreshToken(client, refresh);
    const second = await provider.exchangeRefreshToken(client, refresh);
    minutes(30);
    const recovered = await provider.exchangeRefreshToken(client, refresh);
    // The other runner of the same client, a moment later: within the grace the recovery opened.
    const twin = await provider.exchangeRefreshToken(client, refresh);
    expect(twin.refresh_token).not.toBe(recovered.refresh_token);
    // The pairs nobody used are gone: access and refresh.
    await expect(provider.verifyAccessToken(first.access_token)).rejects.toBeInstanceOf(InvalidTokenError);
    await expect(provider.exchangeRefreshToken(client, second.refresh_token!)).rejects.toBeInstanceOf(InvalidGrantError);
    // The recovered pair works.
    await expect(provider.verifyAccessToken(recovered.access_token)).resolves.toMatchObject({ clientId: client.client_id });
    await expect(provider.exchangeRefreshToken(client, recovered.refresh_token!)).resolves.toMatchObject({ token_type: 'Bearer' });
    // And now that it is in use, the old token is spent for good.
    minutes(2);
    await expect(provider.exchangeRefreshToken(client, refresh)).rejects.toBeInstanceOf(InvalidGrantError);
  }, PG_TEST_TIMEOUT);

  it('a client that loses the answer a second time is honoured a second time', async () => {
    const { client, refresh } = await seed('lost-twice');
    await provider.exchangeRefreshToken(client, refresh);
    minutes(30);
    const first = await provider.exchangeRefreshToken(client, refresh);
    minutes(30);
    const second = await provider.exchangeRefreshToken(client, refresh);
    await expect(provider.verifyAccessToken(first.access_token)).rejects.toBeInstanceOf(InvalidTokenError);
    await expect(provider.verifyAccessToken(second.access_token)).resolves.toMatchObject({ clientId: client.client_id });
  }, PG_TEST_TIMEOUT);

  it('two presentations of a retired token at the same instant, past the grace: both get a pair', async () => {
    const { client, refresh } = await seed('lost-twin');
    await provider.exchangeRefreshToken(client, refresh);
    minutes(30);
    const [a, b] = await Promise.all([
      provider.exchangeRefreshToken(client, refresh),
      provider.exchangeRefreshToken(client, refresh),
    ]);
    expect(a.refresh_token).not.toBe(b.refresh_token);
    await expect(provider.verifyAccessToken(a.access_token)).resolves.toMatchObject({ clientId: client.client_id });
    await expect(provider.verifyAccessToken(b.access_token)).resolves.toMatchObject({ clientId: client.client_id });
  }, PG_TEST_TIMEOUT);

  it('a sign-out is not undone by an older token: a revoked pair issued since counts as in use', async () => {
    const { client, refresh } = await seed('signed-out');
    const next = await provider.exchangeRefreshToken(client, refresh);
    // A second live pair keeps the agent connection open through the sign-out.
    await provider.exchangeRefreshToken(client, refresh);
    await provider.revokeToken(client, { token: next.refresh_token! });
    minutes(2);
    await expect(provider.exchangeRefreshToken(client, refresh)).rejects.toBeInstanceOf(InvalidGrantError);
  }, PG_TEST_TIMEOUT);

  it('past the grace, a retired token is refused once a pair issued since is in use — sent, or refreshed', async () => {
    // Sent: the client holds the next pair, so whoever presents the old token is not it.
    // The verify records the pair's first use before it answers, so the send
    // is already on the row here — no wait for an audit write.
    const sent = await seed('stolen-sent');
    const next = await provider.exchangeRefreshToken(sent.client, sent.refresh);
    await provider.verifyAccessToken(next.access_token);
    minutes(2);
    await expect(provider.exchangeRefreshToken(sent.client, sent.refresh)).rejects.toBeInstanceOf(InvalidGrantError);
    // The refusal changes nothing: the pair in use stays live.
    await expect(provider.exchangeRefreshToken(sent.client, next.refresh_token!)).resolves.toMatchObject({ token_type: 'Bearer' });

    // Refreshed: the same, for a client that only ever refreshes.
    const refreshed = await seed('stolen-refreshed');
    const a = await provider.exchangeRefreshToken(refreshed.client, refreshed.refresh);
    const b = await provider.exchangeRefreshToken(refreshed.client, a.refresh_token!);
    minutes(2);
    await expect(provider.exchangeRefreshToken(refreshed.client, refreshed.refresh)).rejects.toBeInstanceOf(InvalidGrantError);
    await expect(provider.verifyAccessToken(b.access_token)).resolves.toMatchObject({ clientId: refreshed.client.client_id });
  }, PG_TEST_TIMEOUT);

  it('a revoked retired token is never honoured again, used pairs or not', async () => {
    const { client, access, refresh } = await seed('revoked-retired');
    await provider.exchangeRefreshToken(client, refresh);
    await provider.revokeByAccessToken(access);
    await expect(provider.exchangeRefreshToken(client, refresh)).rejects.toBeInstanceOf(InvalidGrantError);
    minutes(30);
    await expect(provider.exchangeRefreshToken(client, refresh)).rejects.toBeInstanceOf(InvalidGrantError);
  }, PG_TEST_TIMEOUT);

  it('a replay at exactly the 60 s grace boundary is still within the grace', async () => {
    // One inclusive boundary: a token rotated exactly 60 s ago is admitted,
    // not refused as a concurrent loss.
    const { client, refresh } = await seed('boundary');
    await provider.exchangeRefreshToken(client, refresh); // rotates the row at T0
    vi.setSystemTime(new Date(T0.getTime() + 60_000)); // exactly the grace later
    await expect(provider.exchangeRefreshToken(client, refresh)).resolves.toMatchObject({ token_type: 'Bearer' });
    // The replay is not a revoke, also at the boundary.
    expect((await rowOf(refresh))?.revokedAt).toBeNull();
  }, PG_TEST_TIMEOUT);

  it('a mint that fails after the consume rolls the consume back: the token is exactly as it was, and still refreshes', async () => {
    // The consume and the mint are one transaction, and this is what that
    // buys: the database refuses the insert (the minted access token's hash
    // is one a seeded row already holds), the retire — then, on a second
    // try, the replay — is rolled back with it, and the token that was
    // presented is untouched rather than spent for nothing.
    const { client, refresh } = await seed('rollback');
    const collider = Buffer.alloc(32, 7);
    const { client: other } = await seed('collider');
    await db
      .insert(oauthTokens)
      .values({
        accessTokenHash: sha256(PREFIX + collider.toString('base64url')),
        refreshTokenHash: sha256(`${PREFIX}r_collider-pair`),
        clientId: other.client_id,
        userId: (await db.select({ id: users.id }).from(users).limit(1))[0]!.id,
        scope: 'mcp',
        expiresAt: new Date(Date.now() + HOUR),
      });

    // A fresh token: the retire is rolled back with the failed mint.
    forcedRandom.bytes = collider;
    try {
      await expectRefusedByUniqueIndex(provider.exchangeRefreshToken(client, refresh));
    } finally {
      forcedRandom.bytes = null;
    }
    const untouched = await rowOf(refresh);
    expect(untouched?.rotatedAt).toBeNull();
    expect(untouched?.revokedAt).toBeNull();
    const winner = await provider.exchangeRefreshToken(client, refresh);

    // A retired token within the grace: the replay is rolled back with the failed mint too.
    forcedRandom.bytes = collider;
    try {
      await expectRefusedByUniqueIndex(provider.exchangeRefreshToken(client, refresh));
    } finally {
      forcedRandom.bytes = null;
    }
    const stillRetired = await rowOf(refresh);
    expect(stillRetired?.rotatedAt).toBeInstanceOf(Date);
    expect(stillRetired?.revokedAt).toBeNull();
    // Its one replay is still owed.
    const loser = await provider.exchangeRefreshToken(client, refresh);
    expect(loser.refresh_token).not.toBe(winner.refresh_token);
  }, PG_TEST_TIMEOUT);

  it('a first sign-in whose token insert fails leaves no connection behind, and the next sign-in makes it', async () => {
    // A sign-in finds or makes its connection in the transaction that inserts
    // its pair. The database refuses the insert as in the case above (the
    // minted access token's hash is one a seeded row already holds), and the
    // connection made a statement earlier is rolled back with it.
    const [person] = await db
      .insert(users)
      .values({ email: 'first@example.com', emailBidx: 'first@example.com', name: 'first' })
      .returning({ id: users.id });
    const client: OAuthClientInformationFull = {
      client_id: 'client-first',
      redirect_uris: ['https://agent.example.com/callback'],
      token_endpoint_auth_method: 'none',
    };
    await db.insert(oauthClients).values({ clientId: client.client_id, redirectUris: client.redirect_uris });
    const collider = Buffer.alloc(32, 9);
    const { client: other, refresh: otherRefresh } = await seed('first-collider');
    await db.insert(oauthTokens).values({
      accessTokenHash: sha256(PREFIX + collider.toString('base64url')),
      refreshTokenHash: sha256(`${PREFIX}r_first-collider-pair`),
      clientId: other.client_id,
      userId: (await rowOf(otherRefresh))!.userId,
      scope: 'mcp',
      expiresAt: new Date(Date.now() + HOUR),
    });
    /** A code as the consent step issues one, and its exchange at the token endpoint. */
    const signIn = async () => {
      const { redirectTo } = await provider.issueAuthCode(person!.id, { c: client.client_id, r: client.redirect_uris[0]!, cc: 'challenge', iat: Math.floor(Date.now() / 1000) });
      const code = new URL(redirectTo).searchParams.get('code')!;
      return () => provider.exchangeAuthorizationCode(client, code);
    };
    const connections = () => db.select().from(agentConnections).where(eq(agentConnections.userId, person!.id));

    const failing = await signIn();
    forcedRandom.bytes = collider;
    try {
      await expectRefusedByUniqueIndex(failing());
    } finally {
      forcedRandom.bytes = null;
    }
    expect(await connections()).toEqual([]);
    expect(await db.select().from(oauthTokens).where(eq(oauthTokens.userId, person!.id))).toEqual([]);

    // The same sign-in with nothing in its way makes the one connection.
    await expect((await signIn())()).resolves.toMatchObject({ token_type: 'Bearer' });
    expect(await connections()).toHaveLength(1);
  }, PG_TEST_TIMEOUT);

  it("a revoke ends a retired pair's access token at once, hour or no hour", async () => {
    const { client, access, refresh } = await seed('revoke');
    await provider.exchangeRefreshToken(client, refresh);
    await expect(provider.verifyAccessToken(access)).resolves.toMatchObject({ clientId: client.client_id });
    await provider.revokeToken(client, { token: access, token_type_hint: 'access_token' });
    await expect(provider.verifyAccessToken(access)).rejects.toBeInstanceOf(InvalidTokenError);
    await expect(provider.exchangeRefreshToken(client, refresh)).rejects.toBeInstanceOf(InvalidGrantError);
  }, PG_TEST_TIMEOUT);

  it('the prune keeps a retired row for a day, so a client that lost its refresh can come back, then removes it', async () => {
    const { client, refresh } = await seed('prune');
    const next = await provider.exchangeRefreshToken(client, refresh);
    expect(await rowOf(refresh)).toBeDefined();
    minutes(20 * 60);
    const later = await provider.exchangeRefreshToken(client, next.refresh_token!);
    expect(await rowOf(refresh)).toBeDefined();
    // 25 hours after its rotation, the next mint's prune drops it.
    minutes(5 * 60);
    await provider.exchangeRefreshToken(client, later.refresh_token!);
    expect(await rowOf(refresh)).toBeUndefined();
    // The row retired five hours ago is still there.
    expect(await rowOf(next.refresh_token!)).toBeDefined();
  }, PG_TEST_TIMEOUT);
});
