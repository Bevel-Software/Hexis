import { createHash } from 'node:crypto';
import express, { type RequestHandler } from 'express';
import { UtcpManualSerializer } from '@utcp/sdk';
import { declaresWrite, type IToolRegistry, type ToolManualContext, type UtcpTool } from './tool.contract.js';
import { createCallerScope, requireInternalSource, type ReadCaller, type ToolAuth } from '../tool-auth/index.js';
import { ConnectionScope } from '../agent-scope/index.js';
import type { IToolReadOnlyHints } from './read-only-hints.contract.js';
import { deepFreeze } from '../../shared/deep-freeze.js';

/** Resolve a connection-key/internal-token user id to its email (for per-caller provider defs). */
export type ResolveUserEmail = (userId: string) => Promise<string | undefined>;

const manualSerializer = new UtcpManualSerializer();

/**
 * Serialize a catalog slice into a UTCP manual. The manual is the registry's
 * exposure format, so the version pins (`utcp_version` / `manual_version`) live
 * right here at the endpoint — bump them when the served spec format changes.
 * Each tool already carries its own `tool_call_template`, so this is otherwise a
 * thin wrapper.
 */
function toManual(tools: UtcpTool[]) {
  return manualSerializer.validateDict({
    utcp_version: '1.1.0',
    manual_version: '1.0.0',
    tools,
  });
}

type Manual = ReturnType<typeof toManual>;

/** How many different catalogs a reader keeps the validated manual of. */
const VALIDATED_MANUALS_KEPT = 64;

/**
 * {@link toManual}, validating each DIFFERENT catalog once.
 *
 * The manual is asked for by every agent that connects, and validating it
 * walks every tool's schema: the same few catalogs, checked again for each
 * of a thousand callers, were a third of a server's work in the minute after
 * a start. The validated manual is a function of the tools and nothing else,
 * so it is kept by their content. Nothing ever makes an entry stale: a
 * catalog that changes is another content, and another entry. It is this
 * server-worker's own on purpose, and the same on every one of them.
 *
 * The manual kept is handed to every caller with that catalog, so it is
 * frozen: a caller that changed it would change it for the rest.
 */
function validatedManuals(maxEntries = VALIDATED_MANUALS_KEPT): (tools: UtcpTool[]) => Manual {
  const byContent = new Map<string, Manual>();
  return (tools) => {
    const key = createHash('sha256').update(JSON.stringify(tools)).digest('base64');
    const kept = byContent.get(key);
    if (kept !== undefined) {
      // Recently used goes last, so the first entry is the one to drop.
      byContent.delete(key);
      byContent.set(key, kept);
      return kept;
    }
    const manual = deepFreeze(toManual(tools));
    while (byContent.size >= maxEntries) {
      const oldest = byContent.keys().next().value;
      if (oldest === undefined) break;
      byContent.delete(oldest);
    }
    byContent.set(key, manual);
    return manual;
  };
}

/**
 * The two discovery endpoints — dynamically-built UTCP specs over the catalog:
 *   GET /agent/utcp           — external tools (pipeline-agent, MCP proxy)
 *   GET /agent/internal/utcp  — internal tools (our agent's code-mode client)
 *
 * Both are gated by `manualAuth` — a read-only superset of `toolAuth` that also
 * accepts a browser JWT (`source: 'session'`) so a logged-in user can browse the
 * catalog with their session; tool EXECUTION routes keep the strict `toolAuth`,
 * so a JWT can read the manual but never invoke a tool. The internal catalog
 * additionally requires `requireInternalSource`, so neither an external
 * connection key nor a browser session can enumerate the internal tool surface.
 * Both must mount BEFORE the JWT-protected `/api` mounts (Express fires the outer
 * JWT middleware before route matching otherwise). The catalog is resolved **per
 * request** (`registry.list*` awaits any `ToolProvider`s), so a tool whose def is
 * built lazily — e.g. the skill tools, whose description names the current skills
 * — stays current without a restart. Static tools resolve to the same def every
 * time, so this is cheap.
 *
 * The internal catalog is ALSO scope-filtered: a read-scoped caller (e.g. a
 * consumer persona's internal token) is served only the tools it can actually
 * invoke — write-tagged tools are dropped so its `list_tools`/manual never
 * advertises a tool that would 403 at call time. The call-time write-scope
 * refusal in `toolHandler` stays as the enforcement; this is least-information
 * on top of it. (External callers are always write-scoped, so the external
 * manual needs no variant.)
 */
/** Builds the per-caller context a `ToolProvider` words its def from. */
function contextBuilder(resolveUserEmail?: ResolveUserEmail) {
  // Resolve the caller's email so a `ToolProvider` (e.g. the skill tools) can
  // tailor its def to who's asking. Best-effort — a failure just yields a
  // context without one.
  const callerScope = createCallerScope({ resolveUserEmail: resolveUserEmail ?? (async () => undefined) });
  return async function context(caller: ReadCaller): Promise<ToolManualContext> {
    const userId = caller.userId;
    if (!userId) return {};
    const { email: userEmail } = await callerScope(caller);
    // Myself adds nothing to the context, so its providers are asked exactly
    // what they were asked before connections could be made as bots.
    const connectionScope = caller.connection;
    return {
      userId,
      ...(userEmail !== undefined ? { userEmail } : {}),
      ...(connectionScope ? { connectionScope } : {}),
    };
  };
}

