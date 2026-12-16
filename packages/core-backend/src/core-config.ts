import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultKbTemplateDir, defaultStarterPacksDir } from './assets.js';
import { assertKeyDecodesTo32Bytes } from './shared/token-crypto.js';
import { DEFAULT_GIT_TIMEOUT_MS } from './modules/version-control/git/node-git-runner.js';
import { DEFAULT_DB_SCHEMA, assertSchemaName } from './modules/database/connection.js';
import { logger } from './shared/logging.js';
import { hasControlCharacter } from './modules/kb-fs/repo-path.js';
import { sanitizedPath } from './shared/printable.js';
import { parseEmailDomainList } from './shared/email-domains.js';
import { workerSizingFromEnv, workersFromEnv, type StateBackend, type WorkerSizing } from './supervisor/workers-env.js';

const log = logger('config');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/** The largest delay a Node timer honours; anything larger fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The Postgres connection string: `DATABASE_URL` if given, otherwise built
 * from the `POSTGRES_*` parts.
 *
 * The composition lives HERE rather than in docker-compose because expressing
 * it there needed a nested default — `${DATABASE_URL:-postgresql://${POSTGRES_USER:-…}…}`
 * — and deployment UIs that scan compose with a regex rather than a YAML
 * parser truncate that at the first closing brace, offering the operator a
 * variable whose value is the fragment `postgresql://${POSTGRES_USER:-bevel`.
 * A malformed connection string presented as configuration is worse than no
 * configuration at all.
 *
 * It is also the better home for it: the parts are URL-ENCODED, which shell
 * interpolation cannot do — a password containing `@`, `/` or `:` silently
 * produced an unparseable URL, and "check your password" is not the error
 * anyone got.
 */
export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.DATABASE_URL || '').trim();
  if (explicit) return explicit;
  const user = encodeURIComponent(env.POSTGRES_USER || 'bevel');
  const password = encodeURIComponent(env.POSTGRES_PASSWORD || 'bevel');
  // `localhost` suits a local `pnpm dev`; compose passes the service name.
  const host = (env.POSTGRES_HOST || 'localhost').trim();
  const port = (env.POSTGRES_PORT || '5432').trim();
  const database = encodeURIComponent(env.POSTGRES_DB || 'bevel');
  return `postgresql://${user}:${password}@${host}:${port}/${database}`;
}

/**
 * `url` with any `user:pass@` removed and EVERY OTHER BYTE KEPT. Not a
 * `new URL(...).toString()` round-trip: that drops a default port, lowercases
 * the host and re-encodes, and a provider comparing redirect URIs as exact
 * strings (Entra, Okta) would refuse the one an admin registered.
 *
 * Through the LAST `@` before the path, query or fragment: a password can
 * carry an unencoded `@` of its own (`https://u:p@ss@host`), and stopping at
 * the first would leave `ss@` — most of the credential — in what is kept.
 */
export function withoutUserinfo(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1');
}

/**
 * Everything ONE knowledge base's service graph is built from — the values
 * that differ between two knowledge bases a process might host. A
 * single-tenant deployment reads them from the environment ({@link CoreConfig});
 * a host serving several builds one of these per tenant from its registry.
 * `createCoreServices` takes this shape, so the two are the same code path.
 *
 * `port`, `nodeEnv` and `trustProxy` are process facts a graph still needs
 * (the loopback address the MCP proxy dials, cookie flags, the proxy hop
 * count its Express app trusts), so they appear here as well as on
 * {@link ProcessConfig}: a tenant's config carries the values of the process
 * it runs in.
 */
