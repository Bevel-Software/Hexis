import fs from 'node:fs/promises';
import { logger } from '../../shared/logging.js';

const log = logger('plugins');
import path from 'node:path';
import { isPrivateAccessMd } from '../access-model/index.js';
import { isAbsence } from '../../shared/fs.contract.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { IAccessControl } from '../access/index.js';
import type { ISkillService } from '../skills/index.js';
import type { IToolManualService } from '../tool-manuals/index.js';
import { TtlCache } from '../../shared/ttl-cache.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import type { ISignal } from '../../contracts/state/index.js';
import type { PluginCatalogEntry, IPluginIndexService } from './plugins.contract.js';
import type { PluginLinkIndex } from './plugin-links.js';
import type { PluginSource } from './discovery/plugin-source.js';

const CACHE_TTL_MS = 60_000;

/** What one discovery pass keeps about a plugin, before the counts and verdicts. */
interface ScannedPlugin {
  folders: string[];
  /** The roots it links skills from — see `PluginSummary.linkedRoots`. */
  linkedRoots: string[];
  linksAreManaged: boolean;
  displayName: string;
  warnings: string[];
}

/**
 * The plugin index: every plugin folder in the default-branch KB, with its
 * caller-independent totals and access principals.
 *
 * Two decisions worth keeping straight:
 *
 *  - **Existence is an `access.md`, counting is not.** A plugin EXISTS because
 *    its folder carries an `access.md` — the file the provisioning endpoint
 *    seeds and the one every per-caller verdict (member / manager /
 *    discoverable) resolves against. A bare directory under `Plugins/` is NOT
 *    a plugin: git cannot record an empty folder, so deleting a plugin's files
 *    leaves its directory behind on live checkouts, and enumerating by
 *    directory would resurrect every such ghost. Counts come from the
 *    already-cached global catalogs — `skillService.listSkills(undefined)` and
 *    `toolManualService.listAllSummaries()` — bucketed by `pluginOfPath`. A
 *    second `walkFiles` pass would re-read the same tree and could disagree
 *    with the catalogs about what counts as a skill.
 *  - **Loose files are not plugins.** `Plugins/slack.tool` sits directly under
 *    the root, so it is a file, not a directory — the same ≥3-segment rule
 *    `pluginOfPath` applies, arrived at from the other side.
 *
 * Cached for {@link CACHE_TTL_MS} and dropped by `invalidate()` from the
 * file-change subscriber, so a grant committed on the default branch is
 * reflected within one round-trip rather than one TTL.
 */
