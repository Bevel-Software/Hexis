import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type { JsonSchema, Tool as UtcpTool } from '@utcp/sdk';
import { withCallExample } from './tool-interface.js';
import { toolUiMeta, type McpAppToolUi } from './mcp-app.js';
import { toolTitle } from './tool-title.js';
import { effectHints } from './tool-effects.js';

/** A tool discovered from a UTCP manual, flattened into what an MCP surface advertises. */
export interface ProxiedTool {
  utcpName: string;
  mcpName: string;
  description: string;
  inputSchema: JsonSchema;
  /** The UTCP manual this tool came from (the `<manual>` in `<manual>.<tool>`),
   * used to look up the manual's declared per-user credentials before dispatch. */
  manualName: string;
  /**
   * The MCP Apps view this tool's result renders in, when it carries one.
   *
   * Not part of the UTCP manual a tool is discovered from — UTCP has no place
   * for it — so a surface attaches it by tool NAME from the deployment's app
   * manifest (`McpAppManifest.tools`) after flattening. `toListedTool` turns
   * it into the `_meta` an MCP client reads; a client without the extension
   * ignores the field, so carrying it costs nothing.
   */
  ui?: McpAppToolUi;
  /**
   * Whether MCP clients are told this tool only reads (`annotations.readOnlyHint`).
   *
   * Set for the platform's own tools only, from the {@link READ_ONLY_TAG} the
   * deployment's manual carries on each one whose write declaration makes it
   * read-only; an admin's override is joined on per listing
   * ({@link withReadOnlyOverride}). Left unset for a tool from
   * anywhere else (a `.tool` manual, a plugin's MCP server): such a tool is
   * listed conservatively with `readOnlyHint: false`, the MCP default for
   * unknown effects. A name or a third-party tag cannot establish read-only.
   */
  readOnly?: boolean;
}

/**
 * The UTCP tag the deployment's manual puts on a platform tool whose
 * effective read-only hint is true. A tag rather than a field because tags are
 * already part of the UTCP tool shape and survive the manual serializer.
 */
export const READ_ONLY_TAG = 'read-only';

/**
 * A tool with the deployment's override of its read-only hint, where it has
 * one, joined on at LISTING time: the manual's tag carries the built-in value,
 * in a surface that may be cached across listings, and an override baked into
 * that would outlive the toggle that set it. Only a tool that carries a hint
 * at all (the platform's own); any other keeps the conservative default.
 */
export function withReadOnlyOverride(
  tool: ProxiedTool,
  overrides: Readonly<Record<string, boolean>> | undefined,
): ProxiedTool {
  if (tool.readOnly === undefined || !overrides || !Object.hasOwn(overrides, tool.mcpName)) return tool;
  const override = overrides[tool.mcpName];
  return typeof override === 'boolean' ? { ...tool, readOnly: override } : tool;
}

/**
 * MCP tool-name grammar (also the Anthropic API's), and a length bound. A
 * remote MCP server can expose a tool whose flattened name breaks this — too
 * long, or an illegal char the `<manual>_<name>` flattening didn't remove — and
 * an MCP client (or the model API behind it) rejects the ENTIRE `tools/list`
 * response when a single entry is non-conforming. That makes EVERY tool vanish
 * the moment one bad tool from a newly-added server enters the catalog, with no
 * server-side error (the rejection is the client's). `toListedTool` isolates it
 * per tool: drop the offender (logged), normalize an odd schema, keep the rest.
 */
const MCP_TOOL_NAME_RE = /^[a-zA-Z0-9_-]+$/;
// The Anthropic API caps a tool name at 128 chars — but the MCP CLIENT (Claude
// Code, claude.ai) prepends `mcp__<server>__` (≈20+ chars) before sending it,
// and that FULL name is what the 128 applies to. So budget for the prefix here,
// or a long `googlecalendar_…` name we pass gets the whole request 400'd. This
// is deliberately conservative; a dropped tool is logged so it's diagnosable.
const MCP_TOOL_NAME_MAX = 100;

