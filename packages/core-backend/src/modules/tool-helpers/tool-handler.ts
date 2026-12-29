import type { Request, Response } from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('tools');
import { hasHttpStatus, ToolError, type ToolContext, type ToolHandler } from './tool.contract.js';
import {
  assertBranchProvided,
  BranchNotFoundError,
  DefaultBranchUnsetError,
  VersionControlDomainError,
} from '../../shared/domain-errors.js';
import { branchHandlingFor, type BranchHandling } from './tool-def.js';
import { answerUnexpectedError, domainErrorBody } from '../../shared/http-errors.js';
import { gitBranchOf, withPlainBranchNames } from '../../shared/workspace-id.js';
import type { ResolveToolContext } from './tool-context.js';
import { argumentsRefusal } from './route-argument-check.js';
import { routeToolName, routeToolSchemasForRequest } from './route-tool-schemas.js';
import { NOT_AVAILABLE_TO_CONNECTION, connectionOf } from '../agent-scope/index.js';
import { alwaysWritable, READ_ONLY_CODE, refuseWriteTool, type IWriteAccess } from '../write-access/index.js';
import '../tool-auth/index.js'; // Express Request.toolAuth augmentation
import type { ToolAuth } from '../tool-auth/index.js';
import { declaresWrite, type IToolRegistry, type UtcpTool } from '../tool-registry/index.js';

function isAsyncIterable(v: unknown): v is AsyncIterable<unknown> {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  );
}

export interface ToolHandlerOptions {
  /** Mutating tool — refuse read-scoped callers up front (defense in depth). */
  write?: boolean;
  /**
   * Refuse read-scoped callers up front WITHOUT making the tool a write: the
   * read-only-deployment gate below is not applied. For a tool a read-only
   * credential may not use that is nonetheless a read — `request_file_download`
   * takes bytes out, so a read-only deployment must still serve it.
   */
  writeScope?: boolean;
  /**
   * How this route treats `branch`, when it must differ from what its
   * `toolDef` recorded (`own`: the handler resolves it itself rather than
   * being refused).
   */
  branch?: BranchHandling;
  /**
   * The route is ALSO a discovery read of the connection's surface, which
   * both MCP servers make whatever tools the connection is offered:
   * `list_skills` and `get_skill` are how `prompts/list` and `prompts/get`
   * are built, and `list_local_tools` is how the local server learns which
   * connectors it must materialize. A connection's `platformTools` decides
   * which tools its agent is OFFERED — the MCP listing and `tools/call`
   * refuse the rest by name — not what its surface holds, so such a route is
   * not refused for want of a `platformTools` entry. A connection that loads
   * nothing is refused it like any other route.
   */
  discovery?: boolean;
}

/**
 * What the tool handler needs to know about branches, asked at call time so a
 * default branch renamed in the settings is the next call's default.
 */
export interface ToolBranchPort {
  /** The deployment's default branch; `''` until one is configured. */
  defaultBranch(): string;
  /**
   * True only when `branch` certainly does not exist. Creates no workspace
   * and clones nothing. A name it cannot judge — malformed, or a remote it
   * could not ask — is `false`: opening the branch then answers for it.
   */
  isMissing(branch: string): Promise<boolean>;
  /**
   * The branch reference a name given at the edge means (D112): an agent
   * names a branch by its plain name, and a draft's name is unique in the
   * deployment, so it says its repository. A name that is no single draft
   * (a default branch's, an unknown one) is answered as it came; a path's
   * space places it later. Absent: names are taken as they come.
   */
  inward?(name: string): Promise<string>;
}

/** The arguments that name a branch: turned from plain names into references before a tool runs. */
const BRANCH_INPUTS = ['branch', 'sourceBranch', 'targetBranch', 'from', 'base', 'head', 'source', 'target'] as const;

/** The tools whose `name` is an existing branch. Anywhere else `name` names something else (a plugin, a new draft). */
const NAME_IS_A_BRANCH: ReadonlySet<string> = new Set(['delete_branch']);

/** The answer keys whose string value is a branch: turned into plain names before an answer leaves. */
const BRANCH_OUTPUTS: ReadonlySet<string> = new Set([
  'branch', 'sourceBranch', 'targetBranch', 'base', 'forkBase', 'from', 'into', 'baseBranch', 'headBranch', 'defaultBranch', 'branchName',
]);

