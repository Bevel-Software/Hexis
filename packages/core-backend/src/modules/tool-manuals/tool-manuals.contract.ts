import type { CallTemplate } from '@utcp/sdk';
import type { HiddenTool, HiddenToolSource } from '../../shared/hidden-tools.js';

/**
 * Tool manuals — user-authored `*.tool` files under `Plugins/` in the DEFAULT
 * branch KB. Each is a UTCP *manual* (a pointer to where tools come from), not a
 * flattened tool list. Access-controlled exactly like Skills (default-deny ACL
 * on the `.tool` file path). The MCP/UTCP endpoint serves every manual a user
 * can read via `GET /api/agent/all-tools`, and the MCP proxy registers them all
 * on its per-session UTCP client — UTCP namespaces tools by manual name, so
 * there's no server-side flattening.
 *
 * A `.tool` file's `type` (its UTCP call-template kind) decides resolution:
 *  - `inline` — tools embedded in the file; Bevel serves them as a tiny http
 *               sub-manual (`GET /api/tools/:slug/manual`), so no extra client
 *               plugin is needed.
 *  - `http`   — points to a URL that returns a UTCP manual.
 *  - `mcp`    — a remote MCP server whose tools are discovered over MCP.
 */

/** The external KB manual's name — shared by `/agent/all-tools` and the MCP proxy. */
export const EXTERNAL_KB_MANUAL_NAME = 'KNOWLEDGE_BASE';

/**
 * How many embedded tools a manual may advertise on the tool page. A `.tool` is
 * author-written, so its `tools` array is unbounded input; the page renders one
 * bullet per entry, and a thousand of them is a broken page, not a useful one.
 * On the contract, not the service: the skills module reads it to know when a
 * detail's capability list may be incomplete, and must not pull the service's
 * UTCP plugins in to learn a number.
 */
export const MAX_CAPABILITIES = 100;

export type ToolManualType = 'inline' | 'http' | 'mcp';

/** How a tool variable's secret is provisioned. */
export type ToolVariableScope = 'admin' | 'user';

/**
 * PUBLIC OAuth provider config a variable declares — NEVER a client secret. When
 * present, the variable's value is obtained by signing in with this provider
 * (the per-user secret row is `kind:'oauth'`), rather than being typed. The
 * confidential client secret is provisioned separately by a tool writer.
 *
 * The endpoints are OPTIONAL for an `mcp.json` server: an MCP-spec server
 * publishes its authorization-server metadata, so a declaration carrying only
 * the `clientId` of an owner-registered app is completed at scan time
 * (`authorizationUrl`/`tokenUrl`/`resource` filled in from that metadata). A
 * `.tool` manual has no server to ask, so there both URLs are required.
 */
export interface ToolVariableOAuth {
  /** Absent on an mcp.json server ⇒ discovered from the server's OAuth metadata. */
  authorizationUrl?: string;
  tokenUrl?: string;
  /**
   * Required on an ordinary sign-in. Absent ONLY on a managed one (see
   * `managed`), whose client is Bevel's and lives on the broker; an owner who
   * brings their own app supplies it on the client-secret route instead.
   */
  clientId?: string;
  scopes?: string[];
  /**
   * Extra static query params appended to the authorization request — e.g.
   * Google's `access_type: offline` + `prompt: consent`, which it requires to
   * return a refresh token (without it the sign-in dies at the 1h access-token
   * expiry). Control params (`response_type`/`client_id`/`redirect_uri`/`state`/
   * `scope`) can't be overridden. NEVER a secret — the confidential client
   * secret is still provisioned only through the protected route.
   */
  authParams?: Record<string, string>;
  /**
   * PKCE (S256) on the authorization-code flow. ON unless explicitly `false`:
   * the MCP authorization spec requires it, and a provider that doesn't
   * implement it ignores the extra parameters (RFC 6749 §3.1). Only `false` is
   * ever stored — absent means the default.
   */
  pkce?: boolean;
  /**
   * RFC 8707 resource indicator — the MCP server's canonical URL, so the token
   * is audience-bound. Filled in from the server's metadata for an mcp.json
   * server; declare it by hand only when the provider demands it and the
   * endpoints are declared by hand too.
   */
  resource?: string;
  /**
   * The sign-in goes through Bevel's managed OAuth app for a platform
   * connector: the broker does the provider round-trip and hands the tokens
   * to this deployment, and renews them on its behalf. Written by the
   * connector template an admin enables; `clientId` is then absent. The
   * broker decides the scopes it requests from its own copy of the
   * connector's definition, so an edited file cannot widen them.
   */
  managed?: ManagedSignIn;
}

