import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('tools');
import type { IExternalApiKeyService } from './external-api-key.interface.js';
import type { AuthService } from '../auth/index.js';
import { ACCOUNT_DEACTIVATED_MESSAGE, AuthBackendError } from '../auth/index.js';
import type { InternalTokenService } from './internal-token.service.js';
import type { ConnectionChoice, IBots, Principal } from '../bots/index.js';
import { resolveConnectionIdentity, type ConnectionScope } from '../agent-scope/index.js';
import {
  INVALID_CONNECTION_KEY_CHALLENGE,
  INVALID_CONNECTION_KEY_MESSAGE,
  SWITCHED_OFF_CONNECTION_KEY_CHALLENGE,
} from './connection-key-rejection.js';

/**
 * What the `toolAuth` middleware resolves a bearer to, before the per-call
 * `ToolContext` is built. Internal and external are now the SAME shape — a user
 * identity at write scope — resolving through one path; `source` only records
 * which credential authenticated (so internal-only routes can be gated):
 *  - `external`: a `bevel_…` connection key → user.
 *  - `internal`: an identity-only HMAC token minted for an agent's code-mode client.
 *  - `session`: a browser JWT — admitted ONLY on the read-only manual endpoint
 *    (`createManualAuthMiddleware`), never on a tool-execution route, so it can
 *    browse the catalog but cannot invoke tools.
 * The workspace is chosen per call from the tool's `branch` argument (downstream
 * ACL / protected-branch checks gate writes).
 */
export interface ToolAuth {
  source: 'internal' | 'external' | 'session';
  /**
   * Whom the call acts as: the person who holds the credential, or — for a
   * connection made as a bot — the bot's own users row, so every check
   * downstream is judged for the bot (see `connection`, `madeBy`).
   */
  userId: string;
  tokenId?: string;
  /** The agent run id carried by a per-run internal token (in-process agent). The external path supplies `sessionId` on the tool body instead. */
  sessionId?: string;
  /**
   * The branch the in-process agent's workspace is focused on, carried by its
   * internal token. Lets an internal-only workspace tool fall back to the
   * caller's own workspace when the model omits `branch`. Only ever set for
   * `source: 'internal'`; an external caller (connection key or externalProxy)
   * never carries it and must name the branch explicitly.
   */
  focusedBranch?: string;
  /**
   * The agent connection an `externalProxy` token stands in for — the local
   * server's exchanged grant names one (see `InternalTokenClaim.connectionId`).
   * Only that grant carries it: the hosted proxy's own loopback tokens do
   * not, and a connection key has a `tokenId` instead. What the REST audit
   * recorder attributes a direct tool call to.
   */
  connectionId?: string;
  /**
   * What the connection may load, resolved by the verifier on THIS call from
   * whom it was made as (`modules/agent-scope`). Absent is Myself: an
   * internal caller, a session, or a connection made as the person. Every
   * agent surface asks it; none resolves a connection itself.
   */
  connection?: ConnectionScope;
  /**
   * The person who made the connection, when it acts as a bot (`userId` is
   * then the bot's row): recorded beside the bot on what the call does.
   */
  madeBy?: Principal;
  /**
   * The bot a connection made as a bot names, on a call where it could not
   * act as it (the bot cannot be used, or the person may no longer act as
   * it): `userId` is then the person and the connection loads nothing. Kept
   * so the audit of the refused call still names the bot.
   */
  stoppedBotUserId?: string;
  /** Always `'write'` now (the middleware sets it for both internal + external — neither credential carries scope). The read path is dormant until consumer agents are removed. */
  scope: 'read' | 'write';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      toolAuth?: ToolAuth;
    }
  }
}

const WWW_AUTH = 'Bearer realm="bevel-tools"';

/**
 * Gate that admits ONLY in-process callers (those bearing an internal HMAC
 * token). Mount it AFTER `toolAuth` on every internal-only surface — the
 * internal tool catalog and the routes of tools registered with
 * `registerInternalTool` but NOT `registerExternalTool` (e.g. `switch_branch`, the `sharepoint_*` reads). `toolAuth` alone is not enough:
 * an external connection key authenticates successfully, so without this gate it
 * could invoke an internal-only route directly by guessing its name. The route
 * MUST stay mounted (our own agent reaches it over the same loopback HTTP), so
 * the restriction has to be enforced here at request time, not by hiding the
 * route. 403 (authenticated, but not authorized for this surface).
 */
