import express from 'express';
import { logger } from '../../shared/logging.js';
import { AgentUploadStore, PART_PAGE_MAX, UploadTokenError } from './agent-upload.store.js';

const log = logger('agent-uploads');

/** The upload address, under `/api`: the token in the path. */
export const AGENT_UPLOAD_ROUTE = '/agent/uploads/:token';

/**
 * The same address with the token in the `x-upload-token` HEADER instead of
 * the path. A token in a URL is a credential in a place that keeps copies (an
 * access log, a shell history); this spelling keeps it out of them.
 */
export const AGENT_UPLOAD_HEADER_ROUTE = '/agent/uploads';

/**
 * Whether `path` is an upload route, and so must reach its handler with the
 * body still a STREAM: a part sent with a JSON content-type would otherwise be
 * drained by the app's global `express.json()` before it is stored.
 * Case-insensitive, because Express routing is.
 */
export function isAgentUploadRawBodyPath(path: string): boolean {
  const lower = path.toLowerCase().replace(/\/+$/, '');
  return lower === '/api/agent/uploads' || lower.startsWith('/api/agent/uploads/');
}

export interface AgentUploadRouteDeps {
  uploads: AgentUploadStore;
}

/**
 * The upload address and the space's part addresses: the endpoints on this
 * server authenticated by an upload token and nothing else.
 *
 * - `GET /api/agent/uploads/:token?from=<n>&count=<m>` answers a page of the
 *   parts' addresses. For a file kept in the bucket they are the bucket's
 *   own, and the bytes never pass through this server.
 * - `PUT /api/agent/uploads/:token/parts/:part` takes one part of a file kept
 *   in the space, as the request's whole body.
 * - `DELETE /api/agent/uploads` with the token in `x-upload-token` gives the
 *   token up unapplied, with what was sent.
 *
 * Nothing here resolves a workspace or writes into one: `apply_file_upload`
 * lands the file, under every rule of a write. A token that is unknown, spent,
 * expired or someone else's gets one 404 that says which of those it was:
 * none of them.
 */
export function createAgentUploadRoutes(deps: AgentUploadRouteDeps): express.Router {
  const router = express.Router();
  const { uploads } = deps;

  const answer = (res: express.Response, err: unknown, what: string): void => {
    if (err instanceof UploadTokenError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    // The detail stays in the log: a filesystem or storage error quotes paths and addresses the caller is told nothing else about.
    log.error(`${what} failed:`, { err });
    res.status(500).json({ error: `${what} failed` });
  };

  const page: express.RequestHandler = async (req, res) => {
    try {
      const from = numberOf(req.query.from, 1);
      const count = numberOf(req.query.count, PART_PAGE_MAX);
      res.json(await uploads.partsPage(tokenOf(req), from, count));
    } catch (err) {
      answer(res, err, 'Reading the part addresses');
    }
  };
  router.get(AGENT_UPLOAD_ROUTE, page);
  router.get(AGENT_UPLOAD_HEADER_ROUTE, page);

  router.put(`${AGENT_UPLOAD_ROUTE}/parts/:part`, async (req, res) => {
    try {
      const part = Number(req.params.part);
      res.json(await uploads.receivePart(tokenOf(req), part, req));
    } catch (err) {
      answer(res, err, 'Receiving the part');
    }
  });

  router.delete(AGENT_UPLOAD_HEADER_ROUTE, async (req, res) => {
    try {
      await uploads.discard(tokenOf(req));
      res.status(204).end();
    } catch (err) {
      answer(res, err, 'Discarding the upload');
    }
  });

  return router;
}

/** A positive whole number from a query value, or `fallback` when none is given. */
function numberOf(value: unknown, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new UploadTokenError('`from` and `count` are whole numbers from 1.', 400);
  return n;
}

/**
 * The token the sender presented: the `:token` path segment, or the
 * `x-upload-token` header on the bare address. The path wins when both are
 * there. None answers the empty string, which gets the one refusal.
 */
function tokenOf(req: express.Request): string {
  const inPath = req.params.token;
  if (typeof inPath === 'string' && inPath.trim() !== '') return inPath.trim();
  const header = req.headers['x-upload-token'];
  if (typeof header === 'string' && header.trim() !== '') return header.trim();
  return '';
}