export interface TenantConfig {
  readonly port: number;
  readonly databaseUrl: string;
  /** The Postgres schema this knowledge base's tables live in. `public` for a single-tenant deployment. */
  readonly dbSchema: string;
  readonly nodeEnv: string;
  readonly tenantId: string;
  /** The credential prefixes derived from `tenantId` — see the getters on {@link CoreConfig}. */
  readonly externalApiKeyPrefix: string;
  readonly internalTokenPrefix: string;
  readonly uploadTokenPrefix: string;
  readonly mcpOAuthTokenPrefix: string;
  readonly workspacesRoot: string;
  readonly backupsRoot: string;
  readonly agentUploadsRoot: string;
  readonly docExtractCacheRoot: string;
  readonly jwtSecret: string;
  readonly adminEmail: string;
  readonly adminPassword: string;
  readonly oidcIssuerUrl: string;
  readonly oidcClientId: string;
  readonly oidcClientSecret: string;
  readonly oidcScopes: string;
  readonly oidcProviderLabel: string;
  readonly kbRepoUrl: string;
  readonly kbDirName: string;
  readonly gitUsername: string;
  readonly gitToken: string;
  readonly kbTemplateDir: string;
  readonly starterPacksDir: string;
  readonly updateCheckEnabled: boolean;
  readonly pinPackageJsonDependencies: boolean;
  readonly loginPasswordEnabled: boolean;
  readonly allowedEmailDomains: string[];
  readonly secretsEncKey: string;
  readonly internalTokenSecret: string;
  readonly embedSharedSecret: string;
  readonly trustProxy: string;
  readonly gitTimeoutMs: number;
  readonly publicBackendUrl: string;
  readonly publicFrontendUrl: string;
  readonly configuredPublicFrontendUrl: string | null;
  /**
   * Where this graph's own REST surface is reached from inside the process
   * (the MCP proxy dials it, and seeds it into the UTCP manuals it builds).
   * Unset, `http://127.0.0.1:<port>`; a tenant host names its tenant on the
   * path — see `tenancy/tenant-host.ts`.
   */
  readonly loopbackBaseUrl?: string;
  /**
   * The environment the deployment settings (repository, git credential,
   * branch model, SSO, sync secret, …) resolve against before the stored
   * layer. Unset, the process's own. A tenant host builds one per tenant
   * from its record, so a variable set on the host process never reaches
   * every tenant and a record's values behave as environment-pinned ones.
   */
  readonly settingsEnv?: NodeJS.ProcessEnv;
  /**
   * Where this graph keeps what outlives a request (see `contracts/state`):
   * `memory`, inside this process, for a deployment of one server-worker;
   * `postgres`, shared by every server-worker of the deployment. Unset,
   * `memory`. A process that is one of several workers must say `postgres`:
   * its locks, signals and pending records would otherwise be invisible to
   * the others.
   */
  readonly stateBackend?: StateBackend;
  /** The supervisor's number for this server-worker, for its log lines and its id. Unset in a deployment of one. */
  readonly workerSlot?: string;
  /**
   * Which start of the deployment this server-worker belongs to: the
   * supervisor gives every worker of one start the same id, and a worker it
   * starts again later that id too. What lets the workers run the startup
   * phase once per start. Unset in a deployment of one worker.
   */
  readonly bootId?: string;
}

// How many server-workers there are and where they keep shared state is read
// by the supervisor too, which loads nothing of the application: the reading
// lives with it, and is the same function here.
export { workerSizingFromEnv, workersFromEnv, type StateBackend, type WorkerSizing };

/**
 * What the PROCESS is configured with, independent of how many knowledge
 * bases it serves: where it listens, which proxy hops it trusts, and the
 * environment name. A single-tenant deployment's {@link CoreConfig} is both
 * this and its one tenant's {@link TenantConfig}.
 */
export interface ProcessConfig {
  readonly port: number;
  readonly nodeEnv: string;
  readonly trustProxy: string;
}

/**
 * Configuration for the CORE platform: the git-backed workspace and version control,
 * skills, tools, secrets vault, access control, and the MCP surface. Contains
 * NO LLM, connector, or SSO-provider settings — those live on the enterprise
 * `AppConfig` (config.ts), which extends this class. A core-only deployment
 * boots from exactly these env vars.
 */