/** A discovered tool as an MCP listing entry, or null if its name can't be listed. */
export function toListedTool(tool: ProxiedTool): McpTool | null {
  if (!MCP_TOOL_NAME_RE.test(tool.mcpName) || tool.mcpName.length > MCP_TOOL_NAME_MAX) {
    console.warn(
      `[mcp] dropping tool "${tool.mcpName}" from the listing — not a valid MCP tool name ` +
        `(must match ${MCP_TOOL_NAME_RE} and be ≤${MCP_TOOL_NAME_MAX} chars). ` +
        'One non-conforming tool would otherwise make the whole toolset disappear on the client.',
    );
    return null;
  }
  // MCP requires an object inputSchema. A remote server's schema that isn't a
  // plain object (or omits `type: 'object'`) can invalidate the whole response,
  // so normalize it — keeping any declared properties — rather than pass it
  // through verbatim.
  const raw = tool.inputSchema;
  let inputSchema: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? { type: 'object', ...(raw as Record<string, unknown>) }
      : { type: 'object', properties: {} };
  // Sanitize the schema into what the Anthropic tool validator accepts. A
  // remote server that emits a construct the validator rejects — Google's
  // gmail/calendar use `$ref`/`$defs` AND OpenAPI `format` values like
  // `int32`/`byte` — makes the CLIENT reject the ENTIRE tools/list response,
  // so all tools vanish and nothing registers. Sanitizing per-tool means one
  // odd server can't blank the whole toolset.
  inputSchema = sanitizeInputSchema(inputSchema) as Record<string, unknown>;
  // The MCP/Anthropic validator requires the top-level `type` to be exactly
  // "object" and (for the Anthropic API) `properties` to be present. Force both
  // so a remote schema that declared something else — or a union like
  // `["object","null"]` — can't reject the whole tools/list.
  inputSchema.type = 'object';
  // An array passes `typeof === 'object'` but is not a property map, so it
  // must coerce like any other non-object or it poisons the whole listing.
  if (
    typeof inputSchema.properties !== 'object' ||
    inputSchema.properties === null ||
    Array.isArray(inputSchema.properties)
  ) {
    inputSchema.properties = {};
  }
  return {
    name: tool.mcpName,
    title: toolTitle(tool.mcpName),
    // Every tool an agent can see opens with the one line that shows how it is
    // called — generated from this tool's own input schema, so the platform's
    // tools, a deployment's and a connected server's all get one and none of
    // them can drift from the shape the tool really takes.
    // From the schema as it is LISTED (sanitized, local `$ref`s inlined), so
    // the example and the interface the client is shown agree.
    description: withCallExample(tool.description, tool.utcpName, inputSchema),
    inputSchema: inputSchema as McpTool['inputSchema'],
    // The MCP Apps view, when this tool carries one. `_meta` is an open map
    // every client is required to tolerate, so a client without the
    // extension reads the tool exactly as it did before.
    ...(tool.ui ? { _meta: toolUiMeta(tool.ui) } : {}),
    // Every hint said outright, as the agent apps' directories require. Unknown
    // effects remain conservative, matching MCP's omitted-field defaults; only a
    // platform tool carries a hint at all (`readOnly` set).
    annotations: effectHints(tool.readOnly === true, tool.readOnly !== undefined),
  };
}

/**
 * How deep {@link sanitizeInputSchema} descends before it stops walking and
 * passes the remainder through untouched. Generous on purpose: a real schema
 * costs two levels per nesting (the `properties` keyword, then the field name),
 * and the whole reason for this constant is the call stack, not the schema.
 */
const MAX_SANITIZE_DEPTH = 200;

/**
 * How many nodes one schema's `$ref` inlining may produce before a `$ref`
 * stops being expanded.
 *
 * The recursion guard tracks only the pointers on the ACTIVE path, which is
 * what `$ref` recursion means — but it does not make expansion cheap. A
 * schema whose references form a DAG rather than a tree (two `allOf` branches
 * pointing at one `$defs` entry, that entry doing the same) expands its target
 * once per branch, and that doubles per level: a few hundred bytes on the wire
 * can ask `tools/list` for a reply no amount of memory will hold. Past this
 * budget a `$ref` degrades to the same permissive `{}` a recursive one does,
 * which stands at a schema position and leaves the result valid JSON Schema.
 */
const MAX_INLINED_NODES = 20_000;

/**
 * The stand-in for a subtree past {@link MAX_SANITIZE_DEPTH}: every plain
 * object becomes `{}`, while arrays and scalars keep their shape. Iterative,
 * because the whole reason for being here is that the recursion has to stop.
 *
 * `{}` is legal exactly where a SCHEMA stands, and an object this deep inside a
 * schema is at a schema position. The positions the old cap destroyed were an
 * `anyOf` LIST, a `required` entry and a `type` STRING — none of them an
 * object, all of them handed back as they came. And because no object survives,
 * nothing past the cap can carry a `$ref` left dangling by the `$defs` block
 * this walk drops, or a `format` the Anthropic validator refuses.
 */
