import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Database } from '../../database/index.js';
import { agentConnections, oauthAuthCodes, oauthClients, oauthTokens } from '../../database/index.js';
import type { TokenCrypto } from '../../../shared/token-crypto.js';
import { REFRESH_REUSE_GRACE_MS, REMOVED_AT_KEY } from './bevel-oauth-provider.js';
import { MCP_SCOPE } from './mcp-auth-router.js';

/** How long a secret made or extended here lasts. `/register` keeps the SDK's own 30 days. */
export const APP_SECRET_LIFETIME_MS = 365 * 24 * 60 * 60_000;

/** The one redirect address Microsoft uses for every Copilot registration: what an empty redirect field means. */
export const COPILOT_REDIRECT_URI = 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect';

/** The longest name a registration may carry. */
export const APP_NAME_MAX = 200;

/** A registered client that signs in with a secret, as the Deployment page lists it. Never carries the secret. */
export interface AppRegistration {
  clientId: string;
  /** The registration's name; null when it carried none. */
  name: string | null;
  createdAt: string;
  /** When the secret stops working; null when no expiry is on record. */
  secretExpiresAt: string | null;
  /** The different people holding a live token of this client. */
  people: number;
  /** The latest use of one of its tokens; null when never used. */
  lastUsedAt: string | null;
  /** Its redirect address is Microsoft's: the values go into Teams Developer Portal. */
  forCopilot: boolean;
}

/** A secret, handed to the admin once, with the registration it belongs to. */
export interface IssuedSecret {
  registration: AppRegistration;
  secret: string;
}

/** The name was missing or too long. */
export class AppNameInvalidError extends Error {
  constructor() {
    super(`Enter a name of at most ${APP_NAME_MAX} characters`);
  }
}

/** The redirect URL is not a full https:// address (or http://localhost with a port). */
export class RedirectUrlInvalidError extends Error {
  constructor() {
    super('Enter a full address that starts with https://');
  }
}

/** The deployment has no encryption key, so it cannot keep a secret. */
export class NoEncryptionKeyError extends Error {
  constructor() {
    super('This deployment cannot keep a secret yet: it has no encryption key.');
  }
}

/** No listed registration has this client ID (never was, has no secret, or was removed). */
export class AppRegistrationNotFoundError extends Error {
  constructor() {
    super('No such app registration');
  }
}

/** What the Deployment page's "App registrations" row asks of the clients that sign in with a secret. */
export interface IAppRegistrationsService {
  /** Every client with a secret that was not removed, newest first. */
  list(): Promise<AppRegistration[]>;
  /** A new client for the authorization-code flow, whose secret lasts a year. */
  register(input: { name: string; redirectUrl?: string | null }): Promise<IssuedSecret>;
  /** The same secret, valid for a year from now. */
  extend(clientId: string): Promise<AppRegistration>;
  /** A new secret for a year; the old one is refused from this moment. */
  replaceSecret(clientId: string): Promise<IssuedSecret>;
  /**
   * The client ends for good: no sign-in, no refresh, every token revoked,
   * and its live connections ended as by an admin (a connection another
   * registration of the same name still holds a live token on stays). Its
   * rows stay, so the Audit log keeps their history.
   * Answers what it removed.
   */
  remove(clientId: string): Promise<AppRegistration>;
}

export interface AppRegistrationsDeps {
  db: Database;
  /** Null when the deployment has no encryption key: listing and removing still work. */
  crypto: TokenCrypto | null;
  /** The provider's own store, so a registration made here is stored as `/register` stores one. */
  clients: OAuthRegisteredClientsStore;
  now?: () => number;
}

/** Listed: has a secret, and was not removed. One predicate for every read and write here. */
const listed = and(
  isNotNull(oauthClients.clientSecretEncrypted),
  sql`not (${oauthClients.metadata} ? ${REMOVED_AT_KEY})`,
)!;

export class AppRegistrationsService implements IAppRegistrationsService {
  private readonly now: () => number;

  constructor(private readonly deps: AppRegistrationsDeps) {
    this.now = deps.now ?? Date.now;
  }

  async list(): Promise<AppRegistration[]> {
    return this.read();
  }

