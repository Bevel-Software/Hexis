import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * Discriminator for {@link McpImageResult}. The slash + version suffix make it
 * a value no ordinary tool result carries by accident — a domain object with a
 * `kind` field holds things like `'image'` or `'file'`, never this string —
 * so the result shaping below can act on the shape without ever mistaking
 * caller data for it.
 */
export const MCP_IMAGE_RESULT_KIND = 'bevel/mcp-image@v1';

/**
 * The sentinel a tool HANDLER returns when its result is a picture, not JSON.
 *
 * Handlers normally return domain JSON that `toCallToolResult` stringifies
 * into one text block. An image cannot ride that path — a multimodal client
 * only SEES a picture delivered as a native MCP image content block — so a
 * handler that wants the caller to see one returns this shape instead, and
 * the MCP result shaping turns it into
 * `content: [{type:'image', data, mimeType}, {type:'text', text: note}]`.
 * The `note` keeps the transcript self-describing (path, size, dimensions);
 * without it the result is the bare image block.
 *
 * The shape intentionally travels as plain JSON: it crosses the UTCP http hop
 * (loopback REST → hosted proxy) unchanged, and only the final MCP surface
 * turns it into content blocks.
 */
export interface McpImageResult {
  kind: typeof MCP_IMAGE_RESULT_KIND;
  /** Base64-encoded image bytes (no data-URI prefix). */
  data: string;
  /** e.g. `image/png` — what the MCP image block advertises. */
  mimeType: string;
  /** One-line description (path + size/dimensions) emitted as a text block beside the image. */
  note?: string;
}

/** Build a {@link McpImageResult} for a handler to return. */
export function mcpImageResult(data: string, mimeType: string, note?: string): McpImageResult {
  return { kind: MCP_IMAGE_RESULT_KIND, data, mimeType, ...(note !== undefined ? { note } : {}) };
}

export function isMcpImageResult(value: unknown): value is McpImageResult {
  if (typeof value !== 'object' || value === null) return false;
  // The field reads are defensive: this guard runs on every candidate value
  // (toCallToolResult, the scrub's probe), and a candidate can carry a
  // THROWING getter on any of these names. Answering "not a sentinel" is the
  // safe verdict — the value then rides the ordinary serialization fallback
  // instead of turning a completed call into a handler failure.
  try {
    return (
      (value as { kind?: unknown }).kind === MCP_IMAGE_RESULT_KIND &&
      typeof (value as { data?: unknown }).data === 'string' &&
      typeof (value as { mimeType?: unknown }).mimeType === 'string' &&
      // A sentinel may have crossed a transport, so its shape is not this
      // process's to assume: a non-string `note` would be accepted here and then
      // emitted as a text block whose `text` is not a string — an invalid block.
      ['undefined', 'string'].includes(typeof (value as { note?: unknown }).note)
    );
  } catch {
    return false;
  }
}

/** A spec-shaped MCP image content block (`{type:'image', data, mimeType}`). */
function isMcpImageBlockObject(value: unknown): value is { type: 'image'; data: string; mimeType: string } {
  if (typeof value !== 'object' || value === null) return false;
  // Defensive like isMcpImageResult: a throwing getter means "not a block".
  try {
    return (
      (value as { type?: unknown }).type === 'image' &&
      typeof (value as { data?: unknown }).data === 'string' &&
      typeof (value as { mimeType?: unknown }).mimeType === 'string'
    );
  } catch {
    return false;
  }
}

/**
 * Extract a human-meaningful failure message from a tool-call error. UTCP's
 * HTTP protocol surfaces a non-2xx as an axios-style error whose `.response.data`
 * is the REST endpoint's JSON body (`{ error: "..." }`). Pull that out so the
 * MCP caller sees the tool's real message instead of a bare "status code 500".
 */
export function describeToolFailure(err: unknown): string {
  // Read through to the body UNDER the guard. `err` is whatever a transport
  // threw, and a getter or Proxy on `response` — or on `response.data` — that
  // throws while being read must not escape: this function runs inside catch
  // paths, and `runToolChain` promises an answer for every outcome, so a throw
  // here would surface as the dropped connection that contract rules out.
  let data: unknown;
  try {
    data = (err as { response?: { data?: unknown } })?.response?.data;
  } catch {
    data = undefined;
  }
  if (data && typeof data === 'object') {
    let inner: unknown;
    try {
      inner = (data as { error?: unknown }).error;
    } catch {
      inner = undefined;
    }
    if (typeof inner === 'string' && inner.length > 0) {
      // A typed refusal (`{ error, kind, … }`) keeps its machine-readable
      // fields: an MCP caller sees only this string, and `kind` is what it
      // branches on. Every read of `data` past `.error` runs under the guard,
      // so a throwing getter or Proxy cannot escape this catch path; details
      // that do not serialise (a cycle, a BigInt) degrade via `safeJsonText`
      // rather than dropping `kind`.
      try {
        const details: Record<string, unknown> = { ...(data as Record<string, unknown>) };
        delete details.error;
        if (typeof (details as { kind?: unknown }).kind === 'string') return `${inner} ${safeJsonText(details)}`;
      } catch {
        // fall through to the plain message
      }
      return inner;
    }
  }
  if (typeof data === 'string' && data.length > 0) return nonJsonFailure(err, data) ?? data;
  // Total, like `safeJsonText`: a thrown value whose own `toString` throws
  // (e.g. a null-prototype object) must still come back as a description —
  // this function runs inside catch paths, where a second throw would turn
  // a tool failure into a handler failure.
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return '(indescribable tool failure)';
  }
}