export const requireInternalSource: RequestHandler = (req, res, next) => {
  const refused = internalOnlyRefusal(req.toolAuth);
  if (refused) {
    res.status(refused.status).json({ error: refused.message });
    return;
  }
  next();
};

/**
 * The refusal of {@link requireInternalSource}, for a caller resolved in
 * process: null for the in-app agent's own token, the route's 403 and words
 * for anyone else. The one place that rule and its words are written.
 */
export function internalOnlyRefusal(auth: Pick<ToolAuth, 'source'> | undefined): BearerRefusedError | null {
  return auth?.source === 'internal' ? null : new BearerRefusedError('This tool is internal-only.', 403);
}

/**
 * Mirror of `requireInternalSource` for surfaces that must admit ONLY external
 * callers. `start_session` mints a fresh chat thread as the caller's session
 * id; an internal (in-process agent) token already carries its run's
 * `sessionId`, so letting it mint a new thread mid-run would silently split
 * one conversation in two.
 *
 * "External" is decided by the VERIFIER, not by which credential shape
 * authenticated: a `bevel_…` connection key resolves external, and so does an
 * `externalProxy` internal token — the loopback identity the MCP proxy mints
 * for an OAuth/JWT MCP session, whose caller IS an external agent. (Gating on
 * the raw credential shape used to 403 those sessions here, deadlocking them:
 * they couldn't mint a sessionId, and every session-gated tool demands one.)
 * Mount AFTER `toolAuth`. 403 (authenticated, but not authorized).
 */
export const requireExternalSource: RequestHandler = (req, res, next) => {
  if (req.toolAuth?.source !== 'external') {
    res.status(403).json({ error: 'This tool is external-only.' });
    return;
  }
  next();
};

/**
 * Outcome of verifying a bearer token — either a normalized identity or a
 * status+message to surface. `challenge` overrides the default
 * `WWW-Authenticate` value on a 401 (a rejected connection key answers with
 * its own plain `invalid_token` challenge).
 */
export type VerifyResult =
  | { ok: true; auth: ToolAuth }
  | { ok: false; status: number; message: string; challenge?: string };

/**
 * A live agent connection's current "Connect as" choice, or null when it is
 * gone or revoked — what `BevelOAuthProvider.liveConnectionChoice` answers.
 */
export interface ConnectionChoices {
  liveConnectionChoice(connectionId: string): Promise<ConnectionChoice | null>;
}

/**
 * What the verifier resolves a connection made as a bot through: the bots
 * mechanism, and the person behind a credential that carries only their id.
 */
export interface ConnectionIdentities {
  bots?: Pick<IBots, 'resolveConnection'>;
  userOf(userId: string): Promise<Principal | null>;
}

/**
 * The verified credential's identity, turned into whom its call acts as:
 * unchanged for Myself; for a bot, the bot's row with the person kept as
 * `madeBy` — or, when the bot cannot be used or the person may no longer act
 * as it, the person with a connection that loads nothing. Asked on every call.
 */
async function withConnection(
  auth: ToolAuth,
  choice: ConnectionChoice,
  identities: ConnectionIdentities | undefined,
  knownEmail?: string,
): Promise<VerifyResult> {
  if (!choice.botUserId && !choice.agentPath) return { ok: true, auth };
  // Without the bots mechanism the connection loads nothing whoever made it,
  // so the person is not looked up: their account being gone is not what
  // this call is told.
  const email = identities ? (knownEmail ?? (await identities.userOf(auth.userId))?.email) : (knownEmail ?? '');
  if (email === undefined) return { ok: false, status: 401, message: 'Your account is no longer available.' };
  const resolved = await resolveConnectionIdentity(identities?.bots, { id: auth.userId, email }, choice);
  return {
    ok: true,
    auth: {
      ...auth,
      userId: resolved.actor.id,
      connection: resolved.scope,
      ...(resolved.madeBy ? { madeBy: resolved.madeBy } : {}),
      ...(!resolved.madeBy && choice.botUserId ? { stoppedBotUserId: choice.botUserId } : {}),
    },
  };
}

