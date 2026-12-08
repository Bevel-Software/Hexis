import express from 'express';
import { logger } from '../../../shared/logging.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { AdminActionKind, IAdminActionLog } from '../../audit/index.js';
import { pgErrorCode } from '../../database/index.js';
import '../../auth/index.js'; // Express Request augmentation
import {
  AppNameInvalidError,
  AppRegistrationNotFoundError,
  NoEncryptionKeyError,
  RedirectUrlInvalidError,
  type AppRegistration,
  type IAppRegistrationsService,
} from './app-registrations.service.js';
import type { McpAuthSetupValues } from './mcp-auth-router.js';

const log = logger('app-registrations');

/** Each action's server-log word, and the kind the Audit log records it as. */
const RECORDED_AS = {
  register: 'app_registration.registered',
  extend: 'app_registration.extended',
  'new-secret': 'app_registration.secret_replaced',
  remove: 'app_registration.removed',
} as const satisfies Record<string, AdminActionKind>;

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
  /** The Audit log's record of what admins did. */
  adminActions: Pick<IAdminActionLog, 'recordAdminAction'>;
}): express.Router {
  const { service, adminAccess, setup, adminActions } = deps;
  const router = express.Router();

  const requireAdmin: express.RequestHandler = async (req, res, next) => {
    if (!(await adminAccess.isAdmin(req.userEmail))) {
      res.status(403).json({ error: 'Admins only' });
      return;
    }
    next();
  };

  /**
   * A successful action, recorded twice: one server-log line (who, what, which
   * client), and one entry in the Audit log's admin actions, awaited so the
   * page shows it as soon as the admin's answer arrives. Never the secret:
   * neither takes one. The log line names the admin by their user id, as the
   * other admin actions' lines name theirs: log lines carry no names or
   * email addresses. `name` is the registered app's, not a person's.
   */
  const record = async (
    req: express.Request,
    action: keyof typeof RECORDED_AS,
    r: Pick<AppRegistration, 'clientId' | 'name'>,
  ) => {
    log.info('app registration:', { action, actorUserId: req.userId, clientId: r.clientId, name: r.name });
    await adminActions.recordAdminAction({
      actorUserId: req.userId!,
      action: RECORDED_AS[action],
      target: { id: r.clientId, label: r.name },
    });
  };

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
    const code = pgErrorCode(err);
    log.error(`${what} failed:`, { error: err instanceof Error ? err.name : typeof err, ...(code ? { code } : {}) });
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
    try {
      // Each field refused with its own error, as the service refuses a bad value of it.
      if (typeof body.name !== 'string') throw new AppNameInvalidError();
      if (body.redirectUrl != null && typeof body.redirectUrl !== 'string') throw new RedirectUrlInvalidError();
      const issued = await service.register({ name: body.name, redirectUrl: body.redirectUrl });
      await record(req, 'register', issued.registration);
      res.status(201).json(issued);
    } catch (err) {
      fail(res, err, 'register the app');
    }
  });

  router.post('/admin/app-registrations/:clientId/extend', requireAdmin, async (req, res) => {
    try {
      const registration = await service.extend(String(req.params.clientId));
      await record(req, 'extend', registration);
      res.json({ registration });
    } catch (err) {
      fail(res, err, 'extend the secret');
    }
  });

  router.post('/admin/app-registrations/:clientId/secret', requireAdmin, async (req, res) => {
    try {
      const issued = await service.replaceSecret(String(req.params.clientId));
      await record(req, 'new-secret', issued.registration);
      res.json(issued);
    } catch (err) {
      fail(res, err, 'issue a new secret');
    }
  });

  router.delete('/admin/app-registrations/:clientId', requireAdmin, async (req, res) => {
    try {
      const registration = await service.remove(String(req.params.clientId));
      await record(req, 'remove', registration);
      res.json({ status: 'removed' });
    } catch (err) {
      fail(res, err, 'remove the registration');
    }
  });

  return router;
}
