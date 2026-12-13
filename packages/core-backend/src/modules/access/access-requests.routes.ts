import express from 'express';
import type { AuthUser } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';
import type { AuthService } from '../auth/index.js';
import type { IAccessControl } from './access-control.interface.js';
import { AccessMutationError, type TargetKind } from './access-mutation.service.js';
import { toHttpError as sharedToHttpError } from './admin-route-helpers.js';
import { REQUEST_NOTE_MAX, type IAccessRequests } from './access-requests.service.js';
import '../auth/index.js'; // Express Request.userId augmentation

const log = logger('access.request');

/** The levels the Manage access dialog can ask for. `owner` covers `write`. */
const REQUEST_LEVELS = ['write', 'owner'] as const;
type RequestLevel = (typeof REQUEST_LEVELS)[number];

/**
 * The Manage access dialog's requests: ask for access to an item one can
 * read, see one's own request, and, for whoever may change the item's rules,
 * list and answer the pending ones. A request is about the item on the main
 * branch, whichever branch the caller is looking at.
 */
export function createAccessRequestRoutes(deps: {
  accessControl: Pick<IAccessControl, 'canRead'>;
  requests: IAccessRequests;
  authService: AuthService;
  kbDirName: string;
}): express.Router {
  const { accessControl, requests, authService, kbDirName } = deps;
  const router = express.Router({ mergeParams: true });

  async function requireUser(req: express.Request, res: express.Response): Promise<AuthUser | null> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthenticated' });
      return null;
    }
    const user = await authService.getUserById(req.userId);
    if (!user) {
      res.status(401).json({ error: 'User not found' });
      return null;
    }
    return user;
  }

  function toRepoRelative(p: string): string {
    const prefix = `${kbDirName}/`;
    if (p === kbDirName) return '';
    return p.startsWith(prefix) ? p.slice(prefix.length) : p;
  }

  function assertSafeTarget(repoRelTarget: string, kind: TargetKind): void {
    if (kind === 'file' && !repoRelTarget) throw new AccessMutationError('file path is required');
    if (
      repoRelTarget.startsWith('/') ||
      repoRelTarget.includes('\\') ||
      repoRelTarget.includes('\0') ||
      repoRelTarget.split('/').some((s) => s === '..' || s === '.')
    ) {
      throw new AccessMutationError('path must stay inside the KB repo');
    }
  }

  /** The caller and the item asked about. An item the caller cannot read answers as one that is not there. */
  async function resolveTarget(
    req: express.Request,
    res: express.Response,
    rawPath: unknown,
    rawKind: unknown,
  ): Promise<{ user: AuthUser; path: string; kind: TargetKind; wsId: string } | null> {
    const user = await requireUser(req, res);
    if (!user) return null;
    const wsId = String(req.params.id);
    if (typeof rawPath !== 'string') {
      res.status(400).json({ error: 'path is required', kind: 'access-error' });
      return null;
    }
    const kind: TargetKind = rawKind === 'folder' ? 'folder' : 'file';
    const path = toRepoRelative(rawPath);
    try {
      assertSafeTarget(path, kind);
    } catch (err) {
      const { status, body } = sharedToHttpError(err, 'access');
      res.status(status).json(body);
      return null;
    }
    if (!(await accessControl.canRead(wsId, user.email, path))) {
      res.status(404).json({ error: 'Not found', kind: 'unknown-target' });
      return null;
    }
    return { user, path, kind, wsId };
  }

  // POST /api/workspace/:id/access/request  { path, kind, level, note? }
  router.post('/workspace/:id/access/request', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ctx = await resolveTarget(req, res, body.path, body.kind);
    if (!ctx) return;
    try {
      const level = body.level;
      if (typeof level !== 'string' || !(REQUEST_LEVELS as readonly string[]).includes(level)) {
        throw new AccessMutationError('level must be "write" or "owner"');
      }
      if (typeof body.note !== 'undefined' && typeof body.note !== 'string') throw new AccessMutationError('note must be text');
      const note = typeof body.note === 'string' ? body.note : '';
      if (note.length > REQUEST_NOTE_MAX) throw new AccessMutationError(`A note can be at most ${REQUEST_NOTE_MAX} characters.`);
      if (await requests.mayAnswer(ctx.wsId, ctx.user.email, ctx.path)) {
        throw new AccessMutationError(`You can already change who can use this ${ctx.kind}.`, 409, { kind: 'already-writable' });
      }
      const opened = await requests.open({ user: ctx.user, workspaceId: ctx.wsId, path: ctx.path, verb: level as RequestLevel, note });
      res.json({ ok: true, state: 'pending', id: opened.id, level: opened.verb });
    } catch (err) {
      const { status, body: errBody } = sharedToHttpError(err, 'access');
      if (status >= 500) log.error('failed to open an access request:', { err });
      res.status(status).json(errBody);
    }
  });

  // GET /api/workspace/:id/access/request?path=&kind=   the caller's own request
  router.get('/workspace/:id/access/request', async (req, res) => {
    const ctx = await resolveTarget(req, res, req.query.path, req.query.kind);
    if (!ctx) return;
    try {
      const status = await requests.status(ctx.user, ctx.wsId, ctx.path);
      res.json({ state: status.state, ...(status.verb ? { level: status.verb } : {}), ...(status.id ? { id: status.id } : {}) });
    } catch (err) {
      log.error('failed to read an access request:', { err });
      res.status(500).json({ error: 'Failed to read the request' });
    }
  });

  // GET /api/workspace/:id/access/requests?path=&kind=   the pending requests, for whoever may answer
  router.get('/workspace/:id/access/requests', async (req, res) => {
    const ctx = await resolveTarget(req, res, req.query.path, req.query.kind);
    if (!ctx) return;
    try {
      if (!(await requests.mayAnswer(ctx.wsId, ctx.user.email, ctx.path))) {
        res.json({ requests: [] });
        return;
      }
      res.json({ requests: (await requests.list(ctx.wsId, ctx.path)).map(({ verb, ...rest }) => ({ ...rest, level: verb })) });
    } catch (err) {
      log.error('failed to list access requests:', { err });
      res.status(500).json({ error: 'Failed to list access requests' });
    }
  });

  // POST /api/workspace/:id/access/requests/:requestId/approve|decline  { path, kind }
  const answer = (verdict: 'approved' | 'declined') => async (req: express.Request, res: express.Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ctx = await resolveTarget(req, res, body.path, body.kind);
    if (!ctx) return;
    try {
      if (!(await requests.mayAnswer(ctx.wsId, ctx.user.email, ctx.path))) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      if (!(await requests.decide(ctx.user, ctx.wsId, ctx.path, String(req.params.requestId), verdict))) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.json({ ok: true, state: verdict });
    } catch (err) {
      const { status, body: errBody } = sharedToHttpError(err, 'access');
      if (status >= 500) log.error('failed to answer an access request:', { err });
      res.status(status).json(errBody);
    }
  };
  router.post('/workspace/:id/access/requests/:requestId/approve', answer('approved'));
  router.post('/workspace/:id/access/requests/:requestId/decline', answer('declined'));

  return router;
}