/** The `kind` an answer that was not JSON where JSON was expected carries. */
export const NOT_JSON_KIND = 'not-json';

/** How much of a non-JSON answer reaches the agent. The rest is a web page, not information. */
const NON_JSON_MAX = 200;

/** Collapse every run of whitespace, so a page's indentation doesn't fill the budget. */
function firstLine(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > NON_JSON_MAX ? `${collapsed.slice(0, NON_JSON_MAX - 1)}…` : collapsed;
}

function looksLikeJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * A SUCCESSFUL answer that is a web page rather than JSON, cut to its first
 * {@link NON_JSON_MAX} characters — or `undefined` when the value is not a
 * page. Used by the call guards, which know whether the tool answers over HTTP
 * at all; a markdown file that happens to start with a tag is not a page, and
 * only an http-family tool's bare string body can be one.
 */
export function pageInsteadOfJson(value: string): string | undefined {
  if (!/^\s*<(!doctype|html|\?xml|head|body)\b/i.test(value)) return undefined;
  return firstLine(value);
}

/**
 * The short form of a failure whose body was not JSON: the status, the host
 * that answered, and the first {@link NON_JSON_MAX} characters.
 *
 * A service's edge answers a refused request with its own HTML page, and that
 * page used to reach the agent whole — thousands of characters of markup in
 * place of a reason. The status and the first line of it say everything the
 * agent can act on. A body that IS JSON keeps today's wording: it is the
 * service's own message, however long, and cutting it would lose the reason.
 */
function nonJsonFailure(err: unknown, body: string): string | undefined {
  if (looksLikeJson(body)) return undefined;
  const status = readNumber(err, ['response', 'status']) ?? readNumber(err, ['status']);
  const host = failureHost(err);
  const where = [status === undefined ? '' : String(status), host === undefined ? '' : `from ${host}`]
    .filter((p) => p !== '')
    .join(' ');
  const line = firstLine(body);
  return where === '' ? line : `${where}: ${line}`;
}

