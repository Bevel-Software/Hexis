import {
  DEFAULT_BRANCH,
  currentKbLayout,
  pluginOfPath,
  isPersonalPluginFolder,
} from '@bevel-software/platform-shared';
import { matchPath } from 'react-router-dom';
import { kbFileUrl } from '../../workspace';
import {
  SPACE_APP_ROOT,
  addressInSpace,
  cataloguePlaceOf,
  isIdSegment,
  parseSpaceHref,
  personalCataloguePlaceOf,
  personalSpaceAddress,
  withAddressParam,
  type ReachableSpace,
} from '../../spaces';
import type { LibraryFilter } from '../utils/status';
import { PERSONAL_PLUGIN_NAME } from '../utils/personal-plugin';

/**
 * The Library's URL↔selection mapping, in one place and in both directions.
 *
 * Pure functions rather than logic inside the layout, because three surfaces
 * need them: the layout (to light the right sidebar row), every page that links
 * to a plugin, and the tests. Keeping the pair together is what makes the round
 * trip auditable — a path that maps to a filter must map back to itself.
 */

/**
 * The Library's mount point inside the shell (`CORE_APPS` `skills-tools`).
 * The address of a space of Skills & Tools starts with it, so the two are
 * one value.
 */
export const LIBRARY_ROOT = SPACE_APP_ROOT.skills;

/**
 * "Connect your tools" — a Skills & Tools page, inside `LibraryLayout` like the
 * welcome page, so it gets the sidebar, its toggle and the selected tab. The
 * route (`LibraryRoutes`) is the segment, the shell's `/connect` redirect and
 * every in-app link use the full path — both from here. The server keeps
 * handing out `/connect`, which redirects here.
 */
export const CONNECT_TOOLS_SEGMENT = 'connect';
export const CONNECT_TOOLS_PATH = `${LIBRARY_ROOT}/${CONNECT_TOOLS_SEGMENT}`;

/**
 * What the sidebar should show as selected for a path. `null` on the pages that
 * are not a filtered view of the catalog — the item pages and the plugin
 * pages — where the gallery rows are all inactive.
 *
 * The root IS Everything: the Library opens on the whole catalog, plugins
 * included.
 *
 * `matchPath` hands params back RAW (react-router decodes neither here nor in
 * `useParams`), so a plugin named `Sales & Ops` arrives as `Sales%20%26%20Ops`
 * and has to be decoded to match the catalog's folder name. The plugin page owes
 * the same decode on `useParams().plugin`; a team's name is read the same way.
 */
export function libraryFilterForPath(pathname: string): LibraryFilter | null {
  // Spelled exactly: `/skills-and-tools/Plugins/sales` is a folder of the
  // space called "Plugins", not the page of a plugin (see `space-address.ts`).
  const exact = { end: true, caseSensitive: true };
  if (matchPath({ path: LIBRARY_ROOT, end: true }, pathname)) return { kind: 'all' };
  if (matchPath({ path: `${LIBRARY_ROOT}/owned`, ...exact }, pathname)) return { kind: 'owned' };
  if (matchPath({ path: `${LIBRARY_ROOT}/yours`, ...exact }, pathname)) return { kind: 'ungrouped' };
  const team = matchPath({ path: `${LIBRARY_ROOT}/teams/:group`, ...exact }, pathname);
  if (team?.params.group) return { kind: 'team', group: decodeSegment(team.params.group) };
  const plugin = matchPath({ path: `${LIBRARY_ROOT}/plugins/:plugin`, ...exact }, pathname);
  if (plugin?.params.plugin) return { kind: 'group', plugin: decodeSegment(plugin.params.plugin) };
  return null;
}

/** The path a sidebar selection navigates to. */
export function pathForLibraryFilter(filter: LibraryFilter): string {
  switch (filter.kind) {
    case 'all':
      return LIBRARY_ROOT;
    case 'owned':
      return `${LIBRARY_ROOT}/owned`;
    case 'ungrouped':
      return `${LIBRARY_ROOT}/yours`;
    case 'team':
      return pathForTeam(filter.group);
    case 'group':
      return pathForPlugin(filter.plugin);
  }
}

