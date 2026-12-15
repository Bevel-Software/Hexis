/**
 * The client (harness) behind an agent call: which MCP client — Claude Code,
 * Codex, Pi, Cursor, ... — made it, as it reported itself. One value serves
 * two spellings: the `clientInfo` of an MCP `initialize` message, and the
 * `X-Bevel-Client` header a local proxy sends upstream so the server sees the
 * harness behind the proxy and not the proxy's own MCP client.
 *
 * The value is self-reported and is stored for the Audit log only. Nothing
 * that decides access may read it.
 */

/**
 * How the well-known clients name themselves in `clientInfo`, and what a
 * person calls them. Anything else is shown title-cased from the raw name,
 * so an unknown client still reads as a name rather than an identifier.
 */
export const KNOWN_AGENTS: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  'claude-ai': 'Claude',
  cursor: 'Cursor',
  'cursor-vscode': 'Cursor',
  windsurf: 'Windsurf',
  cline: 'Cline',
  codex: 'Codex',
  'codex-mcp-client': 'Codex',
  'gemini-cli-mcp-client': 'Gemini CLI',
  'gemini-cli': 'Gemini CLI',
  // Measured: Pi's MCP adapter names itself `pi`
  // (@earendil-works/pi-coding-agent dist/extensions/mcp/runtime.js).
  pi: 'Pi',
  // Measured: OpenCode 1.19.6 names itself `opencode`.
  opencode: 'OpenCode',
  // Measured: a Claude custom connector sends the User-Agent `Claude-User`
  // and names itself `Anthropic/ClaudeAI` (chat) or `Anthropic/Toolbox`.
  'claude-user': 'Claude connector',
  'anthropic/claudeai': 'Claude connector',
  'anthropic/toolbox': 'Claude connector',
  'visual studio code': 'VS Code',
  // Program names, for an identity guessed from the parent process. `claude`
  // is both the Claude Desktop app and the Claude Code CLI on disk, so the
  // guess can only say "Claude".
  claude: 'Claude',
  code: 'VS Code',
  'code - insiders': 'VS Code',
  codium: 'VSCodium',
  zed: 'Zed',
};

/**
 * The local proxy's own upstream MCP client names itself
 * `utcp-mcp-client-<session key>` — the proxy, not the harness behind it. An
 * event carrying that name was recorded through a proxy too old to send
 * `X-Bevel-Client`, and the display says so rather than naming a harness
 * nobody runs.
 */
const OLD_PROXY_CLIENT_PREFIX = 'utcp-mcp-client';

/** The exact legacy name, and its key form with the session key after the documented hyphen. */
function isOldProxyClient(key: string): boolean {
  return key === OLD_PROXY_CLIENT_PREFIX || key.startsWith(`${OLD_PROXY_CLIENT_PREFIX}-`);
}

/** "Claude Code", "Cursor" — the client as a person names it. */
export function agentDisplayName(name: string): string {
  const key = name.trim().toLowerCase();
  if (isOldProxyClient(key)) return 'Local proxy · harness unknown';
  // Own properties only: a self-reported name like `__proto__` or
  // `constructor` must fall through to the title case, never come back as
  // inherited Object machinery.
  const known = Object.hasOwn(KNOWN_AGENTS, key) ? KNOWN_AGENTS[key] : undefined;
  if (known) return known;
  const words = name
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1));
  return words.length ? words.join(' ') : 'Unknown agent';
}

/**
 * The longest one part of a client value may be, name or version alike, in
 * UTF-16 code units (JavaScript's `length`). The proxy and the parsers use
 * the same rule, so the server accepts every value the proxy sends. A name
 * with emoji reaches it sooner.
 */
export const MAX_CLIENT_PART_LENGTH = 128;

/**
 * The request header a proxy names its harness with: the value is what
 * {@link clientHeaderValue} builds and what {@link parseClientHeader} reads.
 * One name for both ends, so the two can never drift apart.
 */
export const CLIENT_HEADER = 'x-bevel-client';

/**
 * The request's first header value, or empty when none. Node keeps only the
 * first `User-Agent` and joins a repeated custom header into one ", "-joined
 * string; {@link parseClientHeader} refuses that joined value.
 */
export function firstClientHeaderValue(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
}

/** A client's self-reported name and version, as the Audit log stores them. */
export interface AgentClientValue {
  name: string;
  /** Absent when the client reported none. */
  version: string | null;
}

/**
 * Whether one part of a client value is worth storing: not empty, bounded,
 * and free of control characters — the C1 controls and the Unicode line and
 * paragraph separators included, the same class a page path refuses.
 */
function isClientPart(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_CLIENT_PART_LENGTH &&
    // eslint-disable-next-line no-control-regex -- the point is to refuse control characters
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)
  );
}

/**
 * One URI-encoded part of an `X-Bevel-Client` value, or null when it is not
 * worth sending: the parser's rules (non-empty, bounded, no control
 * characters), and nothing a URI cannot encode — a lone surrogate throws on
 * encodeURIComponent, and that refusal is caught, not a crash.
 */