/**
 * Reads one caller's external manual: the platform's own tools as
 * `GET /agent/utcp` serves them. The composition root builds one and hands it
 * to the route below and to the hosted MCP endpoint, which calls it directly
 * (`McpProxyOptions.readPlatformManual`) when it discovers the platform's
 * tools for a caller's surface: one reader, so the two cannot answer
 * differently.
 *
 * Called directly, and not over HTTP, for the reason the catalog revision is
 * (`core/catalog-revision.ts`): the endpoint and this code are one process, and
 * a request the server sends itself waits on the event loop it is already
 * running on, behind a limit of its own.
 */
export function createExternalManualReader(
  registry: IToolRegistry,
  resolveUserEmail?: ResolveUserEmail,
  readOnlyHints?: Pick<IToolReadOnlyHints, 'apply'>,
): (caller: ReadCaller) => Promise<Manual> {
  const context = contextBuilder(resolveUserEmail);
  const manualOf = validatedManuals();
  return async (caller) => {
    const ctx = await context(caller);
    const tools = await registry.listExternal(ctx);
    // A connection made as a bot is offered only the platform tools the
    // distribution offers the bot; a call to another is refused at its
    // route. No scope on the context is Myself.
    const scope = ctx.connectionScope ?? ConnectionScope.myself();
    const offered = tools.filter((t) => scope.allowsPlatformTool(t.name));
    return manualOf(readOnlyHints ? readOnlyHints.apply(offered) : offered);
  };
}

/** A caller of the internal manual: who, as which connection, and with which scope. */
export interface InternalReadCaller extends ReadCaller {
  /** Absent is write: the in-app agent's token. */
  scope?: ToolAuth['scope'];
}

/**
 * Reads one caller's internal manual: the platform's own tools as the in-app
 * agent's client gets them, the answer of `GET /agent/internal/utcp`. The
 * composition root builds one and hands it to that route and to the read it
 * offers a deployment for a bearer, as {@link createExternalManualReader} is
 * for the external manual: one reader, so the two cannot answer differently.
 *
 * Who may ask is the route's concern (`requireInternalSource`); this answers
 * whoever it is handed.
 */
export function createInternalManualReader(
  registry: IToolRegistry,
  resolveUserEmail?: ResolveUserEmail,
): (caller: InternalReadCaller) => Promise<Manual> {
  const context = contextBuilder(resolveUserEmail);
  const manualOf = validatedManuals();
  return async (caller) => {
    const ctx = await context(caller);
    // The same offer as the external manual: the in-app agent acts as a
    // person (Myself), and a bot's internal token as that bot.
    const scope = ctx.connectionScope ?? ConnectionScope.myself();
    const internal = (await registry.listInternal(ctx)).filter((t) => scope.allowsPlatformTool(t.name));
    return manualOf(caller.scope === 'read' ? internal.filter((t) => !declaresWrite(t)) : internal);
  };
}

export function createManualRoutes(
  registry: IToolRegistry,
  manualAuth: RequestHandler,
  resolveUserEmail?: ResolveUserEmail,
  /**
   * The read-only hints (`read-only-hints.ts`), put on the AGENT manual's tools
   * as the `read-only` tag the hosted MCP endpoint turns into
   * `annotations.readOnlyHint` — the built-in value; the endpoint joins an
   * admin's override on at listing time. Read only by the reader the route
   * makes when it is handed none (`readExternalManual`): absent then, the
   * manual carries the tools' own tags only. A reader handed in applies its own.
   */
  readOnlyHints?: Pick<IToolReadOnlyHints, 'apply'>,
  /**
   * The reader `GET /agent/utcp` answers with. The composition root passes the
   * one it also hands the MCP endpoint, so the route and the endpoint cannot
   * answer differently. Absent, the route reads through the services above.
   */
  readExternalManual: ReturnType<typeof createExternalManualReader> = createExternalManualReader(
    registry,
    resolveUserEmail,
    readOnlyHints,
  ),
  /**
   * The reader `GET /agent/internal/utcp` answers with. The composition root
   * passes the one it also offers a deployment as a read for a bearer.
   * Absent, the route reads through the services above.
   */
  readInternalManual: ReturnType<typeof createInternalManualReader> = createInternalManualReader(registry, resolveUserEmail),
): express.Router {
  const router = express.Router();

  router.get('/agent/utcp', manualAuth, async (req, res) => {
    res.json(await readExternalManual({ userId: req.toolAuth?.userId, connection: req.toolAuth?.connection }));
  });
  router.get('/agent/internal/utcp', manualAuth, requireInternalSource, async (req, res) => {
    res.json(await readInternalManual({ userId: req.toolAuth?.userId, connection: req.toolAuth?.connection, scope: req.toolAuth?.scope }));
  });

  return router;
}
