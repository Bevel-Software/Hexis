import express from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('secrets');
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  InvalidSecretError,
  SecretNotFoundError,
  SecretOAuthError,
  scopesCovered,
  missingScopes,
  configuredAs,
  type DeclaredOAuthProvider,
  type ISecretsVaultService,
  type ManagedSignInPort,
  type SecretConfigStatus,
} from './secrets-vault.contract.js';
import type { IToolManualService, ToolManualSummary, ToolVariable } from '../tool-manuals/index.js';
import type { IConnectionProbeService } from '../connection-probe/index.js';
import { utcpNamespacedKey } from '../../shared/utcp-namespace.js';
import type { IAccessControl } from '../access/index.js';
import type { KbContext } from '../../shared/kb-context.js';
import { placesOfFirstRepository, type CataloguePlaces } from '../spaces/index.js';
import type { IBots, Principal } from '../bots/index.js';
import '../auth/index.js'; // Express Request augmentation (req.userId / req.userEmail)

export interface SecretsVaultRoutesDeps {
  secretsVault: ISecretsVaultService;
  /**
   * The bots a person may act as. The Secrets and Connect tools pages may be
   * opened for one (`?bot=<id>`): every route below then reads and writes
   * that bot's secrets and sign-ins, after checking the person may act as it.
   * Absent, no bot can be named and a request naming one is refused.
   */
  bots?: Pick<IBots, 'actAs'>;
  /** The person (or bot) behind a user id: the sign-in callback re-checks who may act as a bot with it. */
  userOf?: (userId: string) => Promise<Principal | null>;
  /** The released branch's clone — where the `.tool` files the access verdicts are read from live. */
  kb: Pick<KbContext, 'defaultWorkspaceId'>;
  /** Where each tool's file is kept and judged. Absent: every tool is the first repository's. */
  places?: Pick<CataloguePlaces, 'ask'>;
  /** Source of `.tool` manuals + their declared variable scopes (default-branch catalog). */
  toolManualService: IToolManualService;
  /** Gates who may set a tool's ADMIN (shared) secrets — writers of the `.tool` file. */
  accessControl: IAccessControl;
  /**
   * Verdicts of the last credential PROBE per tool — what makes the difference
   * between "a key is stored" and "the key works" visible to the UI.
   */
  connectionProbe: IConnectionProbeService;
  /** HMAC secret for signing the OAuth `state` (reuse the connector state secret). */
  stateSecret: string;
  /** Public base URL of THIS backend — builds the OAuth redirect URI. */
  publicBackendUrl: string;
  /** Public base URL of the SPA — where the OAuth callback lands the browser. */
  publicFrontendUrl: string;
  /**
   * The distribution's managed sign-in port, read per request (the overlay
   * binds it after boot). Absent or null: a managed sign-in is listed as
   * waiting on the deployment, and starting one is refused with that reason.
   */
  managedSignIns?: () => ManagedSignInPort | null;
}

/**
 * The card a managed sign-in renders as on the Connect page, as `/connect/pending`
 * and `/secrets/tools` report it beside the ordinary fields.
 */
interface ManagedSignInView {
  connectorId: string;
  scopeSet: string;
  /** Who the connection belongs to: each person, or the workspace. */
  tokenScope: 'user' | 'shared';
  displayName: string;
  icon: string;
  description: string;
  permissions: string[];
  scopeSetLabel: string;
  dataResidency: string;
  subprocessor: string;
  /** The connected account the row remembers, for "Connected as …". */
  account: string | null;
  /** The owner replaced the managed app with the deployment's own (the ordinary flow then applies). */
  ownApp: boolean;
  /** Sign-ins through the broker can be started on this deployment. */
  available: boolean;
}

function redirectUriFor(publicBackendUrl: string): string {
  return `${publicBackendUrl}/api/secrets/oauth/callback`;
}

/**
 * What of a declared sign-in is its provider configuration — ONE reading, for
 * the client-secret save (which stores it as a record) and the sign-in start
 * (which runs from it). `null` while the declaration has no endpoints: it named
 * only its client id and the server's metadata could not complete it.
 */
function declaredProvider(variable: ToolVariable): DeclaredOAuthProvider | null {
  const oauth = variable.oauth;
  if (!oauth?.authorizationUrl || !oauth.tokenUrl) return null;
  return {
    authorizationUrl: oauth.authorizationUrl,
    tokenUrl: oauth.tokenUrl,
    // A managed sign-in declares no client of its own (the broker's app is
    // the client); the one route that pins a provider requires an owner's.
    clientId: oauth.clientId ?? '',
    scopes: oauth.scopes,
    // Static authorize params (e.g. Google's `access_type=offline`) so the
    // provider returns a refresh token.
    authParams: oauth.authParams,
    // PKCE unless the declaration opted out; the resource indicator when the
    // server (or the declaration) names one.
    pkce: oauth.pkce !== false,
    resource: oauth.resource,
  };
}

/** Why a declared sign-in has no endpoints — the discovery's own reason when it gave one. */
function endpointsUnknown(manual: ToolManualSummary): string {
  const why = manual.setup?.reason;
  return why
    ? `The sign-in endpoints for this server aren't known yet: ${why}.`
    : "The sign-in endpoints for this server aren't known yet — declare `authorizationUrl` and `tokenUrl` on the sign-in variable.";
}

