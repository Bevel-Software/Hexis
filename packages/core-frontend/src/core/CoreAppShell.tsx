import {
  useContext,
  useEffect,
  useMemo,
  useState,
  Fragment,
  type ReactNode,
} from 'react';
import { BrowserRouter, Navigate, Routes, Route, useLocation } from 'react-router-dom';
import { AuthContext } from '../modules/auth/state/auth.context';
import { useAuthState } from '../modules/auth/hooks/useAuthState';
import { LoginScreen } from '../modules/auth/components/LoginScreen';
import { SetupGate } from '../modules/setup/components/SetupGate';
import { WorkspaceContext, useWorkspace } from '../modules/workspace/state/workspace.context';
import { useWorkspaceState } from '../modules/workspace/hooks/useWorkspaceState';
import { GitContext } from '../modules/git/state/git.context';
import { AutoUpdateContext } from '../modules/git/state/auto-update.context';
import { useGitState } from '../modules/git/hooks/useGitState';
import { useAutoPullUpdates } from '../modules/git/hooks/useAutoPullUpdates';
import { EventBusProvider } from '../modules/version-control';
import { EventBusFocusBinder } from '../modules/version-control/state/EventBusFocusBinder';
import { ChangeRequestStaleBinder } from '../modules/version-control/state/ChangeRequestStaleBinder';
import { Toolbar } from '../modules/toolbar/components/Toolbar';
import { DemoBanner } from '../modules/layout/components/DemoBanner';
import { ReadOnlyBanner } from '../modules/layout/components/ReadOnlyBanner';
import { OpenChangeRequestsProvider } from '../modules/workspace/state/open-change-requests';
import { KNOWLEDGE_HOME, findNode, kbNodeUrlOfFile } from '../modules/workspace/routing/kb-routes';
import { FullScreenLoading } from '../modules/workspace/components/FullScreenView';
import { isFullScreenAddress } from '../modules/workspace/hooks/useFullScreenView';
import { CONNECT_TOOLS_PATH } from '../modules/library';
import {
  LayoutContext,
  NO_PANES_LAYOUT,
  PaneControllerContext,
  type LayoutController,
} from '../modules/layout/state/layout.context';
import { MaintenanceOverlay } from '../modules/layout/components/MaintenanceOverlay';
import { AdminProvider } from '../modules/admin/state/admin.context';
import { SettingsLayout } from '../modules/settings/components/SettingsLayout';
import { registrySettingsPages } from '../modules/settings';
import { DeploymentPage } from '../modules/settings/components/DeploymentPage';
import { SecretsPage } from '../modules/secrets-vault/components/SecretsPage';
import { AccountPage } from '../modules/auth/components/AccountPage';
import { ExternalAgentAccessPage } from '../modules/toolbar/components/ExternalAgentAccessPage';
import { AdminRolesPage } from '../modules/admin/components/AdminRolesPage';
import { UserAccountsPage } from '../modules/admin/components/UserAccountsPage';
import { DirectoryGroupsPage } from '../modules/admin/components/DirectoryGroupsPage';
import { AuditLogPage } from '../modules/audit/components/AuditLogPage';
import { ToolsExplorerPage } from '../modules/tools/ToolsExplorerPage';
import { LibraryRoutes } from '../modules/library/routes/LibraryRoutes';
import { RootLanding } from '../modules/onboarding/components/RootLanding';
import { GetStartedColumn } from '../modules/onboarding/components/GetStartedColumn';
import { InviteDialogProvider } from '../modules/onboarding/state/invite-dialog';
import { OpenChangeRequestDialog } from '../modules/pr/components/OpenChangeRequestDialog';
import { ChangeRequestLink } from '../modules/change-requests/components/ChangeRequestLink';
import { PersonalSpaceRoute } from '../modules/spaces/components/PersonalSpaceRoute';
import { useMediaQuery } from '../modules/layout/hooks/useMediaQuery';
import { NARROW_QUERY } from '../modules/layout/breakpoints';
import { setSidebarCollapsed } from '../modules/layout';
import {
  activeAppId,
  appHostingPath,
  rootClaims,
  useRootClaims,
  ActiveAppIdContext,
  AppClaimContext,
  AppRegistryContext,
  CrCreationPortContext,
  SuggestedPromptSeedContext,
  useAppRegistry,
  type AppDef,
  type AppRegistry,
  type RouteDef,
  type BannerDef,
  type CrCreationInput,
  type CrCreationPort,
} from './registry';
import { withCoreModuleContributions } from './core-contributions';
import { KnowledgeSurface } from './KnowledgeSurface';
import { SHELL_PATHS } from './shell-paths';
import { LIBRARY_ROOT, isLibraryLocation } from '../modules/library/routes/library-paths';
import { EmbedView } from '../modules/embed/components/EmbedView';
import { EmbedLinkPage } from '../modules/embed/components/EmbedLinkPage';
import { ConfirmProvider } from '../shared/components';
import {
  addressOfOldLink,
  configureSpaceAddresses,
  defaultBranchOfEachRepository,
  idOfOldLink,
  spaceSettingsIdOf,
  useSpaceLocation,
  useSpaces,
} from '../modules/spaces';
import { SpacesProvider } from '../modules/spaces/components/SpacesProvider';
import { SpaceSettingsRoute } from '../modules/spaces/components/SpaceSettingsRoute';

