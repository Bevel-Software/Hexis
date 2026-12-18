import {
  KNOWLEDGE_BASE_DIR,
  SKILLS_DIR,
  type FileTreeEntry,
} from '@bevel-software/platform-shared';
import type { LibrarySkillSummary, PluginSummary } from '../../library';
import type { ToolSecrets } from '../../secrets-vault';
import { pathForPlugin, urlForLibraryItem, pluginLabel, pluginNameForPath } from '../../library';
import { displayFileName } from '../../workspace';
import { currentSpaceAddresses, pathBelowKbDir, spaceHolding, spaceLabel } from '../../spaces';

/**
 * What the search palette lists, flattened out of the two places it reads:
 * the Knowledge tree (pages) and the Library catalog (skills, tools, plugins).
 *
 * Pure, like `rank.ts` beside it: the palette hands in what it loaded and
 * gets rows back, so the row shapes — the name a person types, the faint
 * location after it, where Enter goes — are decided in one testable place.
 */

export type SearchResultKind = 'page' | 'skill' | 'tool' | 'plugin';

export interface SearchResult {
  /** Unique across both groups — it becomes the option's DOM id. */
  key: string;
  kind: SearchResultKind;
  /** What is shown, and what the query is matched against. */
  name: string;
  /** The faint text after the name: a page's folder, an item's plugin. */
  location: string;
  /**
   * Where choosing the row goes. A page is a WORKSPACE PATH, opened on the
   * branch on screen; a Library entry is a URL the Library already builds.
   */
  target: { kind: 'workspace'; path: string } | { kind: 'url'; url: string };
}

/** What a page is called, without the extension the reader did not choose. */
function pageTitle(path: string, kbDirName: string | null): string {
  return displayFileName(path, kbDirName).replace(/\.(md|markdown)$/i, '');
}

/**
 * The folder a page sits in, said the way the explorer says it: relative to
 * the space that holds it on `branch`, its name for a page at the space's
 * top, as a hit of another space names its space. With no space to ask (no
 * branch), relative to the Knowledge section, which hoists `KnowledgeBase/`'s
 * children and folds any other content folder in beside them: a page at its
 * top sits in "Knowledge".
 */
function pageLocation(relativePath: string, kbDirName: string | null, branch: string | null): string {
  const repositoryPath = pathBelowKbDir(relativePath, kbDirName);
  const space = repositoryPath === null ? null : spaceHolding(currentSpaceAddresses().spaces, branch, repositoryPath);
  if (space && repositoryPath !== null) {
    const inside = space.folder === '' ? repositoryPath : repositoryPath.slice(space.folder.length + 1);
    const folders = inside.split('/').slice(0, -1);
    return folders.length > 0 ? folders.join(' / ') : spaceLabel(space);
  }
  let segments = relativePath.split('/');
  if (kbDirName && segments[0] === kbDirName) segments = segments.slice(1);
  if (segments[0] === KNOWLEDGE_BASE_DIR) segments = segments.slice(1);
  const folders = segments.slice(0, -1);
  return folders.length > 0 ? folders.join(' / ') : 'Knowledge';
}

/**
 * Page rows for the files `knowledgeFiles` returned. `excluded` names paths
 * that are in the tree without being openable — the caller's own proposed
 * files, which exist only behind a change request, so opening one by path
 * would land on a 404.
 */
export function pageResults(
  files: readonly FileTreeEntry[],
  kbDirName: string | null,
  excluded: { has(path: string): boolean },
  /** The branch on screen, whose spaces locate each page. */
  branch: string | null = null,
): SearchResult[] {
  return files
    .filter((f) => !excluded.has(f.relativePath))
    .map((f) => ({
      key: `page:${f.relativePath}`,
      kind: 'page',
      name: pageTitle(f.relativePath, kbDirName),
      location: pageLocation(f.relativePath, kbDirName, branch),
      target: { kind: 'workspace', path: f.relativePath },
    }));
}

/**
 * Page rows for files the server found by name in other spaces. Each opens
 * at its own address, in its own space, and says which space it is in.
 * `addressOf` is null for a file whose space cannot be opened: no row.
 */
