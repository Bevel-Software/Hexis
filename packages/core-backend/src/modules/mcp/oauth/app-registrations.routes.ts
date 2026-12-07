import express from 'express';
import { logger } from '../../../shared/logging.js';
import type { IAdminAccessService } from '../../admin/index.js';
import '../../auth/index.js'; // Express Request augmentation
import {
  APP_NAME_MAX,
  AppNameInvalidError,
  AppRegistrationNotFoundError,
  NoEncryptionKeyError,
  RedirectUrlInvalidError,
  type AppRegistration,
  type IAppRegistrationsService,
} from './app-registrations.service.js';
import type { McpAuthSetupValues } from './mcp-auth-router.js';

const log = logger('app-registrations');

/**
 * The Deployment page's "App registrations" row: the clients that sign in
 * with a client ID and secret (Microsoft Copilot's kind), and the four things
 * an admin does to them. Admins only, on every route.
 *
 * A secret leaves the server in exactly two answers, Register and New
 * secret, and in nothing else: not the list, not a log line, not an error.
 */
export function createAppRegistrationsRoutes(deps: {
  service: IAppRegistrationsService;
  adminAccess: IAdminAccessService;
  setup: McpAuthSetupValues;
}): express.Router {
  const { service, adminAccess, setup } = deps;
  const router = express.Router();

  const requireAdmin: express.RequestHandler = async (req, res, next) => {
    if (!(await adminAccess.isAdmin(req.userEmail))) {
      res.status(403).json({ error: 'Admins only' });
      return;
    }
    next();
  };

  /** One line per action: who, what, which client. Never the secret. */
  const record = (req: express.Request, action: string, r: Pick<AppRegistration, 'clientId' | 'name'>) =>
    log.info('app registration:', { admin: req.userEmail, action, clientId: r.clientId, name: r.name });

  /** The answer for a refusal the service names; anything else is a 500 with a fixed message. */
  const fail = (res: express.Response, err: unknown, what: string) => {
    if (err instanceof AppRegistrationNotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof NoEncryptionKeyError) {
      res.status(409).json({ error: err.message, kind: 'no-encryption-key' });
      return;
    }
    if (err instanceof RedirectUrlInvalidError) {
      res.status(400).json({ error: err.message, field: 'redirectUrl' });
      return;
    }
    if (err instanceof AppNameInvalidError) {
      res.status(400).json({ error: err.message, field: 'name' });
      return;
    }
    // The error's kind and code only: a driver error's message quotes the
    // statement and its parameters, which for these writes is the secret.
    const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
    log.error(`${what} failed:`, { error: err instanceof Error ? err.name : typeof err, ...(typeof code === 'string' ? { code } : {}) });
    res.status(500).json({ error: `Could not ${what}` });
  };

  router.get('/admin/app-registrations', requireAdmin, async (_req, res) => {
    try {
      res.json({ registrations: await service.list(), setup });
    } catch (err) {
      fail(res, err, 'load the app registrations');
    }
  });

  router.post('/admin/app-registrations', requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as { name?: unknown; redirectUrl?: unknown };
    if (typeof body.name !== 'string' || (body.redirectUrl != null && typeof body.redirectUrl !== 'string')) {
      res.status(400).json({ error: `Enter a name of at most ${APP_NAME_MAX} characters`, field: 'name' });
      return;
    }
    try {
      const issued = await service.register({ name: body.name, redirectUrl: body.redirectUrl as string | null | undefined });
      record(req, 'register', issued.registration);
      res.status(201).json(issued);
    } catch (err) {
      fail(res, err, 'register the app');
    }
  });

  router.post('/admin/app-registrations/:clientId/extend', requireAdmin, async (req, res) => {
    try {
      const registration = await service.extend(String(req.params.clientId));
      record(req, 'extend', registration);
      res.json({ registration });
    } catch (err) {
      fail(res, err, 'extend the secret');
    }
  });

  router.post('/admin/app-registrations/:clientId/secret', requireAdmin, async (req, res) => {
    try {
      const issued = await service.replaceSecret(String(req.params.clientId));
      record(req, 'new-secret', issued.registration);
      res.json(issued);
    } catch (err) {
      fail(res, err, 'issue a new secret');
    }
  });

  router.delete('/admin/app-registrations/:clientId', requireAdmin, async (req, res) => {
    try {
      const registration = await service.remove(String(req.params.clientId));
      record(req, 'remove', registration);
      res.json({ status: 'removed' });
    } catch (err) {
      fail(res, err, 'remove the registration');
    }
  });

  return router;
}