/**
 * The registry-driven application shell for the core modules (workspace, git,
 * pr, access, auth, version control/SSE, layout, secrets-vault, tools, toolbar,
 * library, and the admin roles page). Everything else — chat, connectors,
 * routines, watchlist, voice, embed, onboarding, admin LLM/feedback pages —
 * is contributed through the {@link AppRegistry} passed in (see
 * `src/enterprise-registry.tsx` for the current enterprise composition).
 */

/**
 * Outer authenticated shell. Mounts `EventBusProvider` BEFORE any state
 * hook so the hooks below can subscribe to the SSE bus via `useEventBus()`.
 *
 * Why this split exists: `useWorkspaceState`, `useReviewState`, etc. each
 * call `useEventBus()` and register subscriptions in a `useEffect`. The
 * subscription bails when `bus === null`. If these hooks ran in the same
 * component that *returns* `<EventBusProvider>`, they'd execute before
 * the provider is mounted in the React tree — so `useContext(EventBusContext)`
 * would return the default `null` and the subscriptions would silently
 * drop on the floor (the symptom: events fire, `handlerCount: 0` in the
 * dispatch log, and the file-changed live-refresh never wires up). Putting
 * the provider above the state hooks fixes the ordering. (This also covers
 * registry-provided state wrappers like the enterprise ReviewProvider —
 * they render inside `AuthenticatedAppInner`, i.e. under the bus.)
 */
function AuthenticatedApp() {
  return (
    <EventBusProvider>
      <AuthenticatedAppInner />
    </EventBusProvider>
  );
}

/**
 * The signed-in app: builds the workspace, git, auto-pull and PR-viewer state
 * and provides all of it to everything below.
 *
 * Split out from `AuthenticatedApp` so this half runs INSIDE the event-bus
 * provider — these hooks subscribe to bus events, which a sibling of the
 * provider could not reach.
 */