/**
 * Is this a SAME-ORIGIN path we're willing to bounce the browser back to after a
 * sign-in? The callback builds `${publicFrontendUrl}${dest}#…`, so anything that
 * survives this check gets concatenated onto our own origin — which makes every
 * rule here an open-redirect rule, not a formatting preference:
 *  - must start with a single `/` — `//evil.com` is a protocol-relative URL and
 *    `https://evil.com` an absolute one; both would leave our origin entirely.
 *  - no `\` — WHATWG folds a backslash to a slash for http(s), so `/\evil.com`
 *    is `//evil.com` by another spelling.
 *  - no `#` — the callback appends its own fragment; a caller-supplied one would
 *    swallow the `#authorized=…`/`#error=…` the landing page reads.
 *  - no CR/LF — never let a caller-controlled string reach a `Location` header
 *    with a line break in it (response splitting).
 *  - ≤512 chars — a signed `state` rides in the provider's authorize URL, and
 *    some providers cap its length; this keeps the round-trip inside every
 *    budget without needing to know each provider's limit.
 * Exported for the route tests: this predicate IS the security boundary, so it
 * is pinned by a unit table rather than only exercised end-to-end.
 */
export function isSafeReturnPath(returnTo: unknown): returnTo is string {
  return (
    typeof returnTo === 'string' &&
    returnTo.length <= 512 &&
    returnTo.startsWith('/') &&
    !returnTo.startsWith('//') &&
    !returnTo.includes('\\') &&
    !returnTo.includes('#') &&
    !/[\r\n]/.test(returnTo)
  );
}

/**
 * Authenticated Secrets Vault CRUD + OAuth start. Every route is scoped to
 * `req.userId` — secrets are private per user. Mounted behind the JWT middleware.
 */