/** The route for one plugin — member view or locked view, the page decides. */
export function pathForPlugin(plugin: string): string {
  return `${LIBRARY_ROOT}/plugins/${encodeURIComponent(plugin)}`;
}

/** The route for one team's lens: what the group can use, as cards. */
export function pathForTeam(group: string): string {
  return `${LIBRARY_ROOT}/teams/${encodeURIComponent(group)}`;
}

/**
 * The page of one space of Skills & Tools, which says what is in it: the
 * space's root, `/skills-and-tools/<Space name>`.
 */
export function pathForSpace(space: ReachableSpace): string {
  return addressInSpace(space);
}

/** The Library's HOME: Everything, plugins and all. */
export function pathForPluginsIndex(): string {
  return LIBRARY_ROOT;
}

/**
 * Read a `:plugin` route param. React-router 7 hands params back RAW from both
 * `matchPath` and `useParams`, so every reader owes this decode — and a
 * malformed escape (`%zz`, from a hand-edited or truncated link) THROWS, which
 * would blank the page. A bad link is a bad link, not a crash: fall back to the
 * raw segment and let the plugin simply not be found.
 */
export function decodePluginSegment(raw: string): string {
  return decodeSegment(raw);
}

/**
 * The CANONICAL URL of a library item: the address of its file, in its
 * space, on the default branch (`/skills-and-tools/<Space>/<path in the
 * space>`). One address for a file wherever it is linked from: a card, the
 * sidebar's tree and a link in a page all land on the same page.
 * `WorkspaceItemRoute` is what draws the skill's or the tool's page there
 * instead of the raw file.
 *
 * For a skill, pass the FILE inside the folder (`<skillPath>/SKILL.md`, a
 * reference doc, a script) — each file of a multi-file skill has its own URL,
 * and the page opens on that tab. A bare skill-folder URL opens SKILL.md.
 *
 * Takes the item's catalogue path (`<Space>/<path in the space>`), as the
 * catalogue hands it out for every space. An item that lies in no space has
 * no address, and so no page: its card leads to the Library's home.
 */
export function urlForItemFile(kbDirName: string, cataloguePath: string): string {
  // An item of the person's own space is on no branch: it has the personal space's address.
  const own = personalCataloguePlaceOf(cataloguePath);
  if (own) return personalSpaceAddress('skills', own.inside);
  const place = cataloguePlaceOf(cataloguePath);
  return (place && kbFileUrl(place.branch, `${kbDirName}/${place.path}`)) ?? LIBRARY_ROOT;
}

/**
 * {@link urlForItemFile} for a caller that holds the file's workspace path
 * (`<kb folder>/<path in the repository>`) and the branch it is on.
 */
export function urlForWorkspaceFile(workspacePath: string, branch: string = DEFAULT_BRANCH): string {
  return kbFileUrl(branch, workspacePath) ?? LIBRARY_ROOT;
}

/** The canonical URL of one file of a skill (default: its SKILL.md). */
export function urlForSkillFile(kbDirName: string, skillPath: string, file = 'SKILL.md'): string {
  return urlForItemFile(kbDirName, `${skillPath}/${file}`);
}

/**
 * The canonical URL of one MCP server declared in a plugin's `mcp.json`.
 *
 * One `mcp.json` declares SEVERAL servers, so the declaring file's URL alone
 * cannot name which tool page to open — the server's slug rides along as a
 * QUERY param (`?server=<slug>`). A query param and NOT the hash, deliberately:
 * the `#…` fragment on tool URLs is the OAuth callback's outcome channel
 * (`#authorized=…` / `#error=…` — see `pathForTool`), and the two must be able
 * to coexist on one URL.
 */
export function urlForMcpServer(kbDirName: string, mcpJsonPath: string, slug: string): string {
  return withAddressParam(urlForItemFile(kbDirName, mcpJsonPath), 'server', slug);
}

/**
 * Where a library item's card navigates — the ONE rule, shared by every
 * card-open site so a card does the same thing wherever it is clicked: the
 * item's canonical file URL, plus the `?server=` disambiguator when the item
 * is an mcp.json-declared server (whose declaring file is shared with its
 * sibling servers, so the file URL alone would not name it).
 */
