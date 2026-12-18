import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { PLUGINS_DIR, SKILLS_DIR, pathUnderRoot, type FileTreeEntry } from '@bevel-software/platform-shared';
import {
  fileHasAddress,
  libraryUploadTarget,
  useAddressedFile,
  useWorkspace,
  checkoutRoot,
  findEntryByPath,
  useMergedWorkspaceTree,
  type SpaceArrival,
} from '../../workspace';
import { defaultBranchNear, useSpaceLocation } from '../../spaces';
import { Puzzle } from 'lucide-react';
import {
  EmptyTreeNotice,
  FileTreeNode,
  TreeChrome,
  UploadNotices,
  type TreeMenuItem,
  type TreeNav,
} from '../../workspace/components/FileExplorer';
import { LIBRARY_ROOT, urlForWorkspaceFile } from '../routes/library-paths';
import { useLibraryReload } from '../state/library-context';
import { kindOfEntry } from '../utils/row-kind';
import { KindIcon } from './space-rows';

/**
 * One of the Library's two reserved roots — `Skills/` or `Plugins/` — as a
 * file tree, made of the SAME rows as Knowledge's explorer — right-click menu
 * (new file, new folder, rename, delete, manage access, download), drag to
 * move, drop to upload, the caller's proposed files shown in accent. One tree
 * component in the app, holding a different root.
 *
 * The root is a collapsible folder row named after the folder, exactly as
 * Knowledge and Data are top-level folders in the Knowledge explorer: open
 * by default with its children collapsed under it, a drop target for uploads
 * into the root, the create buttons on hover, the folder's menu on
 * right-click — minus what a platform-owned root must not offer
 * (`FileTreeNode.reserved`: no rename, delete, drag or pin).
 *
 * Two things differ from Knowledge, and both are the surroundings' (see
 * `TreeChrome`), not the rows':
 *
 *  - A click opens the file on its ITEM PAGE, here in Skills & Tools — at
 *    the item's canonical default-branch URL, whatever branch is checked
 *    out. The Library speaks the default branch everywhere; this is no
 *    exception. A skill's SKILL.md opens the skill page; a plugin's
 *    manifest or a loose file opens the plugin page; a tool file opens the
 *    tool page — `WorkspaceItemRoute` decides, from the path alone.
 *  - The current row is the file the URL names, not the pane workspace's
 *    open tab, which the Library never sets.
 *
 * Renders nothing only while the tree is loading, or while the workspace has
 * no repository checkout in it — there is no folder to draw a row for, and
 * the empty state below says why. Once the checkout is here the folder is
 * always drawn — empty when the knowledge base has none yet, at the path it
 * will get — because the folder is where new things go, and a person cannot
 * put one there if the way there is not on screen. The reserved root is
 * forced visible by the tree filter even to a reader who may open nothing
 * beneath it, so the row is present for everyone.
 */