/**
 * The framework-agnostic verify core: bearer token (the value AFTER `Bearer `) →
 * normalized `ToolAuth`, accepting EITHER a `bevel_…` connection key (external —
 * pipeline-agent, MCP) OR an internal HMAC token (our own agent's loopback). A
 * bare JWT / unknown scheme is refused. Throws only if the connection-key store
 * itself errors (backend down); the caller maps that to 500. This is the shared
 * primitive both `createToolAuthMiddleware` (our Express hosting) and
 * `validateToken` (the tool-author SDK) are built on, so there is ONE auth path.
 */
export function createTokenVerifier(
  externalApiKeyService: IExternalApiKeyService,
  internalTokenService: InternalTokenService,
  /**
   * Whether the account an internal token was minted for is still on. An
   * internal token carries only a user id and lives up to an hour (longer
   * for the MCP loopback), so without this a switched-off account's running
   * agent would keep working until it expired. Connection keys need no
   * second look: their lookup reads the account. Every deployment passes
   * it; absent, internal tokens are judged on their signature alone.
   */
  accounts?: Pick<AuthService, 'isActive'>,
  /**
   * Where an `externalProxy` token that names an agent connection reads the
   * connection's CURRENT choice: the token outlives a re-consent, so the
   * agent it was minted with may no longer be the one chosen. A
   * connection no longer live (revoked, deleted) refuses the token. Absent,
   * the token's own choice stands.
   */
  connections?: ConnectionChoices,
  /**
   * How a connection made as a bot is resolved (see {@link withConnection}).
   * Absent, a credential made as a bot loads nothing.
   */
  identities?: ConnectionIdentities,
): (token: string | undefined) => Promise<VerifyResult> {
  const missing = { ok: false as const, status: 401, message: 'A connection key or internal token is required' };
  return async (token) => {
    if (!token) return missing;

    // Internal token → in-process loopback caller. Usually our own agent
    // (source 'internal'), EXCEPT the `externalProxy` tokens the MCP proxy
    // mints as the loopback identity of an OAuth/JWT MCP session — that
    // caller is an external agent and resolves as one, so external-only
    // surfaces admit it and internal-only surfaces refuse it, exactly like a
    // connection key (it just has no tokenId to meter on).
    if (internalTokenService.looksLikeInternalToken(token)) {
      const claim = internalTokenService.verify(token);
      if (!claim) return { ok: false, status: 401, message: 'Invalid or expired internal token' };
      if (accounts && !(await accounts.isActive(claim.userId))) {
        return { ok: false, status: 401, message: ACCOUNT_DEACTIVATED_MESSAGE };
      }
      if (!claim.externalProxy) {
        return { ok: true, auth: { source: 'internal', userId: claim.userId, sessionId: claim.sessionId, focusedBranch: claim.focusedBranch, scope: 'write' } };
      }
      let choice: ConnectionChoice = { botUserId: claim.botUserId ?? null, agentPath: claim.agentPath ?? null };
      if (claim.connectionId && connections) {
        const live = await connections.liveConnectionChoice(claim.connectionId);
        // A revoked connection's token is dead here too, as it is at the MCP endpoint.
        if (!live) return { ok: false, status: 401, message: 'Access for this agent was revoked' };
        choice = live;
      }
      return withConnection(
        {
          source: 'external',
          userId: claim.userId,
          ...(claim.connectionId ? { connectionId: claim.connectionId } : {}),
          scope: 'write',
        },
        choice,
        identities,
      );
    }

    // External API key → external caller. (verifyAndLoadToken may throw → propagates → caller maps to 500.)
    if (externalApiKeyService.looksLikeExternalApiKey(token)) {
      const resolved = await externalApiKeyService.verifyAndLoadToken(token);
      if (resolved) {
        return withConnection(
          { source: 'external', userId: resolved.user.id, tokenId: resolved.tokenId, scope: 'write' },
          { botUserId: resolved.botUserId, agentPath: resolved.agentPath },
          identities,
          resolved.user.email,
        );
      }
      // A live key of a switched-off account is told so, not sent to mint another.
      if (await externalApiKeyService.isKeyOfSwitchedOffAccount?.(token)) {
        return { ok: false, status: 401, message: ACCOUNT_DEACTIVATED_MESSAGE, challenge: SWITCHED_OFF_CONNECTION_KEY_CHALLENGE };
      }
      return { ok: false, status: 401, message: INVALID_CONNECTION_KEY_MESSAGE, challenge: INVALID_CONNECTION_KEY_CHALLENGE };
    }

    return missing;
  };
}

