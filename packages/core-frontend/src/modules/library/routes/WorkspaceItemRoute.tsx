import { useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { DEFAULT_BRANCH, PLUGINS_DIR, SKILLS_DIR, type FileTreeEntry } from '@bevel-software/platform-shared';
import { useWorkspace, asksForFilePage, useAddressedFile } from '../../workspace';
import { isInFirstRepository, pathBelowKbDir, useSpaceLocation } from '../../spaces';
import { useLibrary } from '../state/library-data';
import type { PluginSummary } from '../services/plugins.api';
import { pluginHoldingPath } from '../utils/plugin-summary';
import { FileRoute } from '../../workspace/components/FileRoute';
import { SkillPage } from '../components/skill-page/SkillPage';
import { ToolPage } from '../components/tool-page/ToolPage';
import { LIBRARY_ROOT, pathForPlugin } from './library-paths';

/**
 * The page behind the address of a file in a space of Skills & Tools,
 * `/skills-and-tools/<Space>/<path in the space>`, rendered INSIDE the same
 * `LibraryLayout` route tree as every other library page, so the sidebar is
 * the one the reader already had and nothing remounts on the way in.
 *
 * The skill and tool pages read and write the repository the deployment was
 * set up with, on its default branch, under its `Plugins/` and `Skills/`
 * folders. So a file gets such a page only there. A file of a space kept in
 * another repository, a file in a draft (`?draft=`) and a file under any
 * other folder open as the file they are, in this frame, on the branch the
 * address names.
 *
 * Under those two folders the path is read from the REPOSITORY's root (the
 * space's folder and the path inside it), so the rules below hold whichever
 * folder a space was given.
 *
 * Resolution is STRUCTURAL, not a catalog lookup: under `Plugins/<plugin>/`, a
 * `*.tool` file is a tool page, the plugin's `mcp.json` is a tool page too
 * (which of its servers is named by `?server=`, or by the catalog when the file
 * declares only one), and everything else — under either root — is a skill
 * FOLDER whose name is the skill's id, resolved by {@link resolveSkillPath}.
 * That is what makes a skill created a moment ago open instantly: its URL
 * says everything the page needs, and `SkillPage` fetches the skill by name
 * itself. Waiting on the catalog here raced every reload and lost (the
 * just-created skill bounced to its plugin's page).
 *
 * The two roots differ only in where a FOLDER that is no skill goes: a
 * container belongs to its plugin page under `Plugins/`; under `Skills/` a
 * scope folder has no page (home). A loose FILE — a folder's `access.md`,
 * a plugin's `plugin.json`, a stray upload — opens as the plain file it is
 * under either root, HERE, inside this app: the same `FileRoute` Knowledge
 * renders, in the Library's own frame. Which app a file opens in follows
 * the folder it is in — the two roots ARE the two apps — never the viewer it
 * needs, so a person reading a plugin's manifest keeps the Skills & Tools nav
 * and switcher around it. (The plugin page was never the file either: it
 * keys on the plugin's identity, which a folder name need not be — a
 * personal space, a folder spelled unlike its manifest — so the old bounce
 * there landed on "doesn't exist" for a file plainly present.)
 *
 * Router state `rawFile` asks for that raw view OUTRIGHT, whatever the URL
 * would otherwise resolve to — the tool page's "Edit the tool file", the
 * plugin page's manifest button. State, not URL: a shared link never carries
 * it, so nobody lands on the editor by accident. The one URL form of the ask
 * is `?as=file` (`kbFilePageUrl`), for a page opened on its file page in a
 * NEW tab, which carries no state — the embed's "Open in the platform".
 *
 * The catalog is consulted only to REFINE a tool's slug (a `.tool` may
 * declare an explicit id different from its filename); the filename is the
 * fallback, which is also the default the backend derives.
 */
export function WorkspaceItemRoute() {
  const here = useSpaceLocation();
  // The file the address names. One segment spelled like an id is asked as an
  // id first, and is the folder or file it also spells only when nobody has
  // that id, so the pages below are chosen from the file's real path.
  const addressed = useAddressedFile({ correct: true });
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const { kbDirName, fileTree } = useWorkspace();
  // The path from the repository's root: what the catalog and the two roots speak.
  const repositoryPath = pathBelowKbDir(addressed.path, kbDirName) ?? '';
  const segments = repositoryPath.split('/');
  // What this address is, for the state below: a new address is a fresh visit.
  const splat = here ? `${here.branch}\n${repositoryPath}` : '';
  const data = useLibrary();
  // The workspace tree as a second witness — see `resolveSkillPath`.
  const witness = (folderRel: string) => folderHasSkillMd(fileTree, kbDirName ? `${kbDirName}/${folderRel}` : null);
  /**
   * The skill the catalog last CONFIRMED at this address. When the skill is
   * deleted while its page is up, the catalog and the tree drop it and the
   * address resolves to its folder or its plugin instead; the page it showed
   * stays, so it can say "This file was deleted" (`useDeletedElsewhere`)
   * rather than turn into another page. A new address drops it, so coming
   * back to this one later is a fresh visit. Only the catalog's answer is
   * kept, and a provisional guess never replaces it: once the skill's whole
   * folder is gone, a `SKILL.md` address reads as a guess named after the
   * folder, which is not the skill's id when it declares its own.
   */
  const [confirmed, setConfirmed] = useState<{ splat: string; name: string; file: string } | null>(null);
  if (confirmed !== null && confirmed.splat !== splat) setConfirmed(null);
  const keepConfirmed = (resolved: SkillPathResolution): SkillPathResolution => {
    if (resolved.kind === 'skill' && !resolved.provisional) {
      if (confirmed?.splat !== splat || confirmed.name !== resolved.name || confirmed.file !== resolved.file) {
        setConfirmed({ splat, name: resolved.name, file: resolved.file });
      }
      return resolved;
    }
    return confirmed?.splat === splat
      ? { kind: 'skill', name: confirmed.name, file: confirmed.file, provisional: false }
      : resolved;
  };

  // The address names no space this person can open: home, like any stale link.
  if (!here) return <Navigate to={LIBRARY_ROOT} replace />;
  // Which file an id is, is not known yet: nothing to choose a page from.
  if (addressed.resolving) return null;
  const kbRoot = segments[0];
  // Whether the skill and tool pages can speak for this file (see the note above).
  const hasLibraryPages =
    isInFirstRepository(here.space) &&
    here.branch === DEFAULT_BRANCH &&
    (kbRoot === PLUGINS_DIR || kbRoot === SKILLS_DIR) &&
    segments.length >= 2;

  /**
   * The Knowledge file route, in this frame: the same viewer, this app's nav
   * and switcher around it.
   *
   * Above it, when the file sits inside a listed plugin, one line says which
   * plugin and links to its page: a manifest or an access.md opens as the
   * file it is (routing the manifest to the page instead proved unreliable),
   * and the page is one click away for whoever wanted it.
   */
  const fileView = () => (
    <>
      {/* Only from a SETTLED list: while it is (re)loading the summaries on
          hand may be the previous list's, and a plugin whose identity just
          changed would be linked by its old name. The file itself waits for
          nothing. */}
      <PluginFileNote
        plugin={
          data.pluginsLoading || !isInFirstRepository(here.space)
            ? null
            : pluginHoldingPath(segments.join('/'), data.pluginSummaries)
        }
      />
      <FileRoute />
    </>
  );

  // No skill or tool page can speak for it: the file it is.
  if (!hasLibraryPages) return fileView();

  // Asked for the raw file by name: no resolution, the editor it is. The
  // query is the same ask from a NEW tab, which has no router state — the
  // embed's "Open in the platform" for a page inside a skill's folder.
  if ((location.state as { rawFile?: boolean } | null)?.rawFile === true) return fileView();
  if (asksForFilePage(searchParams)) return fileView();

  /**
   * `key={name}` is load-bearing. A provisional name gets CORRECTED once the
   * catalog lands (folder name → declared id), and without a remount the page
   * would render once with the new name still holding the old name's failed
   * detail state — the "doesn't exist" flash, one frame before the corrected
   * request even starts. Remounting discards it.
   */
  const skillPage = (name: string, activeFile: string, provisional: boolean) => (
    <SkillPage key={name} name={name} activeFile={activeFile} provisional={provisional} />
  );

  /**
   * A loose file (a folder's access.md, a plugin's manifest, a stray note)
   * opens as the plain file it is — the Knowledge file route, rendered right
   * here in the Library's column, same URL, same viewer, this app's frame.
   */
  const rawFileView = fileView;

  if (kbRoot === SKILLS_DIR) {
    const rest = segments.slice(1);
    const resolved = keepConfirmed(resolveSkillPath(data, `${SKILLS_DIR}/${rest.join('/')}`, rest, null, witness));
    switch (resolved.kind) {
      case 'skill':
        return skillPage(resolved.name, resolved.file, resolved.provisional);
      case 'wait':
        return null;
      case 'container':
        // A scope has no page of its own — the sidebar's tree is where it is browsed.
        return <Navigate to={LIBRARY_ROOT} replace />;
      case 'loose-file':
        return rawFileView();
    }
  }

  const [, plugin, ...tail] = segments;
  const last = tail[tail.length - 1];
  // `Plugins/<plugin>` alone is a folder, and its page is the plugin's.
  if (!plugin) return <Navigate to={LIBRARY_ROOT} replace />;
  if (!last) return <Navigate to={pathForPlugin(plugin)} replace />;
  const repoRel = `${PLUGINS_DIR}/${plugin}/${tail.join('/')}`;

  // A `.tool` is a tool page wherever it sits. The backend finds manuals at
  // ANY depth below `Plugins/` (`walkFiles` over the whole tree), so a manual
  // filed inside a category folder is a real, listed tool — matching only at
  // the plugin's top level would list it and then 404 the click.
  if (last.toLowerCase().endsWith('.tool')) {
    const catalogSlug = data.items.find(
      (i) => i.kind === 'integration' && i.path === repoRel,
    )?.id;
    return <ToolPage slug={catalogSlug ?? last.slice(0, -'.tool'.length)} />;
  }

  // A plugin's `mcp.json` declares tools too — SEVERAL per file, so the file
  // URL alone cannot name a page and `?server=<slug>` disambiguates (a QUERY
  // param, never the hash: the `#…` fragment on tool URLs is the OAuth
  // callback's outcome channel — see `urlForMcpServer`). Before this branch
  // existed, the file fell through to the direct-file rule below and every
  // mcp-declared tool card bounced straight back to its plugin page.
  //
  // Only the plugin's DIRECT child qualifies (`tail.length === 1`): the
  // backend's discovery reads exactly `Plugins/<plugin>/mcp.json`, so an
  // `mcp.json` nested deeper is a skill's bundled file — an example, a
  // template — and must render as that skill's file, not as a tool page.
  if (last === 'mcp.json' && tail.length === 1) {
    const fromParam = searchParams.get('server');
    // A named server renders directly — ToolPage's own not-found handles a bad
    // slug once the secrets listing settles, exactly as it does for a typo.
    if (fromParam) return <ToolPage slug={fromParam} />;
    const declared = data.items.filter((i) => i.kind === 'integration' && i.path === repoRel);
    if (declared.length === 1) return <ToolPage slug={declared[0]!.id} />;
    // Several servers and nothing naming one: the bare URL is ambiguous and
    // has no page — its plugin does. With NONE known, wait for the catalog
    // (same wait-don't-guess posture as below) before drawing that inference.
    if (declared.length === 0 && data.loading) return null;
    return <Navigate to={pathForPlugin(plugin)} replace />;
  }

  // `Plugins/<plugin>/SKILL.md` makes the plugin folder itself the skill,
  // which is what the backend's walk would report for it.
  const resolved = keepConfirmed(resolveSkillPath(data, repoRel, tail, plugin, witness));
  switch (resolved.kind) {
    case 'skill':
      return skillPage(resolved.name, resolved.file, resolved.provisional);
    case 'wait':
      return null;
    case 'container':
      // A category has no page of its own; its plugin does.
      return <Navigate to={pathForPlugin(plugin)} replace />;
    case 'loose-file':
      // A file that can be no skill's — `access.md` at either level, the
      // manifest, a stray upload — is shown as the file it is.
      return rawFileView();
  }
}

type SkillPathResolution =
  | { kind: 'skill'; name: string; file: string; provisional: boolean }
  /** A folder with catalog skills BELOW it — a category or a scope, never a skill itself. */
  | { kind: 'container' }
  /** A file that can be no skill's: directly in the root folder, or in a known container. */
  | { kind: 'loose-file' }
  /** Nothing positive settled it and the catalog is still loading. */
  | { kind: 'wait' };

/**
 * What a path under a root names, by the ONE set of evidence rules both roots
 * share. `tail` is the path below the root's own folder (the plugin, or
 * `Skills/` itself); `selfName` is that folder's name when it can be a skill
 * (a plugin holding a bare `SKILL.md`), null when it cannot (`Skills/`).
 *
 * THE CATALOG IS THE AUTHORITY on which folder is a skill and what its id
 * is. Folders may nest (`Plugins/Engineering/coding/create-ticket/SKILL.md`),
 * and a skill's id is its frontmatter `id`/`name` — only FALLING BACK to the
 * folder name — so neither the depth nor the id can be read off the URL with
 * certainty. Take the DEEPEST skill whose folder contains this path: a
 * category folder is never itself a skill, so the deepest match is the owner,
 * and a `SKILL.md` bundled inside a skill (`<skill>/examples/SKILL.md`)
 * stays that skill's file instead of inventing a skill called `examples`.
 *
 * Not in the catalog: a `SKILL.md` still names its own skill structurally —
 * the folder holding it — and that is deliberately catalog-FREE, so a skill
 * created a moment ago opens from its URL alone, before any reload lands.
 *
 * Everything below that is decided on POSITIVE evidence only. What the
 * catalog KNOWS is trustworthy whenever it is there — cached entries survive
 * a failed refresh — but what it does NOT know proves nothing: it may be
 * loading, stale (a skill created seconds ago), or have failed outright.
 * Reading absence as "this is not a page" is what bounced valid deep links
 * to the plugin, so this never draws that inference. A folder with catalog
 * skills UNDER it is a container, not a skill — the discriminator between a
 * category and a just-created skill whose reload hasn't landed: the former
 * has known descendants, the latter has none. A FILE is loose when it cannot
 * be a skill's: it sits directly in the root folder (structurally never
 * inside a skill), or its own folder is a known container. A file under an
 * UNKNOWN folder is left alone — that folder is most likely a skill the
 * catalog hasn't caught up with — unless the WORKSPACE TREE, the second
 * witness, has the folder and shows no `SKILL.md` in it: then it is a
 * container (a scope with nothing the caller may read beneath) or a loose
 * file in one, and no catalog can make it a skill. When nothing positive
 * settled it and the catalog is still loading, WAIT: the evidence may be one
 * render away, and guessing flashes a page for a name that is about to
 * change. Only then is the URL read structurally — a file belongs to the
 * folder holding it, a bare folder names itself — and provisionally, so
 * `SkillPage` must not turn a failed lookup into "doesn't exist" until the
 * catalog has answered.
 */
function resolveSkillPath(
  data: { items: readonly { kind: string; id: string; path: string }[]; loading: boolean },
  repoRel: string,
  tail: readonly string[],
  selfName: string | null,
  /** Whether a repo-relative folder holds a SKILL.md — true, false, or undefined when the tree cannot say. */
  witness?: (folderRel: string) => boolean | undefined,
): SkillPathResolution {
  const last = tail[tail.length - 1]!;
  const owner = deepestSkillOwning(data.items, repoRel);
  if (owner) {
    const file = repoRel.slice(owner.path.length + 1);
    return { kind: 'skill', name: owner.id, file: file || 'SKILL.md', provisional: false };
  }
  const parentName = tail.length >= 2 ? tail[tail.length - 2]! : selfName;
  const parentRel = repoRel.slice(0, repoRel.length - last.length - 1);
  // The tree's verdict comes BEFORE any structural reading of the URL: a
  // folder the tree holds with no SKILL.md in it is no skill, whatever the
  // path is called — a `SKILL.md` URL into it included.
  if (witness?.(hasExtension(last) ? parentRel : repoRel) === false) {
    return hasExtension(last) ? { kind: 'loose-file' } : { kind: 'container' };
  }
  if (last === 'SKILL.md' && parentName !== null) {
    return { kind: 'skill', name: parentName, file: 'SKILL.md', provisional: true };
  }
  if (!hasExtension(last) && containsCatalogSkill(data.items, repoRel)) return { kind: 'container' };
  if (hasExtension(last) && (tail.length === 1 || containsCatalogSkill(data.items, parentRel))) {
    return { kind: 'loose-file' };
  }
  if (data.loading) return { kind: 'wait' };
  if (hasExtension(last)) {
    return parentName === null
      ? { kind: 'loose-file' }
      : { kind: 'skill', name: parentName, file: last, provisional: true };
  }
  return { kind: 'skill', name: last, file: 'SKILL.md', provisional: true };
}

/**
 * Whether the folder at `workspaceRel` holds a `SKILL.md`, by the workspace
 * tree: true or false when the tree has the folder, undefined when it does
 * not (not loaded, not readable, not on this branch) — an absence that
 * proves nothing, exactly like the catalog's.
 */
function folderHasSkillMd(tree: FileTreeEntry | null, workspaceRel: string | null): boolean | undefined {
  if (!tree || workspaceRel === null) return undefined;
  const find = (node: FileTreeEntry): FileTreeEntry | null => {
    if (node.relativePath === workspaceRel) return node;
    if (!node.children || !workspaceRel.startsWith(node.relativePath === '.' ? '' : `${node.relativePath}/`)) return null;
    for (const child of node.children) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  };
  const folder = find(tree);
  if (!folder || folder.type !== 'directory') return undefined;
  return (folder.children ?? []).some((c) => c.type === 'file' && c.name === 'SKILL.md');
}

/** One line above a file that sits inside a plugin: which plugin, and the way to its page. */
function PluginFileNote({ plugin }: { plugin: PluginSummary | null }) {
  if (!plugin) return null;
  return (
    <p className="mb-3 flex flex-wrap items-center gap-x-2 text-detail text-ink-muted">
      <span>
        Part of the <span className="font-medium text-ink">{plugin.displayName ?? plugin.name}</span> plugin.
      </span>
      <Link to={pathForPlugin(plugin.name)} className="font-medium text-ink underline underline-offset-2">
        Open plugin
      </Link>
    </p>
  );
}

/** Whether a path segment names a file rather than a folder. */
function hasExtension(segment: string): boolean {
  return /\.[a-z0-9]+$/i.test(segment);
}

/**
 * Whether the catalog knows any skill BELOW this path — i.e. whether it is a
 * container. Only meaningful once the catalog has actually loaded.
 */
function containsCatalogSkill(
  items: readonly { kind: string; path: string }[],
  repoRel: string,
): boolean {
  return items.some((i) => i.kind === 'skill' && i.path.startsWith(`${repoRel}/`));
}

/**
 * The catalog skill whose folder contains `repoRel`, deepest first — the skill
 * a bundled file belongs to. Deepest wins because a category folder is never a
 * skill itself, so between `Plugins/E/coding` and `Plugins/E/coding/create-ticket`
 * only the latter can be a real entry; taking the shallower match would hand
 * the file to whichever skill sat nearest the plugin root.
 *
 * Compares on whole segments (`path + '/'`), never a bare `startsWith`: a
 * sibling named `create-ticket-v2` shares a prefix with `create-ticket` and
 * must not claim its files.
 */
function deepestSkillOwning(
  items: readonly { kind: string; id: string; path: string }[],
  repoRel: string,
): { id: string; path: string } | null {
  let best: { id: string; path: string } | null = null;
  for (const item of items) {
    if (item.kind !== 'skill') continue;
    if (repoRel !== item.path && !repoRel.startsWith(`${item.path}/`)) continue;
    if (!best || item.path.length > best.path.length) best = { id: item.id, path: item.path };
  }
  return best;
}
