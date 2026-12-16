import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HEXIS_EXTENSION_NS,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MCP_FILE,
  PLUGIN_MANIFEST_SCHEMA,
  PLUGIN_MCP_SCHEMA,
  pluginManifestName,
} from '@bevel-software/platform-shared';
import { BUNDLE_FILE as BUNDLE_MANIFEST_FILE } from '../discovery/bundle-dialect/bundle.source.js';
import type { ITreeWalker } from '../../../shared/fs.contract.js';
import { containsVariableReference } from '../../../shared/variable-refs.js';
import { judgeMcpServerEntry } from '../../tool-manuals/index.js';
import type { SkillSummary } from '../../skills/index.js';
import { isSafeSkillName } from '../../skills/skills.service.js';
import type { LinkMembership } from '../plugin-links.js';
import type { DiscoveredPlugin } from '../discovery/plugin-source.js';
import { folderDigest } from '../../../shared/marketplace-digest.js';
import { MARKETPLACE_INDEX_FILE, type MarketplaceIndexPlugin } from '../../../shared/marketplace-index.js';

/**
 * The compiler: SOURCE layout in, DISTRIBUTION layout out.
 *
 * Source is what lives in the knowledge base — shared skills under
 * `Skills/`, plugin folders under `Plugins/` whose manifests LINK to them.
 * Distribution is what an agent installs: a marketplace of self-contained
 * plugins, each physically holding its skills (Claude Code refuses paths
 * that escape a plugin's directory, and symlinks are out), in the vendor
 * layouts the clients read today — `.claude-plugin/plugin.json`,
 * `.codex-plugin/plugin.json`, `.mcp.json` — beside the Agent Plugins
 * `plugin.json` and `mcp.json`.
 *
 * What comes out, for one caller:
 *
 *   .claude-plugin/marketplace.json      Claude Code's catalogue (and Cowork's,
 *                                        claude.ai's): every plugin below
 *   .agents/plugins/marketplace.json     Codex's catalogue, every entry
 *                                        INSTALLED_BY_DEFAULT — without the
 *                                        bundle, which would install it all twice
 *   plugins/<slug>/…                     one per plugin the caller may read
 *                                        anything of: inline + linked skills,
 *                                        the portable half of mcp.json
 *   plugins/skills-and-knowledge/…       every readable skill no plugin above
 *                                        ships — how a standalone skill, or one
 *                                        only in plugins the caller cannot see,
 *                                        is still one install away — plus the
 *                                        knowledge base's own MCP endpoint
 *   plugins/hexis-all/…                  the one-install bundle: a plugin of
 *                                        its own holding every readable skill
 *                                        once and the knowledge base's MCP
 *                                        endpoint — content, not a dependency
 *                                        list, because only Claude Code
 *                                        resolves one
 *   skills/<name>/…                      every readable skill once, flat, for
 *                                        `npx skills add <url> --all`
 *   README.md                            names the source commit
 *
 * FAIL CLOSED, per file: a skill is copied only when `readable` says yes for
 * its SKILL.md — the same per-path verdict the catalog filters on — and then
 * only the files of its folder `readable` says yes for, each by its own path;
 * a plugin's own files the same way: the manifest it is
 * named and described by, the `mcp.json` its servers come from, every other
 * file of its folder. So the compiled tree for a caller holds exactly what
 * that caller may read, and nothing about a skill or a plugin they may not.
 * A plugin whose manifest the caller may not read is left out entirely (its
 * name, description and servers are that manifest's and its folder's
 * content), and so is one left with no readable skill and no readable server. `access.md` and `.bevelignore` never ship; neither do
 * the hexis-only `.tool` manuals (no other client can run them), nor an
 * `mcp.json` header carrying a `${VAR}` vault reference (the extension block
 * that resolves it is ours, and a header a client would send verbatim must
 * not name a secret it cannot expand).
 *
 * A pure function of its inputs — it reads the KB tree it is pointed at and
 * returns a virtual tree; writing it somewhere (a git namespace, a folder, a
 * remote) is the sink's business.
 */