/**
 * A bearer a route's auth did not admit, with the status and words the route
 * answers: a refusal of the bearer (401, 403), or, from
 * {@link answerOutageAsManualRoute}, an outage (500), which is no verdict on
 * the bearer.
 */
export class BearerRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BearerRefusedError';
  }
}

/**
 * Resolves a bearer to its caller with `verify`, for code in this process that
 * calls a hosted read as a function where it used to send the bearer to the
 * read's route: the hosted MCP endpoint's reads. Handed the verifier that
 * route's auth runs ({@link createTokenVerifier} behind a tool route,
 * {@link createManualTokenVerifier} behind a manual route), it answers what
 * the route's auth answers, at the moment of the read.
 *
 * So the read is made for whoever the bearer names now, and a bearer refused
 * since the request was admitted (a key revoked, an account switched off, an
 * agent connection revoked) is refused here as it was at the route, with the
 * route's status and words in a {@link BearerRefusedError}. What the verifier
 * throws (the key store or the account lookup did not answer) is thrown on as
 * it is.
 */
export function createCallerResolver(
  verify: (token: string) => Promise<VerifyResult>,
): (bearer: string) => Promise<ToolAuth> {
  return async (bearer) => {
    const result = await verify(bearer);
    if (!result.ok) throw new BearerRefusedError(result.message, result.status);
    return result.auth;
  };
}

/**
 * The words a manual route answers, with a 500, when the bearer could not be
 * checked: the account lookup or the key store did not answer.
 */
const AUTH_BACKEND_UNAVAILABLE_MESSAGE = 'Authentication backend unavailable';

/**
 * `resolve`, for a read that stands in for a manual route (the reads core
 * services offer a deployment for a bearer): an outage is answered as the
 * route's auth answers it too. Whatever `resolve` throws that is not a refusal
 * (the account lookup or the key store did not answer) is thrown as a
 * {@link BearerRefusedError} with the route's 500 and words, the failure kept
 * as its `cause`. The hosted MCP endpoint's reads do not go through this: they
 * are handed an outage as it is thrown.
 */
export function answerOutageAsManualRoute(
  resolve: (bearer: string) => Promise<ToolAuth>,
): (bearer: string) => Promise<ToolAuth> {
  return async (bearer) => {
    try {
      return await resolve(bearer);
    } catch (err) {
      if (err instanceof BearerRefusedError) throw err;
      throw new BearerRefusedError(AUTH_BACKEND_UNAVAILABLE_MESSAGE, 500, { cause: err });
    }
  };
}

/**
 * The one auth gate every tool endpoint applies — a THIN Express adapter over
 * `createTokenVerifier`: parse the bearer header, run the shared verify core,
 * normalize the result to `req.toolAuth` (or the matching status). All auth logic
 * lives in the verifier; this only does header parsing + HTTP mapping.
 */
export function createToolAuthMiddleware(
  externalApiKeyService: IExternalApiKeyService,
  internalTokenService: InternalTokenService,
  accounts?: Pick<AuthService, 'isActive'>,
  connections?: ConnectionChoices,
  identities?: ConnectionIdentities,
): RequestHandler {
  const verify = createTokenVerifier(externalApiKeyService, internalTokenService, accounts, connections, identities);
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.toLowerCase().startsWith('bearer ')) {
      res.setHeader('WWW-Authenticate', WWW_AUTH);
      res.status(401).json({ error: 'Missing or invalid Authorization header' });
      return;
    }
    const token = header.slice(header.indexOf(' ') + 1).trim();
    try {
      const result = await verify(token);
      if (!result.ok) {
        if (result.status === 401) res.setHeader('WWW-Authenticate', result.challenge ?? WWW_AUTH);
        res.status(result.status).json({ error: result.message });
        return;
      }
      req.toolAuth = result.auth;
      next();
    } catch (err) {
      log.error('connection-key verification failed:', { err });
      res.status(500).json({ error: 'Authentication backend unavailable' });
    }
  };
}

