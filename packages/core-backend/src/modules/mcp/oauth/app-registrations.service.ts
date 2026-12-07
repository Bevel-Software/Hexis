import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Database } from '../../database/index.js';
import { agentConnections, oauthAuthCodes, oauthClients, oauthTokens } from '../../database/index.js';
import type { TokenCrypto } from '../../../shared/token-crypto.js';
import { REMOVED_AT_KEY } from './bevel-oauth-provider.js';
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
  /** The different people with a live connection made through this client. */
  people: number;
  /** The latest use of one of those connections; null when never used. */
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
   * The client ends for good: no sign-in, no refresh, every live connection
   * ended as by an admin. Its rows stay, so the Audit log keeps their history.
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
      // the loser is told the registration is not there.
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
      await tx
        .update(agentConnections)
        .set({ revokedAt: at, revokedBy: 'admin' })
        .where(and(eq(agentConnections.clientId, clientId), isNull(agentConnections.revokedAt)));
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
    // Who uses each client: the different people with a live connection made
    // through it, and their latest use.
    const usage = db
      .select({
        clientId: agentConnections.clientId,
        people: sql<number>`count(distinct ${agentConnections.userId})::int`.as('people'),
        lastUsedAt: sql<Date | null>`max(${agentConnections.lastUsedAt})`.mapWith(agentConnections.lastUsedAt).as('last_used_at'),
      })
      .from(agentConnections)
      .where(isNull(agentConnections.revokedAt))
      .groupBy(agentConnections.clientId)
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
