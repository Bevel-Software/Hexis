/**
 * @bevel-software/platform-core-backend — the open-source core of the Bevel platform:
 * git-backed knowledge workspace, version control (branches / change requests /
 * locks / SSE), skills, tool manuals + registry + auth, secrets vault, access
 * control, diff/backup ledger, code-mode and the remote MCP surface.
 *
 * Composition entry points:
 *   - `new CoreConfig()`                     — env-driven core configuration
 *   - `createCoreServices(config, ports)`    — construct every core service
 *   - `createCoreServer(core, ext, opts)`    — the Express app (fixed mount order)
 *
 * Routes a host may mount ALONE, on an app of its own, for callers that are
 * another service's servers (a public entry in front of a private app).
 * Each takes the `core` from `createCoreServices`, is built from the same
 * handlers `createCoreServer` serves, and is mounted at the app root:
 *   - `createRemoteMcpRoutes(core)` — a remote MCP client's calls:
 *     `POST /api/mcp` (OAuth access token or connection key; a browser
 *     session is refused 401), `GET`/`DELETE /api/mcp` (405), the two OAuth
 *     metadata documents under `/.well-known/`, and `/register`, `/token`,
 *     `/revoke`. NOT `/authorize`, the consent routes, the connection-key
 *     routes or any other `/api/mcp/*` route: those run in the person's
 *     browser and stay on `createCoreServer`'s app, which must answer under
 *     the same host name (the metadata names one address for all of them).
 *     Behind a proxy, set `trust proxy` on the host's app as core does: the
 *     OAuth endpoints rate-limit per `req.ip`.
 *   - `createEmbedTokenRoutes(core)` — the Atlassian connector's
 *     `POST /api/embed/token` (shared secret), and nothing else: the embed
 *     page and its data routes stay on `createCoreServer`'s app.
 *
 * Importing this package ALSO applies the global Express `Request`
 * augmentation (`req.userId` / `req.userEmail` / token payloads) — the
 * middleware modules re-exported below carry the `declare global` blocks, so
 * consumers get the augmented types without a side-effect import of their own.
 *
 * Finer-grained internals are available via the `./modules/*` subpath exports.
 */

export { CoreConfig, resolveDatabaseUrl, type TenantConfig, type ProcessConfig } from './core-config.js';
// Serving several knowledge bases from one process — see docs/multi-tenant.md.
export * from './tenancy/index.js';
export { createCoreServices, type CoreServices } from './core/create-core-services.js';
export {
  createCoreServer,
  type ServerExtensions,
  type ToolSurfaceCtx,
} from './core/create-core-server.js';
export { createRemoteMcpRoutes, type RemoteMcpRoutesDeps } from './modules/mcp/remote-mcp.routes.js';
export { createEmbedTokenRoutes } from './modules/embed/embed.routes.js';
export type { AppRole } from './modules/access/index.js';
export { noopRecoveryAgent, type BotDirectoryCollaborators, type CorePorts } from './core/core-ports.js';
// Logging: the contract, the slot a shell installs its sink into, and the
// tagged-logger lookup every module logs through. See shared/logging.ts.
export { setLogger, logger, createConsoleLogger } from './shared/logging.js';
export type { ILogger, LogFields } from './shared/logger.contract.js';
// The shutdown sequence a shell's signal handlers call, and the lease-loop
// handle type `CoreServices.commitWorker` carries.
export {
  createShutdown,
  startCore,
  stopCore,
  withStartupTask,
  type BootableCore,
  type CoreStopDeps,
  type ShutdownDeps,
  type ShutdownOptions,
  type StopCoreOptions,
  type LeaseLoopHandle,
  type LeasedWorker,
} from './core/lifecycle.js';
// The idle keep-alive a shell applies to the server its `app.listen` returns.
export { applyHttpServerTimeouts, HTTP_KEEP_ALIVE_TIMEOUT_MS } from './core/http-server-timeouts.js';

