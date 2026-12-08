import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CodeModeUtcpClient } from '@utcp/code-mode';
import type { CallTemplate } from '@utcp/sdk';
import type { ProxiedTool } from './proxied-tool.js';
import {
  toCallToolResult,
  toolError,
  describeToolFailure,
  isAccessFailure,
  parkLargeResult,
  renderProgress,
  type ParkPort,
} from './results.js';
import { installCallGuards } from './call-guards.js';
import { installGetHasNoBody } from './get-has-no-body.js';
import { inSubstitutionScope, openSubstitutionScope, redactSubstitutedText } from './substituted-secrets.js';
import { installBinaryResponses } from './binary-responses.js';
import { DownstreamToolError } from './downstream-tool-errors.js';
import { EXCLUDE_TOOLS_KEY, excludedTools, removeExcludedTools } from './excluded-tools.js';

/**
 * Register one manual on a client, reduced to a verdict.
 *
 * Deliberately NOT a loop over every manual: the two surfaces disagree about
 * what a failure means. The hosted proxy memoizes per (user, manual) so a
 * broken credential doesn't re-dial its provider on every session rebuild; the
 * local server has one user and one process and just logs. Sharing the
 * per-manual mechanics without sharing the retry policy keeps both honest.
 *
 * Never throws: a registration failure is a runtime problem (network, dead
 * credential), not a schema one — the templates were validated before they got
 * here — so it comes back as `{ ok: false }` for the caller to police. So does
 * a client whose guards cannot be installed (one that substitutes templates in
 * a way the redaction cannot record, `recordSubstitutions`): its tools would
 * be called unguarded, so none of them is registered. The one
 * thing read from the template here is its `exclude_tools`, because here is
 * where it is applied; a list of the wrong shape comes back the same way.
 */