function stripPastDepth(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (!Array.isArray(node)) return {};
  const out: unknown[] = [];
  const queue: Array<{ from: readonly unknown[]; to: unknown[] }> = [{ from: node, to: out }];
  for (let i = 0; i < queue.length; i += 1) {
    const { from, to } = queue[i];
    for (const item of from) {
      if (!item || typeof item !== 'object') to.push(item);
      else if (!Array.isArray(item)) to.push({});
      else {
        const nested: unknown[] = [];
        to.push(nested);
        queue.push({ from: item, to: nested });
      }
    }
  }
  return out;
}

/**
 * Keywords whose value is INSTANCE DATA rather than a schema. A schema says
 * what a value may be; these carry values themselves, so nothing in them is a
 * construct for the sanitizer to touch — and nothing in them is a place where
 * `{}` would mean "any value" either.
 */
const DATA_VALUED_KEYWORDS = new Set(['const', 'default', 'enum', 'examples']);

/** JSON-Schema string `format` values the Anthropic tool validator accepts. */
const SUPPORTED_SCHEMA_FORMATS = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
]);

/**
 * Make a remote server's JSON Schema safe for the Anthropic tool validator:
 *  - inline local `$ref` pointers (`#/$defs/...`, `#/definitions/...`) and drop
 *    the now-unreferenced `$defs`/`definitions` blocks (the API restricts `$ref`
 *    and MCP clients converting our schemas reject it outright);
 *  - drop non-standard `format` values (OpenAPI's `int32`/`byte`/… — only the
 *    JSON-Schema-standard formats above are accepted; `format` is advisory, so
 *    dropping it doesn't change tool behavior).
 * Everything else is passed through UNCHANGED, and both recursion guards are
 * built so that hitting one cannot change a schema either:
 *
 *  - a `$ref` that resolves back onto a schema we are already inlining is
 *    recursive, and inlining has no finite answer for it. It degrades to a
 *    permissive `{}` — which is legal, because a `$ref` only ever stands where
 *    a SCHEMA is expected and `{}` there means "any value". Non-local and
 *    unresolvable refs degrade the same way, and so does one past
 *    {@link MAX_INLINED_NODES}.
 *  - the depth cap keeps the rest of the subtree's shape, replacing only the
 *    objects in it with `{}` — see {@link stripPastDepth}. It cannot reach
 *    inside instance data, because the walk never descends into a
 *    {@link DATA_VALUED_KEYWORDS} value in the first place.
 *
 * That second rule is the fix for three tools AI clients silently dropped. The
 * cap used to return `{}` at WHATEVER position it stopped at, and most
 * positions in a schema are not schema positions: a tool nested deeper than
 * the cap reached clients with `anyOf: {}`, `required: [{}]` or `type: {}` in
 * it. None of those is valid JSON Schema, so the client refused the tool — and
 * said so about a server that had sent a perfectly good schema.
 *
 * Exported for direct testing.
 */
