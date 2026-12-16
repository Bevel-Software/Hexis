import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HEXIS_EXTENSION_NS,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MCP_FILE,
  PLUGIN_MANIFEST_SCHEMA,
  PLUGIN_MCP_SCHEMA,
  pluginManifestName,
  decodeSkillText,
  validateSkillMarkdown,
  type SkillValidationDiagnostic,
} from '@bevel-software/platform-shared';
import { BUNDLE_FILE as BUNDLE_MANIFEST_FILE } from '../discovery/bundle-dialect/bundle.source.js';
import type { ITreeWalker } from '../../../shared/fs.contract.js';
import { containsVariableReference } from '../../../shared/variable-refs.js';
import { judgeMcpServerEntry } from '../../tool-manuals/index.js';
import type { SkillSummary } from '../../skills/index.js';
import type { LinkMembership } from '../plugin-links.js';
import type { DiscoveredPlugin } from '../discovery/plugin-source.js';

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
 * A skill whose stored SKILL.md fails the Agent Skills validation enters no
 * bundle: its failed rules, then one `export.withheld` entry, travel on the
 * tree's `skillValidation` channel, never in `warnings`.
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
  /**
   * The blocking errors of the skills withheld from the tree: never part of
   * `warnings`. Every failed Agent Skills rule of the stored bytes, then one
   * `export.withheld` entry per skill stating the outcome: no bundle
   * contains this skill, and the stored files remain unchanged.
   */
  skillValidation: SkillValidationDiagnostic[];
  /** The plugin slugs the tree carries, in marketplace order. */
  plugins: string[];
}

const BUNDLE_NAME = 'hexis-all';
const SKILLS_PLUGIN_NAME = 'skills-and-knowledge';
/** Slugs the compiler emits itself; a real plugin may not take them. */
const RESERVED_SLUGS = new Set([BUNDLE_NAME, SKILLS_PLUGIN_NAME]);
const NEVER_SHIPPED = new Set(['access.md', '.bevelignore']);
/** The code of the compiler diagnostic that states a withheld skill's delivery outcome. */
const EXPORT_WITHHELD = 'export.withheld';

