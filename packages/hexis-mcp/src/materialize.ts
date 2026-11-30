import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import AdmZip from 'adm-zip';
import type { HexisMcpConfig } from './config.js';
import { ConnectionKeyRejectedError } from './deployment.js';
import { reportedClientHeader } from './handshake.js';

/**
 * Local materialization of a plugin, per the Agent Plugins runtime contract.
 *
 * A stdio MCP server is a subprocess on THIS machine, and the spec requires
 * its client to provide two real directories: `PLUGIN_ROOT` (the plugin's own
 * files) and `PLUGIN_DATA` (client-managed persistent state), expand exactly
 * those two placeholders in `args` elements, `env` values and `cwd`, and
 * resolve a `./` command against the plugin root — refusing anything that
 * escapes it. None of that is possible against a knowledge base that lives on
 * a server, so the plugin's files are fetched here first, via the deployment's
 * plugin-archive endpoint (key-authenticated, per-file read-ACL'd).
 *
 * Layout: `~/.hexis/plugins/<host>/<plugin>` as PLUGIN_ROOT, refreshed on
 * every server start (a stale copy is the cost of a running session, not of a
 * lifetime) — or, when that root is held by a process a previous instance
 * leaked, a FALLBACK root under the RESERVED sibling namespace
 * `~/.hexis/plugins/<host>/.hexis-fallbacks/<plugin>/<12-hex>` (see
 * `materializePlugin`); `~/.hexis/plugin-data/<host>/<plugin>` as PLUGIN_DATA,
 * created once and NEVER cleared — it is the server's persistent state, and
 * the spec says the client manages its lifetime, not its contents.
 *
 * `.hexis-fallbacks` is a reserved name: no plugin may be called that in any
 * casing (`assertSegment` refuses it, and forbids path separators, so no
 * plugin ever materializes INSIDE a subdirectory either). The reservation is what lets the
 * stale-fallback sweep run inside that namespace ONLY — a legitimate plugin
 * whose folder merely LOOKS like an old-style fallback (`GTM.abcdef123456`)
 * can never be mistaken for one and swept.
 */

/** Where a deployment's materialized plugins live, keyed by host so two workspaces never collide. */
export function hexisHome(): string {
  return process.env.HEXIS_HOME || path.join(os.homedir(), '.hexis');
}

/**
 * One deployment's on-disk identity. Shared with the OAuth credential store
 * (`oauth.ts`) so a plugin tree and a sign-in for the same deployment key the
 * same way — and two deployments never collide in either.
 */
export function hostKey(baseUrl: string): string {
  const host = new URL(baseUrl).host.replace(/[^a-zA-Z0-9.-]+/g, '_');
  // The hash keeps two base urls on one host (different ports/paths) apart.
  return `${host}-${createHash('sha256').update(baseUrl).digest('hex').slice(0, 8)}`;
}

/**
 * The reserved sibling directory (under each host's plugin dir) that holds
 * busy-rm FALLBACK roots, keyed by plugin: `.hexis-fallbacks/<plugin>/<12-hex>`.
 * Reserved so the stale-fallback sweep can never confuse a real plugin folder
 * with a fallback — see the layout note above.
 */
export const FALLBACKS_DIR = '.hexis-fallbacks';

/** One path segment, refusing separators, dot-navigation and the reserved fallback namespace. */
function assertSegment(name: string): void {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) {
    throw new Error(`"${name}" is not a plugin folder name`);
  }
  // Case-insensitively: the filesystems this materializes onto (Windows, the
  // macOS default) fold case, so `.HEXIS-FALLBACKS` would alias the reserved
  // directory just as surely as the exact spelling.
  if (name.toLowerCase() === FALLBACKS_DIR) {
    throw new Error(`"${name}" is a reserved folder name and cannot be a plugin`);
  }
}

export interface MaterializedPlugin {
  pluginRoot: string;
  pluginData: string;
}

