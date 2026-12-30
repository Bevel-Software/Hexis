import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import type { Router, RequestHandler } from 'express';
import { uncaughtErrorHandler } from '../shared/http-errors.js';
import { logger } from '../shared/logging.js';
import { createAuthRoutes } from '../modules/auth/auth.routes.js';
import { authCookieSecure } from '../modules/auth/auth.middleware.js';
import { createWorkspaceRoutes } from '../modules/workspace/workspace.routes.js';
import type { LockingFilesystem } from '../modules/kb-fs/index.js';
import {
  createAgentUploadRoutes,
  isAgentUploadRawBodyPath,
} from '../modules/workspace/agent-upload.routes.js';
import { createAgentDownloadRoutes } from '../modules/workspace/agent-download.routes.js';
import { createGitInternalsRouteGuard } from '../modules/workspace/git-internals.middleware.js';
import { startCore } from './lifecycle.js';
import { workspaceIdForBranch } from '../shared/workspace-id.js';
import { createDiffRoutes } from '../modules/diff/diff.routes.js';
import {
  createEventAccess,
  createEventsRoutes,
  createVersionControlRoutes,
  EventDelivery,
} from '../modules/version-control/index.js';
import { createAccessRoutes } from '../modules/access/access.routes.js';
import { createNodeIdRoutes, createSpacesRoutes, registerSpacesTools } from '../modules/spaces/index.js';
import { createSpaceFilesRoutes } from '../modules/space-files/index.js';
import { createAccessTools, type AppRole } from '../modules/access/index.js';
import { createAccessRequestRoutes } from '../modules/access/access-requests.routes.js';
import { createMcpRoutes } from '../modules/mcp/mcp.routes.js';
import { createOAuthConsentRoutes } from '../modules/mcp/oauth/oauth-consent.routes.js';
import { createMcpAuthRouter, mcpAuthSetupValues } from '../modules/mcp/oauth/mcp-auth-router.js';
import { createAppRegistrationsRoutes } from '../modules/mcp/oauth/app-registrations.routes.js';
import { createManualRoutes } from '../modules/tool-registry/manual.routes.js';
import {
  createToolHintsAgentRoutes,
  createToolHintsRoutes,
} from '../modules/tool-registry/read-only-hints.js';
import { createCatalogRevisionRoutes } from './catalog-revision.js';
import {
  createToolManualsAgentRoutes,
  createToolManualsBrowserRoutes,
  registerToolManualsTools,
} from '../modules/tool-manuals/index.js';
import { registerVersionControlTools } from '../modules/version-control/agent-tools/version-control.tools.js';
import { changeRequestScope, registerChangeRequestReadTools } from '../modules/version-control/agent-tools/change-request-read.tools.js';
import { createOnboardingRoutes } from '../modules/onboarding/onboarding.routes.js';
import { registerWorkspaceTools } from '../modules/workspace/workspace.tools.js';
import { registerAgentGuideTool } from '../modules/agent-guide/index.js';
import { RECOVERY_BOT_EMAIL } from '../modules/version-control/recovery-bot.js';
import {
  registerSkillsTools,
  createSkillsRoutes,
  createSkillAccessRequestRoutes,
  AllowedToolsChecker,
} from '../modules/skills/index.js';
import {
  createPluginCreationRoutes,
  createPluginsRoutes,
  createTeamsRoutes,
  registerPluginsTools,
} from '../modules/plugins/index.js';
import { keyOrSessionAuth } from '../modules/tool-auth/key-or-session.middleware.js';
import { actingUser } from '../modules/tool-auth/index.js';
import { ToolDescriptionNotes, type AgentAccessGate } from '../modules/workspace/agent-access.gate.js';
import {
  createSecretsVaultRoutes,
  createSecretsVaultPublicRoutes,
} from '../modules/secrets-vault/index.js';
import { createDeclaredVariableRoutes } from '../modules/declared-variables/index.js';
import { createAdminAccessRoutes } from '../modules/admin/admin-access.routes.js';
import { createGroupsAdminRoutes } from '../modules/access/groups-admin.routes.js';
import { createUpdateCheckRoutes } from '../modules/update-check/update-check.routes.js';
import { createAccountRoutes } from '../modules/auth/account.routes.js';
import { createConnectionKeysAdminRoutes } from '../modules/tool-auth/connection-keys-admin.routes.js';
import { createAuditRoutes } from '../modules/audit/audit.routes.js';
import { createAgentConnectionRoutes } from '../modules/audit/agent-connection.routes.js';
import { createAgentRestAuditMiddleware } from '../modules/audit/agent-rest-audit.middleware.js';
import { EXTERNAL_KB_MANUAL_NAME } from '../modules/tool-manuals/tool-manuals.contract.js';
import { createSetupRoutes, objectStorageCheck } from '../modules/settings/setup.routes.js';
import { createGitHubAppRoutes } from '../modules/github-app/index.js';
import { oidcRedirectUri } from '../modules/auth/oidc-auth-provider.js';
import {
  createKbSyncRoutes,
  isSyncRawBodyPath,
  SYNC_RESPONSE_HEADER,
} from '../modules/kb-sync/kb-sync.routes.js';
import { createMarketplaceGitRoutes } from '../modules/marketplace/index.js';
import {
  createGitHubFacadeAdminRoutes,
  createGitHubFacadeRoutes,
} from '../modules/marketplace/github-facade/index.js';
import { isFolderPlaceholder, type AuthUser } from '@bevel-software/platform-shared';
import { GIT_SHA } from '../version.js';
import { publicConfig } from './public-config.js';
import { createReadiness } from './readiness.js';
import { createAgentDescriptionRoutes, createAgentInstructionsRoutes } from '../modules/agent-instructions/index.js';
import type { CoreServices } from './create-core-services.js';
import { createWriteAccessRoutes, createWriteGateMiddleware } from '../modules/write-access/write-access.js';
import { createEmbedRoutes, createEmbedLinkRoutes } from '../modules/embed/embed.routes.js';
import { registerEmbedTools } from '../modules/embed/embed.tools.js';
import { createMcpAppRoutes } from '../modules/embed/mcp-app.routes.js';
import { isSandboxReachableOrigin } from '../modules/embed/mcp-app.js';
import { LOCKS } from '../contracts/locks.js';

type ExpressApp = ReturnType<typeof express>;

/**
 * The context handed to {@link ServerExtensions.tools}: everything an overlay
 * needs to register its own tool defs + endpoint routes on the unified tool
 * surface, exactly like the core modules do.
 *
 * A tool that works on a branch declares it on its `toolDef` (`branch:
 * 'required'` or, read-only tools only, `'defaults-to-default-branch'`), and
 * `toolHandler` resolves the branch before the tool runs — see "The branch"
 * in `modules/tool-helpers/index.ts`.
 */
export interface ToolSurfaceCtx {
  registry: CoreServices['toolRegistry'];
  router: Router;
  toolAuth: RequestHandler;
  toolHandler: CoreServices['toolHandlerFactory'];
  /** Shared agent-access gate config (file tools + graph tools). */
  agentAccessGate: AgentAccessGate;
  core: CoreServices;
}

