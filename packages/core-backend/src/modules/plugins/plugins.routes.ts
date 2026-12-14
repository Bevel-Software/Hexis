import express from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('plugins');
import '../auth/index.js'; // Express Request.userId / userEmail augmentation
import type { AuthUser } from '@bevel-software/platform-shared';
import type { IAccessControl, IAccessRequests } from '../access/index.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { domainErrorBody } from '../../shared/http-errors.js';
import type { CataloguePlaces } from '../spaces/index.js';
import { PluginProvisionError, type PluginProvisionService } from './plugin-provision.service.js';
import { argumentsRefusal } from '../tool-helpers/index.js';
import { connectionOf } from '../agent-scope/index.js';
import '../tool-auth/index.js'; // Express Request.toolAuth augmentation
import { PluginLinkError, type PluginLinksService } from './plugin-links.service.js';
import { PluginRenameError, type PluginRenameService } from './plugin-rename.service.js';
import type {
  PluginCatalogEntry,
  PluginSummary,
  IPluginIndexService,
} from './plugins.contract.js';

/**
 * Browser-facing (JWT) plugin routes, mounted behind `authMiddleware`:
 *
 *   GET    /api/plugins                            → { plugins: PluginSummary[] }
 *   DELETE /api/plugins/:name                      → { ok }          (owners)
 *   POST   /api/plugins/:name/join-request         → { ok, state, id }  (records it)
 *   GET    /api/plugins/:name/join-requests        → { requests }    (managers)
 *   POST   /api/plugins/:name/join-requests/:requestId/approve → { ok, state }
 *   POST   /api/plugins/:name/join-requests/:requestId/decline → { ok, state }
 *
 * Who is shown a plugin follows the access rules on its folder:
 *
 *   member   canRead on the plugin folder
 *   manager  canWrite on the folder, or an Admin who can read it
 *
 * A plugin the caller cannot read is listed locked, unless it is private
 * (its folder denies read to everyone and names only people). A private
 * plugin is absent from the response for everyone who cannot read it.
 *
 * A join request is a row. A manager approves or declines it, and an
 * approval gives the requester read on the plugin at once.
 *
 * Auth gating is explicit and uniform: `authMiddleware` at the mount, PLUS a
 * `req.userEmail` check in every handler (the skills-routes pattern) so a
 * middleware change can never silently un-gate one. Nothing here is reachable
 * with an agent connection key or a manual-auth bearer.
 */
/**
 * Answer the arguments-do-not-match refusal when the body does not match the
 * tool hosted at this route; `true` when it answered. A body that is not a
 * JSON object is refused here too, with the sentence `toolHandler` uses, so a
 * `null` or an array never reaches the handler as if it were `{}`.
 */
function refuseMismatchedArguments(req: express.Request, res: express.Response): boolean {
  const body: unknown = req.body === undefined ? {} : req.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return true;
  }
  const mismatch = argumentsRefusal(req.originalUrl, body as Record<string, unknown>, req.query);
  if (!mismatch) return false;
  res.status(mismatch.status).json({ ...mismatch.details, error: mismatch.message });
  return true;
}

/**
 * Answer the connection-scope refusal when the caller's connection was made
 * as a bot that is not offered `toolName`, or one that loads nothing; `true` when it answered.
 * These routes ARE the `create_plugin` and `my_plugin` tools but are not
 * hosted by `toolHandler`, so they ask the one policy it asks —
 * `ConnectionScope.platformToolRefusal` — and answer what it answers. A
 * session, or a key made as Myself, carries no connection and is never
 * refused.
 */
async function refuseOutsideConnectionScope(
  req: express.Request,
  res: express.Response,
  toolName: string,
): Promise<boolean> {
  const scope = connectionOf(req.toolAuth);
  const refusal = scope.platformToolRefusal(toolName);
  if (!refusal) return false;
  res.status(403).json(refusal);
  return true;
}

