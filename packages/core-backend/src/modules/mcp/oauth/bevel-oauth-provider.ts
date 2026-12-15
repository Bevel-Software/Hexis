import { createHash, randomBytes } from 'node:crypto';
import { logger } from '../../../shared/logging.js';

const log = logger('mcp-oauth');
import { and, count, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { Response } from 'express';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  InvalidGrantError,
  InvalidScopeError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AgentConnectedEvent } from '@bevel-software/platform-shared';
import type { Database } from '../../database/index.js';
import { agentConnections, oauthAuthCodes, oauthClients, oauthTokens, users } from '../../database/index.js';
import type { TokenCrypto } from '../../../shared/token-crypto.js';
import { signAuthRequest, type McpAuthRequestState } from './oauth-state.js';

// Same entropy as connection keys: 32 random bytes, base64url. The prefix
// (`<tenant>-mcp_`) routes the bearer in the MCP auth middleware without
// colliding with connection keys (`<tenant>_`) or internal tokens
// (`<tenant>-int_`).
const TOKEN_BYTES = 32;

/** A transaction's handle, for the statements a refresh must land together. */
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const ACCESS_TTL_MS = 60 * 60_000; // 1 hour
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000; // 30 days, rotated on use
const CODE_TTL_MS = 60_000; // exchanged within seconds of Finish
/**
 * How long a refresh token that was just rotated is honoured once more.
 *
 * Rotation makes a refresh token single-use, and a client that refreshes
 * from two places at once — Claude's hosted apps refresh proactively before
 * expiry AND reactively on a 401, and a scheduled task runs beside the chat
 * that shares its connector — presents the same token twice. The second
 * presentation used to be answered `invalid_grant`, which a client reads as
 * "the credential is dead" and turns into a re-authorization prompt every
 * day or two. Within this window the loser is answered as the winner was,
 * with a fresh pair; past it, reuse is refused, which is what makes a stolen
 * token's later replay fail. Sixty seconds is the window Okta allows at most
 * and Auth0 recommends for exactly this case.
 */
export const REFRESH_REUSE_GRACE_MS = 60_000;
/**
 * How often, at most, one process stamps an agent connection's `last_used_at`.
 * The Audit log shows the instant relatively ("4 minutes ago"), so a minute's
 * staleness is invisible, while a write per request on a chain-heavy session
 * would serialise hundreds of requests a minute on one row.
 */
const CONNECTION_TOUCH_INTERVAL_MS = 60_000;

export interface BevelOAuthProviderDeps {
  db: Database;
  /**
   * Encrypts confidential-client secrets at rest (tokens/codes are hashed).
   * Null when no encryption key is configured — public (PKCE-only) clients,
   * which is what MCP clients register as, work regardless; only registering
   * a CONFIDENTIAL client then fails, with a clear error.
   */
  crypto: TokenCrypto | null;
  /** HMAC secret for the authorize→/connect→finish signed state. */
  stateSecret: string;
  /** SPA base URL — where `authorize` sends the browser (the /connect page). */
  publicFrontendUrl: string;
  /** Access-token plaintext prefix, e.g. `bevel-mcp_`. */
  tokenPrefix: string;
  /**
   * Where the FIRST use of an agent connection is announced to its owner
   * (`agent-connected`, see {@link BevelOAuthProvider.noteConnectionUse}).
   * Optional: without it the stamp is written and nobody is told.
   */
  events?: { emit(event: AgentConnectedEvent): void };
}

/**
 * Our own OAuth 2.1 authorization server for the MCP endpoint, backed by the
 * `oauth_*` tables. Mounted through the MCP SDK's `mcpAuthRouter`, which owns
 * request validation (client lookup, redirect_uri matching, PKCE S256
 * enforcement) and calls into this provider for the actual decisions.
 *
 * The deliberate twist: `authorize` does NOT authenticate the user — the SDK
 * hands it no request, so there is no cookie to read. It packs the validated
 * request into a signed state and sends the browser to the SPA's `/connect`
 * page; the JWT/cookie-authed Finish endpoint (oauth-consent.routes.ts) is
 * where a Bevel user attaches to the flow, via `issueAuthCode`.
 */
export class BevelOAuthProvider implements OAuthServerProvider {
  private readonly store: OAuthRegisteredClientsStore;
  /** When this process last stamped each connection's use — see {@link noteConnectionUse}. */
  private readonly connectionTouchedAt = new Map<string, number>();

  constructor(private readonly deps: BevelOAuthProviderDeps) {
    this.store = {
      getClient: (clientId) => this.getClient(clientId),
      registerClient: (client) => this.registerClient(client),
    };
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return this.store;
  }