export class PluginIndexService implements IPluginIndexService {
  private readonly cache: TtlCache<PluginCatalogEntry[]>;

  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly accessControl: IAccessControl,
    private readonly skillService: ISkillService,
    private readonly toolManualService: IToolManualService,
    private readonly kb: KbContext,
    /** Where plugins come from — the one discovery every catalog shares. */
    private readonly source: PluginSource,
    now: () => number = Date.now,
    /**
     * The link index, when the deployment has one: a plugin's skill count is
     * then inline PLUS linked. Optional so hosts composing their own service
     * set (and older tests) keep the inline-only count.
     */
    private readonly links?: PluginLinkIndex,
    /** The deployment's signal, so a drop made on one server-worker reaches the others' copies. Absent: this copy only. */
    signal?: ISignal,
  ) {
    this.cache = new TtlCache(CACHE_TTL_MS, now);
    this.dropped = new InvalidationRelay<null>(
      signal,
      { name: 'plugin-index-dropped' },
      () => this.invalidateLocal(),
      () => this.invalidateLocal(),
    );
  }

  /** Tells the other server-workers when this one drops the index. */
  private readonly dropped: InvalidationRelay<null>;

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  /** Drop the index, on this server-worker and on every other. For the code that made it stale. */
  invalidate(): void {
    this.invalidateLocal();
    this.dropped.announce(null);
  }

  /** Drop this server-worker's copy only. For a listener that already runs on every worker. */
  invalidateLocal(): void {
    this.cache.invalidate();
  }

  async catalog(): Promise<PluginCatalogEntry[]> {
    const cached = this.cache.get();
    if (cached) return cached;
    // See `TtlCache.begin`: taken before the read so an `invalidate()` that
    // lands mid-build discards this result instead of being overwritten by it.
    const token = this.cache.begin();
    const entries = await this.build();
    // A failed scan and a KB with genuinely no plugin folders both serve `[]`,
    // but only the second is a fact worth holding for the TTL. Caching the
    // failure would hide every plugin from every user for the full 60s AFTER
    // the cause is gone — a clone mid-creation, a readdir that raced a
    // checkout — and `invalidate()` only fires on a file-change event that may
    // never arrive in that window. So a degraded read is served, not stored,
    // and the next caller retries.
    if (entries === null) return [];
    this.cache.set(entries, token);
    return entries;
  }

  // --- internal --------------------------------------------------------------

   /**
   * Degrades on ANY failure rather than throwing. The Library must never break
   * because a plugin folder can't be read — same philosophy as the skill and
   * tool-manual scanners, and the reason the route's 500 is reserved for the
   * per-caller half.
   *
   * `null` is that degraded case and is deliberately NOT the same value as an
   * empty array: a KB with no plugin folders returns `[]`, which is true and
   * cacheable, while a failure returns `null`, which `catalog()` serves as `[]`
   * without storing it.
   */
  private async build(): Promise<PluginCatalogEntry[] | null> {
    try {
      const wsId = (await this.workspaceService.getOrCreateForBranch(this.kb.defaultBranch)).id;
      const kbRoot = path.join(await this.workspaceService.getWorkspacePath(wsId), this.kbDirName);

      const scanned = await this.scanFolders(kbRoot);
      if (scanned.size === 0) return [];
      const folders = new Map([...scanned].map(([name, p]) => [name, p.folders]));

      const [{ skillCounts, brokenLinkCounts }, toolCounts] = await Promise.all([
        this.countThroughLinks(folders),
        this.countTools(scanned),
      ]);

      const entries: PluginCatalogEntry[] = [];
      for (const [name, pluginFolders] of folders) {
        // One folder, one access boundary — the folder IS the plugin.
        const [primary] = pluginFolders;
        const [owners, writers, readers, isPrivate] = await Promise.all([
          this.accessControl.eligibleOwners(wsId, primary),
          this.accessControl.eligibleWriters(wsId, primary),
          this.accessControl.eligibleReaders(wsId, primary),
          this.readsAsPrivate(path.join(kbRoot, primary, 'access.md')),
        ]);
        entries.push({
          name,
          displayName: scanned.get(name)?.displayName ?? name,
          folders: pluginFolders,
          linkedRoots: scanned.get(name)?.linkedRoots ?? [],
          linksAreManaged: scanned.get(name)?.linksAreManaged ?? false,
          skillCount: skillCounts.get(name) ?? 0,
          toolCount: toolCounts.get(name) ?? 0,
          brokenLinks: brokenLinkCounts.get(name) ?? 0,
          owners,
          writers,
          readers,
          isPrivate,
          warnings: scanned.get(name)?.warnings ?? [],
        });
      }
      return entries.sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      log.warn(`plugin index unavailable: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * name → repo-relative plugin folder (always a single-element list), from
   * the configured source. Personal folders live under Plugins/ but are not
   * plugins: one exists per person, private by construction, and listing them
   * would put a locked row per employee in everyone's index. `exists` is the
   * source's existence rule (see `DiscoveredPlugin`) — for native plugins,
   * the `access.md` the class doc describes.
   */
  private async scanFolders(kbRoot: string): Promise<Map<string, ScannedPlugin>> {
    const byName = new Map<string, ScannedPlugin>();
    const discovered = await this.source.discover(kbRoot);
    for (const w of discovered.warnings) log.warn(w);
    for (const plugin of discovered.plugins) {
      if (plugin.personal || !plugin.exists) continue;
      byName.set(plugin.name, {
        folders: [plugin.folder],
        linkedRoots: plugin.linkedRoots,
        linksAreManaged: plugin.linksAreManaged,
        displayName: plugin.displayName,
        // Discovery prefixes what it says about one plugin with that
        // plugin's folder; the page names the plugin already, so the
        // prefix goes. Whatever names no folder (an unreadable registry)
        // stays in the log alone.
        warnings: discovered.warnings
          .filter((w) => w.startsWith(`${plugin.folder}: `) || w.startsWith(`${plugin.folder}/`))
          .map((w) => w.slice(plugin.folder.length).replace(/^[:/]\s*/, '')),
      });
    }
    return byName;
  }

  /**
   * Two counts from ONE read of the link index — the membership is built
   * once per cold catalog, not once per count: `TtlCache` has no
   * single-flight, so two concurrent readers of an empty cache would each
   * discover the tree and resolve every linked skill's access.
   *
   *  - `skillCounts`: with links, a skill counts for EVERY plugin that holds
   *    it — inline in its folder, or linked from a manifest. Personal folders
   *    are already absent from the membership (they are places, not plugins).
   *  - `brokenLinkCounts`: how many linked skills each plugin's members
   *    cannot read — memberships reported as linked but not granted. From the
   *    UNFILTERED index, so the count reaches the plugin's managers even when
   *    the missing grant locks them out of the skill too.
   *
   * Without a link index: skills bucket by folder, and no link can be broken.
   */
  private async countThroughLinks(
    folders: Map<string, string[]>,
  ): Promise<{ skillCounts: Map<string, number>; brokenLinkCounts: Map<string, number> }> {
    const skillCounts = new Map<string, number>();
    const brokenLinkCounts = new Map<string, number>();
    if (!this.links) {
      // `undefined` is the documented GLOBAL, unfiltered mode — counts are a
      // property of the plugin, not of who is asking.
      return {
        skillCounts: bucketByFolder(await this.skillService.listSkills(undefined), folders),
        brokenLinkCounts,
      };
    }
    for (const memberships of (await this.links.membership()).bySkill.values()) {
      for (const m of memberships) {
        skillCounts.set(m.name, (skillCounts.get(m.name) ?? 0) + 1);
        if (m.linked && !m.granted) brokenLinkCounts.set(m.name, (brokenLinkCounts.get(m.name) ?? 0) + 1);
      }
    }
    return { skillCounts, brokenLinkCounts };
  }

  /**
   * Tools belong to the plugin whose FOLDER holds them — matched by path
   * prefix against the discovered folders, not by `pluginOfPath`'s
   * second-segment rule, so a dialect plugin nested three folders deep still
   * counts the servers its bundle expands.
   *
   * And to every plugin one of whose LINKED ROOTS holds them. A root is a
   * skill folder or a folder of skills, and a `.tool` manual sitting beside
   * those skills reaches the plugin the same way they do — the plugin's page
   * lists it, so the plugin's total has to count it. Once per plugin: a root
   * inside the plugin's own folder says nothing the folder did not say first.
   *
   * Without a link index, inline only — the same degradation `countThroughLinks`
   * makes for skills. A host that composes no link index has asked for totals
   * that count what each plugin's folder holds, and a catalog that counted a
   * plugin's linked tools while leaving its linked skills out would describe a
   * plugin that exists nowhere.
   */
  private async countTools(scanned: Map<string, ScannedPlugin>): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const plugins = [...scanned].map(([name, p]) => ({
      name,
      folders: p.folders,
      roots: this.links ? p.linkedRoots : [],
    }));
    const bump = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const tool of await this.toolManualService.listAllSummaries()) {
      const inline = plugins.find((p) => p.folders.some((f) => tool.path.startsWith(`${f}/`)));
      if (inline) bump(inline.name);
      for (const p of plugins) {
        if (p === inline) continue;
        if (p.roots.some((root) => tool.path.startsWith(`${root}/`))) bump(p.name);
      }
    }
    return counts;
  }

  /**
   * What the plugin's own access.md says of itself — see
   * `PluginCatalogEntry.isPrivate`. Read from disk rather than through the
   * resolver: the mark reflects the file's frontmatter as written. An
   * ABSENT file makes no statement (false: a plugin discovered by its
   * manifest may have no rules yet); any other failure to read it is a real
   * one and propagates, so the catalog never claims a privacy verdict it
   * could not inspect — `build` degrades the whole read, as for any fault.
   */
  private async readsAsPrivate(accessMdPath: string): Promise<boolean> {
    try {
      return isPrivateAccessMd(await fs.readFile(accessMdPath, 'utf8'));
    } catch (err) {
      if (isAbsence(err)) return false;
      throw err;
    }
  }
}

/**
 * Count items per plugin by FOLDER PREFIX against the discovered folders —
 * not by `pluginOfPath`'s second-segment rule, which would file a nested
 * plugin's skills under its grouping folder. Items in no plugin count nowhere.
 */
function bucketByFolder(items: { path: string }[], folders: Map<string, string[]>): Map<string, number> {
  const counts = new Map<string, number>();
  const byFolder = [...folders.entries()].map(([name, [folder]]) => ({ name, prefix: `${folder}/` }));
  for (const item of items) {
    const owner = byFolder.find((f) => item.path.startsWith(f.prefix));
    if (!owner) continue;
    counts.set(owner.name, (counts.get(owner.name) ?? 0) + 1);
  }
  return counts;
}

/**
 * A plugin folder's path BELOW the plugins root: `GTM`, or `teams/deep`.
 *
 * The key a join request is cut by — its branch, and the row that records it
 * — so it lives here rather than in any one of the three places that need to
 * compute it. The whole path, not the basename, so two plugins whose folders
 * share a basename can never share a branch; and it survives a rename of the
 * plugin's identity, which moves no folder.
 */
export function pluginFolderBelowRoot(folder: string): string {
  return folder.slice(folder.indexOf('/') + 1);
}
