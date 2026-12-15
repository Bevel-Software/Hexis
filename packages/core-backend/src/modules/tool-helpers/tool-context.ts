import type { LocalFilesystem } from '@mastra/core/workspace';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import { ReadOnlyFilesystem } from '../kb-fs/index.js';
import type { ICreatorAccess } from '../access-model/index.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { LockingFilesystemContext } from '../kb-fs/index.js';
import { assertBranchProvided } from '../../shared/domain-errors.js';
import { branchForWorkspaceId, workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { VersionControlEventBus } from '../version-control/index.js';
import type { AuthService } from '../auth/index.js';
import { ToolError, type ToolContext } from './tool.contract.js';
import { actingUser, type ToolAuth } from '../tool-auth/index.js';
import { NOT_AVAILABLE_TO_CONNECTION, connectionOf } from '../agent-scope/index.js';

export interface ToolContextDeps {
  authService: AuthService;
  workspaceService: WorkspaceService;
  versionControlService: IVersionControlService;
  events: VersionControlEventBus;
  /** The name of the repository's folder in a workspace. */
  kbDirName: string;
  /**
   * Creator read-grant planner, threaded into the LockingFilesystem so agent
   * creations in unreadable spots stay visible to the driving user (see
   * `modules/access/creator-access`).
   */
  creatorAccess: ICreatorAccess;
  /**
   * Saves of a draft with no checkout, held in the database until a bundle
   * commits them: where its writes land (`StoreLockingFilesystem`). Absent,
   * a tool call on a draft fails, a read as well as a write: a draft has no
   * working copy, and none is made ("… is a draft: it has no working copy on disk").
   */
  draftWrites?: {
    /**
     * The lock-aware filesystem of the draft `workspaceId` when it has no
     * checkout (`StoreLockingFilesystem`, built by the composition root), or
     * null when its checkout decides.
     */
    writerFor(workspaceId: string, lock: LockingFilesystemContext): Promise<LocalFilesystem | null>;
  };
}

export type ResolveToolContext = (
  auth: ToolAuth,
  abortSignal: AbortSignal,
  sessionId?: string,
) => Promise<ToolContext>;

/**
 * Build the per-call `ToolContext` from a verified `ToolAuth`. Identity (user,
 * scope, source) is resolved up front; the WORKSPACE is resolved on demand by
 * `getFilesystem(branch)` and cached per branch. Internal and external callers
 * are identical — the credential is identity-only, so the workspace always comes
 * from the `branch` the tool passes (`getOrCreateForUser` clones the per-branch
 * workspace if needed). A tool that never touches the KB never calls
 * `getFilesystem`, so it resolves no workspace. Writes through the
 * LockingFilesystem auto-commit+push as `user`. Framework-agnostic — never reads
 * a request body; `branch` arrives as an explicit argument from the tool.
 */
export function createToolContextResolver(deps: ToolContextDeps): ResolveToolContext {
  return async function resolveToolContext(auth, abortSignal, sessionId) {
    // A connection that loads nothing (made as a bot that cannot be used, or
    // that its maker may no longer act as) is refused HERE, before anything is
    // loaded for it. Every caller of a tool builds its context through this
    // one resolver: the hosted routes and a plugin's own endpoint through
    // `validateToken` alike. Such a connection keeps the person as its
    // identity only so its refusal can be told; nothing runs as them.
    const connectionScope = connectionOf(auth);
    if (!connectionScope.loadsAnything()) {
      throw new ToolError(connectionScope.describe() ?? 'This connection loads nothing.', 403, { code: NOT_AVAILABLE_TO_CONNECTION });
    }
    // A connection made as a bot acts as the bot's row; what it writes, opens
    // and merges also names the person who made the connection.
    const acting = await actingUser((id) => deps.authService.getUserById(id), auth);
    if ('refused' in acting) throw new ToolError(acting.refused, 401);
    const { user } = acting;

    const fsCache = new Map<string, LocalFilesystem>();
    const getFilesystem = async (branch: string): Promise<LocalFilesystem> => {
      // THE choke point: every knowledge-base tool resolves its workspace
      // through here, and a `call_tool_chain` call reaches the very same route
      // over loopback — so refusing a branch-less call here refuses it on both
      // paths at once, with no per-tool guard to keep in step.
      //
      // Before ANY workspace work, because both things downstream do with this
      // value are wrong when it is absent: `getOrCreateForUser` defaults a
      // missing branch to the deployment's default (protected) branch, so an
      // omitted argument would silently act on `main`; and a present-but-absent
      // value like the string "undefined" goes to `workspaceIdForBranch`, which
      // makes it a workspace directory of that name and then tries to clone a
      // branch nobody ever pushed. Failing closed here means no workspace is
      // created and no clone is attempted.
      assertBranchProvided(branch);
      const cached = fsCache.get(branch);
      if (cached) return cached;
      // A draft with no checkout: its writes are saves held in the database
      // and its reads are of the repository with its saves; no checkout is made.
      if (deps.draftWrites) {
        const workspaceId = workspaceIdForBranch(branch);
        const fromStore = await deps.workspaceService.storeWritePlaceOf(workspaceId);
        const storeFs: LocalFilesystem | null = !fromStore
          ? null
          : auth.scope === 'write'
            ? await deps.draftWrites.writerFor(workspaceId, {
                versionControl: deps.versionControlService,
                workspaceId,
                branch: branchForWorkspaceId(workspaceId),
                user,
                kbDirName: deps.kbDirName,
                creatorAccess: deps.creatorAccess,
              })
            : await fromStore.read.reader();
        if (storeFs) {
          fsCache.set(branch, storeFs);
          return storeFs;
        }
      }
      const ws = await deps.workspaceService.getOrCreateForUser(user, branch);
      const workspaceId = ws.id;
      const basePath = await deps.workspaceService.getWorkspacePath(workspaceId);
      const lock = {
        versionControl: deps.versionControlService,
        workspaceId,
        branch: branchForWorkspaceId(workspaceId),
        user,
        kbDirName: deps.kbDirName,
        creatorAccess: deps.creatorAccess,
      };
      const fs =
        auth.scope === 'write'
          ? // A default branch answers its own: inside a space its changes are changes to the nodes.
            // With no writer the branch is the default branch of a repository
            // that has no space: nothing can be written there, so it is read only.
            ((await deps.draftWrites?.writerFor(workspaceId, lock)) ?? new ReadOnlyFilesystem({ basePath, contained: true }))
          : new ReadOnlyFilesystem({ basePath, contained: true });
      fsCache.set(branch, fs);
      return fs;
    };

    const readCache = new Map<string, LocalFilesystem>();
    const getReadFilesystem = async (branch: string): Promise<LocalFilesystem> => {
      assertBranchProvided(branch);
      // A checkout this call already opened (a write made it) is read, as is any checkout.
      const opened = fsCache.get(branch);
      if (opened) return opened;
      const cached = readCache.get(branch);
      if (cached) return cached;
      const fromStore = await deps.workspaceService.readOnlyFilesystemFromStore(workspaceIdForBranch(branch));
      if (!fromStore) return getFilesystem(branch);
      readCache.set(branch, fromStore);
      return fromStore;
    };

    return {
      user,
      scope: auth.scope,
      connectionScope,
      source: auth.source,
      tokenId: auth.tokenId,
      // For `internal` callers the signed token claim is the ONLY trustworthy
      // session: honoring a body value would let one per-run token switch to a
      // fresh `sessionId` and shed its accumulated touched-set. The body path is
      // only for `external`/`session` callers, whose token carries no claim and
      // whose `sessionId` is injected by the MCP proxy's continuity convention.
      sessionId: auth.source === 'internal' ? auth.sessionId : sessionId ?? auth.sessionId,
      // Only a trusted internal token conveys a focused branch; an external
      // caller (connection key / MCP proxy) never does and must name the branch
      // on every workspace tool. So a tool's focused-branch fallback is confined
      // to the in-process agent — external calls keep failing closed on a missing
      // branch, exactly as the required-branch contract demands.
      focusedBranch: auth.source === 'internal' ? auth.focusedBranch : undefined,
      abortSignal,
      workspaceService: deps.workspaceService,
      versionControlService: deps.versionControlService,
      events: deps.events,
      getFilesystem,
      getReadFilesystem,
    };
  };
}
