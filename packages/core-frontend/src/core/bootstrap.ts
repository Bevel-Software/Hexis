import {
  configureBranchModel,
  configureKbLayout,
  validateBranchModel,
  validateKbLayout,
  type KbLayout,
} from '@bevel-software/platform-shared';
// The pure module, NOT the `shared/mcp` barrel — the same reason `test-setup.ts`
// avoids it. This runs BEFORE React renders, and the barrel would drag the
// components and their icon imports into the boot path to set one string.
import { configureMcpUrl } from '../shared/mcp/connect-snippets';
import { configureMarketplaceGitUrl } from '../shared/marketplace-url';
// The pure module, for the same reason: no component may load on the boot path.
import { configureSpaceAddresses } from '../modules/spaces/utils/space-address';

/** What `GET /api/config` serves. Unauthenticated — see the route's comment. */
interface ServerConfig {
  branchModel: { defaultBranch: string; protectedBranches: string[] };
  /**
   * Optional because a browser can outlive the server it loaded from — a
   * cached bundle talking to a backend that predates this field must still
   * boot. `configureMcpUrl` falls back to the origin when it is absent, which
   * is what every connect surface did before this existed.
   */
  mcpUrl?: string;
  /**
   * Optional for the same version-skew reason: a server that predates the
   * field leaves the defaults in place, which is what it was running with.
   */
  kbLayout?: KbLayout;
  /** The per-user marketplace git remote; absent from an older server. */
  marketplaceGitUrl?: string;
  /** The folder of a workspace that holds the repository; absent from an older server. */
  kbDirName?: string;
}

/**
 * Fetch the deployment's configuration and apply it, BEFORE React renders.
 *
 * The branch model used to be baked into this bundle at build time (Vite
 * `define` over `process.env.DEFAULT_BRANCH`), which meant one artifact per
 * deployment and a rebuild to rename a branch. It now arrives from the server
 * — but it has to arrive before any component body reads `DEFAULT_BRANCH`,
 * which is why this is awaited by the entry point rather than done in an
 * effect. A component that rendered first would read an empty string and
 * build URLs pointing at a branch called nothing.
 *
 * Unauthenticated by necessity: the login screen and the router are on the
 * near side of having a session.
 */
export async function loadServerConfig(): Promise<void> {
  // No "already configured?" short-circuit: applying the same model twice is a
  // no-op, `configureBranchModel` only rejects an INVALID one, and the guard
  // made this function unobservable once anything had configured the module —
  // including its own tests.
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Could not load configuration (${res.status})`);
  const config = (await res.json()) as ServerConfig;
  /**
   * An UNCONFIGURED deployment is not a failure — it is the state the setup
   * screen exists for. A fresh install has no branch model yet, and
   * `configureBranchModel` throws on an empty one, so applying it blindly
   * turned first-run into "this deployment is not responding" and put the
   * screen that fixes it on the far side of the error.
   *
   * Leaving the model unset is safe because nothing that reads it renders
   * until `SetupGate` opens: the login screen does not use it, and everything
   * that does is behind the gate, which stays shut until the branch model is
   * among the settings that make setup complete.
   */
  const problem = validateBranchModel(config.branchModel);
  if (!problem) configureBranchModel(config.branchModel);

  // The KB layout has defaults, so an absent or invalid one is not a boot
  // failure either: the module keeps its defaults, which is exactly what an
  // older server that omits the field is running with.
  //
  // The guide's file name is read the same way, one field at a time: a server
  // from before it was configurable serves the three folders and no guide, and
  // taking the whole layout as unusable over that would put a deployment that
  // renamed its ROOTS back on the default folder names in the browser alone.
  const layout = config.kbLayout;
  if (
    layout &&
    typeof layout.knowledgeBaseDir === 'string' &&
    typeof layout.skillsDir === 'string' &&
    typeof layout.pluginsDir === 'string'
  ) {
    const proposed = {
      ...layout,
      agentsFile: typeof layout.agentsFile === 'string' ? layout.agentsFile : undefined,
    };
    if (!validateKbLayout(proposed)) configureKbLayout(proposed);
  }

  /**
   * Unconditional, and deliberately not guarded by the branch-model check
   * above: an unconfigured deployment still has a real address, and the
   * connect surfaces are among the few things worth showing on one. Absent or
   * unparseable input is not an error here either — it falls back to the
   * origin rather than taking down the boot for a snippet.
   */
  configureMcpUrl(config.mcpUrl);
  configureMarketplaceGitUrl(config.marketplaceGitUrl);
  // Before the first address is read: an address that names a space is read
  // with this folder name. A server from before the field leaves the default.
  if (typeof config.kbDirName === 'string' && config.kbDirName) configureSpaceAddresses({ kbDirName: config.kbDirName });
}

/**
 * What to show when the above fails.
 *
 * Deliberately NOT a React tree: the failure means the app cannot be
 * configured, so mounting it to explain that would be mounting the thing that
 * does not work. Plain DOM, no dependencies, and it says the one useful thing —
 * this is the server's problem, not yours.
 */
export function renderConfigFailure(root: HTMLElement, err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);
  root.textContent = '';
  const wrap = document.createElement('div');
  wrap.setAttribute('role', 'alert');
  wrap.style.cssText =
    'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
    'height:100vh;gap:.5rem;font-family:system-ui,sans-serif;color:#334155;padding:1.5rem;text-align:center';
  const title = document.createElement('h1');
  title.textContent = 'This deployment is not responding';
  title.style.cssText = 'font-size:1.125rem;font-weight:600;margin:0';
  const body = document.createElement('p');
  body.textContent = 'The server could not be reached for its configuration. Try again shortly.';
  body.style.cssText = 'margin:0;font-size:.875rem';
  const small = document.createElement('p');
  small.textContent = detail;
  small.style.cssText = 'margin:0;font-size:.75rem;color:#94a3b8';
  wrap.append(title, body, small);
  root.append(wrap);
}
