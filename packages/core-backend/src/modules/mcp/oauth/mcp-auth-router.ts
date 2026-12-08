import express from 'express';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { createOAuthMetadata, mcpAuthMetadataRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';

/**
 * Token requests one client address may make per window on `POST /token`.
 * Bevel for Copilot reaches every deployment through one relay, so every
 * Copilot user's sign-in and hourly refresh arrives from that relay's single
 * address; the SDK's default of 50 per 15 minutes refused a deployment with a
 * few dozen such users. 1,000 carries about 4,000 active users while one
 * attacking address is still slowed down.
 */
export const MCP_TOKEN_REQUESTS_PER_WINDOW = 1000;

/** The window the SDK's token limiter counts in (its own default). */
const MCP_TOKEN_RATE_WINDOW_MS = 15 * 60 * 1000;

export interface McpAuthRouterOptions {
  provider: OAuthServerProvider;
  issuerUrl: URL;
  resourceServerUrl: URL;
}

/**
 * The deployment's MCP endpoint and its authorization server's issuer, both
 * derived from its public address — the one derivation every app that serves
 * the MCP endpoint or its OAuth documents uses, so the documents name the
 * same addresses wherever they are served.
 *
 * Userinfo is STRIPPED from the resource: a `PUBLIC_BACKEND_URL` spelled with
 * `user:pass@` (a basic-auth proxy in front of the deployment, say) would
 * otherwise be republished verbatim by the unauthenticated `/api/config` and
 * the 401 challenge's `resource_metadata` pointer. The issuer is the address
 * as configured, as it always has been.
 */
export function mcpAuthServerUrls(publicBackendUrl: string): { issuerUrl: URL; resourceServerUrl: URL } {
  const resourceServerUrl = new URL('/api/mcp', publicBackendUrl);
  resourceServerUrl.username = '';
  resourceServerUrl.password = '';
  return { issuerUrl: new URL(publicBackendUrl), resourceServerUrl };
}

/**
 * Assembled as the SDK's `mcpAuthRouter` assembles it, from the SDK's own
 * handlers, so the endpoints a remote server calls can be served without
 * `/authorize`. Only the token limit is set here; the SDK keeps its window,
 * headers and `too_many_requests` body, and every other endpoint keeps the
 * SDK's default limit. The client address is the app's `req.ip`, so it
 * follows the app's `trust proxy` setting.
 */
function assemble(opts: McpAuthRouterOptions, withAuthorize: boolean): express.Router {
  const options = { ...opts, scopesSupported: ['mcp'], resourceName: 'Bevel MCP' };
  const oauthMetadata = createOAuthMetadata(options);
  const pathOf = (url: string) => new URL(url).pathname;
  const router = express.Router();
  if (withAuthorize) {
    router.use(pathOf(oauthMetadata.authorization_endpoint), authorizationHandler({ provider: opts.provider }));
  }
  router.use(
    pathOf(oauthMetadata.token_endpoint),
    tokenHandler({
      provider: opts.provider,
      rateLimit: { windowMs: MCP_TOKEN_RATE_WINDOW_MS, max: MCP_TOKEN_REQUESTS_PER_WINDOW },
    }),
  );
  router.use(
    mcpAuthMetadataRouter({
      oauthMetadata,
      resourceServerUrl: opts.resourceServerUrl,
      scopesSupported: options.scopesSupported,
      resourceName: options.resourceName,
    }),
  );
  if (oauthMetadata.registration_endpoint) {
    router.use(
      pathOf(oauthMetadata.registration_endpoint),
      clientRegistrationHandler({ clientsStore: opts.provider.clientsStore }),
    );
  }
  if (oauthMetadata.revocation_endpoint) {
    router.use(pathOf(oauthMetadata.revocation_endpoint), revocationHandler({ provider: opts.provider }));
  }
  return router;
}

/**
 * The MCP OAuth 2.1 authorization server, whole: /authorize, /token,
 * /register, /revoke and the /.well-known metadata documents. Core's own
 * server mounts this one at the app root.
 */
export function createMcpAuthRouter(opts: McpAuthRouterOptions): express.Router {
  return assemble(opts, true);
}

/**
 * The same authorization server WITHOUT `/authorize`: the endpoints a remote
 * client's servers call (the metadata documents, /register, /token, /revoke).
 * `/authorize` opens in the person's own browser and stays on the app that
 * serves the consent page. The metadata still names `/authorize` at the
 * issuer's address, so both apps must answer under one host name.
 */
export function createMcpRemoteAuthRouter(opts: McpAuthRouterOptions): express.Router {
  return assemble(opts, false);
}