function AuthenticatedAppInner() {
  const registry = useAppRegistry();
  const workspaceState = useWorkspaceState();
  const gitState = useGitState(workspaceState.workspaceId);
  const autoUpdateState = useAutoPullUpdates(gitState, workspaceState);

  // Refresh git status whenever the user accepts/rejects pending content, since that
  // is the moment new bytes hit the working tree.
  const { pendingFileContent, fsRevision } = workspaceState;
  const { refreshStatus } = gitState;
  useEffect(() => {
    if (pendingFileContent === null) {
      refreshStatus();
    }
  }, [pendingFileContent, refreshStatus]);

  // Same idea for direct FS mutations (create, delete, rename, upload, save) — the
  // 30s status poll in useGitState would otherwise leave the Share Changes button
  // stale until the next tick. Skip the initial mount (fsRevision === 0) since the
  // effect above already covers the first-load refresh.
  useEffect(() => {
    if (fsRevision > 0) refreshStatus();
  }, [fsRevision, refreshStatus]);

  // Registry-provided wrappers (chat, onboarding-import, agent ports, …)
  // apply INSIDE the core providers below — so they can read workspace/git
  // state — but OUTSIDE the layout, so every pane (including registered ones)
  // sees them. `providers[0]` ends up outermost.
  //
  // The review-agent-changes surface (ReviewProvider + ReviewPanelSurface,
  // over the diff backend's backup ledger) is deliberately NOT mounted: its
  // ledger cannot yet tell an agent's direct edit apart from a proposal the
  // agent made through a change request, so the panel double-reported
  // suggestions and its verbs collided with the CR review flow. The module
  // stays in the tree for when that distinction exists — a registry can also
  // re-mount it via `providers` + `fileViewerPanels`.
  const chrome = registry.providers.reduceRight<ReactNode>(
    (children, wrap) => wrap(children),
    <AppChrome />,
  );

  return (
    <WorkspaceContext.Provider value={workspaceState}>
      <EventBusFocusBinder />
      <ChangeRequestStaleBinder />
      <GitContext.Provider value={gitState}>
        <AutoUpdateContext.Provider value={autoUpdateState}>
          <AdminProvider>
            <CrCreationHost>{chrome}</CrCreationHost>
          </AdminProvider>
        </AutoUpdateContext.Provider>
      </GitContext.Provider>
    </WorkspaceContext.Provider>
  );
}

// Core banner strip entries; merged (by `order`) with registry-contributed
// banners in AppChrome. The enterprise registry slots its CrDeepLink before
// and its onboarding-import banner after these.
const CORE_BANNERS: BannerDef[] = [
  { id: 'demo', order: 20, node: <DemoBanner /> },
  { id: 'read-only', order: 25, node: <ReadOnlyBanner /> },
];

/**
 * The two pages that are not part of the app: the embed a chat host frames,
 * and the account-link page it sends an unlinked viewer to. Routes rather
 * than apps — neither has a place in the switcher, neither sits inside the
 * three-pane shell, and neither goes through the session gate (see the
 * comment at the `<Routes>` block below).
 */
const CORE_TOP_LEVEL_ROUTES: RouteDef[] = [
  { path: SHELL_PATHS.embed, element: <EmbedView /> },
  { path: SHELL_PATHS.embedLink, element: <EmbedLinkPage /> },
];

/**
 * The core apps behind the toolbar's app switcher. Each app is a full
 * surface below the always-mounted toolbar. "Skills & Tools" mounts
 * `LibraryRoutes`, which owns its own nested route table (gallery, plugins,
 * spaces and their items) below this path. A file's address starts with the
 * path of its space's app (`/knowledge/<Space>/…`, `/skills-and-tools/<Space>/…`),
 * so the address `kbFileUrl()` builds lands in the right app by construction.
 */
const CORE_APPS: AppDef[] = [
  {
    id: 'knowledge',
    label: 'Knowledge',
    path: KNOWLEDGE_HOME,
    description: 'Browse and edit your knowledge base',
    order: 10,
    element: <CoreSurfaces />,
  },
  {
    id: 'skills-tools',
    label: 'Skills & Tools',
    path: LIBRARY_ROOT,
    description: 'What your assistant can do, and what it connects to',
    order: 20,
    element: <CoreSurfaces />,
  },
];

/**
 * BOTH core apps' route element — one component type at one route position,
 * deliberately: React reconciles same-type elements across route matches, so
 * a person who crosses between the two apps keeps this component, and the
 * providers it mounts, in place.
 *
 * Which surface renders is decided by the address's app: everything under
 * `/skills-and-tools` is the library's, a space's files included, with the
 * same viewer Knowledge uses rendered inside the library's frame for a file
 * that is no skill's or tool's page (see `WorkspaceItemRoute`). Everything
 * under `/knowledge` is the pane workspace's. A space belongs to one app,
 * and its address says which, so nothing else is consulted.
 *
 * The third case is a root folder a registered app claims (`AppDef.roots`):
 * the address of a file under it, in a space of the repository the
 * deployment was set up with, renders THAT app's element, which mounts the
 * narrowed `KnowledgeSurface`, and claims that app (see
 * {@link AppClaimContext}) so the switcher follows the surface on screen.
 * With no root claimed it never applies. It never meets the library:
 * `Skills/` and `Plugins/` are core's own roots, which `rootClaims` refuses
 * to hand to an app.
 */