export interface MarketplaceOptions {
  /** The marketplace's name — a slug the clients key it on. */
  name: string;
  /** Shown as the marketplace owner. */
  owner: string;
  description?: string;
  /** The default-branch commit the tree was compiled from; also the bundle's version. */
  sourceCommit: string;
  /** The name of the one-install bundle plugin. */
  bundleName?: string;
  /** The name of the leftovers plugin holding skills no other plugin ships. */
  skillsPluginName?: string;
  /**
   * This deployment's hosted MCP endpoint — the knowledge base as a tool.
   * Shipped in the leftovers plugin's `mcp.json` so an agent that installs
   * from the marketplace can read the knowledge its skills refer to. URL only,
   * never a credential: the endpoint challenges with OAuth metadata, and the
   * client signs the person in on first use.
   */
  knowledgeBaseMcp?: { name: string; url: string };
}

export interface CompileInput {
  /** The walk that lists a skill folder's files. */
  disk: ITreeWalker;
  /** Absolute path of the KB checkout (the folder holding `Plugins/`, `Skills/`, …). */
  kbRoot: string;
  /** The released catalog, UNFILTERED — `readable` does the filtering. */
  skills: SkillSummary[];
  /** The plugins as the configured source discovered them (manifests and servers already parsed). */
  plugins: DiscoveredPlugin[];
  /** Which plugins hold which skills, from the link index. */
  membership: LinkMembership;
  /** The caller's read verdict on a repo-relative path: a `<skillFolder>/SKILL.md`, or any file of a plugin folder. */
  readable: (repoPath: string) => Promise<boolean>;
  options: MarketplaceOptions;
}

export interface VirtualTree {
  /** repo-relative POSIX path → file bytes. */
  files: Map<string, Buffer>;
  /** What was left out and why — name clashes, unparsable manifests. */
  warnings: string[];
  /** The plugin slugs the tree carries, in marketplace order. */
  plugins: string[];
}

const BUNDLE_NAME = 'hexis-all';
const SKILLS_PLUGIN_NAME = 'skills-and-knowledge';
/** Slugs the compiler emits itself; a real plugin may not take them. */
const RESERVED_SLUGS = new Set([BUNDLE_NAME, SKILLS_PLUGIN_NAME]);
const NEVER_SHIPPED = new Set(['access.md', '.bevelignore']);

