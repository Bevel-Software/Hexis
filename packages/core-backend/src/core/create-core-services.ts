import path from 'node:path';
import { createHash } from 'node:crypto';
import { logger } from '../shared/logging.js';
import type { AuthProviderPlugin } from '../modules/auth/auth.routes.js';
import type { AuthUser } from '@bevel-software/platform-shared';
import type { SignalTopic } from '../contracts/state/index.js';
// The browser-side live bindings, imported here and nowhere else in this
// package: `mirrorSharedBindings` below keeps them in step with `kb` for an
// overlay that still reads them. Core's own modules read only `KbContext`.
// eslint-disable-next-line no-restricted-imports
import { configureBranchModel, configureKbLayout, ownDraftPrefixFor } from '@bevel-software/platform-shared';
import { workerSizingFromEnv, type TenantConfig } from '../core-config.js';
import { inArray, sql } from 'drizzle-orm';
import { DEFAULT_DB_SCHEMA, assertSearchPath } from '../modules/database/connection.js';
import { DEFAULT_SECRETS_SCOPE } from '../modules/secrets-vault/secrets-variable-loader.js';
import { KbContext } from '../shared/kb-context.js';
import {
  PRIMARY_REPOSITORY_KEY,
  branchForWorkspaceId,
  databaseSpaceIdOf,
  databaseSpaceRef,
  gitBranchOf,
  homeKeyOf,
  isBranchRef,
  repositoryKeyOfBranch,
  repositoryKeyOfWorkspaceId,
  siblingBranchRef,
  workspaceIdForBranch,
} from '../shared/workspace-id.js';
import { fileBodyReader, spaceFilePlaces } from '../modules/code-mode/index.js';
import { getDb, type Database } from '../modules/database/connection.js';
import { runCoreMigrations } from '../modules/database/migrate.js';
import { coreMigrationsDir } from '../assets.js';
import { WorkspaceService } from '../modules/workspace/workspace.service.js';
import { KbRepository, formerRepositoryDirFor, repositoryDirFor } from '../modules/workspace/kb-repository.js';
import type { IKbRepository } from '../modules/workspace/kb-repository.contract.js';
import { KbRepositories } from '../modules/workspace/kb-repositories.js';
import { perRepository } from '../modules/workspace/per-repository.js';
import { DbRepositoryStore, RepositoryRegistry } from '../modules/repositories/index.js';
import {
  DbRepositoryWork,
  DbSpaceStore,
  ReleasedPlaces,
  RepositoryFolders,
  SpaceBin,
  SpaceDirectory,
  SpaceSourceChange,
  SpaceSync,
  SpacesService,
  ensureManagedSpaceRepository,
  personalSpaceErasure,
  type SpaceSummary,
  type SpaceView,
} from '../modules/spaces/index.js';
import {
  AddressableKinds,
  DbNodeStore,
  DbNodeVersionStore,
  NodeRefusedError,
  NodeRetention,
  versionRetentionDaysFrom,
  type INodeStore,
  type INodeVersionStore,
  type NodeRecord,
} from '../modules/nodes/index.js';
import { SPACE_FILE_MAX_BYTES, SpaceFileHistory, SpaceFiles } from '../modules/space-files/index.js';
import {
  FileStorage,
  S3ObjectStore,
  followed,
  s3ConfigFromEnv,
  storedFileSizesFromEnv,
  storedFileOf,
  storedFileText,
  StoredFileError,
  type StoredFile,
  type StoredFileReads,
} from '../modules/file-storage/index.js';
import { isTextBytes } from '../shared/utf8-text.js';
import { MAX_UPLOAD_BYTES } from '../modules/workspace/upload-limits.js';
import { users } from '../modules/database/index.js';
import type { DraftAuthor } from '../modules/workspace/draft-writer.js';
import { ChangeRunner, DbChangeQueue, mergeTexts } from '../modules/change-queue/index.js';
import { DbAccessRequestStore, DbAccessRules, DbPrincipalStore, FOLDER_KIND, type IAccessRules } from '../modules/access-index/index.js';
import { importAccessRules } from '../modules/access/access-import.js';
import { principalNodeKinds } from '../modules/access/principal-node-kinds.js';
import { FOLDER_NODE_KIND, IdRepair, NodeProjection, NodesFollow, headOf, projectedSpaces, type TakenId } from '../modules/node-projection/index.js';
import { AccessMirror } from '../modules/access-mirror/index.js';
import { repositoryConnectionCheck } from '../modules/settings/connection-check.js';
import { isBlockedHost } from '../shared/ssrf.js';
import { BOT_EMAIL, BOT_NAME } from '../modules/workspace/startup/kb-git.js';
import { repositoryDirOf, repositoryKeyOfDir } from '../shared/repository-dirs.js';
import { AccountLinkService } from '../modules/embed/account-link.service.js';
import type { EmbedService } from '../modules/embed/embed.service.js';
import { composeEmbedService } from './compose-embed.js';
import { McpAppService, type IMcpAppService } from '../modules/embed/mcp-app.js';
import { createFileReaderRegistry } from '../modules/workspace/file-readers/file-reader.registry.js';
import { RoutineWritePolicyService } from '../modules/workspace/routine-write-policy.js';
import { KbStartupRunner } from '../modules/workspace/startup/kb-startup-runner.js';
import { StartupFs } from '../modules/workspace/startup/startup-fs.js';
import { GitStoreObjects } from '../modules/workspace/startup/store-tree.js';
import { GitDraftStore } from '../modules/workspace/draft-store.js';
import { StoreLockingFilesystem } from '../modules/workspace/store-locking-filesystem.js';
import { DefaultBranchLockingFilesystem } from '../modules/workspace/default-branch-locking-filesystem.js';
import { RolesGroupsImportStep } from '../modules/workspace/startup/steps/roles-groups-import.step.js';
import { GroupsToPluginsStep } from '../modules/workspace/startup/steps/groups-to-plugins.step.js';
import { PluginDisplayNamesStep } from '../modules/workspace/startup/steps/plugin-display-names.step.js';
import { PluginManifestsStep } from '../modules/workspace/startup/steps/plugin-manifests.step.js';
import { PersonalPluginsLayoutStep } from '../modules/workspace/startup/steps/personal-plugins-layout.step.js';
import { beforeFirstSpaces } from '../modules/workspace/startup/steps/before-first-spaces.js';
import { isUuid } from '../modules/audit/audit.contract.js';
import {
  DeploymentSettingsService,
  objectStorageEnv,
  retireMergedBranchesOn,
  validateHttpsRemote,
} from '../modules/settings/deployment-settings.service.js';
import { ToolReadOnlyHints } from '../modules/tool-registry/read-only-hints.js';
import type { IToolReadOnlyHints } from '../modules/tool-registry/read-only-hints.contract.js';
import { KbSyncService } from '../modules/kb-sync/kb-sync.service.js';
import { EveryRepositoryBranchSync, StoreBranchSync } from '../modules/version-control/store-branch-sync.js';
import { fetchInstant } from '../modules/workspace/fetch-instant.js';
import { NodeFs } from '../modules/kb-fs/node-fs.js';
import type { LockingFilesystemContext } from '../modules/kb-fs/index.js';
import type { LocalFilesystem } from '@mastra/core/workspace';
import { assertKbDirNameFree } from '../modules/kb-fs/repo-path.js';
import type { IFsProbe, ITreeWalker } from '../shared/fs.contract.js';
import type { IGitRunner } from '../shared/git.contract.js';
import { VersionControlDomainError } from '../shared/domain-errors.js';
import { ManagedRepository, MANAGED_DEFAULT_BRANCH } from '../modules/settings/managed-repository.js';
import { FORMER_REPOSITORY_SETTINGS, firstRepositoryFactsFrom } from '../modules/settings/repository-source.js';
import { GitHubAppConnection, githubRepositoryNameOf } from '../modules/github-app/index.js';
import { ChangeRequestMirror, DbChangeRequestMirrorStore, DbChangeRequestReader } from '../modules/change-request-mirror/index.js';
import { AdvisoryLease, AdvisoryLock } from '../modules/database/advisory-lock.js';
import {
  commitsHeldAcrossWorkers,
  holdCommitWorkerLease,
  holdable,
  type LeaseLoopHandle,
  type LeasedWorker,
} from './lifecycle.js';

/** A stored secret changed: one person's (`userId`), or a shared one (null, which concerns everyone). */
const SECRETS_CHANGED: SignalTopic<{ userId: string | null }> = { name: 'secrets-changed' };

/** The hosted MCP endpoint at a deployment address, with any userinfo stripped. */
function mcpEndpointUrl(publicBackendUrl: string): string {
  const url = new URL('/api/mcp', publicBackendUrl);
  url.username = '';
  url.password = '';
  return url.toString();
}

import { parkedResultsIn, type ParkedResults } from '../modules/workspace/parked-results.js';
import { AgentUploadStore, assertUploadsRootOutsideWorkspaces } from '../modules/workspace/agent-upload.store.js';
import { AgentDownloadStore, type IAgentDownloadStore } from '../modules/workspace/agent-download.store.js';
import { agentTransferErasure } from '../modules/workspace/agent-transfer-erasure.js';
import { createDownloadFetcherIdentifier } from '../modules/workspace/agent-download.routes.js';
import type { Request } from 'express';
import {
  assertRipgrep,
  DraftSearchFolders,
  FloatingReads,
  DocExtractService,
  RipgrepPatternMatcher,
  WorkerDocumentExtractor,
  type IDocumentExtractor,
  type IPatternMatcher,
} from '../modules/workspace/index.js';
import { UuidSessionSink, type ISessionSink } from '../modules/workspace/session-sink.js';
import { AuthService } from '../modules/auth/auth.service.js';
import { AccountHooks, type IAccountHooks } from '../modules/auth/account-hooks.js';
import { AccountErasureService } from '../modules/auth/account-erasure.service.js';
import { OidcAuthProvider, oidcSettingsFrom } from '../modules/auth/oidc-auth-provider.js';
import { authCookieSecure, createAuthMiddleware, readAuthCookie } from '../modules/auth/auth.middleware.js';
import { AccessControlService } from '../modules/access/access-control.service.js';
import { AccessMutationService } from '../modules/access/access-mutation.service.js';
import { AccessRequestsService } from '../modules/access/access-requests.service.js';
import { AccessImporter } from '../modules/access/access-importer.js';
import { CreatorAccessService } from '../modules/access/creator-access.js';
import { ChangeReadGate } from '../modules/access/change-read-gate.js';
import { GroupsAdminService } from '../modules/access/groups-admin.service.js';
import { UserAccessRemovalService } from '../modules/access/user-access-removal.service.js';
import { DbRolesGroupsStore, GROUP_KIND, ROLE_KIND, RolesGroups, principalHistoryErasure, type IRolesGroups } from '../modules/roles-groups/index.js';
// The implementations, from their files: the module entries offer them as
// types only, so nothing that imports an entry loads a service.
import { SkillService } from '../modules/skills/skills.service.js';
import { heldSinceInDatabaseSpace } from '../modules/tool-manuals/database-space-history.js';
import { PendingSkillsService } from '../modules/skills/pending-skills.service.js';
import { ToolManualService } from '../modules/tool-manuals/tool-manuals.service.js';
import { PendingToolsService } from '../modules/tool-manuals/pending-tools.service.js';
import { McpServerEditService } from '../modules/tool-manuals/mcp-server-edit.service.js';
import { ToolDeleteService } from '../modules/tool-manuals/tool-delete.service.js';
import { createInlineManualReader, createManualListReader, type ManualListReader } from '../modules/tool-manuals/index.js';
import { createExternalManualReader, createInternalManualReader } from '../modules/tool-registry/index.js';
import {
  PluginIndexService,
  PluginProvisionService,
  seedFolderRules,
  PluginLinkIndex,
  PluginLinksService,
  PluginRenameService,
  MarketplaceCompilerService,
  KbPluginSource,
} from '../modules/plugins/index.js';
import { noBots } from '../modules/bots/index.js';
import { BotAddressBook } from '../modules/bots/bot-address-book.js';
import { BotService } from '../modules/bots/bot.service.js';
import { MarketplaceRepoService } from '../modules/marketplace/index.js';
import {
  GitHubFacadeCredentialsService,
  GitHubFacade,
  DbGitHubFacadeCodeStore,
  DbGitHubFacadeCredentialsStore,
  CLAUDE_CONSUMER,
  GITHUB_LINK_KEY_KIND,
  GITHUB_LINK_KEY_SPEC,
} from '../modules/marketplace/github-facade/index.js';
import {
  DbSecretsVaultService,
  McpOAuthDiscoveryService,
  managedSignInErasure,
  registerBevelSecretsVariableLoader,
  type ManagedSignInPort,
} from '../modules/secrets-vault/index.js';
import { ConnectionProbeService } from '../modules/connection-probe/index.js';
import { GitService } from '../modules/version-control/git/git.service.js';
import { NodeGitRunner } from '../modules/version-control/git/node-git-runner.js';
import { PullRequestService } from '../modules/version-control/git/pull-request.service.js';
import { WorkspaceIdMutex, WorkspaceMutex } from '../modules/kb-fs/mutex.js';
import { checkoutUnderRoot, leftoverIndexLockRemover } from '../modules/kb-fs/index.js';
import { assertGitVersion } from '../modules/version-control/git/git-version.js';
import { DiffService } from '../modules/diff/diff.service.js';
import { DraftReviewLedger } from '../modules/diff/draft-review-ledger.js';
import { ChangeRequestReviewService } from '../modules/version-control/change-request-review/change-request-review.service.js';
import { FileLockService } from '../modules/version-control/file-lock.service.js';
import { VersionControlEventBus } from '../modules/version-control/index.js';
import { DraftBundleWorker, DraftBundler, EveryRepositoryBundler, bundleWindowMs } from '../modules/version-control/draft-bundler.js';
import { DraftMirror, DraftMirrorWorker, mirrorIntervalMs, type MirrorPass } from '../modules/version-control/draft-mirror.js';
import { DraftSavesService } from '../modules/version-control/draft-saves.service.js';
import { FileChangeNotifier } from '../modules/kb-fs/file-change-notifier.js';
import { StarterPackService } from '../modules/onboarding/starter-pack.service.js';
import { VersionControlService } from '../modules/version-control/version-control.service.js';
import { VersionControlHooks } from '../modules/version-control/version-control-hooks.js';
import { ChangeRequestHooks, type IChangeRequestHooks } from '../modules/version-control/change-request-hooks.js';
import { ensureRecoveryBotUser } from '../modules/version-control/recovery-bot.js';
import { AdminAccessService } from '../modules/admin/admin-access.service.js';
import {
  SyncedGroupsWriter,
  type SyncedGroupsSource,
} from '../modules/access/synced-groups-writer.js';
import { ensureDirectorySyncBot } from '../modules/access/directory-sync-bot.js';
import { ExternalApiKeyService } from '../modules/tool-auth/external-api-key.service.js';
import {
  InternalTokenService,
  deriveInternalTokenSecret,
} from '../modules/tool-auth/internal-token.service.js';
import {
  createToolAuthMiddleware,
  createCallerResolver,
  createTokenVerifier,
  createManualAuthMiddleware,
  createManualTokenVerifier,
  internalOnlyRefusal,
  answerOutageAsManualRoute,
} from '../modules/tool-auth/tool-auth.middleware.js';
import { ownCopyWithinLoopTime } from '../shared/loop-time-limit.js';
import { unmeteredLlmUsage, type ILlmUsageMeter } from '../modules/tool-auth/llm-usage-meter.js';
import { McpService } from '../modules/mcp/mcp.service.js';
import { ManualInHand } from '../modules/mcp/manual-in-hand.js';
import { registerCallable } from '@utcp/direct-call';
import { AgentAuditService, retentionDaysFrom } from '../modules/audit/agent-audit.service.js';
import { AgentDescription, PREAMBLE_FILE, type AgentPreambleReader } from '../modules/agent-instructions/index.js';
import {
  agentGuideSections,
  joinGuideSections,
  type AgentGuideReader,
  type AgentGuideSectionsReader,
} from '../modules/agent-guide/index.js';
import { createMcpAuthMiddleware } from '../modules/mcp/mcp-auth.middleware.js';
import { BevelOAuthProvider } from '../modules/mcp/oauth/bevel-oauth-provider.js';
import { AppRegistrationsService, type IAppRegistrationsService } from '../modules/mcp/oauth/app-registrations.service.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { ToolRegistry } from '../modules/tool-registry/tool-registry.js';
import { createToolContextResolver } from '../modules/tool-helpers/tool-context.js';
import { alwaysWritable, type IWriteAccess } from '../modules/write-access/write-access.js';
import { createInProcessToolCaller, createToolHandlerFactory } from '../modules/tool-helpers/tool-handler.js';
import { TokenCrypto } from '../shared/token-crypto.js';
import { UpdateCheckService } from '../modules/update-check/update-check.service.js';
import { resolveAppVersion } from '../version.js';
import type { CorePorts } from './core-ports.js';
import { registerCatalogCacheInvalidation } from './catalog-cache-invalidation.js';
import { createCatalogRevisionReader, type CatalogRevisionReader } from './catalog-revision.js';
import { createWorkerState, type WorkerState } from './worker-state.js';
import { LOCKS } from '../contracts/locks.js';

/**
 * Everything the CORE composition builds: the core services `createCoreServer`
 * mounts, plus the primitives the enterprise overlay's own construction needs
 * (db, event bus, notifier, registries, middlewares, …).
 *
 * The fields under "server-time seams" are deliberately MUTABLE: they are only
 * read when the server is built / at request time, and the enterprise overlay
 * overwrites them after `createCoreServices` returns (its implementations need
 * core services to construct). See {@link CorePorts} for the pattern.
 */