/** One element for every render: `KnowledgeSurface` rebuilds its panes when its `page` changes. */
const KNOWLEDGE_SPACE_SETTINGS = <SpaceSettingsRoute home={KNOWLEDGE_HOME} framed />;

function CoreSurfaces() {
  const location = useLocation();
  const claim = useContext(AppClaimContext);
  const { apps } = useAppRegistry();
  const claims = useRootClaims();
  const { kbDirName } = useWorkspace();
  const library = isLibraryLocation(location.pathname);
  const here = useSpaceLocation();
  const host = useMemo(() => {
    // A claim is on a root folder, by its name, in whichever repository holds it.
    const id = here ? appHostingPath(claims, here.workspaceRelativePath, kbDirName) : undefined;
    return id === undefined ? undefined : apps.find((app) => app.id === id);
  }, [here, claims, kbDirName, apps]);
  const claimedApp = host ? host.id : null;
  useEffect(() => {
    if (!claimedApp) return;
    claim(claimedApp);
    return () => claim(null);
  }, [claimedApp, claim]);
  // The hosting app's frame is its own: the surface it mounts brings the
  // change-request provider with it (see `KnowledgeSurface`).
  if (host) return host.element;
  // Mounted here, once, above BOTH surfaces: the Knowledge tree, the tab
  // strip, the viewer's banner AND the Library's Skills tree all ask the same
  // question, and a tree rendered outside the provider would read the empty
  // default and never show a proposed file.
  //
  // The "Get set up" column sits beside whichever surface is on screen, here
  // for the same reason: one checklist across both apps, mounted once, so it
  // does not re-fetch or re-flash on a switch between them. The row wraps
  // both branches identically, so it is the COLUMN that keeps its place in the
  // tree and stays mounted across the switch. The surface beside it does not:
  // `LibraryRoutes` and `KnowledgeSurface` are different components, so a
  // switch unmounts one and mounts the other, as it always has.
  return (
    <OpenChangeRequestsProvider>
      <div className="flex h-full min-h-0">
        <div className="min-w-0 flex-1">
          {library ? (
            <LibraryRoutes />
          ) : (
            // A space's settings take the viewer's place while the address asks for them.
            <KnowledgeSurface page={spaceSettingsIdOf(location.search) ? KNOWLEDGE_SPACE_SETTINGS : undefined} />
          )}
        </div>
        <GetStartedColumn />
      </div>
    </OpenChangeRequestsProvider>
  );
}

/**
 * Everything that frames the active app: the banner strip, the toolbar, and
 * the surface the registry routes into.
 *
 * Exported for its tests rather than for composition — `ShellRoutes` is the
 * only caller. It sits above the app surfaces because the toolbar does, and
 * the toolbar has to outlive a route change to keep the nav toggle in one
 * place across Knowledge and Skills & Tools.
 */