export function RootFolderTree({
  dir,
  testId,
  menuItems,
  row,
}: {
  dir: string;
  testId: string;
  /** The root row drawn as a space: under the space's name, with its mark and controls. */
  row?: RootRow;
  /**
   * The surface's own context-menu items for an entry, injected into the
   * tree's menu after its create verbs — see `TreeNav.menuItems`. The tree
   * itself grows no verb per caller.
   */
  menuItems?: (entry: FileTreeEntry) => TreeMenuItem[];
}) {
  const { kbDirName, workspaceBranch } = useWorkspace();
  // The branch this tree's rows are files of: the default branch of the repository on screen.
  const treeBranch = defaultBranchNear(workspaceBranch);
  const { tree, suggestionOnlyPaths } = useMergedWorkspaceTree();
  const navigate = useNavigate();
  const reloadLibrary = useLibraryReload();

  // `Skills/` and `Plugins/` are children of the CHECKOUT and of nothing
  // else. A folder of either name sitting beside the checkout is somebody
  // else's directory, and this tree has never had any business rendering it —
  // it did, on core-staging, because the root used to be found by searching
  // the workspace for a folder that looked like a knowledge base.
  const root = useMemo((): { entry: FileTreeEntry; absent: boolean } | null => {
    const kbRoot = checkoutRoot(tree, kbDirName);
    if (!kbRoot) return null;
    // A space's folder may be the whole repository (`''`) or lie some folders deep.
    const found = dir === '' ? kbRoot : findEntryByPath(kbRoot, `${kbRoot.relativePath}/${dir}`);
    if (found && found.type === 'directory') return { entry: found, absent: false };
    // No folder yet (a knowledge base from before the root existed, or one
    // whose folder was removed): the row is drawn anyway, empty, at the
    // path the folder will have. Every write creates its parents, so the
    // first drop, file or subfolder made here creates the folder itself;
    // what would READ the folder (download) is withheld until then.
    // MISSING FOLDER, not missing checkout: the two are different answers and
    // only this one draws a row. A checkout that is not there gets the empty
    // state, because there is no path a first write could even go to.
    return {
      entry: { name: dir.split('/').pop() ?? dir, relativePath: `${kbRoot.relativePath}/${dir}`, type: 'directory', children: [] },
      absent: true,
    };
  }, [tree, kbDirName, dir]);

  // The file the address names, as this tree's rows are named: a file of a
  // space, on the default branch the tree draws. Any other address (the
  // index, a lens, a plugin page, a draft) names no row, so none is current.
  // The address may name the file by its id: the row is the file's path.
  const here = useSpaceLocation();
  const addressed = useAddressedFile();
  const onScreen = here && addressed.path !== '' && treeBranch !== '' && here.branch === treeBranch ? addressed.path : null;
  // The item on screen now. A delete lands seconds after it was asked, so it
  // reads this, not the render's value; null once this tree is gone.
  const onScreenRef = useRef<string | null>(null);
  useEffect(() => {
    onScreenRef.current = onScreen;
    return () => {
      onScreenRef.current = null;
    };
  }, [onScreen]);
  const asSpace = row !== undefined;
  const nav = useMemo<TreeNav>(
    () => ({
      activePath: onScreen,
      open: (path) => navigate(urlForWorkspaceFile(path, treeBranch)),
      // A file in no space has no address: its row would lead nowhere.
      hasAddress: (path) => fileHasAddress(treeBranch, path),
      // The delete took the item on screen: Skills & Tools, replacing its
      // entry, with a catalog that no longer lists it.
      leave: (deleted) => {
        const shown = onScreenRef.current;
        if (shown === null || !pathUnderRoot(shown, deleted)) return;
        reloadLibrary();
        navigate(LIBRARY_ROOT, { replace: true });
      },
      menuItems,
      // Drawn as a space, each row says what it is. The two roots on their own keep their plain rows.
      iconFor: asSpace ? (entry) => <KindIcon kind={kindOfEntry(entry)} size={13} /> : undefined,
    }),
    [onScreen, navigate, menuItems, reloadLibrary, asSpace, treeBranch],
  );

  // No checkout: no root row to draw, and `EmptyTreeNotice` says why — the
  // same surface, and the same reason, as the Knowledge explorer beside it.
  // Still nothing at all while the tree is loading, as before.
  if (!root) {
    if (!tree) return null;
    return (
      <div data-testid={testId}>
        <EmptyTreeNotice rootPath={null} />
      </div>
    );
  }

  return (
    // The two Library trees sit in ONE sidebar over ONE piece of upload
    // state: each names itself so a drop's banners appear in the tree that
    // took the drop, and only there. Before that, dropping into `Skills/`
    // painted the same notice above `Skills/` AND above `Plugins/`.
    <TreeChrome nav={nav} suggestionOnlyPaths={suggestionOnlyPaths} uploadTarget={libraryUploadTarget(dir)}>
      {/* A right-click that lands between the tree's rows is the tree's, not
          the nav's behind it: with nothing wired for the gap the browser's
          own menu is the honest answer, as in Knowledge. The rows stop their
          own events before reaching here. */}
      <div data-testid={testId} onContextMenu={(e) => e.stopPropagation()}>
        <UploadNotices />
        <FileTreeNode
          entry={row?.label ? { ...root.entry, name: row.label } : root.entry}
          depth={0}
          reserved
          absent={root.absent}
          collapseChildren
          mark={row?.mark}
          actions={row?.actions}
          current={row?.current}
          arrival={row?.arrival}
        />
        {/* The same listing as Knowledge's explorer, so the same answer when
            it shows nothing — judged on THIS root, with it as where a first
            one goes: an empty Skills tree is empty however full Knowledge is. */}
        <EmptyTreeNotice rootPath={root.entry.relativePath} scope="root" />
      </div>
    </TreeChrome>
  );
}

