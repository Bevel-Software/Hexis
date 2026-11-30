import type { AuthUser, IVersionControlService } from '@bevel-software/platform-shared';
import type { ConnectionScope } from '../agent-scope/index.js';
import type { LocalFilesystem } from '@mastra/core/workspace';
import type { WorkspaceService } from '../workspace/index.js';
import type { VersionControlEventBus } from '../version-control/index.js';
import type { WriteValidator } from '../kb-fs/index.js';

/**
 * The hosting/execution contract a module works against when it lets `toolHelpers`
 * host its endpoint (`toolHandler`). It is NOT a registry concern — the registry
 * only cares that a tool is a valid UTCP `Tool`. A provider hosting its own
 * transport (websocket, its own server) never touches any of this.
 *
 * The normalized context every tool handler receives, regardless of whether the
 * caller authenticated with a connection key (external) or an internal token.
 * The route layer resolves it once via `resolveToolContext`; handlers never look
 * at the auth source.
 *
 * `branch` is passed BY THE TOOL — a KB tool declares a required `branch` input
 * the model fills, and hands it to `getFilesystem(branch)`. Internal and external
 * callers are identical: the credential is identity-only, so the workspace always
 * comes from this argument (the per-branch clone, `workspaceIdForBranch(branch)`).
 * A tool that never touches the KB never calls `getFilesystem`, so it never
 * resolves a workspace. Resolution is cached after the first call.
 */
export interface ToolContext {
  user: AuthUser;
  scope: 'read' | 'write';
  // `session` (browser JWT) only ever reaches the read-only manual endpoint, not
  // a tool handler, so in practice a built context is always internal/external —
  // the union just mirrors `ToolAuth.source`.
  source: 'internal' | 'external' | 'session';
  /** Connection-key id (external key callers only) — for daily-token metering. */
  tokenId?: string;
  /**
   * The agent run / conversation id this call belongs to (the agent thread id).
   * Supplied as a `sessionId` field on the tool's input body — the external MCP
   * proxy injects it via the `ask`-tool continuity convention, and the
   * in-process agent passes its thread id. Handed to the agent-access hooks,
   * which is how a deployment scopes a rule to one conversation. Absent for
   * non-agent or unthreaded calls.
   */
  sessionId?: string;
  /**
   * The branch the in-process agent's workspace is focused on, from its internal
   * token. A tool may fall back to it when the model omits `branch` (`list_tool_setup`
   * reads the focused branch's setup), so the in-app chat agent acts on its own
   * workspace even on a branch-less call. Only set for `source: 'internal'`;
   * external callers must name the branch explicitly (a present-but-invalid value
   * still fails closed regardless of this).
   */
  focusedBranch?: string;
  /**
   * The branch this call runs on, resolved by the tool handler before the tool
   * ran from the tool's branch declaration (see `BranchDeclaration`): the one
   * the caller named, or the deployment's default branch for a
   * `defaults-to-default-branch` tool called without one. Set for every tool
   * that declares a branch, and always a non-empty string then; absent for a
   * tool that takes no branch.
   */
  branch?: string;
  /**
   * What the caller's connection may load (`modules/agent-scope`): resolved
   * once per call from the agent configuration its credential connects as. The
   * tool handler refuses a platform tool outside it before the tool runs; the
   * tools that list skills and connectors narrow by it. Absent is Everything
   * — and a context built without it for a credential that names an agent is
   * refused every tool by the handler, never served Everything.
   */
  connectionScope?: ConnectionScope;
  abortSignal: AbortSignal;
  workspaceService: WorkspaceService;
  versionControlService: IVersionControlService;
  events: VersionControlEventBus;
  /** Build the lock-aware filesystem for `branch`'s workspace (cached). The tool supplies `branch` from its own input. */
  getFilesystem(branch: string): Promise<LocalFilesystem>;
  /**
   * A filesystem for a tool that only READS `branch`: a branch with no
   * checkout is read from the repository (`StoreReadFilesystem`) and no
   * checkout is made for it; any other is `getFilesystem`'s. Absent (a
   * context built without it), `getFilesystem` answers.
   */
  getReadFilesystem?(branch: string): Promise<LocalFilesystem>;
  /**
   * The agent's pre-disk write gate for `branch`'s workspace (cached) — the
   * one the filesystem above runs before a byte lands (`roles.yaml`: must
   * parse, no new role, no unknown group). A tool that writes content by
   * another road than that filesystem (a merge resolution) takes it too.
   */
  getWriteValidator(branch: string): Promise<WriteValidator>;
}

/**
 * A tool's implementation: a pure function of `(args, ctx)`. Return a value for
 * a normal JSON tool, or an async-iterable to stream (the `toolHandler` wrapper
 * serializes each chunk as SSE and the last as the result). `args` is the flat
 * request body (the `{body}` envelope is already unwrapped by the route).
 */
export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<unknown> | AsyncIterable<unknown>;

/**
 * A failure a tool handler can throw to choose its own HTTP status. The route
 * maps any thrown value with a numeric `status` to that code — covering this
 * and `AgentAskService`'s `AgentAskError`.
 *
 * `details` are machine-readable fields sent beside `error` in the response
 * body (e.g. `{ kind: 'binary_not_writable', fileKind, useInstead }`), so a
 * caller can branch on the refusal instead of parsing its prose.
 */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

export function hasHttpStatus(err: unknown): err is { status: number; message: string } {
  if (typeof err !== 'object' || err === null) return false;
  const status = (err as { status?: unknown }).status;
  return (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599 &&
    typeof (err as { message?: unknown }).message === 'string'
  );
}