export function sanitizeInputSchema(schema: unknown): unknown {
  const root = schema;
  const resolvePointer = (pointer: string): unknown => {
    if (!pointer.startsWith('#/')) return undefined;
    let node: unknown = root;
    for (const partRaw of pointer.slice(2).split('/')) {
      const part = partRaw.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!node || typeof node !== 'object') return undefined;
      // Own members only: `#/constructor` names nothing, not `Object`.
      if (!Object.prototype.hasOwnProperty.call(node, part)) return undefined;
      node = (node as Record<string, unknown>)[part];
    }
    return node;
  };
  // The pointers currently being inlined, on THIS path. A `$ref` that points
  // at a schema we are already inside is recursive: JSON Schema says that with
  // the reference, and an inlined copy has no finite form.
  const inlining = new Set<string>();
  // Nodes charged to the expansion budget so far, against MAX_INLINED_NODES.
  let inlined = 0;
  // The size of each referenced target — objects, arrays, their entries and
  // scalars, one count per pointer — stopped early past the budget, since
  // past it the exact number no longer matters.
  const costs = new Map<string, number>();
  const costOf = (pointer: string): number => {
    const known = costs.get(pointer);
    if (known !== undefined) return known;
    // Counted with a bounded frontier: children are pushed one at a time and
    // only while the count is under the cap, so a target wider than the
    // budget costs the cap in work and in memory, never its own width.
    let count = 0;
    const stack: unknown[] = [resolvePointer(pointer)];
    const over = () => count + stack.length > MAX_INLINED_NODES;
    while (stack.length > 0 && !over()) {
      const item = stack.pop();
      count += 1;
      if (!item || typeof item !== 'object') continue;
      if (Array.isArray(item)) {
        for (let i = 0; i < item.length && !over(); i += 1) stack.push(item[i]);
      } else {
        for (const key in item as Record<string, unknown>) {
          if (over()) break;
          if (Object.prototype.hasOwnProperty.call(item, key)) stack.push((item as Record<string, unknown>)[key]);
        }
      }
    }
    const cost = over() ? MAX_INLINED_NODES + 1 : count;
    costs.set(pointer, cost);
    return cost;
  };
  // `isPropertyMap` marks the value of `properties`/`patternProperties`, and
  // of `dependentSchemas`/`dependencies`: its keys are the tool's OWN field
  // names, not schema keywords, so a field literally named `format`, `$ref`,
  // `definitions` or `default` must survive untouched (its VALUE is still a
  // schema and is walked as one).
  const walk = (node: unknown, depth: number, isPropertyMap = false): unknown => {
    // Stack guard, not a schema rule: `$ref` recursion is caught below, so
    // nothing a server legitimately sends reaches this. Stopping must never
    // make a schema INVALID — which is exactly what the old cap did, by
    // returning `{}` at whatever position it had reached.
    if (depth > MAX_SANITIZE_DEPTH) return stripPastDepth(node);
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((item) => walk(item, depth + 1));
    const obj = node as Record<string, unknown>;
    // `$dynamicRef` is a reference like `$ref` (2020-12's late-bound form):
    // resolved the same way when it is a local pointer, degraded the same way
    // when it is not — never left standing, because the `$defs` block it
    // reaches into is dropped below and a dangling reference is what clients
    // reject. Both at once is legal and both apply, so both are inlined, as
    // the `allOf` they amount to.
    const references = (['$ref', '$dynamicRef'] as const)
      .map((keyword) => obj[keyword])
      .filter((value): value is string => typeof value === 'string');
    if (!isPropertyMap && references.length > 0) {
      // JSON Schema allows siblings next to $ref; keep them, target wins ties.
      const siblings: Record<string, unknown> = { ...obj };
      delete siblings.$ref;
      delete siblings.$dynamicRef;
      // Sanitized ONCE, here, because every path below can return them: the
      // siblings are schema keywords in their own right, and an unsupported
      // `format` or a nested `$ref` left in them is precisely what this
      // function exists to keep out of a listing. (`siblings` no longer holds
      // a `$ref`, so this cannot re-enter this branch at this node; deeper
      // ones terminate on `inlining` or on the depth cap.)
      const kept = Object.keys(siblings).length ? (walk(siblings, depth + 1) as Record<string, unknown>) : null;
      // Recursive, or past the expansion budget: `{}` ("any value") is the only
      // finite answer, and a `$ref` stands at a schema position, so `{}` there
      // is valid JSON Schema. The reference itself has to go — the `$defs`
      // block it points into is dropped below, and a dangling `$ref` is what
      // clients reject.
      //
      // The budget is charged AT THE REFERENCE, by the whole size of what it
      // would copy — every object, array, array entry and scalar in the
      // target, counted once per pointer — before a byte of it is copied. A
      // target that does not fit the remaining budget is `{}` whole, never a
      // partial copy: the only thing a copy can cost is what the reference
      // multiplies, and that is the target's full size whatever shapes it is
      // made of (a `required` list of ten thousand names as much as ten
      // thousand properties).
      const resolveOne = (pointer: string): unknown => {
        if (inlining.has(pointer)) return {};
        const cost = costOf(pointer);
        if (inlined + cost > MAX_INLINED_NODES) return {};
        inlined += cost;
        inlining.add(pointer);
        try {
          return walk(resolvePointer(pointer) ?? {}, depth + 1);
        } finally {
          inlining.delete(pointer);
        }
      };
      const asObject = (value: unknown): Record<string, unknown> =>
        value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      if (references.length === 1) {
        const resolved = resolveOne(references[0]!);
        // An object target merges over the siblings; a boolean target is a
        // schema in its own right (`false` rejects everything) and stands
        // alone, or under `allOf` beside siblings; anything else a pointer
        // can land on — a string, a number, an array — is not a schema and
        // becomes `{}`, never the raw value.
        if (typeof resolved === 'boolean') {
          return kept ? { ...kept, allOf: [...(Array.isArray(kept.allOf) ? kept.allOf : []), resolved] } : resolved;
        }
        return { ...(kept ?? {}), ...asObject(resolved) };
      }
      // A boolean target is a schema too (`false` rejects everything) and is
      // kept as it is; anything that is not an object schema is `{}`.
      const targets = references.map((pointer) => {
        const resolved = resolveOne(pointer);
        return typeof resolved === 'boolean' ? resolved : asObject(resolved);
      });
      const allOf = Array.isArray(kept?.allOf) ? (kept!.allOf as unknown[]) : [];
      return { ...(kept ?? {}), allOf: [...allOf, ...targets] };
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (isPropertyMap) {
        out[key] = walk(value, depth + 1);
        continue;
      }
      if (key === '$defs' || key === 'definitions') continue; // inlined above
      // Instance DATA, not a schema: handed back exactly as it came. A `default`
      // or an `enum` entry that happens to carry a key named `format` or `$ref`
      // is a value the tool expects, not a construct to rewrite — and since the
      // walk never descends into one, the depth cap cannot reach inside it
      // either.
      if (DATA_VALUED_KEYWORDS.has(key)) {
        out[key] = value;
        continue;
      }
      // Drop a non-standard `format` (OpenAPI `int32`/`byte`/…) — the validator
      // only allows the JSON-Schema-standard set; the annotation is non-load-bearing.
      if (key === 'format' && (typeof value !== 'string' || !SUPPORTED_SCHEMA_FORMATS.has(value))) {
        continue;
      }
      out[key] = walk(
        value,
        depth + 1,
        key === 'properties' || key === 'patternProperties' || key === 'dependentSchemas' || key === 'dependencies',
      );
    }
    return out;
  };
  return walk(schema, 0);
}