/** `args` with every branch it names as the storage layer names it. */
async function inwardBranches(
  args: Record<string, unknown>,
  branches: ToolBranchPort | undefined,
  toolName: string | undefined,
): Promise<Record<string, unknown>> {
  if (!branches?.inward) return args;
  let out = args;
  const keys: readonly string[] = toolName !== undefined && NAME_IS_A_BRANCH.has(toolName) ? [...BRANCH_INPUTS, 'name'] : BRANCH_INPUTS;
  for (const key of keys) {
    const given = args[key];
    if (typeof given !== 'string' || given === '') continue;
    const ref = await branches.inward(given);
    if (ref !== given) out = { ...out, [key]: ref };
  }
  return out;
}

/**
 * `value` with every branch in it as a person names it: the plain name, with
 * no repository in it (D112). A string under a branch key, and the `name` of
 * a branch record (one that says `isProtected`), at any depth.
 */
function outwardBranches(value: unknown): unknown {
  const walk = (node: unknown, key: string | null): unknown => {
    if (typeof node === 'string') return key !== null && BRANCH_OUTPUTS.has(key) ? gitBranchOf(node) : node;
    if (Array.isArray(node)) return node.map((item) => walk(item, key));
    if (!isPlainObject(node)) return node;
    const out: Record<string, unknown> = {};
    const isBranchRecord = typeof node.isProtected === 'boolean' && typeof node.name === 'string';
    for (const [k, v] of Object.entries(node)) out[k] = k === 'name' && isBranchRecord ? gitBranchOf(v as string) : walk(v, k);
    return out;
  };
  return walk(value, null);
}

/**
 * Refuse a branch that certainly does not exist. A fault while finding out —
 * a storage error reading the workspaces root, say — is logged here in full
 * and answered as a 500 that names the branch and nothing else: its message
 * would carry the deployment's paths to the caller.
 */
async function assertBranchExists(branch: string, branches: ToolBranchPort | undefined): Promise<void> {
  let missing: boolean | undefined;
  try {
    missing = await branches?.isMissing(branch);
  } catch (err) {
    log.error('branch existence check failed:', { branch, err });
    throw new ToolError(`Could not check whether branch ${branch} exists.`, 500);
  }
  if (missing) throw new BranchNotFoundError(branch);
}

/**
 * The branch a call runs on, from the tool's handling and the call's
 * arguments — or the refusal. `defaulted` says the caller named none.
 */
async function resolveBranch(
  handling: BranchHandling,
  args: Record<string, unknown>,
  branches: ToolBranchPort | undefined,
): Promise<{ branch: string; defaulted: boolean } | null> {
  if (handling === 'none') return null;
  const given = args.branch;
  if (handling === 'own') {
    // The tool reads its optional branch itself, absence and all; only a
    // name it was given is ours to check, and only one that names something —
    // what the tool makes of a value that does not is the tool's to answer.
    if (namesSomething(given)) await assertBranchExists(given, branches);
    return null;
  }
  // ABSENT, and only absent, is defaulted. An empty or non-string value is a
  // caller that meant to name a branch and got it wrong: refused by name
  // under both declarations rather than quietly read as the default.
  if (handling === 'defaults-to-default-branch' && given === undefined) {
    const fallback = branches?.defaultBranch() ?? '';
    if (fallback.length === 0) throw new DefaultBranchUnsetError();
    return { branch: fallback, defaulted: true };
  }
  assertBranchProvided(given);
  await assertBranchExists(given, branches);
  return { branch: given, defaulted: false };
}

function namesSomething(v: unknown): v is string {
  try {
    assertBranchProvided(v);
    return true;
  } catch {
    return false;
  }
}

/**
 * A plain JSON object answer — the only kind a `branch` field can be added to.
 * A `Date`, a class instance or an array serializes as something else, and
 * spreading it into `{ branch }` would lose that answer.
 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false;
  const prototype: unknown = Object.getPrototypeOf(v);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The context a hosted platform tool runs with, or the refusal its connection
 * is answered. The connection's scope is decided here, before the tool runs,
 * for every caller of a hosted platform tool — MCP, a chain, the local server,
 * a script with a key, and this process calling the tool as a function. A
 * connection made as a bot that is not offered the tool is refused it by name
 * (one that loads nothing was refused already, by the context resolver, with
 * the sentence that says why): the ONE policy, `ConnectionScope.platformToolRefusal`,
 * which the platform-tool routes the handler does not host (the plugin-creation
 * routes) ask as well.
 */