// Packaged assets (migrations/, kb-template/, agent-guide/, starter-packs/) + the migration runners.
export { agentGuideDir, coreMigrationsDir, defaultKbTemplateDir, defaultStarterPacksDir } from './assets.js';
export {
  runCoreMigrations,
  runEnterpriseMigrations,
  runPiiEncryptionBackfill,
  // The same backfill for an overlay's own sealed columns: its spec goes to
  // `runEnterpriseMigrations`, or to `runPiiBackfill` under a lock of its own.
  runPiiBackfill,
  type PiiBackfillExecutor,
  type PiiBackfillSpec,
  type PiiBackfillTable,
  type PiiBlindIndex,
} from './modules/database/migrate.js';
export {
  getDb,
  createDb,
  closeDb,
  dbSchemaOf,
  piiKeysOf,
  assertSchemaName,
  DEFAULT_DB_SCHEMA,
  type Database,
  type DbOptions,
} from './modules/database/connection.js';

// PII column encryption (see shared/column-crypto.ts). The key belongs to the
// database handle (`createDb(url, { piiKey })`), so an overlay seals its own
// schema's columns by declaring them `encryptedText` / `blindIndexText` and
// running on the handle the composition root built. `derivePiiKeys` and
// `piiKeysOf` are for code that handles the stored form itself: SQL written
// by hand, or a process that reads a knowledge base's tables without a handle
// of this package's.
export {
  encryptedText,
  blindIndexText,
  derivePiiKeys,
  isEncryptedBlob,
  PII_CIPHERTEXT_PREFIX,
  type PiiKeys,
} from './shared/column-crypto.js';

// Build identity surfaced by GET /api/health.
export { GIT_SHA, resolveGitSha } from './version.js';

// Express `Request` augmentation carriers (userId/userEmail — auth.middleware;
// token payloads — tool-auth + external-api-key interface). Re-exported by
// VALUE/type so the `declare global` blocks land in this package's public
// declaration graph.
export { createAuthMiddleware, AUTH_COOKIE_NAME } from './modules/auth/auth.middleware.js';
export {
  createToolAuthMiddleware,
  createManualAuthMiddleware,
} from './modules/tool-auth/tool-auth.middleware.js';
export type {
  IExternalApiKeyService,
  ExternalApiKeySummary,
  AdminExternalApiKeySummary,
} from './modules/tool-auth/external-api-key.interface.js';

// Key port/seam types an overlay implements.
// SyncedGroupsWriter is a CLASS — exported by VALUE so an overlay can
// construct one; the seam types (including the writer's deps) stay type-only.
export { SyncedGroupsWriter } from './modules/access/synced-groups-writer.js';
export type {
  SyncedGroupsSource,
  SyncedGroupRecord,
  SyncedGroupMember,
  SyncedGroupsWriteResult,
  SyncedGroupsWriterDeps,
} from './modules/access/synced-groups-writer.js';
export type { ISessionSink } from './modules/workspace/session-sink.js';
export type {
  ISystemNoticeSink,
  RecoveryAgentRunner,
} from './modules/version-control/pending-commits.worker.js';
export type { ILlmUsageMeter } from './modules/tool-auth/llm-usage-meter.js';
export type { AuthProviderPlugin } from './modules/auth/auth.routes.js';
export type { IErasureParticipant } from './modules/auth/account-erasure.service.js';
export {
  alwaysWritable,
  READ_ONLY_CODE,
  type IWriteAccess,
  type WriteAccessVerdict,
} from './modules/write-access/write-access.js';
export {
  AccountAdmissionRefusedError,
  AccountDeactivatedError,
  AccountChangeRefusedError,
  AuthBackendError,
  ACCOUNT_DEACTIVATED_MESSAGE,
  admitEveryone,
  type AccountAdmissionVerdict,
  type AccountProvisionReason,
  type IAccountAdmission,
} from './modules/auth/account-admission.js';
export {
  VersionControlHooks,
  type CommitValidationHook,
  type CommitValidationContext,
  type AgentOperationContext,
  type AgentReadHook,
  type PreWriteHook,
} from './modules/version-control/version-control-hooks.js';
export {
  ChangeRequestHooks,
  type ChangeRequestOpenedEvent,
  type ChangeRequestOpenedHook,
  type ChangeRequestPerson,
  type IChangeRequestHooks,
} from './modules/version-control/change-request-hooks.js';
