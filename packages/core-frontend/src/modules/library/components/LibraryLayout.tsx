import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { isPersonalPluginFolder } from '@bevel-software/platform-shared';
import { cn } from '../../../lib/utils';
import { DOCUMENT_COLUMN, documentGutters } from '../../../shared/theme/measure';
import { HEADER_COLUMN_TOP } from '../../../shared/theme/header';
import { useAdmin } from '../../admin';
import { useSpaceArrival, useWorkspace } from '../../workspace';
import { attentionOf, useLibrary } from '../state/library-data';
import {
  CONNECT_TOOLS_PATH,
  LIBRARY_ROOT,
  libraryFilterForPath,
  pathForLibraryFilter,
  pathForSpace,
} from '../routes/library-paths';
import { EVERYONE_TEAM, filterLibraryItems, pluginsOfItem, type LibraryFilter } from '../utils/status';
import { pathForGroupMembers } from '../../admin/components/group-members-path';
import { ownedLensOf, pluginEntriesFor } from '../utils/plugin-entries';
import { LINK_COPIED_TOAST, LINK_COPY_FAILED_TOAST, copyToClipboard } from '../utils/clipboard';
import { useLibraryToast } from '../state/toast.context';
import { useSidebar } from '../../layout';
import { SidebarFrame } from '../../layout/components/SidebarFrame';
import { ConnectAgentPill } from '../../onboarding/components/ConnectAgentPill';
import { PullRequestsForMe } from '../../git/components/PullRequestsForMe';
import { IntegrationsSetupReminder } from './IntegrationsSetupReminder';
import { PluginsSidebar, type SidebarContextTarget } from './PluginsSidebar';
import { PluginsTree, SkillsTree, type RootRow } from './SkillsTree';
import {
  inSameRepository,
  isReachable,
  personalSpaceAddress,
  spaceLabel,
  spacesOfApp,
  useSpaceLocation,
  useSpaceSettingsLink,
  useSpaces,
  type ReachableSpace,
} from '../../spaces';
import { SpaceList, type SpaceRowParts } from '../../spaces/components/SpaceList';
import { NewSpaceDialog } from '../../spaces/components/NewSpaceDialog';
import { SpaceSettingsRoute } from '../../spaces/components/SpaceSettingsRoute';
import { SpaceFilesTree } from './SpaceFilesTree';
import { PluginsSidebarMenu } from './PluginsSidebarMenu';
import { NewPluginDialog } from './NewPluginDialog';

/**
 * The shell every Library page renders inside: the nav on the left, the page
 * in the scrolling column on the right.
 *
 * It is also the ONE place the URL and the sidebar meet — the path becomes a
 * `LibraryFilter` on the way in, a click becomes a `navigate` on the way out.
 * Nothing else in the Library knows either mapping, which is why the gallery
 * can take its filter as a plain prop and the sidebar can hold no state.
 *
 * The nav lists LENSES and PLACES, never individual plugins: Everything and
 * Owned by me, then the groups (Everyone first), then the two roots as file
 * trees. A plugin is reached through the
 * page it is on: its row on Everything or a team's page, its folder in the
 * Plugins tree. So the
 * plugin verbs (add to, manage access, delete) live on the plugin page and
 * the tree row, and the nav's own menu keeps only what the nav can answer:
 * a link to the row, and a new plugin.
 */