export function foundPageResults(
  found: readonly { spaceId: string; space: string; path: string; name: string }[],
  addressOf: (file: { spaceId: string; path: string }) => string | null,
): SearchResult[] {
  return found.flatMap((file) => {
    const url = addressOf(file);
    if (url === null) return [];
    const folders = file.path.split('/').slice(0, -1);
    return [
      {
        key: `found:${file.spaceId}:${file.path}`,
        kind: 'page' as const,
        name: file.name.replace(/\.(md|markdown)$/i, ''),
        location: [file.space, ...folders].join(' / '),
        target: { kind: 'url' as const, url },
      },
    ];
  });
}

/**
 * Where a skill or tool lives, as the Library names it: its plugin's display
 * name (the inline membership a skill carries, else the plugin whose folder
 * holds the path), the shared `Skills/` root by its own name, else
 * "Skills & Tools".
 */
function itemLocation(
  path: string,
  memberships: readonly { name: string; linked: boolean }[] | undefined,
  plugins: readonly PluginSummary[],
): string {
  const plugin = memberships?.find((m) => !m.linked)?.name ?? pluginNameForPath(path, plugins);
  if (plugin) return pluginLabel(plugin, plugins);
  if (path === SKILLS_DIR || path.startsWith(`${SKILLS_DIR}/`)) return SKILLS_DIR;
  return 'Skills & Tools';
}

export interface LibraryCatalog {
  skills: readonly LibrarySkillSummary[];
  tools: readonly ToolSecrets[];
  plugins: readonly PluginSummary[];
}

/**
 * Skill, tool and plugin rows, in that order. Skills and tools open at their
 * canonical item URL (`urlForLibraryItem`, the rule every Library card
 * follows), which needs the checkout's name — without it they are left out
 * rather than linked somewhere wrong. Plugins open on their own page, and are
 * listed even when only the skills' memberships name them (`pluginNames`).
 *
 * Proposals (skills and tools that exist only on a change request) are not
 * listed: their rows in the Library open a review, not a page, and a search
 * result that opens something other than the thing named would be a trap.
 */
export function libraryResults(catalog: LibraryCatalog, kbDirName: string | null): SearchResult[] {
  const { plugins } = catalog;
  const skills: SearchResult[] = kbDirName
    ? catalog.skills.map((s) => ({
        key: `skill:${s.path}`,
        kind: 'skill',
        name: s.name,
        location: itemLocation(s.path, s.plugins, plugins),
        target: { kind: 'url', url: urlForLibraryItem(kbDirName, { kind: 'skill', id: s.name, path: s.path }) },
      }))
    : [];
  const tools: SearchResult[] = kbDirName
    ? catalog.tools.map((t) => ({
        // Slug AND path: one `mcp.json` declares several servers, so the path
        // alone does not tell two of them apart.
        key: `tool:${t.path}:${t.slug}`,
        kind: 'tool',
        name: t.name,
        location: itemLocation(t.path, undefined, plugins),
        target: {
          kind: 'url',
          url: urlForLibraryItem(kbDirName, { kind: 'integration', id: t.slug, path: t.path }),
        },
      }))
    : [];
  const pluginRows: SearchResult[] = pluginNames(catalog).map((name) => ({
    key: `plugin:${name}`,
    kind: 'plugin',
    name: pluginLabel(name, plugins),
    location: 'Plugin',
    target: { kind: 'url', url: pathForPlugin(name) },
  }));
  return [...skills, ...tools, ...pluginRows];
}

/**
 * Every plugin the catalog proves is there, from both witnesses the Library's
 * plugin rows read: the plugin index, then any plugin a skill names as one it
 * belongs to (inline or linked) that the index did not list. The second is
 * what keeps plugins findable when `/api/plugins` fails and the index arrives
 * empty: the skills still carry their plugins' identities.
 */
function pluginNames(catalog: LibraryCatalog): string[] {
  const listed = new Set(catalog.plugins.map((p) => p.name));
  const named = new Set<string>();
  for (const skill of catalog.skills) {
    for (const m of skill.plugins ?? []) if (!listed.has(m.name)) named.add(m.name);
  }
  return [...listed, ...[...named].sort((a, b) => a.localeCompare(b))];
}
