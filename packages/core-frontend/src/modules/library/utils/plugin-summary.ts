import {
  currentKbLayout,
  isPersonalPluginFolder,
  pluginOfPath,
  skillUnderRoot,
} from '@bevel-software/platform-shared';
import { currentSpaceAddresses } from '../../spaces';
import type { PluginMembership } from '../services/library.api';
import type { PluginPrincipals, PluginSummary } from '../services/plugins.api';

/**
 * The folder under the old top `Plugins/` a catalogue path sits in, read as
 * a plugin's name, only where that layout is real: the path lies in a
 * Skills & Tools space kept in a folder of a repository it shares (the old
 * `Plugins` space). In a space that is its whole repository the plugins
 * list alone decides, so null there, whatever the space or its folders are
 * called. While no space is known yet, the old reading stands.
 */
export function oldLayoutPluginFolder(cataloguePath: string): string | null {
  const { spaces } = currentSpaceAddresses();
  if (spaces.length > 0) {
    const space = spaces.find(
      (s) => s.app === 'skills' && (cataloguePath === s.name || cataloguePath.startsWith(`${s.name}/`)),
    );
    if (!space || space.folder === '') return null;
  }
  return pluginOfPath(cataloguePath, currentKbLayout());
}

/**
 * The plugin a repository path sits in, by IDENTITY: the summary whose
 * folder holds the path (deepest wins, so a nested plugin beats the scope
 * around it). In the old layout, before the summaries have loaded or for
 * a path under a folder the catalog does not list, the folder name stands
 * in, which is what every plugin was called before the manifest became the identity. A
 * personal folder is a place, not a plugin: null.
 */
export function pluginNameForPath(
  repoPath: string,
  summaries: readonly Pick<PluginSummary, 'name' | 'folders'>[],
): string | null {
  // The catalog is the authority: whatever folder it lists as holding the
  // path names the plugin — under the old `Plugins/` root or in a space of
  // its own repository (`<Space>/<folder>`), which has no such root. Only a
  // path no listed folder holds, in the old layout only, falls back to the
  // folder name (see `oldLayoutPluginFolder`), and a personal shelf, which
  // the catalog never lists, to null.
  const held = pluginHoldingPath(repoPath, summaries);
  if (held) return held.name;
  const folder = oldLayoutPluginFolder(repoPath);
  if (folder === null) return null;
  return isPersonalPluginFolder(folder) ? null : folder;
}

/**
 * The listed plugin whose folder holds `repoPath` — the folder itself or
 * anything beneath it, deepest first, so a nested plugin beats the scope
 * around it. Whole segments only: a sibling folder sharing a prefix never
 * claims the path. Null when no listed plugin holds it (a path outside
 * every plugin, or inside one the catalog does not list for this caller).
 * The one place the rule lives, for every surface that asks which plugin
 * a path is in.
 */
export function pluginHoldingPath<S extends Pick<PluginSummary, 'folders'>>(
  repoPath: string,
  summaries: readonly S[],
): S | null {
  let best: { plugin: S; depth: number } | null = null;
  for (const plugin of summaries) {
    for (const folder of plugin.folders) {
      if (repoPath !== folder && !repoPath.startsWith(`${folder}/`)) continue;
      if (!best || folder.length > best.depth) best = { plugin, depth: folder.length };
    }
  }
  return best?.plugin ?? null;
}

/**
 * Which plugins hold a TOOL, in the shape a skill's memberships arrive in.
 *
 * The server sends none: a `.tool` manual and an `mcp.json` server are not
 * linked one by one the way a skill is, they are REACHED. So the membership
 * is derived from the two facts the browser already holds — where the file
 * is, and which roots each plugin's manifest points at:
 *
 *  - INLINE in the plugin whose folder holds the file (deepest wins, as
 *    everywhere else a path is attributed to a plugin);
 *  - LINKED into every other plugin one of whose linked roots holds it — the
 *    tool sits beside the skills that root brought in, and arrives with them.
 *
 * `granted` is always true: the grant a link needs is an access rule on a
 * SKILL's folder, and a tool has none to lose or repair.
 */