function readNumber(source: unknown, path: string[]): number | undefined {
  let node: unknown = source;
  for (const key of path) {
    if (node === null || typeof node !== 'object') return undefined;
    try {
      node = (node as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  }
  return typeof node === 'number' ? node : undefined;
}

/** The host that answered, from wherever the transport left the request's URL. */
function failureHost(err: unknown): string | undefined {
  for (const path of [
    ['response', 'config', 'url'],
    ['config', 'url'],
    ['response', 'url'],
    ['url'],
  ]) {
    let node: unknown = err;
    for (const key of path) {
      if (node === null || typeof node !== 'object') {
        node = undefined;
        break;
      }
      try {
        node = (node as Record<string, unknown>)[key];
      } catch {
        node = undefined;
        break;
      }
    }
    if (typeof node === 'string' && node.length > 0) {
      try {
        return new URL(node).host;
      } catch {
        // not an absolute URL — nothing to name, try the next place
      }
    }
  }
  return undefined;
}

/**
 * Does `message` already state `status` AS a status code?
 *
 * The bare digits are not enough to go on: a message like `Processed 404 files`
 * contains them without saying anything about a response code, and treating
 * that as "already said" would drop the status from the one string the caller
 * gets. So only the two phrasings a transport actually uses count — axios's
 * `status code 404` and this file's own `HTTP 404` — and neither matches a
 * longer number that merely starts with the same digits (`HTTP 4042`).
 */
function statesStatus(message: string, status: number): boolean {
  return new RegExp(`(?:HTTP\\s+|status code\\s+)${status}(?!\\d)`, 'i').test(message);
}

/**
 * The statuses a service answers a credential with when it is missing, expired
 * or too narrow. 404 is among them: a service that will not confirm a private
 * item exists (GitHub, Jira) answers "not found" to a credential that may not
 * see it.
 */
const ACCESS_STATUSES = [401, 403, 404];

/**
 * Whether a tool failure is one a credential could explain. The transport's
 * own status decides when it carries one, read as {@link nonJsonFailure}
 * reads it; only a failure that carries none is judged by the status its
 * `message` states. The status is one of {@link ACCESS_STATUSES}.
 */
export function isAccessFailure(err: unknown, message: string): boolean {
  const status = readNumber(err, ['response', 'status']) ?? readNumber(err, ['status']);
  if (status !== undefined) return ACCESS_STATUSES.includes(status);
  return ACCESS_STATUSES.some((s) => statesStatus(message, s));
}

/**
 * `message` with the transport's own `status` and body folded INTO it, for a
 * surface that can only answer with text.
 *
 * An MCP caller sees one string: the structured fields a `ToolChainOutcome`
 * carries beside its message (`status`, `data`) reach it only if they are in
 * that string. {@link describeToolFailure} already lifts an axios-shaped
 * `response.data.error` out, but the UTCP http transport also throws failures
 * carrying `status`/`data` directly, and THAT body is the actionable half —
 * without this it was simply dropped on the way to the caller.
 *
 * Nothing is said twice: a message that already carries the body's own
 * `error` reason — which is what `describeToolFailure` lifts out of an
 * axios-shaped failure — does not get that reason again, and a status the
 * message already STATES as a status code (see {@link statesStatus}) is not
 * repeated either. And nothing is LOST to that: whatever else the body holds
 * that the message does not already say (the `kind` a caller switches on, the
 * `proposal` steps of a refused write) still follows it.
 */
export function withTransportDetail(message: string, status?: unknown, data?: unknown): string {
  let out = message;
  // An integer: a status is a response code, and `(HTTP 404.5)` would be
  // nonsense to print and a sloppy pattern to match with.
  if (Number.isInteger(status) && !statesStatus(out, status as number)) out += ` (HTTP ${status as number})`;
  if (data !== undefined) {
    // Already said? The actionable part of a body is its `error` field, and
    // `describeToolFailure` lifts exactly that (plus `kind`) out of an
    // axios-shaped failure — so a message already carrying it has the body in
    // it, and appending the raw JSON beside it would read as two failures.
    let reason: unknown;
    try {
      reason = (data as { error?: unknown })?.error;
    } catch {
      reason = undefined;
    }
    if (typeof reason === 'string' && reason.length > 0 && out.includes(reason)) {
      // The reason is said. The REST of the body is said only as far as the
      // message happens to contain it: a refusal's `kind`, its `proposal`
      // steps or the paths it names are the half a caller acts on, and
      // treating the whole body as covered because one of its fields was
      // dropped them. What the message does not already carry follows it.
      const unsaid = fieldsNotIn(out, data, 'error');
      return unsaid === null ? out : `${out} Error data: ${unsaid}`;
    }
    // Total, like the rest of this file: a body that does not serialise
    // degrades through `safeJsonText` rather than throwing in a catch path.
    const text = typeof data === 'string' ? data : safeJsonText(data);
    if (text.length > 0 && text !== '{}' && text !== '""' && !out.includes(text)) out += ` Error data: ${text}`;
  }
  return out;
}

/**
 * The fields of `data` — all but `skip` — that `message` does not already
 * state, as JSON; null when there is none. A field is stated when its value
 * appears in the message: as it is for a string, a number or a boolean, as
 * its JSON for anything else. Total: a body that cannot be walked or
 * serialised says nothing more rather than throwing in a catch path.
 */
function fieldsNotIn(message: string, data: unknown, skip: string): string | null {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  let unsaid: [string, unknown][];
  try {
    unsaid = Object.entries(data as Record<string, unknown>).filter(([key, value]) => {
      if (key === skip || value === undefined) return false;
      const scalar = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
      const said = scalar ? String(value) : safeJsonText(value);
      return !(said.length > 0 && message.includes(said));
    });
  } catch {
    return null;
  }
  if (unsaid.length === 0) return null;
  // `Object.fromEntries` DEFINES each entry, where an assignment would run a
  // setter: a body is JSON from a server, any name is a legal key in it, and
  // one called `__proto__` assigned into a plain object sets its prototype
  // and vanishes from what is serialised. Defined, every key is just a key.
  const text = safeJsonText(Object.fromEntries(unsaid));
  return text.length > 0 && text !== '{}' ? text : null;
}

/**
 * Turn a tool's final value into an MCP result:
 *  - a tool that already returns the MCP agentic shape (`{ content: [...] }`,
 *    each entry a real content block) is passed through unchanged;
 *  - a bare string becomes the text content;
 *  - anything else is JSON-stringified into one text block.
 *
 * Note we do NOT collapse a structured object down to its `text` field: doing
 * so silently dropped the other fields (e.g. `ask`'s `status` / `sessionId`,
 * the id a caller must echo back to poll or continue a conversation).
 * Stringifying the whole object keeps every field, so the caller always sees
 * the id it is responsible for echoing.
 *
 * The passthrough guard checks the entries, not just that `content` is an array:
 * a domain value that merely happens to carry a `content` array of non-blocks
 * (e.g. `{ content: ['a', 'b'] }`) is data, not an MCP result, so it falls
 * through to JSON-stringify and survives intact instead of being emitted as a
 * malformed result the client can't parse.
 */
function isMcpContentBlock(entry: unknown): boolean {
  return typeof entry === 'object' && entry !== null && typeof (entry as { type?: unknown }).type === 'string';
}

/**
 * `JSON.stringify`, made total. A tool can legally hand back a value JSON
 * refuses verbatim — a BigInt or circular object (throws), a bare
 * function/symbol (stringifies to `undefined`) — and a COMPLETED call must not
 * turn into a crash at the serialization step. The plain stringify runs first
 * so well-formed values (shared non-circular references included) come out
 * exactly as before; only a value it rejects degrades to the replacer pass
 * (BigInt → decimal string, its own ancestor → '[Circular]'), and a value even
 * that can't take (e.g. a throwing `toJSON`) falls back to `String(value)`.
 */
function safeJsonText(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    if (text !== undefined) return text;
  } catch {
    // BigInt / circular / throwing toJSON — degrade below.
  }
  try {
    // Circularity is being one's own ANCESTOR, not being visited twice: a
    // shared (diamond) reference is legal JSON and stringify visits it once
    // per parent, so a grown-only "seen" set would mislabel every sibling
    // share as circular. The stack tracks only the active descent — the
    // holder (`this`) of the current key is necessarily the innermost live
    // ancestor, so popping down to it discards branches already unwound.
    const ancestors: object[] = [];
    const text = JSON.stringify(value, function (this: unknown, _key, v: unknown) {
      if (typeof v === 'bigint') return v.toString();
      if (v && typeof v === 'object') {
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(v)) return '[Circular]';
        ancestors.push(v);
      }
      return v;
    });
    if (text !== undefined) return text;
  } catch {
    // fall through to the value's own toString
  }
  try {
    return String(value);
  } catch {
    return '(unserializable tool output)';
  }
}