export function AppChrome() {
  const registry = useAppRegistry();
  const location = useLocation();
  const narrow = useMediaQuery(NARROW_QUERY);
  const banners = useMemo(
    () =>
      [...CORE_BANNERS, ...registry.banners].sort(
        (a, b) => (a.order ?? 100) - (b.order ?? 100),
      ),
    [registry],
  );
  // The full app list (core apps were merged into the registry by the shell).
  const apps = useMemo(
    () => [...registry.apps].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)),
    [registry],
  );
  // The settings pages the registry's rows bring, mounted under the settings layout with core's.
  const settingsPages = useMemo(
    () => registrySettingsPages(registry).map((row) => ({ path: row.path, element: row.page })),
    [registry],
  );
  // A claimed app (the app hosting a root folder, drawn under a Knowledge
  // address) wins over the prefix rule: the switcher highlights the surface
  // on screen.
  const [claimedApp, setClaimedApp] = useState<string | null>(null);
  const activeId = claimedApp ?? activeAppId(apps, location.pathname);

  // A narrow sidebar can be opened from the toolbar, but it must not cover
  // the destination after the user chooses a plugin or file inside it.
  useEffect(() => {
    if (narrow) setSidebarCollapsed(true);
  }, [location.pathname, narrow]);

  // Pane controller bridge: the toolbar sits OUTSIDE the active app's surface,
  // so the Knowledge pane layout reports its controller up here and the shell
  // provides it around toolbar + surface. While a pane-less app (Skills &
  // Tools, registry apps) is active the controller is null → NO_PANES_LAYOUT,
  // which hides the toolbar's pane-toggle buttons.
  const [paneController, setPaneController] = useState<LayoutController | null>(null);

  return (
    <ActiveAppIdContext.Provider value={activeId}>
      <AppClaimContext.Provider value={setClaimedApp}>
      <LayoutContext.Provider value={paneController ?? NO_PANES_LAYOUT}>
        <PaneControllerContext.Provider value={setPaneController}>
          {/* The invite dialog's host: the toolbar's Invite button and the
              "Get set up" column open the same one. Inside the registry's
              providers (this is their child), so the dialog's slot can read
              what a distribution provides there. */}
          <InviteDialogProvider>
          {/* The deployment's spaces, read once for the toolbar and both apps. */}
          <SpacesProvider>
          <OnceSpacesAnswered>
          {/* Flex-col wrapper so the (conditional) banner strip takes its own
              height and the toolbar + active surface flex into the rest. */}
          <div className="flex flex-col h-full">
            {banners.map((banner) => (
              <Fragment key={banner.id}>{banner.node}</Fragment>
            ))}
            <Toolbar />
            <div className="flex-1 min-h-0">
              {/* Switching routes swaps EVERYTHING below the toolbar: an app
                  surface, a standalone settings page, or a redirect. */}
              <ShellRoutes apps={apps} settingsPages={settingsPages} />
            </div>
          </div>
          </OnceSpacesAnswered>
          </SpacesProvider>
          </InviteDialogProvider>
        </PaneControllerContext.Provider>
      </LayoutContext.Provider>
      </AppClaimContext.Provider>
    </ActiveAppIdContext.Provider>
  );
}

/**
 * Holds the toolbar and the routes until the list of spaces has answered
 * once. An address names a space, and every link to a file is built from
 * that list while drawing: before the first answer a pasted address would
 * read as "no such space" and leave for the home page, and every link would
 * be missing. A list that cannot be read answers too, as an empty one: the
 * app then shows its home and no space.
 */
function OnceSpacesAnswered({ children }: { children: ReactNode }) {
  const { loading } = useSpaces();
  if (loading) {
    return (
      <div className="flex items-center justify-center h-full bg-white text-ink-muted text-sm">Loading…</div>
    );
  }
  return <>{children}</>;
}

/**
 * The one address from before spaces that is still read: a file's old
 * address, `/workspace/<branch>/<kb folder>/<TopFolder>/<rest>`. It leaves,
 * as a REPLACE, for the space called `<TopFolder>` (see `addressOfOldLink`),
 * with its query and fragment. The links people copied were by id,
 * `/workspace/<branch>/<id>`: the id is resolved on the default branches and
 * the link leaves for the file's id address there. Anything else under that
 * prefix, and an id nobody has, goes home.
 */
function OldFileLinkRedirect() {
  const { pathname, search, hash } = useLocation();
  // Without the one segment this route answers.
  const rest = pathname.split('/').filter(Boolean).slice(1).join('/');
  const id = idOfOldLink(rest);
  // Where the id leads, once the server has said. Tagged with the id it is for.
  const [found, setFound] = useState<{ id: string; to: string } | null>(null);
  useEffect(() => {
    if (id === null) return;
    let cancelled = false;
    // Any default branch to start from: the others are asked after it.
    const [first] = defaultBranchOfEachRepository();
    void (first ? findNode(first, id) : Promise.resolve(null)).then((place) => {
      if (cancelled) return;
      const address = place ? kbNodeUrlOfFile(place.branch, place.path, id) : null;
      setFound({ id, to: address === null ? KNOWLEDGE_HOME : `${address}${search}${hash}` });
    });
    return () => {
      cancelled = true;
    };
  }, [id, search, hash]);
  // A link that fills the window waits covered, as it does once it has its
  // address (`FileRoute`). The cover stays while the redirect leaves, too:
  // `Navigate` draws nothing and goes after the paint, so without it the
  // toolbar showed alone for a frame between this cover and the file's. A
  // link by path has no id to ask and leaves at once, through the same frame.
  const cover = isFullScreenAddress(search) ? <FullScreenLoading /> : null;
  const to = id === null ? (addressOfOldLink(rest, search, hash) ?? KNOWLEDGE_HOME) : found?.id === id ? found.to : null;
  return (
    <>
      {cover}
      {to !== null && <Navigate to={to} replace />}
    </>
  );
}