  private get refreshPrefix(): string {
    return `${this.deps.tokenPrefix}r_`;
  }

  /**
   * True if a bearer string carries this tenant's MCP OAuth access-token
   * prefix — the routing predicate for the middleware's OAuth branch (a
   * refresh token shares the prefix but fails verification by hash miss).
   */
  looksLikeAccessToken(token: string): boolean {
    return typeof token === 'string' && token.startsWith(this.deps.tokenPrefix);
  }

  private async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    const [row] = await this.deps.db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId))
      .limit(1);
    // A registration an admin removed is no client at all: its secret is gone
    // too, and rebuilt without one it would authenticate by its ID alone.
    if (!row || isRemovedRegistration(row.metadata)) return undefined;
    // `metadata` snapshots the full registration object minus the secret, so
    // rebuilding is a spread; only the secret needs decrypting back in (the
    // SDK's token-endpoint client auth compares it in plaintext).
    return {
      ...(row.metadata as OAuthClientInformationFull),
      client_id: row.clientId,
      client_secret:
        row.clientSecretEncrypted && this.deps.crypto
          ? this.deps.crypto.decrypt(row.clientSecretEncrypted)
          : undefined,
    };
  }

  private async registerClient(
    client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>,
  ): Promise<OAuthClientInformationFull> {
    // Despite the Omit type, the SDK register handler generates client_id /
    // client_id_issued_at before calling us (register.js), so the runtime
    // object is complete.
    const full = client as OAuthClientInformationFull;
    const { client_secret: secret, ...publicMetadata } = full;
    if (secret && !this.deps.crypto) {
      throw new Error(
        'Cannot register a confidential OAuth client: no encryption key configured (set CONNECTOR_CONFIG_ENC_KEY).',
      );
    }
    await this.deps.db.insert(oauthClients).values({
      clientId: full.client_id,
      clientSecretEncrypted: secret && this.deps.crypto ? this.deps.crypto.encrypt(secret) : null,
      // `0` is the RFC 7591 "never expires" sentinel — store as NULL.
      clientSecretExpiresAt: full.client_secret_expires_at
        ? new Date(full.client_secret_expires_at * 1000)
        : null,
      redirectUris: full.redirect_uris ?? [],
      tokenEndpointAuthMethod: full.token_endpoint_auth_method ?? 'none',
      clientName: full.client_name ?? null,
      metadata: publicMetadata,
    });
    return full;
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    // The SDK handler has already validated client, redirect_uri, and PKCE
    // method. No user yet (this is a bare browser navigation) — defer
    // identity to the authed Finish endpoint by carrying the request in a
    // signed state through the /connect page.
    const state = signAuthRequest(this.deps.stateSecret, {
      c: client.client_id,
      r: params.redirectUri,
      cc: params.codeChallenge,
      s: params.state,
      sc: params.scopes?.length ? params.scopes.join(' ') : undefined,
      rs: params.resource?.href,
    });
    const url = new URL('/connect', this.deps.publicFrontendUrl);
    url.searchParams.set('oauth', state);
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.redirect(302, url.toString());
  }

  /**
   * Called by the Finish endpoint once an authenticated user completes the
   * /connect step: bind a one-time code to (user, client, redirect_uri, PKCE
   * challenge) and hand back the client redirect the browser should follow.
   *
   * @param botUserId The "Connect as" choice — the row of a bot the consent
   *   route has already checked the person may act as — or null for Myself.
   *   Carried on the code to the exchange, which records it on the agent
   *   connection.
   */
  async issueAuthCode(
    userId: string,
    st: McpAuthRequestState,
    botUserId: string | null = null,
  ): Promise<{ redirectTo: string }> {
    // A state without a PKCE challenge is a Claude-link request, which the
    // marketplace bridge finishes; it must never reach the SDK's code store.
    if (!st.cc) throw new InvalidGrantError('Authorization request carries no PKCE challenge');
    const code = this.deps.tokenPrefix + randomBytes(TOKEN_BYTES).toString('base64url');
    await this.deps.db.insert(oauthAuthCodes).values({
      codeHash: hashToken(code),
      clientId: st.c,
      userId,
      redirectUri: st.r,
      codeChallenge: st.cc,
      scope: st.sc ?? null,
      resource: st.rs ?? null,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      ...(botUserId ? { botUserId } : {}),
    });
    const redirect = new URL(st.r);
    redirect.searchParams.set('code', code);
    if (st.s) redirect.searchParams.set('state', st.s);
    return { redirectTo: redirect.toString() };
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    const [row] = await this.deps.db
      .select()
      .from(oauthAuthCodes)
      .where(eq(oauthAuthCodes.codeHash, hashToken(authorizationCode)))
      .limit(1);
    if (!row || row.clientId !== client.client_id || row.consumedAt || row.expiresAt <= new Date()) {
      throw new InvalidGrantError('Invalid or expired authorization code');
    }
    return row.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string, // PKCE already verified locally by the SDK token handler
    redirectUri?: string,
    _resource?: URL,
  ): Promise<OAuthTokens> {
    // Atomic consume: two concurrent /token calls with the same code race on
    // this UPDATE and exactly one wins — a select-then-update would let both
    // through. `clientId` is IN the predicate so a mismatched client can't burn
    // (consume) a code that isn't theirs — the update matches nothing and the
    // code stays live for its rightful client.
    const [row] = await this.deps.db
      .update(oauthAuthCodes)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(oauthAuthCodes.codeHash, hashToken(authorizationCode)),
          eq(oauthAuthCodes.clientId, client.client_id),
          isNull(oauthAuthCodes.consumedAt),
          gt(oauthAuthCodes.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!row) {
      throw new InvalidGrantError('Invalid or expired authorization code');
    }
    if (redirectUri && redirectUri !== row.redirectUri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request');
    }
    // A code minted before bots carries its "as an agent" choice as a path:
    // kept on the connection as the legacy choice it is, which a call then
    // resolves to its bot or refuses, never read as Myself.
    return this.mintTokens(row.userId, row.clientId, row.scope, row.resource, undefined, undefined, {
      botUserId: row.botUserId ?? null,
      agentPath: row.botUserId ? null : (row.agentPath ?? null),
    });
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    _resource?: URL,
  ): Promise<OAuthTokens> {
    const now = new Date();
    const hash = hashToken(refreshToken);
    const clientId = client.client_id;
    // The row is READ first and judged whole, and consumed only once every
    // check has passed: a refusal must leave a token the client could still
    // use with a different request (a narrower scope) usable, and nothing
    // may be minted or retired on a token that is expired, revoked, or
    // bound to a revoked agent. Looked up by hash AND client, so a caller
    // presenting a valid refresh token under the WRONG client learns
    // nothing and changes nothing.
    const [seen] = await this.deps.db
      .select()
      .from(oauthTokens)
      .where(and(eq(oauthTokens.refreshTokenHash, hash), eq(oauthTokens.clientId, clientId)))
      .limit(1);
    if (!seen) return this.refuseRefresh('unknown refresh token for this client', 'Invalid or revoked refresh token', { clientId });
    const rotatedAgoMs = seen.rotatedAt ? now.getTime() - seen.rotatedAt.getTime() : null;
    const rotatedAgo = rotatedAgoMs === null ? null : `${Math.round(rotatedAgoMs / 1000)} s ago`;
    if (seen.revokedAt) {
      return this.refuseRefresh(
        rotatedAgo ? `refresh token rotated ${rotatedAgo} and already replayed once, or revoked since` : 'refresh token revoked',
        'Invalid or revoked refresh token',
        seen,
      );
    }
    if (rotatedAgoMs !== null && rotatedAgoMs > REFRESH_REUSE_GRACE_MS) {
      return this.refuseRefresh(
        `refresh token rotated ${rotatedAgo}, past the ${REFRESH_REUSE_GRACE_MS / 1000} s reuse grace`,
        'Invalid or revoked refresh token',
        seen,
      );
    }
    if (seen.refreshExpiresAt && seen.refreshExpiresAt <= now) {
      return this.refuseRefresh('refresh token expired', 'Refresh token expired', seen);
    }
    // Scope may only narrow on refresh (RFC 6749 §6).
    let scope = seen.scope;
    if (scopes?.length) {
      const granted = new Set((seen.scope ?? '').split(' ').filter(Boolean));
      if (!scopes.every((s) => granted.has(s))) {
        // `invalid_scope` to the client (RFC 6749 §5.2), since the token
        // itself is fine — and untouched, so the same token refreshes with
        // the scope it was granted.
        return this.refuseRefresh(
          'requested scope exceeds the originally granted scope',
          'Requested scope exceeds the originally granted scope',
          seen,
          (message) => new InvalidScopeError(message),
        );
      }
      scope = scopes.join(' ');
    }
    // A refresh STAYS on its token's agent connection and is refused once
    // that connection is revoked. The connection is the authority on whether
    // the agent may hold tokens at all: were a refresh to look the connection
    // up afresh, one racing a revoke would find none live, make a new one and
    // mint an unrevoked pair — the revoke undone by a millisecond. A token
    // from before connections existed has none to stay on and is placed
    // under one as a first mint would be.
    if (seen.connectionId && !(await this.isConnectionLive(seen.connectionId))) {
      return this.refuseRefresh('access for this agent was revoked', 'Access for this agent was revoked', seen);
    }

    // Consume, with the state the row was judged in as the predicate, so two
    // refreshes racing on one row have exactly one winner. A fresh token is
    // RETIRED (`rotatedAt`), not revoked: its pair's access token stays good
    // until its own expiry, an hour at most, so a runner still holding it is
    // not cut off mid-task by a refresh another runner made, while a revoke
    // or a sign-out still ends it at once. A token already retired within
    // the reuse grace — the loser of a double refresh, which is what a client
    // refreshing from two places at once produces — is honoured ONCE more,
    // and the replay revokes the row in the same statement that admits it,
    // so a third presentation, or two replays racing, find nothing. That does
    // end the retired pair's access token: the runner that replayed holds the
    // fresh pair from here, and the rotation's winner holds its own.
    //
    // The consume and the mint are ONE transaction: a token is retired or
    // replayed only in the same commit that hands its holder the new pair, so
    // a mint that fails leaves the token exactly as it was — never spent with
    // nothing to show for it, which for a replayed token would be the lockout
    // this whole path exists to prevent. A token from before connections
    // existed is placed under one first, outside the transaction, as a first
    // mint would place it: finding or making a connection is idempotent.
    const connectionId = seen.connectionId ?? (await this.ensureConnection(seen.userId, seen.clientId));
    // The opportunistic prune too runs BEFORE the transaction opens, on the
    // pool: inside it, this request would hold a transaction's client while
    // waiting for a second one, and a burst of refreshes the size of the pool
    // would have every one of them wait out the connect timeout.
    await this.pruneTokenTables(now.getTime());
    const { consumed, tokens, replayed } = await this.deps.db.transaction(async (tx) => {
      // First, before any token row is touched: the same lock order as a
      // removal (client, then tokens), so the two cannot deadlock.
      await this.lockLiveClient(tx, clientId);
      let row = rotatedAgoMs === null ? await this.retireFresh(tx, hash, clientId, now) : undefined;
      let replayed = rotatedAgoMs !== null;
      if (!row) {
        // Either a retired token within the grace, or a fresh one that lost
        // its rotation to a concurrent refresh between the read above and the
        // retire — which makes it the loser of a double refresh, and so
        // replayable now.
        row = await this.replayRetired(tx, hash, clientId, now);
        replayed = true;
      }
      if (!row) {
        return this.refuseRefresh('refresh token rotated or revoked by a concurrent request', 'Invalid or revoked refresh token', seen);
      }
      const tokens = await this.mintTokens(row.userId, row.clientId, scope, row.resource, connectionId, tx);
      return { consumed: row, tokens, replayed };
    });
    if (replayed) {
      log.info(
        `refresh replayed ${Math.round((now.getTime() - consumed.rotatedAt!.getTime()) / 1000)} s after its rotation, within the reuse grace; a fresh pair is minted`,
        { clientId, connectionId, userId: consumed.userId },
      );
    }
    this.noteConnectionUse(connectionId);
    return tokens;
  }

  /** Retire a fresh refresh token: the one statement that wins a rotation. */
  private async retireFresh(tx: Tx, hash: string, clientId: string, now: Date) {
    const [row] = await tx
      .update(oauthTokens)
      .set({ rotatedAt: now })
      .where(
        and(
          eq(oauthTokens.refreshTokenHash, hash),
          eq(oauthTokens.clientId, clientId),
          isNull(oauthTokens.revokedAt),
          isNull(oauthTokens.rotatedAt),
        ),
      )
      .returning();
    return row;
  }

  /** Consume a retired refresh token's one replay: revoked in the statement that admits it, within the grace only. */
  private async replayRetired(tx: Tx, hash: string, clientId: string, now: Date) {
    const since = new Date(now.getTime() - REFRESH_REUSE_GRACE_MS);
    const [row] = await tx
      .update(oauthTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(oauthTokens.refreshTokenHash, hash),
          eq(oauthTokens.clientId, clientId),
          isNull(oauthTokens.revokedAt),
          gt(oauthTokens.rotatedAt, since),
        ),
      )
      .returning();
    return row;
  }

  /**
   * The one place a refresh is refused: logged with its reason, never the
   * token, then the client's error — `invalid_grant` unless the caller says
   * otherwise (a widened scope is `invalid_scope`).
   */
  private refuseRefresh(
    reason: string,
    clientMessage: string,
    row: { clientId: string; connectionId?: string | null; userId?: string },
    error: (message: string) => Error = (message) => new InvalidGrantError(message),
  ): never {
    log.warn(`refresh refused: ${reason}`, {
      clientId: row.clientId,
      connectionId: row.connectionId ?? null,
      userId: row.userId ?? null,
    });
    throw error(clientMessage);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const now = new Date();
    // The agent connection is joined so a token of a REVOKED connection fails
    // here whatever its own row says: revoking an agent marks its tokens too,
    // but the connection is the authority, and a token minted a moment after
    // the revoke (a refresh that raced it) is dead on arrival rather than
    // live until its own expiry. A token from before connections existed
    // (null `connection_id`) has no connection to be revoked and verifies on
    // its own row alone. A switched-off account's tokens fail here too, and
    // come back with it.
    const [row] = await this.deps.db
      .select({
        id: oauthTokens.id,
        clientId: oauthTokens.clientId,
        connectionId: oauthTokens.connectionId,
        agentPath: agentConnections.agentPath,
        botUserId: agentConnections.botUserId,
        scope: oauthTokens.scope,
        resource: oauthTokens.resource,
        expiresAt: oauthTokens.expiresAt,
        userId: users.id,
        userEmail: users.email,
      })
      .from(oauthTokens)
      .innerJoin(users, eq(oauthTokens.userId, users.id))
      .leftJoin(agentConnections, eq(oauthTokens.connectionId, agentConnections.id))
      .where(
        and(
          eq(oauthTokens.accessTokenHash, hashToken(token)),
          isNull(oauthTokens.revokedAt),
          gt(oauthTokens.expiresAt, now),
          or(isNull(oauthTokens.connectionId), isNull(agentConnections.revokedAt)),
          isNull(users.deactivatedAt),
        ),
      )
      .limit(1);
    if (!row) {
      throw new InvalidTokenError('Invalid, expired, or revoked access token');
    }
    // Fire-and-forget like the connection-key path — a stale last_used_at is
    // fine for audit, blocking verification on it is not.
    this.deps.db
      .update(oauthTokens)
      .set({ lastUsedAt: now })
      .where(eq(oauthTokens.id, row.id))
      .then(undefined, (err) => log.warn('touch lastUsedAt failed:', { err }));
    // The agent connection's own "last used" — what the Audit log shows for
    // the agent, across every token it has held. Throttled, never awaited.
    if (row.connectionId) this.noteConnectionUse(row.connectionId);
    return {
      token,
      clientId: row.clientId,
      scopes: (row.scope ?? '').split(' ').filter(Boolean),
      expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
      resource: row.resource ? new URL(row.resource) : undefined,
      extra: {
        userId: row.userId,
        userEmail: row.userEmail,
        // Null on a token minted before connections existed; the auth
        // middleware then binds no agent and the call goes unrecorded.
        connectionId: row.connectionId,
        // The connection's "Connect as" choice, read off the row on every
        // verification, so a re-consent with another choice reaches the
        // agent's very next request. Both null is Myself; `agentPath` is a
        // legacy choice from before bots.
        botUserId: row.botUserId ?? null,
        agentPath: row.agentPath ?? null,
      },
    };
  }

  /**
   * Internal revoke by the bearer itself (no client binding) — used by the MCP
   * proxy to reset an interactive session whose TOOL sign-in died: revoking the
   * pair makes the client's next request 401, its refresh fail, and its
   * re-authorization run — landing the user on /connect to fix the sign-in.
   * No-op for non-OAuth bearers (connection keys, JWTs) and unknown tokens.
   */
  async revokeByAccessToken(token: string): Promise<void> {
    if (!this.looksLikeAccessToken(token)) return;
    await this.deps.db
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(oauthTokens.accessTokenHash, hashToken(token)), isNull(oauthTokens.revokedAt)));
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    // RFC 7009: revoking an unknown/foreign/already-revoked token is a no-op.
    // The token may be either half of a pair — one UPDATE matching either hash.
    const hash = hashToken(request.token);
    const revoked = await this.deps.db
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(oauthTokens.clientId, client.client_id),
          isNull(oauthTokens.revokedAt),
          or(eq(oauthTokens.accessTokenHash, hash), eq(oauthTokens.refreshTokenHash, hash)),
        ),
      )
      .returning({ connectionId: oauthTokens.connectionId });
    // A client revoking its own token is signing out. When that leaves the
    // agent connection with no live token at all, the connection is over
    // too — disconnected by its owner, as the Audit log then says — rather
    // than listed as live forever with nothing behind it. (The proxy's own
    // reset of a broken sign-in goes through `revokeByAccessToken`, not
    // here, and must NOT close the connection: that agent is being sent
    // back to re-authorise into the same one.)
    const connectionId = revoked.find((r) => r.connectionId)?.connectionId;
    if (!connectionId) return;
    // A rotated row is not a live token: its successor is the live one, and
    // counting it would keep a connection open on a refresh token nobody can
    // use any more.
    const [{ live }] = await this.deps.db
      .select({ live: count() })
      .from(oauthTokens)
      .where(
        and(eq(oauthTokens.connectionId, connectionId), isNull(oauthTokens.revokedAt), isNull(oauthTokens.rotatedAt)),
      );
    if (Number(live) > 0) return;
    await this.deps.db
      .update(agentConnections)
      .set({ revokedAt: new Date(), revokedBy: 'owner' })
      .where(and(eq(agentConnections.id, connectionId), isNull(agentConnections.revokedAt)));
  }

  /**
   * @param connectionId The agent connection the pair belongs to, when the
   *   caller already holds one (a refresh: the consumed token's). Absent on a
   *   first mint, which finds or makes the live connection for (user, client).
   * @param tx The refresh's transaction, which already holds the client's
   *   lock (`lockLiveClient`): the insert lands with the statement that
   *   consumed the token it replaces. Absent on a first mint, which opens
   *   its own transaction and takes the lock in it.
   * @param choice The consent's "Connect as" choice, recorded on the
   *   connection the pair is bound to (both null: Myself; `agentPath` only
   *   for a code minted before bots). Only a first mint —
   *   a consent — passes it; a refresh leaves the connection's choice alone.
   *   The prune is then the caller's, before the transaction opens: a
   *   best-effort statement that fails inside a transaction would abort the
   *   mint it is meant to spare, and one on the pool from inside it would
   *   hold this request's client while waiting for another.
   */
  private async mintTokens(
    userId: string,
    clientId: string,
    scope: string | null,
    resource: string | null,
    connectionId?: string,
    tx?: Tx,
    choice?: ConnectionChoiceColumns,
  ): Promise<OAuthTokens> {
    const accessToken = this.deps.tokenPrefix + randomBytes(TOKEN_BYTES).toString('base64url');
    const refreshToken = this.refreshPrefix + randomBytes(TOKEN_BYTES).toString('base64url');
    const now = Date.now();
    const mint = async (sink: Tx) => {
      const boundTo = connectionId ?? (await this.ensureConnection(userId, clientId, choice, sink));
      await sink.insert(oauthTokens).values({
        accessTokenHash: hashToken(accessToken),
        refreshTokenHash: hashToken(refreshToken),
        clientId,
        userId,
        connectionId: boundTo,
        scope,
        resource,
        expiresAt: new Date(now + ACCESS_TTL_MS),
        refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
      });
    };
    if (tx) {
      // A refresh: its transaction took the client's lock as its first
      // statement, and it pruned before the transaction opened.
      await mint(tx);
    } else {
      // A mint of its own (a sign-in) prunes here, then locks the client
      // before it finds or makes the connection: a mint refused for a removed
      // client leaves no connection behind either.
      await this.pruneTokenTables(now);
      await this.deps.db.transaction(async (own) => {
        await this.lockLiveClient(own, clientId);
        await mint(own);
      });
    }
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TTL_MS / 1000),
      refresh_token: refreshToken,
      ...(scope ? { scope } : {}),
    };
  }

  /**
   * Every pair is inserted in a transaction that first takes this share lock
   * on its client's row, and none is inserted for a client an admin removed.
   * A removal updates that row before it revokes the client's tokens, so it
   * either waits for a mint in flight and then revokes the pair it made, or
   * lands first and the mint is refused: no pair outlives the removal.
   */
  private async lockLiveClient(tx: Tx, clientId: string): Promise<void> {
    const [row] = await tx
      .select({ metadata: oauthClients.metadata })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId))
      .for('share');
    if (!row || isRemovedRegistration(row.metadata)) throw new InvalidGrantError('The client was removed');
  }

  /**
   * Opportunistic pruning, piggybacked on every mint (one per sign-in /
   * refresh — no scheduler needed) so the oauth tables stay bounded: a token
   * row whose refresh window has closed can never authenticate again
   * (revoked-but-live rows are kept until then, so revocation stays
   * observable), a rotated row can authenticate for its access token's hour
   * and be replayed for the reuse grace and past both is history only, and
   * an auth code past its 60s TTL can never be exchanged. Best-effort, on the
   * pool and never inside a transaction — a cleanup hiccup must not fail the
   * token issuance itself.
   */
  private async pruneTokenTables(now: number): Promise<void> {
    try {
      const cutoff = new Date(now);
      const rotatedCutoff = new Date(now - ACCESS_TTL_MS - REFRESH_REUSE_GRACE_MS);
      await this.deps.db.delete(oauthTokens).where(
        or(
          lt(oauthTokens.refreshExpiresAt, cutoff),
          and(isNull(oauthTokens.refreshExpiresAt), lt(oauthTokens.expiresAt, cutoff)),
          lt(oauthTokens.rotatedAt, rotatedCutoff),
        ),
      );
      await this.deps.db.delete(oauthAuthCodes).where(lt(oauthAuthCodes.expiresAt, cutoff));
    } catch (err) {
      log.warn('token-table prune failed (non-fatal):', { err });
    }
  }

  /**
   * The live `agent_connections` row for (user, client) — found, or made on
   * the first mint for the pair. A refresh finds the row the sign-in made, so
   * one connection spans every token the agent ever holds; a mint after a
   * revoke finds nothing live and makes a fresh row, which is what keeps the
   * revoked one's history intact.
   *
   * Two concurrent first mints (a client racing its own token exchange) both
   * miss the select; the partial unique index lets exactly one insert land,
   * the other's `ON CONFLICT DO NOTHING` returns no row, and it re-reads the
   * winner's. The client's display name is snapshotted from its registration
   * at that moment.
   */
  /**
   * Whether an agent connection still admits requests: it exists and nobody
   * has revoked it. Asked on every refresh, and by the MCP auth middleware on
   * every request through the local server's exchanged grant — the one path
   * where a token verifies statelessly and would otherwise outlive the
   * revoke. A read, not a write: the use is stamped separately, throttled.
   */
  async isConnectionLive(connectionId: string): Promise<boolean> {
    return (await this.liveConnectionChoice(connectionId)) !== null;
  }

  /**
   * A live agent connection's current "Connect as" choice (both null =
   * Myself), or null when the connection is gone or revoked. Read on
   * every request through the local server's exchanged grant: that token is
   * stateless and outlives a re-consent, so the choice it was minted with is
   * not the one it is served as — the row's is.
   */
  async liveConnectionChoice(connectionId: string): Promise<{ botUserId: string | null; agentPath: string | null } | null> {
    const [row] = await this.deps.db
      .select({ botUserId: agentConnections.botUserId, agentPath: agentConnections.agentPath })
      .from(agentConnections)
      .where(and(eq(agentConnections.id, connectionId), isNull(agentConnections.revokedAt)))
      .limit(1);
    return row ? { botUserId: row.botUserId ?? null, agentPath: row.agentPath ?? null } : null;
  }

  /**
   * Record that an agent connection is in use — its `last_used_at` on the
   * Audit log — at most once a minute per connection per process, and never
   * on the caller's critical path. The stamp is what the page shows; the
   * liveness decision above never depends on it.
   */
  noteConnectionUse(connectionId: string): void {
    const now = Date.now();
    const last = this.connectionTouchedAt.get(connectionId);
    if (last !== undefined && now - last < CONNECTION_TOUCH_INTERVAL_MS) return;
    this.connectionTouchedAt.set(connectionId, now);
    this.stampConnectionUse(connectionId, new Date(now)).catch((err) =>
      log.warn('touch connection lastUsedAt failed:', { err }),
    );
  }

  /**
   * The stamp itself, and the one thing it tells: a connection stamped for
   * the FIRST time is an agent that has just reached the platform — the
   * `initialize` every client sends on connecting — which is what the
   * onboarding waits for, so its owner is told (`agent-connected`) for
   * exactly that stamp and never again.
   *
   * The first stamp is CLAIMED in one statement (`… where last_used_at is
   * null … returning`): of two requests racing it — a parallel
   * `initialize` and `tools/list`, or two replicas — the database hands the
   * row to exactly one, and only that one announces. The loser, and every
   * later use, stamps the ordinary way. Both sit behind the throttle above,
   * so the hot path pays nothing for them.
   */
  private async stampConnectionUse(connectionId: string, at: Date): Promise<void> {
    const [first] = await this.deps.db
      .update(agentConnections)
      .set({ lastUsedAt: at })
      .where(and(eq(agentConnections.id, connectionId), isNull(agentConnections.lastUsedAt)))
      .returning({ userId: agentConnections.userId, client: agentConnections.clientName });
    if (first) {
      this.deps.events?.emit({
        kind: 'agent-connected',
        forUserId: first.userId,
        client: first.client ?? 'Unnamed agent',
        agentKind: 'agent',
        at: at.toISOString(),
      });
      return;
    }
    await this.deps.db.update(agentConnections).set({ lastUsedAt: at }).where(eq(agentConnections.id, connectionId));
  }

  /**
   * The live `agent_connections` row for (user, agent) — found, or made on
   * the first mint for the pair. The AGENT is the registered client's name,
   * folded (see the schema): a client that registers itself afresh on every
   * re-authorisation, as Claude does, lands every registration on the one
   * row rather than a row per client id. A refresh finds the row the sign-in
   * made, so one connection spans every token the agent ever holds; a mint
   * after a revoke finds nothing live and makes a fresh row, which is what
   * keeps the revoked one's history intact.
   *
   * Two concurrent first mints (a client racing its own token exchange) both
   * miss the select; the partial unique index lets exactly one insert land,
   * the other's `ON CONFLICT DO NOTHING` returns no row, and it re-reads the
   * winner's. The client's display name is snapshotted from its registration
   * at that moment.
   *
   * `choice` is a consent's "Connect as" choice: written on the row made,
   * and on the live row found — the person's latest consent is whom the
   * agent connects as, and it replaces the row's earlier choice.
   * `undefined` (a refresh of a token from before connections existed)
   * leaves a found row's choice as it is.
   */
  private async ensureConnection(
    userId: string,
    clientId: string,
    choice?: ConnectionChoiceColumns,
    sink: Tx | Database = this.deps.db,
  ): Promise<string> {
    const [client] = await sink
      .select({ clientName: oauthClients.clientName })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId))
      .limit(1);
    const clientName = client?.clientName ?? null;
    const agentKey = agentKeyFor(clientName, clientId);
    const live = () =>
      sink
        .select({ id: agentConnections.id })
        .from(agentConnections)
        .where(
          and(
            eq(agentConnections.userId, userId),
            eq(agentConnections.agentKey, agentKey),
            isNull(agentConnections.revokedAt),
          ),
        )
        .limit(1);
    const choose = async (id: string): Promise<string> => {
      if (choice !== undefined) {
        await sink
          .update(agentConnections)
          .set({ botUserId: choice.botUserId, agentPath: choice.agentPath })
          .where(eq(agentConnections.id, id));
      }
      return id;
    };
    const [existing] = await live();
    if (existing) return choose(existing.id);
    const [inserted] = await sink
      .insert(agentConnections)
      .values({
        userId,
        clientId,
        clientName,
        agentKey,
        ...(choice?.botUserId ? { botUserId: choice.botUserId } : {}),
        ...(choice?.agentPath ? { agentPath: choice.agentPath } : {}),
      })
      .onConflictDoNothing({
        target: [agentConnections.userId, agentConnections.agentKey],
        where: sql`${agentConnections.revokedAt} is null`,
      })
      .returning({ id: agentConnections.id });
    if (inserted) return inserted.id;
    const [winner] = await live();
    if (!winner) throw new Error('agent connection vanished between insert and re-read');
    return choose(winner.id);
  }
}

/** A connection's "Connect as" columns: a bot's row, or a legacy agent path from before bots; both null is Myself. */
interface ConnectionChoiceColumns {
  botUserId: string | null;
  agentPath: string | null;
}

/**
 * What an agent connection is keyed by: the registered client name, folded
 * (case and surrounding whitespace are not identity), or the client id for
 * a registration that carried no name. The SAME fold the migration applied
 * to the rows that existed before the key did.
 */
export function agentKeyFor(clientName: string | null, clientId: string): string {
  const folded = (clientName ?? '').trim().toLowerCase();
  return folded || clientId;
}

/**
 * The key in a client's `metadata` that marks it removed by an admin (see
 * `app-registrations.service.ts`). The row stays, because its connections'
 * history hangs off it; the client stops existing for sign-in.
 */
export const REMOVED_AT_KEY = 'removed_at';

export function isRemovedRegistration(metadata: unknown): boolean {
  return typeof metadata === 'object' && metadata !== null && REMOVED_AT_KEY in metadata;
}

function hashToken(plaintext: string): string {
  return createHash('sha256').update(plaintext).digest('hex');
}