export function LibraryLayout() {
  const lib = useLibrary();
  const { items, pluginSummaries, teams, reload, reloadPlugins } = lib;
  const location = useLocation();
  const navigate = useNavigate();
  const { isAdmin } = useAdmin();
  const toast = useLibraryToast();
  /**
   * The New plugin dialog, with WHERE the plugin goes: a space or a folder of
   * one, as the catalogue names it (the folder a person right-clicked in a
   * space's tree). Absent from the nav's own verbs: the dialog asks.
   */
  const [newPlugin, setNewPlugin] = useState<{ where?: string } | null>(null);
  const [menu, setMenu] = useState<SidebarContextTarget | null>(null);
  const menuRow = useRef<HTMLElement | null>(null);
  const { collapsed } = useSidebar();

  const filter = libraryFilterForPath(location.pathname);

  /**
   * One row per team: how much of the catalog the team can use, and — in
   * orange, outranking the count — how many of its plugins' links lock its
   * members out of a skill right now. The count is what the team's page will
   * list: its plugin rows plus its cards, from the same two slices.
   */
  const teamRows = useMemo(
    () =>
      teams.map((team) => {
        const teamFilter: LibraryFilter = { kind: 'team', group: team.name };
        const plugins = pluginEntriesFor(items, pluginSummaries, teamFilter, teams, '');
        const cards = filterLibraryItems(items, teamFilter, '', teams);
        const urgent = plugins.reduce((n, p) => n + attentionOf(items, p.name, pluginSummaries).brokenLinks, 0);
        return { name: team.name, count: plugins.length + cards.length, urgent };
      }),
    [teams, items, pluginSummaries],
  );
  const { count: ownedCount, attention: ownedAttention } = useMemo(
    () => ownedLensOf(items, pluginSummaries, teams),
    [items, pluginSummaries, teams],
  );
  const attentionCount = useMemo(
    () => items.filter((i) => i.kind === 'integration' && i.status.state !== 'ok').length,
    [items],
  );
  const existingPlugins = useMemo(
    () => [...new Set([...items.flatMap((i) => pluginsOfItem(i)), ...pluginSummaries.map((g) => g.name)])],
    [items, pluginSummaries],
  );

  const openContextMenu = useCallback((target: SidebarContextTarget) => {
    menuRow.current = target.row;
    setMenu(target);
  }, []);

  // The spaces of Skills & Tools. With none (the list is empty, or could not
  // be read) the nav keeps its Groups / Advanced switch, as before spaces.
  const { spaces: allSpaces, mayManage: mayManageSpaces, known: spacesKnown } = useSpaces();
  const skillSpaces = useMemo(() => spacesOfApp(allSpaces, 'skills'), [allSpaces]);
  const spaceSettings = useSpaceSettingsLink();
  const [makingSpace, setMakingSpace] = useState(false);
  // The open space is the one the address names: its own page, or the page of an item that lies in it.
  const openSpaceId = useSpaceLocation()?.space.id ?? null;
  // The editable tree draws the workspace on screen, so the workspace goes
  // where the open space is kept: its repository's default branch. As in
  // Knowledge, never while a tab holds text that is not saved yet: a move
  // to another workspace would drop it.
  const { workspaceBranch, setPersistenceBranch, hasUnsavedFileChanges } = useWorkspace();
  const openSpaceBranch = skillSpaces.find((space) => space.id === openSpaceId)?.defaultBranch ?? null;
  const workspaceIsElsewhere = (branch: string) => workspaceBranch === null || !inSameRepository(branch, workspaceBranch);
  const moveWorkspace = openSpaceBranch !== null && workspaceIsElsewhere(openSpaceBranch) && !hasUnsavedFileChanges;
  useEffect(() => {
    if (moveWorkspace) setPersistenceBranch(openSpaceBranch);
  }, [moveWorkspace, openSpaceBranch, setPersistenceBranch]);
  const enterSpace = useCallback((space: ReachableSpace) => navigate(pathForSpace(space)), [navigate]);
  // A right-click or a drop of files on a closed space opens it, and its row acts on it.
  const spaceArrival = useSpaceArrival(enterSpace);
  /** The open space's tree. */
  const spaceTree = (space: ReachableSpace, parts: SpaceRowParts) => {
    // Until the workspace is there (it is on its way, or unsaved text holds
    // it back), the space is read on its own branch, and only read.
    if (workspaceIsElsewhere(space.defaultBranch)) {
      return <SpaceFilesTree key={space.id} space={space} parts={parts} />;
    }
    const row: RootRow = {
      label: spaceLabel(space),
      mark: parts.mark,
      actions: parts.actions,
      current: parts.current,
      arrival: spaceArrival.arrivalFor(space.id),
    };
    // A folder of the repository, as the catalogue names it: `<Space>/<path in the space>`.
    const inSpace = (rel: string) => (space.folder === '' ? rel : rel.slice(space.folder.length + 1));
    const catalogue = (rel: string) => [space.name, inSpace(rel)].filter(Boolean).join('/');
    return (
      <PluginsTree
        dir={space.folder}
        testId={`space-tree-${space.id}`}
        row={row}
        onCreatePlugin={(rel) => setNewPlugin({ where: catalogue(rel) })}
        // A plugin cannot hold another: the verb is offered on grouping
        // folders only — the root and folders no listed plugin owns.
        // Closed until the plugin list has loaded: an unknown list is
        // not an empty one. Personal folders are refused by the endpoint,
        // so the tree never offers one.
        isGroupingFolder={(rel) => {
          if (lib.pluginsLoading || lib.pluginsError) return false;
          if (rel.split('/').some(isPersonalPluginFolder)) return false;
          const at = catalogue(rel);
          return !pluginSummaries.some((s) => s.folders.some((f) => at === f || at.startsWith(`${f}/`)));
        }}
      />
    );
  };

  const copyLink = useCallback(
    async (target: LibraryFilter) => {
      const ok = await copyToClipboard(`${window.location.origin}${pathForLibraryFilter(target)}`);
      toast(ok ? LINK_COPIED_TOAST : LINK_COPY_FAILED_TOAST, ok ? 'neutral' : 'danger');
    },
    [toast],
  );

  return (
    <div className="flex h-full min-h-0 bg-canvas text-ink">
      {/* The connect-your-agent CTA sits above the nav — the one row that has
          to be true before the rows under it mean anything. Passed IN rather
          than mounted by the frame: which reminder belongs at the top of this
          nav is the surface's call, and `SidebarFrame` is the app's generic
          consistency layer. Knowledge passes the same pill from
          `ResizableThreePaneLayout`, which is what keeps it one pill in one
          place — a person who skipped the welcome page and stayed in
          Knowledge still sees it. It renders nothing once onboarding is
          done. The change-request dock below the nav is the same one
          Knowledge pins under its tree — the requests waiting on you are
          the same whichever app you are in.

          The footer is a GROUP, and both of its rows are passed here for the
          same reason the header's pill is: the frame spaces them and draws
          the one rule above them, and the surface decides what they are. The
          setup reminder used to close the nav from inside `PluginsSidebar`,
          which is how it and the dock came to disagree about where the
          column's left edge is. */}
      <SidebarFrame
        label="Library navigation"
        header={<ConnectAgentPill />}
        footer={
          <>
            <IntegrationsSetupReminder
              count={attentionCount}
              onFinishSetup={() => navigate(CONNECT_TOOLS_PATH)}
            />
            <PullRequestsForMe />
          </>
        }
      >
        <PluginsSidebar
          filter={filter}
          onSelect={(next) => navigate(pathForLibraryFilter(next))}
          ownedCount={ownedCount}
          ownedAttention={ownedAttention}
          teams={teamRows}
          onContextMenu={openContextMenu}
          skillsTree={<SkillsTree />}
          pluginsTree={<PluginsTree />}
          spaces={
            // Also with none yet (D114): the list is where the first one is made.
            skillSpaces.length > 0 || spacesKnown ? (
              <SpaceList
                spaces={skillSpaces}
                openId={openSpaceId}
                settingsId={spaceSettings.openId}
                mayManage={mayManageSpaces}
                onEnter={enterSpace}
                onSettings={(space) => spaceSettings.open(space.id)}
                onNew={() => setMakingSpace(true)}
                onMenu={spaceArrival.onMenu}
                onFilesDropped={spaceArrival.onFilesDropped}
                renderOpen={spaceTree}
                newPersonal={personalSpaceAddress('skills')}
              />
            ) : undefined
          }
        />
      </SidebarFrame>
      {/* The nav's right-click menu — Knowledge's file tree has had one since it
          shipped, and two sidebars in one app should not answer the same
          gesture two different ways. Rendered HERE, outside the frame, because
          it is fixed to the pointer rather than laid out in the column. */}
      {menu && (
        <PluginsSidebarMenu
          x={menu.x}
          y={menu.y}
          label={menu.label}
          onClose={() => setMenu(null)}
          onCreatePlugin={() => setNewPlugin({})}
          onCopyLink={menu.filter ? () => void copyLink(menu.filter!) : undefined}
          // A group's roster is an administrator's to edit, on the Groups &
          // Members page. Everyone is not a group — it has no roster to open.
          onManageMembers={
            isAdmin && menu.filter?.kind === 'team' && menu.filter.group !== EVERYONE_TEAM
              ? () => navigate(pathForGroupMembers((menu.filter as { group: string }).group))
              : undefined
          }
          returnFocusTo={menuRow}
        />
      )}
      {newPlugin && (
        <NewPluginDialog
          existing={existingPlugins}
          where={newPlugin.where}
          onClose={() => setNewPlugin(null)}
          onCreated={() => {
            reload();
            reloadPlugins();
          }}
        />
      )}
      {makingSpace && (
        <NewSpaceDialog
          app="skills"
          onClose={() => setMakingSpace(false)}
          // A space with no repository yet cannot be opened: the list shows it once it can.
          onCreated={(space) => {
            if (isReachable(space)) navigate(pathForSpace(space));
          }}
        />
      )}
      {/* The shared measure (`plans/05-knowledge-ui.md` D6). The pane stays the
          scroller so the scrollbar keeps sitting at its edge; the column
          inside it is the same 880px and the same side gutters Knowledge
          uses, so the two surfaces cannot report different widths at the same
          window width.

          Top padding is shared now too. It used to be the one measure the two
          surfaces deliberately did not share — 34px here against Knowledge's
          12px — and that difference was the reported bug: every Library page
          opens on a title bar, and 34px put it 20px below the sidebar's
          header row sitting right beside it. `HEADER_COLUMN_TOP` is the one
          offset both columns open on; `HEADER_BAND` is the one height their
          first rows are. */}
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className={cn(DOCUMENT_COLUMN, documentGutters(collapsed), HEADER_COLUMN_TOP)}>
          {/* A space's settings take the page's place while the address asks for them. */}
          {spaceSettings.openId !== null ? <SpaceSettingsRoute home={LIBRARY_ROOT} /> : <Outlet />}
        </div>
      </main>
    </div>
  );
}