/**
 * The hook points an overlay (the enterprise app) uses to add its surfaces to
 * the core server. Each hook maps to a fixed slot in the LOAD-BEARING mount
 * order encoded in {@link createCoreServer} — the order comments there explain
 * why each slot sits where it does (Express 5 fires outer middleware before
 * route matching, so pre-JWT surfaces MUST mount before the JWT `/api` mounts).
 */
export interface ServerExtensions {
  /**
   * Request paths the global 10 MB JSON body parser must skip because the
   * overlay's own router installs a larger parser for them (body-parser
   * ignores a second parse once the first has run — see the comment at the
   * parser below).
   *
   * An exempt path under `/api/workspace/:id` has its body parsed AFTER the
   * git-internals route guard has looked at it, so a path-bearing field in
   * that body is not refused ahead of the route the way every other
   * workspace body is. The services refuse the git folder on their own, so
   * nothing reaches it; but such a router should run `gitGuardedInputs` on
   * the parsed body itself if it wants the same early, sanitized 403.
   */
  jsonParserExemptPaths?: string[];
  /**
   * Boot-time side effects that belong to the server lifecycle (startup
   * reconciles, periodic sweeps). Runs after health/cors/json are installed,
   * before any routes mount.
   */
  onBoot?(core: CoreServices): Promise<void> | void;
  /** Un-authed overlay surfaces (e.g. OAuth callbacks hit by provider redirects). */
  preAuth?(app: ExpressApp, core: CoreServices): void;
  /**
   * Overlay tool registrations on the unified tool surface. Runs after the
   * core registrations and BEFORE the manual routes mount, preserving the
   * "manual snapshot stays complete" invariant.
   */
  tools?(ctx: ToolSurfaceCtx): void;
  /**
   * Non-JWT overlay surfaces that historically mount AFTER the tools router
   * but before the JWT-protected `/api` routes (LLM proxy, embed, upload).
   * A separate phase from `preAuth` purely to preserve today's exact order.
   */
  postTools?(app: ExpressApp, core: CoreServices): void;
  /** JWT-protected overlay routes; mounted after every core authed route. */
  authed?(app: ExpressApp, core: CoreServices): void;
  /**
   * The roles the app defines beside core's Admin: each is listed on App
   * roles whether anyone holds it or not, may be given to people and groups
   * there, and is never offered for conversion to a group. What a role
   * unlocks is the app's own gate; core only keeps who holds it.
   */
  appRoles?: readonly AppRole[];
}