export async function registerManual(
  client: CodeModeUtcpClient,
  manual: CallTemplate,
): Promise<{ ok: true } | { ok: false; error: string }> {
  // A tool must be registered before it can be called, so registration is the
  // one point every tool of every surface passes through — and therefore where
  // the client's guards are installed. A deployment that registers manuals of
  // its own gets the argument check and the GET-sends-no-body rule for its
  // tools without writing a line for either. All three are idempotent, and the
  // third (an http response kept as bytes) acts only inside a caller's
  // `captureBinaryResponse`.
  //
  // The client checks the tools with no route HERE — a connected server's, and
  // an http tool that calls another service. A tool this server hosts as a
  // route is checked in that route's own handler instead, so every caller gets
  // the same answer and the route's answer is what comes back
  // (`call-guards.ts`).
  try {
    installGetHasNoBody();
    installBinaryResponses();
    installCallGuards(client);
  } catch (err) {
    // Nothing of the manual has been substituted yet, so there is nothing to redact.
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  // The same one point is where the tools a manual leaves out (`excludeTools`)
  // come off the client: a session recovery or a catalog refresh registers
  // through here too, so none of them can bring one back. The list is read
  // before anything registers: one that is not a list of tool names registers
  // nothing, rather than every tool it was written to leave out.
  const excluded = excludedTools(manual);
  if (excluded === null) {
    return {
      ok: false,
      error: `The \`${EXCLUDE_TOOLS_KEY}\` of a server of "${String(manual.name ?? '')}" must be a list of tool names, so the server is not registered.`,
    };
  }
  // Registration substitutes the manual's own template, so its failure is
  // redacted against those values exactly as a call's is.
  const scope = openSubstitutionScope();
  try {
    const result = await inSubstitutionScope(scope, () => client.registerManual(manual));
    if (result && result.success === false) {
      const errors = Array.isArray(result.errors) ? result.errors.join('; ') : 'unknown error';
      return { ok: false, error: redactSubstitutedText(errors, scope) };
    }
    // UTCP wrote the name it registered the manual under onto the template,
    // so the tools are taken off under that name and not one worked out here.
    const registered = String(manual.name);
    try {
      await removeExcludedTools(client, registered, excluded);
    } catch (err) {
      // A manual whose left-out tools could not be taken off does not stay
      // registered with every tool: it comes off whole, and the registration
      // answers the failure.
      await client.deregisterManual(registered).catch(() => undefined);
      throw err;
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: redactSubstitutedText(err instanceof Error ? err.message : String(err), scope) };
  }
}

/**
 * Run one tool call through `callToolStreaming` with a one-chunk lookahead:
 * every chunk except the last becomes a progress notification, the last is the
 * result.
 *
 * Dispatch always uses `callToolStreaming`, which is uniform across tool kinds:
 * a plain `http` tool yields exactly one chunk (its final result, emitted as
 * the tool result with no progress), while a `streamable_http` tool yields many.
 * Because of that, adding — or later upgrading a tool to streaming — never
 * touches this function.
 *
 * Continuity is the caller's: a tool that supports it (e.g. `ask`) returns its
 * `sessionId` in the result verbatim, and the caller echoes it back per the
 * tool's own schema — nothing here rewrites args. Args pass through to UTCP
 * verbatim; each communication protocol does its own serialization (http reads
 * the template's `body_field` out of the args, mcp forwards them untouched as
 * MCP `arguments`), and the advertised schema is the tool's UTCP `inputs`
 * verbatim too, so any reshaping here would be wrong for at least one protocol.
 */
export async function dispatchToolCall(
  client: CodeModeUtcpClient,
  tool: ProxiedTool,
  args: Record<string, unknown>,
  onProgress?: (progress: number, message: string) => Promise<void>,
  options?: {
    /** See {@link toCallToolResult}'s `structured`. */
    structured?: boolean;
    /**
     * A sentence the surface adds after the service's own words when the call
     * fails with a status a credential could explain (see `isAccessFailure`).
     * The service's answer is passed on unchanged; this follows it. Asked for
     * only on such a failure, and answers nothing for a tool that does not
     * call its service with the caller's own credential.
     */
    accessFailureNote?: () => Promise<string | undefined>;
    /**
     * Where a result too large to hand over whole is saved (see
     * `parkLargeResult`). Given for a connected service's tool; the
     * surface's own tools bound their answers themselves, and `read_file`
     * must not park the slice of a parked result it was asked for.
     */
    park?: ParkPort & { limit?: number };
  },
): Promise<CallToolResult> {
  let prev: unknown;
  let hasPrev = false;
  let progress = 0;

  try {
    for await (const chunk of client.callToolStreaming(tool.utcpName, args)) {
      if (hasPrev && onProgress) {
        progress += 1;
        await onProgress(progress, renderProgress(prev)).catch((err) =>
          console.warn('[mcp] progress notification failed:', err),
        );
      }
      prev = chunk;
      hasPrev = true;
    }
  } catch (err) {
    // One rule for both kinds of failure: the surface's note follows a status a
    // credential could explain, and is looked up only then.
    // The note is an addition: a lookup that fails leaves the failure as it is.
    const noteFor = async (said: string): Promise<string | undefined> => {
      if (!options?.accessFailureNote || !isAccessFailure(err, said)) return undefined;
      try {
        return await options.accessFailureNote();
      } catch {
        return undefined;
      }
    };
    // The downstream server answered and said the call failed: pass its own
    // answer on as the success path below would, marked as the failure it is.
    // The note is a block of its own after it, so the answer stays as sent.
    if (err instanceof DownstreamToolError) {
      // A failed answer can be as large as any other, and is parked the same way; the note follows either.
      const whole = err.toCallToolResult(options);
      const result = options?.park ? await parkLargeResult(tool.mcpName, whole, options.park) : whole;
      const note = await noteFor(err.message);
      return note ? { ...result, content: [...result.content, { type: 'text', text: note }] } : result;
    }
    const said = describeToolFailure(err);
    const note = await noteFor(said);
    // A failure a transport reports can carry the service's whole error body,
    // so it is parked as any other answer. The note then follows as a block of
    // its own: inside the saved text nobody would read it.
    const whole = toolError(`The "${tool.mcpName}" tool failed: ${said}`);
    const result = options?.park ? await parkLargeResult(tool.mcpName, whole, options.park) : whole;
    if (!note) return result;
    return result === whole
      ? toolError(`The "${tool.mcpName}" tool failed: ${said} ${note}`)
      : { ...result, content: [...result.content, { type: 'text', text: note }] };
  }

  // A stream that closes without ever yielding is a transport fault, not an
  // empty result — every tool kind yields at least its final value (see above).
  // Say so, instead of serializing the never-assigned `prev` into a "null".
  if (!hasPrev) {
    return toolError(`The "${tool.mcpName}" tool produced no output: its stream ended without a result.`);
  }

  const answer = toCallToolResult(prev, options);
  return options?.park ? parkLargeResult(tool.mcpName, answer, options.park) : answer;
}
