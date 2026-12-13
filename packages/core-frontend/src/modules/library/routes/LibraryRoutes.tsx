import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { LibraryToastProvider } from '../state/toast';
import { LibraryProvider, useLibrary } from '../state/library-data';
import { useWorkspace } from '../../workspace';
import { NodeLinkGate } from '../../workspace/components/NodeLinkGate';
import { useSpaceLocation } from '../../spaces';
import { LibraryLayout } from '../components/LibraryLayout';
import { LibraryPage } from '../components/LibraryPage';
import { PluginPage } from '../components/PluginPage';
import { PersonalPluginPage } from '../components/PersonalPluginPage';
import { TeamRoute } from '../components/TeamRoute';
import { SpacePage } from '../components/SpacePage';
import { WelcomePage } from '../../onboarding/components/WelcomePage';
import { WorkspaceItemRoute } from './WorkspaceItemRoute';
import { ConnectToolsPage } from '../../secrets-vault';
import {
  CONNECT_TOOLS_SEGMENT,
  decodePluginSegment,
  LIBRARY_ROOT,
  urlForLibraryItem,
  urlForSkillFile,
} from './library-paths';

/**
 * The Skills & Tools surface — everything under `/skills-and-tools/*`.
 *
 * The shell mounts this once (`CORE_APPS`), so the toast host and the data
 * provider wrap the WHOLE surface rather than one page: navigating between the
 * gallery, a plugin and an item must not refetch the catalog or drop a toast
 * mid-flight.
 *
 * Paths below are RELATIVE — the shell already matched `/skills-and-tools/*`.
 *
 * URL is the single source of truth for selection. There is no filter state
 * anywhere in the Library: `LibraryLayout` derives what the sidebar shows from
 * the path, and a click navigates. That is what makes deep links, the back
 * button and the item pages' links all land on the same thing.
 *
 * The app's own pages are matched by their EXACT spelling (`caseSensitive`),
 * and anything else under the root is a space: `/skills-and-tools/plugins/sales`
 * is the page of a plugin, `/skills-and-tools/Plugins/sales/mcp.json` a file
 * of the space called "Plugins". The first segments of the pages here are
 * the ones `space-address.ts` keeps from being read as a space's name: a
 * page added here goes into that list too.
 */
export function LibraryRoutes() {
  return (
    <LibraryToastProvider>
      <LibraryProvider>
        <Routes>
          <Route element={<LibraryLayout />}>
            {/* The Library OPENS on Everything: plugins, skills and tools, the
                whole catalog with the library-wide search — or, for an admin
                whose catalog is still empty, the creator welcome in its place
                (see `LibraryPage`). */}
            <Route index element={<LibraryPage filter={{ kind: 'all' }} />} />

            {/* A team's lens — what one group from the access rules can use.
                The name is a route param; the page decides whether the
                team is known. */}
            <Route caseSensitive path="teams/:group" element={<TeamRoute />} />

            {/* The connect-your-agent welcome — inside the layout, so the
                sidebar (and the pill's selected state) is on screen with it.
                Never reached automatically (see `RootLanding`): opened from
                the pill, the Get set up list and by URL. */}
            <Route caseSensitive path="welcome" element={<WelcomePage />} />

            {/* Connect your tools — inside the layout for the same reason as
                the welcome page: the sidebar, its toggle and the selected tab
                come with it. It has no sidebar row, so none is lit. Both of
                its modes live here, agent-connect (`?oauth=`) included; the
                shell's `/connect` redirects here for every link the server
                hands out. */}
            <Route caseSensitive path={CONNECT_TOOLS_SEGMENT} element={<ConnectToolsPage />} />

            <Route caseSensitive path="owned" element={<LibraryPage filter={{ kind: 'owned' }} />} />

            {/* `yours` is a PLUGIN page, not a gallery filter — the items in no
                folder, given the same page the folders get. It has no nav row
                (your own space is not a group); it is reached from its row on
                Everything, the welcome page and by URL. */}
            <Route caseSensitive path="yours" element={<PersonalPluginPage />} />

            {/* A plugin is a PLACE: `plugins/:plugin` is a real page with a real
                URL, and `PluginPage` — not the router — decides whether the
                caller gets the member view or the locked one. */}
            <Route caseSensitive path="plugins/:plugin" element={<PluginPage />} />

            {/* A space, and every file in it: `<Space name>` is the space's
                page, `<Space name>/<path>` a file of it. Matching it HERE,
                inside the layout route, is what makes a skill page share the
                exact sidebar instance the reader browsed in with. The pages
                above are static and spelled exactly, so they outrank the
                param and none is shadowed. */}
            <Route path=":space/*" element={<SpaceRoute />} />
          </Route>

          {/* An item BY NAME. The address of a skill or a tool is its file's
              (`urlForItemFile`); these two are for whoever holds only a
              skill's name or a tool's slug: the Audit log, the Secrets and
              Connect pages, the links the server's agent tools hand out, and
              the OAuth `returnTo` (the redirect carries the callback's `#…`
              fragment along). Outside the layout route: a redirect never
              paints a sidebar on its way through. */}
          <Route caseSensitive path="tools/:slug" element={<ToolBySlugRedirect />} />
          <Route caseSensitive path="skills/:name" element={<SkillByNameRedirect />} />

          {/* An unknown subpath is a stale or mistyped link, not an error page —
              send it home. Outside the layout route so a redirect never paints
              a sidebar on its way through. */}
          <Route path="*" element={<Navigate to={LIBRARY_ROOT} replace />} />
        </Routes>
      </LibraryProvider>
    </LibraryToastProvider>
  );
}