/**
 * Stream a response body to a file under a hard byte cap, counting as bytes
 * ARRIVE — the whole point is refusing before the allocation exists, so
 * `arrayBuffer()` (which buffers everything first) cannot be the mechanism.
 * A file, not an in-memory accumulation: chunks-then-concat holds the payload
 * twice at its peak, so the cap would bound the download but not the memory it
 * was set to protect. Each chunk is written and released; the cap bounds disk,
 * and memory stays at chunk size. The stream is cancelled on refusal, which
 * also releases the connection.
 * Exported for direct testing; the cap in production is `MAX_ARCHIVE_BYTES`.
 */
export async function readBodyCappedToFile(
  body: ReadableStream<Uint8Array> | null,
  cap: number,
  label: string,
  dest: string,
): Promise<void> {
  const handle = await fs.open(dest, 'w', 0o600);
  try {
    if (!body) return;
    const reader = body.getReader();
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > cap) {
        await reader.cancel().catch(() => {});
        throw new Error(`${label} exceeds the ${cap / (1024 * 1024)}MB download limit — refusing to materialize`);
      }
      // A write may land short of the chunk (POSIX permits it); anything not
      // re-driven to completion would be a silently truncated archive.
      let written = 0;
      while (written < value.byteLength) {
        const { bytesWritten } = await handle.write(value, written, value.byteLength - written);
        written += bytesWritten;
      }
    }
  } finally {
    await handle.close();
  }
}

/**
 * Fetch the plugin into the local root, byte-for-byte. The archive is built
 * server-side and filtered per file by the caller's own read access — a file
 * the key cannot read is a file that stays remote.
 */