export class CoreConfig implements TenantConfig, ProcessConfig {
  readonly port: number;
  readonly databaseUrl: string;
  /**
   * The Postgres schema this deployment's tables live in (`DB_SCHEMA`,
   * default `public`). Set it to host this knowledge base beside others in
   * one database, each on a schema of its own; see
   * `modules/database/connection.ts` for what that changes.
   */
  readonly dbSchema: string;
  readonly nodeEnv: string;
  /**
   * Tenant slug injected into every credential prefix so a deploy can brand its
   * keys (`<tenant>_…` external API keys, `<tenant>-int_…` internal tokens,
   * `<tenant>-up_…` upload tokens). Defaults to `bevel`. Changing it on an
   * existing deployment invalidates previously minted keys/tokens (their
   * prefix no longer matches), so pick it once. Lowercase alphanumeric only —
   * `_` and `-` are reserved as prefix separators.
   */
  readonly tenantId: string;
  readonly workspacesRoot: string;
  /**
   * Sibling-to-`workspacesRoot` location for the diff-review backup ledger.
   * Layout mirrors `workspacesRoot` one-to-one: each user's repo lives at
   * `<workspacesRoot>/<userId>/<repo>/...` and its backup at
   * `<backupsRoot>/<userId>/<repo>/...`. Default sits next to workspaces so
   * the two move together when ops point them at a different volume.
   */
  readonly backupsRoot: string;
  /**
   * Sibling-to-`workspacesRoot` location for the bytes an agent uploads with
   * `request_file_upload`, held until `apply_file_upload` lands them (or their
   * token expires, whichever comes first). BESIDE the workspaces, never inside
   * one, and that placement is the point: an upload is content the server has
   * accepted but not yet judged, so no file tool may name it — every workspace
   * path resolves against a branch's checkout, and there is no spelling of one
   * that reaches in here. Ephemeral and never committed.
   *
   * `AGENT_UPLOADS_ROOT` overrides it, and the placement is CHECKED at boot
   * (`assertUploadsRootOutsideWorkspaces`): a value inside `workspacesRoot` —
   * or one that resolves there through a link — refuses to start rather than
   * quietly staging unjudged bytes where the file tools read.
   */
  readonly agentUploadsRoot: string;
  /**
   * Sibling-to-`workspacesRoot` location for the document-extraction cache —
   * text extracted from office documents/PDFs (`read_file`/`grep`), keyed by
   * git blob sha. Derived data only: safe to delete at any time, never
   * committed, size-bounded by the cache itself.
   */
  readonly docExtractCacheRoot: string;
  readonly jwtSecret: string;
  /**
   * The deployment's owner. REQUIRED — three separate jobs rest on it, and a
   * deployment without one has no way to be administered:
   *
   *  - always recognized as an admin (see AdminAccessService), whatever the
   *    sign-in method, so a KB whose `roles.yaml` does not list them yet is
   *    still administrable;
   *  - written as the sole Admin into the `roles.yaml` generated when an EMPTY
   *    KB remote is seeded (this replaced `SEED_ADMIN_EMAILS`, which asked for
   *    the same answer a second time);
   *  - half of the bootstrap password credential below.
   */
  readonly adminEmail: string;
  /**
   * Password half of the bootstrap credential, checked directly against the
   * environment at login time (never stored) so a fresh deployment can sign in
   * before any account exists. Captured ONCE here, so changing or unsetting it
   * takes effect on the next restart rather than at once — accounts in the
   * database are unaffected either way.
   *
   * Required only when password login is ENABLED. An SSO-only deployment
   * (`LOGIN_PASSWORD=false`) would otherwise have to mint a shared password
   * the server is configured to reject — an unused credential someone still
   * has to store and rotate. The admin identity above is required either way,
   * so "there is always an identifiable admin" holds regardless.
   */
  readonly adminPassword: string;
  /**
   * Generic OIDC single sign-on (any spec-compliant provider: Entra, Okta,
   * Auth0, Keycloak, Google, …). Enabled when issuer URL + client id + client
   * secret are ALL set; the issuer's `/.well-known/openid-configuration` is
   * discovered at first use. The redirect URI to register with the provider is
   * `<PUBLIC_BACKEND_URL>/api/auth/oidc/callback`.
   */
  readonly oidcIssuerUrl: string;
  readonly oidcClientId: string;
  readonly oidcClientSecret: string;
  /** Space-separated scopes requested (default `openid profile email`). */
  readonly oidcScopes: string;
  /** Login-button label (default "Single sign-on"). */
  readonly oidcProviderLabel: string;
  /** Clone/push URL for the KB repo. Any https git host (GitHub, GitLab, Bitbucket, Azure DevOps, self-hosted). */
  readonly kbRepoUrl: string;
  /** Directory name the KB lives under inside each user's workspace dir. */
  readonly kbDirName: string;
  /**
   * Username sent in the git-over-HTTPS Basic credential (password = the git
   * token). All major hosts accept a token as the password but differ on the
   * username: GitHub `x-access-token` (default), GitLab `oauth2`, Bitbucket
   * `x-token-auth`, Azure DevOps any non-empty value. Set `GIT_USERNAME` per
   * host. Restricted to a safe charset because it's interpolated into the
   * credential-helper shell snippet.
   */
  readonly gitUsername: string;
  /**
   * The git token the environment supplied (`GIT_TOKEN`, or the legacy
   * `GITHUB_TOKEN` / `GH_TOKEN`), or `''`. The setup screen's stored token is
   * read through the settings service instead; the composition root folds
   * the two into the runner's credentials, environment first.
   */
  readonly gitToken: string;
  /**
   * Filesystem path to the KB seed template (the `kb-template/` folder shipped
   * inside this package — see `defaultKbTemplateDir()`). The seeder reads this
   * to initialise an empty KB remote, and to top-up missing scaffolding on an
   * existing one. Override with `KB_TEMPLATE_DIR`.
   */
  readonly kbTemplateDir: string;
  /**
   * Filesystem path to the starter packs a new knowledge base's admin may
   * pick from (the `starter-packs/` folder shipped inside this package — see
   * `defaultStarterPacksDir()`): one folder per team, each a `pack.yaml` with
   * the pages and the plugin it adds. A distribution offers its own with
   * `STARTER_PACKS_DIR`; a folder holding no valid pack offers none.
   */
  readonly starterPacksDir: string;
  /**
   * In-app update check. When true (default), `GET /api/update-check` lazily
   * asks api.github.com for the newest Hexis release — only when an admin's
   * browser asks, cached for hours, never on a timer — so admins see a quiet
   * banner when this deployment is behind. The request carries nothing but
   * the request itself: no token, no identifier, no telemetry. Set
   * `UPDATE_CHECK=false` for air-gapped deployments or anyone who objects to
   * the phone-home; disabled, the server never makes the call.
   */
  readonly updateCheckEnabled: boolean;
  /**
   * `PIN_PACKAGE_JSON_DEPENDENCIES=true` pins the versions of a `package.json`
   * that a person or an agent writes whole (file tools, editor save, upload,
   * batch, archive landing): a range in `dependencies`, `devDependencies` or
   * `optionalDependencies` takes the version its sibling `package-lock.json`
   * installs, and a range no lockfile resolves refuses the write (422
   * `package-json-unpinned`). Copies, moves and appends keep their bytes, and
   * a save to a draft without a checkout is not pinned. For a knowledge base
   * whose pipeline requires exact pins. Default off: bytes land as written.
   */
  readonly pinPackageJsonDependencies: boolean;
  /**
   * Password-login toggle for the login screen. Default enabled; set
   * `LOGIN_PASSWORD=false` to hide the method AND reject `/auth/login`
   * server-side. SSO methods are separate `AuthProviderPlugin`s wired by the
   * composition root — their toggles live with their configuration.
   */
  readonly loginPasswordEnabled: boolean;
  /**
   * Optional allow-list of email domains for SSO — part of the OIDC
   * configuration, and only meaningful alongside it.
   *
   * SSO AUTO-PROVISIONS: `loginWithSso` upserts the account on first sign-in,
   * with no admin approval step. Against a single-tenant issuer the issuer is
   * already the boundary and this is belt-and-braces; against a multi-tenant
   * one (Google, the Entra `common` endpoint, Auth0 with social connections)
   * it is the ONLY boundary — without it, anyone the issuer will authenticate
   * provisions themselves into the deployment.
   *
   * Deliberately NOT applied to the other two entry points. An account an
   * admin created is vetted by the act of creating it, and password login can
   * only reach an account that already exists — so a check there would gate
   * nothing while being able to lock out a bootstrap admin whose own address
   * sits outside the list.
   *
   * Comma/whitespace-separated; empty (default) allows any email. Matches the
   * domain exactly or as a subdomain, and a leading `@` or `.` is tolerated:
   * `ALLOWED_EMAIL_DOMAINS=bevel.software, example.com` works as expected.
   */
  readonly allowedEmailDomains: string[];
  /**
   * 32-byte key (hex or base64) for AES-256-GCM encryption of core at-rest
   * secrets: the secrets-vault values and the MCP OAuth client secrets/tokens.
   * Read from `SECRETS_ENC_KEY`, falling back to the legacy
   * `CONNECTOR_CONFIG_ENC_KEY` → `SHAREPOINT_TOKEN_ENC_KEY` chain so existing
   * deploys keep decrypting without re-keying.
   *
   * REQUIRED. It used to be optional, with the failure surfacing only when
   * somebody wrote a secret — which now includes the git token typed into the
   * setup screen, so an unset key turns the first-run flow into a dead end at
   * the last step. Refusing to boot names the variable instead.
   */
  readonly secretsEncKey: string;
  /**
   * Optional dedicated HMAC key for internal (loopback) tokens. Unset
   * (default) → the composition root derives a domain-separated key from
   * `JWT_SECRET`, so every process sharing the deployment env (the server,
   * a routine CLI, a second replica) mints tokens the server verifies. Set
   * `INTERNAL_TOKEN_SECRET` to rotate the internal tool surface's credential
   * independently of user sessions.
   */
  readonly internalTokenSecret: string;
  /**
   * The shared secret the Atlassian connector presents to \`POST
   * /api/embed/token\` (\`EMBED_SHARED_SECRET\`). Unset on a deployment that
   * has no connector pointed at it, which 404s that one route — the embed
   * surface itself needs no secret, because the MCP App mints through the
   * authenticated MCP session instead.
   *
   * There is deliberately NO framing setting beside it: any site may frame
   * the embed page (see the embed module), so there is no allowlist to keep.
   */
  readonly embedSharedSecret: string;
  /**
   * Express `trust proxy` setting, from `TRUST_PROXY`: the number of reverse
   * proxy hops in front of this backend (e.g. `1`), or an address/CIDR list
   * (`loopback`, `10.0.0.0/8`). Unset (default) → forwarded headers are
   * IGNORED and `req.ip` is the socket peer — correct for direct exposure,
   * but behind a proxy it makes every client share the proxy's IP (so the
   * per-IP login rate limit would pool all users). Set it to the actual hop
   * count — never a blanket trust — so clients can't spoof X-Forwarded-For.
   * With `DOMAIN` set (the bundled Caddy fronts the deployment) it defaults
   * to `1` instead — see the derivation in the constructor.
   */
  readonly trustProxy: string;
  /**
   * Deadline in milliseconds on every git command, after which the child is
   * killed and the call fails (see `modules/version-control/git/node-git-runner.ts`).
   *
   * Configurable because the right ceiling depends on the deployment's own git
   * host and the size of its knowledge base: a first clone over a slow link can
   * legitimately take minutes, and a deadline that cuts it off turns a working
   * deployment into a broken one. Without a knob the remedy for a false timeout
   * would be a release.
   */
  readonly gitTimeoutMs: number;
  /**
   * Public base URL of THIS backend, used to build OAuth redirect URIs.
   * Must match a redirect URI registered with the OAuth provider(s).
   * Defaults to `https://<DOMAIN>` when `DOMAIN` is set.
   */
  readonly publicBackendUrl: string;
  /**
   * Public base URL of the frontend, where callbacks redirect post-login.
   * Defaults to `https://<DOMAIN>` when `DOMAIN` is set, else to the backend
   * origin in production (the backend serves the SPA) and Vite's `:5173` in
   * development.
   */
  readonly publicFrontendUrl: string;
  /**
   * The public frontend address when one is actually configured
   * (`PUBLIC_FRONTEND_URL`, `https://<DOMAIN>`, or a production
   * `PUBLIC_BACKEND_URL`), else null. Unlike `publicFrontendUrl` it never
   * falls back to a local default, so a link built from it is one a person
   * outside the deployment can open.
   */
  readonly configuredPublicFrontendUrl: string | null;
  /** See {@link TenantConfig.stateBackend} and {@link workersFromEnv}. */
  readonly stateBackend: StateBackend;
  /** How many server-workers the deployment runs: `SERVER_WORKERS`, default 1. */
  readonly serverWorkers: number;
  /** Set by the supervisor in each server-worker's environment (`SERVER_WORKER_SLOT`). */
  readonly workerSlot: string | undefined;
  /** Set by the supervisor in each server-worker's environment (`SERVER_BOOT_ID`). */
  readonly bootId: string | undefined;

