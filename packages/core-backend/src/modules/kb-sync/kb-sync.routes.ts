import express from 'express';
import { logger } from '../../shared/logging.js';
import { PRIMARY_REPOSITORY_KEY, branchRefFor, gitBranchOf, isBranchRef, repositoryKeyOfBranch } from '../../shared/workspace-id.js';

const log = logger('sync');
import type { IAdminAccessService } from '../admin/index.js';
import { assertValidBranchName } from '../kb-fs/index.js';
import type { IKbSyncService, SyncResult } from './kb-sync.interface.js';
import { parseSyncPayload, type SyncPayloadSource } from './sync-payload.js';
import { verifySyncCredential } from './sync-auth.js';
import { AuthBackendError } from '../auth/index.js';

/**
 * Remote sync — a git host or a pipeline tells Hexis the repository changed.
 *
 *   POST /api/sync/<branch>   sync that one branch — the branch whose change
 *                             made the call. What a GitHub Action or a
 *                             pipeline step uses: the branch name goes in the
 *                             URL, the body is ignored for branch selection.
 *   POST /api/sync            the branches named by the body — an Azure
 *                             DevOps service hook or a GitHub/GitLab webhook
 *                             payload (they cannot template the URL), an
 *                             explicit `{ "branches": [...] }`, or nothing,
 *                             which syncs every clone Hexis holds.
 *
 * Mounted BEFORE every JWT-protected `/api` mount: the caller is a machine
 * holding the deployment's sync secret, not a browser session, and Express 5
 * would otherwise 401 it in the first protected mount. The route parses its
 * own body as raw bytes (the global JSON parser skips this path) because the
 * GitHub-style credential is an HMAC over exactly the bytes that arrived.
 *
 * Status codes are chosen for the two kinds of caller. A pipeline's
 * `curl --fail` must fail exactly when Hexis is not in sync; a webhook host
 * retries 5xx and gives up on 4xx:
 *
 *   200  every branch updated, already current, or not cloned here
 *   409  a branch has a CONFLICT: Hexis-side commits clash with the host.
 *        Automatic recovery is queued, but the branch is not in sync at the
 *        time of the answer; the body's `error` names the files. A retry
 *        answers 200 once recovery (or a person) has cleared it.
 *   503  a branch could not be pulled (origin unreachable, credential
 *        refused) — retriable. Also: no sync secret configured.
 *   401  missing or wrong credential
 *   400  a branch name git would refuse, or a body that is not JSON
 */
export interface KbSyncRouteDeps {
  kbSync: IKbSyncService;
  /** The configured secret, read per request so a setup-screen save applies at once. */
  syncSecret: () => string;
  authService: { resolveSession(token: string): Promise<{ userId: string; email: string }> };
  adminAccess: IAdminAccessService;
}

/** Cap on a webhook body. ADO's PR payloads run to a few hundred KB. */
const BODY_LIMIT = '2mb';

/**
 * Stamped on EVERY response this router writes. The endpoint answers 503 for
 * an ordinary result (a branch could not be pulled), and a reverse proxy
 * answers 503 when the backend is down; by status alone the browser cannot
 * tell them apart, and it must — one is a line on the page, the other the
 * maintenance overlay. A proxy standing in for a dead upstream never sets
 * this header. Exposed to cross-origin callers in `create-core-server.ts`.
 */
export const SYNC_RESPONSE_HEADER = 'X-Hexis-Sync';
export const SYNC_RESPONSE_MARKER = 'result';

/**
 * Whether a request path belongs to this router and must reach it with its
 * body UNPARSED. The server's global JSON parser consults this: once that
 * parser has read the stream, `express.raw` below sees nothing and the
 * signature credential has no bytes to verify. Both routes share the check,
 * so the branch form (`/api/sync/<branch>`) is covered as well as the bare
 * one — an exact-path exemption used to protect only the latter.
 */
export function isSyncRawBodyPath(path: string): boolean {
  // Case-insensitive, because Express routing is: `/api/Sync` reaches this
  // router, and if this check said no the global parser would eat the body
  // first. On either form a signed call would then 401 (no bytes to verify).
  // On the bare form a bearer call would silently sync every clone, since a
  // body that is no longer a Buffer parses as "no body"; the branch form is
  // unaffected there, its branch comes from the URL.
  const lower = path.toLowerCase();
  return lower === '/api/sync' || lower.startsWith('/api/sync/');
}

export function httpStatusFor(result: SyncResult): 200 | 409 | 503 {
  if (result.results.some((r) => r.outcome === 'conflict')) return 409;
  if (result.results.some((r) => r.outcome === 'error')) return 503;
  return 200;
}

type Selection = { source: SyncPayloadSource | 'path'; branches: string[] | 'all' };