/**
 * The shell-level route table below the persistent toolbar:
 *
 *  - App surfaces at `<path>/*` (a legacy `/` app path maps to `*` for API
 *    stability — apps come before the redirect catch-all, so a match-all app
 *    still wins over it).
 *  - The standalone settings pages — full pages under the toolbar, outside
 *    any app surface (activeAppId is undefined there, so the switcher shows
 *    no checkmark and the pane toggles hide via NO_PANES_LAYOUT). `/secrets`
 *    is an OAuth return target: external redirects land on this exact URL,
 *    so it must stay a route with this exact path.
 *
 *    They now share a persistent nav via a PATHLESS `SettingsLayout` route,
 *    so moving between them no longer means re-opening the profile menu. They
 *    remain outside the app model — a settings page still claims no app, so
 *    the switcher shows no checkmark and the pane toggles stay hidden.
 *
 *    Admin gating stays COMPONENT-level: both admin routes are deliberately
 *    reachable, so a non-admin who follows a link gets the explanatory
 *    "Admins only" page rather than a silent redirect to somewhere they did
 *    not ask for. The nav merely declines to advertise the rows.
 *  - `/connect`, a permanent redirect to "Connect your tools", which is a
 *    Skills & Tools page (`CONNECT_TOOLS_PATH`). The server still hands out
 *    `/connect` — MCP consent, the claude.ai hand-off, tool sign-in returns,
 *    agents' "sign in again" links — so the redirect stays for as long as any
 *    server code writes that address.
 *  - Redirects: `/` → `/knowledge`, a file's address from before spaces
 *    (`OldFileLinkRedirect`), and a final catch-all for anything unknown.
 *
 * Extracted from AppChrome so the routing behavior is testable without the
 * full provider stack.
 */
/**
 * `/connect` → `/skills-and-tools/connect`, keeping the query and fragment, as
 * a REPLACE: Back must not return to an address that only bounces forward.
 */
function ConnectToolsRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={`${CONNECT_TOOLS_PATH}${search}${hash}`} replace />;
}

