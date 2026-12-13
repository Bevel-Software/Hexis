import type { IFsProbe, ITreeWalker, WalkListener } from '../../../shared/fs.contract.js';

/**
 * Plugin DISCOVERY as an interface — the one seam between "what a plugin is
 * on disk" and everything that consumes plugins (the plugin index, the link
 * index, the tool-manual scanner, the compiler).
 *
 * Two providers implement it:
 *
 *   - `native.source.ts`  — the Agent Plugins layout this platform writes:
 *                           `Plugins/<Name>/plugin.json` (+ `mcp.json`,
 *                           `access.md`, the hexis extension block).
 *   - `bundle-dialect/`   — a customer's source layout: `plugin.bundle.json`
 *                           files at any depth, pointing at skill roots and at
 *                           an MCP profile in a registry. Read-only, and
 *                           deletable as a unit once that customer migrates.
 *
 * Consumers see only {@link DiscoveredPlugin}: parsed objects, never files.
 * A provider that reads a different file shape changes nothing downstream.
 */
export interface DiscoveredPlugin {
  /**
   * The plugin's IDENTITY everywhere a URL, a grant or a marketplace names
   * it: the manifest's `name` — an Agent Plugins identifier — or the folder
   * name folded into one when the manifest declares none it can be. A bundle
   * plugin's is the bundle's `name`. Unique per source.
   */
  name: string;
  /**
   * What a person sees it called: the manifest's `displayName`, else its
   * `name`. The manifest is the only source — never the folder. (The bundle
   * dialect's own folder rule is resolved INTO the manifest it synthesizes,
   * so the shared reader still says what the source reports.)
   */
  displayName: string;
  /** Repo-relative folder holding the plugin, e.g. `Plugins/GTM`. */
  folder: string;
  /** The same folder relative to the plugins root, e.g. `GTM` or `functional/x/y`. */
  relFolder: string;
  /** A personal folder (`Plugins/personal/<email part>-<id>`, or a legacy `Plugins/personal-<id>`): a place, not a plugin. */
  personal: boolean;
  /**
   * Whether the plugin EXISTS by the index's rule. Native: its folder carries
   * an `access.md` (a bare directory is a ghost git left behind). Dialect:
   * always — the bundle file is the existence.
   */
  exists: boolean;
  /** The Agent Plugins manifest, parsed (a dialect synthesises one). Null when absent or unparsable. */
  manifest: Record<string, unknown> | null;
  /** The manifest's raw text, for readers that want the extension block verbatim (native only). */
  manifestText: string | null;
  /** Repo-relative roots the plugin LINKS skills from — a skill folder or a folder of skills. */
  linkedRoots: string[];
  /** The `mcpServers` map of the plugin's `mcp.json`, parsed; null when it has none. */
  mcpServers: Record<string, unknown> | null;
  /** The raw `mcp.json` text, when it exists on disk (native only). */
  mcpJsonText: string | null;
  /**
   * The repo-relative FILE the plugin's manifest was read from: the native
   * `plugin.json`, or a dialect's own file. Whoever may not read it may not
   * see the plugin. Named here so no consumer has to guess the layout.
   */
  manifestPath: string;
  /**
   * The repo-relative FILE `mcpServers` was read from: the native
   * `mcp.json`, or the registry a dialect expands its profile through.
   * Null when there are no servers. Whoever may not read it gets none of them.
   */
  mcpServersPath: string | null;
  /**
   * Whether hexis manages this plugin's links — writes them, grants the
   * plugin's principal on the skill, reports a missing grant as needing
   * repair. False for a dialect, whose links are plain references and whose
   * skills' own scopes decide readability.
   */
  linksAreManaged: boolean;
}

export interface Discovery {
  plugins: DiscoveredPlugin[];
  /** What was skipped and why — unparsable files, unknown profiles. */
  warnings: string[];
  /**
   * HOLES: identity-bearing things that exist but could NOT be read
   * (permissions, I/O), repo-relative — a folder that could not be listed,
   * a manifest or bundle that could not be opened. Nothing behind a hole is
   * in `plugins`: not absent, unseen, and never listed under a guessed name.
   * A file that carries no identity (an `mcp.json`) is never a hole; its
   * failure is a warning. A reader that only shows what it can carries on
   * (the catalog does); a WRITER that keys a change on the set of plugins
   * (a rename claiming a name) must refuse while this is not empty, or it
   * may take an identity it could not see.
   */
  unreadable: string[];
  /**
   * Every folder a plugin CLAIMS, repo-relative — in `plugins` or not: a
   * twin skipped for sharing a slug, a manifest that could not be read.
   * Nothing beneath a claimed folder is a plugin to discovery, so nothing
   * may be CREATED beneath one either: a plugin made inside a skipped twin
   * would be listed by no catalog. `plugins` answers "what is there";
   * this answers "where may nothing new go".
   */
  claimed: string[];
}

/** What one walk yields when discovery shares it: the plugins, and every hole the walk met anywhere. */
export interface PluginSourceWalk {
  discovery: Discovery;
  /** Every folder the walk could not list, repo-relative — under the plugins root or anywhere else. */
  holes: string[];
}

/**
 * A space kept outside the first repository, as a place to look for plugins.
 * Such a space has no plugins root: its whole folder is walked, and a plugin
 * is any folder below it that carries a manifest. Nothing in it is a
 * personal folder, and only this platform's own manifest is read there.
 */
export interface SpaceToDiscover {
  /** The space's folder from the repository's root; `''` is the whole repository. */
  folder: string;
  /** How the tree is read when it has no working copy. Absent: from the disk. */
  files?: ITreeWalker & IFsProbe;
}

export interface PluginSource {
  /** A short name for logs and the settings screen. */
  readonly dialect: string;
  /**
   * Enumerate the plugins in a KB checkout: those under the plugins root, or,
   * with `space`, those of a space of another repository whose tree is at
   * `kbRoot`. Paths are from the repository's root either way. Never throws:
   * a broken tree yields warnings.
   */
  discover(kbRoot: string, space?: SpaceToDiscover): Promise<Discovery>;
  /**
   * Discover while driving other listeners from the SAME walk — a writer
   * that needs plugins and grant files alike reads the tree once, and sees
   * one set of holes. Optional: a source that cannot share its walk is
   * discovered on its own and the caller walks separately.
   */
  walkWith?(kbRoot: string, listeners: readonly WalkListener[]): Promise<PluginSourceWalk>;
}