/**
 * A note that survived a remote hop, whatever it decoded to.
 *
 * `@utcp/mcp` JSON-PARSES a text block's text, so a note that happens to read
 * as JSON comes back as what it denotes — `42` for "42", null for "null" —
 * not as a string. Insisting on strings meant such a result was not recognized
 * as the image it is, and the fallback stringified the whole thing, base64 and
 * all, into the transcript.
 */
function noteText(value: unknown): string | undefined {
  if (value === null || ['number', 'boolean'].includes(typeof value)) return String(value);
  if (typeof value === 'string') return value;
  // An OBJECT or an ARRAY: the note was JSON to begin with, and re-serializing
  // it is the only faithful way back to the text block it left as. Refusing
  // these sent the whole result — base64 included — through the fallback.
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return undefined; // cyclic: not a note this hop produced
    }
  }
  return undefined;
}

export function toCallToolResult(
  value: unknown,
  options?: {
    /**
     * Also answer a plain-object result as `structuredContent`. Asked for by
     * a tool that carries an MCP App view: the view reads the result's fields
     * from `structuredContent` (it has no other place to read them), while
     * the model keeps reading the text block. Off for every other tool, so no
     * client is handed each result twice.
     */
    structured?: boolean;
  },
): CallToolResult {
  // An image sentinel (see McpImageResult): the tool's result IS a picture.
  // Emit a native image content block so a multimodal client renders it, plus
  // the note as a text block so the transcript stays self-describing.
  if (isMcpImageResult(value)) {
    // Read every field ONCE, here: the guard above proved their shapes, but a
    // getter is free to answer differently the next time — or to throw — and
    // the block would then carry something the guard never validated.
    const snapshot = { data: value.data, mimeType: value.mimeType, note: value.note };
    if (typeof snapshot.data !== 'string' || typeof snapshot.mimeType !== 'string') {
      return { content: [{ type: 'text', text: safeJsonText(value) }] };
    }
    return {
      content: [
        { type: 'image', data: snapshot.data, mimeType: snapshot.mimeType },
        ...(typeof snapshot.note === 'string' ? [{ type: 'text' as const, text: snapshot.note }] : []),
      ],
    };
  }
  // The same image result AFTER a remote MCP hop. The local stdio server
  // (hexis-mcp) reaches the deployment's MCP endpoint through @utcp/mcp, whose
  // `_processMcpToolResult` unwraps a CallToolResult's `content` array: text
  // blocks are JSON-parsed (our prose note comes back as a bare string; a note
  // that was JSON to begin with comes back as the value it denotes — see
  // `noteText`), other blocks pass through verbatim, and a single-entry list
  // collapses to the entry itself. So the hosted proxy's `[image, text]`
  // result arrives here as `[imageBlock, note]` — or, noteless, as the bare
  // image block. Recognize both and reassemble the spec-shaped result instead
  // of JSON-stringifying megabytes of base64 into a text block. ONLY those
  // exact hop shapes qualify — a lone image block, or one image block plus
  // one note — so a caller's ordinary array that merely holds an image-shaped
  // object beside its own data still takes the stringify path below and keeps
  // its structure.
  if (isMcpImageBlockObject(value)) {
    return { content: [value] };
  }
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    isMcpImageBlockObject(value[0]) &&
    !isMcpImageBlockObject(value[1])
  ) {
    const note = noteText(value[1]);
    if (note !== undefined) {
      return { content: [value[0], { type: 'text', text: note }] };
    }
  }

  // Already in MCP agentic format — pass through untouched, but only when every
  // `content` entry is a real content block (has a string `type`).
  const content = (value as { content?: unknown })?.content;
  if (value && typeof value === 'object' && Array.isArray(content) && content.every(isMcpContentBlock)) {
    return value as CallToolResult;
  }
  const text = typeof value === 'string' ? value : safeJsonText(value ?? null);
  const result: CallToolResult = { content: [{ type: 'text', text: text || '(tool produced no output)' }] };
  if (options?.structured && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    // The JSON-safe reading of the value, the same one the text block carries:
    // the object itself may hold a BigInt, a cycle or a `toJSON` that throws,
    // and the response serializer would fail on it where the text did not. A
    // value with no JSON object reading carries no structured content.
    try {
      const structured: unknown = JSON.parse(text);
      if (structured !== null && typeof structured === 'object' && !Array.isArray(structured)) {
        result.structuredContent = structured as Record<string, unknown>;
      }
    } catch {
      /* text was not JSON: nothing structured to attach */
    }
  }
  return result;
}

