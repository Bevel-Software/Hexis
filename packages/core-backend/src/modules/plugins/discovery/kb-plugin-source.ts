import path from 'node:path';
import { PLUGIN_MANIFEST_FILE, pluginManifestName, type KbLayout } from '@bevel-software/platform-shared';
import type { DiscoveredPlugin, Discovery, PluginSource, PluginSourceWalk } from './plugin-source.js';
import type { IFsProbe, ITreeWalker, WalkListener } from '../../../shared/fs.contract.js';
import type { KbContext } from '../../../shared/kb-context.js';
import { readNativePlugin } from './native.source.js';
import { BUNDLE_FILE, loadRegistry, readBundlePlugin } from './bundle-dialect/bundle.source.js';
import type { McpRegistry } from './bundle-dialect/registry.js';

/**
 * THE plugin source: a LISTENER on the one walk of the checkout
 * (`walkKb`), reading every folder under the plugins root in whichever of
 * the two file shapes it carries.
 *
 *   plugin.json          → a native plugin (this platform's layout)
 *   plugin.bundle.json   → a bundle (the customer dialect, read-only)
 *
 * Nothing else is a plugin. A folder's POSITION means nothing: the legacy
 * rule "everything directly under the root is a plugin" is retired by the
 * `plugin-manifests` boot step, which writes the manifest into every such
 * folder once, so discovery never has to guess.
 *
 * A folder that IS a plugin claims everything beneath it (its `skills/` are
 * its own) — the walk still visits what lies beneath, for the other
 * listeners; this one ignores it. When a folder carries both files the
 * manifest wins, so a bundle migrated in place stops being read as a bundle
 * the moment a `plugin.json` lands beside it. Two plugins with one name keep
 * the first by path (the walk's order) and warn about the second — a name is
 * an identity to people and URLs, and two folders answering to it would be
 * two plugins with one key.
 *
 * Holes — a folder under the root that could not be listed, an identity
 * file that could not be read — are counted in `unreadable`: nothing behind
 * them is listed, and a writer refuses while they exist.
 *
 * No setting picks a dialect. Nothing to configure means nothing to document
 * and nothing to remove but the `else if` that reads bundles.
 */
export class KbPluginSource implements PluginSource {
  readonly dialect = 'kb';

  constructor(
    private readonly disk: ITreeWalker & IFsProbe,
    /** Read per walk, never captured: the plugins root is renameable from the setup screen. */
    private readonly kb: Pick<KbContext, 'layout'>,
  ) {}

  async discover(kbRoot: string): Promise<Discovery> {
    return (await this.scan(kbRoot, [])).discovery;
  }

  async discoverDeclarations(kbRoot: string): Promise<Discovery> {
    return (await this.scan(kbRoot, [], { declarationsOnly: true })).discovery;
  }

  async walkWith(kbRoot: string, listeners: readonly WalkListener[]): Promise<PluginSourceWalk> {
    return this.scan(kbRoot, listeners);
  }

  /** Only declaration reads can prune the walk. Other listeners need all folders and holes. */
  private async scan(
    kbRoot: string,
    listeners: readonly WalkListener[],
    { declarationsOnly = false }: { declarationsOnly?: boolean } = {},
  ): Promise<PluginSourceWalk> {
    const warnings: string[] = [];
    const registry = await loadRegistry(kbRoot, warnings);
    const listener = pluginListener(this.disk, kbRoot, this.kb.layout, registry, warnings);
    const { holes } = await this.disk.walkKb(
      kbRoot,
      [listener.listener, ...listeners],
      declarationsOnly ? { leaf: listener.leaf } : undefined,
    );
    return { discovery: listener.result(), holes };
  }
}

function pluginListener(
  disk: IFsProbe,
  kbRoot: string,
  layout: KbLayout,
  registry: McpRegistry | null,
  warnings: string[],
): { listener: WalkListener; leaf(dir: { rel: string }): boolean; result(): Discovery } {
  const { pluginsDir } = layout;
  const unreadable: string[] = [];
  const plugins: DiscoveredPlugin[] = [];
  const seen = new Map<string, string>();
  /** Folders claimed as plugins (or as holes standing where a plugin may be): nothing beneath is looked at. */
  const claimed: string[] = [];

  const underRoot = (rel: string) => rel === pluginsDir || rel.startsWith(`${pluginsDir}/`);
  const beneathClaimed = (rel: string) => claimed.some((c) => rel === c || rel.startsWith(`${c}/`));

  // Uniqueness is judged on the MANIFEST SLUG, not the raw name: `Sales Team`
  // and `sales-team` fold to one slug, and the slug is what the compiled
  // marketplace keys a plugin on — two folders sharing it would be two
  // plugins with one key and one of them silently overwritten.
  const claim = (plugin: DiscoveredPlugin): void => {
    const key = pluginManifestName(plugin.name);
    const twin = seen.get(key);
    if (twin) {
      warnings.push(`${plugin.folder}: plugin name "${plugin.name}" is already used by ${twin} — plugin skipped`);
      return;
    }
    seen.set(key, plugin.folder);
    plugins.push(plugin);
  };

  return {
    // onDir runs before leaf, so a manifest just found already claims this
    // folder. Outside the plugins tree only its ancestors can lead to
    // declarations.
    leaf: ({ rel }) => rel !== '' && (underRoot(rel) ? claimed.includes(rel) : !pluginsDir.startsWith(`${rel}/`)),
    listener: {
      async onDir(rel, entries) {
        if (!underRoot(rel) || rel === pluginsDir || beneathClaimed(rel)) return;
        const has = (name: string) => entries.some((e) => e.isFile() && e.name === name);
        const dir = path.join(kbRoot, rel);
        const relFolder = rel.slice(pluginsDir.length + 1);
        if (has(PLUGIN_MANIFEST_FILE)) {
          claimed.push(rel);
          // A manifest that could not be read: a hole, and still claimed.
          const native = await readNativePlugin(disk, dir, rel, relFolder, warnings, unreadable, layout);
          if (native) claim(native);
        } else if (has(BUNDLE_FILE)) {
          claimed.push(rel);
          const bundle = await readBundlePlugin(dir, rel, relFolder, registry, warnings, unreadable, layout);
          if (bundle) claim(bundle);
        }
      },
      onHole(rel, err) {
        // A folder under the root that could not be listed hides every plugin
        // beneath it; said out loud rather than letting the catalog shrink in
        // silence, and COUNTED so a writer can tell an incomplete listing from
        // a complete one. (Holes elsewhere in the tree are the walk's to report.)
        if (!underRoot(rel) || beneathClaimed(rel)) return;
        warnings.push(`${rel}: could not be read — ${err instanceof Error ? err.message : String(err)}`);
        unreadable.push(rel);
      },
    },
    result: () => ({ plugins, warnings, unreadable, claimed }),
  };
}