/**
 * What an address under a space's name shows. The address is read by
 * `useSpaceLocation`, the one reader: the route's param only makes the route
 * match. A name that is no space this person can open goes home, like any
 * other stale link. The space's root is its page. A path inside it is a
 * skill's page, a tool's page or the file itself (`WorkspaceItemRoute`). An
 * id address (`?node=`) is taken on to the page it names first.
 */
function SpaceRoute() {
  const here = useSpaceLocation();
  if (!here) return <Navigate to={LIBRARY_ROOT} replace />;
  return <NodeLinkGate>{here.inside === '' ? <SpacePage space={here.space} /> : <WorkspaceItemRoute />}</NodeLinkGate>;
}

/** `skills/:name` → the skill's own address (its SKILL.md). */
function SkillByNameRedirect() {
  const { name = '' } = useParams<{ name: string }>();
  const data = useLibrary();
  const { kbDirName } = useWorkspace();
  const decoded = decodePluginSegment(name);
  const skill = data.items.find((i) => i.kind === 'skill' && i.id === decoded);
  if (skill && kbDirName) return <Navigate to={urlForSkillFile(kbDirName, skill.path)} replace />;
  if (kbDirName === null) return null;
  if (data.loading) return null;
  return <Navigate to={LIBRARY_ROOT} replace />;
}

/**
 * `tools/:slug` → the tool's own address. The `#…` fragment is carried
 * along explicitly: this route is the OAuth callback's landing target, and
 * the fragment is the outcome it came back with.
 */
function ToolBySlugRedirect() {
  const { slug = '' } = useParams<{ slug: string }>();
  const location = useLocation();
  const data = useLibrary();
  const { kbDirName } = useWorkspace();
  const decoded = decodePluginSegment(slug);
  const tool = data.items.find((i) => i.kind === 'integration' && i.id === decoded);
  if (kbDirName === null) return null;
  if (tool) {
    // `urlForLibraryItem` adds `?server=<slug>` for an mcp.json-declared tool —
    // several servers share the declaring file, so the file URL alone would
    // bounce to the plugin page. The `#…` fragment rides AFTER the query, so
    // the OAuth outcome and the disambiguator coexist on the one URL.
    return <Navigate to={`${urlForLibraryItem(kbDirName, tool)}${location.hash}`} replace />;
  }
  if (data.loading) return null;
  return <Navigate to={LIBRARY_ROOT} replace />;
}
