import express from 'express';
import { logger } from '../../../shared/logging.js';

const log = logger('github-facade');
import '../../auth/index.js'; // Express Request.userId / userEmail augmentation
import '../../tool-auth/index.js'; // Express Request augmentation (req.externalApiKeyId)
import type { MarketplaceRepoService } from '../marketplace-repo.service.js';
import { KEY_MADE_AS_BOT_REFUSAL, keyActsAsSomeoneElse, type MarketplaceKeyResolver, type ResolvedMarketplaceKey } from '../git-http.routes.js';
import { GitHubFacadeRequestError, type GitHubFacade } from './github-facade.service.js';
import { printable } from '../../../shared/printable.js';

export interface GitHubFacadeRoutesDeps {
  facade: GitHubFacade;
  keys: MarketplaceKeyResolver;
  repo: MarketplaceRepoService;
  /**
   * The owner and name claude.ai derives from the marketplace URL people
   * paste — the SAME URL Claude Code clones: `https://<host>/git/marketplace.git`
   * reads as owner `git`, repository `marketplace`. One address for every
   * Claude surface.
   */
  owner: string;
  repoName: string;
  /**
   * The deployment's public address. Only its ORIGIN is ever emitted: a
   * configured URL may carry userinfo or a path, and neither belongs in a
   * body handed to a third party.
   */
  publicUrl: string;
}

/**
 * The GitHub Enterprise surface a consumer (claude.ai, Cowork) talks to when
 * a person adds this deployment's marketplace from their own settings —
 * observed call for call against a lookalike host, and nothing beyond it:
 *
 *   GET  /login/oauth/authorize        the "connect your account" redirect
 *   POST /login/oauth/access_token     code → token (our client id + secret)
 *   GET  /api/v3/repos/:owner/:repo    repository metadata
 *   GET  …/commits?per_page=1          the head commit — of THIS person's tree
 *   GET  …/zipball/:ref                that tree, zipped
 *
 * Mounted at the app root, ahead of the SPA and the `/api` JWT mounts: the
 * first two are hit by a bare browser and by Anthropic's backend, the rest
 * carry the person's token as a Bearer. The token is a connection key, so a
 * revoked link fails here the same way it fails on the git remote.
 *
 * Errors are GitHub-shaped too (`{ message }`, and the OAuth error body on
 * the token endpoint, in whichever encoding the client negotiated): the
 * caller is a GitHub client and reads them as one.
 */