export function pluginsHoldingTool(
  repoPath: string,
  summaries: readonly Pick<PluginSummary, 'name' | 'folders' | 'linkedRoots'>[],
): PluginMembership[] {
  const inline = pluginHoldingPath(repoPath, summaries);
  const memberships: PluginMembership[] = [];
  if (inline) memberships.push({ name: inline.name, linked: false, granted: true });
  for (const summary of summaries) {
    if (summary === inline) continue;
    // `skillUnderRoot` is the one containment rule for a linked root, not a
    // rule about skills — a tool under the root is under it the same way.
    if (!(summary.linkedRoots ?? []).some((root) => skillUnderRoot(repoPath, root))) continue;
    memberships.push({ name: summary.name, linked: true, granted: true });
  }
  return memberships;
}

/** What a plugin is called on screen — its display name, else its identity. */
export function pluginLabel(name: string, summaries: readonly Pick<PluginSummary, 'name' | 'displayName'>[]): string {
  return summaries.find((s) => s.name === name)?.displayName || name;
}

/**
 * How a plugin describes its membership in prose.
 *
 * Membership is displayed as ACCESS-RULE PRINCIPALS — the roles and people
 * the plugin's access rules name — and never as a head-count of who can read the folder.
 * Three reasons, all load-bearing:
 *
 *  1. Expanding a role to its people needs the roster endpoint, which is
 *     admin-gated. A per-person list would render for admins and vanish for
 *     everyone else, so the same plugin would describe itself differently
 *     depending on who asked.
 *  2. Resolution is closeness-first with per-file overrides, so "who can read
 *     this folder" is not well-defined AT folder granularity. A person list
 *     would be false precision.
 *  3. These are the stored truth, and they are what `ManageAccessDialog` shows
 *     the moment a writer opens it — the two surfaces can never disagree.
 *
 * Consequence, accepted and permanent: no "{n} people" anywhere in the Library.
 */

/**
 * Names as written, users before roles — the order the run-by line reads in.
 * The plugin listing can name a person by email alone, with an empty
 * `name`, so a person reads as their name, else their email.
 */
function usersThenRoles(p: PluginPrincipals): string[] {
  return [...p.users.map((u) => u.name || u.email), ...p.roles].filter((s) => s.length > 0);
}

/** Roles before people — the order a share list reads in. */
function rolesThenUsers(p: PluginPrincipals): string[] {
  return [...p.roles, ...p.users.map((u) => u.name)].filter((s) => s.length > 0);
}

/**
 * Who runs the plugin: owners, falling back to writers, falling back to the
 * admins.
 *
 * The writer fallback is not a guess — owner ⊂ writer, and "who runs it" is
 * really "who can change it". The final fallback is a fact rather than a
 * placeholder: an Admin who may read a plugin may also change its access, so
 * a plugin with no named principals genuinely is run by them.
 */
export function ownersTextOf(summary: Pick<PluginSummary, 'owners' | 'writers'>): string {
  const owners = usersThenRoles(summary.owners);
  if (owners.length > 0) return owners.join(', ');
  const writers = usersThenRoles(summary.writers);
  if (writers.length > 0) return writers.join(', ');
  return 'the workspace admins';
}

/**
 * The people `ownersTextOf` names, as a list.
 *
 * Mirrors that helper's chain exactly — owners, else writers, else nobody — so
 * the sentence and the count of subjects in it can never disagree. It is a
 * separate function only because a "we asked them" toast needs the NAMES (to
 * take first names) while the verb beside them needs the COUNT, and prose
 * gives back neither. Shared by the locked plugin page and the index row's
 * Subscribe, which say the same thing after the same call.
 */
export function adminNamesOf(summary: Pick<PluginSummary, 'owners' | 'writers'>): string[] {
  const owners = usersThenRoles(summary.owners);
  if (owners.length > 0) return owners;
  return usersThenRoles(summary.writers);
}

/**
 * Who the plugin is shared with, or `null` when there is nothing honest to say
 * — either the reader list was withheld (the caller cannot read the plugin, and
 * a locked plugin never advertises its share list) or it resolved empty.
 * Callers drop the whole `· shared with …` clause on null rather than printing
 * a dangling half-sentence.
 */
export function readersTextOf(summary: Pick<PluginSummary, 'readers'>): string | null {
  const readers = summary.readers;
  if (!readers) return null;
  if (!readers.restricted) return 'everyone here';
  const named = rolesThenUsers(readers);
  return named.length > 0 ? named.join(', ') : null;
}

/** The folder a plugin's writes and links point at — its single `Plugins/<G>` folder. */
export function primaryFolderOf(summary: Pick<PluginSummary, 'folders'>): string | null {
  return summary.folders[0] ?? null;
}
