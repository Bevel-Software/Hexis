import express from 'express';
import { logger } from '../../shared/logging.js';
import type { IAdminAccessService } from '../admin/index.js';
import { TokenNotFoundError } from '../tool-auth/index.js';
import type { IExternalApiKeyService } from '../tool-auth/index.js';
import {
  AuditPrincipalNotFoundError,
  InvalidCursorError,
  isUuid,
  parsePagePrincipalId,
  type AuditPrincipalRef,
  type IAdminActionLog,
  type IAgentAuditService,
} from './audit.contract.js';
import { MAX_EVENT_PAGE } from './agent-audit.service.js';
import '../auth/index.js'; // Express Request augmentation (req.userId / req.userEmail)

const log = logger('audit');

const DEFAULT_EVENT_PAGE = 50;
/** The page shows twenty admin actions at a time. */
const DEFAULT_ADMIN_ACTION_PAGE = 20;

/**
 * The Audit log's routes, JWT-only (mounted behind the session middleware):
 *
 *   GET    /api/audit/principals?scope=me|all           — agents, keys and pages, with owners and event counts
 *   GET    /api/audit/principals/:kind/:id/events        — one principal's events, newest first, cursor-paged
 *   GET    /api/audit/admin-actions                      — what admins did to app registrations (admins only)
 *   DELETE /api/audit/agents/:id                         — revoke an agent (owner or admin)
 *   DELETE /api/audit/keys/:id                           — revoke a key (owner or admin)
 *
 * Everyone may read and revoke their OWN rows; `scope=all` and anyone else's
 * rows are admins' (per request, through {@link IAdminAccessService}). Both
 * revokes are recorded as the owner's or an admin's doing, so the owner's
 * page can say which. Keys keep their existing per-user and admin routes;
 * the one here exists so the page has a single client for both kinds.
 */
export function createAuditRoutes(
  audit: IAgentAuditService & Pick<IAdminActionLog, 'listAdminActions'>,
  keys: Pick<IExternalApiKeyService, 'revoke' | 'revokeAny'>,
  adminAccess: IAdminAccessService,
): express.Router {
  const router = express.Router();

  const isAdmin = (req: express.Request) => adminAccess.isAdmin(req.userEmail);

  /** The principal named by the URL, or null when it names none (a malformed id is a not-found, not a 500). */
  const principalOf = (req: express.Request): AuditPrincipalRef | null => {
    const kind = String(req.params.kind);
    const id = String(req.params.id);
    if (kind === 'page') return parsePagePrincipalId(id) ? { kind, id } : null;
    if ((kind !== 'key' && kind !== 'agent') || !isUuid(id)) return null;
    return { kind, id };
  };

  /**
   * Whether the caller may read `principal`'s events: its owner, or an admin.
   * False both when there is no such principal and when it is someone else's,
   * so the refusal does not tell a member which of another person's pages,
   * agents or keys exist.
   */
  const mayRead = async (req: express.Request, principal: AuditPrincipalRef): Promise<boolean> => {
    const owner = await audit.ownerOf(principal);
    if (owner === null) return false;
    if (owner === req.userId) return true;
    return isAdmin(req);
  };

  /** A page size from the query: a positive number, clamped; anything else the default. */
  const limitOf = (req: express.Request, fallback: number): number => {
    const raw = Number(req.query.limit);
    return Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_EVENT_PAGE) : fallback;
  };
  const beforeOf = (req: express.Request): string | undefined =>
    typeof req.query.before === 'string' && req.query.before ? req.query.before : undefined;

  router.get('/audit/principals', async (req, res) => {
    try {
      const all = req.query.scope === 'all';
      if (all && !(await isAdmin(req))) {
        res.status(403).json({ error: 'Admins only' });
        return;
      }
      const principals = await audit.listPrincipals(all ? 'all' : { userId: req.userId! });
      res.json({ principals });
    } catch (err) {
      log.error('list principals failed:', { err });
      res.status(500).json({ error: 'Failed to load the audit log' });
    }
  });

  router.get('/audit/principals/:kind/:id/events', async (req, res) => {
    const principal = principalOf(req);
    if (!principal) {
      res.status(404).json({ error: 'No such agent, key or page' });
      return;
    }
    try {
      if (!(await mayRead(req, principal))) {
        res.status(404).json({ error: 'No such agent, key or page' });
        return;
      }
      res.json(await audit.listEvents(principal, { before: beforeOf(req), limit: limitOf(req, DEFAULT_EVENT_PAGE) }));
    } catch (err) {
      if (err instanceof InvalidCursorError) {
        res.status(400).json({ error: 'Invalid cursor — reload the events from the start' });
        return;
      }
      log.error('list events failed:', { err });
      res.status(500).json({ error: 'Failed to load events' });
    }
  });

  router.get('/audit/admin-actions', async (req, res) => {
    try {
      // Refused before anything is read: what an admin did is for admins.
      if (!(await isAdmin(req))) {
        res.status(403).json({ error: 'Admins only' });
        return;
      }
      res.json(await audit.listAdminActions({ before: beforeOf(req), limit: limitOf(req, DEFAULT_ADMIN_ACTION_PAGE) }));
    } catch (err) {
      if (err instanceof InvalidCursorError) {
        res.status(400).json({ error: 'Invalid cursor — reload the admin actions from the start' });
        return;
      }
      // The read binds only the cursor and the page size, so the error is
      // logged whole, as the routes beside it log theirs.
      log.error('list admin actions failed:', { err });
      res.status(500).json({ error: 'Failed to load the admin actions' });
    }
  });

  router.delete('/audit/agents/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!isUuid(id)) {
      res.status(404).json({ error: 'No such agent' });
      return;
    }
    try {
      // Own connection: the owner's revoke, recorded as theirs — an admin
      // cutting off their OWN agent disconnected it, and the row must not
      // tell them an admin took it. Anyone else's: only an admin may, and it
      // is recorded as an admin's so the owner is told. Same order as keys.
      const owner = await audit.ownerOf({ kind: 'agent', id });
      if (owner === req.userId) {
        await audit.revokeConnection(id, 'owner', req.userId!);
      } else if (await isAdmin(req)) {
        await audit.revokeConnection(id, 'admin');
        log.info('revoke audit:', { action: 'admin-revoke-agent', actorUserId: req.userId, connectionId: id });
      } else {
        res.status(owner === null ? 404 : 403).json({ error: owner === null ? 'No such agent' : 'Not yours' });
        return;
      }
      res.json({ status: 'revoked' });
    } catch (err) {
      if (err instanceof AuditPrincipalNotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      log.error('revoke agent failed:', { err });
      res.status(500).json({ error: 'Failed to revoke this agent' });
    }
  });

  router.delete('/audit/keys/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!isUuid(id)) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }
    try {
      const admin = await isAdmin(req);
      // Own key: the owner's revoke (recorded as theirs). Anyone else's: only
      // an admin may, and it is recorded as an admin's so the owner is told.
      const owner = await audit.ownerOf({ kind: 'key', id });
      if (owner === req.userId) {
        await keys.revoke(id, req.userId!);
      } else if (admin) {
        await keys.revokeAny(id);
        log.info('revoke audit:', { action: 'admin-revoke-key', actorUserId: req.userId, tokenId: id });
      } else {
        res.status(owner === null ? 404 : 403).json({ error: owner === null ? 'Token not found' : 'Not yours' });
        return;
      }
      res.json({ status: 'revoked' });
    } catch (err) {
      if (err instanceof TokenNotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      log.error('revoke key failed:', { err });
      res.status(500).json({ error: 'Failed to revoke this key' });
    }
  });

  return router;
}