/**
 * How a root's row is drawn when the root is a space: the space's name in
 * place of the folder's, its mark before the name, its controls at the right.
 */
export interface RootRow {
  label?: string;
  mark?: ReactNode;
  actions?: ReactNode;
  /** The space's settings are on screen: its row is the current one. */
  current?: boolean;
  /** What the person did on the space's row while it was closed, for this row to act on. */
  arrival?: SpaceArrival;
}

/** The shared `Skills/` root. */
export function SkillsTree({ row }: { row?: RootRow } = {}) {
  return <RootFolderTree dir={SKILLS_DIR} testId="skills-tree" row={row} />;
}

/**
 * One top-level folder of the checkout as a tree whose GROUPING folders (the
 * root, or a folder no plugin owns) offer "New plugin" when the caller wires
 * it, and the plugin is made THERE: the verb carries the folder's path from
 * the repository's root. The one verb this tree has that Knowledge's folders
 * do not, injected rather than built into the tree. An intent: the layout
 * owns the dialog.
 */
export function PluginsTree({
  dir = PLUGINS_DIR,
  testId = 'plugins-tree',
  onCreatePlugin,
  isGroupingFolder = () => true,
  row,
}: {
  /** The folder drawn, from the repository's root. */
  dir?: string;
  testId?: string;
  /** See {@link RootRow}. */
  row?: RootRow;
  /** Make a plugin in a folder, given by its path from the repository's root. */
  onCreatePlugin?: (repoRelFolder: string) => void;
  /**
   * Whether a repo-relative folder may HOLD a plugin: the root and folders no
   * plugin owns. A plugin's own folder, or anything beneath one, cannot — a
   * plugin claims its subtree, and a plugin made inside it would be listed
   * nowhere. The layout answers from the plugin index.
   */
  isGroupingFolder?: (repoRelFolder: string) => boolean;
} = {}) {
  const { kbDirName } = useWorkspace();
  const menuItems = useMemo(() => {
    if (!onCreatePlugin) return undefined;
    return (entry: FileTreeEntry): TreeMenuItem[] => {
      if (entry.type !== 'directory') return [];
      const rel = repoRelative(entry.relativePath, kbDirName);
      if (rel === null || !isGroupingFolder(rel)) return [];
      return [{ id: 'new-plugin', label: 'New plugin', icon: <Puzzle size={14} />, onSelect: () => onCreatePlugin(rel) }];
    };
  }, [onCreatePlugin, isGroupingFolder, kbDirName]);
  return <RootFolderTree dir={dir} testId={testId} menuItems={menuItems} row={row} />;
}

/**
 * A tree entry's path relative to the REPOSITORY (`Plugins/Teams`), from its
 * workspace-relative one (`<kbDir>/Plugins/Teams`); null when it does not
 * sit under the knowledge base at all.
 */
function repoRelative(workspacePath: string, kbDirName: string | null): string | null {
  if (kbDirName === null) return null;
  // The checkout root itself: the root of a space that is the whole repository.
  if (workspacePath === kbDirName) return '';
  const prefix = `${kbDirName}/`;
  return workspacePath.startsWith(prefix) ? workspacePath.slice(prefix.length) : null;
}