export function ShellRoutes({ apps, settingsPages = [] }: { apps: AppDef[]; settingsPages?: RouteDef[] }) {
  return (
    <Routes>
      {apps.map((app) => (
        <Route
          key={app.id}
          path={app.path === '/' ? '*' : `${app.path}/*`}
          element={app.element}
        />
      ))}
      {/* OUTSIDE the settings layout, deliberately. "Connect your tools" is a
          flow page, not a settings destination: it has no row in the profile
          menu, it is an OAuth landing target, and in its agent-connect mode
          somebody else is blocked waiting on a Finish button. Do not
          "complete the set". It is a Skills & Tools page instead, and
          `/connect` — the address the server hands out — is its permanent
          redirect, carrying the query (`?oauth=`) and the fragment
          (`#authorized`, `#error=`) those landings depend on. */}
      <Route path={SHELL_PATHS.connect} element={<ConnectToolsRedirect />} />
      {/* A PATHLESS layout route: the child paths below stay byte-identical,
          which is what keeps `/secrets` the exact URL external OAuth redirects
          land on. Its only job is to keep the settings nav mounted across
          them. */}
      <Route element={<SettingsLayout />}>
        <Route path="/secrets" element={<SecretsPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/external-agent-access" element={<ExternalAgentAccessPage />} />
        <Route path="/roles-and-members" element={<AdminRolesPage />} />
        <Route path="/deployment" element={<DeploymentPage />} />
        <Route path="/user-accounts" element={<UserAccountsPage />} />
        <Route path="/directory-groups" element={<DirectoryGroupsPage />} />
        <Route path="/audit-log" element={<AuditLogPage />} />
        {/* The Audit log replaced the admin Connection keys overview; links
            to the old address (bookmarks, the enterprise shell's older rows)
            land on it. */}
        <Route path={SHELL_PATHS.connectionKeys} element={<Navigate to="/audit-log" replace />} />
        <Route path="/tools" element={<ToolsExplorerPage />} />
        {/* The app's own settings pages (`AdminMenuItem.page`): under the
            same layout, so they share the nav and are listed in it. */}
        {settingsPages.map((page) => (
          <Route key={page.path} path={page.path} element={page.element} />
        ))}
      </Route>
      {/* `/` lands on Knowledge — or on the deep link an SSO sign-in carried
          through its round-trip (see `RootLanding`).

          `/auth/*` lands the same way, and that is not decoration. The SSO
          callback scrubs its own URL with a RAW `history.replaceState`
          (`microsoft-oauth.ts`), which BrowserRouter never observes — react
          -router only re-reads location on its own navigations and on
          popstate. So after a Microsoft sign-in the address bar says `/`
          while the router still matches `/auth/microsoft/callback`, and the
          catch-all would drop the stashed deep link on the floor. Routing the
          callback path here keeps it without moving the token-scrub out of
          the service that owns it.

          The `*` catch-all stays a plain redirect: a mistyped URL carries no
          intention to honour.

          OUTSIDE the settings layout, like `/connect` above: these are landing
          and redirect targets, not settings destinations. */}
      <Route path={SHELL_PATHS.root} element={<RootLanding />} />
      <Route path={SHELL_PATHS.authReturn} element={<RootLanding />} />
      {/* The address every change-request link carries (the backend's
          change-request-link helper: `open_change_request`, the read tools,
          every summary's `url`). It opens the request itself, in the
          change-request view, over a quiet page; closing it goes to Knowledge.
          Before this route existed the catch-all below swallowed the link.
          OUTSIDE the settings layout and the apps, like the `/connect`
          redirect: a landing target, not a destination with a nav row. */}
      <Route path={SHELL_PATHS.changeRequest} element={<ChangeRequestLink />} />
      {/* "My personal space": makes it when needed, and goes to it. */}
      <Route path={SHELL_PATHS.personalSpace} element={<PersonalSpaceRoute />} />
      <Route path={SHELL_PATHS.oldFileLink} element={<OldFileLinkRedirect />} />
      <Route path="*" element={<Navigate to={KNOWLEDGE_HOME} replace />} />
    </Routes>
  );
}

/**
 * Provides the change-request creation port. A registry-supplied override
 * (`registry.crCreation`) wins; otherwise the core default opens the direct
 * {@link OpenChangeRequestDialog}. Registries that need runtime state for
 * their override (e.g. the chat dispatch) instead shadow
 * `CrCreationPortContext` from one of their provider wrappers — those render
 * deeper than this host, so the shadow wins for everything under it.
 * Same story for the suggested-prompt seed.
 */
function CrCreationHost({ children }: { children: ReactNode }) {
  const registry = useAppRegistry();
  const [dialogCtx, setDialogCtx] = useState<CrCreationInput | null>(null);

  const port = useMemo<CrCreationPort>(
    () => registry.crCreation ?? { start: (ctx) => setDialogCtx(ctx) },
    [registry],
  );

  const content = (
    <>
      {children}
      {dialogCtx && (
        <OpenChangeRequestDialog
          open
          sourceBranch={dialogCtx.branch}
          initialTargetBranch={dialogCtx.targetBranch}
          onClose={() => setDialogCtx(null)}
        />
      )}
    </>
  );

  return (
    <CrCreationPortContext.Provider value={port}>
      {registry.suggestedPromptSeed ? (
        <SuggestedPromptSeedContext.Provider value={registry.suggestedPromptSeed}>
          {content}
        </SuggestedPromptSeedContext.Provider>
      ) : (
        content
      )}
    </CrCreationPortContext.Provider>
  );
}

/** Auth gate: resolves the session, shows the login screen until the user is in. */
export function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuthState();

  return (
    <AuthContext.Provider value={auth}>
      {auth.isLoading ? (
        <div className="flex items-center justify-center h-full bg-white text-ink-muted text-sm">
          Loading…
        </div>
      ) : auth.user ? (
        children
      ) : (
        <LoginScreen />
      )}
    </AuthContext.Provider>
  );
}