/**
 * Replace image payloads inside a `call_tool_chain` result with a short note.
 *
 * A chain's return value is JSON that gets STRINGIFIED into the transcript
 * (or spilled), so an image result reaching it would either flood the context
 * with base64 or burn a spill for bytes no one can see — a chain has no way to
 * deliver a native image block. Policy (v1): images are returned directly,
 * never through tool chains. This walk swaps every image sentinel — and every
 * spec-shaped image content block, which is what the local server's remote
 * MCP hop hands a chain (see `toCallToolResult`) — for
 * `{ image_omitted: true, note }`, keeping whatever structure the chain built
 * around it. The walk is ITERATIVE (explicit stack) and cycle-safe with no
 * depth cutoff — nesting depth can never smuggle a payload past the scrub.
 * Arrays and plain records are rebuilt; a NON-plain object (class instance,
 * Map-like with enumerable props) is judged by its JSON shape — `toJSON()`
 * output when it defines one, enumerable own properties otherwise — because
 * that is exactly what `JSON.stringify` will emit downstream: when that shape
 * holds an image the object is rebuilt as a plain sanitized copy, and when it
 * does not the original reference is preserved untouched (RegExp, Map, Date
 * and friends are never mangled).
 *
 * The one thing never preserved by reference is a USER `toJSON`. The scrubbed
 * result is stringified into the transcript AFTER this returns, so a hook left
 * live in it fires a second time there, unscrubbed: an impure one — clean when
 * probed, an image payload on the next call — would slip base64 straight past
 * the walk. Every object carrying one is therefore rebuilt from the single
 * view this scrub cached for it, and nothing reachable in the returned value
 * carries a hook the walk did not already resolve. Best-effort by design:
 * chain code that EXTRACTS the base64 string itself escapes the walk, and then
 * the ordinary max_output_size spill bounds the damage.
 *
 * `rootKey` is the JSON property name the SCRUBBED value will be serialized
 * under afterwards — '' (the default) when it is stringified standalone, the
 * envelope key (e.g. `call_tool_chain`'s 'result') when a caller embeds it —
 * so a key-sensitive root `toJSON` answers this scrub with the same view the
 * transcript serializer will ask it for.
 */
