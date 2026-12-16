import express from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('marketplace');
import { spawn } from 'node:child_process';
import type { AuthUser } from '@bevel-software/platform-shared';
import { MarketplaceDeliveryError, type MarketplaceDelivery } from './marketplace-delivery.js';
import '../tool-auth/index.js'; // Express Request augmentation (req.externalApiKeyId)

/** A connection key as the marketplace surfaces read it: who made it, and what it connects as. */
export interface ResolvedMarketplaceKey {
  tokenId: string;
  /** The person who made the key. Whom it acts as only when it was made as Myself. */
  user: AuthUser;
  /** The bot the key connects as, or null. */
  botUserId: string | null;
  /** A legacy "as an agent" path the key was minted with, or null. */
  agentPath: string | null;
}

/** How a bearer string resolves to a key — the connection-key service's shape. */
export interface MarketplaceKeyResolver {
  looksLikeExternalApiKey(token: string): boolean;
  verifyAndLoadToken(plaintext: string): Promise<ResolvedMarketplaceKey | null>;
}

/**
 * The marketplace serves the tree of the person who made the key. A key made
 * as a bot (or as a legacy agent) acts as the bot and never as that person,
 * so these surfaces refuse it rather than serve the person's tree to it.
 */
export function keyActsAsSomeoneElse(key: ResolvedMarketplaceKey): boolean {
  return key.botUserId !== null || key.agentPath !== null;
}

/** What a refused key made as a bot, or as a legacy agent, is told. */
export const KEY_MADE_AS_BOT_REFUSAL =
  'This connection key was made as a bot or as an agent, and the marketplace serves a person their own skills: use a key made as Myself.';

/** What the git route needs from the repository: `MarketplaceRepoService`'s shape. */
export interface MarketplaceGitRepository {
  readonly repoName: string;
  readonly projectRoot: string;
  ensureCompiled(user: { id: string; email: string }): Promise<{ namespace: string }>;
}

/**
 * The per-user marketplace as a git remote, and as metadata-first delivery:
 *
 *   git clone https://key:<connection-key>@<host>/git/marketplace.git
 *   GET  /git/marketplace.git/hexis/v1/index
 *   GET  /git/marketplace.git/hexis/v1/content?commit=<snapshot>&path=<folder>
 *
 * Anything that speaks git's smart HTTP protocol — Claude Code, Codex, `npx
 * skills`, plain git — clones a repository whose `main` is the caller's
 * compiled tree. The route authenticates, brings the caller's namespace up to
 * date (`MarketplaceRepoService.ensureCompiled`), and hands the request to
 * `git http-backend` with `GIT_NAMESPACE` set, so git itself serves the
 * protocol and only that namespace's refs exist as far as the client can tell.
 *
 * The two JSON routes under `hexis/v1` serve the SAME tree without the git
 * protocol, through the {@link MarketplaceDelivery} interface. The index
 * envelope, and one indexed folder as base64 files. They are registered
 * BEFORE the git wildcard, which would otherwise claim their paths as
 * `PATH_INFO`. Both apply the existing Git authentication rules and both
 * answer JSON with `Cache-Control: private, no-store`; neither redirects, and
 * neither puts a credential into a body, a log line or a status message.
 *
 * AUTH: HTTP Basic with the connection key as the password (the username is
 * anything — git sends whatever the URL carried), or the key as a Bearer
 * token. The same keys the MCP endpoint takes, the same service resolving
 * them, and the same metering stamp (`req.externalApiKeyId`), so a key's
 * `lastUsedAt` moves when an agent refreshes its plugins. A 401 challenges
 * with Basic so a client without credentials prompts for them.
 *
 * READ-ONLY: only the smart protocol's two read endpoints are served:
 * `GET /info/refs?service=git-upload-pack` and `POST /git-upload-pack`; every
 * other path under the repository is a 404 before authentication. The
 * receive-pack service is refused here by name with a 403, and the bare
 * repository pins `http.receivepack=false` and `http.getanyfile=false` for
 * good measure. A push would otherwise be enabled by http-backend the moment
 * REMOTE_USER is set, and a dumb-HTTP object read has no backing at all.
 */

/** Who a request authenticates as: the repo service's user shape. */
type Caller = { id: string; email: string };

/** An authentication outcome that is not a caller: status, message, whether to send the Basic challenge. */
interface Refusal {
  status: number;
  message: string;
  challenge: boolean;
}

