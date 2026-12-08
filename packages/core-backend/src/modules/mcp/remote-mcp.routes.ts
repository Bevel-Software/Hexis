import express, { type RequestHandler } from 'express';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { McpService } from './mcp.service.js';
import { sendMcpUnauthorized } from './mcp-auth.middleware.js';
import { createMcpEndpointRoutes } from './mcp.routes.js';
import { createMcpRemoteAuthRouter, mcpAuthServerUrls } from './oauth/mcp-auth-router.js';

/**
 * What {@link createRemoteMcpRoutes} needs, named as `CoreServices` names it,
 * so a host passes its `core` as it is.
 */
export interface RemoteMcpRoutesDeps {
  mcpService: McpService;
  mcpAuthMiddleware: RequestHandler;
  mcpOAuthProvider: OAuthServerProvider;
  mcpResourceMetadataUrl: string;
  config: { publicBackendUrl: string };
}

/** The largest MCP message accepted: the limit core's own server parses every JSON body with. */
const MCP_BODY_LIMIT = '10mb';

/** What a browser session is told on the remote callers' MCP endpoint. */
export const SESSION_NOT_ACCEPTED =
  'A signed-in session is not accepted here. Connect with an OAuth access token or a connection key.';

/**
 * The routes another service's SERVERS call to use this deployment as a
 * remote MCP server, and nothing else, for a host to mount alone at the root
 * of an app of its own (a public entry, say, in front of a private app):
 *
 *   POST        /api/mcp       — the MCP endpoint, for an OAuth access token,
 *                                a connection key or an exchanged internal token
 *   GET/DELETE  /api/mcp       — 405, as on core's own server
 *   GET         /.well-known/oauth-protected-resource/api/mcp
 *   GET         /.well-known/oauth-authorization-server
 *   POST        /register, /token, /revoke
 *
 * Left out, because a browser uses them under the person's session: the
 * OAuth `/authorize` step and the consent routes (`/api/mcp/oauth/*`), the
 * connection-key routes, `/api/mcp/bot-choices`, `/api/mcp/page-refusals`,
 * and `/api/mcp/local-token`. Core's own server keeps serving all of them.
 *
 * Built from the same handlers core's own server uses, with one difference:
 * a browser session is refused 401 on `POST /api/mcp`, with the challenge an
 * unauthenticated caller gets.
 *
 * The documents name the addresses derived from `PUBLIC_BACKEND_URL`, as on
 * core's own server, so the app this is mounted on and core's own server
 * must answer under that one host name (the person's browser is sent to
 * `/authorize` there). The router parses its own JSON bodies. The OAuth
 * endpoints rate-limit per `req.ip`: behind a proxy the host's app sets
 * `trust proxy` as core's does (`TRUST_PROXY`), or every caller shares the
 * proxy's address. No CORS is applied; a host that wants browser-based
 * clients on this app adds its own.
 */
export function createRemoteMcpRoutes(core: RemoteMcpRoutesDeps): express.Router {
  const refuseSession: RequestHandler = (req, res, next) => {
    if (req.mcpCallerKind === 'session') {
      sendMcpUnauthorized(res, core.mcpResourceMetadataUrl, SESSION_NOT_ACCEPTED);
      return;
    }
    next();
  };
  const router = express.Router();
  router.use(
    '/api',
    createMcpEndpointRoutes(
      core.mcpService,
      express.json({ limit: MCP_BODY_LIMIT }),
      core.mcpAuthMiddleware,
      refuseSession,
    ),
  );
  router.use(
    createMcpRemoteAuthRouter({
      provider: core.mcpOAuthProvider,
      ...mcpAuthServerUrls(core.config.publicBackendUrl),
    }),
  );
  return router;
}