export async function materializePlugin(
  config: HexisMcpConfig,
  folder: string,
): Promise<MaterializedPlugin> {
  assertSegment(folder);
  const home = hexisHome();
  const key = hostKey(config.baseUrl);
  const keyDir = path.join(home, 'plugins', key);
  const canonicalRoot = path.join(keyDir, folder);
  const pluginData = path.join(home, 'plugin-data', key, folder);
  // Owner-only: both trees hold what the caller's key could read — plugin
  // files and whatever state a server accumulates — none of which belongs to
  // other local users. `mode` applies to every directory `recursive` creates
  // on POSIX and is a no-op on Windows (the profile dir is already private
  // there); the chmod re-asserts it for a PLUGIN_DATA dir that predates this
  // policy, with the same Windows pass the exec-bit restore below gets.
  await fs.mkdir(pluginData, { recursive: true, mode: 0o700 });
  await fs.chmod(pluginData, 0o700).catch((err: unknown) => {
    if (process.platform !== 'win32') throw err;
  });

  // Refresh from scratch each start: correctness over cleverness. Staleness
  // becomes bounded by process lifetime, and there is no cache-invalidation
  // protocol to get wrong. The tree is small (a plugin, not a repo).
  //
  // A HELD canonical root must not cost the server the whole local manual: a
  // stdio server spawned by a previous instance can outlive it (killing a
  // process does not kill its grandchildren on Windows), and its cwd sits
  // inside the root — which makes this rm fail EBUSY/EPERM/ENOTEMPTY there.
  // The fallback is a fresh root under the RESERVED `.hexis-fallbacks/<folder>`
  // namespace — a place no plugin folder can name (see `assertSegment`), so a
  // fallback and a plugin can never be mistaken for one another — and this
  // instance still comes up on current bytes; PLUGIN_DATA stays the canonical
  // shared dir, because state is shared by design. The held root becomes
  // sweepable (below) the moment its holder dies. When the rm succeeds, the
  // canonical path is returned unchanged — the fallback is strictly the
  // busy-case escape hatch.
  const fallbacksDir = path.join(keyDir, FALLBACKS_DIR, folder);
  let pluginRoot = canonicalRoot;
  try {
    await fs.rm(pluginRoot, { recursive: true, force: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw err;
    pluginRoot = path.join(fallbacksDir, randomBytes(6).toString('hex'));
    console.error(
      `[hexis-mcp] the plugin root for "${folder}" is held by a live process (${code}) — ` +
        `likely a stdio server from a previous run; materializing into ${pluginRoot} instead.`,
    );
  }
  await fs.mkdir(pluginRoot, { recursive: true, mode: 0o700 });

  // One request, byte-for-byte: the deployment's plugin-archive endpoint zips
  // the folder server-side, filtered per file by the caller's own read access.
  // This is deliberately NOT `read_file` — that is the agent's reading surface
  // (text, one file at a time); a plugin must land here exactly as it is,
  // binaries included, or a stdio server's assets arrive corrupted.
  // The harness behind this process, like every other upstream read. No
  // header when the harness named no client.
  const client = reportedClientHeader();
  const res = await fetch(
    `${config.baseUrl}/api/agent/plugins/${encodeURIComponent(folder)}/archive`,
    {
      headers: {
        Authorization: `Bearer ${config.connectionKey}`,
        ...(client ? { 'X-Bevel-Client': client } : {}),
      },
      signal: AbortSignal.timeout(60_000),
    },
  );
  // Key mode's 401 is the same refusal `getJson` names: the key itself is
  // dead, and it ends the process in the same words rather than as one
  // skipped local server. A sign-in's 401 stays generic here — this request
  // has no renewal of its own.
  if (res.status === 401 && !config.renewConnectionKey) {
    await res.body?.cancel().catch(() => {});
    throw new ConnectionKeyRejectedError(config.baseUrl);
  }
  if (!res.ok) {
    throw new Error(`could not fetch plugin "${folder}": HTTP ${res.status}`);
  }
  // Client-side ceilings, independent of the server's own cap: this function
  // is the boundary that protects the MEMBER's machine, and its disk/memory
  // must not be fully delegated to the deployment's good behavior. The
  // download cap is enforced WHILE the body streams in — a response big
  // enough to matter must be refused before it is ever held in memory.
  const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
  const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024;
  const MAX_ENTRIES = 5_000;
  // Spilled beside the (freshly emptied) plugin root, never inside it: the
  // extraction below must not find the archive among its own outputs. The
  // random suffix keeps the path out of any plugin folder's namespace and
  // apart from a concurrently-launched second instance's spill; the sweep
  // reclaims partials a hard kill (SIGKILL, shutdown) left behind, which the
  // `finally` below can never see. Sweeping is folder-EXACT (the remainder
  // after the prefix must be exactly the shape written below — a folder named
  // `GTM.zip.x` must not lose its partials to `GTM`'s sweep) and AGE-GATED:
  // a live download is at most the fetch timeout old, so a second instance
  // mid-download on this same folder never has its spill reclaimed; only a
  // partial nothing can still be writing is.
  const partialPrefix = `.${folder}.zip.`;
  const PARTIAL_SHAPE = /^[0-9a-f]{12}\.partial$/;
  const SWEEP_AGE_MS = 10 * 60 * 1000;
  for (const entry of await fs.readdir(keyDir).catch(() => [] as string[])) {
    const abs = path.join(keyDir, entry);
    if (!entry.startsWith(partialPrefix) || !PARTIAL_SHAPE.test(entry.slice(partialPrefix.length))) continue;
    const st = await fs.stat(abs).catch(() => null);
    if (st === null || Date.now() - st.mtimeMs < SWEEP_AGE_MS) continue;
    await fs.rm(abs, { force: true }).catch(() => {});
  }
  // Fallback ROOTS (see the busy-rm escape above) get the same sweep as the
  // partials, for the same reason: a hard-killed or orphan-holding previous
  // instance cannot clean up after itself, so the NEXT materialization of the
  // same folder does. The sweep runs ONLY inside this folder's reserved
  // namespace (`.hexis-fallbacks/<folder>/`), where every 12-hex entry is by
  // construction a fallback this code wrote — a plugin folder in `keyDir`
  // named like one (`GTM.abcdef123456`) is out of reach by design. AGE-GATED
  // with the same window: any startup finishes well inside it, so a
  // concurrent instance's freshly-made fallback is never reclaimed — and
  // fallbacks are born on Windows, where one still hosting a live server
  // makes the rm fail, which is silently tolerated: it becomes sweepable the
  // moment its holder dies.
  const FALLBACK_SHAPE = /^[0-9a-f]{12}$/;
  for (const entry of await fs.readdir(fallbacksDir).catch(() => [] as string[])) {
    const abs = path.join(fallbacksDir, entry);
    if (!FALLBACK_SHAPE.test(entry) || abs === pluginRoot) continue;
    const st = await fs.stat(abs).catch(() => null);
    if (st === null || Date.now() - st.mtimeMs < SWEEP_AGE_MS) continue;
    await fs.rm(abs, { recursive: true, force: true }).catch(() => {});
  }
  const tmpArchive = path.join(keyDir, `${partialPrefix}${randomBytes(6).toString('hex')}.partial`);
  try {
    await readBodyCappedToFile(res.body, MAX_ARCHIVE_BYTES, `plugin "${folder}" archive`, tmpArchive);
    await extractArchive(tmpArchive, pluginRoot, folder, MAX_EXTRACTED_BYTES, MAX_ENTRIES);
  } finally {
    await fs.rm(tmpArchive, { force: true });
  }
  return { pluginRoot, pluginData };
}

/** Exported for direct testing; `materializePlugin` is the production caller. */
export async function extractArchive(
  archivePath: string,
  pluginRoot: string,
  folder: string,
  MAX_EXTRACTED_BYTES: number,
  MAX_ENTRIES: number,
): Promise<void> {
  const zip = new AdmZip(archivePath);
  let extracted = 0;
  let count = 0;
  for (const entry of zip.getEntries()) {
    // EVERY entry counts against the cap, directories included — the cap
    // bounds the archive as a whole, and a directory-heavy archive must not
    // slip past it by being skipped before it is counted.
    if (++count > MAX_ENTRIES) {
      throw new Error(`plugin "${folder}" archive has more than ${MAX_ENTRIES} entries — refusing to materialize`);
    }
    if (entry.isDirectory) continue;
    const abs = path.join(pluginRoot, ...entry.entryName.split('/'));
    // The archive names the paths; keep a hostile-looking one inside the root.
    if (!isWithin(pluginRoot, abs)) continue;
    // DECLARED size before allocation: `getData()` allocates the uncompressed
    // buffer, so checking after it would let one crafted entry OOM this
    // process before the limit ever ran. The header's size is the archive's
    // own claim; a lying header still cannot exceed the cap, because the
    // post-decompress length is counted again below.
    const declared = entry.header.size;
    if (declared > MAX_EXTRACTED_BYTES || extracted + declared > MAX_EXTRACTED_BYTES) {
      throw new Error(
        `plugin "${folder}" exceeds the ${MAX_EXTRACTED_BYTES / (1024 * 1024)}MB extraction limit — refusing to materialize`,
      );
    }
    const data = entry.getData();
    extracted += data.length;
    if (extracted > MAX_EXTRACTED_BYTES) {
      throw new Error(
        `plugin "${folder}" exceeds the ${MAX_EXTRACTED_BYTES / (1024 * 1024)}MB extraction limit — refusing to materialize`,
      );
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data);
    // Unix mode rides in the zip attrs (high 16 bits); restoring the exec
    // bits is what lets a `./`-command stdio server actually run. Only
    // Windows gets a pass on failure — its permission model makes chmod a
    // near-no-op; anywhere else a failed chmod is a real materialization
    // problem that must not surface later as a confusing spawn EACCES.
    const mode = (entry.attr >>> 16) & 0o777;
    if (mode & 0o111) {
      await fs.chmod(abs, mode).catch((err: unknown) => {
        if (process.platform !== 'win32') throw err;
      });
    }
  }
}

function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Expansion per the spec: a single, non-recursive textual replacement of the
 * two placeholders — applied ONLY to `args` elements, `env` values and `cwd`,
 * never to `command` or `env` keys. Unrecognized `${…}` text stays literal.
 * One pass over the input only: replacement text is never rescanned, so an
 * expansion value that itself contains a placeholder token stays literal data.
 */
export function expandPlaceholders(value: string, m: MaterializedPlugin): string {
  return value.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_token, which: string) =>
    which === 'ROOT' ? m.pluginRoot : m.pluginData,
  );
}

