import type { KbContext } from '../shared/kb-context.js';

/** The two addresses the server derives once and hands to {@link publicConfig}. */
export interface PublicConfigAddresses {
  /** The per-user marketplace git remote, userinfo stripped. */
  marketplaceGitUrl: string;
  /** This deployment's MCP endpoint, the same value the OAuth metadata publishes. */
  mcpUrl: string;
}

/**
 * The body of the unauthenticated `GET /api/config`: the handful of facts the
 * browser needs BEFORE it can render anything, and what a local bridge
 * learns about a deployment from one request.
 *
 * Unauthenticated on purpose. The login screen, the router and every module
 * that reads `DEFAULT_BRANCH` are loaded before a session exists, so a gated
 * endpoint could not answer in time. What it discloses is two branch names,
 * which every change request and every URL already shows to anyone who does
 * get in, and nothing about the repository they live in.
 *
 * This replaces baking the values into the frontend bundle at build time.
 * One artifact now serves any deployment, and renaming a branch no longer
 * means a rebuild.
 *
 * A pure function of its inputs, so the payload is testable without a server.
 * `kb` is read at call time, not captured: the branch model arrives from the
 * setup screen on a fresh deployment, and the next `/api/config` after that
 * save has to carry it.
 */
export function publicConfig(kb: KbContext, { marketplaceGitUrl, mcpUrl }: PublicConfigAddresses) {
  return {
    // The branch the interface starts on. A deployment with no repository
    // from before spaces starts on the first one its spaces have, and says
    // none while it has no space.
    branchModel: {
      defaultBranch: kb.landingBranch,
      protectedBranches: kb.defaultBranch ? [...kb.protectedBranches] : kb.landingBranch ? [kb.landingBranch] : [],
    },
    /**
     * The three renameable KB roots, for the same reason as the branch
     * model: the file tree, the library router and every path rule read
     * them, and they used to be compile-time constants.
     */
    kbLayout: kb.layout,
    /**
     * The folder of a workspace that holds the repository: the second
     * segment of every file address the application reads. The browser
     * needs it before it has a workspace, to read an address that names a
     * space (`/knowledge/<Space>/<path>`).
     */
    kbDirName: kb.kbDirName,
    /**
     * The per-user marketplace git remote (see modules/marketplace). Same
     * derivation as `mcpUrl`: our address, userinfo stripped; the caller
     * adds their own connection key.
     */
    marketplaceGitUrl,
    /**
     * The same value the OAuth metadata publishes (see `mcpResourceUrl`).
     *
     * The frontend used to build this from `window.location.origin`, which
     * is the browser's idea of our address rather than ours. The two agree
     * on a simple deployment and disagree behind a proxy, on a second
     * domain, or on an internal hostname, and the one that decides whether
     * a connection works is this one.
     *
     * That was survivable while every surface was copy-paste: a human sees
     * the host before pasting it. It stops being survivable the moment we
     * hand the URL to a third party (a connector install link), where
     * nobody reads it and the failure surfaces inside someone else's UI.
     */
    mcpUrl,
    /**
     * This deployment serves `GET /api/agent/instructions` and sends
     * instructions on every MCP handshake (see modules/agent-instructions).
     * The local `hexis-mcp` bridge fetches the text only when this is
     * advertised; its absence is how an older deployment looks. A capability
     * flag rather than a probe, because an unknown `/api/*` path on an older
     * deployment falls through to the JWT mounts and answers 401, which the
     * bridge would read as an expired sign-in.
     */
    agentInstructions: true as const,
    /**
     * This deployment serves `GET /api/agent/catalog-revision`, the per-caller
     * fingerprint of the released tool manuals and skills (see
     * core/catalog-revision.ts). The local `hexis-mcp` bridge polls it to
     * learn that a manual or a skill changed under a connection nobody can
     * push to; without it the bridge keeps the toolset it started with.
     *
     * A capability flag rather than a probe, for exactly the reason above: an
     * unknown `/api/*` path on an older deployment falls through to the JWT
     * mounts and answers 401, and a poller reading that as a dead credential
     * would tell the user to mint a new key for a route that simply is not
     * there.
     */
    catalogRevision: true as const,
    /**
     * This deployment serves `GET /api/agent/tool-hints`, the read-only hint
     * of every platform tool and code-mode meta-tool (see
     * modules/tool-registry/read-only-hints.ts). The local `hexis-mcp` bridge
     * reads it on every `tools/list` only when this is advertised — on the
     * same terms as the two flags above: an older deployment answers the
     * unknown route with 401, and an OAuth bridge reads a 401 as an expired
     * token and refreshes its sign-in on every listing.
     */
    toolHints: true as const,
  };
}