export function createSecretsVaultRoutes(deps: SecretsVaultRoutesDeps): express.Router {
  const { secretsVault, toolManualService, accessControl, connectionProbe, kb } = deps;
  const router = express.Router();
  // A FUNCTION, not a constant. Routers are constructed at boot, and on a
  // deployment configured through the setup screen the branch model does not
  // exist yet at that moment — the default branch is still ''. The context
  // learns it when setup applies the model, but only reads INSIDE a function
  // body see it; a construction-time capture would keep handing an empty
  // workspace id to the access resolver until the next restart ("Invalid
  // workspace ID" on every /secrets/tools call).
  const places = deps.places ?? placesOfFirstRepository(() => kb.defaultWorkspaceId());
  // Who may write a tool is asked in the repository that holds its file: a
  // tool of a space kept in another repository has its rules there.
  const canWriteTool = (email: string, toolPath: string) =>
    places.ask(toolPath, (wsId, repositoryPath) => accessControl.canWrite(wsId, email, repositoryPath), false);

  // The vault key = the exact key UTCP looks the var up under (doubles underscores
  // in the manual namespace), so storage and resolution agree for snake_case ids.
  const varKey = (manualName: string, varName: string) => utcpNamespacedKey(manualName, varName);

  // Opened for a bot: `?bot=<id>` names one, and every route below acts for
  // it — `req.userId`/`req.userEmail` become the bot's, the person is kept
  // for the sign-in round trip — once the person may act as it. A bot that
  // does not exist, cannot be used, or that the person may not act as gets
  // ONE answer, so the refusal discloses none of them, and nothing of the
  // bot's is read. These two pages, and only they, take a bot: nothing else
  // in the app changes whom it acts for.
  router.use(async (req, res, next) => {
    const named = req.query.bot;
    if (named === undefined) return next();
    const person = req.userId && req.userEmail ? { id: req.userId, email: req.userEmail } : null;
    if (!person) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const bot = typeof named === 'string' && deps.bots ? await deps.bots.actAs(person.email, named) : null;
      if (!bot) return void res.status(404).json({ error: NO_SUCH_BOT });
      req.userId = bot.id;
      req.userEmail = bot.email;
      req.secretsMadeBy = person;
      req.secretsBot = bot.botId;
      next();
    } catch (err) {
      log.error('resolving the bot a page was opened for failed:', { err });
      res.status(500).json({ error: 'Internal error' });
    }
  });

  /** Find an accessible (readable) manual by slug + its DECLARED variable, or null. */
  async function findManualVar(
    email: string,
    slug: string,
    varName: string,
  ): Promise<{ manual: ToolManualSummary; variable: ToolVariable } | null> {
    const manual = (await toolManualService.listAccessible(email)).find((m) => m.slug === slug);
    if (!manual) return null;
    const variable = (manual.variables ?? []).find((v) => v.name === varName);
    return variable ? { manual, variable } : null;
  }

  /**
   * The card for a managed sign-in, or null for an ordinary one. Built from
   * the variable (which connector), the port (what the connector is) and
   * the row (whose account, whether an owner brought their own app).
   */
  function managedView(v: ToolVariable, st: SecretConfigStatus | undefined): ManagedSignInView | null {
    const ref = v.oauth?.managed;
    if (!ref) return null;
    const port = deps.managedSignIns?.() ?? null;
    const card = port?.describe(ref) ?? null;
    const shared = v.scope === 'admin';
    return {
      connectorId: ref.connectorId,
      scopeSet: ref.scopeSet,
      tokenScope: shared ? 'shared' : 'user',
      displayName: card?.displayName ?? v.label ?? ref.connectorId,
      icon: card?.icon ?? 'Plug',
      description: card?.description ?? '',
      permissions: card?.permissions ?? [],
      scopeSetLabel: card?.scopeSetLabel ?? ref.scopeSet,
      dataResidency: card?.dataResidency ?? '',
      subprocessor: card?.subprocessor ?? '',
      account: (shared ? st?.adminAccount : st?.userAccount) ?? null,
      ownApp: st?.adminBringsOwnApp === true,
      // Startable only for a connector this distribution knows: a broker that
      // is up cannot open a sign-in through a connector it has no card for.
      available: port?.available() === true && card !== null,
    };
  }

  router.get('/secrets', async (req, res) => {
    const userId = req.userId;
    if (!userId) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      res.json({ secrets: await secretsVault.list(userId) });
    } catch (err) {
      log.error('list failed:', { err });
      res.status(500).json({ error: 'Internal error' });
    }
  });

  router.post('/secrets/static', async (req, res) => {
    const userId = req.userId;
    if (!userId) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const body = req.body ?? {};
      const secret = await secretsVault.putStatic({
        userId,
        key: body.key,
        value: body.value,
        label: body.label,
      });
      res.status(201).json({ secret });
    } catch (err) {
      mapError(err, res, 'create static');
    }
  });

  router.post('/secrets/oauth', async (req, res) => {
    const userId = req.userId;
    if (!userId) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const body = req.body ?? {};
      const secret = await secretsVault.createOAuth({
        userId,
        key: body.key,
        label: body.label,
        provider: body.provider,
      });
      res.status(201).json({ secret });
    } catch (err) {
      mapError(err, res, 'create oauth');
    }
  });

  router.delete('/secrets/:id', async (req, res) => {
    const userId = req.userId;
    if (!userId) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      await secretsVault.remove(userId, req.params.id);
      res.status(204).end();
    } catch (err) {
      mapError(err, res, 'delete');
    }
  });

  // Return the provider consent URL as JSON (not a 302): the SPA fetches this
  // with its bearer token, then navigates the browser to the URL.
  router.get('/secrets/:id/oauth/start', async (req, res) => {
    const userId = req.userId;
    if (!userId) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const secret = await secretsVault.getById(userId, req.params.id);
      if (!secret) return void res.status(404).json({ error: 'Secret not found' });
      if (secret.kind !== 'oauth') return void res.status(400).json({ error: 'Secret has no OAuth flow' });
      const state = signState(deps.stateSecret, {
        u: userId,
        i: req.params.id,
        n: randomBytes(8).toString('hex'),
        // Opened for a bot, the sign-in comes back to that bot's page.
        ...(req.secretsMadeBy ? { b: req.secretsMadeBy.id } : {}),
        ...(req.secretsBot ? { r: `/secrets?bot=${encodeURIComponent(req.secretsBot)}` } : {}),
      });
      const url = await secretsVault.beginOAuth(
        userId,
        req.params.id,
        redirectUriFor(deps.publicBackendUrl),
        state,
      );
      res.json({ url });
    } catch (err) {
      mapError(err, res, 'oauth start');
    }
  });

  // ---- per-tool secrets (two-tier: admin/shared + per-user) ------------------

  // The caller's accessible `.tool` manuals, each with its declared variables,
  // per-variable config status, and whether the caller may set ADMIN secrets.
  // `?path=` narrows to a single tool (used by the `.tool` editor sidebar).
  router.get('/secrets/tools', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const pathFilter = typeof req.query.path === 'string' ? req.query.path : null;
      // The Library page's spine, so it carries the refused files too: one
      // unparseable `.tool` costs the page that tool and nothing else, and the
      // page can say which file and why instead of rendering a gap. Narrowed
      // by `?path=` exactly as the manuals are — the editor sidebar asking
      // about one file gets that file's verdict, valid or not.
      // One scan, one access pass, one snapshot: `tools` and `invalid` cannot
      // disagree about which files the workspace held.
      const { tools: allManuals, invalid: allInvalid } = await toolManualService.listAccessibleCatalog(email);
      const manuals = pathFilter ? allManuals.filter((m) => m.path === pathFilter) : allManuals;
      const invalid = pathFilter ? allInvalid.filter((i) => i.path === pathFilter) : allInvalid;

      const allKeys = manuals.flatMap((m) => (m.variables ?? []).map((v) => varKey(m.name, v.name)));
      const status = await secretsVault.statusFor(userId, allKeys);
      const statusByKey = new Map(status.map((s) => [s.key, s]));

      const tools = await Promise.all(
        manuals.map(async (m) => ({
          slug: m.slug,
          name: m.name,
          path: m.path,
          type: m.type,
          setup: m.setup ?? null,
          canWrite: await canWriteTool(email, m.path),
          variables: (m.variables ?? []).map((v) => {
            const key = varKey(m.name, v.name);
            const st = statusByKey.get(key);
            const isOAuth = v.oauth != null;
            // A SHARED sign-in (a managed workspace connection) is authorized
            // when the shared row holds tokens — one connection for everyone.
            const shared = isOAuth && v.scope === 'admin';
            const authorized = isOAuth ? ((shared ? st?.adminAuthorized : st?.userAuthorized) ?? false) : undefined;
            // For an OAuth var: which declared permissions the token doesn't cover,
            // so the panel can say WHAT it works for and what it doesn't. Only
            // meaningful once authorized (an unauthorized var has no token at all).
            const granted = shared ? st?.adminGrantedScopes : st?.grantedScopes;
            const missing = isOAuth && authorized ? missingScopes(v.oauth?.scopes, granted) : [];
            const managed = managedView(v, st);
            return {
              name: v.name,
              scope: v.scope,
              label: v.label ?? null,
              key,
              adminConfigured: st?.adminConfigured ?? false,
              // What the owner's row IS, so a surface can tell a client of the
              // OAuth kind from a key left from when the variable was static.
              adminKind: st?.adminKind ?? null,
              userConfigured: st?.userConfigured ?? false,
              oauth: isOAuth,
              authorized,
              needsReauth: isOAuth && authorized === true && missing.length > 0,
              missingScopes: missing,
              ...(managed ? { managed } : {}),
            };
          }),
        })),
      );
      res.json({ tools, invalid });
    } catch (err) {
      log.error('list tools failed:', { err });
      res.status(500).json({ error: 'Internal error' });
    }
  });

  // The aggregated "connect your tools" view for a single user: every accessible
  // tool with the variables still standing between the caller and using it, plus
  // the caller's OAuth secrets and their authorized state. This is the surface an
  // external-agent user lands on from the needs-authorization link.
  //
  // It reports the WORKSPACE-scoped (`admin`) values too, and not because the
  // reader can always set them: the Library's plugin banner COUNTS an integration
  // that needs one, so a page that left them out told the reader four things
  // needed setup and then showed two. An `admin` value the caller may not write
  // is flagged `ownerOnly` — the page greys it and names who has to act — and one
  // that is already set is nobody's outstanding work, so it is dropped. What is
  // not relaxed is readability: the listing is still built from `listAccessible`,
  // so a tool the caller may not read is named here in no state at all.
  //
  // Opened for a bot (`?bot=`), the listing is the bot's: what the bot may
  // read, and the bot's own secrets and sign-ins (see the bot gate above).
  router.get('/connect/pending', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const manuals = await toolManualService.listAccessible(email);
      // BOTH tiers now — the workspace values are reported as well, so their
      // stored state has to be asked for.
      const allKeys = manuals.flatMap((m) => (m.variables ?? []).map((v) => varKey(m.name, v.name)));
      const status = await secretsVault.statusFor(userId, allKeys);
      const statusByKey = new Map(status.map((s) => [s.key, s]));
      // Who may set a tool's workspace values — writers of its `.tool` file, the
      // same verdict the admin write route enforces. Resolved once per manual
      // because both the key rows and the sign-in rows ask it.
      const canWriteBySlug = new Map(
        await Promise.all(
          manuals.map(
            async (m) =>
              [m.slug, await canWriteTool(email, m.path)] as const,
          ),
        ),
      );

      const tools = manuals
        .map((m) => {
          const canWrite = canWriteBySlug.get(m.slug) ?? false;
          return {
            slug: m.slug,
            name: m.name,
            path: m.path,
            type: m.type,
            canWrite,
            // Plain (non-OAuth) vars render as key rows under "Keys".
            variables: (m.variables ?? [])
              .filter((v) => !v.oauth)
              .map((v) => {
                const key = varKey(m.name, v.name);
                const st = statusByKey.get(key);
                return {
                  name: v.name,
                  label: v.label ?? null,
                  key,
                  scope: v.scope,
                  // "Is there a value this caller's agent would resolve?" — the
                  // workspace's for an `admin` var, the caller's own for a `user`
                  // one. A row of the WRONG KIND does not count: this var is not
                  // oauth, so an `oauth` row left behind by an earlier `.tool`
                  // edit holds a token set where `resolve` wants a value, and
                  // calling that configured hides the key nobody has set.
                  configured:
                    v.scope === 'admin'
                      ? configuredAs('static', st?.adminConfigured, st?.adminKind)
                      : configuredAs('static', st?.userConfigured, st?.userKind),
                  ownerOnly: v.scope === 'admin' && !canWrite,
                };
              })
              // A workspace value already set is outstanding for nobody. The
              // caller's own vars stay listed once set, because this page is also
              // where they replace one.
              .filter((v) => v.scope !== 'admin' || !v.configured),
          };
        })
        // Only surface tools that actually have something to show.
        .filter((t) => t.variables.length > 0);

      // OAuth-backed per-user vars render as Authorize buttons under "Sign-ins".
      // Keyed by slug+var (the caller's row may not exist yet), with authorized
      // state from the oauth-aware status.
      const toolOAuth = manuals.flatMap((m) => {
        const canWrite = canWriteBySlug.get(m.slug) ?? false;
        return (m.variables ?? [])
          // Every per-user sign-in, plus a managed WORKSPACE connection (the
          // one `admin`-scoped sign-in there is): listed for everyone who can
          // read the tool, since everyone calls through it, with Connect
          // offered to the writers who can make it.
          .filter((v) => v.oauth && (v.scope === 'user' || v.oauth.managed))
          .map((v) => {
            const st = statusByKey.get(varKey(m.name, v.name));
            const managed = managedView(v, st);
            const shared = v.scope === 'admin';
            const authorized = (shared ? st?.adminAuthorized : st?.userAuthorized) ?? false;
            // Signed in, but the token's granted scopes no longer cover what the
            // tool declares → surface as needing re-authorization, not as connected.
            const needsReauth =
              authorized && !scopesCovered(v.oauth?.scopes, shared ? st?.adminGrantedScopes : st?.grantedScopes);
            // On an oauth var the ADMIN row is the provider registration — the
            // client secret — without which nobody's Authorize can work. It is a
            // workspace value like any other, so it carries the same flag. It
            // must be an OAUTH row: `beginToolOAuthByKey` refuses a static one,
            // so a shared key left over from before this var was made OAuth
            // would otherwise light up Authorize with nothing behind it.
            //
            // A MANAGED sign-in needs no registration here — the broker holds
            // it — so it is configured when the deployment can reach a broker,
            // when an owner replaced the managed app with their own, or when a
            // token is already stored (nothing is outstanding for a connection
            // that works, whatever the broker is doing).
            const ownerConfigured = managed
              ? managed.ownApp || managed.available || authorized
              : configuredAs('oauth', st?.adminConfigured, st?.adminKind);
            return {
              slug: m.slug,
              varName: v.name,
              toolName: m.name,
              key: varKey(m.name, v.name),
              label: v.label ?? null,
              authorized,
              needsReauth,
              ownerConfigured,
              // Not the caller's to do: an ordinary sign-in waiting on a
              // registration the caller may not write, or a managed WORKSPACE
              // connection seen by someone who may not write the tool. A
              // managed personal sign-in is always the caller's own, broker or
              // no broker.
              ownerOnly: managed ? shared && !canWrite : !ownerConfigured && !canWrite,
              ...(managed ? { managed, canWrite } : {}),
            };
          });
      });

      // Standalone sign-ins = oauth secrets the user registered directly on the
      // Secrets page. A TOOL sign-in provisions a per-user row in the same
      // table (keyed `<manual>_<VAR>`), so exclude every tool-var key here or
      // an authorized tool sign-in would render twice — once as a toolOAuth
      // row and again as a "standalone" one.
      const toolOAuthKeys = new Set(toolOAuth.map((o) => o.key));
      const secrets = await secretsVault.list(userId);
      const oauth = secrets
        .filter((s) => s.kind === 'oauth' && !toolOAuthKeys.has(s.key))
        .map((s) => ({ id: s.id, key: s.key, label: s.label, authorized: s.authorized ?? false }));

      res.json({ tools, oauth, toolOAuth });
    } catch (err) {
      log.error('connect/pending failed:', { err });
      res.status(500).json({ error: 'Internal error' });
    }
  });

  // Set/replace a tool's ADMIN (shared) secret — requires WRITE on the `.tool` file.
  router.put('/secrets/tools/:slug/vars/:var/admin', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const found = await findManualVar(email, req.params.slug, req.params.var);
      if (!found) return void res.status(404).json({ error: 'Tool or variable not found' });
      if (found.variable.scope !== 'admin') {
        return void res.status(422).json({ error: 'This variable is set by each user, not the tool owner.' });
      }
      if (!(await canWriteTool(email, found.manual.path))) {
        return void res.status(403).json({ error: 'You need write access to this tool to set its shared secrets.' });
      }
      const body = req.body ?? {};
      const secret = await secretsVault.putSharedStatic({
        key: varKey(found.manual.name, found.variable.name),
        value: body.value,
        label: body.label,
      });
      res.status(201).json({ secret });
    } catch (err) {
      mapError(err, res, 'set admin var');
    }
  });

  // Set/replace the CALLER's per-user secret for a user-scope variable.
  router.put('/secrets/tools/:slug/vars/:var/user', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const found = await findManualVar(email, req.params.slug, req.params.var);
      if (!found) return void res.status(404).json({ error: 'Tool or variable not found' });
      if (found.variable.scope !== 'user') {
        return void res.status(422).json({ error: 'This variable is set by the tool owner, not per user.' });
      }
      const body = req.body ?? {};
      const secret = await secretsVault.putStatic({
        userId,
        key: varKey(found.manual.name, found.variable.name),
        value: body.value,
        label: body.label,
      });
      // No probe here, and nothing to invalidate: a verdict is never stored, so
      // saving a key cannot leave a stale one behind. The caller follows this
      // with an explicit check, which keeps the save fast and gives the UI a
      // "Testing…" state to show instead of a frozen dialog.
      res.status(201).json({ secret });
    } catch (err) {
      mapError(err, res, 'set user var');
    }
  });

  // Set the confidential client secret for a tool's OAuth-backed variable — the
  // ONLY place the secret is provided. Requires WRITE on the `.tool`. The provider
  // config of the variable's own `oauth` declaration is stored with the secret as
  // a record of the save; a sign-in start reads the declaration afresh.
  router.put('/secrets/tools/:slug/vars/:var/oauth/admin', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const found = await findManualVar(email, req.params.slug, req.params.var);
      if (!found) return void res.status(404).json({ error: 'Tool or variable not found' });
      if (!found.variable.oauth) {
        return void res.status(422).json({ error: 'This variable is not an OAuth sign-in.' });
      }
      if (!(await canWriteTool(email, found.manual.path))) {
        return void res.status(403).json({ error: 'You need write access to this tool to set its client secret.' });
      }
      // A declaration that names only its client id is completed from the
      // server's OAuth metadata. When that didn't happen, storing the secret
      // with a provider that has no endpoints would leave every sign-in failing
      // later with a far less specific error than the catalog's own.
      const provider = declaredProvider(found.variable);
      if (!provider) return void res.status(422).json({ error: endpointsUnknown(found.manual) });
      const clientSecret = (req.body ?? {}).clientSecret;
      // A managed sign-in names no client of its own; an owner who brings
      // the deployment's own app ("use our own app") supplies its id here
      // with the secret, and the pinned row then runs the ordinary flow:
      // this deployment's redirect URI, a direct token exchange and refresh.
      const ownClientId = typeof (req.body ?? {}).clientId === 'string' ? (req.body.clientId as string).trim() : '';
      const clientId = provider.clientId || ownClientId;
      if (!clientId) {
        return void res.status(422).json({
          error: 'This sign-in goes through the managed connector. To use your own OAuth app instead, send its client id with the secret.',
        });
      }
      await secretsVault.putSharedOAuthClientSecret({
        key: varKey(found.manual.name, found.variable.name),
        clientSecret,
        provider: { ...provider, clientId },
      });
      res.status(201).json({ ok: true });
    } catch (err) {
      mapError(err, res, 'set oauth client secret');
    }
  });

  // Start sign-in for a tool's OAuth-backed variable. Provisions the caller's row
  // from the owner-set secret and returns the provider consent URL; the callback
  // bounces back to wherever the flow started (via `r` in the signed state) — an
  // optional `{ returnTo }` body when the caller asks for a specific page, else
  // /connect, which is where every caller came from before `returnTo` existed.
  router.post('/secrets/tools/:slug/vars/:var/oauth/start', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      // Two sources, one per kind of sign-in. A DECLARED one follows its tool
      // file as it reads now — never the catalog's scan, which can be a refresh
      // behind the file, and never the copy the client-secret save stored. A
      // client the platform registered itself (oauth-auto) is described by no
      // file: the catalog's discovery surfaced it, and its stored row is the
      // only description of it there is.
      const [live, catalog] = await Promise.all([
        toolManualService.liveDeclaration(email, req.params.slug, req.params.var),
        findManualVar(email, req.params.slug, req.params.var),
      ]);
      // The file is there but its declaration is refused as it reads now (an
      // http:// or private endpoint, say): the parser's reason is the answer,
      // and neither a catalog still holding the earlier version nor the stored
      // row stands in for it. Nothing is sent anywhere.
      if (live?.refused) return void res.status(422).json({ error: live.refused });
      const manual = live?.manual ?? catalog?.manual;
      if (!manual || (!live?.variable && !catalog)) {
        return void res.status(404).json({ error: 'Tool or variable not found' });
      }
      const key = varKey(manual.name, req.params.var);
      const declared = live?.variable?.oauth ? live.variable : null;
      const registered =
        !declared && catalog?.manual.setup?.kind === 'oauth-auto' && catalog.variable.oauth ? catalog.variable : null;
      const signIn = declared ?? registered;
      // No sign-in in the file and none the platform registered: whatever the
      // shared row still holds is not used.
      if (!signIn?.oauth) {
        throw new SecretOAuthError("This tool's owner hasn't finished setting this up");
      }
      const returnTo: unknown = (req.body ?? {}).returnTo;
      // A MANAGED sign-in goes through the broker — unless an owner pinned the
      // deployment's own app on the shared row, in which case the ordinary
      // flow below applies exactly as for a file-declared client. Read from
      // the LIVE declaration like everything else here.
      const ref = signIn.oauth.managed;
      if (ref) {
        const [st] = await secretsVault.statusFor(userId, [key]);
        // An owner's own app runs the ordinary flow, whose tokens land on the
        // caller's own row. A WORKSPACE connection reads the shared row, so
        // the two cannot meet: that combination is refused here rather than
        // signing an owner in to a row nobody reads.
        if (st?.adminBringsOwnApp === true && signIn.scope === 'admin') {
          return void res.status(422).json({
            error: 'A workspace connection cannot use your own OAuth app yet. Remove the client secret to connect it through the managed connector.',
          });
        }
        if (st?.adminBringsOwnApp !== true) {
          // On a bot's page the sign-in is bound to the person who starts it
          // and re-checked when it completes (the signed state's `b`). A
          // managed sign-in completes through the distribution's broker,
          // which carries no such binding, so it is refused there rather than
          // completed unchecked.
          if (req.secretsMadeBy) {
            return void res.status(409).json({
              error: "A managed connector cannot be connected for a bot yet. Connect it on the person's own page, or ask your admin to set up the tool's own sign-in.",
            });
          }
          const port = deps.managedSignIns?.() ?? null;
          if (!port || !port.available()) {
            return void res.status(409).json({
              error: 'This deployment is not connected to a connector broker yet. Ask your admin to configure it.',
            });
          }
          // The same answer the card gives (`available`): a connector the
          // distribution does not know cannot be started through its broker.
          if (!port.describe(ref)) {
            return void res.status(409).json({
              error: 'This deployment does not offer the connector this sign-in names. Ask your admin.',
            });
          }
          const shared = signIn.scope === 'admin';
          if (shared && !(await canWriteTool(email, manual.path))) {
            return void res.status(403).json({ error: 'Only a writer of this tool can connect its workspace account.' });
          }
          const { url } = await port.start({
            userId: shared ? null : userId,
            key,
            ref,
            returnTo: isSafeReturnPath(returnTo) ? returnTo : '/connect',
          });
          return void res.json({ url });
        }
      }
      const provider = declared ? declaredProvider(declared) : undefined;
      if (provider === null) return void res.status(422).json({ error: endpointsUnknown(manual) });
      // Provision the caller's oauth row (from the owner-set secret) FIRST — its id
      // is what the un-authed callback keys on. Pass an empty state placeholder; we
      // sign the real state below with the returned id and swap it into the URL, so
      // the callback resolves it byte-for-byte like the standalone flow.
      const { id, url } = await secretsVault.beginToolOAuthByKey({
        userId,
        key,
        redirectUri: redirectUriFor(deps.publicBackendUrl),
        state: '',
        // Request the permissions the tool file declares RIGHT NOW, so adding a
        // scope takes effect on the next sign-in.
        scopes: signIn.oauth.scopes,
        provider,
      });
      // The return path is signed INTO the state (HMAC-SHA256) rather than kept
      // in a query param or a cookie: the callback arrives un-authenticated from
      // the provider, so the state is the only thing it can trust. An absent or
      // unsafe `returnTo` falls back to the legacy `'connect'` marker, which
      // keeps a body-less start byte-identical to what it produced before.
      const state = signState(deps.stateSecret, {
        u: userId,
        i: id,
        n: randomBytes(8).toString('hex'),
        // A bot's page with no return path of its own comes back to that
        // bot's Connect page, never the person's.
        r: isSafeReturnPath(returnTo)
          ? returnTo
          : req.secretsBot
            ? `/connect?bot=${encodeURIComponent(req.secretsBot)}`
            : 'connect',
        ...(req.secretsMadeBy ? { b: req.secretsMadeBy.id } : {}),
      });
      const consentUrl = new URL(url);
      consentUrl.searchParams.set('state', state);
      res.json({ url: consentUrl.toString() });
    } catch (err) {
      mapError(err, res, 'tool oauth start');
    }
  });

  router.delete('/secrets/tools/:slug/vars/:var/admin', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const found = await findManualVar(email, req.params.slug, req.params.var);
      if (!found) return void res.status(404).json({ error: 'Tool or variable not found' });
      if (!(await canWriteTool(email, found.manual.path))) {
        return void res.status(403).json({ error: 'You need write access to this tool to remove its shared secrets.' });
      }
      await secretsVault.removeShared(varKey(found.manual.name, found.variable.name));
      res.status(204).end();
    } catch (err) {
      mapError(err, res, 'delete admin var');
    }
  });

  router.delete('/secrets/tools/:slug/vars/:var/user', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const found = await findManualVar(email, req.params.slug, req.params.var);
      if (!found) return void res.status(404).json({ error: 'Tool or variable not found' });
      await secretsVault.removeUserByKey(userId, varKey(found.manual.name, found.variable.name));
      res.status(204).end();
    } catch (err) {
      mapError(err, res, 'delete user var');
    }
  });

  /**
   * Probe one tool's credential NOW and return the verdict.
   *
   * A POST because it has an effect on the world — it makes a real
   * authenticated call to the provider — and because browsers and proxies are
   * free to cache a GET, which for a freshness check would defeat the point.
   *
   * A probe outcome is never an HTTP error: a rejected credential is a
   * successful check that found a problem, so it comes back 200 with
   * `status: 'failed'`. Only a tool that can't be found or read 404s.
   */
  router.post('/secrets/tools/:slug/check', async (req, res) => {
    const userId = req.userId;
    const email = req.userEmail;
    if (!userId || !email) return void res.status(401).json({ error: 'Not authenticated' });
    try {
      const verdict = await connectionProbe.probe(userId, email, req.params.slug);
      if (!verdict) return void res.status(404).json({ error: 'Tool not found' });
      res.json({ verdict });
    } catch (err) {
      mapError(err, res, 'check tool connection');
    }
  });

  return router;
}