function encodeClientPart(part: string): string | null {
  if (!isClientPart(part) || !part.trim()) return null;
  try {
    return encodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * The `X-Bevel-Client` value for a client, or null when it names none:
 * `<name>[/<version>]`, each part URI-encoded. The encoding keeps a name with
 * spaces ("visual studio code") one header value, and a version that itself
 * contains a slash cannot be mistaken for the separator. This is the exact
 * inverse of {@link parseClientHeader} for the values it accepts: a name that
 * breaks the parser's rules sends nothing, and a broken version still sends
 * the bare name — a name alone names the harness better than nothing.
 */
export function clientHeaderValue(client: AgentClientValue | null | undefined): string | null {
  if (!client) return null;
  const name = encodeClientPart(client.name);
  if (!name) return null;
  const version = encodeClientPart(client.version ?? '');
  return version ? `${name}/${version}` : name;
}

/**
 * The User-Agent prefixes of the harnesses that put a usable `name/version`
 * in it and nothing else usable beside. Measured on real calls:
 * Claude Code sends `claude-code/2.1.332 (sdk-cli, agent-sdk/0.3.326)`,
 * Codex sends `codex-mcp-client/0.171.0`, OpenCode sends `opencode/1.19.6`.
 * A request that names no client through either source records none.
 */
const USER_AGENT_CLIENT_PREFIXES = ['claude-code/', 'codex-mcp-client/', 'opencode/'] as const;

/**
 * Measured: a Claude custom connector calls from Anthropic's servers with
 * exactly this User-Agent, without a version.
 */
const CLAUDE_CONNECTOR_USER_AGENT = 'Claude-User';

/**
 * The client a request's User-Agent names, or null when it names none: only
 * the known harness prefixes above count, and the version is the token after
 * the slash up to the first space. The same limits apply as to a header
 * part, except that an empty version counts as none rather than invalid —
 * the prefix alone already names the harness.
 */
export function parseUserAgentClient(ua: string | string[] | undefined | null): AgentClientValue | null {
  const raw = firstClientHeaderValue(ua ?? undefined);
  if (raw === CLAUDE_CONNECTOR_USER_AGENT) return { name: 'claude-user', version: null };
  const prefix = USER_AGENT_CLIENT_PREFIXES.find((p) => raw.startsWith(p));
  if (!prefix) return null;
  const name = prefix.slice(0, -1);
  const version = raw.slice(prefix.length).split(' ', 1)[0] ?? '';
  if (!version) return { name, version: null };
  return isClientPart(version) ? { name, version } : null;
}

/** One URI-encoded part of an `X-Bevel-Client` header, decoded, or null when it is not usable. */
function decodeClientPart(part: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    return null;
  }
  // The trim mirrors the builder, which refuses a whitespace-only part: such
  // a decoded value was never a builder output, so the header is not one.
  return isClientPart(decoded) && decoded.trim() ? decoded : null;
}

/**
 * The client an `X-Bevel-Client` header names, or null when it names none.
 * The value is `<name>[/<version>]`, each part URI-encoded, so names with
 * spaces ("visual studio code") pass. A header that does not decode, or
 * whose name or version is empty, too long, or carries a control character,
 * is refused here — the caller ignores it and falls back to the next source.
 * A raw comma is refused too: Node joins a repeated header with ", ", and the
 * builder encodes a real comma as %2C, so a raw one means two values.
 */
export function parseClientHeader(raw: string): AgentClientValue | null {
  if (raw.includes(',')) return null;
  const cut = raw.indexOf('/');
  const name = decodeClientPart(cut < 0 ? raw : raw.slice(0, cut));
  // The trim mirrors the header builder, which refuses a whitespace-only
  // name — such a value would otherwise be stored and shown as "Unknown agent".
  if (!name || !name.trim()) return null;
  if (cut < 0) return { name, version: null };
  const versionPart = raw.slice(cut + 1);
  // A raw slash past the first cannot come from the builder: it encodes a
  // version's own slash as %2F, so a raw one means a value that does not
  // follow the one rule — refuse it and fall back to the next source.
  if (versionPart.includes('/')) return null;
  const version = decodeClientPart(versionPart);
  return version ? { name, version } : null;
}

/**
 * The client an `initialize` message's `clientInfo` names, or null when it
 * names none. The parts arrive as plain JSON strings, so there is nothing to
 * decode; the same limits apply as to a header part. A version that is
 * absent, not a string at all, or present but unusable, counts as none — the
 * same reading the proxy's handshake and the header builder make.
 */
export function parseClientInfo(clientInfo: unknown): AgentClientValue | null {
  if (typeof clientInfo !== 'object' || clientInfo === null) return null;
  const { name, version } = clientInfo as { name?: unknown; version?: unknown };
  if (typeof name !== 'string' || !isClientPart(name) || !name.trim()) return null;
  // An unusable version drops only itself, as the header builder would have
  // dropped it and sent the bare name: a name alone names the harness better
  // than nothing.
  return { name, version: typeof version === 'string' && isClientPart(version) && version.trim() ? version : null };
}