/**
 * Resolve a stdio `command` token: a bare name passes through to PATH lookup;
 * a `./` path resolves against the plugin root and must STAY within it after
 * symlink resolution — `realpath` is what makes a link pointing outside the
 * root a refusal instead of an escape. Anything else is refused outright (the
 * spec allows exactly those two shapes).
 */
export async function resolveCommand(command: string, m: MaterializedPlugin): Promise<string> {
  if (command.startsWith('./')) {
    const abs = path.resolve(m.pluginRoot, command);
    if (!isWithin(m.pluginRoot, abs)) {
      throw new Error(`stdio command "${command}" escapes the plugin root`);
    }
    const real = await fs.realpath(abs).catch(() => {
      throw new Error(`stdio command "${command}" does not exist in the materialized plugin`);
    });
    if (!isWithin(await fs.realpath(m.pluginRoot), real)) {
      throw new Error(`stdio command "${command}" resolves outside the plugin root`);
    }
    return abs;
  }
  if (/[/\\]/.test(command)) {
    throw new Error(
      `stdio command "${command}" must be a bare executable name or a ./ path inside the plugin`,
    );
  }
  return command;
}

/** The spawn spec as it appears inside a UTCP mcp call template's config. */
export interface StdioServerSpec {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * Apply the whole runtime contract to one stdio server spec: expand, resolve,
 * contain, and add the two environment variables — which the server's own
 * `env` MUST NOT declare (the client owns them; a plugin shadowing them would
 * be lying to the process about where it lives).
 */
export async function prepareStdioSpec(
  spec: StdioServerSpec,
  m: MaterializedPlugin,
): Promise<StdioServerSpec> {
  const declared = Object.keys(spec.env ?? {});
  if (declared.includes('PLUGIN_ROOT') || declared.includes('PLUGIN_DATA')) {
    throw new Error('a stdio server env must not declare PLUGIN_ROOT or PLUGIN_DATA');
  }
  // EVERY cwd shape is contained, not just `./` ones: `../x`, an absolute
  // `/etc`, or a crafted expansion would otherwise pass through to spawn
  // unchecked. After expansion the cwd must land inside one of the two
  // directories the runtime contract hands the server — the plugin root or
  // its data dir (either directory itself included).
  const expandedCwd = spec.cwd !== undefined ? expandPlaceholders(spec.cwd, m) : m.pluginRoot;
  const resolvedCwd = path.resolve(m.pluginRoot, expandedCwd);
  // Canonicalized on BOTH sides: a symlink inside the plugin pointing at /tmp
  // would pass a lexical check while spawning the process outside the roots.
  // A cwd that does not exist is refused outright — spawn would fail on it
  // anyway, and an honest error beats ENOENT out of a subprocess.
  const realCwd = await fs.realpath(resolvedCwd).catch(() => {
    throw new Error(`stdio cwd "${spec.cwd}" does not exist in the materialized plugin`);
  });
  const [realRoot, realData] = await Promise.all([
    fs.realpath(m.pluginRoot),
    fs.realpath(m.pluginData),
  ]);
  const within = (root: string): boolean => {
    const rel = path.relative(root, realCwd);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  if (!within(realRoot) && !within(realData)) {
    throw new Error(`stdio cwd "${spec.cwd}" escapes the plugin root`);
  }
  return {
    command: await resolveCommand(spec.command, m),
    args: (spec.args ?? []).map((a) => expandPlaceholders(a, m)),
    env: {
      ...Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, expandPlaceholders(v, m)])),
      PLUGIN_ROOT: m.pluginRoot,
      PLUGIN_DATA: m.pluginData,
    },
    cwd: resolvedCwd,
  };
}