/**
 * Flatten a discovered UTCP tool (`<manual>.<tool>`) into the advertised shape
 * when MULTIPLE manuals are registered. Tools from `kbManualName` keep their
 * bare name (so existing agents still call `read_file`); every other manual's
 * tool is namespaced as `<manual>_<tool>` to guarantee a unique, dot-free MCP
 * name.
 *
 * `kbManualName` is a parameter rather than a constant because the two surfaces
 * that call this reach the KB through different manuals: the hosted proxy
 * registers it over loopback, the local server registers the deployment's MCP
 * endpoint. Whichever manual carries the core toolset is the one whose names
 * must stay bare.
 */
export function flattenManualTool(tool: UtcpTool, kbManualName: string): ProxiedTool {
  const dot = tool.name.indexOf('.');
  const manual = dot >= 0 ? tool.name.slice(0, dot) : '';
  let bare = dot >= 0 ? tool.name.slice(dot + 1) : tool.name;
  // The KB manual's shape depends on its transport. The hosted proxy reaches
  // it over HTTP, so names arrive `<manual>.<tool>` and one strip bares them.
  // The local server registers the deployment as an MCP manual whose single
  // server deliberately shares its name, so names arrive
  // `<manual>.<manual>.<tool>` — without the second strip every core tool
  // keeps a dot, fails MCP's name grammar, and the whole remote toolset is
  // dropped from the listing.
  if (manual === kbManualName && bare.startsWith(`${kbManualName}.`)) {
    bare = bare.slice(kbManualName.length + 1);
  }
  const mcpName = manual === kbManualName ? bare : tool.name.replace(/\./g, '_');
  return {
    utcpName: tool.name,
    mcpName,
    description: tool.description,
    inputSchema: tool.inputs,
    manualName: manual,
    // Only the platform's own manual speaks for its tools' effect; every other
    // manual's tags are its author's, so they cannot establish read-only effects.
    ...(manual === kbManualName ? { readOnly: (tool.tags ?? []).includes(READ_ONLY_TAG) } : {}),
  };
}

/**
 * Flatten one discovered UTCP tool into the advertised shape: strip the
 * `<manual>.` namespace prefix for the MCP name and keep the UTCP input schema
 * verbatim (Bevel-hosted HTTP tools show their `{body}` envelope, exactly as in
 * `call_tool_chain`).
 */
export function flattenDiscoveredTool(prefix: string, tool: UtcpTool): ProxiedTool {
  return {
    utcpName: tool.name,
    mcpName: tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name,
    description: tool.description,
    inputSchema: tool.inputs,
    // `prefix` is `<manual>.`; the manual is that without the trailing dot.
    manualName: prefix.endsWith('.') ? prefix.slice(0, -1) : prefix,
  };
}