  async register(input: { name: string; redirectUrl?: string | null }): Promise<IssuedSecret> {
    const name = input.name.trim();
    if (!name || name.length > APP_NAME_MAX) throw new AppNameInvalidError();
    const redirect = input.redirectUrl?.trim() ? checkedRedirect(input.redirectUrl.trim()) : COPILOT_REDIRECT_URI;
    if (!this.deps.crypto || !this.deps.clients.registerClient) throw new NoEncryptionKeyError();
    const secret = newSecret();
    const issuedAt = Math.floor(this.now() / 1000);
    // The registration the SDK's `/register` handler would build for such a
    // client, but with a year: stored through the provider's own store, so
    // both ways in leave the same row.
    const client: OAuthClientInformationFull = {
      client_id: randomUUID(),
      client_id_issued_at: issuedAt,
      client_secret: secret,
      client_secret_expires_at: this.expirySeconds(),
      client_name: name,
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'client_secret_post',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: MCP_SCOPE,
    };
    await this.deps.clients.registerClient(client);
    return { registration: await this.one(client.client_id), secret };
  }

  async extend(clientId: string): Promise<AppRegistration> {
    const updated = await this.deps.db
      .update(oauthClients)
      .set(this.expiryColumns())
      .where(and(eq(oauthClients.clientId, clientId), listed))
      .returning({ clientId: oauthClients.clientId });
    if (updated.length === 0) throw new AppRegistrationNotFoundError();
    return this.one(clientId);
  }

  async replaceSecret(clientId: string): Promise<IssuedSecret> {
    if (!this.deps.crypto) throw new NoEncryptionKeyError();
    const secret = newSecret();
    // One statement: the old secret is refused from the moment it lands, and
    // the new one never exists with the old expiry.
    const updated = await this.deps.db
      .update(oauthClients)
      .set({ clientSecretEncrypted: this.deps.crypto.encrypt(secret), ...this.expiryColumns() })
      .where(and(eq(oauthClients.clientId, clientId), listed))
      .returning({ clientId: oauthClients.clientId });
    if (updated.length === 0) throw new AppRegistrationNotFoundError();
    return { registration: await this.one(clientId), secret };
  }

  async remove(clientId: string): Promise<AppRegistration> {
    const before = await this.one(clientId);
    const at = new Date(this.now());
    await this.deps.db.transaction(async (tx) => {
      // The secret goes and the mark is set in one statement, under the same
      // predicate the list reads: two removes racing end with one winner, and
      // the loser is told the registration is not there. It is also the row
      // lock a token mint shares (`lockLiveClient`), taken before the tokens
      // below: a mint in flight lands first and its pair is revoked here, or
      // waits and is refused.
      const removed = await tx
        .update(oauthClients)
        .set({
          clientSecretEncrypted: null,
          metadata: sql`${oauthClients.metadata} || jsonb_build_object(${REMOVED_AT_KEY}::text, ${at.toISOString()}::text)`,
        })
        .where(and(eq(oauthClients.clientId, clientId), listed))
        .returning({ clientId: oauthClients.clientId });
      if (removed.length === 0) throw new AppRegistrationNotFoundError();
      // A code already handed out cannot be exchanged by a client that no
      // longer exists, but it is spent anyway rather than left to expire.
      await tx
        .update(oauthAuthCodes)
        .set({ consumedAt: at })
        .where(and(eq(oauthAuthCodes.clientId, clientId), isNull(oauthAuthCodes.consumedAt)));
      // Every token of the client, with a connection or without one: the next
      // call answers 401 and a refresh is refused.
      await tx
        .update(oauthTokens)
        .set({ revokedAt: at })
        .where(and(eq(oauthTokens.clientId, clientId), isNull(oauthTokens.revokedAt)));
      // Its connections: the ones it made or holds a token on. A connection is
      // keyed by the agent's name, so every registration with that name shares
      // it; one still holding a live token of another registration stays, as
      // its people sign in through that one.
      const itsConnections = tx
        .select({ id: oauthTokens.connectionId })
        .from(oauthTokens)
        .where(eq(oauthTokens.clientId, clientId));
      const stillLive = tx
        .select({ one: sql`1` })
        .from(oauthTokens)
        .where(and(eq(oauthTokens.connectionId, agentConnections.id), liveToken(at)));
      await tx
        .update(agentConnections)
        .set({ revokedAt: at, revokedBy: 'admin' })
        .where(
          and(
            isNull(agentConnections.revokedAt),
            or(eq(agentConnections.clientId, clientId), inArray(agentConnections.id, itsConnections)),
            notExists(stillLive),
          ),
        );
    });
    return before;
  }

