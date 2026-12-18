import express, { type RequestHandler } from 'express';
import type { KbLayout } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';

const log = logger('agent-instructions');
import { composeAgentInstructions } from './compose.js';
import type { AgentDescription, AgentPreambleReader } from './description.js';
import '../auth/index.js'; // Express Request augmentation (req.userId, req.userEmail)

/**
 * The agent-facing instructions route, mounted on the tools router beside
 * `GET /agent/all-tools` and behind the same `manualAuth` (a connection key,
 * an internal token or a browser JWT):
 *
 *   GET /agent/instructions   the composed text both channels are built from,
 *                             as the composer returns it. The local `hexis-mcp`
 *                             bridge reads it at startup; the External agent
 *                             access card reads it to show what agents get.
 *
 * The hosted proxy does NOT call it: it composes in-process while building
 * each request's server (see `McpService.createRequestServer`).
 * `Cache-Control: no-store` because the text is privileged: it is told to
 * every agent whatever their access, and may name folders the caller cannot
 * open. A reader throw is a 500, never an empty description, so the
 * caller's own fallback decides what to send.
 */
export function createAgentInstructionsRoutes(
  manualAuth: RequestHandler,
  readPreamble: AgentPreambleReader,
  /**
   * The layout in effect: the shared file rules spell the root folders by
   * the names a deployment saved. Optional so a construction with no layout
   * in hand gets the default layout.
   */
  kbLayout?: () => KbLayout,
  /**
   * The default branch in effect, which the shared file rules name as the
   * branch people read. Optional like the layout: without it the rules name
   * no branch.
   */
  defaultBranch?: () => string,
): express.Router {
  const router = express.Router();

  router.get('/agent/instructions', manualAuth, async (_req, res) => {
    // Set before the read, so a failure answer is no more cacheable than a
    // successful one: the contract is on the route, not on the happy path.
    res.setHeader('Cache-Control', 'no-store');
    try {
      res.json(composeAgentInstructions(await readPreamble(), kbLayout?.(), defaultBranch?.()));
    } catch (err) {
      log.error('reading the agent description failed:', { err });
      res.status(500).json({ error: 'Failed to read the agent instructions' });
    }
  });

  return router;
}

/**
 * The admin's editor of the deployment's own description, mounted behind the
 * application's session like the other deployment settings:
 *
 *   GET /setup/agent-description   the text as saved
 *   PUT /setup/agent-description   save it (`source`), only while the saved
 *                                  text is still `ifMatch` when that is sent
 *
 * Admins only. An agent's credential does not reach these: the text is told
 * to every agent, and is a person's to write.
 */
export function createAgentDescriptionRoutes(deps: {
  isAdmin: (email: string | undefined) => Promise<boolean>;
  description: AgentDescription;
}): express.Router {
  const router = express.Router();
  const adminOnly: RequestHandler = async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!(await deps.isAdmin(req.userEmail))) {
      res.status(403).json({ error: 'Admins only' });
      return;
    }
    next();
  };

  router.get('/setup/agent-description', adminOnly, (_req, res) => {
    res.json({ source: deps.description.read() });
  });

  router.put('/setup/agent-description', adminOnly, async (req, res) => {
    const body = (req.body ?? {}) as { source?: unknown; ifMatch?: unknown };
    if (typeof body.source !== 'string' || (body.ifMatch !== undefined && typeof body.ifMatch !== 'string')) {
      res.status(400).json({ error: '`source` is the text to save; `ifMatch`, when sent, is the text it replaces.' });
      return;
    }
    try {
      const saved = await deps.description.save(body.source, req.userId ?? null, body.ifMatch);
      if (saved === 'changed') {
        res.status(409).json({ error: 'Somebody else changed the description meanwhile. Open the editor again to see it.', kind: 'description-changed' });
        return;
      }
      if (saved === 'too-long') {
        res.status(400).json({ error: 'The description is too long.', kind: 'description-too-long' });
        return;
      }
      res.json({ source: deps.description.read() });
    } catch (err) {
      log.error('saving the agent description failed:', { err });
      res.status(500).json({ error: 'Could not save the description.' });
    }
  });

  return router;
}