export function omitImagePayloads(value: unknown, rootKey = ''): unknown {
  const omittedNote = (what: string): { image_omitted: true; note: string } => ({
    image_omitted: true,
    note:
      `${what} — images are returned directly to you as native MCP image content, not through ` +
      '`call_tool_chain`. Call `read_file` on the image path as a DIRECT tool call (outside the chain) to see it.',
  });

  // Plain records (Object.prototype or null prototype) are always rebuilt.
  // Anything else — Date, Map, Buffer, class instances, other JSON-friendly
  // oddities — is preserved BY REFERENCE unless its JSON shape actually holds
  // an image (see subtreeHasImage below): rebuilding would mangle it.
  const isPlainRecord = (v: object): v is Record<string, unknown> => {
    const proto: unknown = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  };

  // The `toJSON` a value carries, or undefined. Read defensively: this runs on
  // EVERY object the walks touch, and the property can be an accessor that
  // throws. Answering "no hook" there is safe — JSON.stringify reads `toJSON`
  // the same way and would throw too, so safeJsonText degrades and nothing
  // reaches the transcript unscrubbed.
  type JsonHook = (this: unknown, ...args: unknown[]) => unknown;
  const toJsonHook = (v: object): JsonHook | undefined => {
    try {
      const hook: unknown = (v as { toJSON?: unknown }).toJSON;
      return typeof hook === 'function' ? (hook as JsonHook) : undefined;
    } catch {
      return undefined;
    }
  };

  // The ONE hook trusted to fire again after the scrub, so an ordinary `Date`
  // keeps passing through by reference instead of collapsing to its ISO
  // string. `Date.prototype.toJSON` returns null or the result of invoking the
  // object's own `toISOString`, so when BOTH are the built-ins its result can
  // only ever be null or a string — there is no object for an image to hide
  // in, and no second call can differ in kind. (A non-Date receiver makes the
  // built-in throw, which is likewise harmless.) Every other `toJSON` is user
  // code and gets no such benefit of the doubt.
  const isBuiltinDateHook = (v: object, hook: JsonHook): boolean => {
    if (hook !== (Date.prototype.toJSON as unknown as JsonHook)) return false;
    try {
      return (v as { toISOString?: unknown }).toISOString === Date.prototype.toISOString;
    } catch {
      return false;
    }
  };

  /** Does this object define an enumerable own property backed by a GETTER? */
  const hasAccessor = (v: object): boolean => {
    for (const key of Object.keys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (d !== undefined && d.get !== undefined) return true;
    }
    return false;
  };

  /**
   * The USER `toJSON` an object would be serialized through, or undefined.
   *
   * A user hook must never survive into the returned structure: the scrubbed
   * result is stringified into the transcript AFTERWARDS, and a hook left live
   * fires a SECOND time there — an impure one (clean when probed, an image
   * payload on the next call) would hand the transcript base64 the scrub never
   * saw. So every object carrying one is rebuilt from the single cached view
   * below, and the rebuilt copy is a plain array/record with no hook attached.
   */
  const userToJson = (v: object): JsonHook | undefined => {
    const hook = toJsonHook(v);
    return hook !== undefined && !isBuiltinDateHook(v, hook) ? hook : undefined;
  };

  // A value's JSON view: what JSON.stringify would serialize for it — the
  // toJSON() result when it defines one (a throwing toJSON falls back to the
  // value itself, matching safeJsonText's degraded path), the value otherwise.
  //
  // `key` is the JSON property name the value is being serialized UNDER, and
  // it is passed to the hook because JSON.stringify passes it: the spec calls
  // `toJSON(key)` — '' at the root, the property name inside an object, the
  // stringified index inside an array. Calling it with NO argument made a
  // key-dependent hook return one thing to this scrub and a different thing
  // to the transcript serializer that runs afterwards, which is precisely the
  // divergence the scrub exists to close.
  //
  // JSON.stringify UNBOXES a primitive wrapper object (`new String(…)` /
  // `new Number(…)` / `new Boolean(…)`) to its primitive before serializing.
  // A boxed VIEW must get the same treatment: rebuilding `new String('abc')`
  // from its enumerable keys would emit {"0":"a","1":"b","2":"c"} where JSON
  // emits "abc".
  const unboxed = (view: unknown): unknown => {
    if (view instanceof String) return String(view);
    if (view instanceof Number) return Number(view);
    if (view instanceof Boolean) return view.valueOf();
    return view;
  };

  // Cached per (object, key), not per object: the same object reachable under
  // two different keys genuinely HAS two views, and one cache slot would let
  // the second site emit the first site's answer. Within one (object, key)
  // the hook still fires at most once, so the rebuild emits exactly the view
  // it inspected even when the hook is impure.
  const viewCache = new WeakMap<object, Map<string, unknown>>();
  const jsonView = (v: object, key: string): unknown => {
    let byKey = viewCache.get(v);
    if (byKey === undefined) {
      byKey = new Map<string, unknown>();
      viewCache.set(v, byKey);
    }
    if (byKey.has(key)) return byKey.get(key);
    let view: unknown = v;
    const hook = userToJson(v);
    if (hook !== undefined) {
      try {
        view = Reflect.apply(hook, v, [key]);
      } catch {
        /* keep the value itself */
      }
    }
    byKey.set(key, view);
    return view;
  };

  // Must the subtree reachable from `root` be rebuilt rather than preserved by
  // reference? Two things force a rebuild, and the probe answers them in ONE
  // walk because the only caller needs both: an image sentinel / spec-shaped
  // image block anywhere in the shape, and any object carrying a user `toJSON`
  // (which must not stay live in the output — see `userToJson`). A hook is
  // reason enough on its own, so the probe never has to CALL one: it stops at
  // the bearer, and an object without a hook IS its own JSON view.
  //
  // Iterative and cycle-safe (a visited set suffices for a boolean probe).
  // Verdicts are memoized, but only the NEGATIVE one generalizes: a walk that
  // finishes clean proves every object it visited clean too, since each one's
  // reachable shape is a subset of what was just explored — so a nested object
  // is probed once, not re-walked by every enclosing probe. A hit stops the
  // walk early, which leaves the visited set half-explored and proves nothing
  // about those objects (the image or hook may sit outside an inner object's
  // own subtree), so only the root's verdict is recorded then.
  const probeCache = new WeakMap<object, boolean>();
  const subtreeNeedsRebuild = (root: object): boolean => {
    const known = probeCache.get(root);
    if (known !== undefined) return known;
    const visited = new Set<object>();
    const stack: unknown[] = [root];
    let found = false;
    while (stack.length > 0) {
      const v = stack.pop();
      if (v === null || typeof v !== 'object') continue;
      if (isMcpImageResult(v) || isMcpImageBlockObject(v)) {
        found = true;
        break;
      }
      if (visited.has(v)) continue;
      const cached = probeCache.get(v);
      if (cached === true) {
        found = true;
        break;
      }
      visited.add(v);
      if (cached === false) continue;
      // An ACCESSOR is user code too, and it runs again every time the value is
      // read: a getter may answer the probe with something clean and hand the
      // serializer an image. Preserving such an object by reference would let
      // that second answer past the scrub, so its subtree is rebuilt from the
      // values read HERE, once.
      if (hasAccessor(v)) {
        found = true;
        break;
      }
      if (userToJson(v) !== undefined) {
        found = true;
        break;
      }
      if (Array.isArray(v)) {
        for (const entry of v) stack.push(entry);
        continue;
      }
      for (const key of Object.keys(v)) stack.push((v as Record<string, unknown>)[key]);
    }
    probeCache.set(root, found);
    if (!found) for (const v of visited) probeCache.set(v, false);
    return found;
  };

  // `out[key] = …` would be a prototype-pollution hazard for keys like
  // `__proto__`; defineProperty makes every rebuilt key an ordinary own data
  // property (JSON.stringify then serializes it exactly like the original).
  const defineKey = (out: Record<string, unknown>, key: string, val: unknown): void => {
    Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
  };

  /**
   * The own enumerable keys to rebuild a record from — every key
   * `JSON.stringify` would visit EXCEPT a function-valued `toJSON`.
   *
   * A rebuilt record is a plain object, and `JSON.stringify` consults exactly
   * one method on a plain object: `toJSON`. Copying that key across therefore
   * re-arms the hook on the sanitized value, and the transcript serializer
   * that runs after this scrub calls it — an impure hook (clean when the
   * scrub probed it, an image payload on the next call) hands the transcript
   * base64 the walk never saw. It is reachable through a VIEW: a `toJSON()`
   * that returns `{ data: …, toJSON() { …image… } }` is rebuilt from that
   * view's keys, and `toJSON` is one of them.
   *
   * No other function-valued own key can do this. `toISOString` matters only
   * because `Date.prototype.toJSON` calls it, and a rebuilt plain object has
   * `Object.prototype` — no inherited `toJSON` to reach it — so the copied
   * function is simply an own property `JSON.stringify` SKIPS, as it skips
   * every function value. Same for `valueOf`, `toString` and friends:
   * stringify consults none of them on an object.
   */
  const rebuildKeys = (src: object): string[] =>
    Object.keys(src).filter((k) => {
      if (k !== 'toJSON') return true;
      try {
        return typeof (src as Record<string, unknown>)[k] !== 'function';
      } catch {
        return false; // a throwing accessor named toJSON: never copy it
      }
    });

  // ITERATIVE depth-first rebuild: an explicit frame stack instead of
  // recursion, so arbitrarily deep nesting cannot overflow the call stack —
  // and, crucially, cannot ESCAPE the scrub the way a depth cutoff would let
  // a deeply nested image reach the transcript. `active` tracks only the
  // live descent (added on push, removed on pop), so real cycles become
  // '[Circular]' while diamond shares rebuild normally.
  type Frame =
    | { kind: 'array'; src: readonly unknown[]; out: unknown[]; i: number; release: object[] }
    | {
        kind: 'record';
        src: Record<string, unknown>;
        out: Record<string, unknown>;
        keys: string[];
        i: number;
        release: object[];
      };

  const active = new WeakSet<object>();

  /**
   * Resolve one value: a leaf to emit as-is, or a container frame to walk.
   * `key` is the JSON property name `v` is serialized under — '' at the root,
   * the property name in a record, the stringified index in an array — and is
   * threaded through only so a `toJSON` hook receives the argument
   * `JSON.stringify` would give it (see `jsonView`).
   */
  const resolve = (v: unknown, key: string): { leaf: unknown } | { frame: Frame } => {
    if (v === null || typeof v !== 'object') return { leaf: v };
    if (isMcpImageResult(v)) return { leaf: omittedNote(v.note ?? `an image (${v.mimeType})`) };
    if (isMcpImageBlockObject(v)) return { leaf: omittedNote(`an image (${v.mimeType})`) };
    if (active.has(v)) return { leaf: '[Circular]' };
    // A user `toJSON` is handled FIRST — before the array/plain-record split,
    // exactly as JSON.stringify applies it before looking at the value's
    // shape. Such an object is ALWAYS rebuilt from its one cached view, never
    // preserved by reference and never rebuilt from its own keys: leaving the
    // hook live (or copying it across as a `toJSON` property of a rebuilt
    // record) would let it fire again during transcript serialization and
    // return a payload this scrub never inspected.
    const hook = userToJson(v);
    if (hook !== undefined) {
      // Unboxing first mirrors stringify's own order: a hook returning a boxed
      // primitive serializes as that primitive, never as a record of index keys.
      const view = unboxed(jsonView(v, key));
      // The view can BE the image shape — a toJSON() returning a sentinel or
      // image block directly. Scrub it here: falling through would build a
      // record frame from the view and copy its base64 `data` field, key by
      // key, straight into the rebuilt result.
      if (isMcpImageResult(view)) return { leaf: omittedNote(view.note ?? `an image (${view.mimeType})`) };
      if (isMcpImageBlockObject(view)) return { leaf: omittedNote(`an image (${view.mimeType})`) };
      if (view === null || typeof view !== 'object') return { leaf: view };
      if (active.has(view)) return { leaf: '[Circular]' };
      active.add(v);
      const release: object[] = view === (v as unknown) ? [v] : [v, view];
      if (view !== (v as unknown)) active.add(view);
      if (Array.isArray(view)) {
        return { frame: { kind: 'array', src: view, out: new Array<unknown>(view.length), i: 0, release } };
      }
      return {
        frame: {
          kind: 'record',
          src: view as Record<string, unknown>,
          out: {},
          keys: rebuildKeys(view),
          i: 0,
          release,
        },
      };
    }
    if (Array.isArray(v)) {
      active.add(v);
      return { frame: { kind: 'array', src: v, out: new Array<unknown>(v.length), i: 0, release: [v] } };
    }
    if (isPlainRecord(v)) {
      active.add(v);
      return { frame: { kind: 'record', src: v, out: {}, keys: rebuildKeys(v), i: 0, release: [v] } };
    }
    // Non-plain object with no hook of its own: it IS its own JSON view, so it
    // passes through untouched (by reference) unless the shape below it needs
    // rebuilding — an image to scrub, or a nested object whose user `toJSON`
    // must not stay live in the result. Only then is a plain sanitized copy
    // built from its enumerable own properties, exactly what JSON.stringify
    // would have emitted.
    if (!subtreeNeedsRebuild(v)) return { leaf: v };
    active.add(v);
    return {
      frame: {
        kind: 'record',
        src: v as Record<string, unknown>,
        out: {},
        keys: rebuildKeys(v),
        i: 0,
        release: [v],
      },
    };
  };

  // '' is the root key JSON.stringify uses for a standalone value (it
  // serializes through a synthetic wrapper `{ '': value }`); a caller that
  // embeds the scrubbed value under an envelope key passes that key instead
  // (see `rootKey` above).
  const seed = resolve(value, rootKey);
  if ('leaf' in seed) return seed.leaf;
  const stack: Frame[] = [seed.frame];
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.kind === 'array') {
      if (top.i >= top.src.length) {
        for (const held of top.release) active.delete(held);
        stack.pop();
        continue;
      }
      const idx = top.i++;
      // An array element's JSON key is its stringified index — what
      // JSON.stringify hands the element's own `toJSON`.
      const r = resolve(top.src[idx], String(idx));
      if ('leaf' in r) {
        top.out[idx] = r.leaf;
      } else {
        // The child's `out` fills in place as its frame drains.
        top.out[idx] = r.frame.out;
        stack.push(r.frame);
      }
    } else {
      if (top.i >= top.keys.length) {
        for (const held of top.release) active.delete(held);
        stack.pop();
        continue;
      }
      const key = top.keys[top.i++];
      const r = resolve(top.src[key], key);
      if ('leaf' in r) {
        defineKey(top.out, key, r.leaf);
      } else {
        defineKey(top.out, key, r.frame.out);
        stack.push(r.frame);
      }
    }
  }
  return seed.frame.out;
}