export function createGitHubFacadeRoutes(deps: GitHubFacadeRoutesDeps): express.Router {
  const router = express.Router();
  const { facade, keys, repo, owner, repoName } = deps;
  const origin = new URL(deps.publicUrl).origin;
  const fullName = `${owner}/${repoName}`;

  // Every refusal on the connect flow is logged with its reason: the
  // consumer's backend swallows our answer, so a person who "connected and
  // came back to Claude" with nothing to show for it has only this log to
  // say which hop failed. Reasons name a check, never a secret or a code;
  // what the caller sent (its user agent) is rendered printable, so the
  // caller cannot write a line of its own.
  const refused = (req: express.Request, hop: string, err: GitHubFacadeRequestError) => {
    log.warn(`${hop} refused (${err.status} ${err.code}): ${err.detail} — from ${userAgentOf(req)}`);
  };

  router.get('/login/oauth/authorize', async (req, res) => {
    try {
      const redirectTo = await facade.authorizeRedirect(req.query as Record<string, unknown>);
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.redirect(302, redirectTo);
    } catch (err) {
      if (err instanceof GitHubFacadeRequestError) refused(req, 'authorize', err);
      answerError(res, err);
    }
  });

  // GitHub's token endpoint takes JSON or a form and answers in the shape
  // `Accept` asks for — success and failure alike; claude.ai sends JSON and
  // asks for JSON.
  router.post(
    '/login/oauth/access_token',
    express.json({ limit: '16kb' }),
    express.urlencoded({ extended: false, limit: '16kb' }),
    async (req, res) => {
      try {
        negotiated(req, res, 200, await facade.exchangeCode((req.body ?? {}) as Record<string, unknown>));
      } catch (err) {
        if (err instanceof GitHubFacadeRequestError) {
          refused(req, 'token exchange', err);
          negotiated(req, res, err.status, { error: err.code, error_description: err.message });
          return;
        }
        answerError(res, err);
      }
    },
  );

  // --- the REST API, as far as the observed contract goes ---------------------

  const api = express.Router();

  api.use(async (req, res, next) => {
    const token = bearerOf(req);
    if (!token || !keys.looksLikeExternalApiKey(token)) {
      unauthorized(req, res, token ? 'bearer is not a connection key' : 'no bearer');
      return;
    }
    let resolved: ResolvedMarketplaceKey | null;
    try {
      resolved = await keys.verifyAndLoadToken(token);
    } catch (err) {
      log.error('key verification failed:', { err });
      res.status(500).json({ message: 'Authentication backend unavailable' });
      return;
    }
    if (!resolved) {
      unauthorized(req, res, 'connection key unknown or revoked');
      return;
    }
    if (keyActsAsSomeoneElse(resolved)) {
      log.warn(`${req.method} ${printable(req.path)} refused: connection key made as a bot or an agent — from ${userAgentOf(req)}`);
      res.status(403).json({ message: KEY_MADE_AS_BOT_REFUSAL });
      return;
    }
    req.userId = resolved.user.id;
    req.userEmail = resolved.user.email;
    req.externalApiKeyId = resolved.tokenId;
    next();
  });

  const isOurs = (req: express.Request) => req.params.owner === owner && req.params.repo === repoName;
  const notFound = (res: express.Response) => res.status(404).json({ message: 'Not Found' });

  api.get('/repos/:owner/:repo', (req, res) => {
    if (!isOurs(req)) return void notFound(res);
    res.json(repositoryBody(fullName, owner, repoName, origin));
  });

  api.get('/repos/:owner/:repo/commits', async (req, res) => {
    if (!isOurs(req)) return void notFound(res);
    try {
      const { sha } = await repo.headFor({ id: req.userId!, email: req.userEmail! });
      const commit = await repo.describeCommit(sha);
      res.json([commitBody(commit, fullName, origin)]);
    } catch (err) {
      answerError(res, err);
    }
  });

  api.get('/repos/:owner/:repo/zipball/:ref', async (req, res) => {
    if (!isOurs(req)) return void notFound(res);
    try {
      const { namespace, sha: head } = await repo.headFor({ id: req.userId!, email: req.userEmail! });
      const ref = req.params.ref;
      // Only THIS person's tree, at its head or a commit behind it: the object
      // store is shared across everyone, so a sha alone must never be enough
      // to read a tree compiled for someone else.
      const sha = ref === 'HEAD' || ref === 'main' ? head : ref;
      if (!(await repo.contains(namespace, sha))) return void notFound(res);
      res.status(200);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename=${owner}-${repoName}-${sha.slice(0, 7)}.zip`);
      const archive = repo.archiveZip(sha, `${owner}-${repoName}-${sha.slice(0, 7)}`);
      const stderr: Buffer[] = [];
      archive.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
      const fail = (reason: string) => {
        log.error(`zipball ${sha.slice(0, 7)} failed: ${reason}`);
        // Headers are already out once the stream started; the only honest
        // answer then is a cut connection, which the client sees as a failed
        // download rather than a truncated archive it might unpack.
        if (!res.headersSent) res.status(500).json({ message: 'Archive failed' });
        else res.destroy();
      };
      archive.on('error', (err: Error) => fail(err.message));
      // A client that goes away mid-download must not leave git running —
      // and that kill is the ONE signal exit that is not a failure: git dying
      // to any other signal left a truncated archive on the wire.
      let stopped = false;
      const stop = () => {
        if (archive.exitCode === null && !archive.killed) {
          stopped = true;
          archive.kill();
        }
      };
      archive.on('close', (code, signal) => {
        if (code === 0 || stopped) return;
        fail(`git archive exited ${code ?? `on ${signal}`}: ${Buffer.concat(stderr).toString().trim()}`);
      });
      req.on('aborted', stop);
      res.on('close', stop);
      archive.stdout!.pipe(res);
    } catch (err) {
      answerError(res, err);
    }
  });

  api.use((_req, res) => notFound(res));
  router.use('/api/v3', api);

  return router;
}

function bearerOf(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (!scheme || !/^(bearer|token)$/i.test(scheme)) return null;
  return rest.join(' ').trim() || null;
}

/** GitHub's 401 — and a log line saying why, since the consumer's backend will not. */
function unauthorized(req: express.Request, res: express.Response, why: string): void {
  // The PATH, never the full URL: a query string is the caller's to fill,
  // and a credential put there would otherwise land in the log.
  log.warn(`${req.method} ${printable(req.path)} refused: ${why} — from ${userAgentOf(req)}`);
  res.setHeader('WWW-Authenticate', 'Bearer realm="hexis-marketplace"');
  res.status(401).json({ message: 'Bad credentials' });
}

/** The caller's user agent as one printable token — it is theirs to fill with anything. */
function userAgentOf(req: express.Request): string {
  const ua = req.headers['user-agent'];
  return ua ? printable(ua) : 'no user-agent';
}

/** The token endpoint's reply, in the encoding the client asked for. */
function negotiated(
  req: express.Request,
  res: express.Response,
  status: number,
  payload: Record<string, string>,
): void {
  const accept = req.headers.accept ?? '';
  const wantsForm = accept.includes('application/x-www-form-urlencoded') && !accept.includes('json');
  // The answer carries the connection token, or the refusal that stands in
  // for it: no cache may keep it, and no intermediary may transform it.
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.status(status);
  if (wantsForm) {
    res.type('application/x-www-form-urlencoded').send(new URLSearchParams(payload).toString());
    return;
  }
  res.json(payload);
}

function answerError(res: express.Response, err: unknown): void {
  if (err instanceof GitHubFacadeRequestError) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  log.error('request failed:', { err });
  res.status(500).json({ message: 'Internal error' });
}

/** A repository as GitHub describes one — the fields a marketplace sync reads. */
function repositoryBody(fullName: string, owner: string, name: string, origin: string) {
  const html = `${origin}/${fullName}`;
  return {
    id: 1,
    node_id: 'R_hexis_marketplace',
    name,
    full_name: fullName,
    private: true,
    owner: { login: owner, id: 1, type: 'Organization' },
    html_url: html,
    description: 'The skills you may read, compiled as native plugins.',
    fork: false,
    url: `${origin}/api/v3/repos/${fullName}`,
    clone_url: `${html}.git`,
    default_branch: 'main',
    visibility: 'private',
    archived: false,
    disabled: false,
    permissions: { admin: false, maintain: false, push: false, triage: false, pull: true },
  };
}

function commitBody(
  commit: { sha: string; message: string; authorName: string; authorEmail: string; date: string; tree: string },
  fullName: string,
  origin: string,
) {
  const base = `${origin}/api/v3/repos/${fullName}`;
  const who = { name: commit.authorName, email: commit.authorEmail, date: commit.date };
  return {
    sha: commit.sha,
    node_id: `C_${commit.sha}`,
    commit: {
      author: who,
      committer: who,
      message: commit.message,
      tree: { sha: commit.tree, url: `${base}/git/trees/${commit.tree}` },
      comment_count: 0,
    },
    url: `${base}/commits/${commit.sha}`,
    html_url: `${origin}/${fullName}/commit/${commit.sha}`,
    author: null,
    committer: null,
    parents: [],
  };
}
