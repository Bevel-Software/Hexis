import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { LibraryToastProvider } from '../state/toast';
import { LibraryProvider, useLibrary } from '../state/library-data';
import { useWorkspace } from '../../workspace';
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
  pathForPlugin,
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
                (see `LibraryPage`). `everything` is the same page at the URL
                it used to have, so older links still land. */}
            <Route index element={<LibraryPage filter={{ kind: 'all' }} />} />
            <Route path="everything" element={<Navigate to={LIBRARY_ROOT} replace />} />

            {/* A team's lens — what one group from the access rules can use.
                The name is a route param; the page decides whether the
                team is known. */}
            <Route path="teams/:group" element={<TeamRoute />} />

            {/* The connect-your-agent welcome — inside the layout, so the
                sidebar (and the pill's selected state) is on screen with it.
                Never reached automatically (see `RootLanding`): opened from
                the pill, the Get set up list and by URL. */}
            <Route path="welcome" element={<WelcomePage />} />

            {/* Connect your tools — inside the layout for the same reason as
                the welcome page: the sidebar, its toggle and the selected tab
                come with it. It has no sidebar row, so none is lit. Both of
                its modes live here, agent-connect (`?oauth=`) included; the
                shell's `/connect` redirects here for every link the server
                hands out. */}
            <Route path={CONNECT_TOOLS_SEGMENT} element={<ConnectToolsPage />} />

            <Route path="owned" element={<LibraryPage filter={{ kind: 'owned' }} />} />

            {/* One space: what is in it. The page decides whether the space
                is known to this person. */}
            <Route path="spaces/:space" element={<SpacePage />} />

            {/* `yours` is a PLUGIN page, not a gallery filter — the items in no
                folder, given the same page the folders get. It has no nav row
                (your own space is not a group); it is reached from its row on
                Everything, the welcome page and by URL. */}
            <Route path="yours" element={<PersonalPluginPage />} />

            {/* A plugin is a PLACE: `plugins/:plugin` is a real page with a real
                URL, and `PluginPage` — not the router — decides whether the
                caller gets the member view or the locked one. */}
            {/* The index moved to the root. This path is where every older
                link points, so it redirects rather than 404s or duplicates
                the page at a second URL. */}
            <Route path="plugins" element={<Navigate to={LIBRARY_ROOT} replace />} />
            <Route path="plugins/:plugin" element={<PluginPage />} />

            {/* The canonical item addresses. This surface is mounted at TWO
                shell paths (`/skills-and-tools/*` and, for default-branch
                `Plugins/` URLs, `/workspace/*` — see `isLibraryLocation` and
                the shell's `CoreSurfaces`), and under the second the remainder
                is `<branch>/<kbDir>/Plugins/...`. Matching it HERE, inside the
                layout route, is what makes a skill page share the exact
                sidebar instance the reader browsed in with — one surface, not
                a second implementation of it. Static siblings above outrank
                the param, so no `/skills-and-tools` page is shadowed. */}
            <Route path=":branch/*" element={<WorkspaceItemRoute />} />
          </Route>

          {/* LEGACY item addresses. The canonical URL of a skill or tool is
              its workspace file URL (`urlForItemFile` — one URL system for
              humans and agents; `WorkspaceItemGate` renders the pages there).
              These name-based routes survive as redirects because links to
              them exist in the wild, the Secrets/Connect pages still build
              them by slug, and `tools/:slug` is the server-validated OAuth
              `returnTo` — the redirect carries the callback's `#…` fragment
              along. Outside the layout route: a redirect never paints a
              sidebar on its way through. */}
          <Route path="tools/:slug" element={<LegacyToolRedirect />} />
          <Route path="skills/:name" element={<LegacySkillRedirect />} />

          {/* LEGACY plugin addresses: `groups/…` is the pre-rename URL shape,
              and links to it exist in the wild. Same posture as the other
              legacy routes — a redirect to the current URL, outside the
              layout route. */}
          <Route path="groups" element={<Navigate to={LIBRARY_ROOT} replace />} />
          <Route path="groups/:plugin" element={<LegacyGroupRedirect />} />

          {/* An unknown subpath is a stale or mistyped link, not an error page —
              send it home. Outside the layout route so a redirect never paints
              a sidebar on its way through. */}
          <Route path="*" element={<Navigate to={LIBRARY_ROOT} replace />} />
        </Routes>
      </LibraryProvider>
    </LibraryToastProvider>
  );
}

/** `groups/:plugin` → `plugins/:plugin` — the pre-rename plugin URL. */
function LegacyGroupRedirect() {
  const { plugin = '' } = useParams<{ plugin: string }>();
  return <Navigate to={pathForPlugin(decodePluginSegment(plugin))} replace />;
}

/** `skills/:name` → the skill's canonical workspace URL (its SKILL.md). */
function LegacySkillRedirect() {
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
 * `tools/:slug` → the manual's canonical workspace URL. The `#…` fragment is
 * carried along explicitly — this route is the OAuth callback's landing
 * target, and the fragment is the outcome it came back with.
 */
function LegacyToolRedirect() {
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
