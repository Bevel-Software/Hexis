import fs from 'node:fs/promises';
import path from 'node:path';
import type { LocalFilesystem } from '@mastra/core/workspace';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import { LockingFilesystem, ReadOnlyFilesystem } from '../kb-fs/index.js';
import type { WriteValidator } from '../kb-fs/index.js';
import {
  makeAgentRolesYamlWriteValidator,
  ROLES_YAML_BASENAME,
} from '../access-model/index.js';
import type { ICreatorAccess, GroupsIndex } from '../access-model/index.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { LockingFilesystemContext } from '../kb-fs/index.js';
import { isAbsence } from '../../shared/fs.contract.js';
import { assertBranchProvided } from '../../shared/domain-errors.js';
import { branchForWorkspaceId, workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { VersionControlEventBus } from '../version-control/index.js';
import type { AuthService } from '../auth/index.js';
import { ToolError, type ToolContext } from './tool.contract.js';
import type { SkillWriteGate } from '../skills/index.js';
import { actingUser, type ToolAuth } from '../tool-auth/index.js';
import { NOT_AVAILABLE_TO_CONNECTION, connectionOf } from '../agent-scope/index.js';

export interface ToolContextDeps {
  authService: AuthService;
  workspaceService: WorkspaceService;
  versionControlService: IVersionControlService;
  events: VersionControlEventBus;
  /** KB dir name — used to recognise (and validate) writes to `roles.yaml`. */
  kbDirName: string;
  /**
   * Creator read-grant planner, threaded into the LockingFilesystem so agent
   * creations in unreadable spots stay visible to the driving user (see
   * `modules/access/creator-access`).
   */
  creatorAccess: ICreatorAccess;
  /**
   * The resolver's active-group-source loader (`loadActiveGroups` in
   * `modules/access`), injected so an agent's `roles.yaml` write adding a
   * `- group:<Name>` entry is checked against the groups on that branch.
   * Absent → group entries go unchecked.
   */
  loadActiveGroups?: (
    read: (filename: string) => Promise<string | null>,
  ) => Promise<{ groups: GroupsIndex; sourceFile: string; health: { ok: boolean } }>;
  /**
   * Saves of a draft with no checkout, held in the database until a bundle
   * commits them: where its writes land (`StoreLockingFilesystem`). Absent,
   * a write to such a draft makes its checkout first, as before.
   */
  draftWrites?: {
    /**
     * The lock-aware filesystem of the draft `workspaceId` when it has no
     * checkout (`StoreLockingFilesystem`, built by the composition root), or
     * null when its checkout decides.
     */
    writerFor(workspaceId: string, lock: LockingFilesystemContext): Promise<LocalFilesystem | null>;
  };
  /** The Agent Skills write gate, shared with every other write boundary. */
  skillWriteGate?: SkillWriteGate;
  /**
   * The caller's read verdict on one KB-relative path (`AccessControl.canRead`).
   * Bound into the skill write validator so an agent writing a resource into
   * a skill they may not READ is refused generically, never with that
   * skill's diagnostics. Absent (tests): no read filtering.
   */
  canRead?: (workspaceId: string, userEmail: string, kbRelativePath: string) => Promise<boolean>;
}

/** A file's text, or null when it does not exist. Any other failure throws. */
async function readTextIfExists(absolutePath: string): Promise<string | null> {
  try {
    return await fs.readFile(absolutePath, 'utf-8');
  } catch (err) {
    if (isAbsence(err)) return null;
    throw err;
  }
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

    const { loadActiveGroups } = deps;
    const validatorCache = new Map<string, WriteValidator>();
    /**
     * The agent's pre-disk `roles.yaml` gate for `branch`'s workspace
     * (cached): refuses a write that would leave the file unparseable (an
     * app-wide admin lockout), that creates a role, or that adds a
     * `- group:` entry naming no group — agents manage membership; roles are
     * pre-set. ONE gate for every agent write to the workspace: the file
     * tools take it before a byte lands, and `update_branch` takes it for a
     * resolution's content before the merge.
     */
    const getWriteValidator = async (branch: string): Promise<WriteValidator> => {
      assertBranchProvided(branch);
      const cached = validatorCache.get(branch);
      if (cached) return cached;
      // A draft with no checkout is read now from the repository with its
      // saves; any other from its checkout, made if it is missing.
      const fromStore = deps.draftWrites ? await deps.workspaceService.storeWritePlaceOf(workspaceIdForBranch(branch)) : null;
      let readAt: (file: string) => Promise<string | null>;
      let candidateWorkspaceDir: string;
      if (fromStore) {
        readAt = async (file) => {
          try {
            return await (await fromStore.read.files()).readTextFile(path.join(fromStore.repoDir, file));
          } catch (err) {
            if (isAbsence(err)) return null;
            throw err;
          }
        };
        candidateWorkspaceDir = fromStore.workspaceDir;
      } else {
        const ws = await deps.workspaceService.getOrCreateForUser(user, branch);
        const basePath = await deps.workspaceService.getWorkspacePath(ws.id);
        readAt = (file) => readTextIfExists(path.join(basePath, deps.kbDirName, file));
        candidateWorkspaceDir = basePath;
      }
      const validator = makeAgentRolesYamlWriteValidator(
        deps.kbDirName,
        () => readAt(ROLES_YAML_BASENAME),
        loadActiveGroups &&
          (async () => {
            // A source that exists but cannot be read leaves group entries
            // unchecked rather than refusing every one.
            const active = await loadActiveGroups((file) => readAt(file));
            return active.health.ok ? active : null;
          }),
      );
      // The Agent Skills write gate, composed with the roles.yaml gate: an
      // agent write may not leave a skill folder with a SKILL.md that fails
      // the Agent Skills standard. Enclosing on-disk skills are authorized
      // against the agent's user before they are read, so a caller without
      // read access gets only the generic refusal.
      const skillValidator = deps.skillWriteGate?.writeValidator(
        candidateWorkspaceDir,
        'The agent write',
        deps.canRead ? (rel) => deps.canRead!(workspaceIdForBranch(branch), user.email, rel) : undefined,
      );
      const composed: WriteValidator = skillValidator
        ? async (p, c) => {
            await skillValidator(p, c);
            await validator(p, c);
          }
        : validator;
      if (skillValidator) {
        composed.appliesTo = (p) => skillValidator.appliesTo?.(p) === true || (validator.appliesTo?.(p) ?? false);
        composed.beginBatch = async (writes, deletes) => {
          await skillValidator.beginBatch?.(writes, deletes);
          await validator.beginBatch?.(writes, deletes);
        };
        composed.endBatch = () => {
          skillValidator.endBatch?.();
          validator.endBatch?.();
        };
      }
      validatorCache.set(branch, composed);
      return composed;
    };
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
      // (The write validator below is built through `getWriteValidator`.)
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
                validateWrite: await getWriteValidator(branch),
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
      const fs =
        auth.scope === 'write'
          ? new LockingFilesystem(
              { basePath, contained: true },
              {
                versionControl: deps.versionControlService,
                workspaceId,
                branch: branchForWorkspaceId(workspaceId),
                user,
                kbDirName: deps.kbDirName,
                // The agent's pre-disk roles.yaml gate (`getWriteValidator`):
                // the file tools and `update_branch`'s resolutions take the
                // same one.
                validateWrite: await getWriteValidator(branch),
                creatorAccess: deps.creatorAccess,
                // A batch answers once committed here, as a single file's write does; the commit queue pushes it.
                queueBatchPush: true,
              },
            )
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
      getWriteValidator,
    };
  };
}