  constructor() {
    const { workers, stateBackend } = workersFromEnv();
    this.serverWorkers = workers;
    this.stateBackend = stateBackend;
    this.workerSlot = (process.env.SERVER_WORKER_SLOT || '').trim() || undefined;
    this.bootId = (process.env.SERVER_BOOT_ID || '').trim() || undefined;
    this.port = parseInt(process.env.PORT || '3001', 10);
    this.databaseUrl = resolveDatabaseUrl();
    this.dbSchema = assertSchemaName((process.env.DB_SCHEMA || DEFAULT_DB_SCHEMA).trim());
    this.nodeEnv = process.env.NODE_ENV || 'development';
    this.tenantId = (process.env.TENANT_ID || 'bevel').trim().toLowerCase();
    if (!/^[a-z0-9]+$/.test(this.tenantId)) {
      throw new Error(
        `TENANT_ID must be lowercase alphanumeric (no separators); got "${this.tenantId}"`,
      );
    }
    this.workspacesRoot = process.env.WORKSPACES_ROOT || path.resolve(process.cwd(), 'workspaces');
    this.backupsRoot = process.env.BACKUPS_ROOT || path.resolve(this.workspacesRoot, '..', 'backups');
    this.agentUploadsRoot =
      process.env.AGENT_UPLOADS_ROOT || path.resolve(this.workspacesRoot, '..', 'agent-uploads');
    this.docExtractCacheRoot =
      process.env.DOC_EXTRACT_CACHE_ROOT || path.resolve(this.workspacesRoot, '..', 'doc-extract-cache');
    // Required, and checked BEFORE the auth routes it signs for are ever
    // mounted. Empty, the first login attempt fails deep inside the JWT library
    // with a message about a missing key — a boot error naming the variable is
    // the same information, hours earlier.
    this.jwtSecret = (process.env.JWT_SECRET || '').trim();
    if (!this.jwtSecret) {
      throw new Error(
        'JWT_SECRET is required — it signs login sessions. Generate one with: ' +
          `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
      );
    }
    // Parsed here rather than beside the other toggles below: whether the
    // bootstrap PASSWORD is required depends on it.
    this.loginPasswordEnabled =
      (process.env.LOGIN_PASSWORD ?? 'true').trim().toLowerCase() !== 'false';
    this.adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    this.adminPassword = process.env.ADMIN_PASSWORD || '';
    if (!this.adminEmail) {
      throw new Error(
        'ADMIN_EMAIL is required — the address that owns this deployment. It is ' +
          'always treated as an admin (whatever the sign-in method) and is written ' +
          'as the initial Admin when an empty knowledge-base repo is seeded.',
      );
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.adminEmail)) {
      throw new Error(`ADMIN_EMAIL is not a valid email: "${this.adminEmail}"`);
    }
    // Only when password login can actually be used. An SSO-only deployment
    // has no use for this value and should not have to hold one.
    if (this.loginPasswordEnabled && !this.adminPassword) {
      throw new Error(
        'ADMIN_PASSWORD is required while password login is enabled — it is the ' +
          'credential that signs in before any account exists. Set it, or set ' +
          'LOGIN_PASSWORD=false if this deployment signs in through SSO only.',
      );
    }
    this.oidcIssuerUrl = (process.env.OIDC_ISSUER_URL || '').trim().replace(/\/+$/, '');
    this.oidcClientId = (process.env.OIDC_CLIENT_ID || '').trim();
    this.oidcClientSecret = (process.env.OIDC_CLIENT_SECRET || '').trim();
    this.oidcScopes = (process.env.OIDC_SCOPES || 'openid profile email').trim();
    this.oidcProviderLabel = (process.env.OIDC_PROVIDER_LABEL || 'Single sign-on').trim();
    if (this.oidcIssuerUrl) {
      // Parse-validate so a typo'd issuer fails at boot, not at first login.
      try {
        new URL(this.oidcIssuerUrl);
      } catch {
        throw new Error(`OIDC_ISSUER_URL is not a valid URL: "${this.oidcIssuerUrl}"`);
      }
    }
    // No default, and no longer fatal when absent: an unconfigured deployment
    // boots into the setup screen, where an admin supplies it (and where the
    // value can be verified against the real remote before it is saved). What
    // stays fatal is a value that is present and WRONG — see
    // `validateKbIdentity` — because that surfaces later as a confusing clone
    // failure instead of a clear one now.
    this.kbRepoUrl = (process.env.KB_REPO_URL || '').trim();
    this.kbDirName = (process.env.KB_DIR_NAME || '').trim();
    // Provider-neutral git token: operators can set GIT_TOKEN (or the legacy
    // GITHUB_TOKEN / GH_TOKEN). Read here, never written back: the git runner
    // hands the token in effect to each child it spawns, so the process
    // environment does not need to carry it, and a server hosting several
    // knowledge bases could not carry all of theirs. GIT_TOKEN takes
    // PRECEDENCE: it's the provider-neutral name, so setting it must override
    // a stale legacy GITHUB_TOKEN (e.g. when switching the KB from GitHub to
    // GitLab), not be shadowed by it.
    this.gitToken = (process.env.GIT_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
    this.gitUsername = (process.env.GIT_USERNAME || 'x-access-token').trim();
    // Interpolated into the credential-helper shell snippet, so reject anything
    // that isn't a plain token — no quotes, spaces, or shell metacharacters.
    if (!/^[A-Za-z0-9._-]+$/.test(this.gitUsername)) {
      throw new Error(
        `GIT_USERNAME must match [A-Za-z0-9._-]+ (a plain auth username); got "${this.gitUsername}"`,
      );
    }
    // Default: the `kb-template/` folder shipped inside this package (works
    // both from src/ and compiled dist/ — see assets.ts).
    this.kbTemplateDir = process.env.KB_TEMPLATE_DIR || defaultKbTemplateDir();
    this.starterPacksDir = process.env.STARTER_PACKS_DIR || defaultStarterPacksDir();
    this.updateCheckEnabled =
      (process.env.UPDATE_CHECK ?? 'true').trim().toLowerCase() !== 'false';
    this.pinPackageJsonDependencies =
      (process.env.PIN_PACKAGE_JSON_DEPENDENCIES ?? '').trim().toLowerCase() === 'true';
    this.allowedEmailDomains = parseEmailDomainList(process.env.ALLOWED_EMAIL_DOMAINS || '');
    // Which variable actually supplied the key decides whose name a bad key
    // is reported under: a legacy deploy still on the fallback chain must be
    // told to fix the variable it set, not one it never heard of.
    const secretsKeySource = (
      ['SECRETS_ENC_KEY', 'CONNECTOR_CONFIG_ENC_KEY', 'SHAREPOINT_TOKEN_ENC_KEY'] as const
    ).find((name) => (process.env[name] ?? '').trim() !== '');
    this.secretsEncKey = secretsKeySource ? process.env[secretsKeySource]!.trim() : '';
    if (!secretsKeySource) {
      throw new Error(
        'SECRETS_ENC_KEY is required — it encrypts the secrets vault, the MCP OAuth ' +
          'tokens and the git credential saved from the setup screen. Generate one ' +
          `with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
      );
    }
    // Validate the LENGTH here too, while the winning variable's name is in
    // hand. Every later `new TokenCrypto(config.secretsEncKey)` blames
    // SECRETS_ENC_KEY by default, which is only certainly right because a bad
    // key never gets past this line.
    assertKeyDecodesTo32Bytes(this.secretsEncKey, secretsKeySource);
    this.internalTokenSecret = (process.env.INTERNAL_TOKEN_SECRET || '').trim();
    this.embedSharedSecret = (process.env.EMBED_SHARED_SECRET || '').trim();
    // Setting DOMAIN declares "the bundled Caddy `https` profile fronts this
    // deployment" — one proxy hop, and the public origin IS that domain. The
    // three values below therefore default from it, so `DOMAIN=x.example.com`
    // in `.env` is the whole configuration for that shape: TRUST_PROXY falls
    // to 1 (Caddy is the hop) and both public URLs to `https://<DOMAIN>` (the
    // backend serves the SPA, so they share an origin). Explicit
    // PUBLIC_BACKEND_URL / PUBLIC_FRONTEND_URL / TRUST_PROXY always win — a
    // CDN in front of Caddy (TRUST_PROXY=2) or a frontend served elsewhere
    // stays expressible.
    const domain = (process.env.DOMAIN || '').trim();
    this.trustProxy = (process.env.TRUST_PROXY || (domain ? '1' : '')).trim();
    // A non-numeric or non-positive value is a misconfiguration whose effect
    // would be "no deadline at all", so it falls back to the default rather
    // than being honoured. So does one past Node's largest timer delay
    // (2^31-1 ms, ~24.8 days): `setTimeout` silently coerces that to 1ms,
    // which would time every git command out on the spot.
    const gitTimeout = Number(process.env.GIT_TIMEOUT_MS);
    this.gitTimeoutMs =
      Number.isFinite(gitTimeout) && gitTimeout > 0 && gitTimeout <= MAX_TIMER_MS
        ? gitTimeout
        : DEFAULT_GIT_TIMEOUT_MS;
    // Userinfo stripped HERE, once, so no consumer can hand it on: a
    // `PUBLIC_BACKEND_URL` spelled with `user:pass@` (a basic-auth proxy in
    // front of the deployment) must not reach an identity provider in a
    // redirect URI, a third-party OAuth provider, or `/api/config`.
    const backendUrl = (process.env.PUBLIC_BACKEND_URL || (domain ? `https://${domain}` : `http://localhost:${this.port}`))
      .trim()
      .replace(/\/+$/, '');
    this.publicBackendUrl = withoutUserinfo(backendUrl);
    if (this.publicBackendUrl !== backendUrl) {
      // Said out loud — it is likely a mistake — but never with the credential.
      log.warn(
        `PUBLIC_BACKEND_URL contains credentials (user:pass@); they are ignored and the public address is ${this.publicBackendUrl}.`,
      );
    }
    // Unset, the frontend origin is the backend's own in production (the
    // backend serves the built SPA — under docker compose this is what makes
    // a bare `up -d` bounce logins back to the right place), and Vite's dev
    // server in development.
    this.publicFrontendUrl = (
      process.env.PUBLIC_FRONTEND_URL ||
      (domain
        ? `https://${domain}`
        : this.nodeEnv === 'production'
          ? this.publicBackendUrl
          : 'http://localhost:5173')
    )
      .trim()
      .replace(/\/+$/, '');
    // Only an address someone set counts — the localhost fallbacks above are
    // no link to hand a person. In production an explicit backend origin is
    // the frontend's too (the backend serves the SPA).
    const frontendConfigured =
      Boolean((process.env.PUBLIC_FRONTEND_URL || '').trim()) ||
      Boolean(domain) ||
      (this.nodeEnv === 'production' && Boolean((process.env.PUBLIC_BACKEND_URL || '').trim()));
    this.configuredPublicFrontendUrl = frontendConfigured ? this.publicFrontendUrl : null;
    // Parse-validate so a malformed URL fails at boot rather than producing a
    // broken OAuth redirect later. (We intentionally don't force https / reject
    // localhost in production: local Docker runs prod mode over http://localhost.)
    for (const [name, value] of [
      ['PUBLIC_BACKEND_URL', this.publicBackendUrl],
      ['PUBLIC_FRONTEND_URL', this.publicFrontendUrl],
    ] as const) {
      try {
        new URL(value);
      } catch {
        throw new Error(`${name} is not a valid URL: "${value}"`);
      }
    }

    this.validateKbIdentity();
  }