export function renderProgress(chunk: unknown): string {
  const s = typeof chunk === 'string' ? chunk : safeJsonText(chunk);
  return s.length > 500 ? s.slice(0, 497) + '...' : s;
}

export function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** The most text one result of a connected service's tool hands an agent: about ten thousand tokens. */
export const PARKED_RESULT_LIMIT = 40_000;

/** How much of a parked result's start the answer shows, so the agent sees its shape. */
const PARKED_RESULT_PREVIEW = 1_500;

/** A saved result: the ref `read_file` takes as `path`, the branch it takes as `branch`, and the saved size. */
export interface ParkedResult {
  ref: string;
  branch: string;
  bytes: number;
}

/**
 * Where a result too large to answer inline is saved: the caller's own folder
 * of a workspace's tmp folder on the hosted platform, which `read_file` reads
 * back for that caller alone. A surface with nowhere to save one (the local
 * server) hands none in.
 */
export interface ParkPort {
  write(text: string): Promise<ParkedResult>;
}

/** The one sentence that tells an agent how to read a saved result back. */
export function howToReadParked(saved: ParkedResult): string {
  return (
    `Read it with \`read_file\`: \`${saved.ref}\` as \`path\`, \`${saved.branch}\` as \`branch\`, and ` +
    '`offset`/`limit`, counted in characters, to take it a slice at a time. Only you can read it, and it is kept for up to seven days.'
  );
}