/** Which managed connector and scope set a sign-in belongs to. */
export interface ManagedSignIn {
  connectorId: string;
  scopeSet: string;
}

/**
 * A `${VAR}` a `.tool` manual references, and who provisions its secret:
 *  - `admin` — set ONCE by a writer of the `.tool` file; the same value is shared
 *              by every invoker (a shared secret row). This is the default.
 *  - `user`  — set by each end user (a per-user secret row).
 * Variables referenced but not declared here default to `admin`.
 */
export interface ToolVariable {
  name: string;
  scope: ToolVariableScope;
  /** Operator-facing hint shown in the secrets UI. */
  label?: string;
  /**
   * When present, this variable is OAuth-backed: the user signs in with the
   * declared provider to obtain a token. Valid with `scope:'user'` (each
   * caller authorizes their own), or with `scope:'admin'` ONLY for a managed
   * sign-in — one workspace connection an owner makes, read by every caller
   * (the shared row then holds the tokens). The client secret is NOT
   * declared here.
   */
  oauth?: ToolVariableOAuth;
}

/**
 * An optional cheap, read-only call that proves a credential actually WORKS.
 *
 * A `type: mcp` manual needs none — its handshake is authenticated, so merely
 * connecting already tests the token. `http` and `inline` manuals have no such
 * moment: registering an `http` manual fetches its DESCRIPTION, which providers
 * usually serve publicly, so a wrong key sails through; an `inline` manual's
 * discovery template points at Bevel's own API and never touches the provider
 * at all. Without a declaration there is genuinely nothing to call, and the
 * platform reports the connection as unverified rather than guessing.
 *
 * NOT inferred from the manual's own tools. Picking one automatically would
 * mean calling an arbitrary tool with invented arguments — a probe that could
 * send a message or create a record is worse than no probe. The author names a
 * safe endpoint or the tool stays unverified.
 *
 * `${VAR}` refs resolve from the caller's vault exactly as they do in `url` and
 * `headers`, which is the whole point: the probe must carry the same credential
 * the real calls carry. Any 2xx is a pass; 401/403 is a rejection; anything
 * else is treated as the provider being unwell rather than the key being wrong.
 */
export interface ToolHealthCheck {
  /** Absolute URL to call. May contain `${VAR}` refs; SSRF-checked like `url`. */
  url: string;
  /** Default `GET`. A health check may not mutate, so nothing else is allowed. */
  method?: 'GET';
  /** Defaults to the manual's own `headers` — usually where the credential is. */
  headers?: Record<string, string>;
}

/**
 * One manual, reduced to exactly what testing its credential requires.
 *
 * Server-internal, like {@link ToolHealthCheck} and for the same reason: both
 * `healthCheck.headers` and `callTemplate` can carry a literal token.
 */
export interface ToolProbeTarget {
  name: string;
  type: ToolManualType;
  /** `false` for a local-only tool this server is not the one that can reach it. */
  remote?: boolean;
  /** The probe the `.tool` declares, if any. */
  healthCheck?: ToolHealthCheck;
  /**
   * The validated UTCP call template, or `null` when the manual doesn't produce
   * a valid one. Only the `mcp` probe uses it — its handshake IS the test — but
   * it is built here so the probe never has to walk the catalog again.
   */
  callTemplate: CallTemplate | null;
}

/**
 * For a `type: mcp` tool, what an admin must do to make the remote server
 * reachable — derived from OAuth auto-discovery, which a non-mcp tool has no
 * equivalent of (its needs are fully described by its declared `variables`):
 *  - `open`         — the server needs no auth; nothing to configure.
 *  - `oauth-auto`   — OAuth was auto-configured; the sign-in appears as a
 *                     `user`-scoped variable, so users just authorize.
 *  - `oauth-manual` — the server needs OAuth with an OWNER-REGISTERED client:
 *                     auto-discovery couldn't register one (typically no dynamic
 *                     client registration — Google, HubSpot), or the declaration
 *                     already names a client id. A tool writer declares the
 *                     sign-in on a `user`-scoped variable (the server editor for
 *                     an `mcp.json` server; the `variables` block of a `.tool`)
 *                     and sets its client secret. `reason` is present only while
 *                     something is still missing, and says exactly what.
 */