export interface CoreServices {
  config: TenantConfig;
  db: Database;
  /**
   * The lock-aware filesystem of a draft with no checkout, whose changes are
   * saves held in the database (`StoreLockingFilesystem`), or null when the
   * draft's checkout decides. The agent tools write through it, and so does
   * the app's archive landing.
   */
  /**
   * The draft mirror, when `KB_DRAFT_MIRROR_INTERVAL_MS` turns it on: drafts
   * with no checkout are moved in the shared repository and pushed to the
   * remote after. Null when off: each operation pushes as before.
   */
  draftMirror: DraftMirror | null;
  /** The mirror of the repository a branch is in: {@link draftMirror} for the first repository. Null when off. */
  draftMirrorOf: ((branchRef: string) => DraftMirror) | null;
  draftWrites: {
    /** `by`: whose changes go through it, for the review ledger: an agent's unless said. */
    writerFor(workspaceId: string, lock: LockingFilesystemContext, by?: 'agent' | 'person'): Promise<LocalFilesystem | null>;
  };
  /**
   * This server-worker's implementation of every state contract (see
   * `contracts/state`): the signal, the keyed lock, the shared stores, the
   * lease, the jobs, the caches. An overlay hands its own services their
   * part of THIS object, so what it keeps beyond a request is shared with
   * the other server-workers exactly as core's is.
   */
  state: WorkerState;
  /**
   * Reading the disk without locks — the one tree walk and the one path
   * probe (see `shared/fs.contract.ts`). Every core module that reads a
   * checkout is handed this; an overlay's own readers take it too, rather
   * than carrying a `readdir` loop or an errno check of their own.
   */
  disk: ITreeWalker & IFsProbe;
  /**
   * Running git — the one runner every module shells out through, carrying
   * the deployment's deadline. Exposed like `disk` so an overlay's own git
   * callers run under the same ceiling rather than spawning their own.
   */
  gitRunner: IGitRunner;
  /**
   * The commit-worker lease loop (see `core/lifecycle.ts`). `held` says
   * whether THIS process is the one draining the queue; `stop()` is the
   * shutdown sequence's way of finishing the in-flight commit and handing the
   * lease to the replacement.
   */
  commitWorker: LeaseLoopHandle;
  /**
   * Run something with no queued commit being written: the commit worker is
   * stopped for its duration and started again afterwards, the lease kept.
   * What a move to another repository runs the startup phase under.
   */
  whileCommitsHeld<T>(work: () => Promise<T>): Promise<T>;
  workspaceService: WorkspaceService;
  /**
   * The KB startup phase (see `startup/on-server-start.ts`): run at the
   * deployment's two quiet moments — boot, before routes mount, and
   * first-time setup completion — and never again while the process serves.
   */
  kbStartupRunner: KbStartupRunner;
  /** The connection to GitHub through a GitHub App, when that is the way it chose. */
  githubApp: GitHubAppConnection;
  /**
   * The startup phase's retry when the boot survived an unreachable remote
   * — set by `startCore`, stopped by `stopCore` (see `core/lifecycle.ts`);
   * null while nothing is asking.
   */
  startupRetry: { stop(): void } | null;
  /**
   * What tells this graph's locks, migration ledger and secrets scope apart
   * from another graph's in the same process and database: the schema name,
   * or `''` for the default schema (the single-tenant ids).
   */
  tenantKey: string;
  /** The scope this graph's vault is registered under with the UTCP variable loader. */
  secretsScope: string;
  /**
   * Where an account's tool results too large to answer are saved: its own
   * folder of the default branch workspace's `tmp/`. An agent's
   * `call_tool_chain` takes `parkedResults(<the account it runs as>)`.
   */
  parkedResults: ParkedResults;
  /** The bytes an agent uploaded, held until `apply_file_upload` lands them or their token expires. */
  agentUploadStore: AgentUploadStore;
  /** The bytes `request_file_download` captured, held until their one-time link is fetched or expires. */
  agentDownloadStore: IAgentDownloadStore;
  /** Runs a caller's `grep` pattern in ripgrep under a budget; its running searches end when the graph stops. */
  patternMatcher: IPatternMatcher;
  /**
   * Every user a download fetch identifies itself as, by its bearer and its
   * session cookie — none when it carries none that verifies — so the
   * download route can refuse a link presented by someone it was not issued to.
   */
  agentDownloadFetcher: (req: Request) => Promise<string[]>;
  /** Runs every document extraction off the request thread under a budget; its workers end when the graph stops. */
  documentExtractor: IDocumentExtractor;
  docExtractService: DocExtractService;
  accessControl: AccessControlService;
  creatorAccess: CreatorAccessService;
  /** Read-before-write, for the surfaces that ask ahead of the lock (see `access-model/change-gate.ts`). */
  changeGate: ChangeReadGate;
  routineWritePolicy: RoutineWritePolicyService;
  skillService: SkillService;
  pendingSkillsService: PendingSkillsService;
  toolManualService: ToolManualService;
  pendingToolsService: PendingToolsService;
  /**
   * Reads the admin's own description of the deployment: the one reader
   * behind every MCP session's instructions and `GET /api/agent/instructions`.
   * See modules/agent-instructions.
   */
  readAgentPreamble: AgentPreambleReader;
  /** The description itself, for the admin's editor. */
  agentDescription: AgentDescription;
  /**
   * Composes the platform's agent guide for the layout in effect, through
   * the distribution's hook when it passed one: what `get_agent_guide`
   * answers. See modules/agent-guide.
   */
  agentGuide: AgentGuideReader;
  /** The same guide as its sections, each with its title — what `get_agent_guide` lists and serves one of. */
  agentGuideSections: AgentGuideSectionsReader;
  mcpServerEditService: McpServerEditService;
  /** Deleting one tool — the owner's verb (see ToolDeleteService). */
  toolDeleteService: ToolDeleteService;
  pluginIndexService: PluginIndexService;
  pluginProvisionService: PluginProvisionService;
  /**
   * "What does your team do?" — the starter pack a new knowledge base's admin
   * may fill it from, and the record of what was chosen. See modules/onboarding.
   */
  starterPackService: StarterPackService;
  /** The access rules: rows that say who may do what on which node, and the record of every change. */
  accessRules: IAccessRules;
  /** Grant, revoke and restrict: the write side of the Share dialog and of every module that changes a rule. */
  accessMutation: AccessMutationService;
  /** Requests for access (the Manage access dialog's, a skill's, a plugin's): rows, answered by whoever may change the rules. */
  accessRequests: AccessRequestsService;
  /** Which plugins hold which skills (inline or linked) — see `PluginLinkIndex`. */
  pluginLinkIndex: PluginLinkIndex;
  /**
   * Bots: identities of their own (`modules/bots`) — the choices offered at
   * consent and key mint, whom a connection made as a bot acts as on every
   * call, and the rows the distribution's bots are kept in.
   */
  botService: BotService;
  /** Link / unlink / repair shared skills into plugins. */
  pluginLinksService: PluginLinksService;
  pluginRenameService: PluginRenameService;
  /** Source layout → distribution layout, for one audience. */
  marketplaceCompiler: MarketplaceCompilerService;
  /** The bare repository the per-user marketplace git endpoint serves from. */
  marketplaceRepo: MarketplaceRepoService;
  /** The GitHub Enterprise facade products such as claude.ai add the marketplace through. */
  githubFacade: GitHubFacade;
  githubFacadeCredentials: GitHubFacadeCredentialsService;
  authService: AuthService;
  /**
   * The seam for "an account was invited": a deployment registers here how
   * the person is told (the cloud's mail, say), and the invite's answer says
   * whether somebody did. Core registers nothing.
   */
  accountHooks: IAccountHooks;
  authMiddleware: ReturnType<typeof createAuthMiddleware>;
  accountErasureService: AccountErasureService;
  gitService: GitService;
  pullRequestService: PullRequestService;
  diffService: DiffService;
  changeRequestReviewService: ChangeRequestReviewService;
  fileLockService: FileLockService;
  versionControlService: VersionControlService;
  /**
   * The seam for "a change request was opened": a deployment registers here
   * how the reviewers are told (the cloud's mail, say), and the open's answer
   * says whether somebody did. Core registers nothing.
   */
  changeRequestHooks: IChangeRequestHooks;
  /** The pull requests that mirror change requests on a repository's git host, and the link the interface shows for one. */
  changeRequestMirror: ChangeRequestMirror;
  /** Remote sync (`POST /api/sync`): a git host or pipeline makes the clones catch up. */
  kbSyncService: KbSyncService;
  /** The spaces of the deployment: what every request reads, what makes and changes them, and what keeps them current. */
  spaces: {
    directory: SpaceDirectory;
    /** Where each path of the released catalogues (skills, tools, plugins) is kept and judged. */
    released: ReleasedPlaces;
    service: SpacesService;
    sync: SpaceSync;
    /** What becomes of a removed space, and the one way a repository leaves this deployment. */
    bin: SpaceBin;
    projection: NodeProjection;
    /** The files of every space's default branch, as nodes: what an id is looked up in. */
    nodes: INodeStore;
    /** The files of the spaces kept in the database only: personal spaces. */
    files: SpaceFiles;
    /** What those files were before each change. */
    versions: INodeVersionStore;
    /** Whether this person holds the "Create Spaces" capability. */
    mayManage(userEmail: string): Promise<boolean>;
    /** Whether this person is shown the space in a list. */
    maySee(userEmail: string, space: SpaceSummary): Promise<boolean>;
    /** Make the first spaces and read the directory. Run once the startup phase has ended. */
    start(): Promise<void>;
    /** No further read of the repositories into the nodes; the one in flight is waited for. */
    stop(): Promise<void>;
  };
  eventBus: VersionControlEventBus;
  fileChangeNotifier: FileChangeNotifier;
  recoveryBot: AuthUser;
  /** The one change queue: what was written and is not in git yet. */
  changeQueue: DbChangeQueue;
  adminAccess: AdminAccessService;
  /**
   * The deployment's roles and groups: reading them, and changing them in
   * one checked step (`edit`). What an overlay uses to change a role or a
   * group itself (a start-up step that renames a role, say).
   */
  rolesGroups: IRolesGroups;
  /** The kinds of node addressed `Nodes/<Kind>/<id>`, which the file tools read and write. */
  nodeKinds: AddressableKinds;
  /** Making and changing manual groups, and the switch to directory groups. */
  groupsAdminService: GroupsAdminService;
  /** Removes a deleted account's address from roles, groups and access rules. */
  userAccessRemovalService: UserAccessRemovalService;
  /**
   * Build the debounced writer that saves a directory's groups as the
   * deployment's synced groups, for a directory source an OVERLAY provides
   * (e.g. a SCIM mirror fed by the IdP's provisioning engine — core ships no
   * directory integration of its own). Ensures the directory-sync bot user;
   * the overlay only implements {@link SyncedGroupsSource} and calls
   * `notifyMutation()` after each directory change.
   */
  createSyncedGroupsMaterializer: (
    source: SyncedGroupsSource,
    opts?: { debounceMs?: number; log?: (message: string) => void },
  ) => Promise<SyncedGroupsWriter>;
  /** Newest-release lookup behind `GET /api/update-check` (admin-only). */
  updateCheckService: UpdateCheckService;
  /** Deployment settings, env-first — the KB remote resolves through these. */
  settings: DeploymentSettingsService;
  /**
   * The knowledge base as this composition names it: the checkout folder,
   * the branch model and the layout — the one object every core service reads
   * those from (see `shared/kb-context.ts`). The setup-completing save applies
   * the branch model and the layout to it, so an overlay reads the answer in
   * effect here rather than from the shared package's live bindings.
   */
  kb: KbContext;
  /**
   * The knowledge-base directory name IN EFFECT — environment first, then the
   * stored setting, then the default. Published here because `config.kbDirName`
   * is only the environment's half of that answer: reading it directly gives
   * the empty string on any deployment configured through the setup screen, and
   * every path built from it would be wrong. The same value as `kb.kbDirName`.
   */
  kbDirName: string;
  secretsVaultService: DbSecretsVaultService;
  connectionProbeService: ConnectionProbeService;
  externalApiKeyService: ExternalApiKeyService;
  internalTokenService: InternalTokenService;
  /**
   * The embed surface: the token-minted page a chat host frames, and the
   * account links that let an outside identity reach it. Exposed so an
   * overlay can mint for its own consumers and register a node-id resolver.
   */
  embedService: EmbedService;
  /** The MCP Apps this deployment serves — the `open_page` view and its sandbox metadata. */
  mcpAppService: IMcpAppService;
  /**
   * Reads one caller's catalog revision. The route `GET /agent/catalog-revision`
   * answers with it and the MCP endpoint calls it directly, so the two cannot
   * answer differently (`core/catalog-revision.ts`).
   */
  readCatalogRevision: CatalogRevisionReader;
  /**
   * Reads one caller's manual list. The route `GET /agent/all-tools` answers
   * with it and the MCP endpoint calls it directly when it builds a caller's
   * tool surface, so the two cannot answer differently.
   */
  readManualList: ManualListReader;
  /**
   * Reads one caller's platform manual and one inline `.tool`'s manual: the
   * routes `GET /agent/utcp` and `GET /tools/:slug/manual` answer with these,
   * and the MCP endpoint calls them directly, so the two cannot answer
   * differently.
   */
  readExternalManual: ReturnType<typeof createExternalManualReader>;
  readInlineManual: ReturnType<typeof createInlineManualReader>;
  /**
   * Reads one caller's internal manual: the route `GET /agent/internal/utcp`
   * answers with it, and {@link readInternalManualForBearer} reads through it.
   */
  readInternalManual: ReturnType<typeof createInternalManualReader>;
  /**
   * The internal manual for a bearer, read in process, for a deployment that
   * builds an agent's client in this process: what `GET /agent/internal/utcp`
   * answers for that bearer, without a request to itself. The bearer is
   * resolved as the route's auth resolves it, when the read is made, and one
   * the route refuses is refused by throwing a `BearerRefusedError` with the
   * route's status and words. An outage behind that check, where the route
   * answers 500, is thrown the same way, with the route's 500 and words and
   * the failure as its `cause`: it is no verdict on the bearer, which stays
   * good for another try. The answer is the caller's own copy, held to the
   * in-process read limit (`shared/loop-time-limit.ts`); a read that passes
   * it throws a `LoopTimeLimitError`.
   */
  readInternalManualForBearer: (bearer: string) => Promise<Awaited<ReturnType<ReturnType<typeof createInternalManualReader>>>>;
  /**
   * The external manual for a bearer, read in process: what
   * `GET /agent/utcp` answers for that bearer, refused, copied and limited
   * as {@link readInternalManualForBearer} is, an outage included.
   */
  readExternalManualForBearer: (bearer: string) => Promise<Awaited<ReturnType<ReturnType<typeof createExternalManualReader>>>>;
  /**
   * Hands a manual read in process to a tool client through the
   * `direct-call` protocol: the one the hosted MCP endpoint uses. Register a
   * `direct-call` template naming its `callableName` inside `carry`.
   */
  manualInHand: ManualInHand;
  mcpService: McpService;
  mcpAuthMiddleware: ReturnType<typeof createMcpAuthMiddleware>;
  mcpOAuthProvider: BevelOAuthProvider;
  /** The clients that sign in with a secret, as the Deployment page lists and changes them. */
  appRegistrationsService: IAppRegistrationsService;
  /**
   * RFC 9728 protected-resource-metadata URL carried on MCP 401 challenges.
   * Published so the route layer's own challenges (the local-token exchange)
   * advertise the same pointer the auth middleware does.
   */
  mcpResourceMetadataUrl: string;
  /** The Audit log: what every connected agent and key called, and the revoke of an agent's grant. */
  agentAuditService: AgentAuditService;
  toolRegistry: ToolRegistry;
  /** Each platform tool's and meta-tool's read-only hint, and an admin's overrides of them. */
  readOnlyHints: IToolReadOnlyHints;
  toolAuthMiddleware: ReturnType<typeof createToolAuthMiddleware>;
  manualAuthMiddleware: ReturnType<typeof createManualAuthMiddleware>;
  toolHandlerFactory: ReturnType<typeof createToolHandlerFactory>;
  /**
   * Calls a hosted discovery read as a function, with the context and the
   * connection scope its route runs with. The hosted MCP endpoint reads the
   * skills behind its prompts through it.
   */
  inProcessTool: ReturnType<typeof createInProcessToolCaller>;
  /**
   * Resolves a bearer to its caller with the verifier the tool routes' auth
   * runs, or throws the refusal. For a read this process makes as a function
   * where it used to send the bearer to a route.
   */
  resolveToolCaller: ReturnType<typeof createCallerResolver>;
  /** Whether the deployment may be changed right now — `ports.writeAccess`, or always. */
  writeAccess: IWriteAccess;
  // ── Server-time seams (enterprise overwrites after construction) ────────
  /** `start_session` backing — core default {@link UuidSessionSink}. */
  sessionSink: ISessionSink;
  /**
   * The managed sign-in port (see `CorePorts.managedSignIns`), or null when
   * the distribution registers none. Mutable for the same reason the session
   * sink is: the overlay builds it after core, from services core returned.
   */
  managedSignIns: ManagedSignInPort | null;
  /** Connection-key LLM metering view — core default unmetered. */
  usageMeter: ILlmUsageMeter;
  /** SSO plugins the auth router mounts — same array instance as the port. */
  authProviders: AuthProviderPlugin[];
}

export async function createCoreServices(
  config: TenantConfig,
  ports: CorePorts = {},
): Promise<CoreServices> {
  // The state services hold a database connection of their own from the
  // moment they start. A graph that fails to build after that point would
  // leave it open with nothing to close it, so it is closed here.
  const made: { state?: WorkerState } = {};
  try {
    return await buildCoreServices(config, ports, made);
  } catch (err) {
    await made.state?.stop().catch(() => undefined);
    throw err;
  }
}