/**
 * The un-authenticated OAuth callback. Mounted BEFORE the JWT middleware: the
 * provider redirects the browser here with no Authorization header, so the
 * caller's identity rides in the signed `state`.
 */
export function createSecretsVaultPublicRoutes(deps: SecretsVaultRoutesDeps): express.Router {
  const { secretsVault } = deps;
  const router = express.Router();

  router.get('/secrets/oauth/callback', async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const stateRaw = typeof req.query.state === 'string' ? req.query.state : '';
    // The landing page depends on where the flow started (the `r` field in the
    // signed state): an explicit same-origin path returns there, the legacy
    // `'connect'` marker to /connect, the standalone Secrets page to /secrets.
    // Pre-verification errors can't know `r`, so they fall back to /secrets.
    const back = (frag: string, dest = '/secrets') =>
      res.redirect(`${deps.publicFrontendUrl}${dest}#${frag}`);
    if (!code || !stateRaw) return void back(`error=${encodeURIComponent('Invalid OAuth callback.')}`);

    const state = verifyState(deps.stateSecret, stateRaw);
    if (!state) return void back(`error=${encodeURIComponent('OAuth state mismatch.')}`);
    // Re-validated HERE even though `r` was validated on the way in and is
    // HMAC-signed: this is the line that concatenates a stored string onto our
    // public origin and hands it to the browser as a `Location`. Defense in
    // depth — the check costs nothing, and it means an open redirect would need
    // BOTH the signing key and a validation bug, not either one.
    const dest = isSafeReturnPath(state.r) ? state.r : state.r === 'connect' ? '/connect' : '/secrets';

    try {
      // A sign-in started for a bot is checked again here: the person who
      // started it must still act as that very bot. The state is signed, so
      // it cannot be pointed at another bot; this catches a person who lost
      // the right in the minutes the provider took.
      if (state.b !== undefined && !(await stillActsAs(deps, state.b, state.u))) {
        return void back(`error=${encodeURIComponent(`Authorization failed. ${NO_SUCH_BOT}`)}`, dest);
      }
      await secretsVault.completeOAuth(state.u, state.i, code, redirectUriFor(deps.publicBackendUrl));
      back(`authorized=${encodeURIComponent(state.i)}`, dest);
    } catch (err) {
      log.error('oauth callback failed:', { err });
      // A provider's REFUSAL (the vault's error carrying the provider's HTTP
      // status) names the provider's error code and Hexis's own sentence for
      // it — the one thing the person on the Connect page (or the agent they
      // paste it to) can act on: a client the provider does not accept, a
      // refused authorization code. Nothing of the provider's text is in it.
      // Every other failure stays the generic line: a transport error quotes
      // what fetch said, which is not a provider's word.
      const refusal = err instanceof SecretOAuthError && err.providerStatus !== undefined ? err.message : null;
      back(
        `error=${encodeURIComponent(
          refusal
            ? `Authorization failed. ${refusal}`
            : 'Authorization failed. Check the provider configuration and try again.',
        )}`,
        dest,
      );
    }
  });

  return router;
}