export interface ToolManualSetup {
  kind: 'open' | 'oauth-auto' | 'oauth-manual';
  /** What still blocks the sign-in — present for an unfinished `oauth-manual`. */
  reason?: string;
}

/** Fields common to every parsed manual — see {@link ToolManualDescriptor}. */
export interface ToolManualDescriptorBase {
  /** URL-safe id derived from the file name (route `:slug`), unique in the catalog. */
  slug: string;
  /**
   * UTCP manual name — the declared frontmatter `id` (snake_case, underscores
   * allowed; see `isValidId`) or the filename-derived fallback. Unique in the
   * catalog; namespacing doubles underscores in vault keys (`utcpNamespacedKey`).
   */
  name: string;
  /** Repo-root-relative path of the `.tool` file (e.g. `Plugins/Everyone/weather.tool`). */
  path: string;
  type: ToolManualType;
  /**
   * A digest of the SOURCE this descriptor was parsed from — the `.tool`
   * file's bytes, or the `mcp.json` (plus its `plugin.json`) the server entry
   * came out of. Stamped by the scan, before any network decoration touches
   * the descriptor, so it moves when and only when the author's file moved.
   *
   * It exists for {@link IToolManualService.catalogFingerprints}: a manual can
   * change everything about what it CALLS — its `url`, its `headers`, an
   * inline manual's embedded tool list — while its name, path, type and
   * description stay exactly as they were, and a fingerprint built from those
   * alone would report no change to a client whose registered copy is now
   * wrong. INTERNAL: never on {@link ToolManualSummary}, which is serialized
   * to the browser.
   */
  sourceRevision?: string;
  /**
   * Optional one-line prose from the frontmatter, for humans browsing the
   * catalog. PURELY COSMETIC — a malformed value is ignored rather than
   * skipping the file (see `normalizeToolManual`), because a bad sentence must
   * never take a working integration offline.
   */
  description?: string;
  /** For `http`/`mcp`: the endpoint URL (may contain `${VAR}` refs). */
  url?: string;
  httpMethod?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** For `inline`: the embedded UTCP tools (validated when served). */
  tools?: unknown[];
  /** Declared `${VAR}` scopes (see {@link ToolVariable}); empty when none declared. */
  variables?: ToolVariable[];
  /**
   * For `type: mcp`: tools of the server agents are not offered on the
   * surfaces Hexis serves, by the name the server lists them under
   * (`plugin.json`'s `excludeTools`).
   */
  excludeTools?: string[];
  /** For `type: mcp`: the admin-facing setup requirement from auto-discovery. */
  setup?: ToolManualSetup;
  /**
   * Optional credential probe — see {@link ToolHealthCheck}. Declared on
   * `http`/`inline` manuals, and honoured on `type: mcp` too, where it
   * OVERRIDES the default handshake probe (a server whose health endpoint is
   * cheaper or more truthful than a full MCP handshake says so here).
   * INTERNAL: lives on the descriptor, never on {@link ToolManualSummary},
   * because it carries `headers`.
   */
  healthCheck?: ToolHealthCheck;
}

