import express from 'express';
import type { IAdminAccessService } from '../admin/index.js';
import type { DiagnosticsService } from './diagnostics.service.js';
import '../auth/index.js'; // Express Request augmentation

/**
 * `GET /api/admin/diagnostics`: one live snapshot of the process, the git
 * processes, the cache builds, the requests in flight, the SSE sessions and
 * the commit-worker lease. Admins only, gated per request as
 * `/admin/accounts` is. Read-only; it stores nothing and adds no role.
 */
export function createDiagnosticsRoutes(
  service: Pick<DiagnosticsService, 'snapshot'>,
  adminAccess: IAdminAccessService,
): express.Router {
  const router = express.Router();

  const requireAdmin: express.RequestHandler = async (req, res, next) => {
    if (!(await adminAccess.isAdmin(req.userEmail))) {
      res.status(403).json({ error: 'Admins only' });
      return;
    }
    next();
  };

  router.get('/admin/diagnostics', requireAdmin, (_req, res) => {
    res.json(service.snapshot());
  });

  return router;
}