  /** Prefix for external API keys (connection keys): `<tenant>_`. */
  get externalApiKeyPrefix(): string {
    return `${this.tenantId}_`;
  }

  /** Prefix for in-process internal HMAC tokens: `<tenant>-int_`. */
  get internalTokenPrefix(): string {
    return `${this.tenantId}-int_`;
  }

  /** Prefix for scoped single-use bulk-upload tokens: `<tenant>-up_`. */
  get uploadTokenPrefix(): string {
    return `${this.tenantId}-up_`;
  }

  /** Prefix for MCP OAuth access tokens: `<tenant>-mcp_`. */
  get mcpOAuthTokenPrefix(): string {
    return `${this.tenantId}-mcp_`;
  }

  /**
   * Validate the KB-identity inputs THAT WERE SUPPLIED. Absent is fine — the
   * setup screen collects them — but a present-and-malformed value fails at
   * boot rather than later, as a clone error nobody can read.
   */
  private validateKbIdentity(): void {
    if (this.kbRepoUrl) {
      let parsed: URL;
      try {
        parsed = new URL(this.kbRepoUrl);
      } catch {
        throw new Error(`KB_REPO_URL is not a valid URL: ${this.kbRepoUrl}`);
      }
      if (parsed.protocol !== 'https:') {
        throw new Error(`KB_REPO_URL must use https://: ${this.kbRepoUrl}`);
      }
    }

    // Joined with workspace paths via path.join — separators or ".." would let it
    // escape the workspace dir.
    if (!this.kbDirName) return;
    if (
      this.kbDirName === '.' ||
      this.kbDirName === '..' ||
      this.kbDirName.includes('/') ||
      this.kbDirName.includes('\\') ||
      path.isAbsolute(this.kbDirName)
    ) {
      throw new Error(`KB_DIR_NAME must be a single path segment: ${this.kbDirName}`);
    }
    // A control character, a line break above all: this name is PREFIXED onto
    // every workspace-relative path, and a line break in a path is a separator
    // in git's line-oriented stdin protocols (`cat-file --batch` reads one
    // `<ref>:<path>` per line). A name carrying one would make the normaliser
    // emit the very path it refuses from a caller — so the deployment fails to
    // boot rather than resolving paths nothing downstream can safely read.
    if (hasControlCharacter(this.kbDirName)) {
      throw new Error(
        `KB_DIR_NAME must not contain a control character: "${sanitizedPath(this.kbDirName)}"`,
      );
    }
  }
}