async function buildCoreServices(
  config: TenantConfig,
  ports: CorePorts,
  made: { state?: WorkerState },
): Promise<CoreServices> {
  // Fail fast on a runtime whose git is too old for `--no-write-fetch-head`
  // (see `git-version.ts`): every clone, fetch and refresh below depends on it,
  // so an unsupported binary is better surfaced here than at the first merge.
  await assertGitVersion();
  // The same for ripgrep, which the grep tool searches with and has no
  // fallback for (see `ripgrep-version.ts`).
  await assertRipgrep();
  // What tells this knowledge base's locks, migration ledger and secrets
  // loader apart from another's in the same process and database. Empty for
  // the default schema, so a single-tenant deployment keeps the lock ids and
  // the ledger it always had.
  const tenantKey = config.dbSchema === DEFAULT_DB_SCHEMA ? '' : config.dbSchema;
  // The handle holds this knowledge base's key for its personal-data columns:
  // the same `SECRETS_ENC_KEY` that seals its stored credentials — its own
  // derived one, for a tenant — so everything in the schema opens with one
  // key and nothing in it opens with another tenant's.
  // What one server-worker may take of what the workers share (database
  // connections, extraction threads): see `workerSizingFromEnv`.
  const sizing = workerSizingFromEnv();
  // With several server-workers the state they share has a handle of its own
  // (bounded: see `worker-state.ts`). Its connections come OUT of the worker's
  // allowance, a quarter of it and at least one, so a worker opens no more
  // connections than it did: what `DB_POOL_MAX` promises the database is the
  // sum of the two.
  const statePoolMax = (config.stateBackend ?? 'memory') === 'postgres' ? Math.max(1, Math.round(sizing.dbPoolMax / 4)) : 0;
  const db = getDb(config.databaseUrl, {
    schema: config.dbSchema,
    piiKey: config.secretsEncKey,
    max: Math.max(1, sizing.dbPoolMax - statePoolMax),
  });
  // A schema of its own is created on first use, so a tenant's first
  // activation needs nothing done by hand; `public` always exists. Then the
  // server is asked whether the connections really search that schema: a
  // pooler that dropped the startup parameter would otherwise land every
  // tenant's tables in `public`, silently — see `assertSearchPath`.
  if (tenantKey) {
    await db.execute(sql.raw(`create schema if not exists "${config.dbSchema}"`));
    await assertSearchPath(db, config.dbSchema);
  }
  // Migrations must run BEFORE any service that reads or writes a managed
  // table: on a fresh DB, deferring them to after createServices would 42P01 the boot.
  //
  // DIVERGENCE vs bevel-platform's copy of this file (Phase C reconciliation):
  // upstream still calls the legacy single-folder `runMigrations(db)`; this
  // package runs its own squashed idempotent CORE history from the packaged
  // `migrations/` folder, tracked in `__drizzle_migrations_core`. An
  // enterprise overlay runs its own history AFTER this (see migrate.ts).
  // `runCoreMigrations` also seals any pre-encryption plaintext PII rows and
  // swaps the unique constraints onto the blind-index columns (see
  // migrate.ts), under the same lock, before any service reads or writes a
  // PII column.
  await runCoreMigrations(db, coreMigrationsDir());

  // What this server-worker keeps beyond one request, behind the state
  // contracts (`contracts/state`): made here, before any service, because
  // every service that keeps something is handed its part of it. THE place
  // an implementation is chosen (see `worker-state.ts`): inside this process
  // for a deployment of one server-worker, on Postgres for several.
  const state = createWorkerState({
    backend: config.stateBackend ?? 'memory',
    // The state services open a handle of their own on the same database,
    // with a time limit on every statement and a few connections (see
    // `worker-state.ts`), and close it when they stop.
    database: { url: config.databaseUrl, schema: config.dbSchema, piiKey: config.secretsEncKey, max: statePoolMax },
    tenantKey,
    workerSlot: config.workerSlot,
  });
  made.state = state;
  await state.start();

  // Deployment settings come next, before ANY service is built: the KB remote
  // is resolved through them, and a fresh install has none of it in the
  // environment. `load()` is env-first, so an existing deployment sees exactly
  // what it saw before — a stored row only answers where a variable is silent.
  const settings = new DeploymentSettingsService(db, config.secretsEncKey, undefined, {
    env: config.settingsEnv,
    // A save through one server-worker makes the others read the rows again,
    // through the state services' handle, whose statements have a time limit.
    signal: state.signal,
    ...(state.db ? { readThrough: state.db } : {}),
  });
  await settings.load();

  // The layout variables that were retired this release, folded into their
  // saved settings before anything reads the layout — so the boot that imports
  // them also RUNS on the imported names rather than on the defaults.
  await settings.importLegacyLayoutEnv();

  // `kbDirName` is read ONCE and threaded into a dozen services as a plain
  // string, which is why changing it needs a restart (the setting says so).
  // The remote URL and username are read per-operation instead, so an admin
  // finishing setup can clone immediately without bouncing the process.
  const kbDirName = settings.resolve('kbDirName') || 'knowledge-base';
  // A checkout folder named like one of the repository's own roots would make
  // every path under that root read as the checkout itself, and the root
  // unnameable. Both are operator settings, so the collision is refused here,
  // by name, before any service captures either.
  assertKbDirNameFree(kbDirName, settings.resolveKbLayout());
  /**
   * The knowledge base's context — the checkout folder, the branch model and
   * the layout — built before any service, and handed to each one that reads
   * a name from it (see `shared/kb-context.ts`). The default branch is the
   * first repository's row's; the layout comes through the settings store
   * (environment first, as always) and always resolves, since every name
   * has a default: an invalid value is a real misconfiguration and stops
   * the boot.
   */
  // A token is kept sealed in a repository's row, and opened with the deployment's key.
  const repositoryTokens = new TokenCrypto(config.secretsEncKey);
  const githubApp = new GitHubAppConnection({
    read: (key) => settings.resolve(key),
    sourceOf: (key) => settings.sourceOf(key),
  });
  // A token in hand may be for an installation another server-worker has
  // just replaced in the settings: let go of it when they are read again.
  settings.onReloaded(() => githubApp.forget());
  /**
   * The repository the deployment was set up with has a row like any other
   * (D127). A new deployment keeps one itself, on `main`, and nobody is asked
   * where it lives (D114). A deployment from before repositories had rows
   * was given one through its settings and environment: those are read here
   * ONCE, into the row, and the row is the truth from then on (decided
   * 2026-12-14). What they still say afterwards is ignored: stored values
   * are cleared, and a variable the environment still sets is named in the
   * log, so its operator can take it away.
   */
  const formerRepository = firstRepositoryFactsFrom({
    read: (key) => settings.resolve(key),
    fallback: { username: config.gitUsername, token: config.gitToken },
    githubAppUrl: (read) => githubApp.url(read),
    seal: (token) => repositoryTokens.encrypt(token),
  });
  // A NEW deployment has no repository: it has no space, and its first space
  // brings its own (D113, D114). Only a deployment from before spaces has
  // one that no space made: it has its row already, or its settings name a
  // repository on a host, or the folder Hexis kept its repository in is there.
  // Where the first repository lives when Hexis keeps it: the folder it has
  // always had, under the backups root. (The others it keeps are under
  // `managed-repositories/<key>/`.)
  const managedRepository = new ManagedRepository(path.join(config.backupsRoot, 'managed-repository'));
  const repositoryRows = new DbRepositoryStore(db);
  const fromBeforeSpaces =
    (await repositoryRows.byKey(PRIMARY_REPOSITORY_KEY)) !== null ||
    formerRepository.facts.source === 'external' ||
    (await managedRepository.exists());
  const firstRepository = fromBeforeSpaces ? await repositoryRows.ensureFirst(formerRepository.facts) : null;
  if (firstRepository && formerRepository.ignored) {
    logger('setup').warn(`${formerRepository.ignored}; the deployment keeps its own repository. A repository on a host is added as a space that mirrors it.`);
  }
  {
    // Only once the row can be relied on: one Hexis keeps, one the GitHub connection reaches, or one with its token in the row.
    const settled =
      firstRepository === null ||
      firstRepository.source === 'managed' ||
      firstRepository.credentialSealed !== null ||
      !formerRepository.facts.credentialSealed;
    const stillSet: string[] = [];
    for (const key of FORMER_REPOSITORY_SETTINGS) {
      const from = settings.sourceOf(key);
      if (from === 'stored' && settled) await settings.clear(key);
      else if (from === 'env') stillSet.push(key);
    }
    if (config.gitToken && !stillSet.includes('gitToken')) stillSet.push('gitToken');
    if (stillSet.length > 0) {
      logger('setup').warn(
        `The environment still sets what used to name the deployment's repository (${stillSet.join(', ')}). ` +
          'It is no longer read: the repository is kept in the database, and changed in its space\'s settings. Remove these variables.',
      );
    }
  }
  const kb = new KbContext(
    kbDirName,
    // The default branch of the repository a deployment had before spaces is
    // its row's. A deployment with no such repository has none here: every
    // repository it has belongs to a space, and says its own.
    KbContext.branchModelOrUnconfigured(KbContext.modelOf(firstRepository?.defaultBranch ?? '')),
    settings.resolveKbLayout(),
  );
  // The shared package's process-wide live bindings, set from `kb` for an
  // overlay that still reads them. Both are fixed for the life of the
  // process: the first repository's default branch is its row's, and the
  // folder names take a restart. Nothing in this package reads them; a host
  // serving several knowledge bases turns this off.
  if (ports.mirrorSharedBindings !== false) {
    // Git names, not branch references. A deployment with no repository from
    // before spaces has no such branch to bind.
    if (kb.branchModel.defaultBranch) {
      configureBranchModel({
        defaultBranch: kb.branchModel.defaultBranch,
        protectedBranches: [...kb.branchModel.protectedBranches],
      });
    }
    configureKbLayout(kb.layout);
  }
  // The disk: one walk, one probe, for every reader below.
  const disk = new NodeFs();
  // How git is run, for every module that runs it: one environment, one buffer
  // ceiling, one error shape, and — the reason it exists — one deadline, so a
  // git that never returns cannot hold a workspace (and with it the commit
  // queue) open indefinitely. See `shared/git.contract.ts`.
  //
  // The repositories the deployment has BESIDE its first (see
  // `modules/repositories`): read once here, before anything asks, and again
  // whenever a server-worker says the table changed. Each one's address and
  // credential come from its row.
  /** Where the repository Hexis keeps for a space lives: under the backups root, like the first one it keeps. */
  const managedSpaceRepositoriesRoot = path.join(config.backupsRoot, 'managed-repositories');
  const managedSpaceRepositoryDir = (key: string) => path.join(managedSpaceRepositoriesRoot, key, 'knowledge-base.git');
  /**
   * Whether the deployment's GitHub connection reaches the repository at
   * this address: it is connected, the address is a GitHub repository, and
   * that repository is one the connection is permitted.
   */
  const githubReaches = (url: string): boolean => {
    const name = githubRepositoryNameOf(url);
    return name !== null && githubApp.credentials() !== null && githubApp.installationId() !== '' && githubApp.permits(name);
  };
  const repositoryRegistry = new RepositoryRegistry({
    store: new DbRepositoryStore(db),
    kb,
    // The first one Hexis keeps is where it has always been; the others each have a folder of their own.
    managedUrl: (key) => (key === PRIMARY_REPOSITORY_KEY ? managedRepository.path : managedSpaceRepositoryDir(key)),
    unseal: (sealed) => repositoryTokens.decrypt(sealed),
    // A mirror picked from the connected organisation has no token of its
    // own: git is given the connection's, renewed before each call.
    connectedCredentials: (url) =>
      githubReaches(url)
        ? { username: () => 'x-access-token', token: () => githubApp.token(), prepare: (opts) => githubApp.prepare(opts) }
        : null,
    signal: state.signal,
  });
  await repositoryRegistry.load();
  // The runner reads from the folder a command runs in which repository it
  // is for, and gives it that repository's credential (`repository-dirs.ts`).
  const gitRunner = new NodeGitRunner(config.gitTimeoutMs, repositoryRegistry.credentialsOf(PRIMARY_REPOSITORY_KEY), {
    keyOfDir: repositoryKeyOfDir,
    credentialsOf: (key) => repositoryRegistry.credentialsOf(key),
    // So a message is scrubbed of every repository's token, whichever one git echoed.
    keys: () => repositoryRegistry.otherKeys(),
  });
  // A deployment that keeps its own first repository has it before anything
  // asks for it: the startup phase's first question would otherwise be asked
  // of a folder that is not there. Left to that phase to report if it cannot
  // be made: its failures are classified and shown, where a throw here would
  // take the boot down.
  if (firstRepository?.source === 'managed') {
    await managedRepository
      .ensure(gitRunner, firstRepository.defaultBranch || MANAGED_DEFAULT_BRANCH)
      .catch((err: unknown) => logger('setup').error('the repository the deployment keeps could not be created:', { err }));
  }
  // One reached through the GitHub connection has a token in hand before
  // anything reads it: a working copy's credential helper is stamped
  // according to whether there is a token, by code that cannot wait for one.
  // A failure is the startup phase's to report, for the same reason as above.
  if (firstRepository?.source === 'external' && firstRepository.credentialSealed === null && githubReaches(firstRepository.url ?? '')) {
    await githubApp.prepare().catch(() => undefined);
  }
  /** The address git reaches the first repository at: its row's, or the folder Hexis keeps it in. */
  const firstRepositoryUrl = (): string => repositoryRegistry.urlOf(PRIMARY_REPOSITORY_KEY);
  /**
   * Where a working copy of a replaced repository is kept, for BOTH the places
   * that find one: the KB startup phase sweeping the workspaces root, and the
   * workspace service refusing to adopt one on a branch open. One variable,
   * passed to both, because they move the same clones for the same reason and
   * an admin looking for their work must have one folder to look in — the two
   * drifted apart once already, and the copy the workspace service set aside
   * landed in the image's own filesystem and was gone at the next recreate.
   *
   * Under the backups root: a persistent volume of its own, and one nothing
   * sweeps (see the runner's `reconcileClonesWithConfiguredRepository`).
   */
  // Shared mutex so git and diff operations on the same workspace serialize
  // against each other — a backup-reseed races a concurrent commit otherwise.
  // Keyed by the CANONICAL workspace id: a route's Express-decoded `:id` and
  // a tool's encoded one reserve the same clone (see `WorkspaceIdMutex`).
  //
  // Whoever is granted a checkout's lock first removes the `index.lock` a git
  // process that died mid-write left there (a stop, a crash, a deadline's
  // SIGKILL), or every later write to that branch would fail until a person
  // deleted it. Removed only while no git command the runner started is
  // running in that checkout, in this process or any other: see the
  // checkout's flock in `kb-fs/git-dir.ts`.
  const workspaceMutex = new WorkspaceIdMutex(
    state.locks,
    leftoverIndexLockRemover({
      checkoutOf: checkoutUnderRoot(config.workspacesRoot, kbDirName),
      log: logger('checkout-lock'),
    }),
  );
  /**
   * The knowledge base's ONE repository: every branch workspace is a worktree
   * of it (see `kb-repository.ts`). One instance, handed to the workspace
   * service, the startup phase and (through the workspace service) the git
   * layer, so one fetch serves every workspace and the writes to its one
   * config file are serialized in one place. Git operations in the worktrees
   * are not serialized against each other beyond the workspace mutex: git's
   * own locks cover a repository shared by worktrees.
   *
   * Under the backups root, like the set-aside copies: a persistent volume in
   * every shipped compose file, so no new mount is needed, and outside the
   * workspaces root, where the orphan sweep never sees it. The folder name
   * starts with a dot, which no branch — and so no backup ledger's workspace
   * id — can. On hexis-cloud every tenant has its own backups root: one
   * repository per tenant.
   */
  const kbRepository: IKbRepository = new KbRepository({
    dir: repositoryDirFor(config.workspacesRoot, kbDirName, config.backupsRoot),
    kbRepoUrl: firstRepositoryUrl,
    gitRunner,
    locks: state.locks,
    shared: state.shared,
    signal: state.signal,
  });
  /**
   * Every repository of the deployment: the first one above, and one object
   * per repository the registry lists beside it, made when a branch of it is
   * first asked for. Each lives in a folder of its own beside the first
   * (`repositoryDirOf`), fetches from its own address, and has its own
   * administrator and its own fetch. Whatever acts for a branch asks this
   * for that branch's repository.
   */
  const kbRepositories = new KbRepositories(kbRepository, {
    otherKeys: () => repositoryRegistry.otherKeys(),
    hasPrimary: () => firstRepository !== null,
    make: (key) => {
      const repository = new KbRepository({
        key,
        dir: repositoryDirOf(kbRepository.dir, key),
        kbRepoUrl: () => repositoryRegistry.urlOf(key),
        gitRunner,
        locks: state.locks,
        shared: state.shared,
        signal: state.signal,
      });
      // As for the first repository, further down: what no branch names yet
      // is kept through its collections. Reaches FORWARD to both services;
      // a collection runs long after this function has returned them.
      repository.keepThroughCollection(async () => [...(await draftSaves.contentIds(key)), ...(await draftReview.contentIds(key))]);
      // With the draft mirror on, its fetches leave alone the drafts that are
      // ahead of the remote in it, as the first repository's do. The mirror
      // is made further down, and asked for when a fetch runs.
      if (draftsAreMirrored) {
        repository.fetchBesideMirror({
          exclusions: async () => (await mirrorOfRepository?.(repository).exclusions()) ?? [],
          fetched: async () => void (await mirrorOfRepository?.(repository).heal()),
        });
      }
      return repository;
    },
  });
  /** Whether drafts with no checkout are moved in the repository first and pushed after (`KB_DRAFT_MIRROR_INTERVAL_MS`). */
  const draftsAreMirrored = mirrorIntervalMs(process.env.KB_DRAFT_MIRROR_INTERVAL_MS) !== null;
  /** The draft mirror of a repository, once the mirrors are made (below, where what they tell exists). */
  let mirrorOfRepository: ((repository: IKbRepository) => DraftMirror) | null = null;
  const replacedWorkingCopiesRoot = path.join(config.backupsRoot, 'replaced-working-copies');
  /**
   * What must leave with a working copy that is set aside, whoever sets it
   * aside: the startup phase, or the workspace service on a branch open.
   *
   * Its queue: whatever still waits to be committed into that copy was
   * written against the repository that was left, and the path it names is
   * about to hold a fresh clone of another one. Held for a person, on every
   * branch, never written and never deleted.
   *
   * And the locks on its branch: each is a claim on a file of the copy that
   * is going. Left standing, a holder still connected keeps one alive with
   * heartbeats, and the same path in the new repository refuses everybody
   * else. Dropped without enqueueing anything, as when change requests are
   * closed as "repository replaced".
   *
   * Throws when either cannot be done, and the caller then leaves the copy
   * where it is. Reaches FORWARD to both services, like `gitService` below:
   * it is only ever called long after this function has returned them.
   */
  const releaseWorkOnSetAsideCopy = async (workspaceId: string): Promise<void> => {
    await fileLockService.releaseAllOnBranch(branchForWorkspaceId(workspaceId));
  };
  const workspaceService = new WorkspaceService(
    config.workspacesRoot,
    firstRepositoryUrl,
    kb,
    disk,
    gitRunner,
    replacedWorkingCopiesRoot,
    // A branch opened onto a clone of another repository sets it aside on
    // the spot, with nobody having stopped the commit worker for it. So it
    // is held here, for the one move, and the copy's work leaves first and
    // is looked for again once the copy has gone: a release that queued its
    // bytes in between was writing to the copy that left.
    //
    // Only the first look may refuse the branch: the copy has not moved yet.
    // The second runs after the move, so its failure is tried once more and
    // then logged, as the startup phase logs the same step. Refusing then
    // would report a move that did happen as one that did not.
    (workspaceId, move) =>
      whileCommitsHeld(async () => {
        await releaseWorkOnSetAsideCopy(workspaceId);
        await move();
        await releaseWorkOnSetAsideCopy(workspaceId)
          .catch(() => releaseWorkOnSetAsideCopy(workspaceId))
          .catch((err: unknown) => {
            logger('workspace').error(
              `the working copy "${workspaceId}" was set aside, but what was queued or locked on it meanwhile ` +
                'could not be looked for again:',
              { err },
            );
          });
      }),
    kbRepositories,
    // What it keeps beyond a request, shared with the other server-workers.
    { locks: state.locks, signal: state.signal },
    // Staged files: on the backups volume, which outlives a redeploy.
    path.join(config.backupsRoot, 'staged-files'),
  );
  // A draft has no working copy: it is read from the repository, and a write to it is a save.
  // What it reads through: the one repository's objects, bounded in what they remember.
  // A draft's saves not in a commit yet, read over its commit by every read of a branch with no checkout.
  // Kept in the one change queue (D35): a draft's entries. A default branch's entries are the runner's.
  const draftSaves = new DraftSavesService(db, (workspaceId) => !kb.isDefaultBranch(branchForWorkspaceId(workspaceId)));
  // Each is over ONE repository's folder: a branch is read and written
  // through its own repository's, made when first asked for.
  const draftStoreOf = perRepository(kbRepositories, (repository) => new GitDraftStore(gitRunner, repository.dir));
  const storeObjectsOf = perRepository(
    kbRepositories,
    (repository) => new GitStoreObjects(gitRunner, repository.dir, { trees: 20_000, blobBytes: 64 * 1024 * 1024 }),
  );
  workspaceService.readCheckoutlessFromStore(disk, storeObjectsOf, draftSaves);
  // The review of a draft with no checkout: a row per file an agent changed, holding what it was before.
  // What a file was is kept in, and read from, the objects of the draft's own repository.
  const draftReview = new DraftReviewLedger(db, {
    put: (bytes, workspaceId) => draftStoreOf(branchForWorkspaceId(workspaceId)).putContent(bytes),
    get: (id, workspaceId) => storeObjectsOf(branchForWorkspaceId(workspaceId)).blob(id),
  });
  // Roles and groups: who holds which role and who is in which group, for the
  // whole deployment. Nodes in the database, read once per server-worker and
  // dropped on every worker when one changes (the signal). The access model
  // reads them for every repository and branch.
  const nodeStore = new DbNodeStore(db);
  const storedVersions = new DbNodeVersionStore(db);
  // Versions and deleted nodes are kept for a year by default (D95). The
  // sweep is asked for when a version is saved, and never awaited by it.
  const nodeRetention = new NodeRetention({
    versions: storedVersions,
    nodes: nodeStore,
    days: () => versionRetentionDaysFrom(settings.resolve('versionRetentionDays')),
  });
  const nodeVersions: INodeVersionStore = {
    record: async (nodeId, snapshot, tx) => {
      await storedVersions.record(nodeId, snapshot, tx);
      void nodeRetention.maybeSweep();
    },
    list: (nodeId) => storedVersions.list(nodeId),
    get: (nodeId, version) => storedVersions.get(nodeId, version),
    pruneOlderThan: (date, tx) => storedVersions.pruneOlderThan(date, tx),
  };
  // The same save writes the index of them in `principals` and `principal_members`.
  const principalStore = new DbPrincipalStore(db);
  const rolesGroupsStore = new DbRolesGroupsStore(db, nodeStore, nodeVersions, principalStore);
  const rolesGroups = new RolesGroups(rolesGroupsStore, state.signal);
  // The access rules: rows that say who may do what on which node.
  const accessRules = new DbAccessRules(db, nodeStore, principalStore);
  const accessRequestStore = new DbAccessRequestStore(db);
  // The start-up phase of the first repository. Nothing in it shapes the
  // repository any more: a repository holds what its spaces hold. Core's one
  // step, then whatever the distribution appends.
  // The disk a step that visits a draft reads through: a draft has no
  // working copy and is read from the repository (see `startup-fs.ts`).
  const startupFs = new StartupFs(disk);
  const rolesImport = new RolesGroupsImportStep(disk, rolesGroups, [config.adminEmail]);
  // A new deployment has no repository, so no phase runs for it: it is given
  // its Admin role here, before anything can ask an access question.
  if (!firstRepository) {
    const given = await rolesImport.forNewDeployment();
    if (given.outcome === 'skipped') logger('setup').warn(given.reason);
  }
  const kbStartupSteps = [
    // (The note about anything sitting BESIDE a checkout is not a step: it is
    // read-only, needs no remote, and must be said even on a deployment whose
    // setup never finished — so `noteBesideCheckout` runs once from the server
    // builder, ahead of this gated phase.)
    //
    // Before anything can ask an access question: a deployment with no role
    // yet gets its roles and groups, from the files an older release kept
    // them in or, when it is new, the Admin role for `ADMIN_EMAIL`.
    rolesImport,
    // The one migration of a repository from before spaces: a deployment may
    // come here from any earlier release, and its plugins may still be in the
    // layout of that release. Brought forward once, before its first spaces
    // are made from its folders, and never again.
    ...[
      new GroupsToPluginsStep(startupFs, kb),
      new PluginManifestsStep(startupFs, kb),
      // After the manifests: a folder that only just got its manifest already carries its display name.
      new PluginDisplayNamesStep(startupFs, kb),
      new PersonalPluginsLayoutStep(startupFs, kb, async (userId) =>
        isUuid(userId) ? ((await authService.getUserById(userId))?.email ?? null) : null,
      ),
    ].map((step) => beforeFirstSpaces(step, () => settings.resolve('firstSpacesSeeded') === 'true')),
    ...(ports.kbStartupSteps ?? []),
  ];
  const kbStartupRunner = new KbStartupRunner({
    // One run at a time across the server-workers, and one answer for all of
    // them to "did the last run finish" (see `shared-startup-phase.ts`).
    state: { locks: state.locks, shared: state.shared, signal: state.signal },
    bootId: config.bootId,
    // Getters, not values: the remote and the branch model can arrive from the
    // setup screen after this object exists, and the setup-completion run is
    // the first thing that needs them.
    kbRepoUrl: firstRepositoryUrl,
    // The phase's own index writes take the lock the git layer takes for its
    // (see `workspaceMutex` above): one writer of a checkout's index at a time.
    checkouts: workspaceMutex,
    workspacesRoot: config.workspacesRoot,
    // The same folder the workspace service sets aside into — see
    // `replacedWorkingCopiesRoot` above for why the two must agree.
    setAsideRoot: replacedWorkingCopiesRoot,
    // The one repository every branch workspace is a worktree of — the same
    // instance the workspace service holds (see `kbRepository` above).
    repository: kbRepository,
    // Where a release before the one folder rule kept it: moved at the start of the phase.
    formerRepositoryDir: formerRepositoryDirFor(config.workspacesRoot, kbDirName, config.backupsRoot),
    // The repositories beside it are made, and their default branches given
    // a working copy, after the phase (see `prepareOtherRepositories`).
    repositories: kbRepositories,
    defaultBranchOfRepository: (key) => kb.defaultBranchOfRepository(key),
    startupFs,
    // What the drafts a run serves from the repository read it through: one per run.
    storeObjects: (repositoryDir) => new GitStoreObjects(gitRunner, repositoryDir),
    // A draft's working copy from an earlier release, folded into the
    // repository at the start, leaves the workspace service's cache.
    onDraftWorkingCopyRemoved: (workspaceId) => workspaceService.forgetClone(workspaceId),
    changesWaitFor: async (workspaceId) => (await new DbChangeQueue(db).pendingCount(workspaceId)) > 0,
    kbDirName,
    defaultBranch: () => kb.defaultBranchOfRepository(kbRepository.key),
    protectedBranches: () => [kb.defaultBranchOfRepository(kbRepository.key)].filter(Boolean),
    steps: kbStartupSteps,
    gitRunner,
    // The work on a working copy that is about to be set aside leaves first:
    // its queued commits and the locks on its branch (see
    // `releaseWorkOnSetAsideCopy`). A failure here stops the phase before
    // the copy moves: a replacement cloned over an untouched queue is how
    // those bytes would land in the wrong repository.
    beforeCloneSetAside: releaseWorkOnSetAsideCopy,
    // And once it is set aside it must leave the workspace service's cache:
    // on the SAVE that moves the deployment the process is already running,
    // and a cached path to a directory that is gone is how the next reader
    // gets an ENOENT instead of a fresh clone.
    //
    // Then the copy's work is looked for once more. A release that queued
    // its bytes between the first look and the move was writing to the copy
    // that has now gone; nothing can queue against it after this.
    onCloneDiscarded: async (workspaceId) => {
      workspaceService.forgetClone(workspaceId);
      await releaseWorkOnSetAsideCopy(workspaceId);
    },
    // And the replacement it cloned in its place: a fresh clone holds every
    // ref, so the git layer's per-workspace fetch record is told so. Without
    // it that record still holds the FAILED fetch of the repository that was
    // replaced, and a strict branch listing within its TTL refuses the new
    // clone's refs as unproven. Reaches FORWARD to `gitService`, which is
    // built further down: safe because the runner only ever calls this from
    // `runAll`, which the server builder invokes long after this function has
    // returned every service.
    onCloneCreated: (workspaceId) => gitService.noteWorkspaceFetched(workspaceId),
    // The phase moves checkouts without reporting what changed (a protected
    // branch reset to the remote, a step's commit on any branch, a clone set
    // aside), and it can run on a server that is already answering (a boot
    // that could not reach the remote asks again; a setup save runs it).
    // The nodes follow the default branches, and the access model follows
    // the nodes: nothing of access is read from a checkout.
    onCheckoutsTouched: () => undefined,
  });
  // A repository added while the server runs is made, and its default branch
  // given a working copy, when this worker reads the table again. Not waited
  // for: the request that added it answers first, and a failure is logged by
  // the runner and tried again at the next read.
  repositoryRegistry.onLoaded(() => {
    void kbStartupRunner.prepareOtherRepositories({ onlyNew: true });
  });
  // A tool result too large to answer is saved as a staged file of the
  // caller's own, read back
  // via `read_file`.
  const parkedResults = parkedResultsIn(workspaceService);
  // (What the chat, the SharePoint reader and tool calls stage lives seven
  // days past its last change; the sweep that removes it is a job the
  // workspace service declares, registered with the others at the end of
  // this function.)
  // Staged files were kept inside each branch's workspace directory: those
  // folders go, once. Not waited for: nothing reads them.
  void workspaceService.removeFormerTmpFolders().catch((err: unknown) => {
    logger('workspace').warn('the former tmp folders could not be removed:', { err });
  });
  // The upload route an agent lands files by, so their content never passes
  // through the model. Bytes live BESIDE the workspaces root (never inside
  // one) until the apply commits them or the token expires — checked here
  // rather than assumed, because a root configured inside a workspace would
  // put bytes no gate has judged where the file tools read.
  await assertUploadsRootOutsideWorkspaces(config.agentUploadsRoot, config.workspacesRoot);
  // Asked as an upload or a download is issued, so a request admitted just
  // before its account was erased leaves nothing behind (see
  // `agent-transfer-erasure.ts`). The auth service is built further down;
  // nothing is issued before the graph is complete.
  const accountExists = async (userId: string): Promise<boolean> => (await authService.getUserById(userId)) != null;
  const agentUploadStore = new AgentUploadStore({
    accountExists,
    shared: state.shared,
    locks: state.locks,
    root: config.agentUploadsRoot,
    publicBaseUrl: config.publicBackendUrl,
    tokenPrefix: config.uploadTokenPrefix,
    // Read at each upload: the object storage, and its limit, are built further down.
    maxBytes: () => maxFileBytes(),
  });
  // The way OUT: bytes `request_file_download` captured, held beside the
  // upload root — outside every workspace, for the same reason — until their
  // one-time link is fetched or expires.
  const agentDownloadsRoot = path.resolve(config.agentUploadsRoot, '..', 'agent-downloads');
  // An upload root that is itself named `agent-downloads` would make the two
  // stores one directory, each sweeping the other's files.
  if (agentDownloadsRoot === path.resolve(config.agentUploadsRoot)) {
    throw new Error(
      'AGENT_UPLOADS_ROOT must not be a directory named `agent-downloads`: that name, beside it, is the agent download root.',
    );
  }
  await assertUploadsRootOutsideWorkspaces(agentDownloadsRoot, config.workspacesRoot, {
    name: 'The agent download root (`agent-downloads`, beside AGENT_UPLOADS_ROOT)',
    why:
      'captured download bytes wait there for their one-time links, so a root inside a workspace would let the ' +
      'file tools read them. Point AGENT_UPLOADS_ROOT at a directory whose parent is outside WORKSPACES_ROOT.',
  });
  const patternMatcher = new RipgrepPatternMatcher();
  const agentDownloadStore = new AgentDownloadStore({
    accountExists,
    shared: state.shared,
    locks: state.locks,
    root: agentDownloadsRoot,
    publicBaseUrl: config.publicBackendUrl,
    // `<tenant>-down_`: recognisable by shape beside the upload token.
    tokenPrefix: config.uploadTokenPrefix.replace(/up_$/, 'down_'),
  });
  // The worker threads every office/PDF/email extraction runs in, under a
  // 10 s budget per file (see `WorkerDocumentExtractor`).
  const documentExtractor = new WorkerDocumentExtractor({ poolMax: sizing.extractionThreads });
  // The deployment owner counts as Admin whoever the Admin role names — the
  // SAME list `AdminAccessService` below is given, so the admin surfaces and
  // the write gate cannot disagree about who the owner is.
  // Which addresses are bots': decided with on every access check, kept
  // current by the bot service built below (once the distribution's
  // directory can be), so the two share this one book.
  const botAddresses = new BotAddressBook();
  // The spaces are read once the directory below is built; nothing asks before.
  const liveSpaces = (): readonly SpaceView[] => spaceDirectory.spaces();
  const accessControl = new AccessControlService({
    rules: accessRules,
    principals: rolesGroups,
    spaces: liveSpaces,
    deploymentOwners: [config.adminEmail],
    // So a change of the rules made through one server-worker reaches the others.
    signal: state.signal,
    bots: botAddresses,
  });
  // The write side: the Share dialog's grants, revokes and restrictions, and
  // every other module that changes a rule.
  const accessMutation = new AccessMutationService({ rules: accessRules, accessControl, spaces: liveSpaces, principals: rolesGroups });
  // Requests for access, of every kind: rows, answered by whoever may change the rules.
  const accessRequests = new AccessRequestsService({ store: accessRequestStore, rules: accessRules, accessControl, spaces: liveSpaces });
  /** Whether something is at a path of a workspace's repository, a draft's saves included. */
  const existsInWorkspace = async (workspaceId: string, repoRel: string): Promise<boolean> => {
    const place = await workspaceService.readPlaceOf(workspaceId);
    return (await (place.store?.files ?? disk).lstatOrNull(path.join(place.repoDir, repoRel))) !== null;
  };
  // The creator's read rule: read is default deny, so whoever starts a new
  // folder at the top of a space they cannot read gets a read rule on it.
  const creatorAccess = new CreatorAccessService(accessRules, accessControl, liveSpaces, kbDirName, existsInWorkspace);
  // Read-before-write: the gate every lock acquire asks, on every branch.
  // Nothing is created, changed or removed where its author cannot read,
  // except that new folder (see `access-model/change-gate.ts`).
  const changeGate = new ChangeReadGate(workspaceService, accessControl, kbDirName, disk, liveSpaces);

  // Per-run write restriction (by file extension). Shared by the workspace tool
  // surface (which enforces it) and the routine runner (which sets it for
  // dashboard-only `watchlist_check` runs). In-memory: a restriction lives only
  // for one run.
  const routineWritePolicy = new RoutineWritePolicyService();
  // Skills: discovered from the default-branch workspace only (global catalog).
  // (Each of the four catalogs below is given the signal, so a drop made on
  // one server-worker reaches the copy every other worker keeps.)
  const skillService = new SkillService(workspaceService, accessControl, kb, disk, Date.now, state.signal);
  // A draft's skills, named by branch, are read from the repository when it has no checkout.
  skillService.readCheckoutlessFromStore();
  // Tool manuals: user-authored `*.tool` files under `Plugins/` in the default
  // branch — access-controlled like Skills, served to external agents via
  // `GET /api/agent/all-tools` and registered on the MCP proxy's UTCP client.
  // Where plugins come from: one walk of the plugins root that reads every
  // plugin folder in whichever file shape it carries (see
  // modules/plugins/discovery). Nothing to configure, nothing to document.
  const pluginSource = new KbPluginSource(disk, kb);
  const toolManualService = new ToolManualService(
    workspaceService,
    accessControl,
    kb,
    disk,
    pluginSource,
    Date.now,
    state.signal,
  );
  // Plugins: the folders under `Plugins/` that carry a
  // team's skills AND the tools they need. Enumerated for EVERY authenticated
  // caller — a plugin they cannot read still exists for them, as a locked one —
  // with the counts read off the two catalogs above rather than a second scan.
  // The link index resolves manifests against the released catalog, and the
  // plugin index counts through it (inline + linked), so it comes first.
  const pluginLinkIndex = new PluginLinkIndex(
    workspaceService,
    skillService,
    accessControl,
    kb,
    pluginSource,
    Date.now,
    state.signal,
  );
  // Bots: the distribution's directory (`CorePorts.bots`), made HERE with the
  // core services it reads through, or core's default, which supplies none.
  // The service keeps a users row per bot and the address book the access
  // checks above decide with; its rows are read now, before anything is
  // decided. Core owns the mechanism and no bot (see `modules/bots`).
  const botDirectory = ports.bots?.({ workspaceService, accessControl, kb, disk, pluginLinkIndex }) ?? noBots();
  // With the deployment's signal, so a bot made on one server-worker is a bot on all;
  // its rows are read through the state services' time-limited handle, as the settings are.
  const botService = new BotService(db, botDirectory, botAddresses, state.signal, state.db ?? db);
  // The rows made so far. A bot the distribution names since the last boot
  // gets its row on the first look that needs it — a listing of choices or a
  // connection, each of which syncs first; until then its address is in no
  // book, and nothing can act as it or sign in at it (the whole bots' domain
  // is refused to people).
  await botService.load();
  const pluginIndexService = new PluginIndexService(
    workspaceService,
    accessControl,
    skillService,
    toolManualService,
    kb,
    pluginSource,
    Date.now,
    pluginLinkIndex,
    state.signal,
  );
  // Auth service — resolves identities for login, PR author attribution, and
  // access lookups. (Change requests now store the author email directly, so
  // PullRequestService no longer depends on it for attribution.)
  // The allow-list is resolved, not read off the environment: it is settable
  // from the setup screen alongside the SSO configuration it guards. A getter,
  // so every check reads the list in effect and a save applies at the next
  // sign-in, without a restart.
  const authService = new AuthService(
    db,
    {
      jwtSecret: config.jwtSecret,
      adminEmail: config.adminEmail,
      adminPassword: config.adminPassword,
      get allowedEmailDomains() {
        return settings.resolveAllowedEmailDomains();
      },
      loginPasswordEnabled: config.loginPasswordEnabled,
    },
    ports.accountAdmission,
    botAddresses,
  );
  const authMiddleware = createAuthMiddleware(authService);
  // Who tells an invited person: the composition root of a distribution
  // registers its listener here, after this returns (see `AccountHooks`).
  const accountHooks = new AccountHooks();

  // Version-control lifecycle hooks — the ONE registry this composition shares
  // between GitService (advisory commit validation), the agent-access gate
  // (the blocking agentRead / preWrite hooks), and the composition root,
  // which registers module-owned handlers on `versionControlService.hooks` right
  // after this function returns. Core registers none: no commit-time
  // validation (advisory anyway) and nothing that refuses an agent call.
  const versionControlHooks = new VersionControlHooks();
  const gitService = new GitService(
    workspaceService,
    versionControlHooks,
    kb,
    workspaceMutex,
    accessControl,
    gitRunner,
    // The protected-branch push gate asks an unpushed commit's author when
    // the author is a live account of the deployment; the auth service says
    // which accounts are live.
    authService,
  );
  // A draft page's branch status and branch list, for a draft with no checkout, make none.
  gitService.readCheckoutlessFromStore();
  // `get_skill` with a `version` reads the skill out of the default branch's
  // history; the skill service is built before git exists, so git is handed
  // to it here.
  // A space kept in the database has no commits: a skill there has the
  // version it has now and no earlier one to ask for.
  skillService.setHistory({
    pathHistory: async (workspaceId, ref, repoRelativePath, limit) =>
      databaseSpaceIdOf(workspaceId) !== null ? [] : gitService.pathHistory(workspaceId, ref, repoRelativePath, limit),
    readFileAtRef: (workspaceId, ref, repoRelativePath) => gitService.readFileAtRef(workspaceId, ref, repoRelativePath),
    listFilesAtRef: (workspaceId, ref, folder) => gitService.listFilesAtRef(workspaceId, ref, folder),
  });
  // A fresh clone has already fetched every ref — let the git layer skip the
  // redundant implicit `git fetch` on the first `listBranches` after bootstrap.
  workspaceService.setWorkspaceClonedListener((id) => gitService.noteWorkspaceFetched(id));
  // A branch listing is also the platform's memory of which branch names it
  // has ever heard of — what tells a deleted branch (410) from one that never
  // existed (404) when a bootstrap finds no such ref on origin.
  gitService.setBranchesListedListener((names) => workspaceService.noteBranchesListed(names));
  const pullRequestService = new PullRequestService(
    db,
    workspaceService,
    accessControl,
    gitService,
    config.configuredPublicFrontendUrl,
    // So a change made through one server-worker drops the others' cached requests.
    state.signal,
  );
  // The review of what an agent changed on a draft: read from the repository, kept as rows.
  const diffService = new DiffService(workspaceService, workspaceMutex, kbDirName);
  diffService.reviewDraftsWith(draftReview);
  // Neither a save not in a commit yet nor what a review row holds is named by a branch: the repository keeps them through its collections.
  // Each repository keeps what its own drafts hold (see `kbRepositories` for the others).
  kbRepository.keepThroughCollection(async () => [
    ...(await draftSaves.contentIds(kbRepository.key)),
    ...(await draftReview.contentIds(kbRepository.key)),
  ]);
  // Late-bind the diff service into WorkspaceService so file writes/moves
  // trigger backup updates. (GitService used to take a diffService too — for
  // the post-switch backup reseed — but switchBranch is gone with the
  // per-branch workspace model, so the injection no longer applies.)
  workspaceService.setDiffService(diffService);
  const changeRequestReviewService = new ChangeRequestReviewService(
    db,
    accessControl,
    workspaceService,
    gitService,
  );
  // Late-bind the comment enricher so PullRequestService.getPrDetail includes
  // our DB-backed comments without forcing a circular constructor dependency.
  pullRequestService.setDetailEnricher(changeRequestReviewService);

  // Version-control facade — the abstraction every app consumer should reach for
  // instead of the individual git / PR / change-request-review services. See
  // PLAN.md for the migration story. Today it delegates straight through;
  // implementations migrate into the version-control module over later steps.
  const fileLockService = new FileLockService(db, { locks: state.locks });
  // Let the git status path tell an expected dirty tree from a genuinely
  // orphaned one before it warns loudly: the change queue's runner is
  // committing an entry there, or a lock is held on a file of it.
  gitService.setExpectedDirtProbe(
    async (workspaceId) => (await new DbChangeQueue(db).pendingCount(workspaceId)) > 0 || (await fileLockService.hasAnyActive(workspaceId)),
  );
  // In-process event bus: every VersionControlService mutation method that
  // succeeds emits a typed event; the SSE route fans it to connected
  // browser sessions. Single instance per Node process — survives across
  // requests, doesn't survive restarts (clients reconnect + resync).
  const eventBus = new VersionControlEventBus(state.signal);
  // Office-document/PDF/email text extraction for `read_file`/`grep`, cached
  // by content hash beside the workspaces root (see `DocExtractionCache`),
  // failures included. A fresh failure is told to the people looking at the
  // file: the events route delivers it only to sessions that may read it.
  const docExtractService = new DocExtractService(config.docExtractCacheRoot, documentExtractor, {
    onUnreadable: ({ workspaceId, path, reason }) =>
      eventBus.emit({ kind: 'document-unreadable', workspaceId, path, reason }),
  });
  // In-process post-commit hook (distinct from the SSE bus): fires once per
  // committed change (batched paths) so catalogs refresh instantly and the
  // id-repair keeps the id namespace collision-free. Subscribers are registered
  // below, once the reacting services exist.
  const fileChangeNotifier = new FileChangeNotifier(state.signal);
  // Every commit the git service lands — a save, an autosave checkpoint, a
  // batch, a merge, a `commit_change` — reaches the notifier through this one
  // registration, and nothing else emits on it (a test pins both).
  versionControlHooks.onCommitLanded((change) => fileChangeNotifier.emit(change));
  // Who tells the reviewers of an opened change request: the composition root
  // of a distribution registers its listener here, after this returns (see
  // `ChangeRequestHooks`).
  const changeRequestHooks = new ChangeRequestHooks();
  const versionControlService = new VersionControlService(
    db,
    gitService,
    pullRequestService,
    changeRequestReviewService,
    workspaceService,
    accessControl,
    fileLockService,
    kb,
    changeGate,
    eventBus,
    // Exposed as `versionControlService.hooks` — the SAME instance GitService and
    // the agent-access gate consult, so a deployment's registrations against
    // it reach every hook point.
    versionControlHooks,
    // Exposed as `changeRequestHooks`, the same instance, for the same reason.
    changeRequestHooks,
    // The opened event names the approvers as accounts; auth answers which
    // of the addresses the access model names have one.
    authService,
    // What it keeps beyond a request, shared with the other server-workers.
    { locks: state.locks },
    // A bot merges only where it may write every changed file: the access
    // module says who is one.
    (email) => accessControl.isBot(email),
  );
  // The leftover-branch cleanup asks the Deployment page at every round, so
  // switching it off there applies without a restart.
  versionControlService.leftoverCleanupEnabled = () => retireMergedBranchesOn(settings.resolve('retireMergedBranches'));

  // Links land as ordinary default-branch commits and change what the plugin
  // index counts, so a link drops that cache too.
  const pluginLinksService = new PluginLinksService(
    workspaceService,
    accessControl,
    accessMutation,
    skillService,
    pluginLinkIndex,
    kb,
    eventBus,
    () => pluginIndexService.invalidate(),
    state.locks,
  );
  // A rename writes the manifest and gives the plugin's permission groups
  // the new name, then drops every cache that keyed on the old identity.
  const pluginRenameService = new PluginRenameService(
    workspaceService,
    accessControl,
    accessRules,
    liveSpaces,
    // Built further down, with the spaces; asked only once a rename runs.
    { skillsSpaces: (repositoryKey) => releasedPlaces.skillsSpaces(repositoryKey) },
    pluginSource,
    kb,
    eventBus,
    () => {
      pluginIndexService.invalidate();
      pluginLinkIndex.invalidate();
    },
  );
  // Source → distribution. The marketplace's identity is fixed for now; the
  // per-user git endpoint and any mirror both compile through this.
  const marketplaceCompiler = new MarketplaceCompilerService(
    workspaceService,
    accessControl,
    skillService,
    pluginLinkIndex,
    kb,
    {
      name: 'hexis',
      owner: 'Hexis',
      description: 'Skills and plugins from this knowledge base',
      // The knowledge base as a tool, shipped in the skills plugin so an
      // agent installing from the marketplace can read what its skills refer
      // to. The same address `/api/config` and the OAuth metadata publish,
      // userinfo stripped; the client's OAuth flow supplies the identity.
      knowledgeBaseMcp: { name: 'hexis', url: mcpEndpointUrl(config.publicBackendUrl) },
    },
    pluginSource,
    disk,
    // The head of a branch, read in its own repository as the nodes are. A
    // space kept in the database has no commit: its head is a digest of what
    // its files are now, which changes with every save as a commit id does.
    async (branch) => {
      const spaceId = databaseSpaceIdOf(branch);
      if (spaceId === null) return headOf(gitRunner, repositoryDirOf(kbRepository.dir, repositoryKeyOfBranch(branch)), gitBranchOf(branch));
      const digest = createHash('sha256');
      const files = await spaces.files.filesBelow(spaceId, '');
      const lines = files.map((file) => `${file.path ?? ''}\0${file.id}\0${file.version}\0${file.updatedAt.getTime()}\n`);
      for (const line of lines.sort()) digest.update(line);
      return digest.digest('hex');
    },
  );
  // Sibling of the workspaces root: one bare repo, one
  // git namespace per caller (see marketplace-repo.service.ts).
  const marketplaceRepo = new MarketplaceRepoService(
    path.resolve(config.workspacesRoot, '..', 'marketplace.git'),
    marketplaceCompiler,
    gitRunner,
    undefined,
    state.locks,
  );

  // Remote sync. Drives the version-control module's per-branch pull-and-announce
  // over every clone the workspace service knows about; owns no git of its own.
  const kbSyncService = new KbSyncService(versionControlService, workspaceService);

  // ── Spaces ────────────────────────────────────────────────────────────
  // A space is a named folder of a repository: the first repository's own
  // folders (made at the first start, `spaces.start` below), a repository
  // Hexis keeps for the space, or a mirror of one on a git host. The
  // directory is what every request reads; the service makes and changes
  // spaces; the projection keeps the `nodes` table equal to each
  // repository's default branch; the sync is "Sync now" and the check every
  // five minutes of the repositories edited on both sides.
  const spaceStore = new DbSpaceStore(db, nodeStore);
  const repositoryStore = new DbRepositoryStore(db);
  const spaceDirectory = new SpaceDirectory({
    spaces: spaceStore,
    repositories: repositoryStore,
    defaults: kb,
    signal: state.signal,
  });
  // The deployment's file storage, when it names a bucket (D15, D23): files
  // that are not text go there, and git and the node keep their address.
  // Read from the settings in effect each time it is asked for (the environment first, then
  // what an admin saved under Deployment), so a save there applies at once on every
  // server-worker. It is built again only when one of those settings changed.
  let fileStorageBuilt: { from: string; storage: FileStorage | null } | null = null;
  const fileStorageNow = (): FileStorage | null => {
    const env = objectStorageEnv((key) => settings.resolve(key));
    const from = JSON.stringify(env);
    if (fileStorageBuilt?.from === from) return fileStorageBuilt.storage;
    let storage: FileStorage | null = null;
    try {
      // The folder is the tenant id: deployments with the same TENANT_ID share one, so each needs its own.
      const s3 = ports.objectStore ? null : s3ConfigFromEnv(env, config.tenantId);
      const objectStore = ports.objectStore ?? (s3 ? new S3ObjectStore(s3) : null);
      const sizes = storedFileSizesFromEnv(env);
      storage = objectStore ? new FileStorage(objectStore, sizes.minBytes, sizes.maxBytes) : null;
    } catch (err) {
      // Settings that name no usable storage: the deployment runs without one, and says why.
      logger('file-storage').error('the object storage settings cannot be used; the deployment runs without an object storage:', { err });
    }
    fileStorageBuilt = { from, storage };
    return storage;
  };
  /** The most one uploaded file may be: the object storage's limit, or the deployment's own without one. */
  const maxFileBytes = (): number => fileStorageNow()?.maxBytes ?? MAX_UPLOAD_BYTES;
  workspaceService.limitUploadsBy(maxFileBytes);
  /** The space a path of a branch's repository is in, or null. */
  const spaceIdAt = (workspaceId: string, repositoryPath: string): string | null => {
    const branch = branchForWorkspaceId(workspaceId);
    return databaseSpaceIdOf(branch) ?? spaceDirectory.spaceHolding(repositoryKeyOfBranch(branch), repositoryPath)?.id ?? null;
  };
  // What a reader of a branch is given for a file whose bytes are an address. With no
  // file storage the address is still known for what it is, and the read says what is missing.
  const storedFileReads: StoredFileReads = {
    resolved: async (workspaceId, repositoryPath, bytes, first) => {
      if (storedFileOf(bytes) === null) return bytes;
      const fileStorage = fileStorageNow();
      const file = followed(fileStorage, spaceIdAt(workspaceId, repositoryPath), bytes);
      return file ? fileStorage!.bytesOf(file, first) : bytes;
    },
    fileAt: (workspaceId, repositoryPath, bytes) => followed(fileStorageNow(), spaceIdAt(workspaceId, repositoryPath), bytes),
    linkTo: async (file, as, seconds) => (await fileStorageNow()?.linkTo(file, as, seconds)) ?? null,
    linkBase: async () => (await fileStorageNow()?.linkBase()) ?? null,
  };
  workspaceService.readStoredFilesWith(storedFileReads);
  versionControlService.readStoredFilesWith(storedFileReads);
  /** What a save to a draft holds in the repository: the address of a file the file storage took, else the bytes. */
  const storedForDraft = async (workspaceId: string, repositoryPath: string, bytes: Buffer, before: Buffer | null, movedFrom?: string): Promise<Buffer> => {
        const fileStorage = fileStorageNow();
        if (!fileStorage) return bytes;
        // An address moved here from another path of the draft.
        const moved = movedFrom === undefined ? null : storedFileOf(bytes);
        if (moved) {
          const from = spaceIdAt(workspaceId, movedFrom!);
          const into = spaceIdAt(workspaceId, repositoryPath);
          // Where it stood it was only text (the address of another space's file): it stays text,
          // and never moves to where it would be followed, which would hand over a file its mover may not read.
          if (from === null || !fileStorage.isOf(from, moved)) {
            if (into === null || !fileStorage.isOf(into, moved)) return bytes;
            throw new StoredFileError(`"${repositoryPath}" would hold the address of a stored file, which only Hexis writes. Copy the file itself.`, 400, 'stored-file-address');
          }
          // The mover read it where it stood. In another space it becomes a file of that one, where its address is followed.
          if (into === null || into === from) return bytes;
          return Buffer.from(storedFileText(await fileStorage.keep(into, await fileStorage.bytesOf(moved), null, false)), 'utf-8');
        }
        if (!fileStorage.takes(bytes.byteLength, true)) return bytes;
        // Text a node can keep stays text, as on the default branch.
        if (bytes.byteLength <= SPACE_FILE_MAX_BYTES && isTextBytes(bytes)) return bytes;
        const spaceId = spaceIdAt(workspaceId, repositoryPath);
        if (spaceId === null) return bytes;
        return Buffer.from(storedFileText(await fileStorage.keep(spaceId, bytes, storedFileOf(before), false)), 'utf-8');
      };
  /** Whether `bytes` are the address of a file kept from disk for a write at this path that is not over yet. */
  const placingStoredFile = (workspaceId: string, repositoryPath: string, bytes: Buffer): boolean => {
    const fileStorage = fileStorageNow();
    const file = fileStorage?.placing(bytes) ?? null;
    const spaceId = spaceIdAt(workspaceId, repositoryPath);
    return file !== null && spaceId !== null && fileStorage!.isOf(spaceId, file);
  };
  workspaceService.keepStoredFilesWith({
    keepFile: async (workspaceId, repositoryPath, from, replaces) => {
      const fileStorage = fileStorageNow();
      const spaceId = spaceIdAt(workspaceId, repositoryPath);
      if (!fileStorage || spaceId === null) return null;
      return fileStorage.keepFile(spaceId, from, replaces, kb.isDefaultBranch(branchForWorkspaceId(workspaceId)));
    },
    settle: (file) => fileStorageNow()?.settle(file),
    forget: async (workspaceId, repositoryPath, file, replaced) => {
      const fileStorage = fileStorageNow();
      const spaceId = spaceIdAt(workspaceId, repositoryPath);
      if (!fileStorage || spaceId === null) return;
      if (replaced === null) await fileStorage.purge(spaceId, file);
      else await fileStorage.forget(spaceId, file);
    },
  });
  // As the setup screen asks of the first repository's address, and never a host inside the deployment's own network.
  const spaceAddressProblem = (url: string): string | null => {
    const problem = validateHttpsRemote(url);
    if (problem) return problem;
    try {
      return isBlockedHost(new URL(url).hostname) ? 'That address is inside a private network, which a space may not mirror.' : null;
    } catch {
      return 'That is not a repository address.';
    }
  };
  const checkSpaceConnection = repositoryConnectionCheck(gitRunner);
  const sealRepositoryToken = (token: string) => repositoryTokens.encrypt(token);
  const openNewSpaceRepositories = () => kbStartupRunner.prepareOtherRepositories({ onlyNew: true });
  const spaceConnectedToken = async (url: string): Promise<string | null> => {
    if (!githubReaches(url)) return null;
    await githubApp.prepare({ asked: true });
    return githubApp.token();
  };
  // A repository leaves this deployment in one way: its row, and then its
  // folders, each made from its key. A working copy that went is forgotten
  // by every server-worker.
  const repositoryFolders = new RepositoryFolders({
    primaryRepositoryDir: kbRepository.dir,
    // The working copies, and the backup ledgers kept beside them by workspace id.
    perBranchRoots: [config.workspacesRoot, config.backupsRoot],
    managedRoot: managedSpaceRepositoriesRoot,
    forgotten: (workspaceId) => workspaceService.forgetClone(workspaceId),
  });
  // A space that is gone for good takes its files in the object storage with
  // it: from the bin, and when its owner's account is erased. Its rows are
  // gone by then, so a failure is logged with the folder that is left.
  const spaceFilesGone = async (spaceIds: readonly string[]): Promise<void> => {
    const fileStorage = fileStorageNow();
    if (!fileStorage) return;
    for (const spaceId of spaceIds) {
      await fileStorage.purgeSpace(spaceId).catch((err: unknown) => {
        logger('file-storage').error(`the files of a removed space are still in the object storage, under the folder "${spaceId}/":`, { err });
      });
    }
  };
  const spaceBin = new SpaceBin({
    spaces: spaceStore,
    repositories: repositoryStore,
    registry: repositoryRegistry,
    transact: (fn) => db.transaction((tx) => fn(tx)),
    folders: repositoryFolders,
    filesGone: spaceFilesGone,
  });
  const spaceSourceChange = new SpaceSourceChange({
    spaces: spaceStore,
    repositories: repositoryStore,
    registry: repositoryRegistry,
    directory: spaceDirectory,
    transact: (fn) => db.transaction((tx) => fn(tx)),
    seal: sealRepositoryToken,
    addressProblem: spaceAddressProblem,
    checkConnection: checkSpaceConnection,
    connectedToken: spaceConnectedToken,
    git: gitRunner,
    managedDir: managedSpaceRepositoryDir,
    storeDir: (key) => repositoryDirOf(kbRepository.dir, key),
    openRepository: async (key) => {
      const repository = kbRepositories.ofKey(key);
      if (!repository) throw new Error(`the repository "${key}" is not known on this server`);
      await repository.ensure();
    },
    openNewRepositories: openNewSpaceRepositories,
    work: new DbRepositoryWork(db, (key) => kb.defaultBranchOfRepository(key)),
    bin: spaceBin,
    folders: repositoryFolders,
    author: { name: BOT_NAME, email: BOT_EMAIL },
  });
  /**
   * What a person kept in a personal folder before spaces moves into the
   * personal space they just made (D121). Set once the file storage and the
   * provisioning service exist; until then there is nothing to move with.
   */
  let moveOldPersonalFolderInto: (space: SpaceSummary, person: { userId: string; email: string; fullName: string }) => Promise<void> =
    async () => {};
  const spacesService = new SpacesService({
    spaces: spaceStore,
    repositories: repositoryStore,
    registry: repositoryRegistry,
    directory: spaceDirectory,
    transact: (fn) => db.transaction((tx) => fn(tx)),
    seal: sealRepositoryToken,
    addressProblem: spaceAddressProblem,
    checkConnection: checkSpaceConnection,
    ensureManagedRepository: (key, defaultBranch) =>
      ensureManagedSpaceRepository(gitRunner, managedSpaceRepositoryDir(key), defaultBranch, {
        name: BOT_NAME,
        email: BOT_EMAIL,
      }),
    // The person who makes a space owns its top, from the transaction that makes it.
    grantOwner: async (spaceId, creator, tx) => {
      await accessRules.write(
        { userId: creator.userId },
        (writer) =>
          writer.edit({
            target: { spaceId, path: '' },
            // No name given: the one their other rules hold stays (it is one per person).
            principal: { kind: 'person', email: creator.email },
            next: () => [{ verb: 'owner', deny: false }],
            action: 'create',
            verb: 'owner',
          }),
        tx,
      );
    },
    ownerGranted: (spaceId) => accessControl.rulesChanged([spaceId]),
    // A personal space is shown under its owner's name, which only their account holds.
    nameOf: async (userId) => (await authService.getUserById(userId))?.name ?? '',
    // Reaches FORWARD to the file storage and the provisioning service: set
    // where both exist. A personal space is made by a request, long after.
    personalMade: (space, person) => moveOldPersonalFolderInto(space, person),
    openNewRepositories: openNewSpaceRepositories,
    connectedToken: spaceConnectedToken,
    sourceChange: spaceSourceChange,
    bin: spaceBin,
    connectedRepositories: async () => {
      if (!githubApp.credentials() || !githubApp.installationId()) return null;
      const { repositories } = await githubApp.repositories();
      // Whether Hexis may save into one is proven when a space is made from it (`connectedMirror`).
      return repositories.map((repository) => ({ fullName: repository.fullName, url: `https://github.com/${repository.fullName}.git` }));
    },
    connectedRepositoryInside: (fullName, branch) => githubApp.insideOf(fullName, branch),
    first: {
      // Its row, made at the start: asked for again here, it is found as it is.
      // A deployment with no such repository: no default branch, so there is nothing to make spaces from.
      facts: () =>
        firstRepository
          ? { source: firstRepository.source, url: firstRepository.url, defaultBranch: firstRepository.defaultBranch }
          : { source: 'managed', url: null, defaultBranch: '' },
      folders: () => ({
        knowledge: kb.layout.knowledgeBaseDir,
        skills: kb.layout.skillsDir,
        plugins: kb.layout.pluginsDir,
        dashboards: 'Dashboards',
      }),
      moreFolders: ports.firstSpaceFolders,
      rootNames: async () => {
        // No repository from before spaces: no root, so no name a space could clash with.
        if (!firstRepository) return [];
        const { stdout } = await gitRunner.run(kbRepository.dir, ['ls-tree', '--name-only', '-z', kb.defaultBranchOfRepository(kbRepository.key)]);
        return stdout.split('\0').filter(Boolean);
      },
      // Made once: the deployment remembers it, so spaces all removed since do not come back.
      seeded: {
        was: async () => settings.resolve('firstSpacesSeeded') === 'true',
        mark: async () => {
          await settings.recordIfAbsent('firstSpacesSeeded', 'true', null);
        },
      },
    },
  });
  const nodeProjection = new NodeProjection({
    git: gitRunner,
    repositoryDir: (key) => repositoryDirOf(kbRepository.dir, key),
    spaces: () => projectedSpaces(spaceStore, repositoryStore),
    setNodesCommit: (spaceId, commit, tx) => spaceStore.setNodesCommit(spaceId, commit, tx),
    nodes: nodeStore,
    transact: (fn) => db.transaction((tx) => fn(tx)),
    // Under the lock a change to this default branch takes (`SpaceFiles`):
    // git may be written into the nodes only while no change waits for its
    // commit and the branch still stands at the commit that was read.
    stillCurrent: async (space, head, tx) => {
      const branch = kb.defaultBranchOfRepository(space.repositoryKey);
      if (branch === '') return true;
      const workspaceId = workspaceIdForBranch(branch);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`change-queue:${workspaceId}`}))`);
      if ((await new DbChangeQueue(tx).pendingCount(workspaceId)) > 0) return false;
      return (await headOf(gitRunner, repositoryDirOf(kbRepository.dir, space.repositoryKey), space.gitBranch)) === head;
    },
    foldersWithRules: async (spaceId) =>
      new Set((await accessRules.snapshot()).rules.filter((rule) => rule.node.spaceId === spaceId && rule.node.kind === FOLDER_KIND).map((rule) => rule.node.id)),
  });
  // The rules a space's files carry are brought into the database once, when
  // its nodes are first there. Each role and group is tied to its node first,
  // so that a rule names the principal that follows a rename.
  const accessImporter = new AccessImporter({
    rules: accessRules,
    principals: rolesGroups,
    nodes: nodeStore,
    spaces: async () => {
      const [records, repositories] = await Promise.all([spaceStore.list(), repositoryStore.list()]);
      const keys = new Map(repositories.map((repository) => [repository.id, repository.key]));
      return records.flatMap((space) => {
        const repositoryKey = space.repositoryId ? keys.get(space.repositoryId) : undefined;
        return repositoryKey === undefined ? [] : [{ ...space, repositoryKey }];
      });
    },
    markImported: (spaceId, tx) => spaceStore.markAccessImported(spaceId, tx),
    git: gitRunner,
    repositoryDir: (key) => repositoryDirOf(kbRepository.dir, key),
    rulesChanged: (nodeIds) => accessControl.rulesChanged(nodeIds),
    imported: (space) => accessMirror.repositoryRead(space.repositoryKey),
    kindsOfRolesFile: [ROLE_KIND, GROUP_KIND],
  });
  // The rules, written into each space's repository as generated `access.md`
  // files: after a rule changes, and after the nodes moved. One server-worker
  // writes (the job below), as the platform, on the default branch.
  const accessMirror = new AccessMirror({
    rules: accessRules,
    spaces: async () => {
      const [records, repositories] = await Promise.all([spaceStore.list(), repositoryStore.list()]);
      const byId = new Map(repositories.map((repository) => [repository.id, repository]));
      return records.flatMap((space) => {
        const repository = space.repositoryId ? byId.get(space.repositoryId) : undefined;
        if (!repository) return [];
        return [{ id: space.id, repositoryKey: repository.key, folder: space.folder, gitBranch: repository.defaultBranch, imported: space.accessImportedAt !== null }];
      });
    },
    folderId: async (spaceId, folder) => {
      const node = await nodeStore.byPath(spaceId, folder);
      return node?.kind === FOLDER_KIND ? node.id : null;
    },
    git: gitRunner,
    repositoryDir: (key) => repositoryDirOf(kbRepository.dir, key),
    commit: async (repositoryKey, files) => {
      const branch = kb.defaultBranchOfRepository(repositoryKey);
      if (!branch) throw new Error(`the repository "${repositoryKey}" has no default branch on this server yet`);
      const workspace = await workspaceService.getOrCreateForBranch(branch);
      // As the platform: the commit carries its name.
      const platform = { name: BOT_NAME, email: BOT_EMAIL };
      // The files of one space are one change to its nodes, and git follows (D57).
      const bySpace = new Map<string, Array<[string, string | null]>>();
      const inNoSpace: string[] = [];
      for (const [file, text] of files) {
        const wsPath = `${kbDirName}/${file}`;
        const place = placeOnDefaultBranch(workspace.id, wsPath);
        if (place && place.path !== '') {
          bySpace.set(place.spaceId, [...(bySpace.get(place.spaceId) ?? []), [wsPath, text]]);
          continue;
        }
        // A folder no space shows: its file is the working copy's, committed as before.
        if (text === null) await workspaceService.deleteFile(workspace.id, wsPath);
        else await workspaceService.writeFile(workspace.id, wsPath, text);
        inNoSpace.push(wsPath);
      }
      for (const group of bySpace.values()) {
        await workspaceService.changeTogether(workspace.id, group[0]![0], platform, 'Update access.md from the access settings', async () => {
          for (const [wsPath, text] of group) {
            if (text === null) await workspaceService.deleteFile(workspace.id, wsPath, platform);
            else await workspaceService.writeFile(workspace.id, wsPath, text, { author: platform });
          }
        });
      }
      if (inNoSpace.length > 0) {
        await versionControlService.commitAccessFiles(workspace.id, { id: recoveryBot.id, name: BOT_NAME, email: BOT_EMAIL }, inNoSpace);
      }
    },
    signal: state.signal,
  });
  accessControl.onRulesChanged((nodeIds) => accessMirror.rulesChanged(nodeIds));
  let principalsTied: Promise<void> | null = null;
  /**
   * What follows every read of a repository into the nodes: paths may lead
   * to other rules now, and a folder that moved has its `access.md` to write.
   */
  // An id is unique in the deployment: a Markdown file that declares one a
  // node already has gets the next free number written into it, as the
  // platform, on its space's default branch.
  const inRepository = async (spaceId: string, path: string) => {
    const space = spaceDirectory.byId(spaceId);
    if (!space || space.repositoryKey === null) return null;
    const branch = kb.defaultBranchOfRepository(space.repositoryKey);
    if (!branch) return null;
    const workspace = await workspaceService.getOrCreateForBranch(branch);
    return { branch, wsId: workspace.id, wsPath: `${kbDirName}/${space.folder === '' ? path : `${space.folder}/${path}`}` };
  };
  const idRepair = new IdRepair({
    taken: async (id, file) => {
      const holder = await nodeStore.byPublicId(id);
      return holder !== null && !(holder.spaceId === file.spaceId && holder.path === file.path);
    },
    read: async (spaceId, path) => {
      const at = await inRepository(spaceId, path);
      return at ? workspaceService.readFile(at.wsId, at.wsPath).catch(() => null) : null;
    },
    write: async (spaceId, path, text) => {
      const at = await inRepository(spaceId, path);
      if (at) await workspaceService.writeFile(at.wsId, at.wsPath, text, { author: { name: BOT_NAME, email: BOT_EMAIL } });
    },
    // As the platform, one change to the space's nodes; git follows.
    together: async (spaceId, paths, make) => {
      const at = await inRepository(spaceId, paths[0]!);
      if (!at) return;
      const message = paths.length === 1 ? `Give ${paths[0]} an id of its own` : `Give ${paths.length} pages an id of their own`;
      await workspaceService.changeTogether(at.wsId, at.wsPath, { name: BOT_NAME, email: BOT_EMAIL }, message, make);
    },
  });
  const afterProjection =
    (repositoryKey: string | null) =>
    async <T extends ReadonlyArray<{ read: string; idsTaken?: TakenId[] }>>(outcomes: T): Promise<T> => {
      const moved = outcomes.some((outcome) => outcome.read !== 'none');
      if (moved) accessControl.nodesChanged();
      await (principalsTied ??= rolesGroupsStore.rebuildIndex());
      await accessImporter.importPending();
      if (moved) accessMirror.repositoryRead(repositoryKey);
      const taken = outcomes.flatMap((outcome) => outcome.idsTaken ?? []);
      if (taken.length > 0) await idRepair.repair(taken);
      return outcomes;
    };
  // ── Change requests mirrored as pull requests ─────────────────────────
  // A repository that says so (`cr_mirror`) has one pull request on its git
  // host per change request. Opened through the change-request hook, kept in
  // step through the events of an edit, a merge and a close, and read back
  // at each exchange of the repository with its host (`SpaceSync`).
  const changeRequestMirror = new ChangeRequestMirror({
    store: new DbChangeRequestMirrorStore(db),
    changeRequests: new DbChangeRequestReader(db),
    repositoryOf: (key) => repositoryRegistry.byKey(key),
    credentialsOf: (key) => repositoryRegistry.credentialsOf(key),
    // A draft the mirror has not pushed yet is pushed first, as a merge does (`GitService.mergeChangeRequest`).
    ensurePublished: async (branchRef) => {
      const mirror = mirrorOfRepository?.(kbRepositories.ofBranch(branchRef));
      if (mirror && (await mirror.isAhead(branchRef))) await mirror.flush(branchRef);
    },
    // Merged or closed on the host is merged or closed here (D12).
    outcomes: {
      merged: (number, mergeCommit) => versionControlService.recordMergedOnHost(number, mergeCommit, recoveryBot),
      closed: (number) => versionControlService.recordClosedOnHost(number),
    },
  });
  // Not awaited: the host's answer must not hold up the open's own.
  changeRequestHooks.onChangeRequestOpened(async (event) => {
    void changeRequestMirror.changeRequestOpened(event);
    return null;
  });
  // On the worker the change was made on: the call to the host is an effect, and one is enough.
  eventBus.onEmit((event) => {
    if (event.kind === 'change-request-edited' || event.kind === 'change-request-merged' || event.kind === 'change-request-rejected') {
      void changeRequestMirror.changeRequestChanged(event.number);
    }
  }, 'origin-worker');
  const spaceSync = new SpaceSync({
    repositories: repositoryStore,
    spaces: spacesService,
    syncBranch: async (branch) => (await kbSyncService.sync({ branches: [branch], by: 'spaces' })).results.find((r) => r.branch === branch),
    project: (key) => nodeProjection.projectRepository(key).then(afterProjection(key)),
    mirrorChangeRequests: (repository) => changeRequestMirror.exchange(repository),
  });
  const spacesLog = logger('spaces');
  // Set further down, where the description is built; run after the start-up phase.
  let importFormerDescription: () => Promise<void> = async () => {};
  // The nodes follow the default branches: one read at a time, and none once
  // this graph stops. A repository that is new here is put on this disk
  // first (the runner takes callers in turn).
  /**
   * The queue of changes made in Hexis that git has not been given yet, and
   * the runner that commits them in order (build note 22). The nodes are the
   * truth for a default branch: a change is in them when its entry exists.
   */
  const changeQueue = new DbChangeQueue(db);
  const nodesFollow = new NodesFollow({
    // What is read from git is written only while it is not older than the
    // nodes (`stillCurrent` above): the runner asks again after each commit.
    projectRepository: (key) => nodeProjection.projectRepository(key).then(afterProjection(key)),
    projectAll: () => nodeProjection.projectAll().then(afterProjection(null)),
    beforeAll: () => kbStartupRunner.prepareOtherRepositories({ onlyNew: true }),
  });
  /** What git calls `revision` in the checkout of `branch`, or null when there is no such thing. */
  const revisionIn = async (branch: string, revision: string): Promise<string | null> => {
    const workspace = await workspaceService.getOrCreateForBranch(branch);
    const dir = path.join(await workspaceService.getWorkspacePath(workspace.id), kbDirName);
    try {
      return (await gitRunner.run(dir, ['rev-parse', '--verify', '--quiet', revision])).stdout.trim() || null;
    } catch (err) {
      // Exit 1 is git's "there is no such revision"; anything else is a failure to ask.
      if ((err as { exitCode?: number }).exitCode === 1) return null;
      throw err;
    }
  };
  const changeRunner = new ChangeRunner({
    queue: changeQueue,
    checkoutDir: async (entry) => {
      const workspace = await workspaceService.getOrCreateForBranch(entry.branch);
      return path.join(await workspaceService.getWorkspacePath(workspace.id), kbDirName);
    },
    commit: (entry, paths, write) =>
      versionControlService.commitQueuedChange(
        entry.workspaceId,
        { id: '', name: entry.author.name, email: entry.author.email, ...(entry.madeBy ? { madeBy: entry.madeBy } : {}) },
        // A commit's subject is one line of at most 200 characters.
        ((entry.message ?? '').split('\n')[0] ?? '').trim().slice(0, 200) || 'Update',
        paths.map((repoPath) => `${kbDirName}/${repoPath}`),
        write,
      ),
    bytes: (entry, blobId) => storeObjectsOf(entry.branch).blob(blobId),
    // A default branch's entries. A draft's are its saves, which the bundler commits.
    handles: (workspaceId) => kb.isDefaultBranch(branchForWorkspaceId(workspaceId)),
    // The last commit of a burst: git holds what the nodes hold, so the
    // nodes' commit pointer moves to it (a read that finds nothing to change).
    committed: async (entry) => nodesFollow.repositoryMoved(repositoryKeyOfWorkspaceId(entry.workspaceId)),
    // A save whose file changed in git while it waited (a merge, a pull) is
    // merged with that change, or goes to its author as a draft (D21).
    meeting: {
      head: (entry) => revisionIn(entry.branch, 'HEAD^{commit}'),
      headBlob: (entry, repoPath, head) => revisionIn(entry.branch, `${head}:${repoPath}`),
      merge: (base, ours, theirs) => mergeTexts(gitRunner, base, ours, theirs),
      remember: async (entry, text) => {
        await draftStoreOf(entry.branch).putContent(Buffer.from(text, 'utf-8'));
      },
      differs: async (entry) => nodesFollow.repositoryMoved(repositoryKeyOfWorkspaceId(entry.workspaceId)),
      conflict: async (entry, item) => {
        // The person's own draft, in the same repository, holding their version of the file.
        const person = entry.madeBy ?? entry.author;
        const user = await authService.getUserByEmail(person.email);
        if (!user) {
          // The platform's own writes are made again from what they describe: nothing of a person's is left out.
          logger('change-runner').warn(`change ${entry.id}: "${item.path}" could not be merged and its author (${entry.author.name}) is no account; git's version stays.`);
          return;
        }
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
        const file = (path.posix.basename(item.path).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'file').slice(0, 40);
        const draft = siblingBranchRef(entry.branch, `${ownDraftPrefixFor(user)}conflict-${file}-${stamp}`);
        await versionControlService.createBranch(entry.workspaceId, gitBranchOf(draft));
        await workspaceService.writeFile(workspaceIdForBranch(draft), `${kbDirName}/${item.path}`, item.content, {
          author: { name: entry.author.name, email: entry.author.email, ...(entry.madeBy ? { madeBy: entry.madeBy } : {}) },
        });
        const request = await openConflictRequest(user, draft, entry.branch, [item.path]);
        logger('change-runner').warn(
          `change ${entry.id}: "${item.path}" changed in git and in Hexis in ways that cannot be merged. ` +
            `${person.email}'s version is on the draft "${gitBranchOf(draft)}"${request === null ? '' : `, in change request #${request}`}; the branch keeps git's.`,
        );
      },
    },
  });
  /**
   * A change that conflicts and cannot be merged by itself is not lost and
   * not left on a draft nobody looks at: a change request brings it into the
   * default branch, opened as its author, where the conflict is settled like
   * any other. Answers its number; null when it could not be opened (said in
   * the log: the draft still holds the change).
   */
  const openConflictRequest = async (
    author: { id: string; email: string; name: string },
    draft: string,
    defaultBranch: string,
    paths: readonly string[],
  ): Promise<number | null> => {
    const shown = paths.slice(0, 20).map((p) => `- ${p}`).join('\n');
    try {
      const opened = await versionControlService.openChangeRequest(
        workspaceIdForBranch(draft),
        { id: author.id, email: author.email, name: author.name },
        {
          sourceBranch: draft,
          targetBranch: defaultBranch,
          title: `Changes that could not be merged into ${gitBranchOf(defaultBranch)}`.slice(0, 200),
          description:
            `These changes were saved in Hexis while the same ${paths.length === 1 ? 'file' : 'files'} changed on the git host, and the two could not be merged automatically. ` +
            `Nothing was lost: ${gitBranchOf(defaultBranch)} holds the host's version, and this request holds yours. ` +
            `Merging it as it is replaces the host's version of ${paths.length === 1 ? 'that file' : 'those files'} with yours: ` +
            `compare the two first, and edit the draft so it keeps what both changed.\n\n${shown}` +
            (paths.length > 20 ? `\n- and ${paths.length - 20} more` : ''),
        },
        { conflict: true },
      );
      return typeof opened?.number === 'number' ? opened.number : null;
    } catch (err) {
      logger('change-runner').warn(`no change request could be opened for the conflicting changes on the draft "${gitBranchOf(draft)}"; the draft holds them:`, { err });
      return null;
    }
  };
  // The commits a default branch's working copy holds that conflict with the
  // host's (a save the host refused, then a pull that cannot replay it):
  // they leave the branch for a draft of their author, and a change request
  // brings them back.
  versionControlService.setConflictAside(async (defaultBranch, conflictedPaths) => {
    const workspaceId = workspaceIdForBranch(defaultBranch);
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    // Named before its author is known: the commits must reach the host first.
    const draft = siblingBranchRef(defaultBranch, `conflict/${stamp}`);
    const by = await gitService.setUnpushedAside(workspaceId, gitBranchOf(defaultBranch), gitBranchOf(draft));
    if (by === null) return false;
    const user = by.email ? await authService.getUserByEmail(by.email) : null;
    const request = user ? await openConflictRequest(user, draft, defaultBranch, conflictedPaths) : null;
    logger('change-runner').warn(
      `"${gitBranchOf(defaultBranch)}" held changes that conflict with the git host's and cannot be merged. They are on the draft "${gitBranchOf(draft)}"` +
        `${request === null ? (user ? '' : ` (their author, ${by.name}, is no account, so no change request was opened)`) : `, in change request #${request}`}; the branch holds the host's version.`,
    );
    return true;
  });
  // A merge into a default branch answers once the nodes hold it: what still
  // waits in the queue is committed first (a read of git into the nodes is
  // left out while anything waits), then the branch is read.
  // A merge out of a default branch takes what git holds of it: what waits in its queue is committed first.
  // The runner never throws: a change it could not commit stays failed, and
  // the merge would go ahead without it. So that is refused here, and said.
  versionControlService.setQueueDrain(async (defaultBranch) => {
    const workspaceId = workspaceIdForBranch(defaultBranch);
    await changeRunner.drain(workspaceId);
    if (await changeQueue.hasFailed(workspaceId)) {
      throw new VersionControlDomainError(
        `A change saved on "${gitBranchOf(defaultBranch)}" could not be committed yet, so this would go ahead without it. Nothing was done; try again in a minute.`,
        409,
        { kind: 'branch-busy', branch: defaultBranch },
      );
    }
  });
  versionControlService.setNodesTake(async (defaultBranch) => {
    await changeRunner.drain(workspaceIdForBranch(defaultBranch));
    const key = repositoryKeyOfBranch(defaultBranch);
    await nodeProjection.projectRepository(key).then(afterProjection(key));
  });
  // Every file is in a space: once the spaces are known here, the workspace
  // service refuses a path of a repository that no space holds. (Before
  // that, at the start, nothing a person asks for is answered yet.)
  spaceDirectory.onLoaded(() =>
    workspaceService.onlyInSpaces(
      (workspaceId, repositoryPath) => spaceDirectory.spacePathOf(repositoryKeyOfWorkspaceId(workspaceId), repositoryPath) !== null,
      (workspaceId, repositoryFolder) => {
        const key = repositoryKeyOfWorkspaceId(workspaceId);
        return spaceDirectory.spaces().some((space) => space.repositoryKey === key && space.folder.startsWith(`${repositoryFolder}/`));
      },
    ),
  );
  const releasedPlaces = new ReleasedPlaces(kb, spaceDirectory);
  // Roles are the deployment's, whatever repositories it has.
  const managesSpaces = (email: string): Promise<boolean> => accessControl.holdsCapability(email, 'manage-spaces');
  const spaces: CoreServices['spaces'] = {
    directory: spaceDirectory,
    released: releasedPlaces,
    service: spacesService,
    sync: spaceSync,
    bin: spaceBin,
    projection: nodeProjection,
    nodes: nodeStore,
    files: new SpaceFiles({
      nodes: nodeStore,
      versions: nodeVersions,
      transact: (fn) => db.transaction((tx) => fn(tx)),
      onChanged: (spaceId, _paths, placesChanged) => {
        // The access rules stand on the nodes and are read by path: a node
        // that went, moved or came back leads its path to other rules. Said
        // with the change, for every space: one kept in the database has no
        // commit that would say it later, and the people of one in a
        // repository are not kept waiting for theirs.
        if (placesChanged) accessControl.nodesChanged();
        // A Skills & Tools space: its catalogues read the nodes, so what they
        // kept of it is dropped with the change, not with the commit that
        // follows. Every such space alike, wherever its files are kept.
        const space = spaceDirectory.byId(spaceId);
        if (space?.app === 'skills') {
          toolManualService.invalidate();
          skillService.invalidate();
          pluginIndexService.invalidate();
          pluginLinkIndex.invalidate();
        }
        // Every open file tree of the space's default branch, or of its one
        // branch when it is kept in the database: what it lists is the nodes,
        // and they just changed.
        const branch = space?.repositoryKey ? kb.defaultBranchOfRepository(space.repositoryKey) : databaseSpaceRef(spaceId);
        if (branch !== '') eventBus.emit({ kind: 'fs-tree-changed', workspaceId: workspaceIdForBranch(branch), branch });
      },
      // A space in a repository: its change is queued for git with the node write.
      repositoryOf: (spaceId) => {
        const space = spaceDirectory.byId(spaceId);
        if (!space || space.repositoryKey === null) return null;
        const branch = kb.defaultBranchOfRepository(space.repositoryKey);
        if (branch === '') throw new Error(`the repository "${space.repositoryKey}" of the space "${space.name}" has no default branch yet`);
        return {
          workspaceId: workspaceIdForBranch(branch),
          repositoryId: repositoryRegistry.byKey(space.repositoryKey)?.id ?? null,
          branch,
          folder: space.folder,
        };
      },
      queue: changeQueue,
      queued: (workspaceId) => changeRunner.wake(workspaceId),
      keepBytes: (at, bytes) => draftStoreOf(at.branch).putContent(bytes),
      // Asked for at each write: the storage follows the settings in effect.
      get storage() {
        return fileStorageNow();
      },
    }),
    versions: nodeVersions,
    mayManage: (email) => managesSpaces(email),
    // A space is listed for whoever may read its folder, and for whoever
    // manages spaces.
    maySee: async (email, space) => {
      if (await accessControl.canRead(workspaceIdForBranch(space.defaultBranch), email, space.folder).catch(() => false)) return true;
      // A personal space is listed for whoever its owner lets in, and is not said to exist to anyone else (D118).
      return space.kind !== 'personal' && managesSpaces(email);
    },
    // After the startup phase, which is what gives the first repository its
    // default branch: the first spaces, then the directory. The nodes are
    // not waited for: the first read of a large repository takes a while,
    // and nothing at boot reads them.
    start: async () => {
      await spacesService
        .seedFirstSpaces()
        .catch((err: unknown) => spacesLog.error('the first spaces could not be made; tried again at the next start:', { err }));
      // The load tells its listeners, and the one below brings the nodes along.
      await spaceDirectory.load().catch((err: unknown) => spacesLog.error('the spaces could not be read:', { err }));
      // What an older deployment kept in files that are no longer read, taken over once.
      await importFormerDescription();
    },
    stop: () => nodesFollow.stop(),
  };
  // The spaces were read: at start, and when one was made, changed or
  // removed on any server-worker. Their nodes follow.
  spaceDirectory.onLoaded(() => nodesFollow.spacesChanged());
  // The released catalogues read every Skills & Tools space, and judge each
  // item in the repository that holds it. They are built before the spaces,
  // so they are told here.
  skillService.setSpaces(releasedPlaces);
  toolManualService.setSpaces(releasedPlaces);
  // Two people's tools claiming one secret namespace: the one that declared
  // it first keeps it. The history that says so is that of wherever the file
  // is kept: a repository's commits, or the versions a space kept in the
  // database keeps of it.
  toolManualService.setHistory({
    heldSince: (workspaceId, cataloguePath, holds, movedFrom) => {
      const place = releasedPlaces.of(cataloguePath);
      if (place.space && place.space.repositoryKey === null) {
        return heldSinceInDatabaseSpace({ files: spaces.files, versions: nodeVersions }, place.space.id, place.path, holds);
      }
      return gitService.heldSince(workspaceId, cataloguePath, holds, movedFrom);
    },
  });
  pluginLinkIndex.setSpaces(releasedPlaces);
  pluginLinksService.setSpaces(releasedPlaces);
  pluginIndexService.setSpaces(releasedPlaces);
  marketplaceCompiler.setSpaces(releasedPlaces);
  // And a default branch moved: a commit landed on it (a save, a merge), or
  // its tree was rewritten (a pull, a sync, a recovery). On the worker the
  // change happened on, since the read is an effect and one is enough.
  const defaultBranchMoved = (branch: string): void => {
    if (kb.isDefaultBranch(branch)) nodesFollow.repositoryMoved(repositoryKeyOfBranch(branch));
  };
  fileChangeNotifier.onFilesChanged(({ branch }) => defaultBranchMoved(branch), 'origin-worker');
  eventBus.onEmit((event) => {
    if (event.kind === 'fs-tree-changed' || event.kind === 'git-sync-recovered') defaultBranchMoved(event.branch);
  }, 'origin-worker');
  // Server-scoped MCP editing — the tool page's edit form. One server's truth
  // spans a plugin's mcp.json AND plugin.json extensions block, and this is
  // the ONE writer that rewrites both entries and commits them together (see
  // McpServerEditService).
  const mcpServerEditService = new McpServerEditService(
    workspaceService,
    accessControl,
    toolManualService,
    kb,
    disk,
  );
  mcpServerEditService.setSpaces(releasedPlaces);

  // Plugin provisioning — the one privileged door that brings `Plugins/<name>/`
  // folders into existence (named plugins and personal folders alike). Commits
  // INLINE through the same pipeline the pending-commits worker uses, so the
  // folder's rules are at HEAD before the endpoint answers.
  const pluginProvisionService = new PluginProvisionService(
    workspaceService,
    accessControl,
    accessRules,
    liveSpaces,
    releasedPlaces,
    kb,
    eventBus,
    pluginSource,
    disk,
    state.locks,
  );
  // A space's default branch, as the workspace service reads and changes it:
  // its nodes (build note 22). Whoever goes through the service (the app's
  // routes, plugin creation, starter packs) is on the one write path with
  // the tools. What they read next (the file, the tree, the catalogues) is
  // read from nodes too, so a change answers at once and git follows.
  /** Where a workspace path is in a space, when the workspace is the default branch of the space's repository; else null. */
  const placeOnDefaultBranch = (workspaceId: string, wsPath: string): { spaceId: string; path: string } | null => {
    if (!wsPath.startsWith(`${kbDirName}/`)) return null;
    const branch = branchForWorkspaceId(workspaceId);
    if (!kb.isDefaultBranch(branch)) return null;
    const repoPath = wsPath.slice(kbDirName.length + 1).replace(/\/+$/, '');
    const space = spaceDirectory.spaceHolding(repositoryKeyOfBranch(branch), repoPath);
    if (!space) return null;
    return { spaceId: space.id, path: space.folder === '' ? repoPath : repoPath === space.folder ? '' : repoPath.slice(space.folder.length + 1) };
  };
  /** Who makes a change to the nodes, as its commit names them and as the node keeps them: an id no account has (a stand-in's) is kept as nobody. */
  const changeBy = (author: DraftAuthor) => ({
    author: { name: author.name, email: author.email },
    ...(author.madeBy ? { madeBy: author.madeBy } : {}),
  });
  const accountOf = (author: DraftAuthor): string | null =>
    author.id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(author.id) ? author.id : null;
  // Such a write is committed by the queue's runner: a lock released over it asks for no commit of its own.
  versionControlService.changesFollowTheQueue((workspaceId, wsPath) => placeOnDefaultBranch(workspaceId, wsPath) !== null);
  /** The stored file a node's file is when the file storage holds its bytes (the node keeps their address); null for any other node. */
  const storedFileOfNode = (node: NodeRecord | null): StoredFile | null =>
    node?.spaceId ? followed(fileStorageNow(), node.spaceId, Buffer.from(node.storageUrl ?? '', 'utf-8')) : null;
  /** The bytes of such a node's file; null for any other node. */
  const storedBytesOf = async (node: NodeRecord | null, first?: number): Promise<Buffer | null> => {
    const file = storedFileOfNode(node);
    return file ? fileStorageNow()!.bytesOf(file, first) : null;
  };
  workspaceService.useDefaultBranchContent({
    place: placeOnDefaultBranch,
    spacesOf: (workspaceId) => {
      const branch = branchForWorkspaceId(workspaceId);
      if (!kb.isDefaultBranch(branch)) return [];
      const key = repositoryKeyOfBranch(branch);
      return spaceDirectory
        .spaces()
        .filter((space) => homeKeyOf(space) === key)
        .map((space) => ({
          folder: space.folder,
          kind: async (inside) => {
            if (inside === '') return 'dir';
            const node = await spaces.files.at(space.id, inside);
            return node === null ? null : node.kind === FOLDER_NODE_KIND ? 'dir' : 'file';
          },
          list: async (inside) => {
            const entries = await spaces.files.outline(space.id, inside, false);
            // Something is in it, so it is a folder; with nothing in it, its own node says whether it is one.
            if (entries.length === 0 && inside !== '' && (await spaces.files.at(space.id, inside))?.kind !== FOLDER_NODE_KIND) return null;
            return entries.map((node) => ({ name: node.name, folder: node.kind === FOLDER_NODE_KIND }));
          },
          below: async (inside) =>
            (await spaces.files.outline(space.id, inside, true)).map((node) => ({ path: node.path, folder: node.kind === FOLDER_NODE_KIND })),
          text: async (inside) => (await spaces.files.at(space.id, inside))?.content ?? null,
          size: async (inside) => (await spaces.files.at(space.id, inside))?.sizeBytes ?? null,
          // One byte of a stored file is asked for: a download leaves out one that can no longer be had.
          gone: async (inside) =>
            storedBytesOf(await spaces.files.at(space.id, inside), 1).then(
              () => false,
              (err: unknown) => {
                if (err instanceof StoredFileError) return true;
                throw err;
              },
            ),
          bytes: async (inside) => {
            const node = await spaces.files.at(space.id, inside);
            const stored = await storedBytesOf(node);
            if (stored !== null) return stored;
            const blobId = node?.blobId ?? null;
            return blobId === null ? null : storeObjectsOf(branch).blob(blobId);
          },
        }));
    },
    bytes: async (place) => {
      const node = place.path === '' ? null : await spaces.files.at(place.spaceId, place.path);
      if (!node || node.kind === FOLDER_NODE_KIND) return 'absent';
      if (node.content !== null) return Buffer.from(node.content, 'utf-8');
      const stored = await storedBytesOf(node);
      if (stored !== null) return stored;
      const key = spaceDirectory.byId(place.spaceId)?.repositoryKey ?? null;
      return node.blobId === null || key === null ? null : storeObjectsOf(kb.defaultBranchOfRepository(key)).blob(node.blobId);
    },
    stored: async (place) => storedFileOfNode(place.path === '' ? null : await spaces.files.at(place.spaceId, place.path)),
    makeFolder: (place, author) => spaces.files.makeFolder(place.spaceId, place.path, accountOf(author), changeBy(author)),
    move: (from, to, author) => spaces.files.move(from.spaceId, from.path, to.path, accountOf(author), changeBy(author)),
    together: (place, author, message, make) => spaces.files.change(place.spaceId, changeBy(author), message, make),
    writeBytes: async (place, bytes, author) => {
      await spaces.files.writeBytes(place.spaceId, place.path, bytes, accountOf(author), changeBy(author));
    },
    read: async (place) => {
      const node = place.path === '' ? null : await spaces.files.at(place.spaceId, place.path);
      if (!node) return 'absent';
      return node.content === null ? 'not-text' : { text: node.content };
    },
    kind: async (place) => {
      if (place.path === '') return 'dir';
      const node = await spaces.files.at(place.spaceId, place.path);
      return node === null ? null : node.kind === FOLDER_NODE_KIND ? 'dir' : 'file';
    },
    write: async (place, content, author, expect) => {
      try {
        await spaces.files.write(
          place.spaceId,
          place.path,
          content,
          accountOf(author),
          changeBy(author),
          { ...(expect.failIfExists ? { absent: true } : {}), ...(expect.expectedContent !== undefined ? { content: expect.expectedContent } : {}) },
        );
      } catch (err) {
        const kind = err instanceof NodeRefusedError ? err.payload?.kind : undefined;
        if (kind === 'space-file-exists') return 'exists';
        if (kind === 'space-file-stale') return 'stale';
        throw err;
      }
      return 'written';
    },
    remove: async (place, author) => {
      await spaces.files.remove(place.spaceId, place.path, changeBy(author));
    },
    permanentRemoval: (place) => spaces.files.permanentRemovalOf(place.spaceId, place.path),
  });
  // The history of a file of a space kept in the database is its versions.
  versionControlService.setDatabaseHistory(
    new SpaceFileHistory({
      files: spaces.files,
      versions: nodeVersions,
      people: async (ids) => {
        const found = ids.length === 0 ? [] : await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, [...ids]));
        return new Map(found.map(({ id, name, email }) => [id, { name, email }]));
      },
      git: gitRunner,
    }),
  );
  moveOldPersonalFolderInto = async (space, person) => {
    const moved = await pluginProvisionService.moveOldPersonalFolder(
      { id: person.userId, email: person.email, name: person.fullName },
      space.app,
      async (file, content) => {
        // Moving, not copied: the file keeps the id it had in the old folder.
        await spaces.files.writeMany(space.id, [{ path: file, content, moved: true }], person.userId);
      },
    );
    if (!moved) return;
    if (moved.inTheWay.length > 0) {
      spacesLog.warn(`"${moved.from}" stays where it is: a personal space cannot keep ${moved.inTheWay.join(', ')}.`);
    } else {
      spacesLog.info(`moved ${moved.moved} file(s) from "${moved.from}" into the personal space "${space.name}".`);
    }
  };

  // Pending skills: the other half of the catalog — skills that exist only on
  // an open change request's branch. Built here rather than beside
  // `skillService` because it needs the version-control service, which does not exist
  // that early; it holds no state of its own, so where it is constructed is the
  // only thing the ordering decides.
  const pendingSkillsService = new PendingSkillsService(
    workspaceService,
    accessControl,
    skillService,
    versionControlService,
    kb,
  );

  // The same missing half, for tools: a `.tool` manual or an `mcp.json` server
  // an agent proposes is nowhere in the product until its change request
  // merges. Built here for the same reason — it needs the version-control service —
  // and stateless for the same reason.
  const pendingToolsService = new PendingToolsService(
    workspaceService,
    accessControl,
    toolManualService,
    versionControlService,
    kb,
  );
  // A proposal is a file in a Skills & Tools space, of whichever repository
  // its change request is in, and is named as the catalogue names it.
  const listedInSkillsSpace = (base: string, repoRelPath: string): string | null => {
    const key = repositoryKeyOfBranch(base);
    return spaceDirectory.spaceHolding(key, repoRelPath)?.app === 'skills' ? spaceDirectory.spacePathOf(key, repoRelPath) : null;
  };
  pendingSkillsService.setSpaces(listedInSkillsSpace);
  pendingToolsService.setSpaces(listedInSkillsSpace);

  // Catalog freshness: the skill / tool-manual / plugin-index caches all scan
  // the DEFAULT branch's working tree, and all three go stale on the same
  // events (a commit, a working-tree write, a merge) — as does the access
  // model they are filtered through. Wired in one place so a new way of
  // reaching the default branch cannot refresh two of them and leave the
  // third serving last minute's answer.
  registerCatalogCacheInvalidation({
    eventBus,
    fileChangeNotifier,
    kb,
    catalogs: [toolManualService, skillService, pluginIndexService, pluginLinkIndex],
    spaces: spaceDirectory,
    repositories: repositoryRegistry,
    holdsSkillsSpace: (branch) => spaceDirectory.spaces('skills').some((space) => homeKeyOf(space) === repositoryKeyOfBranch(branch)),
    inSkillsSpace: (branch, workspacePath) => {
      const below = workspacePath.startsWith(`${kbDirName}/`) ? workspacePath.slice(kbDirName.length + 1) : null;
      return below !== null && spaceDirectory.spaceHolding(repositoryKeyOfBranch(branch), below)?.app === 'skills';
    },
  });

  // Admin = the access model's one answer (`isAdmin`): a member of the Admin
  // role, or the deployment owner.
  const adminAccess = new AdminAccessService(
    accessControl,
    // The deployment owner administers accounts and roles even when the roles
    // cannot be read, and whatever the sign-in method: this list is consulted
    // before the roles are, so it holds for SSO too.
    // Required by CoreConfig, hence no empty case.
    [config.adminEmail],
  );

  // The starter-pack question: the pack's own spaces (D126), one commit in
  // each through the same batch write the roles admin uses, the choice kept
  // as a deployment setting. Read by its routes and by `start_session`'s
  // first-run note.
  const starterPackService = new StarterPackService({
    packsDir: config.starterPacksDir,
    kb,
    spaces: {
      list: () => spacesService.list(),
      create: async (request) => {
        const space = await spacesService.create(request);
        if (space.app === 'knowledge') {
          // A starter pack is for the whole team: everyone reads its pages,
          // as everyone may use the plugin it ships.
          const opened = await accessRules.write({ userId: request.createdBy }, (writer) =>
            writer.edit({
              target: { spaceId: space.id, path: '' },
              principal: { kind: 'everyone' },
              next: () => [{ verb: 'read', deny: false }],
              action: 'create',
              verb: 'read',
            }),
          );
          accessControl.rulesChanged([space.id, ...opened.nodeIds]);
        }
        return space;
      },
    },
    workspaceService,
    writeAbsent: async (branch, files, user, message, before) => {
      const workspaceId = workspaceIdForBranch(branch);
      await before();
      const bySpace = new Map<string, Array<{ path: string; content: string; wsPath: string }>>();
      for (const file of files) {
        const place = placeOnDefaultBranch(workspaceId, file.path);
        if (!place) throw new Error(`"${file.path}" is in no space on its default branch, so a starter pack cannot add it`);
        if ((await spaces.files.at(place.spaceId, place.path)) !== null) continue;
        bySpace.set(place.spaceId, [...(bySpace.get(place.spaceId) ?? []), { path: place.path, content: file.content, wsPath: file.path }]);
      }
      for (const [spaceId, group] of bySpace) {
        await spaces.files.writeMany(spaceId, group, user.id, { author: { name: user.name, email: user.email }, message });
      }
      // Nothing waits for git: the pages are in the nodes, where they are read from.
      return [...bySpace.values()].flat().map((file) => file.wsPath);
    },
    adminAccess,
    settings,
    accessControl,
    seedPluginRules: async (workspaceId, user, folder, plugin, shippedAccess) => {
      const space = spaceDirectory.spaceHolding(repositoryKeyOfWorkspaceId(workspaceId), folder);
      if (!space) return;
      const at = { spaceId: space.id, path: space.folder === '' ? folder : folder.slice(space.folder.length + 1) };
      const seeded = await accessRules.write({ userId: user.id }, (writer) => seedFolderRules(writer, at, user, { plugin, isPrivate: false }));
      // The rules the pack ships are brought in as any rules kept in files are.
      const shipped =
        shippedAccess === null
          ? { nodeIds: [] }
          : await importAccessRules(accessRules, await rolesGroups.current(), {
              spaceId: space.id,
              files: [{ path: `${at.path}/access.md`, text: shippedAccess }],
            });
      accessControl.rulesChanged([...seeded.nodeIds, ...shipped.nodeIds]);
    },
    disk,
    pluginLocks: pluginProvisionService,
    events: eventBus,
    // Its own lock: one starter-pack choice at a time, a concern no other
    // service's mutex serialises.
    choosing: new WorkspaceMutex(LOCKS.starterPack, state.locks),
  });

  // In-app update check: lazily compares the running release version against
  // the newest published GitHub release, only when an admin's browser asks —
  // no timers, so a deployment nobody looks at makes zero calls. The flag
  // removes even that (air-gapped deployments; see CoreConfig).
  const updateCheckService = new UpdateCheckService({
    enabled: config.updateCheckEnabled,
    currentVersion: resolveAppVersion(),
  });

  // Secrets Vault: the per-user store of credentials (static API keys + OAuth
  // tokens) that back UTCP tool variables (`${FOO_API_KEY}`). Encrypted at rest
  // with the connector-config key; read only by the `bevel-secrets` variable
  // loader at tool-call time. Swap-seam: `ISecretsVaultService` could later be a
  // client's external secret manager without touching the loader or the tools.
  const secretsVaultService = new DbSecretsVaultService(
    db,
    config.secretsEncKey,
    undefined,
    // Scope-driven resolution: a `.tool`'s declared variable scope decides whether
    // `resolve` reads the shared (admin) row or the caller's own per-user row.
    (key) => toolManualService.scopeOfVariable(key),
  );
  // Register the `bevel-secrets` UTCP variable loader against this vault so any
  // UTCP client can resolve `${VAR}` from the caller's secrets at tool-call
  // time — under this knowledge base's scope, since the loader registry is
  // UTCP's and process-wide while the vault is this graph's.
  const secretsScope = tenantKey ? `${config.tenantId}/${config.dbSchema}` : DEFAULT_SECRETS_SCOPE;
  registerBevelSecretsVariableLoader(secretsVaultService, secretsScope);

  // Deleting ONE tool from its page — the owner's verb, the other end of the
  // promise that made them the owner. Built here because it is the one service
  // that spans both halves of a tool: the definition (a `.tool` file or an
  // mcp.json entry) and the credentials stored under its name, which is why it
  // can only exist once the vault does.
  const toolDeleteService = new ToolDeleteService(
    workspaceService,
    accessControl,
    toolManualService,
    skillService,
    pluginIndexService,
    pluginSource,
    secretsVaultService,
    kb,
    disk,
  );
  toolDeleteService.setSpaces(releasedPlaces);

  // The credential probe: whether a tool's stored credential actually WORKS, as
  // distinct from whether one is stored. Built here — after the vault and the
  // tool catalog — because a probe needs both: the catalog to know what to
  // call, the vault to resolve the credential to call it with. Holds no state
  // and takes no `db`: a verdict is returned to the caller that asked for it and
  // never outlives their page (see `ProbeVerdict`).
  const connectionProbeService = new ConnectionProbeService(toolManualService, secretsVaultService, secretsScope);

  // Zero-config OAuth for bare `type: mcp` `.tool`s: when the remote server
  // demands OAuth (MCP authorization spec), discover its authorization server,
  // dynamically register a public PKCE client, and persist the provider as the
  // shared vault row — the tool catalog then decorates the manual with a
  // synthetic per-user sign-in. Setter-injected: this service needs the vault,
  // which is constructed after the tool-manual service.
  const mcpOAuthDiscovery = new McpOAuthDiscoveryService({
    secretsVault: secretsVaultService,
    redirectUri: `${config.publicBackendUrl}/api/secrets/oauth/callback`,
  });
  toolManualService.setMcpAuthDiscovery(mcpOAuthDiscovery);

  // Least-privilege internal tokens: minted per (workspace, user, scope) by the
  // agents' code-mode clients and by the MCP proxy, verified by the tool-auth
  // middleware below. The signing key is STABLE across processes sharing the
  // deployment env (INTERNAL_TOKEN_SECRET, else derived from JWT_SECRET) so a
  // sibling process — the enterprise routine CLI, a second replica — mints
  // tokens this server verifies. Only a deployment with NO jwtSecret at all
  // falls back to the per-boot random key (single-process smoke setups).
  const internalTokenSecret =
    config.internalTokenSecret ||
    (config.jwtSecret ? deriveInternalTokenSecret(config.jwtSecret) : undefined);
  const internalTokenService = new InternalTokenService({
    prefix: config.internalTokenPrefix,
    secret: internalTokenSecret,
  });

  // GDPR erasure path: admin-driven user deletion. The core service erases the
  // rows it owns; each module contributes its slice as a participant. The
  // vault's runs first: a managed sign-in's tokens are revoked with their
  // provider before the user row goes and the vault rows cascade with it.
  // The port's array is held, never copied (see `CorePorts.erasureParticipants`:
  // the enterprise root fills it AFTER construction) and never written to
  // (a root that rebuilds a graph over the same array would otherwise keep
  // every past graph's vault slice): core's own slices travel beside it.
  const spacesGone = async (spaceIds: readonly string[]): Promise<void> => {
    accessControl.rulesChanged(spaceIds);
    await spaceDirectory.changed();
    await spaceFilesGone(spaceIds);
  };
  const accountErasureService = new AccountErasureService(db, changeRequestReviewService, ports.erasureParticipants ?? [], [
    managedSignInErasure(secretsVaultService),
    // Files in transit: their records are in the shared state and name the account.
    agentTransferErasure([agentUploadStore, agentDownloadStore]),
    // The earlier versions of roles and groups, which list their members.
    principalHistoryErasure(),
    // Their personal spaces, with everything in them.
    personalSpaceErasure({ spaces: spaceStore, principals: principalStore, gone: spacesGone }),
  ]);

  // MCP (remote agent access). ExternalApiKeyService handles connection-key
  // lifecycle. McpService is a GENERIC, STATELESS proxy: per request it
  // reads the caller's catalog (what /api/agent/all-tools answers them) and
  // re-exposes every tool, dispatching calls back through the REST tool
  // surface (so agent logic + metering live there, once). No MCP session is
  // kept, so a restart is invisible to connected clients.
  // Connection keys also come as GitHub-shaped links (`gho_…`, kind
  // `github-link`): the same key, minted by the marketplace facade below when
  // a person connects an account on claude.ai, told apart by its stored kind.
  const externalApiKeyService = new ExternalApiKeyService(
    db,
    config.externalApiKeyPrefix,
    { [GITHUB_LINK_KEY_KIND]: GITHUB_LINK_KEY_SPEC },
    // A key's first use tells its owner's open tabs that the agent arrived.
    eventBus,
  );

  // The facade that lets products which sync marketplaces only from a GitHub
  // Enterprise Server (claude.ai, Cowork) add the per-user marketplace:
  // generated app credentials an Owner registers once, and the connect flow
  // that turns a hexis session into a connection key the product holds.
  // Reuses the MCP flow's signed state and /connect page — see
  // modules/marketplace/github-facade.
  const githubFacadeCredentials = new GitHubFacadeCredentialsService(
    new DbGitHubFacadeCredentialsStore(db, config.secretsEncKey ? new TokenCrypto(config.secretsEncKey) : null),
  );
  const githubFacade = new GitHubFacade({
    credentials: githubFacadeCredentials,
    codes: new DbGitHubFacadeCodeStore(db),
    keys: externalApiKeyService,
    consumers: [CLAUDE_CONSUMER],
    stateSecret: config.jwtSecret,
    publicFrontendUrl: config.publicFrontendUrl,
  });
  // What every connected agent is told at initialize: the admin's own
  // description of the deployment, kept in its settings (D17). One reader,
  // two consumers: the proxy below composes in-process per request; the
  // agent-facing route serves the same composition to the local bridge and
  // the frontend card.
  const agentDescription = new AgentDescription(settings);
  const readPreamble: AgentPreambleReader = agentDescription.reader;
  // A deployment that wrote it into `mcp-description.md` at the root of its
  // repository has that text copied over, once, after the start-up phase
  // (`spaces.start`): the file is read from the repository itself, which
  // that phase has brought up. No working copy is made for it.
  const formerDescription = async (): Promise<string | null> => {
    // Only a deployment from before spaces can have the file.
    if (!firstRepository) return null;
    const listed = await gitRunner.run(kbRepository.dir, ['ls-tree', firstRepository.defaultBranch, '--', PREAMBLE_FILE]).then(
      (ran) => ran.stdout,
      // No such branch yet: a new deployment, which never had the file.
      () => '',
    );
    // A regular file only: a link at this name is not followed, and a folder is no description.
    const blob = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(listed)?.[1];
    return blob ? (await gitRunner.run(kbRepository.dir, ['cat-file', 'blob', blob])).stdout : null;
  };
  importFormerDescription = () =>
    agentDescription
      .importOnce(formerDescription)
      .catch((err: unknown) => logger('agent-instructions').warn('the agent description could not be copied from its former file:', { err }));
  // The guide every agent is told to read first, composed when asked for —
  // the layout and the default branch are read per call, so a name the setup
  // save applies lands without a restart, and the distribution's hook sees
  // every composition.
  // A deployment from before spaces has spaces called after its layout's
  // folders, and the guide's examples name them. Where no space of that name
  // exists (a deployment made since, or one whose first spaces were renamed
  // or removed) an example names a space by its kind.
  const agentGuideSectionsReader: AgentGuideSectionsReader = () => {
    const there = new Set(spaceDirectory.spaces().map((space) => space.name));
    const named = (folder: string, kind: string): string => (there.has(folder) ? folder : kind);
    return agentGuideSections(kb.layout, ports.agentGuide, {
      kbDirName,
      defaultBranch: kb.defaultBranchName,
      namedAs: {
        knowledgeBaseDir: named(kb.layout.knowledgeBaseDir, '<Knowledge space>'),
        skillsDir: named(kb.layout.skillsDir, '<Skills & Tools space>'),
        pluginsDir: named(kb.layout.pluginsDir, '<Skills & Tools space>'),
      },
    });
  };
  const agentGuide: AgentGuideReader = async () => joinGuideSections(await agentGuideSectionsReader());
  // The Audit log. Records through the proxy below (every call an external
  // agent makes), reads keys through the key service so their shape is
  // defined once, and prunes past the retention setting — read per sweep, so
  // a change on the Deployment page applies without a restart.
  const agentAuditService = new AgentAuditService(
    db,
    externalApiKeyService,
    () => retentionDaysFrom(settings.resolve('auditRetentionDays')),
    Date.now,
    botService,
  );
  // The embed surface. It reads files through the workspace service and
  // judges them with the same access resolver the app file page uses, so what
  // a reader may see and change inside a chat is what they may see and change
  // in the app — never a second answer to the same question.
  const embedService = composeEmbedService(
    {
      // The RESOLVED checkout folder, not the env's: `config.kbDirName` is only
      // the environment value, empty on a deployment that took the default or
      // named it in setup, and every path the embed builds starts with it.
      config: { ...config, kbDirName },
      places: releasedPlaces,
      workspaceService,
      accessControl,
      authService,
      versionControlService,
      gitService,
      accountLinks: new AccountLinkService(db),
      // The SAME extension-to-reader registry `read_file` dispatches on, so the
      // embed answer to "is this text, or bytes a renderer fetches?" cannot
      // disagree with what a read of the file returns.
      readers: createFileReaderRegistry(docExtractService),
    },
    // A node-id reference resolves only where a node graph is: the
    // distribution's, when it registers one (`ports.embedNodeIdResolver`).
    ports,
  );
  // The `ui://` view `open_page` carries, with the one origin it may frame:
  // this deployment own public origin.
  const mcpAppService = new McpAppService({ publicFrontendUrl: config.publicFrontendUrl });
  // The file a tool call names as its body, read as the caller on the branch
  // people read: a staged file of theirs, or a knowledge-base file their access
  // lets them read (core's single-path read verdict, asked by their email).
  // A file a tool call answers with, read as `read_file` reads one: the same
  // extension-to-reader registry over the same extractor, and no extraction
  // cache: the file is the other service's, not the knowledge base's, so its
  // text is not kept there and reading it again, or its next part, extracts
  // it again.
  const documentResponseReaders = createFileReaderRegistry(new DocExtractService(null, documentExtractor));
  const fileBodies = fileBodyReader({
    workspaces: workspaceService,
    access: accessControl,
    placeOf: spaceFilePlaces(releasedPlaces, kbDirName),
    kbDirName,
  });
  // The caller's catalog revision, computed once here and handed to both the
  // route that serves it and the MCP endpoint that asks for it on every
  // request. The endpoint calls it as a function: over loopback it was a
  // request the server sent itself, which a busy server failed on its own limit.
  const readCatalogRevision = createCatalogRevisionReader({
    toolManuals: toolManualService,
    skills: skillService,
    resolveUserEmail: async (userId) => (await authService.getUserById(userId))?.email,
    // The views move the revision too: a release that changes a view and no
    // manual would otherwise leave a running local server on the old one.
    mcpApps: mcpAppService,
  });
  // The caller's manual list, shared the same way and for the same reason: the
  // endpoint reads it when it builds a caller's tool surface.
  const readManualList = createManualListReader({
    toolManuals: toolManualService,
    resolveUserEmail: async (userId) => (await authService.getUserById(userId))?.email,
  });
  // The manuals this server reads in process reach a tool client through the
  // `direct-call` protocol, by one function this graph registers, under a
  // name of its own: for the MCP endpoint, and for a deployment (core services).
  const manualInHand = new ManualInHand(registerCallable);
  const mcpService = new McpService(
    {
      // Loopback to our own REST tool surface — 127.0.0.1 (not localhost) to pin
      // IPv4 and dodge resolver ambiguity. The proxy authenticates each call with
      // the caller's own connection key.
      loopbackBaseUrl: config.loopbackBaseUrl ?? `http://127.0.0.1:${config.port}`,
      // Manual namespace + UTCP variable prefix (KNOWLEDGE_BASE_API_URL / …).
      manualName: 'KNOWLEDGE_BASE',
      // Oversized results are saved in the caller's own tmp folder, and read
      // back by ref via `read_file`.
      parkedResults,
      // For the needs-authorization setup link surfaced to external agents.
      publicFrontendUrl: config.publicFrontendUrl,
      readAgentPreamble: readPreamble,
      // The root-folder and platform-file names the shared file rules spell,
      // read per request so a layout the setup save applies lands without a restart.
      kbLayout: () => kb.layout,
      // The branch the shared rules name as the one people read — a getter
      // too, so the name in effect is the one an agent is told. Git's own name:
      // the plain one every space's default branch is passed as.
      defaultBranch: () => kb.defaultBranchName,
      secretsScope,
      // Read at listing time, by when the hints below exist.
      readOnlyOverrides: () => readOnlyHints.overrides(),
      // A tool whose body is declared a file path sends the file's bytes.
      readFileBody: async (userId, ref) => fileBodies.read(await authService.getUserById(userId), ref),
      // A tool whose response is declared a document answers with its text.
      readDocumentResponse: (bytes, name) => documentResponseReaders.readerFor(name).read(bytes, name),
      // Each read below is handed the bearer of the request's loopback
      // identity and resolves it as the route it replaces resolves it: every
      // one of those routes runs `manualAuth`, so with the verifier that
      // middleware runs, built from the same services, when the read is made.
      // (`resolveManualCaller` is made further down; these run per request.)
      // Asked on every request, so answered in process and not over loopback.
      readCatalogRevision: async (bearer) => {
        const caller = await resolveManualCaller(bearer);
        return readCatalogRevision({ userId: caller.userId, connection: caller.connection });
      },
      // Read for every surface build, in process for the same reason.
      readManualList: async (bearer, opts) => {
        const caller = await resolveManualCaller(bearer);
        return readManualList({ userId: caller.userId, connection: caller.connection }, opts);
      },
      // The tools of the manuals this server hosts, discovered the same way:
      // the platform's own, and each inline `.tool`'s.
      readPlatformManual: async (bearer) => {
        const caller = await resolveManualCaller(bearer);
        return readExternalManual({ userId: caller.userId, connection: caller.connection });
      },
      readInlineManual: async (bearer, slug) => {
        const caller = await resolveManualCaller(bearer);
        return readInlineManual({ userId: caller.userId, connection: caller.connection }, slug);
      },
      // The manuals those two read reach the tool client through it.
      manualInHand,
    },
    // Pre-dispatch per-user credential check: the vault answers "has this caller
    // set it?" and the manual catalog answers "which user-scoped vars does this
    // tool need?".
    secretsVaultService,
    toolManualService,
    // Loopback bearer mint for OAuth/JWT requests — their own bearer would
    // 401 at the connection-key/internal-only /api/agent/* hop.
    internalTokenService,
    // Grant reset for broken tool sign-ins. A closure because the
    // provider is constructed just below (it needs nothing from McpService;
    // the binding is only dereferenced at call time, long after boot).
    (bearer) => mcpOAuthProvider.revokeByAccessToken(bearer),
    // Every attributable call lands in the Audit log through this.
    agentAuditService,
    // The views the endpoint serves over resources/read, and the tools that
    // carry them.
    mcpAppService,
  );
  // A changed secret invalidates what the proxy built from the old value for
  // that user (null = shared secret → everyone): remembered manual failures,
  // so a just-repaired credential is retried on the very next request instead
  // of waiting out the failure memo's TTL, and pooled downstream connections.
  //
  // Each server-worker has its own memos and pooled connections, so the
  // change is told to all of them: the worker that stored the secret drops
  // its own before the signal returns, the others on hearing it.
  secretsVaultService.onMutation((changedUserId) => state.signal.publish(SECRETS_CHANGED, { userId: changedUserId }));
  state.signal.on(SECRETS_CHANGED, 'every-worker', ({ userId }) => mcpService.onSecretsChanged(userId));
  // A change of somebody's secrets may have been announced while this worker
  // could not hear: it cannot know whose. Everything it holds that was made
  // from a secret (pooled downstream connections, built tool surfaces) is let
  // go, for every user, and made again from the vault as it is now. Kept, a
  // rotated or removed credential would go on being used here.
  state.signal.onGap(() => mcpService.onSecretsChanged(null));
  // The proxy is the one place a connected server's tools are loaded, so it is
  // the one place their schemas are checked — and the tool catalog is where the
  // people who manage a server read what it found. Setter injection, like the
  // OAuth discovery above: the proxy is constructed after the catalog.
  toolManualService.setHiddenTools(mcpService.hiddenTools);
  // MCP OAuth 2.1 authorization server (our own AS): lets MCP clients with no
  // pre-shared connection key connect via the standard 401 → discovery → DCR →
  // authorize (PKCE) flow. The authorize step routes the browser to /connect
  // where the user configures their tools; the resulting access token resolves
  // to that user in the MCP auth middleware, like a connection key.
  const clientSecretCrypto = config.secretsEncKey ? new TokenCrypto(config.secretsEncKey) : null;
  const mcpOAuthProvider = new BevelOAuthProvider({
    db,
    crypto: clientSecretCrypto,
    stateSecret: config.jwtSecret,
    publicFrontendUrl: config.publicFrontendUrl,
    tokenPrefix: config.mcpOAuthTokenPrefix,
    // An agent connection's first use tells its owner's open tabs the agent arrived.
    events: eventBus,
  });
  // The Deployment page's app registrations: clients with a secret, kept
  // in the provider's tables, registered through the provider's own store.
  const appRegistrationsService = new AppRegistrationsService({
    db,
    crypto: clientSecretCrypto,
    clients: mcpOAuthProvider.clientsStore,
  });
  // RFC 9728 pointer carried on every MCP 401 challenge so OAuth-capable
  // clients discover the AS. Single source of truth for the resource id.
  // Userinfo is stripped for the same reason the server's own copy strips it
  // (see create-core-server.ts): the pointer rides an unauthenticated 401
  // challenge, and a `user:pass@` from PUBLIC_BACKEND_URL must not ride along.
  const mcpResourceUrl = new URL('/api/mcp', config.publicBackendUrl);
  mcpResourceUrl.username = '';
  mcpResourceUrl.password = '';
  const mcpResourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(mcpResourceUrl);
  // Whom a connection made as a bot acts as, resolved on every call by every
  // verifier from the same two sources.
  const connectionIdentities = {
    bots: botService,
    userOf: async (userId: string) => {
      const user = await authService.getUserById(userId);
      return user ? { id: user.id, email: user.email } : null;
    },
  };
  const mcpAuthMiddleware = createMcpAuthMiddleware(
    authService,
    externalApiKeyService,
    mcpOAuthProvider,
    mcpResourceMetadataUrl,
    internalTokenService,
    connectionIdentities,
  );

  // ── Unified tool surface ──────────────────────────────────────────────
  // ONE catalog of self-describing UTCP tools, served as two manuals (external
  // for CI/MCP; internal for our agent's loopback code-mode client) and hosted
  // by each owning module behind shared auth + context utilities. The core
  // server assembles the router (registers tool defs + mounts endpoints). The
  // `internalTokenService` minted above (shared with the agent factories) is
  // the same one the tool-auth middleware verifies internal tokens against.
  const toolRegistry = new ToolRegistry();
  // What MCP clients are told about each platform tool's effect: its write
  // declaration, or an admin's override from the Tools page.
  const readOnlyHints = new ToolReadOnlyHints(toolRegistry, settings);
  // The two manuals this server hosts, as their routes serve them, for the MCP
  // endpoint to read as functions (see `readPlatformManual` above).
  const readExternalManual = createExternalManualReader(
    toolRegistry,
    async (userId) => (await authService.getUserById(userId))?.email,
    readOnlyHints,
  );
  const readInternalManual = createInternalManualReader(
    toolRegistry,
    async (userId) => (await authService.getUserById(userId))?.email,
  );
  const readInlineManual = createInlineManualReader({
    toolManuals: toolManualService,
    resolveUserEmail: async (userId) => (await authService.getUserById(userId))?.email,
  });
  // A draft with no checkout: a writer's changes to it are saves held in the
  // database (`draftSaves`), their content in the shared repository, until
  // the bundler commits them. No checkout is made for them. The agent tools'
  // filesystem, and the app's archive landing.
  const draftWrites: NonNullable<CoreServices['draftWrites']> = {
    writerFor: async (workspaceId, lock, by) => {
      const place = await workspaceService.storeWritePlaceOf(workspaceId);
      if (place) {
        return new StoreLockingFilesystem(place.workspaceDir, lock, {
          repoDir: place.repoDir,
          // The content store of the draft's own repository.
          store: draftStoreOf(branchForWorkspaceId(workspaceId)),
          saves: draftSaves,
          read: place.read,
          review: draftReview,
          stored: storedForDraft,
          placing: placingStoredFile,
          by,
        });
      }
      // A default branch: inside its spaces a read is of the nodes and a
      // change is a change to them, on the one write path (build note 22).
      if (!kb.isDefaultBranch(branchForWorkspaceId(workspaceId))) return null;
      const workspaceDir = await workspaceService.getWorkspacePath(workspaceId);
      const tree = workspaceService.defaultBranchFiles(workspaceId, path.join(workspaceDir, kbDirName));
      if (!tree) return null;
      return new DefaultBranchLockingFilesystem(
        workspaceDir,
        lock,
        {
          inSpace: (wsPath) => workspaceService.changesAsNodes(workspaceId, wsPath),
          kind: (wsPath) => workspaceService.kindAt(workspaceId, wsPath),
          bytes: (wsPath) =>
            workspaceService.readFileBinary(workspaceId, wsPath).catch((err: unknown) => {
              if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
              throw err;
            }),
          write: (wsPath, bytes, author) => workspaceService.writeFileBinary(workspaceId, wsPath, bytes, author),
          remove: (wsPath, author) => workspaceService.deleteFile(workspaceId, wsPath, author),
          makeFolder: (wsPath, author) => workspaceService.createDirectory(workspaceId, wsPath, author),
          move: async (fromWsPath, toWsPath, author) => {
            const from = placeOnDefaultBranch(workspaceId, fromWsPath);
            const to = placeOnDefaultBranch(workspaceId, toWsPath);
            if (!from || !to || from.spaceId !== to.spaceId || from.path === '' || to.path === '') return false;
            await spaces.files.move(from.spaceId, from.path, to.path, accountOf(author), changeBy(author));
            return true;
          },
        },
        tree,
      );
    },
  };
  const resolveToolContext = createToolContextResolver({
    authService,
    workspaceService,
    versionControlService,
    events: eventBus,
    kbDirName: kbDirName,
    creatorAccess,
    draftWrites,
  });
  const writeAccess = ports.writeAccess ?? alwaysWritable;
  // The branch every tool call runs on is resolved by the handler, before the
  // tool. A tool that defaults its branch gets a default branch of the
  // deployment: for a path, any repository's default means the default
  // branch of the repository the path's space is in (`branchInRepository`).
  // None while the deployment has no repository.
  const toolHandlerFactory = createToolHandlerFactory(resolveToolContext, writeAccess, {
    defaultBranch: () => kb.landingBranch,
    // A plain name is in no repository yet: the space of the call's path places it, or opening it answers.
    isMissing: async (branch) => isBranchRef(branch) && (await workspaceService.isBranchMissing(branch)),
    // A plain draft name names one repository. The default branch's plain
    // name means the default branch, which a path's space reads as its own
    // repository's. Anything else is passed on as it came.
    inward: async (name) => {
      if (isBranchRef(name)) return name;
      const found = await workspaceService.branchesNamed(name);
      return found.length === 1 ? found[0]! : name;
    },
  });
  // The same context and connection scope, for a hosted read this process
  // calls as a function (the MCP endpoint's skill reads). The catalog says
  // which tools write: those are refused, as the route's write gates do not
  // run there.
  const inProcessTool = createInProcessToolCaller(resolveToolContext, toolRegistry);
  const toolAuthMiddleware = createToolAuthMiddleware(externalApiKeyService, internalTokenService, authService, mcpOAuthProvider, connectionIdentities);
  const verifyToolToken = createTokenVerifier(externalApiKeyService, internalTokenService, authService, mcpOAuthProvider, connectionIdentities);
  // The same verifier, for a read of a tool route (the skill reads) this
  // process makes as a function.
  const resolveToolCaller = createCallerResolver(verifyToolToken);
  // Every credential kind this server issues — connection keys, internal
  // tokens and app sessions (bearer or cookie) — so a fetch carrying another
  // user's identity of ANY kind is refused the link.
  const agentDownloadFetcher: (req: Request) => Promise<string[]> = createDownloadFetcherIdentifier(
    { verifyToolToken, verifySession: (token) => authService.verifyToken(token) },
    readAuthCookie,
  );
  // Read-only manual endpoints accept the above PLUS a browser JWT, so a
  // logged-in user can browse the catalog with their session. Execution routes
  // keep `toolAuthMiddleware` (no JWT), so a session can read but not invoke.
  const manualAuthMiddleware = createManualAuthMiddleware(externalApiKeyService, internalTokenService, authService, mcpOAuthProvider, connectionIdentities);
  // The verifier that middleware runs, built from the same services, for a
  // read of a manual route (the MCP endpoint's revision, manual list and
  // hosted manuals) this process makes as a function: it accepts what those
  // routes accept, an app session included.
  const resolveManualCaller = createCallerResolver(
    createManualTokenVerifier(externalApiKeyService, internalTokenService, authService, mcpOAuthProvider, connectionIdentities),
  );
  // The two manual routes' answers for a bearer, offered to a deployment as
  // functions so that it never sends this process a request to itself: the
  // bearer resolved as each route's auth resolves it (and, for the internal
  // route, its source rule), an outage answered as that auth answers it, then
  // the route's reader; each answer a copy of the caller's own, within the
  // in-process read limit.
  const resolveManualCallerAsRoute = answerOutageAsManualRoute(resolveManualCaller);
  const readInternalManualForBearer = (bearer: string) =>
    ownCopyWithinLoopTime(
      (async () => {
        const caller = await resolveManualCallerAsRoute(bearer);
        const refused = internalOnlyRefusal(caller);
        if (refused) throw refused;
        return readInternalManual({ userId: caller.userId, connection: caller.connection, scope: caller.scope });
      })(),
    );
  const readExternalManualForBearer = (bearer: string) =>
    ownCopyWithinLoopTime(
      (async () => {
        const caller = await resolveManualCallerAsRoute(bearer);
        return readExternalManual({ userId: caller.userId, connection: caller.connection });
      })(),
    );

  // Recovery-bot identity: a synthetic `recovery-bot@bevel.local` user
  // backing (a) the recovery agent's commit authorship and (b) the
  // `'system'` feedback notice's user_id FK. Idempotent ensure so this
  // is safe to call on every boot.
  const recoveryBot = await ensureRecoveryBotUser(db);

  // Holdable: a move to another repository stops the worker for as long as
  // working copies are being set aside and cloned again, without giving up
  // the lease (see `holdable` in `core/lifecycle.ts`).
  // A draft with no checkout: its saves held in the database become one commit
  // per person on the draft, published, once its oldest is older than the
  // bundling window (`KB_SAVE_BUNDLE_WINDOW_MS`, three minutes by default).
  // Each person's commit is announced by the git service, as a save's is, as that person.
  // With `KB_DRAFT_MIRROR_INTERVAL_MS` set (a second or more), a draft with no
  // checkout is moved in the shared repository and pushed to the remote
  // after: one push for every draft that is ahead, on that interval. Unset,
  // each bundle, merge and restore pushes inside its own operation, as before.
  const mirrorEvery = mirrorIntervalMs(process.env.KB_DRAFT_MIRROR_INTERVAL_MS);
  // A mirror is of ONE repository (its refs, its remote): each repository has
  // its own, made when a draft of it is first moved. A draft is named to it,
  // and by it, by its branch reference.
  const draftMirrorOf =
    mirrorEvery === null
      ? null
      : perRepository(
          kbRepositories,
          (repository) =>
            new DraftMirror({
              runner: gitRunner,
              repoDir: repository.dir,
              repositoryKey: repository.key,
              bot: { name: recoveryBot.name, email: recoveryBot.email },
              // A draft is marked ahead as the repository's fetch of every branch runs: one at a time, never beside it.
              exclusive: (op) => repository.besideFetch(op),
              // A draft that cannot be pushed until a person acts is told to its people as a failed share is; its push landing clears it.
              stuck: ({ branch, reason }) => versionControlService.noteBundleFailed(workspaceIdForBranch(branch), branch, new Error(reason)),
              pushed: (branches) => {
                for (const branch of branches) versionControlService.noteBundlePublished(workspaceIdForBranch(branch), branch);
              },
              // Commits pushed to the draft on the remote, merged in here: their files landed on it, as the server's.
              merged: ({ branch, paths }) => gitService.reportBundleLanded(workspaceIdForBranch(branch), branch, recoveryBot, paths),
            }),
        );
  /** The first repository's mirror: what `CoreServices.draftMirror` has always been. */
  const draftMirror = draftMirrorOf ? draftMirrorOf.of(kbRepository) : null;
  if (draftMirrorOf && draftMirror) {
    mirrorOfRepository = (repository) => draftMirrorOf.of(repository);
    gitService.mirrorDraftsWith(draftMirrorOf);
    const beside = {
      exclusions: () => draftMirror.exclusions(),
      fetched: async () => void (await draftMirror.heal()),
      around: <T>(fetch: () => Promise<T>) => kbRepository.besideFetch(fetch),
    };
    kbRepository.fetchBesideMirror(beside);
    // A full clone from before working copies shared a repository: only the first repository ever had one.
    workspaceService.fetchBesideMirror(beside);
  }
  // The remote's webhook (`POST /api/sync`) brings the branches with no
  // checkout up to it too: one fetch for them all, and a draft ahead here is
  // brought together with what was pushed to it there. Each repository is
  // synced with its own remote; a branch named is synced in its own.
  const branchSyncOf = perRepository(
    kbRepositories,
    (repository) =>
      new StoreBranchSync({
        runner: gitRunner,
        repoDir: repository.dir,
        repositoryKey: repository.key,
        // One that STARTS now: a fetch already under way may have asked the remote before the push the caller is telling of.
        fetch: () => repository.fetch({ maxAgeMs: 0, fetchedSince: fetchInstant() }),
        mirror: draftMirrorOf ? draftMirrorOf.of(repository) : null,
        moved: (branch) => eventBus.emit({ kind: 'fs-tree-changed', workspaceId: workspaceIdForBranch(branch), branch }),
      }),
  );
  kbSyncService.syncBranchesWithoutCheckoutWith(
    new EveryRepositoryBranchSync(() => branchSyncOf.all().map(({ repository, value }) => ({ repositoryKey: repository.key, sync: value }))),
  );
  /** A repository's default branch, as a branch reference; `''` when it is not known. */
  const defaultBranchRefOf = (repository: IKbRepository): string =>
    kb.defaultBranchOfRepository(repository.key);
  // A bundler is over ONE repository too: its folder, its default branch, its mirror.
  const draftBundlerOf = perRepository(kbRepositories, (repository) => new DraftBundler({
    saves: draftSaves,
    runner: gitRunner,
    repoDir: repository.dir,
    ...(draftMirrorOf ? { mirror: draftMirrorOf.of(repository) } : {}),
    // What the draft's reads follow: a save is weighed against it (see `DraftBundler`).
    // The default branch of the draft's own repository, never the first one's.
    defaultBranch: {
      name: () => gitBranchOf(defaultBranchRefOf(repository)),
      head: async () => {
        const ref = defaultBranchRefOf(repository);
        return ref ? workspaceService.defaultBranchHead(ref) : null;
      },
    },
    // A bundle that fails is told to the draft's people, as a checkout's failed push is; the next one that lands clears it.
    failed: ({ workspaceId, branch, err }) => versionControlService.noteBundleFailed(workspaceId, branch, err),
    // With a mirror a bundle that landed is not on the remote yet: the mirror says when it is.
    published: ({ workspaceId, branch }) => {
      if (!draftMirror) versionControlService.noteBundlePublished(workspaceId, branch);
    },
    landed: ({ workspaceId, branch, paths, authorEmail }) => {
      void authService.getUserByEmail(authorEmail).then(
        (byUser) => {
          // An address with no account (erased since the save) has no one for a reaction to act as.
          if (byUser) gitService.reportBundleLanded(workspaceId, branch, byUser, paths);
        },
        (err: unknown) => {
          logger('draft-bundler').warn(`${branch}: the author of a landed bundle could not be looked up, so nothing reacts to it:`, { err });
        },
      );
    },
  }));
  // Each draft is bundled in its own repository; the window's pass goes over the drafts of all of them.
  const draftBundler = new EveryRepositoryBundler({ saves: draftSaves, of: (branch) => draftBundlerOf(branch) });
  versionControlService.bundleDraftsWith({
    bundle: async (workspaceId, branch) => {
      // Every save becomes a commit (`settle`): a request opened or applied, a merge, a draft forked from
      // this one all act on the draft's commits, and a save left waiting would be left out of them.
      const outcome = await draftBundler.bundle(workspaceId, branch, { settle: true });
      // The draft's branch is not there to commit on, and its saves are still
      // only saves: what was asked for would go ahead without them.
      if (outcome.kind === 'no-branch') {
        throw new VersionControlDomainError(`"${branch}" holds saved changes, but its branch could not be found to commit them on. Nothing was done; try again.`, 409, { kind: 'branch-busy', branch });
      }
    },
    pending: async (workspaceId) => (await draftSaves.savesOf(workspaceId)).length > 0,
    writesToStore: (workspaceId) => workspaceService.writesToStore(workspaceId),
    savedPaths: async (workspaceId) => (await draftSaves.savesOf(workspaceId)).map((s) => s.path),
  });
  // With its saves in the store, a draft with no checkout is read over the default branch as it stands now.
  // The default branch of the draft's own repository, and commits made in that repository.
  workspaceService.readDraftsOverDefaultBranch(perRepository(kbRepositories, (repository) => new FloatingReads(gitRunner, repository.dir)));
  // And searched there: the default branch's folder, with the files the draft reads differently kept beside the repository, outside the workspaces root.
  workspaceService.searchDraftsIn(new DraftSearchFolders(path.join(config.backupsRoot, '.draft-search')));
  // A person's writes to a draft with no checkout (the app's routes) are saves too, as the agent's are.
  workspaceService.writeDraftsToStoreWith({ store: draftStoreOf, saves: draftSaves, review: draftReview, stored: storedForDraft, placing: placingStoredFile });
  workspaceService.bundleSavesBeforeCheckoutWith(async (workspaceId, branch) => {
    // A checkout reads no save: every one becomes a commit now (`settle`).
    await draftBundler.bundle(workspaceId, branch, { settle: true });
  });
  const draftBundleWorker = new DraftBundleWorker(draftBundler, bundleWindowMs(process.env.KB_SAVE_BUNDLE_WINDOW_MS));
  // One pass pushes what is ahead in every repository, each to its own remote;
  // one that cannot be reached is logged and does not keep the others waiting.
  const everyMirror = {
    pushDue: async () => {
      const pass: MirrorPass = { pushed: [], waiting: [], stuck: [] };
      for (const { repository, value } of draftMirrorOf?.all() ?? []) {
        try {
          const own = await value.pushDue();
          pass.pushed.push(...own.pushed);
          pass.waiting.push(...own.waiting);
          pass.stuck.push(...own.stuck);
        } catch (err) {
          logger('draft-mirror').warn(`a mirror pass of the repository "${repository.key}" failed; the next one tries again`, { err });
        }
      }
      return pass;
    },
  };
  const bundling = draftMirrorOf ? alongside(draftBundleWorker, new DraftMirrorWorker(everyMirror, mirrorEvery!)) : draftBundleWorker;
  const leased = holdable(bundling);
  // Held on EVERY server-worker, not this one alone: the worker asked to
  // move the repository is usually not the one draining the queue, so it
  // takes the commit-worker lease over first (see `commitsHeldAcrossWorkers`).
  // Reaches forward to the lease loop, which is made once nothing after it
  // can throw.
  const whileCommitsHeld = commitsHeldAcrossWorkers({
    worker: leased,
    lease: () => commitWorker,
    signal: state.signal,
  });

  // SSO providers. The array REFERENCE is shared with the caller's port — an
  // overlay pushes its own plugins into it after construction (they mount when
  // the server is built, later). Core contributes the generic OIDC provider.
  const authProviders = ports.authProviders ?? [];
  // Registered unconditionally and resolved through settings on every use, so
  // an admin can configure SSO from the setup screen — or change it — without
  // a restart; the provider advertises itself only while the configuration is
  // complete. Env still wins, so a deployment that sets these keeps behaving
  // exactly as it did.
  authProviders.push(
    new OidcAuthProvider({
      settings: () => oidcSettingsFrom(settings),
      publicBackendUrl: config.publicBackendUrl,
      publicFrontendUrl: config.publicFrontendUrl,
      cookieSecure: authCookieSecure(config.publicBackendUrl),
      // A real sign-in proves the values that sign-in used. Recorded against
      // those — under their own key — so it says nothing about any saved
      // since, and cannot overwrite what was recorded about them.
      onSignedIn: async ({ issuerUrl, clientId, clientSecret }) => {
        const credentials = { issuerUrl, clientId, clientSecret };
        if ((await settings.oidcVerificationOf(credentials)) === 'verified') return;
        await settings.recordOidcVerification('verified', credentials);
      },
    }),
  );

  // A role or a group changed: every server-worker has dropped its copy (the
  // signal), and every open browser is told to ask again for what it shows
  // of them (who may read what, the admin pages, the menu).
  rolesGroups.onChanged(() => eventBus.emit({ kind: 'roles-groups-changed' }));

  // Writer factory for an overlay-provided directory source: every
  // provisioning burst saves the directory's groups as the deployment's
  // synced groups (debounced), as the sync bot, and records that groups come
  // from the directory. Core itself ships no directory integration, so
  // nothing is constructed here until an overlay brings a source.
  const createSyncedGroupsMaterializer = async (
    source: SyncedGroupsSource,
    opts?: { debounceMs?: number; log?: (message: string) => void },
  ): Promise<SyncedGroupsWriter> => {
    const bot = await ensureDirectorySyncBot(db);
    return new SyncedGroupsWriter({
      source,
      rolesGroups,
      bot,
      debounceMs: opts?.debounceMs,
      log: opts?.log ?? ((message) => logger('directory-sync').warn(message)),
    });
  };
  // Groups — the "who you are" principal sets. Making and changing manual
  // groups, the refusals in directory mode, and the switch to directory
  // groups the directory connect flow drives.
  const groupsAdminService = new GroupsAdminService(rolesGroups, accessControl, accessRules);
  // The nodes that are in no space and are addressed `Nodes/<Kind>/<id>`:
  // roles and groups are the first two kinds. An agent reads and writes
  // them with the file tools (`workspace/node-address-tools.ts`).
  const nodeKinds = new AddressableKinds();
  for (const kind of principalNodeKinds({ rolesGroups, accessControl, groups: groupsAdminService })) nodeKinds.register(kind);
  // Account deletion's optional half: the erased address out of every access
  // rule and out of roles and groups. The deployment owner is never removed
  // this way.
  const userAccessRemovalService = new UserAccessRemovalService(rolesGroups, accessRules, accessControl, liveSpaces, [config.adminEmail]);

  // THE LAST THING STARTED, once everything above is built: the lease loop
  // is the one piece of this function that keeps running on its own, and a
  // throw anywhere after it would leave a loop holding — or forever asking
  // for — this knowledge base's lock with no graph to stop it. Single-tenant
  // never noticed (the process exited with the throw); a host that retries
  // an activation would. Not `start()`: the worker runs only while this
  // process holds the commit-worker lease. On a redeploy the outgoing
  // container still holds it, so this one serves requests and declines to
  // drain until that one exits; then it takes the lease and starts. Two
  // processes draining one shared clone volume is the failure this prevents
  // — see `core/lifecycle.ts`.
  const commitWorker = holdCommitWorkerLease(new AdvisoryLease(db, AdvisoryLock.CommitWorker, { tenantKey }), leased, {
    // The lease is given up only once the `once` jobs this worker was
    // running under it have ended: the next holder starts them at once.
    followersEnded: () => state.jobs.onceRunsEnded(),
  });
  // The same lease decides which server-worker runs the jobs declared `once`.
  state.lease.attach(commitWorker);

  // The jobs the modules declared, handed to the one runner: each module says
  // what its work is and whether every server-worker may run it or one must;
  // which worker that is, is this runner's business (the lease above). THE
  // list of what runs on a timer or at start. Nothing runs yet: `startCore`
  // starts the runner once the graph is up.
  for (const job of [
    ...workspaceService.jobs(),
    ...agentUploadStore.jobs(),
    ...agentDownloadStore.jobs(),
    ...versionControlService.jobs(),
    ...spaceSync.jobs(),
    ...changeRunner.jobs(),
    ...spaceBin.jobs(),
    ...accessMirror.jobs(),
  ]) {
    state.jobs.register(job);
  }

  return {
    config,
    db,
    state,
    gitRunner,
    draftMirror,
    draftMirrorOf,
    draftWrites,
    commitWorker,
    whileCommitsHeld,
    startupRetry: null,
    tenantKey,
    secretsScope,
    disk,
    mcpServerEditService,
    toolDeleteService,
    workspaceService,
    kbStartupRunner,
    githubApp,
    settings,
    kb,
    kbDirName,
    parkedResults,
    agentUploadStore,
    agentDownloadStore,
    patternMatcher,
    agentDownloadFetcher,
    documentExtractor,
    docExtractService,
    accessControl,
    creatorAccess,
    changeGate,
    routineWritePolicy,
    skillService,
    pendingSkillsService,
    toolManualService,
    pendingToolsService,
    readAgentPreamble: readPreamble,
    agentDescription,
    agentGuide,
    agentGuideSections: agentGuideSectionsReader,
    pluginIndexService,
    pluginProvisionService,
    starterPackService,
    accessRules,
    accessMutation,
    accessRequests,
    pluginLinkIndex,
    botService,
    pluginLinksService,
    pluginRenameService,
    marketplaceCompiler,
    marketplaceRepo,
    githubFacade,
    githubFacadeCredentials,
    authService,
    accountHooks,
    authMiddleware,
    accountErasureService,
    gitService,
    pullRequestService,
    diffService,
    changeRequestReviewService,
    fileLockService,
    versionControlService,
    changeRequestHooks,
    changeRequestMirror,
    kbSyncService,
    spaces,
    eventBus,
    fileChangeNotifier,
    recoveryBot,
    changeQueue,
    adminAccess,
    rolesGroups,
    nodeKinds,
    groupsAdminService,
    userAccessRemovalService,
    createSyncedGroupsMaterializer,
    updateCheckService,
    secretsVaultService,
    connectionProbeService,
    externalApiKeyService,
    internalTokenService,
    embedService,
    mcpAppService,
    readCatalogRevision,
    readManualList,
    readExternalManual,
    readInlineManual,
    readInternalManual,
    readInternalManualForBearer,
    readExternalManualForBearer,
    manualInHand,
    mcpService,
    mcpAuthMiddleware,
    mcpOAuthProvider,
    appRegistrationsService,
    mcpResourceMetadataUrl,
    agentAuditService,
    toolRegistry,
    readOnlyHints,
    toolAuthMiddleware,
    manualAuthMiddleware,
    toolHandlerFactory,
    inProcessTool,
    resolveToolCaller,
    writeAccess,
    // Server-time seams — defaults here; the enterprise overlay overwrites
    // (or, for the array, pushes into) these after construction.
    sessionSink: ports.sessionSink ?? new UuidSessionSink(),
    managedSignIns: ports.managedSignIns ?? null,
    usageMeter: ports.usageMeter ?? unmeteredLlmUsage,
    authProviders,
  };
}

/** Two workers run as one, for the lease: started together, stopped together. */
function alongside(a: LeasedWorker, b: LeasedWorker): LeasedWorker {
  return {
    start() {
      a.start();
      b.start();
    },
    async stop() {
      await Promise.all([a.stop(), b.stop()]);
    },
  };
}