/** What a page opened for a bot answers when the person may not act as it: the same for a bot that does not exist. */
export const NO_SUCH_BOT = 'There is no bot of that name that you may act as.';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** On the Secrets and Connect tools routes opened for a bot: the person acting for it. */
      secretsMadeBy?: Principal;
      /** The id of the bot a `?bot=` page was opened for, beside `secretsMadeBy`. */
      secretsBot?: string;
    }
  }
}

/** Whether the person `personId` may still act as the bot whose row is `botUserId`. */
async function stillActsAs(deps: SecretsVaultRoutesDeps, personId: string, botUserId: string): Promise<boolean> {
  if (!deps.bots || !deps.userOf) return false;
  const [person, bot] = await Promise.all([deps.userOf(personId), deps.userOf(botUserId)]);
  if (!person || !bot) return false;
  const botId = bot.email.split('@')[0] ?? '';
  const actsAs = await deps.bots.actAs(person.email, botId);
  return actsAs?.id === botUserId;
}

function mapError(err: unknown, res: express.Response, op: string): void {
  if (err instanceof InvalidSecretError) return void res.status(422).json({ error: err.message });
  if (err instanceof SecretNotFoundError) return void res.status(404).json({ error: err.message });
  if (err instanceof SecretOAuthError) return void res.status(409).json({ error: err.message });
  log.error(`${op} failed:`, { err });
  res.status(500).json({ error: 'Internal error' });
}