  /** The listed registration with this ID, or the not-found error. */
  private async one(clientId: string): Promise<AppRegistration> {
    const [found] = await this.read(clientId);
    if (!found) throw new AppRegistrationNotFoundError();
    return found;
  }

  private async read(clientId?: string): Promise<AppRegistration[]> {
    const { db } = this.deps;
    // Who uses each client, read off its own tokens: a connection is shared
    // by every registration with the same name, so only a token says which
    // registration a person signs in with. People: the different holders of
    // a live token. Last used: the latest use of any of its tokens.
    const usage = db
      .select({
        clientId: oauthTokens.clientId,
        people: sql<number>`(count(distinct ${oauthTokens.userId}) filter (where ${liveToken(new Date(this.now()))}))::int`.as('people'),
        lastUsedAt: sql<Date | null>`max(${oauthTokens.lastUsedAt})`.mapWith(oauthTokens.lastUsedAt).as('last_used_at'),
      })
      .from(oauthTokens)
      .groupBy(oauthTokens.clientId)
      .as('usage');
    const rows = await db
      .select({
        clientId: oauthClients.clientId,
        name: oauthClients.clientName,
        createdAt: oauthClients.createdAt,
        secretExpiresAt: oauthClients.clientSecretExpiresAt,
        redirectUris: oauthClients.redirectUris,
        people: usage.people,
        lastUsedAt: usage.lastUsedAt,
      })
      .from(oauthClients)
      .leftJoin(usage, eq(usage.clientId, oauthClients.clientId))
      .where(clientId === undefined ? listed : and(listed, eq(oauthClients.clientId, clientId)))
      .orderBy(desc(oauthClients.createdAt), oauthClients.clientId);
    return rows.map((r) => ({
      clientId: r.clientId,
      name: r.name?.trim() ? r.name : null,
      createdAt: r.createdAt.toISOString(),
      secretExpiresAt: r.secretExpiresAt ? r.secretExpiresAt.toISOString() : null,
      people: r.people ?? 0,
      lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
      forCopilot: (r.redirectUris ?? []).includes(COPILOT_REDIRECT_URI),
    }));
  }

  private expirySeconds(): number {
    return Math.floor((this.now() + APP_SECRET_LIFETIME_MS) / 1000);
  }

  /**
   * The expiry, in BOTH places it is kept: the column the page reads, and the
   * registration in `metadata` that the provider rebuilds the client from,
   * which is the one the SDK's client check enforces. Written together so
   * they cannot drift.
   */
  private expiryColumns() {
    const seconds = this.expirySeconds();
    return {
      clientSecretExpiresAt: new Date(seconds * 1000),
      metadata: sql`jsonb_set(${oauthClients.metadata}, '{client_secret_expires_at}', to_jsonb(${seconds}::bigint))`,
    };
  }
}

/**
 * A token not revoked that can still do something at `at`: its access token
 * authenticates, or its refresh token is accepted. A rotated refresh token is
 * accepted within the 60 s reuse grace, and past it while nothing issued to
 * its client since the rotation is in use, as `exchangeRefreshToken` rules;
 * the grace boundary is inclusive, as there.
 */
function liveToken(at: Date) {
  return and(
    isNull(oauthTokens.revokedAt),
    or(
      gt(oauthTokens.expiresAt, at),
      and(
        gt(oauthTokens.refreshExpiresAt, at),
        or(isNull(oauthTokens.rotatedAt), gte(oauthTokens.rotatedAt, new Date(at.getTime() - REFRESH_REUSE_GRACE_MS))),
      ),
    ),
  )!;
}

/** 32 random bytes, hex: the secret the SDK's `/register` makes. */
function newSecret(): string {
  return randomBytes(32).toString('hex');
}

/** A full https:// address, or http://localhost with a port; the URL parser decides, as the authorize step's does. */
function checkedRedirect(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RedirectUrlInvalidError();
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.port !== '';
  if ((url.protocol !== 'https:' && !loopback) || !url.hostname || url.hash || url.username || url.password) {
    throw new RedirectUrlInvalidError();
  }
  // Kept as typed: the authorize step compares the redirect address as a string.
  return value;
}