export async function createCoreServer(
  core: CoreServices,
  ext: ServerExtensions = {},
  opts: {
    staticDir?: string;
    /** Run {@link startCore} at the usual point of the mount order. Default true. */
    boot?: boolean;
  } = {},
): Promise<ExpressApp> {
  const app = express();

  // One of several server-workers says which one answered, on every
  // response: the supervisor's number for it, nothing about the host. What a
  // person reading a trace needs to tell "this worker answers differently"
  // from "the answer changed", and what a test of several workers checks its
  // requests were spread by. A deployment of one worker sends no such header.
  const workerSlot = core.config.workerSlot;
  if (workerSlot) {
    app.use((_req, res, next) => {
      res.setHeader('X-Server-Worker', workerSlot);
      next();
    });
  }

  // Honor forwarded client addresses ONLY when the deployment declares its
  // proxy topology (TRUST_PROXY = hop count or CIDR list — see CoreConfig).
  // Without it, `req.ip` is the socket peer: safe when directly exposed, but
  // behind a proxy every client would share the proxy's address (pooling the
  // per-IP login rate limit). A number is the hop count; anything else is
  // passed through as Express's address/CIDR list form.
  if (core.config.trustProxy) {
    const raw = core.config.trustProxy;
    app.set('trust proxy', /^\d+$/.test(raw) ? Number(raw) : raw);
  }

  // `credentials: true` so EventSource (`withCredentials: true`) can carry
  // the `bevel_token` cookie set at login — the only auth path the
  // EventSource API supports. `origin: true` reflects the request origin
  // back in `Access-Control-Allow-Origin`, which the spec requires when
  // credentials are in play (the wildcard `*` is refused alongside
  // credentials). Cookie itself is `SameSite=Lax`, so a hostile cross-site
  // page still can't read events on the user's behalf.
  //
  // `exposedHeaders` lets a BROWSER-based MCP client (e.g. MCP Inspector) read
  // custom response headers, which are hidden from browser JS unless exposed.
  // The MCP endpoint is stateless and never sends `Mcp-Session-Id`, so only
  // `Mcp-Protocol-Version` is exposed for it. `WWW-Authenticate` is
  // exposed so a browser client can read the 401 challenge and start the OAuth
  // discovery flow. (Native clients like Claude Code aren't subject to CORS.)
  app.use(
    cors({
      origin: true,
      credentials: true,
      // `SYNC_RESPONSE_HEADER` is how the browser tells the sync endpoint's
      // own 503 from a reverse proxy's — see `kb-sync.routes.ts`.
      exposedHeaders: ['Mcp-Protocol-Version', 'WWW-Authenticate', SYNC_RESPONSE_HEADER],
    }),
  );
  // Global JSON body parser. Some overlay routes carry a whole document dump
  // (e.g. the onboarding import), so their routers install their own larger
  // parser — skip the global one for those paths (body-parser ignores a second
  // parse once the first has run, so without this the 10 MB global limit would
  // shadow the route's larger limit and 413 a large-but-valid upload before it
  // ever reaches the route).
  // The sync routes (`/api/sync` and `/api/sync/<branch>`) read their body as
  // raw bytes: one of their credentials is an HMAC over exactly what arrived,
  // which a parsed-and-reserialised body cannot reproduce.
  const jsonExemptPaths = new Set(ext.jsonParserExemptPaths ?? []);
  const globalJson = express.json({ limit: '10mb' });
  // The git folder is refused BEFORE the body parser: a request naming it in
  // the query with a malformed body would otherwise be answered 400 by the
  // parser, and the promise is one sanitized 403 for such a path whatever else
  // is wrong with the request. Only the query can be judged this early — a
  // body that does not parse names nothing anyone can read — so the same guard
  // is mounted again below, once the body is parsed and once the caller is
  // known (see the two mounts under `/api/workspace/:id`).
  app.use('/api/workspace/:id', createGitInternalsRouteGuard(core.workspaceService));
  // The read-only gate, ahead of every route — core's, the tool surface's
  // and an overlay's alike — so a read-only deployment refuses a change
  // wherever it would enter. It lets through what signs people in, manages
  // accounts and configures the deployment (see `ALWAYS_WRITABLE`); write
  // tools are judged by the tool layer. A no-op unless a host fills
  // `ports.writeAccess`. Ahead of the body parser too: a refused write is
  // refused with its own 403, never parsed first (and answered 400 or 413).
  app.use(createWriteGateMiddleware(core.writeAccess));
  app.use((req, res, next) => {
    // The agent upload route is exempt for the same reason `/api/sync` is:
    // whoever needs the EXACT bytes has to see them before any parser can
    // drain the stream. `curl --data-binary @file.zip` with a JSON
    // content-type is a request an agent can make, and the parser would
    // otherwise leave the handler nothing to store.
    if (jsonExemptPaths.has(req.path) || isSyncRawBodyPath(req.path) || isAgentUploadRawBodyPath(req.path)) {
      return next();
    }
    return globalJson(req, res, next);
  });

  // Health check. `sha` is the git commit this build was produced from
  // (see version.ts) so the deploy pipeline can confirm a staging/production
  // rollout matches the merged commit before smoke-testing it.
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', sha: GIT_SHA, timestamp: Date.now() });
  });

  // Readiness: the facts `/api/health` never carried — is the database
  // reachable, is the commit queue draining and how far behind is it, did the
  // last attempt to reach the git remote succeed, how much disk is left.
  // Computed per request, never stored; 503 only when the database is gone,
  // because a restart cures none of the other conditions and costs every
  // in-flight request. See `core/readiness.ts`.
  const readiness = createReadiness({
    db: core.db,
    // Default branches only: a draft's saves wait for their bundle by design.
    oldestQueuedAt: () => core.changeQueue.oldestWaitingAt(core.kb.defaultBranches().map(workspaceIdForBranch)),
    drains: () => core.commitWorker.held,
    // Whichever of the two layers reached the remote most recently: the
    // workspace layer's fetches once the deployment is open, the startup
    // phase's `ls-remote` at boot — which on a gated deployment is the only
    // contact there is, and the one that says why it is gated.
    lastRemoteContact: () => {
      const contacts = [core.gitService.lastRemoteContact(), core.kbStartupRunner.lastRemoteContact()];
      return contacts.reduce<{ at: number; ok: boolean } | null>(
        (latest, c) => (c !== null && (latest === null || c.at > latest.at) ? c : latest),
        null,
      );
    },
    freeBytes: () => core.disk.freeBytes(core.config.workspacesRoot),
  });
  app.get('/api/ready', async (_req, res) => {
    const report = await readiness();
    res.status(report.status === 'unavailable' ? 503 : 200).json(report);
  });

  /**
   * This deployment's MCP endpoint, derived ONCE.
   *
   * Two consumers must agree on it: `/api/config` below, which is where the
   * frontend learns what address to show people, and the OAuth
   * `resourceServerUrl` further down, which is the resource identifier the
   * protected-resource metadata publishes and therefore the one that decides
   * whether a connection actually works.
   *
   * A constant rather than the same expression written twice. The frontend
   * carried the two-places version of this bug for a long time — six inline
   * sites each rebuilding the address, held together by a docstring asserting
   * they could not diverge — and a comment is not a mechanism.
   *
   * Userinfo is STRIPPED: a `PUBLIC_BACKEND_URL` spelled with `user:pass@`
   * (a basic-auth proxy in front of the deployment, say) would otherwise be
   * republished verbatim by the unauthenticated `/api/config` below — a
   * credential handed to any caller. The address is ours to publish; the
   * credential never was.
   */
  const mcpResourceUrl = new URL('/api/mcp', core.config.publicBackendUrl);
  mcpResourceUrl.username = '';
  mcpResourceUrl.password = '';
  /** The remote-sync address the setup status publishes for admins to paste into a hook. */
  const syncUrl = new URL('/api/sync', core.config.publicBackendUrl);
  syncUrl.username = '';
  syncUrl.password = '';
  const marketplaceGitUrl = new URL(`/git/${core.marketplaceRepo.repoName}`, core.config.publicBackendUrl);
  marketplaceGitUrl.username = '';
  marketplaceGitUrl.password = '';

  /**
   * The facts the browser needs before it can render anything, and what a
   * local bridge learns about this deployment in one request. Unauthenticated
   * on purpose; see `publicConfig` for what it discloses and why.
   */
  app.get('/api/config', (_req, res) => {
    res.json(publicConfig(core.kb, { marketplaceGitUrl: marketplaceGitUrl.toString(), mcpUrl: mcpResourceUrl.toString() }));
  });

  /**
   * What every link `request_file_download` gives starts with: this server's
   * own download address, and the object storage's when it answers files
   * itself. An HTML page's frame may load images from these and from nowhere
   * else. Signed in only: the second names the deployment's bucket.
   */
  app.get('/api/page-image-sources', core.authMiddleware, async (_req, res) => {
    // The server's own links work whatever the object storage says: a storage that cannot name its address is left out.
    const storage = await core.workspaceService.storedFileLinkBase().catch((err: unknown) => {
      logger('page-images').error('the object storage could not name the address its links start with:', { err });
      return null;
    });
    // Each as a browser writes an address (the host in small letters, no default port), which is how the app compares them.
    const sources = [core.agentDownloadStore.downloadUrlFor(''), ...(storage === null ? [] : [storage])].map((source) => new URL(source).href);
    res.json({ sources });
  });

  // The per-user marketplace as a git remote. Outside `/api` and ahead of
  // every JWT mount: it authenticates with a connection key in HTTP Basic
  // (what `git clone https://key:<k>@…` sends), and git's own http-backend
  // serves the protocol. See modules/marketplace.
  app.use(
    '/git',
    createMarketplaceGitRoutes({
      repo: core.marketplaceRepo,
      keys: core.externalApiKeyService,
      mountPath: '/git',
    }),
  );

  // The SAME marketplace as a GitHub Enterprise consumer (claude.ai, Cowork)
  // fetches it: the GitHub-shaped OAuth pair at /login/oauth/* and the REST
  // calls at /api/v3/*, reading the same per-user tree by the same connection
  // key. At the app root because those paths are GitHub's, and ahead of the
  // /api JWT mounts because the consumer's backend arrives with a Bearer
  // key, never a session.
  app.use(
    createGitHubFacadeRoutes({
      facade: core.githubFacade,
      keys: core.externalApiKeyService,
      repo: core.marketplaceRepo,
      owner: 'git',
      repoName: core.marketplaceRepo.repoName.replace(/\.git$/, ''),
      publicUrl: core.config.publicBackendUrl,
    }),
  );

  // The graph's boot side effects — the distribution's onBoot, the
  // knowledge-base startup phase, the sweeps — live in `startCore` so a host
  // that activates a graph on demand can run and later undo them. Here, at
  // this point in the mount order, for a single-tenant deployment; a caller
  // that has already started the graph (or will) passes `boot: false`.
  if (opts.boot ?? true) await startCore(core, ext);

  // Auth routes (unprotected — login endpoint must be accessible)
  app.use(
    '/api',
    createAuthRoutes(
      core.authService,
      core.authMiddleware,
      core.authProviders,
      core.config.loginPasswordEnabled,
      // The cookie's Secure flag follows the scheme the deployment is reached
      // on, as the SSO providers' does: one rule for every sign-in path. The
      // attempt limits are counted in the deployment's shared state.
      {
        cookieSecure: authCookieSecure(core.config.publicBackendUrl),
        shared: core.state.shared,
        // A secret of its own, made from the deployment's: the same on every
        // server-worker, and of no use for forging a session.
        attemptKeySecret: createHmac('sha256', core.config.jwtSecret).update('sign-in-attempt-keys').digest('hex'),
      },
    ),
  );

  // MCP routes must mount BEFORE every `app.use('/api', authMiddleware, …)`
  // below: Express 5 fires the outer JWT middleware before deciding whether
  // its router has a matching route, so a request to `POST /api/mcp` carrying
  // a connection-key (non-JWT) bearer would otherwise be 401'd by the first
  // protected mount before this router ever saw it.
  app.use('/api', createMcpRoutes(
    core.mcpService,
    core.externalApiKeyService,
    core.mcpAuthMiddleware,
    core.authMiddleware,
    core.usageMeter,
    // The local-token exchange: verifies an MCP OAuth access token and mints
    // the loopback internal token the local MCP server uses for its REST reads.
    core.internalTokenService,
    core.mcpOAuthProvider,
    core.mcpResourceMetadataUrl,
    core.agentAuditService,
    core.botService,
  ));

  // Remote sync — `POST /api/sync`, called by a git host's webhook or a
  // pipeline with the deployment's sync secret (or by an admin's session).
  // Same reason as MCP for mounting here: a non-JWT bearer must not meet a
  // protected mount first.
  app.use('/api', createKbSyncRoutes({
    kbSync: core.kbSyncService,
    syncSecret: () => core.settings.resolve('kbSyncSecret'),
    authService: core.authService,
    adminAccess: core.adminAccess,
  }));

  // MCP OAuth 2.1 authorization server: /authorize, /token, /register,
  // /revoke + the /.well-known metadata documents (the SDK requires an
  // app-root mount for those paths). Un-authed by design — these endpoints
  // are hit by MCP clients with no credentials yet and by bare browser
  // navigations; the user attaches to the flow at the JWT/cookie-authed
  // consent routes below. Must sit before the prod SPA catch-all or the
  // .well-known documents would be swallowed by index.html.
  app.use(createMcpAuthRouter({
    provider: core.mcpOAuthProvider,
    issuerUrl: new URL(core.config.publicBackendUrl),
    resourceServerUrl: mcpResourceUrl,
  }));

  // Un-authed overlay surfaces (e.g. connector OAuth callbacks hit by a
  // provider's browser redirect with no Authorization header).
  ext.preAuth?.(app, core);

  // Secrets Vault OAuth callback — also hit by a provider browser redirect with
  // no Authorization header, so it mounts UN-AUTHED here, recovering the caller
  // from the signed `state`. The authed CRUD/start routes mount later.
  const secretsVaultRoutesDeps = {
    secretsVault: core.secretsVaultService,
    toolManualService: core.toolManualService,
    accessControl: core.accessControl,
    connectionProbe: core.connectionProbeService,
    bots: core.botService,
    userOf: async (userId: string) => {
      const user = await core.authService.getUserById(userId);
      return user ? { id: user.id, email: user.email } : null;
    },
    stateSecret: core.config.jwtSecret,
    publicBackendUrl: core.config.publicBackendUrl,
    publicFrontendUrl: core.config.publicFrontendUrl,
    kb: core.kb,
    places: core.spaces.released,
    // Read at request time: the overlay binds the port after core is built.
    managedSignIns: () => core.managedSignIns,
  };
  app.use('/api', createSecretsVaultPublicRoutes(secretsVaultRoutesDeps));

  // Unified tool surface — the ONE catalog, served as two UTCP manuals + each
  // tool's module-hosted endpoint, all behind the shared `toolAuth` (connection
  // key OR internal token). Each module registers its tool defs + hosts its
  // routes on this one router. Mount BEFORE the JWT `/api` mounts — connection-
  // key / internal-token bearers would be 401'd by the outer JWT middleware
  // otherwise. Manuals are added LAST so they snapshot the full catalog:
  // core registrations first, then the overlay's (`ext.tools`), then the
  // manual routes.
  const toolsRouter = express.Router();
  const ta = core.toolAuthMiddleware;
  const th = core.toolHandlerFactory;
  // The Audit log's recorder for the REST tool calls the LOCAL server makes
  // directly (its skill reads, above all) — judged on `finish`, after each
  // route's own auth has run, and only for the exchanged grant that names an
  // agent connection, so nothing the hosted proxy already records is counted
  // twice. Ahead of every tool route, on the same router.
  toolsRouter.use(
    '/agent/tools/:name',
    createAgentRestAuditMiddleware({
      recorder: core.agentAuditService,
      kbManualName: EXTERNAL_KB_MANUAL_NAME,
      skillFolders: async (userId) => {
        const user = await core.authService.getUserById(userId);
        if (!user) return [];
        const skills = await core.skillService.listSkills(user.email);
        return skills.map((s) => ({ name: s.name, path: s.path }));
      },
    }),
  );
  // Shared agent-access gate config, consumed by every tool surface that
  // touches the KB (file tools + graph tools). The gate decides nothing
  // itself: it calls the read and write hooks a deployment registered on
  // `versionControlService.hooks`, and carries the notes that deployment wants
  // agents to read about the gated tools. Core registers neither, so a
  // core-only deployment refuses nothing and says nothing extra.
  const agentAccessGate: AgentAccessGate = {
    recoveryBotEmail: RECOVERY_BOT_EMAIL,
    hooks: core.versionControlService.hooks,
    notes: new ToolDescriptionNotes(),
  };
  // A skill's `allowed-tools`, checked against what the caller can see — on
  // every save surface (agent write tools, the app's PUT /file) and on
  // `get_skill`. Warnings only; it never refuses a save.
  const allowedToolsChecker = new AllowedToolsChecker(core.toolRegistry, core.toolManualService, core.kb);
  // `delete_branch` sees change requests as `get_change_request` does.
  // The history tools take the per-file read the file itself takes (`accessControl`).
  registerVersionControlTools(core.toolRegistry, toolsRouter, ta, th, core.kb, changeRequestScope(core.accessControl, core.kb).maySee, core.accessControl, agentAccessGate, core.spaces.directory);
  // The five read tools over change requests. Separate from the version-control tools
  // because they are the only ones that gate their whole payload on the
  // caller's read access, so they take the access service and nothing else.
  registerChangeRequestReadTools(core.toolRegistry, toolsRouter, ta, th, core.accessControl, core.kb, core.spaces.directory);
  const workspaceTools = registerWorkspaceTools(core.toolRegistry, toolsRouter, ta, th, core.docExtractService, core.accessControl, core.kb, agentAccessGate, core.routineWritePolicy, core.sessionSink, allowedToolsChecker, core.changeGate, core.agentUploadStore, core.agentDownloadStore, core.starterPackService, core.disk, core.patternMatcher, core.spaces.directory, core.nodeKinds, createAccessTools({
    accessControl: core.accessControl,
    mutation: core.accessMutation,
    rules: core.accessRules,
    kbDirName: core.kb.kbDirName,
    kinds: (kind) => core.nodeKinds.get(kind) !== null,
    chainOf: (name) => {
      const kind = core.nodeKinds.get(name);
      return kind?.chainOf ? (id) => kind.chainOf!(id) : null;
    },
  }), core.spaces.files);
  // `open_page` — the knowledge-base page shown inside a chat. Registered
  // here, on the same router as the file tools, because it answers with
  // `read_file`'s own read: the read hook, the access gate and the
  // not-found refusal come from that registration rather than from a copy.
  registerEmbedTools(core.toolRegistry, toolsRouter, ta, th, {
    embedService: core.embedService,
    kb: core.kb,
    readForTool: workspaceTools.readForTool,
    placeOf: (repoRelative) => {
      // Refuses a path in no space, in the words `read_file` refuses it.
      core.spaces.directory.resolve(core.kb.defaultBranchName, repoRelative);
      const { branch, path } = core.spaces.released.of(repoRelative);
      return { branch, path };
    },
    // A host's https sandbox cannot load from a plain-http deployment, so
    // the tool answers the text and the app address and says so.
    canBeReached: () => isSandboxReachableOrigin(core.config.publicFrontendUrl),
    appUrlFor: (repoRelative, slug) => core.embedService.appUrlFor(repoRelative, slug),
    // The read is `read_file`'s, so the notes a deployment registers for the
    // gated tools reach this one as well.
    notes: agentAccessGate.notes,
  });
  // The app manifest and the view bytes, for the LOCAL MCP server: it bridges
  // a host to this deployment over HTTP and has no other way to learn which
  // tools carry a view. Same router, same `manualAuth` as `all-tools`.
  toolsRouter.use(createMcpAppRoutes(core.mcpAppService, core.manualAuthMiddleware));
  // The guide on its own, beside the file tools that serve it by name.
  registerAgentGuideTool(core.toolRegistry, toolsRouter, ta, th, core.agentGuideSections);
  // The agent upload route, on the same router as the tool endpoints so it
  // mounts ahead of the JWT `/api` mounts below — but WITHOUT `toolAuth`: its
  // whole credential is the single-use token in its path, which is the point
  // (an agent's `curl` carries no session and no connection key). It resolves
  // no workspace and writes into none; every access, platform-file and branch
  // rule is applied later by `apply_file_upload`.
  toolsRouter.use(createAgentUploadRoutes({ uploads: core.agentUploadStore }));
  // Its outgoing twin, mounted the same way and for the same reason: the
  // one-time link is the whole credential an agent's `curl` carries. Every
  // file behind it was judged when `request_file_download` issued it.
  toolsRouter.use(createAgentDownloadRoutes({ downloads: core.agentDownloadStore, identify: core.agentDownloadFetcher }));
  const skillReads = registerSkillsTools(core.toolRegistry, toolsRouter, ta, th, core.skillService, allowedToolsChecker, {
    accessControl: core.accessControl,
    defaultWorkspaceId: () => core.kb.defaultWorkspaceId(),
  }, core.spaces.released);
  // The hosted MCP endpoint serves skills as prompts. It reads them by calling
  // the two reads above as functions, and not by sending this server a
  // request. The bearer that request carried is resolved here, by the verifier
  // the routes' auth runs, so each read is made for whoever the bearer names
  // when it is made. Set here because the reads are made here, after the
  // endpoint's service.
  const listSkillsInProcess = core.inProcessTool(skillReads.listSkills);
  const getSkillInProcess = core.inProcessTool(skillReads.getSkill);
  core.mcpService.readSkillsWith({
    list: async (bearer) => listSkillsInProcess(await core.resolveToolCaller(bearer)),
    get: async (bearer, name) => getSkillInProcess(await core.resolveToolCaller(bearer), { name }),
  });
  // Definitions only: the endpoints they describe are the app's own plugin
  // creation routes, mounted below behind the key-or-session gate.
  registerPluginsTools(core.toolRegistry);
  registerSpacesTools(core.toolRegistry, toolsRouter, ta, th, {
    spaces: core.spaces.service,
    mayManage: core.spaces.mayManage,
    kbDirName: core.kb.kbDirName,
    publicFrontendUrl: core.config.publicFrontendUrl,
  });
  registerToolManualsTools(core.toolRegistry, toolsRouter, ta, th, core.toolManualService, {
    accessControl: core.accessControl,
    // The vault satisfies the module's local VariableStatusPort — `list_tool_setup`
    // reports configuration booleans only; secret values never ride through tools.
    variableStatus: core.secretsVaultService,
    kb: core.kb,
    places: core.spaces.released,
    plugins: core.pluginIndexService,
    // What the proxy's schema check found when each server's tools were last
    // loaded — reported to a caller who may write the tool, nobody else.
    hiddenTools: core.mcpService.hiddenTools,
    publicFrontendUrl: core.config.publicFrontendUrl,
  });
  // Overlay tool registrations (defs + module-hosted endpoints).
  ext.tools?.({
    registry: core.toolRegistry,
    router: toolsRouter,
    toolAuth: ta,
    toolHandler: th,
    agentAccessGate,
    core,
  });
  // What MCP clients are told about each platform tool's effect: read by the
  // agent manual (the hosted endpoint) and by `/agent/tool-hints` (hexis-mcp).
  const { readOnlyHints } = core;
  toolsRouter.use(createManualRoutes(
    core.toolRegistry,
    core.manualAuthMiddleware,
    async (userId) => (await core.authService.getUserById(userId))?.email,
    readOnlyHints,
    // The readers core services also offer in process: one reader, two callers.
    core.readExternalManual,
    core.readInternalManual,
  ));
  toolsRouter.use(createToolHintsAgentRoutes(readOnlyHints, core.manualAuthMiddleware));
  // The aggregated manual list (KB + the caller's accessible `.tool`s) + inline
  // `.tool` sub-manuals. Mounted on the tools router so they share `manualAuth`
  // and sit before the JWT `/api` mounts.
  toolsRouter.use(createToolManualsAgentRoutes(
    core.toolManualService,
    core.manualAuthMiddleware,
    async (userId) => (await core.authService.getUserById(userId))?.email,
    {
      workspaceService: core.workspaceService,
      accessControl: core.accessControl,
      kb: core.kb,
      disk: core.disk,
      pluginIndex: core.pluginIndexService,
      places: core.spaces.released,
    },
    // The readers the MCP endpoint calls in process: one each, two callers.
    core.readManualList,
    core.readInlineManual,
  ));
  // What every connected agent is told at session start, as the hosted proxy
  // composes it: read by the local `hexis-mcp` bridge at startup and by the
  // External agent access card. Same `manualAuth`, same router, as `all-tools`.
  toolsRouter.use(
    createAgentInstructionsRoutes(
      core.manualAuthMiddleware,
      core.readAgentPreamble,
      () => core.kb.layout,
      () => core.kb.defaultBranchName,
    ),
  );
  // The fingerprint of the caller's released catalog. The local `hexis-mcp`
  // server polls this route to learn that a manual or a skill changed under a
  // connection it cannot be pushed to; nothing else requests it. The hosted
  // MCP endpoint reads the same fingerprint on every request, by calling the
  // reader below and not this route. Same `manualAuth`, same router, as
  // `all-tools`.
  toolsRouter.use(createCatalogRevisionRoutes({
    manualAuth: core.manualAuthMiddleware,
    // The reader the MCP endpoint calls in process: one computation, two
    // callers. What it reads (the two catalogs, the caller's connection and
    // the views) is wired where it is made, in `createCoreServices`.
    read: core.readCatalogRevision,
  }));
  // The only core route that returns secret VALUES: a local `.tool`'s declared
  // variables, for the local MCP server that will execute it. It re-reads the
  // declaring knowledge-base file server-side, so the file is the allowlist and
  // the caller cannot widen it. Same `manualAuth` as the rest of the agent
  // surface.
  toolsRouter.use(createDeclaredVariableRoutes(
    core.toolManualService,
    core.secretsVaultService,
    core.manualAuthMiddleware,
    async (userId) => (await core.authService.getUserById(userId))?.email,
  ));
  app.use('/api', toolsRouter);

  // The same guard on the PARSED body, for the WHOLE `/workspace/:id` prefix
  // and ahead of EVERY router under it — the file routes, the review, version control
  // and access ones, and whatever an extension mounts below. Mounted here,
  // before the extension phase, so an overlay surface added there is covered
  // by its prefix rather than by remembering this. No auth in front of it: the
  // lexical rule reads the caller's own string and touches no disk, so it
  // answers nothing; the resolved half waits for the JWT check below.
  app.use('/api/workspace/:id', createGitInternalsRouteGuard(core.workspaceService));

  // Non-JWT overlay surfaces that sit between the tools router and the
  // JWT-protected `/api` routes (LLM proxy, embed, upload — see the phase
  // doc on ServerExtensions.postTools).
  // The embed surface, ahead of every JWT mount and of the static
  // catch-all: its data routes authenticate by the embed token ALONE (a
  // session reaching them must be refused, not honoured), and the two SPA
  // routes need their framing headers stamped before `index.html` is served.
  app.use(createEmbedRoutes(core.embedService));

  ext.postTools?.(app, core);

  // The plugin creation doors — `POST /api/plugins`, `POST /api/plugins/personal-space`
  // — take an agent's connection key as well as a session, because the
  // `create_plugin` and `my_plugin` tools describe these very endpoints.
  // Mounted HERE, before the first `app.use('/api', authMiddleware, …)`
  // below: every one of those runs the JWT check for EVERY `/api` request
  // that reaches it, whether or not its router matches, so a connection key
  // sent to these paths would be refused before the gate saw it.
  app.use(
    '/api',
    keyOrSessionAuth({
      sessionAuth: core.authMiddleware,
      toolAuth: core.toolAuthMiddleware,
      isToolCredential: (token) =>
        core.internalTokenService.looksLikeInternalToken(token) ||
        core.externalApiKeyService.looksLikeExternalApiKey(token),
    }),
    createPluginCreationRoutes(core.pluginProvisionService, async (req) => {
      // A connection key acts as its account, a bot's with its maker beside
      // it, as every tool call does, and is refused with the same sentence;
      // a session is its own user.
      if (req.toolAuth) {
        const acting = await actingUser((id) => core.authService.getUserById(id), req.toolAuth);
        return 'user' in acting ? acting.user : acting;
      }
      return req.userId ? ((await core.authService.getUserById(req.userId)) ?? null) : null;
    }, async (user, app) => {
      const had = await core.spaces.service.personalOf(user.id, app);
      const space = had ?? (await core.spaces.service.ensurePersonal({ userId: user.id, email: user.email, fullName: user.name ?? '' }, app));
      return { name: space.name, created: had === null };
    }),
  );

  // Protected routes
  // The same guard again, now BEHIND the JWT check, so an authenticated
  // request also gets the resolved form judged — a link in the repository that
  // points into the git folder — before any read gate or lock.
  app.use('/api/workspace/:id', core.authMiddleware, createGitInternalsRouteGuard(core.workspaceService));
  app.use('/api', core.authMiddleware, createWriteAccessRoutes(core.writeAccess));
  app.use('/api', core.authMiddleware, createWorkspaceRoutes(
    core.workspaceService,
    core.authService,
    core.versionControlService,
    core.eventBus,
    core.accessControl,
    core.kb,
    core.creatorAccess,
    core.adminAccess,
    core.disk,
    allowedToolsChecker,
    core.changeGate,
    // Where the app's unzip lands an archive: the person's own lock-aware
    // filesystem on that workspace, so the extraction is one commit of theirs.
    // A draft with no checkout lands it as the person's saves, with no checkout made.
    async (workspaceId, branch, user) => {
      const lock = {
        versionControl: core.versionControlService,
        workspaceId,
        branch,
        user,
        kbDirName: core.kb.kbDirName,
        creatorAccess: core.creatorAccess,
      };
      // The person's own writes: nothing of them is left for that person to review.
      const writer = (await core.draftWrites.writerFor(workspaceId, lock, 'person')) as LockingFilesystem | null;
      // No writer: the default branch of a repository with no space, where nothing can be written.
      if (!writer) throw Object.assign(new Error('Nothing can be written here: this repository has no space.'), { status: 404 });
      return writer;
    },
  ));
  // Version control is the only branches / changes / change-request surface. The
  // former /git/*, /pr/*, /pr/:n/* routes are gone — every consumer goes
  // through /workflow/* now.
  // The `/workflow/` prefix is kept for API compatibility until a core major.
  app.use('/api', core.authMiddleware, createVersionControlRoutes(
    core.versionControlService,
    core.workspaceService,
    core.authService,
    core.eventBus,
    core.accessControl,
    core.kbDirName,
    (number) => core.changeRequestMirror.linkOf(number),
  ));
  // SSE event-bus surface. The route owns its own auth gating via the
  // injected middleware (which accepts both Bearer and the `bevel_token`
  // cookie — the cookie path is what makes EventSource work, since the
  // browser API can't set headers). Mounted as its own app.use so it
  // doesn't share an outer middleware chain with the JSON routes above.
  // Every event passes the delivery rule on its way to a session: the file
  // routes' read verdict, read in the server's own checkouts — for an
  // approval, the target branch's; a target with no checkout at its ref.
  const eventDelivery = new EventDelivery(createEventAccess({
    accessControl: core.accessControl,
    kbDirName: core.kbDirName,
    getChangeRequest: (number) => core.versionControlService.getChangeRequest(number),
    workspaces: {
      hasWorkspace: (workspaceId) => core.workspaceService.hasBootstrappedWorkspace(workspaceId),
      // Of the repository the branch is in; with none on disk, its default branch's.
      anyWorkspaceId: async (ofBranch) =>
        (await core.workspaceService.findAnyWorkspaceId(ofBranch)) ??
        workspaceIdForBranch(core.kb.defaultBranchOf(ofBranch) || core.kb.landingBranch),
    },
  }));
  app.use('/api', createEventsRoutes(core.eventBus, core.authMiddleware, eventDelivery, core.state));
  app.use('/api', core.authMiddleware, createDiffRoutes(
    core.diffService,
    core.authService,
    core.versionControlService,
    core.accessControl,
    core.kbDirName,
    // A revert on a draft with no checkout is the person's saves, with no checkout made.
    async (workspaceId, lock) => (await core.draftWrites.writerFor(workspaceId, lock, 'person')) as LockingFilesystem | null,
  ));
  // The spaces: what the Knowledge and Skills & Tools apps list, and where a space is made, changed and synced.
  app.use('/api/spaces', core.authMiddleware, createSpacesRoutes({
    spaces: core.spaces.service,
    mayManage: core.spaces.mayManage,
    maySee: core.spaces.maySee,
    nameOf: async (userId) => (await core.authService.getUserById(userId))?.name ?? '',
    sync: (spaceId) => core.spaces.sync.syncSpace(spaceId),
    // An owner of the space's folder, by the rules of the repository that holds it.
    owns: (email, space) => core.accessControl.canOwner(workspaceIdForBranch(space.defaultBranch), email, space.folder),
    // By name, over the nodes of every space's default branch. A file is
    // answered only when the rules of its space let the person read it.
    findFiles: async ({ email }, text, app) => {
      // Every person has spaces of their own: those this one may read nothing in are left out before the pages are counted.
      const searched: string[] = [];
      for (const space of core.spaces.directory.spaces(app)) {
        if (space.repositoryKey !== null || (await core.accessControl.readsWithin(email, space.id))) searched.push(space.id);
      }
      // Read on, a page at a time, past the files this person may not read:
      // those must not take the places of ones they may, or what is missing
      // from an answer would tell how many there are. Twenty-five pages is the
      // most one search reads.
      const PAGE = 400;
      const WANTED = 30;
      const answer: { spaceId: string; space: string; app: 'knowledge' | 'skills'; path: string; name: string }[] = [];
      for (let page = 0; page < 25 && answer.length < WANTED; page += 1) {
        const nodes = await core.spaces.nodes.findFilesByName(text, PAGE, undefined, searched, page * PAGE);
        const found = nodes.flatMap((node) => {
          const space = node.spaceId === null ? null : core.spaces.directory.byId(node.spaceId);
          if (!space || node.path === null || isFolderPlaceholder(node.name) || node.name === 'access.md') return [];
          if (app !== undefined && space.app !== app) return [];
          return [{ space, path: node.path, name: node.name, listed: `${space.name}/${node.path}` }];
        });
        const listed = found.map((file) => file.listed);
        const readable = await core.spaces.released.judge(listed, (wsId, paths) => core.accessControl.canReadBatch(wsId, email, paths));
        for (const file of found) {
          if (readable.get(file.listed) !== true) continue;
          answer.push({ spaceId: file.space.id, space: file.space.name, app: file.space.app, path: file.path, name: file.name });
        }
        if (nodes.length < PAGE) break;
      }
      return answer.slice(0, WANTED);
    },
  }));
  // The deleted files of a space kept in the database.
  app.use('/api/spaces', core.authMiddleware, createSpaceFilesRoutes({
    files: core.spaces.files,
    spaces: () => core.spaces.directory.spaces(),
    access: core.accessControl,
  }));
  // The file an id names and the id a file declares: what makes a link by id, and an address by id, work.
  app.use('/api', core.authMiddleware, createNodeIdRoutes({
    nodes: core.spaces.nodes,
    spaces: core.spaces.directory,
    kbDirName: () => core.kb.kbDirName,
    canRead: (workspaceId, email, repositoryPath) => core.accessControl.canRead(workspaceId, email, repositoryPath),
  }));
  app.use('/api', core.authMiddleware, createAccessRoutes(
    core.accessControl,
    core.accessMutation,
    core.accessRules,
    core.authService,
    core.authService,
    core.eventBus,
    core.db,
    core.kb,
    core.rolesGroups,
    [core.config.adminEmail],
    ext.appRoles ?? [],
  ));
  // Asking for Can edit or Owner on an item from its Manage access dialog, and
  // the answer of whoever may change its rules.
  app.use('/api', core.authMiddleware, createAccessRequestRoutes({
    accessControl: core.accessControl,
    requests: core.accessRequests,
    authService: core.authService,
    kbDirName: core.kb.kbDirName,
  }));
  app.use(
    '/api',
    core.authMiddleware,
    createSkillsRoutes(
      core.skillService,
      core.spaces.released,
      core.pendingSkillsService,
      core.pluginLinkIndex,
      core.accessControl,
      allowedToolsChecker,
    ),
  );
  // Asking for write on a shared skill. Same JWT gate, same fail-closed shape.
  app.use(
    '/api',
    core.authMiddleware,
    createSkillAccessRequestRoutes({
      skillService: core.skillService,
      requests: core.accessRequests,
      resolveUser: async (req) =>
        req.userId ? ((await core.authService.getUserById(req.userId)) ?? null) : null,
      places: core.spaces.released,
    }),
  );
  // Plugin enumeration + join requests. Browser-only (JWT), and fail-closed
  // like every other read surface: a plugin kept private is absent from the
  // list of anyone it does not name. (The creation doors are mounted above,
  // before the first JWT-only `/api` mount — see there.)
  app.use('/api', core.authMiddleware, createPluginsRoutes(
    core.pluginIndexService,
    core.accessControl,
    core.accessRequests,
    core.pluginProvisionService,
    async (req) => (req.userId ? ((await core.authService.getUserById(req.userId)) ?? null) : null),
    core.spaces.released,
    core.pluginLinksService,
    core.pluginRenameService,
  ));
  // The Library's "Your teams" lens: what each group can use, sliced from
  // the catalogs the caller already sees. Same JWT gate, same fail-closed
  // shape as the plugin index.
  app.use(
    '/api',
    core.authMiddleware,
    createTeamsRoutes(
      core.accessControl,
      core.pluginIndexService,
      core.skillService,
      core.toolManualService,
      core.kb,
      core.spaces.released,
    ),
  );
  // Admin-status resolver (CORE — see the note in admin-access.routes.ts;
  // the full admin router is an enterprise `ext.authed` extension).
  app.use('/api', core.authMiddleware, createAdminAccessRoutes(core.adminAccess));
  // The Tools page's read-only toggles: anyone signed in reads, admins write.
  app.use('/api', core.authMiddleware, createToolHintsRoutes(readOnlyHints, core.adminAccess));
  // Groups admin (manual-mode CRUD; typed refusals in IdP mode) —
  // admin-gated inside.
  app.use('/api', core.authMiddleware, createGroupsAdminRoutes({
    groupsAdmin: core.groupsAdminService,
    adminAccess: core.adminAccess,
    getUserById: async (id) => (await core.authService.getUserById(id)) ?? null,
  }));
  // Update check (admin-only inside): the newest published release vs the
  // running version, cached server-side — see update-check.service.ts.
  app.use(
    '/api',
    core.authMiddleware,
    createUpdateCheckRoutes(core.updateCheckService, core.adminAccess),
  );
  // Account management (list/create password accounts, GDPR erasure) —
  // admin-gated inside.
  app.use('/api', core.authMiddleware, createAccountRoutes(
    core.authService,
    core.adminAccess,
    core.accountErasureService,
    core.accountHooks,
    core.userAccessRemovalService,
  ));
  // Connection keys across the deployment (list per account, revoke any) —
  // admin-gated inside. The per-user key surface stays on /api/mcp/…
  app.use(
    '/api',
    core.authMiddleware,
    createConnectionKeysAdminRoutes(core.externalApiKeyService, core.adminAccess),
  );
  // App registrations on the Deployment page: the clients that sign in with
  // a secret, and the values to paste into the agent, derived from the same
  // issuer the authorization server above publishes. Admin-gated inside.
  app.use(
    '/api',
    core.authMiddleware,
    createAppRegistrationsRoutes({
      service: core.appRegistrationsService,
      adminAccess: core.adminAccess,
      setup: mcpAuthSetupValues({ provider: core.mcpOAuthProvider, issuerUrl: new URL(core.config.publicBackendUrl) }),
    }),
  );
  // The Audit log: a person's agents and keys with what they called (admins:
  // everyone's), and the revoke of either — owner- or admin-gated inside.
  app.use(
    '/api',
    core.authMiddleware,
    createAuditRoutes(core.agentAuditService, core.externalApiKeyService, core.adminAccess),
  );
  // The onboarding's "is your agent connected yet?" — the caller's own
  // agents only, read off the same connections and keys the Audit log lists.
  app.use('/api', core.authMiddleware, createAgentConnectionRoutes(core.agentAuditService));
  // "What does your team do?" — the starter-pack question a new knowledge
  // base's admin is asked, and the pack it adds (admin-gated inside).
  app.use(
    '/api',
    core.authMiddleware,
    createOnboardingRoutes(core.starterPackService, async (req) =>
      req.userId ? ((await core.authService.getUserById(req.userId)) ?? null) : null,
    ),
  );
  // First-run setup. Mounted with the other authed routes but touching NO
  // workspace — it has to work on a deployment that has no knowledge base yet,
  // which is the whole reason it exists. The startup runner rides along for
  // the phase's SECOND quiet moment: the save that completes setup.
  app.use(
    '/api',
    core.authMiddleware,
    createSetupRoutes(
      core.settings,
      core.adminAccess,
      core.kbStartupRunner,
      {
        // Same address family as the MCP endpoint above, userinfo stripped for
        // the same reason: this string is handed to admins to paste elsewhere.
        url: syncUrl.toString(),
        lastSync: () => core.kbSyncService.lastSync(),
      },
      oidcRedirectUri(core.config.publicBackendUrl),
      // The two sign-in checks keep their defaults.
      undefined,
      undefined,
      (work) => core.state.locks.run(LOCKS.setupSave, ['deployment'], work),
      // The check writes where the deployment's files go, under its tenant id, and sets the rules the app's uploads need.
      objectStorageCheck(core.config.tenantId, new URL(core.config.publicFrontendUrl).origin),
    ),
  );
  // The admin's editor of what every connected agent is told about this
  // deployment, behind the application's sign-in.
  app.use(
    '/api',
    core.authMiddleware,
    createAgentDescriptionRoutes({ isAdmin: (email) => core.adminAccess.isAdmin(email), description: core.agentDescription }),
  );
  // Connecting GitHub through a GitHub App: the round trips to GitHub the
  // Deployment page starts, behind the same sign-in.
  app.use(
    '/api',
    core.authMiddleware,
    createGitHubAppRoutes({
      settings: core.settings,
      connection: core.githubApp,
      adminAccess: core.adminAccess,
      publicBackendUrl: core.config.publicBackendUrl,
      publicFrontendUrl: core.config.publicFrontendUrl,
    }),
  );
  const toolPageUser = async (userId: string): Promise<AuthUser | undefined> => {
    const u = await core.authService.getUserById(userId);
    return u ? ({ id: u.id, email: u.email, name: u.name } as AuthUser) : undefined;
  };
  app.use('/api', core.authMiddleware, createToolManualsBrowserRoutes(
    core.toolManualService,
    { service: core.mcpServerEditService, getUser: toolPageUser },
    { service: core.toolDeleteService, getUser: toolPageUser },
    core.pendingToolsService,
    core.spaces.released,
  ));
  app.use('/api', core.authMiddleware, createSecretsVaultRoutes(secretsVaultRoutesDeps));
  // The authed tail of the MCP OAuth flow: /connect calls these to describe
  // the pending authorization and, on Finish, to mint the one-time code. The
  // browser arrives via redirect with no Authorization header, so the JWT
  // middleware's bevel_token-cookie fallback is what identifies the user.
  app.use('/api', core.authMiddleware, createOAuthConsentRoutes({
    provider: core.mcpOAuthProvider,
    stateSecret: core.config.jwtSecret,
    facade: {
      isFacadeRequest: (st) => core.githubFacade.isFacadeRequest(st),
      clientNameFor: (st) => core.githubFacade.clientNameFor(st),
      completeConsent: (userId, st) => core.githubFacade.completeConsent(userId, st),
    },
    bots: core.botService,
  }));

  // What an Owner pastes into Claude's admin settings to register this
  // deployment as a GitHub Enterprise Server — admins only — plus whether it
  // is registered, a boolean every signed-in person may read.
  app.use('/api', core.authMiddleware, createGitHubFacadeAdminRoutes({
    credentials: core.githubFacadeCredentials,
    isAdmin: (email) => core.adminAccess.isAdmin(email),
    publicUrl: core.config.publicBackendUrl,
    marketplaceUrl: marketplaceGitUrl.toString(),
  }));

  // JWT-protected overlay routes.
  // Linking an outside account to the signed-in user, and managing those
  // links. Under the JWT middleware, deliberately: the link acts AS the
  // session, which is exactly why the page it is called from refuses every
  // framing ancestor.
  app.use('/api', core.authMiddleware, createEmbedLinkRoutes(core.embedService));

  ext.authed?.(app, core);

  // In production, serve the frontend static build
  if (opts.staticDir) {
    const frontendDist = opts.staticDir;
    app.use(express.static(frontendDist));
    app.get('{*path}', (req, res) => {
      // Non-SPA namespaces must NOT resolve to index.html. In particular, an
      // OAuth well-known metadata URL the mcpAuthRouter doesn't serve (a variant
      // the client probes, e.g. the root protected-resource or a path-suffixed
      // authorization-server doc) would otherwise return `200 + HTML`, which an
      // MCP client parses as JSON → "expected object, received undefined" and
      // the whole connection fails. A clean 404 lets discovery fall through to
      // the variant we do serve. Same reasoning for stray `/api/*` gets.
      if (
        req.path.startsWith('/.well-known/') ||
        req.path.startsWith('/api/') ||
        req.path.startsWith('/login/oauth/')
      ) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  // After everything else, an overlay's routes included.
  app.use(uncaughtErrorHandler(logger('server')));
  return app;
}