export async function compileMarketplace(input: CompileInput): Promise<VirtualTree> {
  const { disk, kbRoot, skills, plugins, membership, readable, options } = input;
  const files = new Map<string, Buffer>();
  const warnings: string[] = [];
  const put = (rel: string, content: string | Buffer) =>
    files.set(rel, typeof content === 'string' ? Buffer.from(content, 'utf-8') : content);
  // The ONE way a knowledge-base file is copied into the tree: each file
  // under `folder` that `ships`, only when the caller may read it, asked by
  // its own repo path. A skill's reference files go through it exactly as a
  // plugin's CONVENTIONS.md does.
  const copyReadable = async (folder: string, dest: string, ships: (rel: string) => boolean = () => true) => {
    const abs = path.join(kbRoot, folder);
    for (const rel of await disk.walkFiles(abs, (name) => !NEVER_SHIPPED.has(name))) {
      if (!ships(rel) || !(await readable(`${folder}/${rel}`))) continue;
      put(`${dest}/${rel}`, await fs.readFile(path.join(abs, rel)));
    }
  };

  // One verdict per skill, resolved once: every plugin below reads from it.
  // Readability is the only gate — every skill the caller may read ships.
  const readableSkills = new Map<string, SkillSummary>();
  for (const s of skills) {
    if (await readable(`${s.path}/SKILL.md`)) readableSkills.set(s.path, s);
  }

  interface PluginOut {
    slug: string;
    displayName: string;
    description?: string;
    version?: string;
    /** Who wrote it, as the source manifest says — an object or a string. */
    author?: unknown;
    keywords?: string[];
    /** The presentation block a catalogue shows (Codex's `interface`), as the source manifest says. */
    ui?: Record<string, unknown>;
    skills: SkillSummary[];
    /** Source folder (real plugins only). */
    folder?: string;
    /** The portable `mcpServers` map to ship, when the plugin has servers. */
    mcp?: Record<string, Record<string, unknown>>;
  }
  const out: PluginOut[] = [];

  // 1. Real plugins: inline skills (in the folder) + linked skills (from the
  //    manifest), each only if readable. Personal folders are places, not
  //    plugins; a plugin the index does not count as existing is not shipped.
  const byName = new Map(plugins.map((p) => [p.name, p]));
  for (const [name, links] of [...membership.byPlugin.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const plugin = byName.get(name);
    if (!plugin || plugin.personal || !plugin.exists) continue;
    // The plugin itself is its manifest, whichever file discovery read it
    // from: a caller who may not read it sees nothing of the plugin, not its
    // name, its servers or its files. The skills it links are not withheld
    // with it: each is judged like any other readable skill.
    if (!(await readable(plugin.manifestPath))) continue;
    const manifest = plugin.manifest;
    const inline = [...readableSkills.values()].filter((s) => s.path.startsWith(`${plugin.folder}/`));
    const linked = links.linkedSkills
      .map((p) => readableSkills.get(p))
      .filter((s): s is SkillSummary => s !== undefined);
    const dedup = dedupeByName([...inline, ...linked], (s, other) =>
      warnings.push(
        `${name}: skill "${s.name}" at ${s.path} shares its name with ${other.path} — the second is left out`,
      ),
    );
    // The servers are gated on the file they were read from: the plugin's
    // `mcp.json`, or the registry a bundle expands its profile through.
    const mcp = plugin.mcpServersPath !== null && (await readable(plugin.mcpServersPath))
      ? portableMcp(plugin.mcpServers, (name, reason) =>
          warnings.push(`${plugin.folder}: mcp server "${name}" not shipped — ${reason}`),
        )
      : null;
    if (dedup.length === 0 && mcp === null) continue; // nothing this caller may see
    // The plugin's identity IS the marketplace slug. Folded once more here
    // all the same: it becomes a path segment in the compiled tree, and a
    // checked-in manifest is repository content, not trusted input — the
    // folding (`[a-z0-9.-]`, no runs, no leading dots) leaves nothing that
    // can be a separator or a parent reference.
    const slug = pluginManifestName(name);
    if (RESERVED_SLUGS.has(slug)) {
      warnings.push(`${plugin.folder}: manifest name "${slug}" is reserved by the marketplace and cannot be a plugin — plugin skipped`);
      continue;
    }
    if (out.some((p) => p.slug === slug)) {
      warnings.push(`${plugin.folder}: manifest name "${slug}" is already taken in this marketplace — plugin skipped`);
      continue;
    }
    const ui = isRecord(manifest?.interface) ? manifest.interface : undefined;
    out.push({
      slug,
      displayName: plugin.displayName,
      description: typeof manifest?.description === 'string' ? manifest.description : undefined,
      version: typeof manifest?.version === 'string' ? manifest.version : undefined,
      author: isRecord(manifest?.author) || typeof manifest?.author === 'string' ? manifest.author : undefined,
      keywords:
        Array.isArray(manifest?.keywords) && manifest.keywords.every((k) => typeof k === 'string')
          ? (manifest.keywords as string[])
          : undefined,
      ui,
      skills: dedup,
      folder: plugin.folder,
      mcp: mcp ?? undefined,
    });
  }

  // 2. The leftovers plugin: every readable skill that no plugin above ships.
  //    Agents install plugins, not loose skills, so a skill in no plugin — or
  //    only in plugins this caller cannot see anything of — still has to be one
  //    install away. ONE plugin per caller, not one per scope: there is nothing
  //    to choose between (the caller may read all of it) and the bundle installs
  //    it regardless, so scope plugins would only add names and duplicate what
  //    the real plugins already carry.
  //    It also carries the knowledge base's own MCP endpoint (URL only — the
  //    client's OAuth flow signs the person in), so an agent installing from
  //    the marketplace can read the knowledge its skills point at. With the
  //    endpoint configured the plugin exists even for a caller with no
  //    leftover skill: the knowledge is the point.
  const covered = new Set(out.flatMap((p) => p.skills.map((s) => s.path)));
  const leftovers = [...readableSkills.values()].filter((s) => !covered.has(s.path));
  const kbMcp = options.knowledgeBaseMcp
    ? { [options.knowledgeBaseMcp.name]: { type: 'streamable-http', url: options.knowledgeBaseMcp.url } }
    : undefined;
  if (leftovers.length > 0 || kbMcp) {
    const slug = pluginManifestName(options.skillsPluginName ?? SKILLS_PLUGIN_NAME);
    if (out.some((p) => p.slug === slug)) {
      warnings.push(`the skills plugin "${slug}" collides with a plugin's manifest name — standalone skills not shipped`);
    } else {
      out.push({
        slug,
        displayName: 'Skills and knowledge',
        description: kbMcp
          ? 'Every skill you may read that no other plugin here ships, and the knowledge base as an MCP server'
          : 'Every skill you may read that no other plugin here ships',
        skills: dedupeByName(leftovers, (s, other) =>
          warnings.push(`${slug}: "${s.name}" at ${s.path} shares its name with ${other.path} — left out`),
        ),
        mcp: kbMcp,
      });
    }
  }

  // 3. Materialise every plugin: the plugin folder's own files, the copied
  //    skill folders, then the three manifests — in that order, so what the
  //    platform writes wins over a checked-in file of the same name.
  for (const p of out) {
    const base = `plugins/${p.slug}`;
    // The folder's own files — a CONVENTIONS.md the skills refer to, a
    // README, reference material — ship beside the skills, each only when
    // the caller may read it. What does not:
    // the platform's own files (rules, the source manifests, `mcp.json`, all
    // rewritten below), the inline skills (copied by name below), and the
    // hexis-only `.tool` manuals under their extension folder.
    if (p.folder) await copyReadable(p.folder, base, isPluginOwnFile);
    for (const s of p.skills) {
      await copyReadable(s.path, `${base}/skills/${s.name}`);
    }
    const spec: Record<string, unknown> = { $schema: PLUGIN_MANIFEST_SCHEMA, name: p.slug };
    if (p.version) spec.version = p.version;
    if (p.description) spec.description = p.description;
    if (p.author !== undefined) spec.author = p.author;
    if (p.keywords) spec.keywords = p.keywords;
    put(`${base}/${PLUGIN_MANIFEST_FILE}`, `${JSON.stringify(spec, null, 2)}\n`);
    const vendor: Record<string, unknown> = { name: p.slug };
    if (p.version) vendor.version = p.version;
    vendor.description = p.description ?? p.displayName;
    if (p.author !== undefined) vendor.author = p.author;
    if (p.keywords) vendor.keywords = p.keywords;
    put(`${base}/.claude-plugin/plugin.json`, `${JSON.stringify(vendor, null, 2)}\n`);
    // Codex's manifest carries the presentation block: the source's own,
    // completed with the one thing every plugin can say about itself when
    // the block does not say it — a partial block is a block, not a reason
    // to lose the name.
    const ui: Record<string, unknown> = { ...(p.ui ?? {}) };
    if (typeof ui.displayName !== 'string' || !ui.displayName.trim()) ui.displayName = p.displayName;
    const codex: Record<string, unknown> = { ...vendor, interface: ui };
    put(`${base}/.codex-plugin/plugin.json`, `${JSON.stringify(codex, null, 2)}\n`);
    if (p.mcp) {
      put(`${base}/${PLUGIN_MCP_FILE}`, `${JSON.stringify({ $schema: PLUGIN_MCP_SCHEMA, mcpServers: p.mcp }, null, 2)}\n`);
      put(`${base}/.mcp.json`, `${JSON.stringify({ mcpServers: p.mcp }, null, 2)}\n`);
    }
  }

  // 4. Every readable skill once, by name — ONE set, carried twice: the flat
  //    root skills/ folder, and the one-install bundle below.
  const flat = dedupeByName(
    [...readableSkills.values()].sort((a, b) => a.path.localeCompare(b.path)),
    (s, other) =>
      warnings.push(`"${s.name}" at ${s.path} shares its name with ${other.path} — left out of skills/ and the bundle`),
  );
  for (const s of flat) await copyReadable(s.path, `skills/${s.name}`);

  // 5. The one-install bundle: a plugin of its own that IS everything the
  //    caller may read — every skill once, plus the knowledge base's MCP
  //    endpoint — not a manifest naming the plugins above as dependencies.
  //    Only Claude Code resolves a dependency list; Cowork and claude.ai
  //    install a plugin's content and nothing more, so for one install to
  //    mean the same thing on every surface, the content has to be there.
  //    Its version is the source commit, so an auto-update sees every change.
  const bundle = pluginManifestName(options.bundleName ?? BUNDLE_NAME);
  const bundleTaken = out.some((p) => p.slug === bundle);
  if (bundleTaken) {
    // Only reachable with a non-default bundle name that folds to a real
    // plugin's slug: the default is reserved above. Skipping the bundle
    // beats overwriting that plugin's tree with everything.
    warnings.push(`the bundle name "${bundle}" collides with a plugin's manifest name — no bundle plugin emitted`);
  }
  const bundleEmitted = !bundleTaken && (flat.length > 0 || kbMcp !== undefined);
  if (bundleEmitted) {
    const base = `plugins/${bundle}`;
    const shortSha = options.sourceCommit.slice(0, 12) || '0';
    const description = `Everything in ${options.owner}'s marketplace you may read, in one install.`;
    put(
      `${base}/.claude-plugin/plugin.json`,
      `${JSON.stringify({ name: bundle, version: `0.0.0-${shortSha}`, description }, null, 2)}\n`,
    );
    put(
      `${base}/${PLUGIN_MANIFEST_FILE}`,
      `${JSON.stringify({ $schema: PLUGIN_MANIFEST_SCHEMA, name: bundle, description }, null, 2)}\n`,
    );
    if (kbMcp) {
      put(`${base}/${PLUGIN_MCP_FILE}`, `${JSON.stringify({ $schema: PLUGIN_MCP_SCHEMA, mcpServers: kbMcp }, null, 2)}\n`);
      put(`${base}/.mcp.json`, `${JSON.stringify({ mcpServers: kbMcp }, null, 2)}\n`);
    }
    for (const s of flat) await copyReadable(s.path, `${base}/skills/${s.name}`);
  }

  // 6. The two catalogues + a README naming the source. The bundle is listed
  //    for Claude's surfaces only: Codex installs every catalogue entry on
  //    add, and the bundle repeats what the other entries already carry.
  const entries = out.map((p) => ({ slug: p.slug, description: p.description ?? p.displayName }));
  const claudeEntries = [...entries, ...(bundleEmitted ? [{ slug: bundle, description: 'Everything you may read, one install' }] : [])];
  put(
    '.claude-plugin/marketplace.json',
    `${JSON.stringify(
      {
        name: options.name,
        owner: { name: options.owner },
        ...(options.description ? { description: options.description } : {}),
        plugins: claudeEntries.map((e) => ({ name: e.slug, source: `./plugins/${e.slug}`, description: e.description })),
      },
      null,
      2,
    )}\n`,
  );
  put(
    '.agents/plugins/marketplace.json',
    `${JSON.stringify(
      {
        name: options.name,
        plugins: entries.map((e) => ({
          name: e.slug,
          source: { source: 'local', path: `./plugins/${e.slug}` },
          policy: { installation: 'INSTALLED_BY_DEFAULT' },
          description: e.description,
        })),
      },
      null,
      2,
    )}\n`,
  );
  put(
    'README.md',
    [
      `# ${options.name}`,
      '',
      `Compiled from ${options.owner}'s knowledge base at commit \`${options.sourceCommit}\`.`,
      'This tree is generated: edit the knowledge base, not these files.',
      '',
      `Plugins: ${claudeEntries.map((e) => e.slug).join(', ') || 'none'}.`,
      '',
    ].join('\n'),
  );

  // 7. The delivery index: the metadata the marketplace HTTP interface serves
  //    (see modules/marketplace), so a client can list plugins, skills and MCP
  //    servers without reading any source file. One file at the tree root,
  //    never inside a plugin folder, or its own digest would fold into the
  //    folder it describes. Computed over the FINISHED tree, so it runs last.
  //    The bundle is content, not a listing entry: it is excluded from the
  //    index WHEN EMITTED. A bundle name a real plugin took is that real
  //    plugin's name, and stays listed. The skills plugin is retained: its
  //    skills are one install away too.
  put(
    MARKETPLACE_INDEX_FILE,
    `${JSON.stringify(
      {
        version: 1,
        name: options.name,
        plugins: (bundleEmitted ? out.filter((p) => p.slug !== bundle) : out).map((p) => indexEntryFor(p, files, warnings)),
      },
      null,
      2,
    )}\n`,
  );

  return { files, warnings, plugins: claudeEntries.map((e) => e.slug) };
}

// --- helpers ------------------------------------------------------------------

/**
 * The index entry for one compiled plugin, read back from the tree the
 * compiler itself wrote: the vendor manifest's description and version, the
 * emitted `.mcp.json` definitions, and digests over the finished tree. The
 * index must describe what SHIPPED, so nothing here re-derives from `p` what
 * the tree already says.
 */
function indexEntryFor(
  p: { slug: string; displayName: string; skills: SkillSummary[] },
  files: Map<string, Buffer>,
  warnings: string[],
): MarketplaceIndexPlugin {
  const base = `plugins/${p.slug}`;
  const vendor = JSON.parse(files.get(`${base}/.claude-plugin/plugin.json`)!.toString('utf-8')) as {
    description?: unknown;
    version?: unknown;
  };
  const mcpBytes = files.get(`${base}/.mcp.json`);
  const mcpServers = mcpBytes
    ? ((JSON.parse(mcpBytes.toString('utf-8')) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {})
    : {};
  const extras: string[] = [];
  if (hasFolder(files, `${base}/commands`)) extras.push('commands');
  if (hasFolder(files, `${base}/hooks`)) extras.push('hooks');
  return {
    name: p.slug,
    description: typeof vendor.description === 'string' ? vendor.description : p.displayName,
    ...(typeof vendor.version === 'string' ? { version: vendor.version } : {}),
    digest: folderDigest(files, base),
    extras,
    skills: p.skills
      .filter((s) => {
        // The delivery protocol refuses backslashes and dot segments in
        // request paths (see resolveIndexedFolder), so a name failing the
        // shared safe-name rule would be an indexed folder no request can
        // ever fetch. The files stay in the tree: the plugin folder's digest
        // still covers them, and a clone still delivers them.
        if (isSafeSkillName(s.name)) return true;
        warnings.push(`${p.slug}: skill "${s.name}" cannot be a request path segment — left out of the index`);
        return false;
      })
      .map((s) => ({
        name: s.name,
        description: s.description,
        digest: folderDigest(files, `${base}/skills/${s.name}`),
      })),
    mcpServers,
  };
}

function hasFolder(files: Map<string, Buffer>, folder: string): boolean {
  const prefix = `${folder}/`;
  for (const key of files.keys()) if (key.startsWith(prefix)) return true;
  return false;
}

/** The files of a plugin's own folder that are the platform's or another step's to write, never copied as they are. */
const REWRITTEN_AT_ROOT = new Set([PLUGIN_MANIFEST_FILE, BUNDLE_MANIFEST_FILE, PLUGIN_MCP_FILE]);

/**
 * Whether a file of a plugin's own folder ships as it is: not the platform's
 * files (the manifests and `mcp.json` at the root, all rewritten by the
 * compiler), not the inline skills under `skills/` (copied by name, so a
 * clash resolves the same way everywhere), not the hexis extension folder
 * nor `.tool` files anywhere (manuals no other client runs).
 */
function isPluginOwnFile(rel: string): boolean {
  const top = rel.split('/')[0];
  if (top === 'skills' || top === HEXIS_EXTENSION_NS || rel.endsWith('.tool')) return false;
  return rel.includes('/') || !REWRITTEN_AT_ROOT.has(rel);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** First by (name, path) order wins; the loser is reported to `onClash`. */
function dedupeByName(
  list: SkillSummary[],
  onClash: (loser: SkillSummary, winner: SkillSummary) => void,
): SkillSummary[] {
  const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  const seen = new Map<string, SkillSummary>();
  const out: SkillSummary[] = [];
  for (const s of sorted) {
    const winner = seen.get(s.name);
    if (winner) {
      if (winner.path !== s.path) onClash(s, winner);
      continue;
    }
    seen.set(s.name, s);
    out.push(s);
  }
  return out;
}

/**
 * The portable half of a plugin's `mcpServers`: every entry the ONE
 * judgement accepts (a name a client can key on, a transport it speaks, the
 * field that transport needs), normalised, minus what a client cannot use —
 * `${VAR}` vault references in a url or a header. Null when there is no
 * server to ship; each server left out is reported with the judgement's
 * reason, so an omission is diagnosable.
 */
function portableMcp(
  servers: Record<string, unknown> | null,
  leftOut: (name: string, reason: string) => void,
): Record<string, Record<string, unknown>> | null {
  if (!servers) return null;
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, raw] of Object.entries(servers)) {
    const verdict = judgeMcpServerEntry(name, raw);
    if (!verdict.ok) {
      leftOut(name, verdict.reason);
      continue;
    }
    // Fields the judgement does not read (`startup_timeout_sec`, say) ride
    // along as declared — a client that knows one uses it, one that does
    // not ignores it — unless they hold a vault reference, which no client
    // can expand.
    // Built without a prototype, so a field spelled `__proto__` is a field
    // that survives to the serialised entry, not a prototype assignment.
    const extras: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    if (isRecord(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        if (JUDGED_KEYS.has(key) || containsVariableReference(JSON.stringify(value))) continue;
        extras[key] = value;
      }
    }
    if (verdict.transport === 'stdio') {
      out[name] = { ...verdict.entry, ...extras };
      continue;
    }
    const entry: Record<string, unknown> = { type: verdict.entry.type, url: verdict.entry.url };
    if (containsVariableReference(verdict.entry.url)) {
      leftOut(name, 'its url is expanded from the vault, which a client cannot do');
      continue;
    }
    if (verdict.entry.headers) {
      const headers: Record<string, string> = {};
      for (const [h, v] of Object.entries(verdict.entry.headers)) {
        if (!containsVariableReference(v)) headers[h] = v;
      }
      if (Object.keys(headers).length > 0) entry.headers = headers;
    }
    out[name] = { ...entry, ...extras };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** The server fields the judgement reads and normalises; every other field passes through. */
const JUDGED_KEYS = new Set(['type', 'url', 'command', 'args', 'env', 'cwd', 'headers']);