// ---- signed-state helpers (CSRF + identity for the un-authed callback) -------

interface OAuthState {
  u: string; // user id: whose secret the sign-in lands on (a bot's, on a page opened for one)
  i: string; // secret id
  n: string; // nonce
  iat: number; // issued-at (epoch ms)
  /** On a sign-in started on a page opened for a bot: the person who started it, re-checked at the callback. */
  b?: string;
  /**
   * Return path hint: a same-origin path (`isSafeReturnPath`) → land there; the
   * legacy marker `'connect'` → /connect; anything else (incl. absent) →
   * /secrets. Signed, so the callback can trust it — but re-validated anyway.
   */
  r?: string;
}

const OAUTH_STATE_MAX_AGE_MS = 10 * 60_000;
const OAUTH_STATE_SKEW_MS = 60_000;

function signState(secret: string, state: Omit<OAuthState, 'iat'>): string {
  const full: OAuthState = { ...state, iat: Date.now() };
  const body = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyState(secret: string, token: string): OAuthState | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString()) as OAuthState;
    if (typeof parsed.iat !== 'number' || !parsed.u || !parsed.i) return null;
    const age = Date.now() - parsed.iat;
    if (age > OAUTH_STATE_MAX_AGE_MS || age < -OAUTH_STATE_SKEW_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}