/**
 * The auth boundary. Nothing below it mounts until there is a session, so no
 * downstream provider has to carry a "signed out" case.
 */
function AppShell() {
  return (
    <AuthGate>
      {/* Inside the auth gate, outside everything else: setup asks for a
          repository URL and an access token, so it is not public — and the
          surfaces behind it all read from a workspace that cannot exist until
          it is finished. */}
      <SetupGate>
        <AuthenticatedApp />
      </SetupGate>
    </AuthGate>
  );
}

/**
 * The package's entry point: hand it a registry and it is the whole app.
 *
 * Core contributions merge AHEAD of registry-contributed ones, so a downstream
 * build adds to the app rather than reordering what core already put there.
 */
export function CoreAppShell({ registry }: { registry: AppRegistry }) {
  // Core contributions merge ahead of registry-contributed ones: the core
  // apps (Knowledge + Skills & Tools) that the switcher and AppChrome read,
  // and core modules' own rows (see `withCoreModuleContributions`). The
  // review file-viewer panel is no longer registered here — see the note on
  // `chrome` above.
  const mergedRegistry = useMemo<AppRegistry>(() => {
    const apps = [...CORE_APPS, ...registry.apps];
    // A root claimed twice fails here, when the shell mounts.
    rootClaims(apps);
    // Read by whatever draws a link, like the spaces themselves.
    const { outsideSpaces } = registry;
    configureSpaceAddresses({ outside: outsideSpaces && ((path) => outsideSpaces.addressOf(path)) });
    return { ...withCoreModuleContributions(registry), apps };
  }, [registry]);
  // BrowserRouter wraps both auth and authenticated views so the address bar URL
  // (e.g. a pasted /knowledge/<Space>/<path> link) survives login:
  // FileRoute picks it up automatically once auth resolves.
  //
  // Registry `topLevelRoutes` (the enterprise /embed* and /onboarding
  // surfaces today) sit OUTSIDE `AppShell` and its auth gate — they own their
  // auth story themselves (see the comments on each route definition). They
  // are matched BEFORE the AppShell catch-all, so a registry can also shadow
  // a shell route (e.g. serve its own /tools) when it needs a different auth
  // wrapper.
  return (
    <AppRegistryContext.Provider value={mergedRegistry}>
      <BrowserRouter>
        {/* The app's own confirmation dialog, for every route: whatever asks
            before acting asks through `useConfirm()`, never `window.confirm`,
            which the browser can silence. Above the state hooks
            (`useWorkspaceState` asks before closing an unsaved tab). */}
        <ConfirmProvider>
          {/* Sits above every route (including /embed) — backend downtime during
              a redeploy affects them all equally. */}
          <MaintenanceOverlay />
          <Routes>
            {/* The embed surface, OUTSIDE `AppShell` and its auth gate — like
                the registry routes below, it owns its own auth story. `/embed`
                authenticates by the embed token in its query and by nothing
                else (there is no session inside a host's frame);
                `/embed/link` is the one page that DOES act under a session,
                which is why the server refuses to let any site frame it.
                Core's first, so a deployment adds to the app rather than
                having to re-register these. */}
            {CORE_TOP_LEVEL_ROUTES.map((r) => (
              <Route key={r.path} path={r.path} element={r.element} />
            ))}
            {registry.topLevelRoutes.map((r) => (
              <Route key={r.path} path={r.path} element={r.element} />
            ))}
            <Route path="*" element={<AppShell />} />
          </Routes>
        </ConfirmProvider>
      </BrowserRouter>
    </AppRegistryContext.Provider>
  );
}