export function createMarketplaceGitRoutes(deps: {
  repo: MarketplaceGitRepository;
  /** The metadata/content delivery surface. `MarketplaceDeliveryService` implements it. */
  delivery: MarketplaceDelivery;
  keys: MarketplaceKeyResolver;
  /** The URL path the router is mounted at, e.g. `/git`. Used for PATH_INFO. */
  mountPath: string;
}): express.Router {
  const { repo, delivery, keys, mountPath } = deps;
  const router = express.Router();
  const repoRoute = `/${repo.repoName}`;

  const challenge = (res: express.Response, message: string) => {
    res.setHeader('WWW-Authenticate', 'Basic realm="hexis-marketplace"');
    res.status(401).type('text/plain').send(message);
  };

  /** The connection key out of Basic (`user:key`, `key:` or `:key`) or Bearer. */
  const keyOf = (header: string | undefined): string | null => {
    if (!header) return null;
    const space = header.indexOf(' ');
    if (space < 0) return null;
    const scheme = header.slice(0, space).toLowerCase();
    const value = header.slice(space + 1).trim();
    if (scheme === 'bearer') return value || null;
    if (scheme !== 'basic') return null;
    let decoded: string;
    try {
      decoded = Buffer.from(value, 'base64').toString('utf-8');
    } catch {
      return null;
    }
    const colon = decoded.indexOf(':');
    const user = colon < 0 ? decoded : decoded.slice(0, colon);
    const pass = colon < 0 ? '' : decoded.slice(colon + 1);
    // Either half may carry the key: `https://key:<k>@` puts it in the
    // password, `https://<k>@` in the username.
    if (pass && keys.looksLikeExternalApiKey(pass)) return pass;
    if (user && keys.looksLikeExternalApiKey(user)) return user;
    return pass || user || null;
  };

  /** The authenticated caller, or the refusal to send. The decision only. Each surface renders it. */
  const resolveCaller = async (req: express.Request): Promise<{ caller: Caller } | { refusal: Refusal }> => {
    const key = keyOf(req.headers.authorization);
    if (!key || !keys.looksLikeExternalApiKey(key)) {
      return {
        refusal: {
          status: 401,
          message: 'A connection key is required: https://key:<connection-key>@<host>/git/marketplace.git',
          challenge: true,
        },
      };
    }
    let resolved: ResolvedMarketplaceKey | null;
    try {
      resolved = await keys.verifyAndLoadToken(key);
    } catch (err) {
      log.error('connection-key verification failed:', { err });
      return { refusal: { status: 500, message: 'Authentication backend unavailable', challenge: false } };
    }
    if (!resolved) {
      return { refusal: { status: 401, message: 'Invalid or revoked connection key', challenge: true } };
    }
    if (keyActsAsSomeoneElse(resolved)) {
      return { refusal: { status: 403, message: KEY_MADE_AS_BOT_REFUSAL, challenge: false } };
    }
    req.externalApiKeyId = resolved.tokenId;
    return { caller: { id: resolved.user.id, email: resolved.user.email } };
  };

  /** One JSON answer on the delivery routes: private, no-store, no redirect. */
  const sendJson = (res: express.Response, status: number, body: unknown) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(status).type('application/json').send(JSON.stringify(body));
  };

  const sendRefusal = (res: express.Response, refusal: Refusal) => {
    if (refusal.challenge) res.setHeader('WWW-Authenticate', 'Basic realm="hexis-marketplace"');
    sendJson(res, refusal.status, { error: refusal.message });
  };

  const sendDeliveryFailure = (res: express.Response, err: unknown) => {
    if (err instanceof MarketplaceDeliveryError) {
      sendJson(res, err.status, { error: err.message });
      return;
    }
    log.error('marketplace delivery failed:', { err });
    sendJson(res, 500, { error: 'Could not serve the marketplace' });
  };

  // The metadata/content surface, registered BEFORE the git wildcard below:
  // the wildcard matches every path under the repository and would otherwise
  // read `/hexis/v1/index` as a PATH_INFO for git.
  const deliveryBase = `${repoRoute}/hexis/v1`;

  const withCaller = (req: express.Request, caller: Caller) => {
    req.userId = caller.id;
    req.userEmail = caller.email;
    return caller;
  };

  router.get(`${deliveryBase}/index`, async (req, res) => {
    const resolved = await resolveCaller(req);
    if ('refusal' in resolved) {
      sendRefusal(res, resolved.refusal);
      return;
    }
    try {
      sendJson(res, 200, await delivery.index(withCaller(req, resolved.caller)));
    } catch (err) {
      sendDeliveryFailure(res, err);
    }
  });

  router.get(`${deliveryBase}/content`, async (req, res) => {
    const resolved = await resolveCaller(req);
    if ('refusal' in resolved) {
      sendRefusal(res, resolved.refusal);
      return;
    }
    const { commit, path } = req.query;
    if (typeof path !== 'string' || typeof commit !== 'string') {
      sendJson(res, 400, { error: 'commit and path are required, each a single value' });
      return;
    }
    try {
      sendJson(res, 200, await delivery.content(withCaller(req, resolved.caller), { commit, path }));
    } catch (err) {
      sendDeliveryFailure(res, err);
    }
  });

  router.all(`${repoRoute}{/*rest}`, async (req, res) => {
    const service = String(req.query.service ?? '');
    const rest = `/${([] as string[]).concat((req.params as { rest?: string | string[] }).rest ?? []).join('/')}`;
    // Refuse writes before touching anything — by service name on info/refs,
    // and by endpoint on the POST.
    if (service === 'git-receive-pack' || rest === '/git-receive-pack') {
      res.status(403).type('text/plain').send('This repository is read-only.');
      return;
    }
    // Smart HTTP's two read endpoints, and nothing else. The dumb-HTTP file
    // fallback has no backing (`http.getanyfile` is pinned off at the
    // repository) and no path under the repository serves anything else.
    // Refused before authentication: there is nothing to authenticate FOR.
    const smartRead =
      (req.method === 'GET' && rest === '/info/refs' && service === 'git-upload-pack') ||
      (req.method === 'POST' && rest === '/git-upload-pack');
    if (!smartRead) {
      res.status(404).type('text/plain').send('Not a git smart-HTTP endpoint.');
      return;
    }

    const resolved = await resolveCaller(req);
    if ('refusal' in resolved) {
      if (resolved.refusal.challenge) challenge(res, resolved.refusal.message);
      else res.status(resolved.refusal.status).type('text/plain').send(resolved.refusal.message);
      return;
    }
    const caller = withCaller(req, resolved.caller);

    let ensured: { namespace: string };
    try {
      ensured = await repo.ensureCompiled(caller);
    } catch (err) {
      log.error('compile failed:', { err });
      res.status(500).type('text/plain').send('Could not prepare your marketplace');
      return;
    }

    // CGI, as git documents it. PATH_INFO is the path below GIT_PROJECT_ROOT
    // — `/marketplace.git/info/refs` — regardless of where we are mounted.
    const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_PROJECT_ROOT: repo.projectRoot,
      GIT_HTTP_EXPORT_ALL: '1',
      GIT_NAMESPACE: ensured.namespace,
      PATH_INFO: `${repoRoute}${rest}`,
      REQUEST_METHOD: req.method,
      QUERY_STRING: query,
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      REMOTE_USER: caller.email,
      REMOTE_ADDR: req.ip ?? '',
      SERVER_PROTOCOL: 'HTTP/1.1',
      HTTP_HOST: req.headers.host ?? '',
      SCRIPT_NAME: mountPath,
    };
    if (req.headers['content-length']) env.CONTENT_LENGTH = String(req.headers['content-length']);
    if (req.headers['content-encoding']) env.HTTP_CONTENT_ENCODING = String(req.headers['content-encoding']);
    if (req.headers['git-protocol']) env.HTTP_GIT_PROTOCOL = String(req.headers['git-protocol']);

    const child = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr.on('data', (chunk: Buffer) => log.warn(`http-backend: ${chunk.toString('utf-8').trim()}`));
    child.on('error', (err) => {
      log.error('could not run git http-backend:', { err });
      if (!res.headersSent) res.status(500).type('text/plain').send('git is unavailable');
    });
    req.pipe(child.stdin);
    req.on('aborted', () => child.kill());

    // Parse the CGI header block (`Status:`, `Content-Type:`, …) off stdout,
    // then stream the body straight through.
    let headerBuf = Buffer.alloc(0);
    let headersDone = false;
    // Backpressure: a slow client must not make Node buffer a whole pack. One
    // path for every body write, the remainder of the header chunk included.
    const writeBody = (bytes: Buffer) => {
      if (!res.write(bytes)) {
        child.stdout.pause();
        res.once('drain', () => child.stdout.resume());
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (headersDone) {
        writeBody(chunk);
        return;
      }
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const cut = headerBuf.indexOf('\r\n\r\n') >= 0 ? headerBuf.indexOf('\r\n\r\n') : headerBuf.indexOf('\n\n');
      if (cut < 0) return;
      const sepLen = headerBuf.indexOf('\r\n\r\n') >= 0 ? 4 : 2;
      const head = headerBuf.subarray(0, cut).toString('utf-8');
      let status = 200;
      for (const line of head.split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon < 0) continue;
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10) || 200;
        else res.setHeader(name, value);
      }
      res.status(status);
      headersDone = true;
      const body = headerBuf.subarray(cut + sepLen);
      if (body.length > 0) writeBody(body);
    });
    child.stdout.on('end', () => {
      if (!headersDone) {
        if (!res.headersSent) res.status(502).type('text/plain').send('git http-backend produced no response');
        return;
      }
      res.end();
    });
  });

  return router;
}