async function admitToolCall(
  resolve: ResolveToolContext,
  auth: ToolAuth,
  abortSignal: AbortSignal,
  sessionId: string | undefined,
  toolName: string,
  discovery: boolean,
): Promise<{ ctx: ToolContext } | { refusal: { error: string; code: typeof NOT_AVAILABLE_TO_CONNECTION } }> {
  const ctx = await resolve(auth, abortSignal, sessionId);
  const scope = ctx.connectionScope ?? connectionOf(auth);
  // The handler narrows by the scope decided here, so a context built
  // without one reads as the verifier decided inside the tool too.
  ctx.connectionScope = scope;
  const refusal = scope.platformToolRefusal(toolName, { discovery });
  return refusal ? { refusal } : { ctx };
}

/**
 * A hosted discovery read, as the pieces its route is mounted from: the name
 * the connection's scope judges it by, the handler, and the options the route
 * passes `toolHandler`. A module that returns one lets this process call the
 * read as a function (see {@link createInProcessToolCaller}) through the
 * route's own context, scope check and handler.
 */
export interface HostedRead {
  name: string;
  handler: ToolHandler;
  options: Pick<ToolHandlerOptions, 'discovery'>;
}

/** A hosted read called as a function: the caller it runs as, and its arguments. */
export type InProcessRead = (auth: ToolAuth, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Calls a hosted read as a function, for code in this process that has
 * already authenticated its caller: the hosted MCP endpoint, which reads the
 * skills behind `prompts/list` and `prompts/get`. Over HTTP that was a request
 * the server sent itself, which waited on the event loop it was already
 * running on, behind a limit of its own.
 *
 * Of what the route runs once its auth has passed, it runs the caller's
 * context, the connection's scope, then the handler (not the argument check or
 * the branch resolution: see below). A connection refused the tool gets
 * the `ToolError` the route answers as a 403, and whatever the handler throws
 * is thrown on.
 *
 * Only for a read. The route's write gates do not run here, so a tool the
 * catalog declares a write ({@link declaresWrite} on its external def, or on
 * its internal def when it has no external one), or does not list at all, is
 * refused with a `ToolError` before anything else runs. The catalog is listed
 * to find out until it confirms the tool a read, and then not again. The
 * route's argument check and branch resolution do not run here either: the
 * read must take no branch of the handler's resolving and be called with
 * arguments this process built, and a tool that needs either is called
 * through its route.
 */
export function createInProcessToolCaller(
  resolve: ResolveToolContext,
  /** The tool catalog, whose defs say which tools write. */
  catalog: Pick<IToolRegistry, 'listExternal' | 'listInternal'>,
) {
  const confirmedReads = new Set<string>();
  return function inProcess(tool: HostedRead): InProcessRead {
    return async (auth, args = {}) => {
      if (!confirmedReads.has(tool.name)) {
        await assertDeclaredRead(catalog, tool.name);
        confirmedReads.add(tool.name);
      }
      // Nobody can go away mid-call: the signal is never aborted.
      const admitted = await admitToolCall(
        resolve,
        auth,
        new AbortController().signal,
        undefined,
        tool.name,
        tool.options.discovery === true,
      );
      if ('refusal' in admitted) {
        throw new ToolError(admitted.refusal.error, 403, { code: admitted.refusal.code });
      }
      return await handlerResult(tool.handler(args, admitted.ctx));
    };
  };
}

/**
 * Refuse a tool the catalog does not declare a read. A tool is judged by its
 * external def, the one its read-only hint is read from, and by its internal
 * def only when it has no external one; a tool the catalog lists under
 * neither is refused too. Listed with no caller context, as the read-only
 * hints list the external tools.
 */
async function assertDeclaredRead(
  catalog: Pick<IToolRegistry, 'listExternal' | 'listInternal'>,
  name: string,
): Promise<void> {
  const named = (defs: UtcpTool[]) => defs.filter((def) => def.name === name);
  let defs = named(await catalog.listExternal({}));
  if (defs.length === 0) defs = named(await catalog.listInternal({}));
  if (defs.length === 0) {
    throw new ToolError(`The tool ${name} is not in the tool catalog and cannot be called in process.`, 500);
  }
  if (defs.some(declaresWrite)) {
    throw new ToolError(`The tool ${name} declares a write and cannot be called in process; call it at its route.`, 500);
  }
}

/** A read answers a value; a stream is a tool this caller is not for. */
async function handlerResult(out: Promise<unknown> | AsyncIterable<unknown>): Promise<unknown> {
  const value = await out;
  if (isAsyncIterable(value)) throw new ToolError('This tool streams its answer and cannot be called in process.', 500);
  return value;
}