export function createKbSyncRoutes(deps: KbSyncRouteDeps): express.Router {
  const router = express.Router();

  const rawBody = express.raw({ type: () => true, limit: BODY_LIMIT });

  /**
   * Everything both routes share: the credential check, then the sync and
   * its answer. `select` turns the request into the branches to sync, or
   * sends its own 400 and returns null.
   */
  async function handle(
    req: express.Request,
    res: express.Response,
    select: () => Selection | null,
  ): Promise<void> {
    res.setHeader(SYNC_RESPONSE_HEADER, SYNC_RESPONSE_MARKER);
    const raw: Buffer | undefined = Buffer.isBuffer(req.body) ? req.body : undefined;
    let lookupFailed: AuthBackendError | null = null as AuthBackendError | null;

    const auth = await verifySyncCredential(
      {
        secret: deps.syncSecret(),
        authorization: header(req, 'authorization'),
        gitlabToken: header(req, 'x-gitlab-token'),
        hubSignature: header(req, 'x-hub-signature-256'),
        rawBody: raw,
      },
      {
        verifyJwt: async (token) => {
          try {
            return { email: (await deps.authService.resolveSession(token)).email };
          } catch (err) {
            if (err instanceof AuthBackendError) lookupFailed = err;
            return null;
          }
        },
        isAdmin: (email) => deps.adminAccess.isAdmin(email),
      },
    );
    if (!auth.ok) {
      // The session's account could not be looked up: an outage, not a wrong
      // credential, and saying 401 would send an admin to sign in again.
      if (lookupFailed) {
        log.error('session account lookup failed:', { err: lookupFailed.cause });
        res.status(500).json({ error: 'Authentication backend unavailable' });
        return;
      }
      if (auth.status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="hexis-sync"');
      res.status(auth.status).json({ error: auth.message });
      return;
    }

    const selection = select();
    if (!selection) return;

    const who = auth.credential.kind === 'admin-session' ? auth.credential.email : auth.credential.kind;
    const asked =
      selection.branches === 'all' ? 'all cloned branches' : selection.branches.join(', ') || '(none)';
    // A host's payload and a pipeline name git branches of the repository the
    // settings describe. Each is answered under the name it was asked by.
    const asGiven = new Map<string, string>();
    if (selection.branches !== 'all') {
      for (const given of selection.branches) {
        asGiven.set(isBranchRef(given) ? given : branchRefFor(PRIMARY_REPOSITORY_KEY, given), given);
      }
    }
    try {
      const synced = await deps.kbSync.sync({ branches: selection.branches === 'all' ? 'all' : [...asGiven.keys()], by: who });
      // A branch nobody named (a sync of all of them) is answered by git's own
      // name in the repository from before spaces, as it always was; any other
      // repository's keeps its repository in the name, which tells two `main`s apart.
      const named = (ref: string) => asGiven.get(ref) ?? (repositoryKeyOfBranch(ref) === PRIMARY_REPOSITORY_KEY ? gitBranchOf(ref) : ref);
      const result = { ...synced, results: synced.results.map((r) => ({ ...r, branch: named(r.branch) })) };
      const summary = result.results.map((r) => `${r.branch}=${r.outcome}`).join(' ');
      log.info(`by ${who} via ${selection.source} for ${asked}: ${result.status} ${summary}`);
      res.status(httpStatusFor(result)).json(result);
    } catch (err) {
      log.error('unhandled error:', { err });
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // The branch in the URL. A wildcard rather than `:branch` so a branch with
  // slashes (`ali/new-skill`) works spelled either way — as segments or
  // percent-encoded as one.
  router.post('/sync/*branch', rawBody, (req, res) =>
    handle(req, res, () => {
      const param = req.params.branch as unknown;
      const branch = (Array.isArray(param) ? param.join('/') : String(param ?? '')).trim();
      try {
        assertValidBranchName(branch);
      } catch {
        res.status(400).json({ error: `Not a valid branch name: ${branch}` });
        return null;
      }
      return { source: 'path', branches: [branch] };
    }),
  );

  router.post('/sync', rawBody, (req, res) =>
    handle(req, res, () => {
      const raw: Buffer | undefined = Buffer.isBuffer(req.body) ? req.body : undefined;
      let body: unknown = undefined;
      if (raw && raw.length > 0) {
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          res.status(400).json({ error: 'The request body is not valid JSON.' });
          return null;
        }
      }
      const parsed = parseSyncPayload(body);
      if (parsed.invalid.length > 0) {
        res.status(400).json({
          error: `Not a valid branch name: ${parsed.invalid.join(', ')}`,
          invalid: parsed.invalid,
        });
        return null;
      }
      return { source: parsed.source, branches: parsed.branches };
    }),
  );

  return router;
}

function header(req: express.Request, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
}