/**
 * The two doors through which plugin folders come to exist — ONE
 * implementation each, for the app and for agents alike:
 *
 *  - `POST /plugins` `{ name, parent? }` — a shared plugin. Any authenticated
 *    user may create one; that is the product model (making a plugin makes
 *    you the one who runs it), and the seeded access.md immediately fences
 *    the new folder off from everyone else. `parent` is a grouping folder
 *    below the plugins root to make it in. See `PluginProvisionService` for
 *    why this is an endpoint and not a write path.
 *  - `POST /plugins/personal` — the caller's own space, ensured (idempotent).
 *    The UI calls it lazily before the first personal-skill write; an agent
 *    calls it to learn where to put a person's skills.
 *  - `POST /knowledge/personal` — the caller's private knowledge folder,
 *    ensured the same way (`my_knowledge_folder`).
 *
 * Mounted apart from the other plugin routes, behind a gate that admits an
 * agent's connection key as well as a session (see `keyOrSessionAuth`):
 * the `create_plugin` and `my_plugin` tools are UTCP descriptions of these
 * very endpoints, not a second set. `resolveUser` reads the identity either
 * gate established.
 */
export function createPluginCreationRoutes(
  provision: Pick<PluginProvisionService, 'createPlugin' | 'ensurePersonalPlugin' | 'ensurePersonalKnowledgeFolder'>,
  /** Null for no identity; a refusal (one sentence) for a credential that may not act, answered as it is. */
  resolveUser: (req: express.Request) => Promise<AuthUser | { refused: string } | null>,
  /**
   * The caller's personal space of an app, made when they have none: its
   * name, which is the first part of every path into it. Absent: the routes
   * of the `my_knowledge_folder` and `my_plugin` tools are not mounted.
   */
  personalSpace?: (user: AuthUser, app: 'knowledge' | 'skills') => Promise<{ name: string; created: boolean }>,
): express.Router {
  const router = express.Router();

  /** The caller, or null once a 401 has been answered: the credential's own refusal when it has one. */
  const callerOf = async (req: express.Request, res: express.Response): Promise<AuthUser | null> => {
    const user = await resolveUser(req);
    if (user && !('refused' in user)) return user;
    res.status(401).json({ error: user ? user.refused : 'Unauthenticated' });
    return null;
  };

  router.post('/plugins', async (req, res) => {
    const user = await callerOf(req, res);
    if (!user) return;
    // These two routes ARE the `create_plugin` and `my_plugin` tools, so an
    // agent's call is checked against what those tools declare, exactly as a
    // route-hosted tool's is in `toolHandler`: a call that does not match, or
    // a connection whose agent does not list the tool, is refused before
    // anything is provisioned.
    if (await refuseOutsideConnectionScope(req, res, 'create_plugin')) return;
    if (refuseMismatchedArguments(req, res)) return;
    // `req.body` is undefined when no JSON body was sent at all — that is a
    // 400, not a destructuring crash.
    const { name, in: where } = (req.body ?? {}) as { name?: string; in?: unknown };
    if (typeof name !== 'string') {
      res.status(400).json({ error: 'name is required in body' });
      return;
    }
    // `in`: the Skills & Tools space to create in, or a folder of one
    // (`<Space>`, `<Space>/Teams`). Validated by the service, which owns
    // every rule about where a plugin may go.
    if (typeof where !== 'string') {
      res.status(400).json({ error: 'in is required in body: a Skills & Tools space, or a folder of one' });
      return;
    }
    try {
      const result = await provision.createPlugin(user, name, where);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof PluginProvisionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      log.error('create failed:', { err });
      res.status(500).json({ error: 'Failed to create the plugin' });
    }
  });

  router.post('/plugins/personal', async (req, res) => {
    const user = await callerOf(req, res);
    if (!user) return;
    // These two routes ARE the `create_plugin` and `my_plugin` tools, so an
    // agent's call is checked against what those tools declare, exactly as a
    // route-hosted tool's is in `toolHandler`: a call that does not match, or
    // a connection whose agent does not list the tool, is refused before
    // anything is provisioned.
    if (await refuseOutsideConnectionScope(req, res, 'my_plugin')) return;
    if (refuseMismatchedArguments(req, res)) return;
    try {
      res.json(await provision.ensurePersonalPlugin(user));
    } catch (err) {
      // The service's own refusals keep their status — a 503 for incomplete
      // discovery tells the caller to try again, which a 500 would not.
      if (err instanceof PluginProvisionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      log.error('personal-folder ensure failed:', { err });
      res.status(500).json({ error: 'Failed to prepare your personal folder' });
    }
  });

  // The `my_knowledge_folder` tool: the caller's personal Knowledge space,
  // made on first use (D123). The answer's `path` is the space's name, which
  // is where the file tools address it.
  // And the `my_plugin` tool: the caller's personal Skills & Tools space
  // (D121). Skills and `.tool` files go straight into it, so `skillsDir` is
  // the space itself.
  if (personalSpace) {
    const mount = (route: string, tool: string, app: 'knowledge' | 'skills') =>
      router.post(route, async (req, res) => {
        const user = await callerOf(req, res);
        if (!user) return;
        if (await refuseOutsideConnectionScope(req, res, tool)) return;
        if (refuseMismatchedArguments(req, res)) return;
        try {
          const space = await personalSpace(user, app);
          res.json(app === 'skills' ? { path: space.name, skillsDir: space.name, created: space.created } : { path: space.name, created: space.created });
        } catch (err) {
          if (err instanceof VersionControlDomainError) {
            res.status(err.status).json({ error: err.message });
            return;
          }
          log.error('personal space ensure failed:', { err });
          res.status(500).json({ error: 'Failed to prepare your personal space' });
        }
      });
    mount('/knowledge/personal-space', 'my_knowledge_folder', 'knowledge');
    mount('/plugins/personal-space', 'my_plugin', 'skills');
  }

  // The caller's private knowledge folder in the repository, ensured
  // (idempotent): what the app calls before the first item added under
  // "Personal" in the Knowledge tree, until that section shows the personal
  // space. The same door as the personal plugin's, under the knowledge root.
  router.post('/knowledge/personal', async (req, res) => {
    const user = await callerOf(req, res);
    if (!user) return;
    if (await refuseOutsideConnectionScope(req, res, 'my_knowledge_folder')) return;
    if (refuseMismatchedArguments(req, res)) return;
    try {
      res.json(await provision.ensurePersonalKnowledgeFolder(user));
    } catch (err) {
      if (err instanceof PluginProvisionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      log.error('personal knowledge folder ensure failed:', { err });
      res.status(500).json({ error: 'Failed to prepare your personal folder' });
    }
  });

  return router;
}

export function createPluginsRoutes(
  pluginIndex: IPluginIndexService,
  accessControl: IAccessControl,
  /** The requests to join a plugin: asked, listed and answered as rows. */
  requests: IAccessRequests,
  provision: PluginProvisionService,
  resolveUser: (req: express.Request) => Promise<AuthUser | null>,
  /** Where each plugin's folder is kept and judged. */
  places: CataloguePlaces,
  /** Optional: a host without the link machinery simply has no link routes. */
  links?: PluginLinksService,
  /** Optional: a host without it has no rename route. */
  rename?: PluginRenameService,
): express.Router {
  const router = express.Router();

  /**
   * Rename a plugin: its identifier, its display name, or both. The
   * manager's verb. An identifier change renames the plugin's permission
   * groups, so every rule that names one keeps naming it. See
   * `PluginRenameService`.
   *
   *   PATCH /api/plugins/:name  { name?, displayName? }  → { name, displayName }
   */
  if (rename) {
    router.patch('/plugins/:name', async (req, res) => {
      if (!req.userEmail) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      const user = await resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      const body = (req.body ?? {}) as { name?: unknown; displayName?: unknown };
      try {
        res.json(await rename.rename(user, String(req.params.name), { name: body.name, displayName: body.displayName }));
      } catch (err) {
        if (err instanceof PluginRenameError) {
          res.status(err.status).json({ error: err.message, ...err.payload });
          return;
        }
        if (err instanceof VersionControlDomainError) {
          res.status(err.status).json(domainErrorBody(err));
          return;
        }
        log.error('rename failed:', { err });
        res.status(500).json({ error: 'Failed to rename the plugin' });
      }
    });
  }

  /**
   * Linking shared skills — see `PluginLinksService` for the two-sided write.
   *
   *   POST   /api/plugins/:name/links          { skillPath }  → { root, skills }
   *   DELETE /api/plugins/:name/links?skillPath=              → { root, revoked }
   *   POST   /api/plugins/:name/links/repair   { skillPath }  → { root }
   *   POST   /api/plugins/:name/links/repair-all              → { repaired, skipped }
   *
   * Refusals carry a `kind` the UI branches on — `needs-skill-write` (409) is
   * the one that becomes "request write access".
   *
   * `repair-all` is the plugin PAGE's: it repairs every link of the plugin the
   * caller can, and reports what it could not. A caller who may not write the
   * plugin gets the same 404 every other link route gives them, so probing it
   * confirms nothing about a plugin they cannot see.
   */
  if (links) {
    /** The one refusal mapping every link route answers with. */
    const linkFailure = (res: express.Response, err: unknown) => {
      if (err instanceof PluginLinkError) {
        res.status(err.status).json({ error: err.message, ...err.payload });
        return;
      }
      if (err instanceof VersionControlDomainError) {
        res.status(err.status).json(domainErrorBody(err));
        return;
      }
      log.error('link operation failed:', { err });
      res.status(500).json({ error: 'Failed to update the plugin\'s links' });
    };
    const linkOp = async (
      req: express.Request,
      res: express.Response,
      op: (user: AuthUser, plugin: string, skillPath: string) => Promise<unknown>,
      skillPathOf: (req: express.Request) => unknown,
    ) => {
      if (!req.userEmail) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      const user = await resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      const skillPath = skillPathOf(req);
      if (typeof skillPath !== 'string' || !skillPath.trim()) {
        res.status(400).json({ error: 'skillPath is required' });
        return;
      }
      try {
        res.json(await op(user, String(req.params.name), skillPath));
      } catch (err) {
        linkFailure(res, err);
      }
    };
    const bodyPath = (req: express.Request) => ((req.body ?? {}) as { skillPath?: unknown }).skillPath;
    router.post('/plugins/:name/links', (req, res) => linkOp(req, res, (u, p, s) => links.link(u, p, s), bodyPath));
    router.post('/plugins/:name/links/repair', (req, res) =>
      linkOp(req, res, (u, p, s) => links.repair(u, p, s), bodyPath),
    );
    // No `skillPath`: this one is about the plugin, so it cannot ride `linkOp`.
    router.post('/plugins/:name/links/repair-all', async (req, res) => {
      if (!req.userEmail) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      const user = await resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      try {
        res.json(await links.repairAll(user, String(req.params.name)));
      } catch (err) {
        linkFailure(res, err);
      }
    });
    router.delete('/plugins/:name/links', (req, res) =>
      linkOp(req, res, (u, p, s) => links.unlink(u, p, s), (r) => r.query.skillPath),
    );
  }

  /** The folder-chain probe for MEMBERSHIP — the folder itself. */
  const memberProbe = (folder: string) => folder;

  const probesFor = (plugins: PluginCatalogEntry[]): string[] => [...new Set(plugins.flatMap((g) => g.folders.map(memberProbe)))];


  router.get('/plugins', async (req, res) => {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    try {
      // `?space=<id>`: one space's plugins. An id no space has lists nothing.
      const spaceId = typeof req.query.space === 'string' ? req.query.space : '';
      const inSpace = spaceId ? places.inSpace(spaceId) : () => true;
      const catalog = (await pluginIndex.catalog()).filter((g) => g.folders.some(inSpace));
      if (catalog.length === 0) {
        res.json({ plugins: [] });
        return;
      }
      // Each plugin is judged in the repository that holds its folder.
      const probes = probesFor(catalog);
      const [readable, writable, owned] = await Promise.all([
        places.judge(probes, (wsId, paths) => accessControl.canReadBatch(wsId, email, paths)),
        places.judge(probes, (wsId, paths) => accessControl.canWriteBatch(wsId, email, paths)),
        places.judge(probes, (wsId, paths) => accessControl.canOwnerBatch(wsId, email, paths)),
      ]);
      // Fail closed on every verdict: a path missing from the map is denied.
      const any = (map: Map<string, boolean>, g: PluginCatalogEntry, probe: (f: string) => string) =>
        g.folders.some((f) => map.get(probe(f)) === true);

      // The caller's own pending requests: what drives `hasRequested`. A
      // failed lookup must not take the listing down: it reads as nothing
      // requested, and the next load repairs it.
      let pending = new Map<string, { id: string }>();
      try {
        pending = await requests.pendingNodesOf(email);
      } catch (err) {
        log.warn(`join-request lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      const admin = await accessControl.isAdmin(email);

      const plugins: PluginSummary[] = [];
      for (const g of catalog) {
        const member = any(readable, g, memberProbe);
        // Who may change the plugin's rules: whoever may write it, and an Admin who may read it.
        // An Admin shut out of a private plugin (a personal one) is not told it is there.
        const manager = any(writable, g, memberProbe) || (admin && member);
        // The FOLDER verdict, owner-lists-only — the delete gate, mirrored
        // here so the UI shows the verb to exactly the people the DELETE
        // route will let through.
        const owner = any(owned, g, memberProbe);
        // A plugin that is not kept private is listed for everyone signed in, who may ask to join.
        if (!member && !manager && g.isPrivate) continue; // absent: fail closed
        // A request stands while it is pending. Once it is answered, the person may ask again.
        const nodeId = member ? null : await places.ask(g.folders[0], (wsId, folder) => requests.nodeIdAt(wsId, folder), null);
        const record = nodeId === null ? undefined : pending.get(nodeId);
        const requested = record !== undefined;
        plugins.push({
          name: g.name,
          displayName: g.displayName,
          folders: g.folders,
          linkedRoots: g.linkedRoots,
          canRead: member,
          canWrite: manager,
          isOwner: owner,
          linksAreManaged: g.linksAreManaged,
          skillCount: g.skillCount,
          toolCount: g.toolCount,
          brokenLinks: g.brokenLinks,
          owners: g.owners,
          writers: g.writers,
          readers: g.readers,
          isPrivate: g.isPrivate,
          warnings: g.warnings,
          hasRequested: requested,
          requestId: record?.id ?? null,
        });
      }
      res.json({ plugins });
    } catch (err) {
      log.error('failed to list plugins:', { err });
      res.status(500).json({ error: 'Failed to list plugins' });
    }
  });

  // `POST /plugins` and `POST /plugins/personal` — the creation doors — live
  // in `createPluginCreationRoutes` below, mounted behind a gate that admits
  // an agent's connection key as well as a session, since the same two
  // endpoints are what the `create_plugin` and `my_plugin` tools describe.

  /**
   * Delete a plugin — the OWNER's verb, and only theirs. Creating a plugin
   * makes you the one who runs it; deleting it is the other end of that same
   * promise, so the gate is the `owner` verdict on the folder. Only a grant
   * of `owner` gives it: someone who only writes the folder, and an Admin
   * who manages it through the floor, do not get it.
   *
   * Fail-closed like every other plugin surface: an unknown plugin and a plugin
   * the caller does not own answer IDENTICALLY, so probing the endpoint can
   * confirm nothing about what exists. The mechanism (park, one commit,
   * rollback on refusal) lives in `PluginProvisionService.deletePlugin`.
   */
  router.delete('/plugins/:name', async (req, res) => {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    try {
      const user = await resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      // By identity — the manifest name the catalog keys on.
      const plugin = (await pluginIndex.catalog()).find((g) => g.name === req.params.name);
      const ownerVerdicts = plugin
        ? await Promise.all(
            plugin.folders.map((f) =>
              places.ask(memberProbe(f), (wsId, folder) => accessControl.canOwner(wsId, email, folder), false),
            ),
          )
        : [];
      if (!plugin || !ownerVerdicts.some((v) => v === true)) {
        res.status(404).json({ error: 'Unknown plugin', kind: 'unknown-plugin' });
        return;
      }
      // Provisioning works on FOLDERS (it created one); the identity only
      // found the plugin.
      await provision.deletePlugin(user, plugin.folders[0]!);
      pluginIndex.invalidate();
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof PluginProvisionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      log.error('delete failed:', { err });
      res.status(500).json({ error: 'Failed to delete the plugin' });
    }
  });

  /**
   * Record the caller's ask to join, and answer. One pending request per
   * caller and plugin: asking twice gives the same one. A plugin that is not
   * there and one kept private from the caller answer alike.
   */
  router.post('/plugins/:name/join-request', async (req, res) => {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    try {
      const user = await resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      const catalog = await pluginIndex.catalog();
      // By identity — the manifest name the catalog keys on.
      const plugin = catalog.find((g) => g.name === req.params.name);
      const verdicts = plugin
        ? await places.judge(plugin.folders.map(memberProbe), (wsId, paths) => accessControl.canReadBatch(wsId, email, paths))
        : new Map<string, boolean>();
      const member = plugin?.folders.some((f) => verdicts.get(memberProbe(f)) === true) ?? false;
      // Fail closed: an unknown plugin and one kept private from the caller
      // answer alike, so probing cannot confirm that it exists.
      if (!plugin || (plugin.isPrivate && !member)) {
        res.status(404).json({ error: 'Unknown plugin', kind: 'unknown-plugin' });
        return;
      }
      if (member) {
        // Access landed between page load and click: reload, do not ask.
        res.status(409).json({ error: 'You can already read this plugin', kind: 'already-readable' });
        return;
      }
      const folder = plugin.folders[0];
      const opened = await places.ask<{ id: string } | null>(
        folder,
        (wsId, path) => requests.open({ user, workspaceId: wsId, path, verb: 'read' }),
        null,
      );
      if (!opened) {
        res.status(503).json({ error: 'This plugin cannot be reached right now. Try again in a moment.' });
        return;
      }
      res.json({ ok: true, state: 'pending', id: opened.id });
    } catch (err) {
      if (err instanceof VersionControlDomainError) {
        res.status(err.status).json(domainErrorBody(err));
        return;
      }
      log.error('failed to open a join request:', { err });
      res.status(500).json({ error: 'Failed to request access' });
    }
  });

  /**
   * Resolve the caller as a MANAGER of `name` — the only role that may see or
   * settle its join requests. Returns the plugin's primary folder, or null
   * after answering the request.
   *
   * A non-manager gets an empty list rather than a 403 (the frontend asks
   * unconditionally, exactly as it does for every other plugin surface), and
   * an unknown plugin is indistinguishable from an unmanaged one.
   */
  async function requireManager(
    req: express.Request,
    res: express.Response,
    onDenied: () => void,
  ): Promise<{ plugin: PluginCatalogEntry; folder: string; user: AuthUser } | null> {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return null;
    }
    const plugin = (await pluginIndex.catalog()).find((g) => g.name === req.params.name);
    if (!plugin || !(await places.ask(plugin.folders[0], (wsId, path) => requests.mayAnswer(wsId, email, path), false))) {
      onDenied();
      return null;
    }
    const user = await resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Unauthenticated' });
      return null;
    }
    return { plugin, folder: plugin.folders[0], user };
  }

  router.get('/plugins/:name/join-requests', async (req, res) => {
    try {
      const ctx = await requireManager(req, res, () => res.json({ requests: [] }));
      if (!ctx) return;
      res.json({ requests: await places.ask(ctx.folder, (wsId, path) => requests.list(wsId, path), []) });
    } catch (err) {
      log.error('failed to list join requests:', { err });
      res.status(500).json({ error: 'Failed to list join requests' });
    }
  });

  /** Answer one pending request. Approving it gives the requester read on the plugin at once. */
  const answer = (verdict: 'approved' | 'declined') => async (req: express.Request, res: express.Response) => {
    try {
      const ctx = await requireManager(req, res, () => res.status(404).json({ error: 'Not found' }));
      if (!ctx) return;
      const done = await places.ask(
        ctx.folder,
        (wsId, path) => requests.decide(ctx.user, wsId, path, String(req.params.requestId), verdict),
        false,
      );
      if (!done) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      pluginIndex.invalidate();
      res.json({ ok: true, state: verdict });
    } catch (err) {
      if (err instanceof VersionControlDomainError) {
        res.status(err.status).json(domainErrorBody(err));
        return;
      }
      log.error('failed to answer a join request:', { err });
      res.status(500).json({ error: 'Failed to update the request' });
    }
  };
  router.post('/plugins/:name/join-requests/:requestId/approve', answer('approved'));
  router.post('/plugins/:name/join-requests/:requestId/decline', answer('declined'));

  return router;
}