/**
 * The verify core of the READ-ONLY manual endpoints' auth
 * ({@link createManualAuthMiddleware}): a `bevel_…` connection key or an
 * internal token goes through {@link createTokenVerifier}, and any other
 * bearer is read as a browser session, resolving to `source: 'session'`. A
 * session that is not valid, or whose account is off, is refused (401). An
 * outage is not a verdict on the bearer, so it is thrown: a session whose
 * account cannot be looked up throws the `AuthBackendError`, and what the key
 * store or the account check behind a key or token throws is thrown on as it
 * is.
 */
export function createManualTokenVerifier(
  externalApiKeyService: IExternalApiKeyService,
  internalTokenService: InternalTokenService,
  authService: Pick<AuthService, 'isActive' | 'resolveSession'>,
  connections?: ConnectionChoices,
  identities?: ConnectionIdentities,
): (token: string) => Promise<VerifyResult> {
  const verify = createTokenVerifier(externalApiKeyService, internalTokenService, authService, connections, identities);
  return async (token) => {
    if (internalTokenService.looksLikeInternalToken(token) || externalApiKeyService.looksLikeExternalApiKey(token)) {
      return verify(token);
    }
    try {
      const { userId } = await authService.resolveSession(token);
      return { ok: true, auth: { source: 'session', userId, scope: 'write' } };
    } catch (err) {
      if (err instanceof AuthBackendError) throw err;
      return { ok: false, status: 401, message: 'Invalid or expired token' };
    }
  };
}

/**
 * Auth gate for the READ-ONLY discovery manuals (`GET /agent/utcp` +
 * `/agent/internal/utcp`) ONLY. Superset of `createToolAuthMiddleware`: it
 * accepts a `bevel_…` connection key, an internal token, OR a browser JWT —
 * the last resolving to `source: 'session'`. This is what lets a logged-in user
 * browse the catalog with their existing session (the manual is just a spec, no
 * secrets, and may become per-user — hence one user-aware endpoint rather than a
 * parallel route). It is deliberately NOT used on tool-execution routes, so a
 * JWT can read the manual but can never invoke a tool. The internal manual stays
 * `requireInternalSource`-gated downstream, so a session/key is 403'd there.
 *
 * A THIN Express adapter over {@link createManualTokenVerifier}, as
 * `createToolAuthMiddleware` is over `createTokenVerifier`.
 */
export function createManualAuthMiddleware(
  externalApiKeyService: IExternalApiKeyService,
  internalTokenService: InternalTokenService,
  authService: Pick<AuthService, 'isActive' | 'resolveSession'>,
  connections?: ConnectionChoices,
  identities?: ConnectionIdentities,
): RequestHandler {
  const verify = createManualTokenVerifier(externalApiKeyService, internalTokenService, authService, connections, identities);
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.toLowerCase().startsWith('bearer ')) {
      res.setHeader('WWW-Authenticate', WWW_AUTH);
      res.status(401).json({ error: 'Missing or invalid Authorization header' });
      return;
    }
    const token = header.slice(header.indexOf(' ') + 1).trim();
    let result: VerifyResult;
    try {
      result = await verify(token);
    } catch (err) {
      // The account could not be looked up, or the key store did not answer:
      // an outage, not a verdict on the bearer, and a 401 would sign a valid
      // caller out over it.
      if (err instanceof AuthBackendError) log.error('session account lookup failed:', { err: err.cause });
      else log.error('connection-key verification failed:', { err });
      res.status(500).json({ error: AUTH_BACKEND_UNAVAILABLE_MESSAGE });
      return;
    }
    if (!result.ok) {
      if (result.status === 401) res.setHeader('WWW-Authenticate', result.challenge ?? WWW_AUTH);
      res.status(result.status).json({ error: result.message });
      return;
    }
    req.toolAuth = result.auth;
    next();
  };
}