export function urlForLibraryItem(
  kbDirName: string,
  item: { kind: 'skill' | 'integration'; id: string; path: string },
): string {
  if (item.kind === 'integration' && item.path.endsWith('/mcp.json')) {
    return urlForMcpServer(kbDirName, item.path, item.id);
  }
  // A skill of the person's own space opens on its SKILL.md: that page shows a file, and a folder as a list.
  if (item.kind === 'skill' && personalCataloguePlaceOf(item.path)) return urlForSkillFile(kbDirName, item.path);
  const address = urlForItemFile(kbDirName, item.path);
  // A skill's folder directly in its space is one segment after the space,
  // which is where an id goes and is asked as one first. Its SKILL.md says
  // the same skill and can be no id.
  const inside = item.kind === 'skill' ? parseSpaceHref(address)?.location.inside : undefined;
  return inside !== undefined && isIdSegment(inside) ? urlForSkillFile(kbDirName, item.path) : address;
}

/**
 * Whether a location belongs to the LIBRARY surface: everything under
 * `/skills-and-tools`, the files of that app's spaces included. A space
 * belongs to one app and its address starts with that app's, so the address
 * alone says which surface draws it.
 */
export function isLibraryLocation(pathname: string): boolean {
  return pathname === LIBRARY_ROOT || pathname.startsWith(`${LIBRARY_ROOT}/`);
}

/**
 * The route for one tool BY SLUG: a redirect to the tool's own address
 * (`urlForLibraryItem`), preserving any `#…` the OAuth callback appended.
 * For whoever holds a slug and not the file's path: the Secrets, Connect
 * and Audit pages link it, the server's agent tools hand it out, and the
 * tool page hands it to the OAuth start as its `returnTo`, so a sign-in
 * started from a tool page lands back on that tool. The server accepts any
 * safe same-origin path
 * there (`isSafeReturnPath`: one leading `/`, no `#`, no backslash or line
 * break, at most 512 characters) — this shape is the one these pages choose,
 * not the one the server requires.
 *
 * Returns the BARE path: never append `#…` to it. The OAuth start route rejects
 * a `returnTo` containing `#`, and the callback is what puts the fragment on.
 */
export function pathForTool(slug: string): string {
  return `${LIBRARY_ROOT}/tools/${encodeURIComponent(slug)}`;
}

/**
 * The route for one skill BY NAME: a redirect to the skill's own address.
 * For whoever holds a name and not the skill's path (the Audit log). With
 * the catalog's path in hand, build `urlForSkillFile` instead.
 */
export function pathForSkill(name: string): string {
  return `${LIBRARY_ROOT}/skills/${encodeURIComponent(name)}`;
}

/** A malformed escape is a bad link, not a crash — fall back to the raw segment. */
function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Where an item's back link points: the page the item LIVES on.
 *
 * `‹ All skills & tools` used to be the one answer, and it stopped being
 * true the day items got pages of their own to be opened from — a skill
 * opened from its plugin page went "back" to a page the reader had never
 * been on. The honest destination is derivable from the path alone: the
 * plugin page for a grouped item, the personal page for a personal one, and
 * the root — Everything — for a shared skill that lives in neither.
 */
export function libraryHomeForItemPath(
  repoRelativePath: string,
  /**
   * The plugin's IDENTITY, resolved by the caller through the catalog. Both
   * `undefined` (not resolved) and `null` (resolved to no plugin) fall back
   * to the folder — a personal shelf is decided by the folder before either.
   */
  pluginName?: string | null,
  /** The label for that identity; identity by default. */
  labelOf: (name: string) => string = (n) => n,
): {
  label: string;
  path: string;
} {
  const folder = pluginOfPath(repoRelativePath, currentKbLayout());
  // A personal shelf is decided by the FOLDER, whatever identity the caller
  // resolved (a personal item's identity is null: a shelf is not a plugin).
  if (folder !== null && isPersonalPluginFolder(folder)) {
    return { label: PERSONAL_PLUGIN_NAME, path: `${LIBRARY_ROOT}/yours` };
  }
  const plugin = pluginName ?? folder;
  if (plugin !== null) {
    return { label: labelOf(plugin), path: pathForPlugin(plugin) };
  }
  return { label: 'Everything', path: LIBRARY_ROOT };
}