/** The spawn spec of a stdio-declared MCP server (a plugin `mcp.json` entry). */
export interface ToolManualStdioSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * A parsed manual (a `.tool` file or a plugin `mcp.json` entry, normalized).
 *
 * `remote` — whether the tool can run for a REMOTE consumer (Bevel's hosted
 * MCP proxy). Absent/`true` ⇒ available remotely; `false` ⇒ LOCAL-ONLY — the
 * remote endpoint skips it (it can't reach e.g. a `localhost` MCP server),
 * and instead surfaces its path via the `list_local_tools` tool so a local
 * agent can self-configure it.
 *
 * `stdio` — for a `type: mcp` server declared with a stdio transport in a
 * plugin's `mcp.json`: the spawn spec. A UNION, not two optional fields,
 * because a stdio spec REQUIRES `remote: false` — the hosted proxy can never
 * spawn a subprocess out of knowledge-base content, so stdio servers are
 * served only to local consumers, which run them per the Agent Plugins
 * runtime contract (PLUGIN_ROOT/PLUGIN_DATA, `./` containment) — and the
 * type refusing `remote: true` beside a spawn spec is what keeps every
 * producer honest about that.
 */
export type ToolManualDescriptor =
  | (ToolManualDescriptorBase & { remote?: boolean; stdio?: undefined })
  | (ToolManualDescriptorBase & { type: 'mcp'; remote: false; stdio: ToolManualStdioSpec });

/** A validated UTCP manual dict (`{ utcp_version, manual_version, tools }`). */
export type UtcpManualDict = Record<string, unknown>;

/** Result of validating a draft `.tool` for the renderer's preview. */
export interface ToolManualPreview {
  ok: boolean;
  /** Discovered/embedded tool names when resolvable. */
  tools?: { name: string; description?: string }[];
  /** Human-readable validation/resolution errors. */
  errors?: string[];
}

export interface ToolManualSummary {
  slug: string;
  name: string;
  path: string;
  type: ToolManualType;
  /** The frontmatter `description`, when the file declares a usable one. */
  description?: string;
  /** Declared `${VAR}` scopes; empty when none declared. */
  variables?: ToolVariable[];
  /** `false` ⇒ local-only (not served to remote agents); absent/`true` ⇒ remote-capable. */
  remote?: boolean;
  /** For `type: mcp`: the admin-facing setup requirement from auto-discovery. */
  setup?: ToolManualSetup;
  // NOTE: no `healthCheck` here, deliberately. This type is serialized straight
  // to the browser by the tool endpoints, and a probe carries `headers` — which
  // a `.tool` author may write as a literal token rather than a `${VAR}` ref.
  // The server reads probe config through `IToolManualService.probeTargetFor`.
}

/**
 * A `.tool` file the scan REFUSED — reported instead of silently dropped.
 *
 * One unparseable manual is a finding about that file, never an outage for the
 * catalog: every other manual is listed and callable, and the refused one comes
 * back here so the listing can say which file and why. Nothing is cached about
 * it beyond the scan's own TTL, so fixing (or deleting) the file restores it on
 * the next listing — no reconnect, no restart.
 *
 * `reason` is the validation message with its LOCATION where the parser gave
 * one (`line N, column M` for a YAML fault, the field name for a schema one),
 * scrubbed of anything that could be a credential — see `describeManualFault`.
 * A `.tool` is knowledge-base content an author may have pasted a literal token
 * into, and this string reaches an agent transcript, a browser and a log.
 */
export interface InvalidToolManual {
  /** KB-relative path of the refused file, spelled as the catalog spells a manual's `path`. */
  path: string;
  /** Why it was refused: the validation message + location, with no credential values. */
  reason: string;
}

/**
 * What one caller may see of the catalog: the manuals that parsed, and the
 * files the scan refused. Produced together by
 * {@link IToolManualService.listAccessibleCatalog} — see there for why the two
 * halves are never fetched apart.
 */
export interface AccessibleCatalog {
  tools: ToolManualSummary[];
  invalid: InvalidToolManual[];
}

/** One thing an `inline` manual's embedded tool list says the assistant can do. */
export interface ToolCapability {
  name: string;
  description: string | null;
}

/**
 * A single tool manual for the BROWSER tool page (`GET /api/tools/:slug`): the
 * summary plus the three human-facing fields the catalog listing has no use
 * for — the description, the capabilities and the tools hidden for an invalid
 * schema. Each is normalized to a definite empty (`null`, `[]`) rather than
 * left optional — the page renders a definite "nothing here" state, so an
 * absent field and an empty one are the same thing to it.
 */
export interface ToolManualDetail extends Omit<ToolManualSummary, 'description'> {
  description: string | null;
  /**
   * What the tool actually exposes, derived from an `inline` manual's embedded
   * `tools`. `http`/`mcp` manuals resolve their tools at call time (a network
   * round-trip this endpoint deliberately does not make), so they report `[]`.
   */
  capabilities: ToolCapability[];
  /**
   * Tools of this manual that Hexis keeps off every agent surface because
   * their input schema is not valid JSON Schema as the server sent it, each
   * with the place and the reason.
   *
   * Only for a caller who may WRITE this manual's file: the marker is for the
   * people who manage the server, who are the only ones who can get the schema
   * fixed. `[]` for everyone else, and for a server with nothing wrong.
   */
  hiddenTools: HiddenTool[];
}

/**
 * A connection's narrowing of the catalog: whether the connector defined at
 * `definitionPath` (a `.tool` file, or the MCP server definition a server
 * entry came from) is one the connection loads. Applied AFTER the caller's
 * read gate, so it can only take manuals away. The agent surfaces pass the
 * connection scope's `connectorFilter` (`modules/agent-scope`); absent is the
 * whole readable catalog.
 */
export type ConnectorScope = (definitionPath: string) => boolean;

/** A manual as its file reads now — see {@link IToolManualService.liveDeclaration}. */
export type LiveDeclaration =
  | { manual: ToolManualSummary; variable?: ToolVariable; refused?: undefined }
  | { refused: string; manual?: undefined; variable?: undefined };

/**
 * The one question the catalog asks of git: since where, on the scanned
 * branch's first-parent chain (lower is earlier), a file's committed versions
 * have all held what `holds` asks of their content, or null when the version
 * on the branch does not. It settles which of two people's personal tools
 * keeps a secret namespace both claim: the one whose file has declared that
 * namespace longest, so a later write never takes an earlier tool, or the
 * secrets set for it, away from its owner.
 *
 * A file's versions are those at its own path. `movedFrom` names the paths
 * the platform itself may have moved it from (a personal plugin's folder
 * under the layout before): when the commit that put the file at its path
 * took the same content away from exactly one of them, its versions go on
 * there, so that move does not make an old claim a new one.
 */
export interface ToolManualHistorySource {
  heldSince(
    workspaceId: string,
    repoRelativePath: string,
    holds: (content: string) => boolean,
    movedFrom?: readonly string[],
  ): Promise<number | null>;
}

export interface IToolManualService {
  /** The `.tool` manuals the user can read, as summaries. */
  listAccessible(userEmail: string, options?: { fresh?: boolean }): Promise<ToolManualSummary[]>;
  /**
   * BOTH halves of what this caller may see — the manuals that parsed and the
   * files the scan refused — from ONE scan and ONE access pass.
   *
   * One method rather than a `listAccessible` + `listInvalid` pair, because the
   * two halves are one answer and asking for them separately is a way to get it
   * wrong twice: on a cold cache two calls are two disk walks and two MCP
   * discovery passes, and if a `.tool` is written between them the response
   * describes two different snapshots — a tool that is in neither half, or in
   * both. Every surface that reports refusals wants both, so both is what there
   * is to ask for.
   *
   * `invalid` is access-filtered for the same reason the listing is: a path is
   * a fact about the knowledge base, and a caller who may not read the file may
   * not learn it exists. The refused file's own frontmatter verbs are
   * unparseable by definition, so the verdict comes from its folder's
   * `access.md` chain — default-deny, as everywhere else.
   */
  listAccessibleCatalog(userEmail: string, within?: ConnectorScope, options?: { fresh?: boolean }): Promise<AccessibleCatalog>;
  /**
   * One readable `.tool` by slug, with its description + capabilities, for the
   * browser tool page. `null` when no such slug exists OR the caller can't read
   * it — the two are deliberately indistinguishable (fail-closed: a 404 must not
   * confirm that a tool the caller can't see exists).
   */
  getDetail(userEmail: string, slug: string, options?: { fresh?: boolean }): Promise<ToolManualDetail | null>;
  /**
   * One manual's declaration as its file reads on the default branch NOW, for a
   * sign-in about to start: the files are parsed afresh, never served from the
   * catalog's cached scan, so an edit made seconds ago is already what this
   * answers. A sign-in variable that names only its `clientId` is completed from
   * the server's OAuth metadata by the same walk the catalog completes it with;
   * when that fails, the endpoints stay absent and `manual.setup.reason` says why.
   *
   * `refused` when the file declaring this slug is one the parse refuses as it
   * reads now (an endpoint failing the https/SSRF check, say): the parser's
   * reason, so the sign-in can say why instead of finding nothing. `null` when
   * no readable manual has this slug (fail-closed, like {@link getDetail});
   * `variable` absent when the file declares no variable of that name. Nothing
   * the platform synthesises from discovery (the zero-config sign-in variable)
   * is in the answer: it is not in any file.
   */
  liveDeclaration(userEmail: string, slug: string, varName: string): Promise<LiveDeclaration | null>;

  /**
   * Wire where a hidden tool's schema finding comes from (the MCP proxy, which
   * is constructed after this service — setter injection for the same reason
   * `setMcpAuthDiscovery` is one). Without it `getDetail` reports no hidden
   * tool, which is the honest answer for a deployment with no MCP surface.
   */
  setHiddenTools(source: HiddenToolSource): void;

  /**
   * Wire the history a personal-tool namespace clash is settled from (git is
   * constructed after this service). Without it such a clash cannot be
   * settled, and every manual in it is refused rather than one picked by path.
   */
  setHistory(history: ToolManualHistorySource): void;

  /**
   * One line per manual the caller can read, each carrying the manual's
   * identity AND a digest of the file it was parsed from — the input the
   * catalog fingerprint (`GET /api/agent/catalog-revision`) is built out of.
   *
   * Its own accessor rather than a projection of {@link listAccessible},
   * because the two answer different questions. A summary is what a person
   * browsing the catalog sees; this is whether a registered copy of the
   * catalog is still correct, which a change to a manual's `url` or an inline
   * manual's embedded tools breaks without touching anything a summary shows.
   * Opaque to callers: only equality is ever asked of these lines.
   */
  catalogFingerprints(userEmail: string, within?: ConnectorScope): Promise<string[]>;
  /**
   * Every manual in the catalog, UNFILTERED by access — the mirror of
   * `skillService.listSkills(undefined)`. For caller-INDEPENDENT counting only
   * (the plugin index's "N tools", which a non-member is allowed to see as a
   * number). Never surface a name, path or description from this to someone
   * who cannot read the file; `listAccessible` is the surface for that.
   */
  listAllSummaries(options?: { fresh?: boolean }): Promise<ToolManualSummary[]>;
  /**
   * Validated UTCP manual call-templates for the user's accessible `.tool`s —
   * one per file, ready for a UTCP client to `registerManual`. Each is validated
   * at build time (a `.tool` that fails to validate is skipped + logged). Does
   * NOT include the KB manual (the route prepends that). With `{ remoteOnly: true }`
   * (the remote MCP proxy), LOCAL-ONLY manuals (`remote: false`) are excluded.
   */
  toManualCallTemplates(userEmail: string, opts?: { remoteOnly?: boolean; within?: ConnectorScope }): Promise<CallTemplate[]>;
  /**
   * The caller's accessible LOCAL-ONLY (`remote: false`) manuals.
   *
   * `slug` rides along with `name` and `path` because a local runtime needs
   * both: `name` is the UTCP namespace its `${VAR}` refs are keyed by, and
   * `slug` is what addresses the manual on the variable-resolution route.
   */
  listLocalOnly(userEmail: string, within?: ConnectorScope): Promise<{ slug: string; name: string; path: string }[]>;
  /**
   * Tools declared on `branch` whose namespace the default-branch catalog does
   * not serve yet, filtered to what the caller can read there. The catalog is
   * built from the default branch only, so a server an agent declares on its
   * draft is invisible to every tool surface until the draft is merged — this
   * is how the agent is told where its declaration lives. `[]` for the default
   * branch itself, or a branch with no workspace. `within` narrows the answer
   * to a connection's connectors, after the read gate, as the catalog's does.
   */
  listDeclaredOnlyOnBranch(
    userEmail: string,
    branch: string,
    within?: ConnectorScope,
  ): Promise<{ name: string; path: string; type: ToolManualType }[]>;
  /** The embedded UTCP manual for an inline `.tool` (served at `/api/tools/:slug/manual`). */
  resolveInlineManual(userEmail: string, slug: string, opts?: { within?: ConnectorScope }): Promise<UtcpManualDict | null>;
  /** Validate a draft `.tool` file's content for the renderer preview. */
  preview(content: string): Promise<ToolManualPreview>;
  /**
   * The provisioning scope of a UTCP-namespaced variable key (`<manual>_<VAR>`).
   * Splits on the first underscore (manual names are alphanumeric), looks up the
   * manual's declared variables, and returns its scope — defaulting to `admin`
   * for an undeclared var or unknown manual. Used by the vault to decide whether
   * a `resolve` reads the shared row or the caller's row.
   */
  scopeOfVariable(effectiveKey: string): Promise<ToolVariableScope>;
  /**
   * Everything the credential probe needs about one readable manual, resolved
   * in a SINGLE catalog + ACL pass.
   *
   * One accessor rather than three because the probe needs three facts that all
   * come from the same file — is it local-only, does it declare a health check,
   * and what call template would reach it — and asking for them separately made
   * one probe walk the catalog four times, building call templates for every
   * manual in the workspace to use exactly one of them.
   *
   * Deliberately NOT reachable through {@link ToolManualSummary}: that type is
   * serialized straight to the browser by the tool endpoints, and a probe
   * carries `headers` — which a `.tool` author may write as a literal token
   * rather than a `${VAR}` ref. Probe config is internal to the server, so it
   * travels by its own accessor and never rides a public DTO.
   *
   * Addressed by SLUG, which is what the route has: resolving the slug here
   * rather than making the caller map it to a name first is what reduces a
   * probe to one pass. `ToolProbeTarget.name` carries the UTCP namespace back
   * out, since that is what the probe's `${VAR}` lookups are keyed by.
   *
   * `null` when no such manual exists OR the caller can't read it — the two are
   * indistinguishable on purpose, as everywhere else in this contract.
   */
  probeTargetFor(userEmail: string, slug: string): Promise<ToolProbeTarget | null>;
  /**
   * The per-user (`user`-scoped) variables a manual declares, each with the vault
   * key (`<manual>_<VAR>`) the caller's value is stored under, its bare name, and
   * its operator label. Used by the MCP proxy to check — before running a tool —
   * whether the caller has provided every personal credential the tool needs.
   */
  userScopedKeysForManual(
    manualName: string,
  ): Promise<
    { key: string; name: string; label: string | null; oauth: boolean; oauthScopes?: string[] }[]
  >;
  /**
   * The SHARED (`admin`-scoped) sign-ins a manual declares — a managed
   * connector enabled as a workspace connection. The pre-call check reads
   * these so a tool whose one connection nobody has made yet is reported as
   * missing its sign-in, labelled "(a tool owner connects this for the
   * workspace)", instead of failing opaquely at the provider.
   *
   * `key` is the vault key as UTCP derives it (`utcpNamespacedKey`): the
   * manual's name with every non-word character made `_` and every `_` then
   * doubled, an `_`, and the variable's name (`my-tool` + `ACCESS_TOKEN` →
   * `my__tool_ACCESS_TOKEN`). Read it from here; never compose it by hand.
   */
  sharedSignInKeysForManual(
    manualName: string,
  ): Promise<{ key: string; name: string; label: string | null; oauthScopes?: string[] }[]>;
  /** Drop the cached catalog (call after a merge to the default branch). */
  invalidate(): void;
}

/**
 * A tool that exists ONLY on an open change request's branch — proposed, not
 * released. The mirror of `PendingSkill`, and deliberately NOT a
 * {@link ToolManualSummary}: the catalog is what agents register and call, and
 * a tool nobody has approved must never become callable just because it became
 * visible. This is a review surface only.
 *
 * Who may see one is narrower than who may see the catalog: its author, and
 * whoever could approve it. See `shared/pending-proposals.ts` for why that
 * predicate is the access tree's answer rather than a plugin-admin check
 * spelled out again here.
 */
export interface PendingTool {
  /**
   * The route-safe id this tool would be served under once released — the
   * resolved UTCP manual name, exactly what the catalog puts on a
   * {@link ToolManualSummary}. NOT the file name: a `.tool` that declares its
   * own `id`, or one whose filename is not route-safe, must still line up with
   * the card the next load replaces it with.
   *
   * Unique among released tools, because the catalog refuses a namespace
   * collision — but NOT yet unique among proposals, which is the price of
   * nothing having been approved: two open requests may each propose the name,
   * and until one merges neither has claimed it. A list rendering these keys on
   * the slug alone must compose it with {@link PendingTool.path} and
   * {@link PendingTool.changeRequestNumber}.
   */
  slug: string;
  /** The UTCP manual name the declaration would take once released. */
  name: string;
  /**
   * Repo-root-relative path of the DECLARATION — the `.tool` file, or the
   * plugin's `mcp.json`. What the library files the card under, and what tells
   * a reader which of the two kinds of tool this is.
   */
  path: string;
  type: ToolManualType;
  /** The declared one-line prose, when there is a usable one. */
  description?: string;
  /**
   * The plugin folder the declaration targets, or `null` for a `.tool` that
   * sits directly under the plugins root and so targets none.
   */
  plugin: string | null;
  /** The open change request that would release it. */
  changeRequestNumber: number;
  branch: string;
  /** Display name of whoever opened the request (person or agent). */
  authorName: string;
  createdAt: string;
  /** True when the caller opened the request themselves. */
  isAuthor: boolean;
}

export interface IPendingToolService {
  /**
   * Tools awaiting approval that `userEmail` is entitled to see — the ones they
   * proposed, and the ones they could approve. Never throws: a review surface
   * failing must not take the library down with it.
   */
  listPendingTools(userEmail: string): Promise<PendingTool[]>;
}