/**
 * A result too large to hand an agent whole is saved and answered by its
 * reference: `result` when its text fits `park.limit`, else a short answer
 * naming the saved copy, how to read it, and how the result starts.
 *
 * A search in a connected service answered 306,000 characters in one line
 * (1 Dec 2026). A client refuses a result that size, and one model's session
 * filled its context on three of them and ended. The service's answer is not
 * cut or reshaped: the saved copy is its text as it came, whole (an answer in
 * several text blocks is saved block after block, a newline between them),
 * and `read_file` reads it in slices. Only what reaches the agent at once
 * changes.
 *
 * The limit, the preview and `read_file`'s slices all count characters.
 *
 * Left as it is: a result with a picture (the picture is the result), and a
 * result that could not be saved (the whole answer beats none).
 */
export async function parkLargeResult(
  toolName: string,
  result: CallToolResult,
  park: ParkPort & { limit?: number },
): Promise<CallToolResult> {
  const limit = park.limit ?? PARKED_RESULT_LIMIT;
  const blocks = result.content;
  if (blocks.some((block) => block.type !== 'text')) return result;
  const text = blocks.map((block) => (block as { text: string }).text).join('\n');
  if (text.length <= limit) return result;
  let saved: ParkedResult;
  try {
    saved = await park.write(text);
  } catch (err) {
    console.warn('[mcp] a large tool result could not be saved, so it is answered whole:', err);
    return result;
  }
  const said =
    `The "${toolName}" result is ${text.length} characters, more than the ${limit} one result holds here, so it was saved whole and is not shown. ` +
    `${howToReadParked(saved)} Often better: call the tool again asking for less (fewer fields, a smaller page, a narrower query). ` +
    `It starts:\n${text.slice(0, PARKED_RESULT_PREVIEW)}`;
  // No `structuredContent`: it would carry the whole result a second way.
  // `_meta` is the service's note about its answer, not the answer, and stays.
  return {
    ...(result._meta ? { _meta: result._meta } : {}),
    ...(result.isError ? { isError: true } : {}),
    content: [{ type: 'text', text: said }],
  };
}

/**
 * The result returned when the caller is missing personal credentials a tool
 * needs. Marked `isError` so the external agent surfaces it to the person rather
 * than treating it as tool output. Names the tool, lists the missing items, and
 * gives the absolute setup-page URL so the person can provide them and retry.
 */
export function needsAuthorizationResult(
  toolName: string,
  missing: string[],
  connectUrl: string,
): CallToolResult {
  const items = missing.join(', ');
  const text =
    `The "${toolName}" tool needs credentials you haven't set up yet: ${items}. ` +
    `Open ${connectUrl} to connect your accounts and enter your keys, then run the tool again.`;
  return { isError: true, content: [{ type: 'text', text }] };
}