export async function compileMarketplace(input: CompileInput): Promise<VirtualTree> {
  const { disk, kbRoot, skills, plugins, membership, readable, options } = input;
  const files = new Map<string, Buffer>();
  const warnings: string[] = [];
  const skillValidation: SkillValidationDiagnostic[] = [];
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
      // A SKILL.md the verdict loop judged is shipped from the judged bytes,
      // never reread: the folder copy, the flat copy and the bundle copies
      // must all materialize exactly what was validated.
      const pinned = judged.get(`${folder}/${rel}`);
      put(`${dest}/${rel}`, pinned ?? (await fs.readFile(path.join(abs, rel))));
    }
  };

  // One verdict per skill, resolved once, on the BYTES on disk: access (the
  // caller's verdict) and the Agent Skills standard. A skill that cannot be
  // read, or that fails THE shared validation of its actual stored bytes, is
  // omitted from the tree with its blocking diagnostics in `skillValidation`,
  // from EVERY bundle, and never blocks an unrelated valid plugin. The
  // catalog's scan-time verdict is deliberately not consulted here: a catalog
  // is a cache, and an external push can invalidate it under the TTL, so only
  // the bytes being shipped are the bytes judged.
  const portable = new Map<string, SkillSummary>();
  // The SKILL.md bytes each verdict judged, by skill path. The copies below
  // reread the folder, so a source changed between verdict and copy would
  // otherwise ship bytes nobody judged; every copy materializes the judged
  // bytes instead.
  const judged = new Map<string, Buffer>();
  // The skill folders the standard refused (a read error, non-UTF-8 bytes, a
  // failed rule). Their files must reach no bundle through ANY path: the
  // plugin folder copy below is the one that could still carry them.
  const withheld = new Set<string>();
  const withhold = (name: string, skillPath: string, why: string, ...diags: SkillValidationDiagnostic[]) => {
    withheld.add(skillPath);
    skillValidation.push(...diags, withheldDiagnostic({ name, path: skillPath }, why));
  };
  /** Read, decode and validate one stored SKILL.md; a refusal lands in `withheld`. The judged bytes otherwise. */
  const judgeSkillMd = async (name: string, skillPath: string): Promise<Buffer | null> => {
    const storedPath = `${skillPath}/SKILL.md`;
    let stored: Buffer;
    try {
      stored = await fs.readFile(path.join(kbRoot, skillPath, 'SKILL.md'));
    } catch (err) {
      withhold(name, skillPath, `its SKILL.md could not be read: ${detailOf(err)}`);
      return null;
    }
    const decoded = decodeSkillText(stored, storedPath);
    if (!decoded.ok) {
      withhold(name, skillPath, 'its SKILL.md is not valid UTF-8 text', decoded.error);
      return null;
    }
    const checked = validateSkillMarkdown({
      text: decoded.text,
      expectedDirectoryName: path.basename(skillPath),
      path: storedPath,
    });
    if (!checked.valid) {
      withhold(name, skillPath, 'its stored SKILL.md fails the Agent Skills validation', ...checked.errors);
      return null;
    }
    judged.set(storedPath, stored);
    return stored;
  };
  for (const s of skills) {
    if (!(await readable(`${s.path}/SKILL.md`))) continue;
    if ((await judgeSkillMd(s.name, s.path)) !== null) portable.set(s.path, s);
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
    const inline = [...portable.values()].filter((s) => s.path.startsWith(`${plugin.folder}/`));
    const linked = links.linkedSkills
      .map((p) => portable.get(p))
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
  const leftovers = [...portable.values()].filter((s) => !covered.has(s.path));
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
    if (p.folder) {
      // The catalog dedupes same-named skills, so a plugin folder can hold a
      // SKILL.md no catalog entry names — and outside `skills/` the folder
      // copy below would ship its files whatever the validation said. Judge
      // every SKILL.md folder this copy could carry (a skill folder is a
      // leaf, as the catalog scans them) before the copy: the same verdict,
      // a refusal into `withheld`, and valid bytes pinned for the copy.
      const uncatalogued = (await disk.walkFiles(path.join(kbRoot, p.folder), (name) => name === 'SKILL.md')).sort(
        (a, b) => a.split('/').length - b.split('/').length,
      );
      const judgedFolders: string[] = [];
      for (const rel of uncatalogued) {
        const skillPath = rel === 'SKILL.md' ? p.folder : `${p.folder}/${rel.slice(0, -'/SKILL.md'.length)}`;
        // A skill folder is a leaf, as the catalog scans them: a SKILL.md
        // inside one is a bundled asset, not a skill of its own.
        if (judgedFolders.some((f) => skillPath === f || skillPath.startsWith(`${f}/`))) continue;
        judgedFolders.push(skillPath);
        if (judged.has(`${skillPath}/SKILL.md`) || withheld.has(skillPath)) continue;
        if (!(await readable(`${skillPath}/SKILL.md`))) continue;
        await judgeSkillMd(path.basename(skillPath), skillPath);
      }
      // The catalog scans the whole plugins root, so an inline skill need not
      // sit in `skills/`, and the folder copy below would ship its files
      // whatever the validation said. A folder the standard refused is
      // excluded here, so a withheld skill reaches no bundle by any path.
      const refused = [...withheld].filter((w) => w.startsWith(`${p.folder}/`));
      await copyReadable(p.folder, base, (rel) => {
        if (!isPluginOwnFile(rel)) return false;
        const inner = `${p.folder}/${rel}`;
        return !refused.some((w) => inner === w || inner.startsWith(`${w}/`));
      });
    }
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
    [...portable.values()].sort((a, b) => a.path.localeCompare(b.path)),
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

  return { files, warnings, skillValidation, plugins: claudeEntries.map((e) => e.slug) };
}

// --- helpers ------------------------------------------------------------------

/** An error's message, for a diagnostic that names what went wrong. */
function detailOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The diagnostic that states a withheld skill's delivery outcome: no bundle
 * contains it, and the stored files remain unchanged. It travels AFTER the
 * failed rules that caused the withholding, so one read of the channel gives
 * both the cause and the effect.
 */
function withheldDiagnostic(skill: Pick<SkillSummary, 'name' | 'path'>, why: string): SkillValidationDiagnostic {
  const storedPath = `${skill.path}/SKILL.md`;
  return {
    path: storedPath,
    field: 'frontmatter',
    code: EXPORT_WITHHELD,
    message:
      `Skill "${skill.name}" (${skill.path}) is withheld: its portable export is blocked because ${why}. ` +
      'No bundle contains this skill, and the stored files remain unchanged.',
    correction: `Repair the skill in the workspace at ${storedPath}, then export it again.`,
  };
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
