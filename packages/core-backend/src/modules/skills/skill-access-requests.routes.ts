import express from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('skills');
import '../auth/index.js'; // Express Request.userId / userEmail augmentation
import type { AuthUser } from '@bevel-software/platform-shared';
import type { IAccessRequests } from '../access/index.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { domainErrorBody } from '../../shared/http-errors.js';
import { placesOfFirstRepository, type CataloguePlaces } from '../spaces/index.js';
import type { ISkillService } from './skills.contract.js';

/**
 * A skill page's "Request write access": someone who can read a skill asks
 * to edit it, and whoever may change the skill folder's rules answers. The
 * requests are the shared ones (`AccessRequestsService`), so a request made
 * here and one made on the same folder in the Manage access dialog are one.
 * A skill the caller cannot read answers as one that is not there.
 */
export function createSkillAccessRequestRoutes(deps: {
  skillService: ISkillService;
  requests: IAccessRequests;
  resolveUser: (req: express.Request) => Promise<AuthUser | null>;
  /** Where each skill's folder is kept and judged. */
  places?: Pick<CataloguePlaces, 'ask'>;
  /** The workspace asked in when `places` is not given. */
  defaultWorkspaceId: () => string;
}): express.Router {
  const { skillService, requests, resolveUser } = deps;
  const places = deps.places ?? placesOfFirstRepository(deps.defaultWorkspaceId);
  const router = express.Router();

  async function readableSkill(
    req: express.Request,
    res: express.Response,
  ): Promise<{ user: AuthUser; folder: string; name: string } | null> {
    const user = await resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Unauthenticated' });
      return null;
    }
    const name = String(req.params.name);
    const skill = (await skillService.listSkills(user.email)).find((s) => s.name === name);
    if (!skill) {
      res.status(404).json({ error: 'Unknown skill', kind: 'unknown-skill' });
      return null;
    }
    return { user, folder: skill.path, name };
  }

  const mayAnswer = (user: AuthUser, folder: string): Promise<boolean> =>
    places.ask(folder, (wsId, path) => requests.mayAnswer(wsId, user.email, path), false);

  router.post('/skills/:name/access-request', async (req, res) => {
    try {
      const ctx = await readableSkill(req, res);
      if (!ctx) return;
      if (await mayAnswer(ctx.user, ctx.folder)) {
        res.status(409).json({ error: 'You can already edit this skill', kind: 'already-writable' });
        return;
      }
      const opened = await places.ask<{ id: string } | null>(
        ctx.folder,
        (wsId, path) => requests.open({ user: ctx.user, workspaceId: wsId, path, verb: 'write' }),
        null,
      );
      if (!opened) {
        res.status(503).json({ error: 'This skill cannot be reached right now. Try again in a moment.' });
        return;
      }
      res.json({ ok: true, id: opened.id });
    } catch (err) {
      if (err instanceof VersionControlDomainError) {
        res.status(err.status).json(domainErrorBody(err));
        return;
      }
      log.error('failed to open an access request:', { err });
      res.status(500).json({ error: 'Failed to request access' });
    }
  });

  router.get('/skills/:name/access-requests', async (req, res) => {
    try {
      const ctx = await readableSkill(req, res);
      if (!ctx) return;
      if (!(await mayAnswer(ctx.user, ctx.folder))) {
        res.json({ requests: [] });
        return;
      }
      const rows = await places.ask(ctx.folder, (wsId, path) => requests.list(wsId, path), []);
      // The same row the access routes answer: what is asked for is its `level`.
      res.json({ requests: rows.map(({ verb, ...rest }) => ({ ...rest, level: verb })) });
    } catch (err) {
      log.error('failed to list access requests:', { err });
      res.status(500).json({ error: 'Failed to list access requests' });
    }
  });

  const answer = (verdict: 'approved' | 'declined') => async (req: express.Request, res: express.Response) => {
    try {
      const ctx = await readableSkill(req, res);
      if (!ctx) return;
      const done =
        (await mayAnswer(ctx.user, ctx.folder)) &&
        (await places.ask(ctx.folder, (wsId, path) => requests.decide(ctx.user, wsId, path, String(req.params.requestId), verdict), false));
      if (!done) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.json({ ok: true, state: verdict });
    } catch (err) {
      if (err instanceof VersionControlDomainError) {
        res.status(err.status).json(domainErrorBody(err));
        return;
      }
      log.error('failed to answer an access request:', { err });
      res.status(500).json({ error: 'Failed to update the request' });
    }
  };
  router.post('/skills/:name/access-requests/:requestId/approve', answer('approved'));
  router.post('/skills/:name/access-requests/:requestId/decline', answer('declined'));

  return router;
}