/**
 * Wrap a pure tool handler into an Express handler. Resolves the `ToolContext`
 * from `req.toolAuth` (set by `toolAuth`), enforces write-scope, CHECKS THE
 * ARGUMENTS against what the tool declared, runs the handler, and serializes the
 * result — JSON for a value, SSE for an async-iterable (streaming).
 * `ToolError`/`hasHttpStatus` map to HTTP status. The handler receives
 * `req.body` as the flat args (UTCP's `body_field` already delivered the inner
 * body as the request body).
 *
 * The argument check is HERE, in the route, because the route is where every
 * caller of a route-hosted tool arrives: an agent over MCP, a `call_tool_chain`
 * chain, the in-process agent over loopback, and a script calling
 * `POST /api/agent/tools/<name>` with a connection key. Checked one layer up,
 * in the MCP dispatch, the last of those was left answering a 500 for a missing
 * argument — or running: `grep` without a `pattern` matched every file. Every
 * tool mounted through this factory gets it, a deployment's included, without
 * saying so (see `route-argument-check.ts`).
 */
export function createToolHandlerFactory(
  resolve: ResolveToolContext,
  writeAccess: IWriteAccess = alwaysWritable,
  /** Absent: no default branch to fall back on, and no existence check before the tool runs. */
  branches?: ToolBranchPort,
) {
  return function toolHandler(handler: ToolHandler, opts: ToolHandlerOptions = {}) {
    let warnedHeldToRequired = false;
    return async (req: Request, res: Response): Promise<void> => {
      const auth = req.toolAuth;
      if (!auth) {
        res.status(401).json({ error: 'Unauthenticated' });
        return;
      }
      if (opts.write && auth.scope === 'read') {
        res.status(403).json({ error: 'This tool requires write access.' });
        return;
      }
      // About the CREDENTIAL, not the deployment: the tool is a read, and a
      // read-only deployment serves it — the key used here is what may not.
      if (opts.writeScope && auth.scope === 'read') {
        res.status(403).json({ error: 'This tool cannot be used with a read-only credential; use a full-scope key.' });
        return;
      }
      // Before anything is awaited: a client that goes away during the
      // write-access check below must still abort the call.
      //
      // Asked of the RESPONSE. The request closes as soon as its body has
      // been read, with the client still there and waiting, so its `close`
      // says nothing about the client; the response closes when it has been
      // sent or the connection is gone, and `writableEnded` tells the two
      // apart.
      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
      // The tool layer's half of the read-only gate: the HTTP gate lets every
      // tool call through, since only here is a write tool told from a read.
      if (opts.write) {
        const refusal = await refuseWriteTool(writeAccess);
        if (refusal !== null) {
          res.status(403).json({ error: refusal, code: READ_ONLY_CODE });
          return;
        }
        // The client left while the verdict was awaited: nobody to answer.
        if (abort.signal.aborted) return;
      }
      const body: unknown = req.body;
      if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body))) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }
      const given = (body ?? {}) as Record<string, unknown>;
      // Before the context is resolved and before the handler runs: nothing is
      // read, written or sent on a call that does not match its tool. The more
      // specific refusals each tool makes for itself (a missing `branch`,
      // above all) are left to the handler and keep their own wording — this
      // reports what the SCHEMA alone can settle.
      // The WHOLE path: a module mounts its routes on a router, which sees only
      // the part below its mount point.
      const mismatch = argumentsRefusal(req.originalUrl, given, req.query);
      if (mismatch) {
        res.status(mismatch.status).json({ ...mismatch.details, error: mismatch.message });
        return;
      }
      // `sessionId` rides the tool body like `branch` does: the external MCP
      // proxy injects it (ask-tool continuity convention) and the in-process
      // agent passes its thread id. Surfaced on the context so the
      // agent-access gate can name the run without each handler re-reading args.
      const sessionId = typeof given.sessionId === 'string' && given.sessionId.length > 0
        ? given.sessionId
        : undefined;
      try {
        // Branches come in by their plain names and go to the tools as references.
        const toolName = routeToolSchemasForRequest(req.originalUrl)?.name ?? routeToolName(req.originalUrl);
        const args = await inwardBranches(given, branches, toolName);
        // The branch is resolved HERE, once, before the tool runs: refused,
        // defaulted or checked to exist, by what the tool declared — so no
        // tool, the platform's or a deployment's, carries a guard of its own,
        // and none can be handed a branch that is missing, empty or not a
        // string. Its declaration comes from the `toolDef` built for this
        // route; a route no `toolDef` described is read like an optional
        // `branch` the tool handles itself.
        //
        // A writing route never defaults, whatever was recorded for it:
        // `toolDef` refuses the declaration at startup for a tool it knows
        // writes, and one only mounted as writing is held to `required` here,
        // so its write cannot land on the default branch unasked. Its
        // published schema still calls `branch` optional — the tool's
        // declaration is wrong, not the call — so the mismatch is logged,
        // once per route, for the tool's author to fix by declaring both
        // `write: true` and `branch: 'required'` (`write` alone with the
        // defaulting declaration makes `toolDef` throw at startup).
        const declared =
          opts.branch ?? branchHandlingFor(req.baseUrl + (req.route?.path ?? req.path)) ?? 'own';
        const heldToRequired = declared === 'defaults-to-default-branch' && opts.write === true;
        const handling: BranchHandling = heldToRequired ? 'required' : declared;
        if (heldToRequired && !warnedHeldToRequired) {
          warnedHeldToRequired = true;
          log.warn(
            `Tool route ${req.baseUrl + (req.route?.path ?? req.path)} is mounted as writing but declared ` +
              `branch: 'defaults-to-default-branch'; it is held to 'required'. ` +
              `Declare both \`write: true\` and \`branch: 'required'\` to its toolDef.`,
          );
        }
        const resolved = await resolveBranch(handling, args, branches);
        // The tool can read no other branch than the resolved one: `args`
        // carries it under the same name, and a tool that takes no branch
        // gets none at all.
        const toolArgs = resolved
          ? { ...args, branch: resolved.branch }
          : handling === 'none'
            ? withoutBranch(args)
            : args;
        // The caller's context and the connection's scope, before the tool
        // runs (see `admitToolCall`).
        const admitted = await admitToolCall(resolve, auth, abort.signal, sessionId, toolName, opts.discovery === true);
        if ('refusal' in admitted) {
          res.status(403).json(admitted.refusal);
          return;
        }
        const { ctx } = admitted;
        if (resolved) ctx.branch = resolved.branch;
        let out = await handler(toolArgs, ctx);
        // A defaulted call's answer says which branch it ran on, so a caller
        // that forgot its branch can see it was answered about another.
        if (resolved?.defaulted && isPlainObject(out) && out.branch === undefined) {
          out = { ...out, branch: resolved.branch };
        }
        if (!isAsyncIterable(out)) out = outwardBranches(out);
        if (isAsyncIterable(out)) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          for await (const chunk of out) {
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          }
          res.end();
        } else {
          res.json(out);
        }
      } catch (err) {
        // A handler can throw after streaming has begun (headers committed); in
        // that case we can only end the stream, not rewrite the status.
        if (res.headersSent) {
          if (hasHttpStatus(err)) log.error('handler failed post-stream:', { detail: err.message });
          else log.error('handler failed post-stream:', { err });
          res.end();
          return;
        }
        if (hasHttpStatus(err)) {
          // Structured details ride beside `error`, never over it. A domain
          // refusal brings its own payload exactly as it does on the HTTP
          // routes — most subclasses carry a `kind` and whatever that kind
          // brings with it (see each subclass for its payload) — so a tool
          // caller
          // switching on `branch-not-found` vs `remote-branch-gone` does not
          // have to read the prose to tell them apart.
          // A refusal names branches as an answer does (D112): plain names in
          // its fields and in its sentence.
          if (err instanceof VersionControlDomainError) {
            res.status(err.status).json(outwardBranches(domainErrorBody(err)));
            return;
          }
          const details = err instanceof ToolError ? err.details : undefined;
          res.status(err.status).json(outwardBranches({ ...details, error: withPlainBranchNames(err.message) }));
          return;
        }
        // Anything else is ours, not the caller's: logged whole, answered as a
        // fixed sentence, never with the error's message (a driver's quotes
        // its SQL and parameters). The same sentence from every tool, so two
        // tools that meet the same failure answer it alike.
        answerUnexpectedError(res, log, err, 'Could not run the tool');
      }
    };
  };
}

function withoutBranch(args: Record<string, unknown>): Record<string, unknown> {
  if (!('branch' in args)) return args;
  const rest = { ...args };
  delete rest.branch;
  return rest;
}

export type ToolHandlerFactory = ReturnType<typeof createToolHandlerFactory>;

export { NOT_AVAILABLE_TO_CONNECTION };
