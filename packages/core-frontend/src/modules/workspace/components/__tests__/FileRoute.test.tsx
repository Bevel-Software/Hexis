import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';

// The server, for the two routes that say which file an id is, so a test can
// say a file HAS an id without a backend.
const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  authFetch: apiMock.authFetch,
}));
import type { WorkingTreeStatus } from '@bevel-software/platform-shared';
import { nodeRoutes } from '../../../../__tests__/node-ids';
import { AppRegistryContext, makeRegistry, type AppDef, type OutsideSpaces } from '../../../../core/registry';
import { FileRoute } from '../FileRoute';
import { FullScreenCover } from '../FullScreenView';
import { WorkspaceApiError } from '../../services/workspace.api';
import { GitContext, type GitContextValue } from '../../../git';
import {
  WorkspaceContext,
  type WorkspaceContextValue,
  type OpenTab,
  type HydrateResult,
} from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { AuthContext, type AuthContextValue } from '../../../auth';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';

/** A space that is the whole of another repository. */
const HANDBOOK = spaceFixture({
  id: 'sp-handbook',
  name: 'Team Handbook',
  source: 'hexis',
  repositoryKey: 'team-handbook',
  defaultBranch: '~team-handbook~main',
  folder: '',
});

/**
 * The address of a file of the KnowledgeBase space on `branch`. The space is
 * read on `main` here, so any other branch is a draft and rides in the query.
 * `file` is the path inside the space; none is the space with no file open.
 */
function at(branch: string, file = '', query = ''): string {
  const search = [branch === 'main' ? '' : `draft=${encodeURIComponent(branch)}`, query].filter(Boolean).join('&');
  return `/knowledge/KnowledgeBase${file ? `/${file}` : ''}${search ? `?${search}` : ''}`;
}

function makeStatus(branch = 'alice/draft'): WorkingTreeStatus {
  return { branch, hasUpstream: true, unmergedFromUpstream: false };
}

function makeGit(overrides: Partial<GitContextValue> = {}): GitContextValue {
  const status = overrides.status ?? makeStatus();
  return {
    status,
    branches: [],
    availability: 'ready',
    lastError: null,
    refreshStatus: async () => null,
    refreshBranches: async () => {},
    createBranch: async () => {},
    deleteBranch: async () => {},
    pull: async () => {},
    fetchForkBase: async () => null,
    fetchFileHistory: async () => [],
    fetchFileDiff: async () => '',
    fetchFileAtChange: async () => ({ baseline: null, current: null }),
    fetchFileComparison: async () => '',
    ...overrides,
  };
}

function makeTab(overrides: Partial<OpenTab> & { path: string }): OpenTab {
  const content = overrides.content ?? `content:${overrides.path}`;
  return {
    path: overrides.path,
    content,
    savedContent: overrides.savedContent ?? content,
    isDirty: overrides.isDirty ?? false,
    pendingFileContent: overrides.pendingFileContent ?? null,
  };
}

function makeWorkspace(overrides: Partial<WorkspaceContextValue> = {}): WorkspaceContextValue {
  const openTabs = overrides.openTabs ?? [];
  const activeTab = overrides.activeTab ?? null;
  const dirtyTabFilenames = overrides.dirtyTabFilenames
    ?? openTabs.filter((t) => t.isDirty).map((t) => {
      const i = t.path.lastIndexOf('/');
      return i >= 0 ? t.path.slice(i + 1) : t.path;
    });
  const hasUnsavedFileChanges = overrides.hasUnsavedFileChanges ?? dirtyTabFilenames.length > 0;
  return makeWorkspaceFixture({
    // Left unset on purpose: `renderAt` fills it from the git status branch,
    // because in production "the branch this workspace IS" and "the branch its
    // status reports" are one fact seen twice. A test that means them to
    // disagree — a branch switch caught in flight — names it explicitly.
    workspaceBranch: overrides.workspaceBranch ?? null,
    openTabs,
    activeTab,
    dirtyTabFilenames,
    openFilePath: overrides.openFilePath ?? activeTab?.path ?? null,
    openFileContent: overrides.openFileContent ?? activeTab?.content ?? null,
    openFileSavedContent: overrides.openFileSavedContent ?? activeTab?.savedContent ?? null,
    hasUnsavedFileChanges,
    pendingFileContent: overrides.pendingFileContent ?? activeTab?.pendingFileContent ?? null,
    ...overrides,
  });
}

/** One place owns the hydrateTabs result shape, so contract changes touch one line. */
function makeHydrateResult(overrides: Partial<HydrateResult> = {}): HydrateResult {
  return { surviving: [], dropped: [], denied: [], superseded: false, ...overrides };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <>
      <div aria-label="pathname">{location.pathname}</div>
      <div aria-label="location-state">{JSON.stringify(location.state)}</div>
      <div aria-label="search">{location.search}</div>
    </>
  );
}

/** The address on screen: the path and the query. */
const address = () => `${screen.getByLabelText('pathname').textContent}${screen.getByLabelText('search').textContent}`;

/** The browser's Back. */
function BackProbe() {
  const navigate = useNavigate();
  return <button type="button" aria-label="back" onClick={() => navigate(-1)} />;
}

/** Stands in for a file-tree click: navigates to a clean file URL. */
function TreeClickProbe() {
  const navigate = useNavigate();
  return (
    <button type="button" aria-label="tree-click-bar" onClick={() => navigate(at('main', 'Bar.md'))} />
  );
}

/** Two tree clicks on the SAME branch, for the URL→URL→URL sequences. */
function SameBranchClickProbe() {
  const navigate = useNavigate();
  return (
    <>
      <button
        type="button"
        aria-label="click-foo"
        onClick={() => navigate(at('alice/draft', 'Foo.md'))}
      />
      <button
        type="button"
        aria-label="click-baz"
        onClick={() => navigate(at('alice/draft', 'Baz.md'))}
      />
      <button
        type="button"
        aria-label="click-baz-full-screen"
        onClick={() => navigate(at('alice/draft', 'Baz.md', 'fullscreen=1'))}
      />
    </>
  );
}

function renderAt(
  url: string,
  opts: {
    git?: GitContextValue;
    workspace?: WorkspaceContextValue;
    /** Router state on the first entry, as a navigation would have left it. */
    state?: unknown;
    /** Apps in the registry: the ones whose `roots` claim top-level folders. */
    apps?: AppDef[];
    /** The page the history holds before `url`, for Back to return to. */
    from?: string;
    /** A distribution's pages of nodes in no space (`AppRegistry.outsideSpaces`). */
    outsideSpaces?: OutsideSpaces;
  } = {},
): {
  workspace: WorkspaceContextValue;
  git: GitContextValue;
  rerenderWorkspace: (next: WorkspaceContextValue) => void;
  rerenderGit: (next: GitContextValue) => void;
} {
  let git = opts.git ?? makeGit();
  /**
   * A workspace that hasn't said which branch it is, is on the branch its
   * status reports — the two only differ while a switch is in flight, and a
   * test that means that says so. Without this, every fixture would silently
   * describe a state the app cannot be in (a workspace on `main` whose status
   * reports `alice/draft`), which `FileRoute` now correctly refuses to read
   * from.
   */
  const onStatusBranch = (ws: WorkspaceContextValue): WorkspaceContextValue =>
    ws.workspaceBranch === null && ws.workspaceId !== null
      ? { ...ws, workspaceBranch: git.status?.branch ?? null }
      : ws;
  let workspace = onStatusBranch(opts.workspace ?? makeWorkspace());
  const auth: AuthContextValue = {
    user: null,
    token: null,
    isLoading: false,
    login: async () => {},
    logout: () => {},
  };

  const registry = makeRegistry({ apps: opts.apps ?? [], ...(opts.outsideSpaces ? { outsideSpaces: opts.outsideSpaces } : {}) });
  function Tree({ children }: { children: ReactNode }) {
    return (
      <AppRegistryContext.Provider value={registry}>
        <AuthContext.Provider value={auth}>
          <WorkspaceContext.Provider value={workspace}>
            <GitContext.Provider value={git}>
              {children}
            </GitContext.Provider>
          </WorkspaceContext.Provider>
        </AuthContext.Provider>
      </AppRegistryContext.Provider>
    );
  }

  const [pathname, search = ''] = url.split('?');
  const tree = () => (
    <MemoryRouter
      initialEntries={[
        ...(opts.from === undefined ? [] : [opts.from]),
        opts.state === undefined ? url : { pathname, search: search && `?${search}`, state: opts.state },
      ]}
    >
      <Tree>
        {/* The app under the cover, as the shell has it. */}
        <FullScreenCover>
          <Routes>
            <Route path="/knowledge/:space/*" element={<FileRoute />} />
            <Route path="/skills-and-tools/:space/*" element={<FileRoute />} />
            <Route path="/knowledge" element={<div>Knowledge home</div>} />
          </Routes>
        </FullScreenCover>
        <LocationProbe />
        <BackProbe />
        <TreeClickProbe />
        <SameBranchClickProbe />
      </Tree>
    </MemoryRouter>
  );
  const { rerender } = render(tree());

  return {
    workspace,
    git,
    rerenderWorkspace: (next) => {
      workspace = onStatusBranch(next);
      rerender(tree());
    },
    rerenderGit: (next) => {
      git = next;
      rerender(tree());
    },
  };
}

/** Let every pending microtask and effect settle, to assert something did NOT happen. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

/** Says which ids the server has, per branch. With none said, no file has an id. */
function serve(nodes: Record<string, Record<string, string>>) {
  const routes = nodeRoutes(nodes);
  apiMock.authFetch.mockImplementation(routes.authFetch);
  return routes;
}

beforeEach(() => {
  // The first spaces are read on `main` in this suite: `alice/draft` is a draft of the same repository.
  configureSpaces([...firstSpaces('main'), HANDBOOK]);
  serve({});
});

/**
 * A file that has an id is named by it: `/knowledge/<Space>/<id>`. Opened by
 * its path, the address is swapped for that one once the id is known. Each
 * test names a file of its own, since the app remembers an id for a while.
 */
describe('FileRoute: the id address', () => {
  function openOn(path: string, branch = 'main'): { workspace: WorkspaceContextValue; git: GitContextValue } {
    const tab = makeTab({ path });
    const workspace = makeWorkspace({
      openTabs: [tab],
      activeTab: tab,
      hydrateTabs: vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult({ surviving: [path] })),
    });
    return { workspace, git: makeGit({ status: makeStatus(branch) }) };
  }

  it('replaces the path with the id once the file is the open tab', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/Swap.md';
    serve({ main: { 'swap-one': path } });
    renderAt('/knowledge/KnowledgeBase/Team/Swap.md', { ...openOn(path), from: '/knowledge' });
    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/swap-one'));
    // A replace: Back leaves the file, it does not return to its path address.
    fireEvent.click(screen.getByLabelText('back'));
    expect(await screen.findByText('Knowledge home')).toBeInTheDocument();
  });

  it('keeps the query, the draft with it, and the fragment across the swap', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/SwapDraft.md';
    serve({ 'alice/draft': { 'swap-draft': path } });
    renderAt('/knowledge/KnowledgeBase/Team/SwapDraft.md?draft=alice%2Fdraft&fullscreen=1', openOn(path, 'alice/draft'));
    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/swap-draft?draft=alice%2Fdraft&fullscreen=1'));
  });

  it('keeps the entry\'s router state across the swap, so a request not yet acted on survives it', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/SwapState.md';
    serve({ main: { 'swap-state': path } });
    renderAt('/knowledge/KnowledgeBase/Team/SwapState.md', { ...openOn(path), state: { rawFile: true } });
    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/swap-state'));
    expect(screen.getByLabelText('location-state')).toHaveTextContent('{"rawFile":true}');
  });

  it('swaps under Skills & Tools too, where the id address is still an address of that app', async () => {
    const path = 'knowledge-base/Plugins/GTM/notes.md';
    serve({ main: { 'gtm-notes': path } });
    renderAt('/skills-and-tools/Plugins/GTM/notes.md', openOn(path));
    await waitFor(() => expect(address()).toBe('/skills-and-tools/Plugins/gtm-notes'));
  });

  it('opens the file an id address names, by its workspace path', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/ById.md';
    serve({ main: { 'by-id': path } });
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    renderAt('/knowledge/KnowledgeBase/by-id', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ addTab }),
    });
    // Named by its id while the server is asked which file that is.
    expect(screen.getByText(/Opening by-id/)).toBeInTheDocument();
    await waitFor(() => expect(addTab).toHaveBeenCalledWith(path));
    // The id is never read as the path it also spells.
    expect(addTab).not.toHaveBeenCalledWith('knowledge-base/KnowledgeBase/by-id');
    expect(address()).toBe('/knowledge/KnowledgeBase/by-id');
  });

  it('does not flash a loading screen over the open file when its path becomes its id', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/NoFlash.md';
    serve({ main: { 'no-flash': path } });
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    const on = openOn(path);
    renderAt('/knowledge/KnowledgeBase/Team/NoFlash.md', { ...on, workspace: { ...on.workspace, addTab } });
    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/no-flash'));
    await settle();
    expect(screen.queryByText(/Opening/)).not.toBeInTheDocument();
    expect(screen.getByText(`content:${path}`)).toBeInTheDocument();
  });

  it('puts an id written under the wrong space on the space the file is in, replacing the entry', async () => {
    const path = 'knowledge-base/Plugins/GTM/terms.md';
    serve({ main: { 'gtm-terms': path } });
    renderAt('/knowledge/KnowledgeBase/gtm-terms?fullscreen=1', {
      git: makeGit({ status: makeStatus('main') }),
      from: '/knowledge',
    });
    await waitFor(() => expect(address()).toBe('/skills-and-tools/Plugins/gtm-terms?fullscreen=1'));
    fireEvent.click(screen.getByLabelText('back'));
    expect(await screen.findByText('Knowledge home')).toBeInTheDocument();
  });

  it('finds an id kept in another repository and goes to its space there', async () => {
    serve({ '~team-handbook~main': { 'hb-welcome': 'knowledge-base/welcome.md' } });
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    renderAt('/knowledge/KnowledgeBase/hb-welcome', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ hydrateTabs }),
    });
    await waitFor(() => expect(address()).toBe('/knowledge/Team%20Handbook/hb-welcome'));
  });

  it('reads an id nobody has as the path it spells, and says the file is not there', async () => {
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => {
      throw new WorkspaceApiError(404);
    });
    renderAt('/knowledge/KnowledgeBase/no-such-id', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ addTab }),
    });
    await waitFor(() => expect(addTab).toHaveBeenCalledWith('knowledge-base/KnowledgeBase/no-such-id'));
    expect(await screen.findByText(/not found/i)).toBeInTheDocument();
    expect(address()).toBe('/knowledge/KnowledgeBase/no-such-id');
  });

  it('keeps the path address of a file with no id', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/Plain.md';
    const { asked } = serve({});
    renderAt('/knowledge/KnowledgeBase/Team/Plain.md', openOn(path));
    await waitFor(() => expect(asked).toEqual([`main resolve-path ${path}`]));
    await settle();
    expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plain.md');
  });
});

/**
 * A file under a root an app claims opens in that app by its PATH address, so
 * the route never trades it for the id address, and an id address that names
 * one is traded for the path address instead.
 */
describe('FileRoute: a file under a claimed root', () => {
  const apps: AppDef[] = [{ id: 'agents', label: 'Agents', path: '/agents', element: <div />, roots: ['Data'] }];
  // The claimed root is a space, so its files have an address.
  beforeEach(() => {
    configureSpaces([...firstSpaces('main'), spaceFixture({ id: 'sp-data', name: 'Data', defaultBranch: 'main' })]);
  });
  function openOn(path: string): { workspace: WorkspaceContextValue; git: GitContextValue } {
    const tab = makeTab({ path });
    const workspace = makeWorkspace({
      openTabs: [tab],
      activeTab: tab,
      hydrateTabs: vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult({ surviving: [path] })),
    });
    return { workspace, git: makeGit({ status: makeStatus('main') }) };
  }

  it('keeps the path address of a file that has an id', async () => {
    const path = 'knowledge-base/Data/Tickets/T-1.md';
    serve({ main: { 't-1': path } });
    renderAt('/knowledge/Data/Tickets/T-1.md', { ...openOn(path), apps });
    await settle();
    expect(address()).toBe('/knowledge/Data/Tickets/T-1.md');
  });

  it('replaces an id address that names it with its path address, keeping the query', async () => {
    const path = 'knowledge-base/Data/Tickets/T-2.md';
    serve({ main: { 't-2': path } });
    renderAt('/knowledge/Data/t-2?fullscreen=1', { ...openOn(path), apps });
    await waitFor(() => expect(address()).toBe('/knowledge/Data/Tickets/T-2.md?fullscreen=1'));
  });
});

/**
 * The address names a space and a path inside it. The route reads from them
 * the branch to stand on and the workspace path to open.
 */
describe('FileRoute: what an address opens', () => {
  it('opens the file of the space, by its workspace path, on the space\'s default branch', async () => {
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Team/Plan.md'] }),
    );
    const setPersistenceBranch = vi.fn();
    renderAt('/knowledge/KnowledgeBase/Team/Plan.md', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ hydrateTabs, setPersistenceBranch }),
    });

    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    expect(hydrateTabs.mock.calls[0]![1]).toBe('knowledge-base/KnowledgeBase/Team/Plan.md');
    expect(setPersistenceBranch).toHaveBeenCalledWith('main');
  });

  it('opens a file of a space kept in another repository on that repository\'s branch', async () => {
    const setPersistenceBranch = vi.fn();
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    // The workspace is still on the first repository: the address is what moves it.
    const { rerenderWorkspace, rerenderGit } = renderAt('/knowledge/Team%20Handbook/access.md', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ setPersistenceBranch, hydrateTabs }),
    });

    await waitFor(() => expect(setPersistenceBranch).toHaveBeenCalledWith('~team-handbook~main'));
    expect(hydrateTabs).not.toHaveBeenCalled();

    rerenderGit(makeGit({ status: makeStatus('~team-handbook~main') }));
    rerenderWorkspace(makeWorkspace({ setPersistenceBranch, hydrateTabs, workspaceBranch: '~team-handbook~main' }));
    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    // The space is its whole repository: the path is the file's, below the folder that holds the repository.
    expect(hydrateTabs.mock.calls[0]![1]).toBe('knowledge-base/access.md');
  });

  it('stands on the draft the address names, in the space\'s own repository', async () => {
    const setPersistenceBranch = vi.fn();
    renderAt('/knowledge/Team%20Handbook/access.md?draft=alice%2Fdraft', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ setPersistenceBranch }),
    });
    await waitFor(() => expect(setPersistenceBranch).toHaveBeenCalledWith('~team-handbook~alice/draft'));
  });

  it('finds the space whatever the case its name is written in', async () => {
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    renderAt('/knowledge/knowledgebase/Foo.md', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ hydrateTabs }),
    });
    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    expect(hydrateTabs.mock.calls[0]![1]).toBe('knowledge-base/KnowledgeBase/Foo.md');
  });

  it('leaves for the home page when the address names no space this person can open', async () => {
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    const setPersistenceBranch = vi.fn();
    renderAt('/knowledge/Gone/Foo.md?draft=alice%2Fdraft', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ hydrateTabs, setPersistenceBranch }),
    });

    expect(await screen.findByText('Knowledge home')).toBeInTheDocument();
    expect(screen.getByLabelText('pathname').textContent).toBe('/knowledge');
    expect(screen.getByLabelText('search').textContent).toBe('');
    expect(hydrateTabs).not.toHaveBeenCalled();
    expect(setPersistenceBranch).not.toHaveBeenCalled();
  });

  it('keeps the address of a file with no id as it is once the file is open, query and all', async () => {
    const path = 'knowledge-base/KnowledgeBase/Team/Plan.md';
    const tab = makeTab({ path });
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult({ surviving: [path] }));
    renderAt('/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1', {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs }),
    });

    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    await settle();
    expect(screen.getByLabelText('pathname').textContent).toBe('/knowledge/KnowledgeBase/Team/Plan.md');
    expect(screen.getByLabelText('search').textContent).toBe('?fullscreen=1');
  });
});

describe('FileRoute', () => {
  it('hydrates tabs with the URL path when branch matches', async () => {
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const setPersistenceBranch = vi.fn();
    const workspace = makeWorkspace({ hydrateTabs, setPersistenceBranch });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(hydrateTabs).toHaveBeenCalled();
      const [paths, activePath] = hydrateTabs.mock.calls[0];
      expect(paths).toContain('knowledge-base/KnowledgeBase/Foo.md');
      expect(activePath).toBe('knowledge-base/KnowledgeBase/Foo.md');
    });
    expect(setPersistenceBranch).toHaveBeenCalledWith('alice/draft');
  });

  /**
   * A branch name may legitimately contain a percent sign. The query is
   * decoded once on the way in: decoding again would read `my%20branch` as
   * `my branch` and bootstrap the workspace under a branch nobody has.
   */
  it('takes the draft as the address says it, decoded once, percent sign and all', async () => {
    const setPersistenceBranch = vi.fn();
    const workspace = makeWorkspace({
      hydrateTabs: vi.fn<WorkspaceContextValue['hydrateTabs']>(async () =>
        makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
      ),
      setPersistenceBranch,
    });
    const git = makeGit({ status: makeStatus('my%20branch') });

    renderAt('/knowledge/KnowledgeBase/Foo.md?draft=my%2520branch', { git, workspace });

    await waitFor(() => expect(setPersistenceBranch).toHaveBeenCalledWith('my%20branch'));
  });

  it('redirects to the new branch via setPersistenceBranch when URL points elsewhere (no git checkout)', async () => {
    // Under the per-branch workspace model, "switching branches" in
    // FileRoute is just calling setPersistenceBranch — useWorkspaceState
    // then bootstraps the destination workspace from its own per-branch
    // clone. There is NO git.switchBranch / git checkout step on the
    // source workspace's clone.
    const setPersistenceBranch = vi.fn();
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const workspace = makeWorkspace({ hydrateTabs, setPersistenceBranch });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('target-company-state', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(setPersistenceBranch).toHaveBeenCalledWith('target-company-state');
    });
  });

  // Working-tree dirty state no longer gates branch switching — lock release
  // auto-commits and pushes, so the only "dirty" signal that can survive a
  // switch is in-memory tab content. The next test covers that.

  it('blocks the switch when ANY tab is dirty (renderer typed-but-unsaved edits)', () => {
    // The only thing FileRoute does on a non-dirty branch change is call
    // setPersistenceBranch. With a dirty tab it must NOT call it — the
    // "Save your changes" gate is the whole point.
    const setPersistenceBranch = vi.fn();
    const git = makeGit({ status: makeStatus('alice/draft') });
    const dirtyTab = makeTab({ path: 'knowledge-base/KnowledgeBase/InProgress.md', isDirty: true });
    const cleanTab = makeTab({ path: 'knowledge-base/KnowledgeBase/Other.md' });
    const workspace = makeWorkspace({
      openTabs: [cleanTab, dirtyTab],
      activeTab: cleanTab,
      hasUnsavedFileChanges: true,
      dirtyTabFilenames: ['InProgress.md'],
      setPersistenceBranch,
    });

    renderAt(at('target-company-state', 'Foo.md'), { git, workspace });

    expect(
      screen.getByText(/Save your changes before opening this link/i),
    ).toBeInTheDocument();
    // The dirty banner now lists every dirty filename, not just the active one.
    expect(screen.getByText('InProgress.md')).toBeInTheDocument();
    expect(setPersistenceBranch).not.toHaveBeenCalled();
  });

  it('renders file-not-found when the URL deeplinks a path that 404s during hydrate', async () => {
    const hydrateTabs = vi.fn(async () => makeHydrateResult({ dropped: ['knowledge-base/KnowledgeBase/Missing.md'] }));
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Missing.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.getByText(/File not found/i)).toBeInTheDocument();
    });
  });

  it('renders the access-denied view when the URL deeplinks a path that 403s during hydrate', async () => {
    // The denied tab itself auto-closes (hydrateTabs drops it); the route
    // explains why nothing opened.
    const hydrateTabs = vi.fn(async () => makeHydrateResult({ denied: ['knowledge-base/KnowledgeBase/Restricted.md'] }));
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Restricted.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.getByText(/You don't have access to this file/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/File not found/i)).not.toBeInTheDocument();
  });

  it('renders the branch-gone screen when hydrate answers 410 — the branch was deleted on the host', async () => {
    const hydrateTabs = vi.fn(async () => {
      throw new WorkspaceApiError(410);
    });
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.getByText(/This branch no longer exists/i)).toBeInTheDocument();
    });
    expect(screen.getByText('alice/draft')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Go to/ })).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load this file/i)).not.toBeInTheDocument();
  });
  it('renders the branch-gone screen when the BOOTSTRAP of the URL branch answered 410', async () => {
    // No workspace ever came up for this branch: GET /workspace said the
    // branch is gone. The state surfaces that; the route must not sit waiting.
    const workspace = makeWorkspace({ bootstrapError: { branch: 'alice/draft', status: 410, message: 'Gone' } });
    const git = makeGit({ status: makeStatus('main') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.getByText(/This branch no longer exists/i)).toBeInTheDocument();
    });
  });

  it('renders the branch-not-found screen when the BOOTSTRAP of the URL branch answered 404', async () => {
    // A name nobody ever pushed. Nothing was deleted, so the branch-gone
    // screen would tell the reader something untrue — this is the
    // file-missing story, told about a branch.
    const workspace = makeWorkspace({
      bootstrapError: {
        branch: 'alice/draft',
        status: 404,
        message: 'There is no branch named alice/draft.',
      },
    });
    const git = makeGit({ status: makeStatus('main') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.getByText(/Branch not found/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/There is no branch named/i)).toBeInTheDocument();
    expect(screen.getByText('alice/draft')).toBeInTheDocument();
    // Not the deleted-branch screen, and not the generic bootstrap failure.
    expect(screen.queryByText(/This branch no longer exists/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Couldn't open/i)).not.toBeInTheDocument();
  });

  it('a stale bootstrap failure from another branch does not paint over this one', async () => {
    const workspace = makeWorkspace({ bootstrapError: { branch: 'someone/else', status: 410, message: 'Gone' } });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.queryByText(/This branch no longer exists/i)).not.toBeInTheDocument();
    });
  });
  it('renders file-load-failed when hydrate throws a non-404 error', async () => {
    const hydrateTabs = vi.fn(async () => {
      throw new WorkspaceApiError(500);
    });
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => {
      expect(screen.getByText(/Couldn't load this file/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/File not found/i)).not.toBeInTheDocument();
  });

  it('Retry on a failed load re-fetches via addTab and clears the error on success', async () => {
    const hydrateTabs = vi.fn(async () => {
      throw new WorkspaceApiError(500);
    });
    // addTab resolves: the second attempt (the retry) succeeds, so the error
    // view must give way to the FileViewer.
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    const workspace = makeWorkspace({ hydrateTabs, addTab });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    const retry = await screen.findByRole('button', { name: /retry/i });
    expect(addTab).not.toHaveBeenCalled();

    fireEvent.click(retry);

    await waitFor(() => {
      expect(addTab).toHaveBeenCalledWith('knowledge-base/KnowledgeBase/Foo.md');
      // Error cleared → the "Couldn't load this file" panel is gone.
      expect(screen.queryByText(/Couldn't load this file/i)).not.toBeInTheDocument();
    });
  });

  it('Retry that fails with a 403 switches to the access-denied view (no tab opened)', async () => {
    const hydrateTabs = vi.fn(async () => {
      throw new WorkspaceApiError(500);
    });
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => {
      throw new WorkspaceApiError(403);
    });
    const workspace = makeWorkspace({ hydrateTabs, addTab });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    const retry = await screen.findByRole('button', { name: /retry/i });
    fireEvent.click(retry);

    await waitFor(() => {
      expect(addTab).toHaveBeenCalledWith('knowledge-base/KnowledgeBase/Foo.md');
      // A 403 gets its own view, distinct from the generic load failure —
      // and the retry button remains for a just-granted-access recovery.
      expect(screen.getByText(/You don't have access to this file/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Couldn't load this file/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeEnabled();
  });

  it('hydrates with no active path when the URL has no path segment', async () => {
    // Empty localStorage → readPersistedTabs returns { paths: [], activePath: null },
    // and FileRoute computes `activePath = pathFromUrl || persisted.activePath`.
    // With pathFromUrl empty too, hydrateTabs is invoked with null.
    localStorage.clear();
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult(),
    );
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft'), { git, workspace });

    await waitFor(() => {
      expect(hydrateTabs).toHaveBeenCalled();
      const [, activePath] = hydrateTabs.mock.calls[0];
      expect(activePath).toBeNull();
    });
  });
});

/**
 * The page is never silently blank. Every reason a file can fail to appear —
 * a bootstrap that failed, a git status that won't answer, a read still in
 * flight — has a screen that says so, and the ones that can recover have a
 * Retry. The generic "Open a page to start reading." belongs to a URL that
 * names no file, and to nothing else.
 */
describe('FileRoute: nothing waits silently', () => {
  it('shows a bootstrap failure of ANY status, names the branch and the failure, and recovers on Retry', async () => {
    const retryBootstrap = vi.fn();
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const git = makeGit({ status: makeStatus('alice/draft') });
    const { rerenderWorkspace } = renderAt(at('alice/draft', 'Foo.md'), {
      git,
      workspace: makeWorkspace({
        bootstrapError: { branch: 'alice/draft', status: 500, message: 'HTTP 500' },
        retryBootstrap,
        hydrateTabs,
      }),
    });

    expect(await screen.findByText(/Couldn't open alice\/draft/)).toBeInTheDocument();
    // Names what failed, not just that something did.
    expect(screen.getByText(/failed with HTTP 500/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(retryBootstrap).toHaveBeenCalledTimes(1);

    // The retried bootstrap succeeds: the failure screen gives way to the file.
    const tab = makeTab({ path: 'knowledge-base/KnowledgeBase/Foo.md' });
    rerenderWorkspace(makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs }));
    await waitFor(() => expect(screen.queryByText(/Couldn't open/)).not.toBeInTheDocument());
  });

  it('shows a failed FIRST bootstrap even though it is reported under the default branch', async () => {
    // Nothing has asked for a branch yet, so the failure carries the default
    // branch's name while the URL names another. There is still no workspace,
    // so nothing can open until a bootstrap succeeds — say so.
    const git = makeGit({ status: null, availability: 'loading' });
    renderAt(at('alice/draft', 'Foo.md'), {
      git,
      workspace: makeWorkspace({
        workspaceId: null,
        bootstrapError: { branch: 'main', status: 0, message: 'Failed to fetch' },
      }),
    });

    expect(await screen.findByText(/Couldn't open main/)).toBeInTheDocument();
    expect(screen.getByText(/the request never completed/)).toBeInTheDocument();
    expect(screen.getByText('Failed to fetch')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('shows a failing git status refresh with a Retry rather than waiting on the next poll', async () => {
    // The refresh failed, so the last branch we know of is the one we were on
    // before, not the one the URL names. Reading now would read the wrong
    // branch's file; waiting silently is what produced the blank page.
    const refreshStatus = vi.fn(async () => null);
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    const git = makeGit({
      status: makeStatus('alice/draft'),
      availability: 'error',
      lastError: 'branch-status: 503',
      refreshStatus,
    });

    const { rerenderGit, rerenderWorkspace } = renderAt(at('main', 'Foo.md'), {
      git,
      workspace: makeWorkspace({ hydrateTabs, workspaceBranch: 'alice/draft' }),
    });

    expect(
      await screen.findByText(/Couldn't check which branch this workspace is on/i),
    ).toBeInTheDocument();
    expect(screen.getByText('branch-status: 503')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(refreshStatus).toHaveBeenCalledTimes(1));
    // Still no read against a workspace whose branch is unconfirmed.
    expect(hydrateTabs).not.toHaveBeenCalled();

    // The retry succeeds: the status answers `main`, the workspace bootstraps
    // onto it, and the route does what it was holding off on — it reads. A
    // dead button or an error screen that never clears would stop right here,
    // which is what the assertions above alone could not tell apart.
    rerenderWorkspace(makeWorkspace({ hydrateTabs, workspaceBranch: 'main' }));
    rerenderGit(makeGit({ status: makeStatus('main'), availability: 'ready' }));
    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    expect(
      screen.queryByText(/Couldn't check which branch this workspace is on/i),
    ).not.toBeInTheDocument();
  });

  it('a failed status refresh on the branch we are ALREADY on is not an error screen', async () => {
    // Same availability, but the last known branch is the URL's branch: the
    // route knows which workspace it has and can read from it. A stale poll is
    // no reason to take the file off the screen.
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const git = makeGit({
      status: makeStatus('alice/draft'),
      availability: 'error',
      lastError: 'branch-status: 503',
    });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace: makeWorkspace({ hydrateTabs }) });

    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    expect(
      screen.queryByText(/Couldn't check which branch this workspace is on/i),
    ).not.toBeInTheDocument();
  });

  it('names the file it is opening while the read is in flight, instead of the generic empty state', async () => {
    // The reported symptom: the URL names a file, the page says "Open a page
    // to start reading." and shows no tab strip, for as long as the read takes.
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      () => new Promise(() => {}),
    );
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace: makeWorkspace({ hydrateTabs }) });

    expect(await screen.findByText(/Opening Foo\.md/)).toBeInTheDocument();
    expect(screen.getByText('knowledge-base/KnowledgeBase/Foo.md')).toBeInTheDocument();
    expect(screen.queryByText(/Open a page to start reading/i)).not.toBeInTheDocument();
  });

  it('names the file while the workspace itself is still bootstrapping', async () => {
    const git = makeGit({ status: null, availability: 'loading' });

    renderAt(at('alice/draft', 'Foo.md'), {
      git,
      workspace: makeWorkspace({ workspaceId: null }),
    });

    expect(await screen.findByText(/Opening Foo\.md/)).toBeInTheDocument();
    expect(screen.queryByText(/Open a page to start reading/i)).not.toBeInTheDocument();
  });

  it('names the file it is opening even while the PREVIOUS file is still on screen', async () => {
    // Blankness is not the question. Clicking from one open file to another
    // leaves the old tab's content rendered for the whole read, so a
    // blank-only test called that "ready" and the page sat on the wrong file
    // with nothing to say a new one was coming.
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(() => new Promise(() => {}));
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const foo = makeTab({ path: 'knowledge-base/KnowledgeBase/Foo.md' });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), {
      git,
      workspace: makeWorkspace({ openTabs: [foo], activeTab: foo, hydrateTabs, addTab }),
    });
    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    expect(screen.queryByText(/Opening/)).not.toBeInTheDocument();

    // A click on another file on the same branch: its read never lands.
    fireEvent.click(screen.getByLabelText('click-baz'));
    expect(await screen.findByText(/Opening Baz\.md/)).toBeInTheDocument();
    expect(screen.getByText('knowledge-base/KnowledgeBase/Baz.md')).toBeInTheDocument();
  });

  it('never reads from a workspace on another branch even when a RETAINED status says it matches', async () => {
    // `useGitState` keeps the previous branch when a refresh fails, so after
    // switching away and back the status can name the URL's branch while
    // `workspaceId` still serves the branch we switched to. The status alone
    // reads as a match; the workspace itself says otherwise, and it is the one
    // the read would go to.
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    const setPersistenceBranch = vi.fn();

    renderAt(at('main', 'Foo.md'), {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({
        hydrateTabs,
        addTab,
        setPersistenceBranch,
        workspaceBranch: 'alice/draft',
      }),
    });

    await settle();
    expect(hydrateTabs).not.toHaveBeenCalled();
    expect(addTab).not.toHaveBeenCalled();
    // It re-bootstraps onto the URL's branch instead, and says what it is doing.
    expect(setPersistenceBranch).toHaveBeenCalledWith('main');
    expect(screen.getByText(/Opening Foo\.md/)).toBeInTheDocument();
  });

  it('keeps the generic empty state for a URL that names no file', async () => {
    localStorage.clear();
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft'), { git, workspace: makeWorkspace({ hydrateTabs }) });

    expect(await screen.findByText(/Open a page to start reading/i)).toBeInTheDocument();
    expect(screen.queryByText(/Opening/)).not.toBeInTheDocument();
  });

  it('reads nothing until the git status for the URL branch is known', async () => {
    // `gitStatusBranch=null` on every fresh browser session. The route used to
    // fall straight through and read the URL's path out of whatever workspace
    // the first bootstrap returned — a 404 for a file that exists, dropped.
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    // The workspace knows its own branch the moment it exists (it is decoded
    // off the workspace id); it is the STATUS that hasn't answered yet, and
    // the status is what says the clone on disk is really on that branch.
    const workspace = makeWorkspace({ hydrateTabs, addTab, workspaceBranch: 'alice/draft' });
    const { rerenderGit } = renderAt(at('alice/draft', 'Foo.md'), {
      git: makeGit({ status: null, availability: 'loading' }),
      workspace,
    });

    await settle();
    expect(hydrateTabs).not.toHaveBeenCalled();
    expect(addTab).not.toHaveBeenCalled();
    expect(screen.getByText(/Opening Foo\.md/)).toBeInTheDocument();

    // Status answers with the URL's branch — now the read may run.
    rerenderGit(makeGit({ status: makeStatus('alice/draft') }));
    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
  });

  it('never reads the URL path out of a workspace serving another branch', async () => {
    // Status says the workspace is on `alice/draft`; the URL is on `main`. The
    // only correct move is to re-bootstrap, never to read `main`'s path here.
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    const setPersistenceBranch = vi.fn();

    renderAt(at('main', 'Foo.md'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({ hydrateTabs, addTab, setPersistenceBranch }),
    });

    await waitFor(() => expect(setPersistenceBranch).toHaveBeenCalledWith('main'));
    await settle();
    expect(hydrateTabs).not.toHaveBeenCalled();
    expect(addTab).not.toHaveBeenCalled();
    // And it says what it is doing rather than showing the empty state.
    expect(screen.getByText(/Opening Foo\.md/)).toBeInTheDocument();
  });

  it('re-asserts the URL file through addTab even when it is ALREADY the open tab', async () => {
    // `addTab` on an open tab costs no read, and it is the only way to mark
    // this open as the latest — without it an older in-flight read still
    // counted as latest and activated its own file when it landed, leaving the
    // URL naming one file and the screen showing another.
    const tab = makeTab({ path: 'knowledge-base/KnowledgeBase/Foo.md' });
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    const workspace = makeWorkspace({
      openTabs: [tab],
      activeTab: tab,
      addTab,
      // Pretend hydration already ran for this (workspace, branch).
      hydrateTabs: vi.fn<WorkspaceContextValue['hydrateTabs']>(
        async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
      ),
    });

    renderAt(at('alice/draft', 'Foo.md'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace,
    });

    await waitFor(() => expect(workspace.hydrateTabs).toHaveBeenCalled());

    // Click another file, then click straight back onto the one already open.
    fireEvent.click(screen.getByLabelText('click-baz'));
    await waitFor(() => expect(addTab).toHaveBeenCalledWith('knowledge-base/KnowledgeBase/Baz.md'));
    fireEvent.click(screen.getByLabelText('click-foo'));

    await waitFor(() => expect(addTab).toHaveBeenCalledWith('knowledge-base/KnowledgeBase/Foo.md'));
    // The LAST thing the route asked for is the file the URL names.
    expect(addTab.mock.calls.at(-1)?.[0]).toBe('knowledge-base/KnowledgeBase/Foo.md');
  });

  it('shows a 404 from a hydration whose branch matches the URL, rather than dropping it', async () => {
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ dropped: ['knowledge-base/KnowledgeBase/Gone.md'] }),
    );
    renderAt(at('alice/draft', 'Gone.md'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({ hydrateTabs }),
    });

    expect(await screen.findByText(/File not found/i)).toBeInTheDocument();
    expect(screen.queryByText(/Opening Gone\.md/)).not.toBeInTheDocument();
  });
});

/**
 * A link that opens a file filling the window (`?fullscreen=1`) is sent to
 * people who read that one page and nothing else of the app. The wait used to
 * show them the app first: its toolbar, its file tree, and this route naming
 * the file and its branch. The wait now fills the window too.
 */
describe('FileRoute: the wait on a full-screen link', () => {
  const never = () => vi.fn<WorkspaceContextValue['hydrateTabs']>(() => new Promise(() => {}));
  const cover = () => document.querySelector<HTMLElement>('[data-full-screen-loading]');

  it('covers the window with one word while the file is read, and names neither the file nor its branch', async () => {
    renderAt(at('alice/draft', 'Dashboards/Roadmap.html', 'fullscreen=1'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({ hydrateTabs: never() }),
    });

    expect(await screen.findByRole('dialog', { name: 'Loading, full screen' })).toBe(cover());
    expect(cover()).toHaveTextContent(/^Loading…$/);
    // The view's own surface. What lies under it, and out of reach, only a
    // browser can say: `browser/full-screen-link.browser.ts`.
    expect(cover()).toHaveClass('fixed', 'inset-0', 'bg-canvas');
  });

  it('covers the window from the first paint, before there is a workspace or a branch', () => {
    renderAt(at('main', 'Dashboards/Roadmap.html', 'fullscreen=1'), {
      git: makeGit({ status: null, availability: 'loading' }),
      workspace: makeWorkspace({ workspaceId: null }),
    });

    // Synchronously: no frame of the app before the cover.
    expect(cover()).toHaveTextContent(/^Loading…$/);
    expect(cover()).toHaveAttribute('open');
    expect(within(cover()!).getByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();
  });

  it('covers the window while an id is still being matched to its file', async () => {
    // The server never says which file the id is.
    apiMock.authFetch.mockImplementation(() => new Promise(() => {}));
    renderAt(at('main', 'roadmap-page', 'fullscreen=1'), {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ hydrateTabs: never() }),
    });

    await waitFor(() => expect(cover()).toHaveTextContent(/^Loading…$/));
  });

  // The tabs of the last visit are restored while the id is asked: the file
  // that was open then is not the one the link names.
  it.each([
    ['is not shown in place of the page a full-screen link names', 'fullscreen=1', true],
    ['stays on screen on any other link', '', false],
  ])('a file that was open before %s', async (_what, query, covered) => {
    apiMock.authFetch.mockImplementation(() => new Promise(() => {}));
    const tab = makeTab({ path: 'knowledge-base/KnowledgeBase/Before.md' });
    renderAt(at('main', `page-to-come${covered ? '-full' : ''}`, query), {
      git: makeGit({ status: makeStatus('main') }),
      workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs: never() }),
    });
    await settle();
    expect(cover() !== null).toBe(covered);
    expect(document.querySelector('[data-full-screen]')).toBeNull();
    expect(screen.queryByText(/Opening/) !== null).toBe(covered);
  });

  it('gives way to what went wrong: a file that is not there is said in the app, not hidden', async () => {
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ dropped: ['knowledge-base/KnowledgeBase/Gone.html'] }),
    );
    renderAt(at('alice/draft', 'Gone.html', 'fullscreen=1'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({ hydrateTabs }),
    });

    expect(await screen.findByText(/File not found/i)).toBeInTheDocument();
    expect(document.querySelector('[data-full-screen-loading]')).toBeNull();
  });

  // What went wrong stands until the next address is read, in the app.
  it.each([
    ['a full-screen link covers it at once', 'click-baz-full-screen', true],
    ['any other link leaves it as it was', 'click-baz', false],
  ])('after a file that is not there, %s', async (_what, link, covered) => {
    renderAt(at('alice/draft', 'Gone.html'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({
        hydrateTabs: async () => makeHydrateResult({ dropped: ['knowledge-base/KnowledgeBase/Gone.html'] }),
        addTab: vi.fn<WorkspaceContextValue['addTab']>(() => new Promise(() => {})),
      }),
    });
    await screen.findByText(/File not found/i);

    fireEvent.click(screen.getByLabelText(link));
    expect(cover() !== null).toBe(covered);
    expect(screen.queryByText(/File not found/i) === null).toBe(covered);
    if (!covered) return;

    // Leaving does not bring it back: it is not what this address waits on.
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    await waitFor(() => expect(cover()).toBeNull());
    expect(screen.getByText(/Opening Baz\.md/)).toBeInTheDocument();
  });

  // The cover hides the toolbar, so a read that never answers needs a way out of its own.
  it.each([
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['its Exit button', () => fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))],
    ['the browser closing it', () => fireEvent(cover()!, new Event('cancel', { cancelable: true }))],
  ])('has the way out the view has: %s leaves the cover, and the wait goes on in the app', async (_how, leave) => {
    renderAt(at('alice/draft', 'Dashboards/Roadmap.html', 'fullscreen=1'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({ hydrateTabs: never() }),
    });
    await waitFor(() => expect(cover()).not.toBeNull());

    leave();

    await waitFor(() => expect(cover()).toBeNull());
    expect(screen.getByText(/Opening Roadmap\.html/)).toBeInTheDocument();
  });

  // The way out of a link by id: the id is answered after the person left.
  it.each([
    ['in its own space', '/knowledge/KnowledgeBase/left-here?fullscreen=1', 'left-here', 'knowledge-base/KnowledgeBase/Left.md', '/knowledge/KnowledgeBase/left-here'],
    ['in another space', '/knowledge/KnowledgeBase/left-there?fullscreen=1', 'left-there', 'knowledge-base/Plugins/Left.md', '/skills-and-tools/Plugins/left-there'],
  ])('stays left when the id of the link is then found %s', async (_where, link, id, path, end) => {
    const { authFetch } = nodeRoutes({ main: { [id]: path } });
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    apiMock.authFetch.mockImplementation(async (...args: Parameters<typeof authFetch>) => {
      await asked;
      return authFetch(...args);
    });
    renderAt(link, { git: makeGit({ status: makeStatus('main') }), workspace: makeWorkspace({ hydrateTabs: never() }) });
    await waitFor(() => expect(cover()).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    await waitFor(() => expect(cover()).toBeNull());
    answer();
    await settle();

    expect(address()).toBe(end);
    expect(cover()).toBeNull();
  });

  it('leaves the wait on any other link as it was: in the pane, naming the file', async () => {
    renderAt(at('alice/draft', 'Dashboards/Roadmap.html'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({ hydrateTabs: never() }),
    });

    expect(await screen.findByText(/Opening Roadmap\.html/)).toBeInTheDocument();
    expect(document.querySelector('[data-full-screen-loading]')).toBeNull();
  });
});

/**
 * `?trace=files` — the reproduction diagnostics for a click that changes the
 * URL but leaves the page blank. They log which gate held the page and change
 * nothing about what it does.
 */
describe('FileRoute: ?trace=files diagnostics', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function traceCalls(info: ReturnType<typeof vi.spyOn>) {
    return info.mock.calls
      .filter((c: unknown[]) => c[0] === '[trace:files]')
      .map((c: unknown[]) => ({ event: c[1] as string, fields: c[2] as Record<string, unknown> }));
  }

  it('logs the wait on a git status branch that differs from the URL, with the four reproduction fields', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const setPersistenceBranch = vi.fn();
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    const workspace = makeWorkspace({
      hydrateTabs,
      setPersistenceBranch,
      bootstrapError: { branch: 'main', status: 500, message: 'Internal Server Error' },
      openTabs: [makeTab({ path: 'knowledge-base/KnowledgeBase/Old.md' })],
    });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('main', 'Foo.md', 'trace=files'), { git, workspace });

    await waitFor(() => expect(setPersistenceBranch).toHaveBeenCalledWith('main'));
    const wait = traceCalls(info).find((c) => c.event === 'wait:branch-mismatch');
    expect(wait?.fields).toMatchObject({
      url: '/knowledge/KnowledgeBase/Foo.md',
      branchFromUrl: 'main',
      pathFromUrl: 'knowledge-base/KnowledgeBase/Foo.md',
      gitStatusBranch: 'alice/draft',
      bootstrapError: { branch: 'main', status: 500, message: 'Internal Server Error' },
      openTabs: ['knowledge-base/KnowledgeBase/Old.md'],
    });
    // Still no read against a workspace on the wrong branch — but the page now
    // says so rather than sitting on the empty state (see the bootstrap-failure
    // screen tests above).
    expect(hydrateTabs).not.toHaveBeenCalled();
  });

  it('numbers each hydration so a start and its settle can be paired in the console', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md', 'trace=files'), { git, workspace });

    await waitFor(() => {
      expect(traceCalls(info).some((c) => c.event === 'hydrate:settled')).toBe(true);
    });
    const calls = traceCalls(info);
    const start = calls.find((c) => c.event === 'hydrate:start');
    const settled = calls.find((c) => c.event === 'hydrate:settled');
    expect(start?.fields).toMatchObject({ paths: ['knowledge-base/KnowledgeBase/Foo.md'], activePath: 'knowledge-base/KnowledgeBase/Foo.md' });
    expect(settled?.fields).toMatchObject({
      surviving: ['knowledge-base/KnowledgeBase/Foo.md'],
      cancelled: false,
      // What the hydration left open, not this render's pre-hydration tabs.
      openTabs: ['knowledge-base/KnowledgeBase/Foo.md'],
      openFilePath: 'knowledge-base/KnowledgeBase/Foo.md',
    });
    expect(settled?.fields.hydrateSeq).toBe(start?.fields.hydrateSeq);
  });

  it('logs the failed status of a hydration before the error screen it already had', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const hydrateTabs = vi.fn(async () => {
      throw new WorkspaceApiError(500);
    });
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md', 'trace=files'), { git, workspace });

    await waitFor(() => expect(screen.getByText(/Couldn't load this file/i)).toBeInTheDocument());
    expect(traceCalls(info).find((c) => c.event === 'hydrate:failed')?.fields).toMatchObject({
      status: 500,
      cancelled: false,
    });
  });

  it('logs a bootstrap failure that arrives while the page waits for its workspace', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const git = makeGit({ status: null });
    const { rerenderWorkspace } = renderAt(at('main', 'Foo.md', 'trace=files'), {
      git,
      workspace: makeWorkspace({ workspaceId: null }),
    });

    await waitFor(() => {
      expect(traceCalls(info).some((c) => c.event === 'wait:no-workspace')).toBe(true);
    });
    rerenderWorkspace(makeWorkspace({ workspaceId: null, bootstrapError: { branch: 'main', status: 500, message: 'Internal Server Error' } }));

    await waitFor(() => {
      const waits = traceCalls(info).filter((c) => c.event === 'wait:no-workspace');
      expect(waits.at(-1)?.fields).toMatchObject({ bootstrapError: { branch: 'main', status: 500, message: 'Internal Server Error' } });
    });

    // A file click while the workspace is still missing logs the new URL.
    fireEvent.click(screen.getByLabelText('tree-click-bar'));
    await waitFor(() => {
      const waits = traceCalls(info).filter((c) => c.event === 'wait:no-workspace');
      expect(waits.at(-1)?.fields).toMatchObject({
        url: '/knowledge/KnowledgeBase/Bar.md',
        pathFromUrl: 'knowledge-base/KnowledgeBase/Bar.md',
      });
    });
  });

  it('logs the wait for a git status that has not answered yet', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult());
    renderAt(at('alice/draft', 'Foo.md', 'trace=files'), {
      git: makeGit({ status: null, availability: 'loading' }),
      workspace: makeWorkspace({ hydrateTabs }),
    });

    await waitFor(() =>
      expect(traceCalls(info).some((c) => c.event === 'wait:git-status')).toBe(true),
    );
    expect(traceCalls(info).find((c) => c.event === 'wait:git-status')?.fields).toMatchObject({
      branchFromUrl: 'alice/draft',
      pathFromUrl: 'knowledge-base/KnowledgeBase/Foo.md',
      gitStatusBranch: null,
    });
    expect(hydrateTabs).not.toHaveBeenCalled();
  });

  it('names the screen that won, so the console says what the reader is looking at', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    renderAt(at('alice/draft', 'Foo.md', 'trace=files'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({
        bootstrapError: { branch: 'alice/draft', status: 500, message: 'HTTP 500' },
      }),
    });

    await waitFor(() =>
      expect(traceCalls(info).some((c) => c.event === 'screen')).toBe(true),
    );
    expect(traceCalls(info).filter((c) => c.event === 'screen').at(-1)?.fields)
      .toMatchObject({ screen: 'bootstrap-failed' });
  });

  it('logs the loading screen, naming the file it is waiting on', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    renderAt(at('alice/draft', 'Foo.md', 'trace=files'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace: makeWorkspace({
        hydrateTabs: vi.fn<WorkspaceContextValue['hydrateTabs']>(() => new Promise(() => {})),
      }),
    });

    await waitFor(() => {
      const last = traceCalls(info).filter((c) => c.event === 'screen').at(-1);
      expect(last?.fields).toMatchObject({ screen: 'loading', loadingFile: 'knowledge-base/KnowledgeBase/Foo.md' });
    });
  });

  it('logs the re-assertion of a file that is already open', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const tab = makeTab({ path: 'knowledge-base/KnowledgeBase/Foo.md' });
    const addTab = vi.fn<WorkspaceContextValue['addTab']>(async () => true);
    const workspace = makeWorkspace({
      openTabs: [tab],
      activeTab: tab,
      addTab,
      hydrateTabs: vi.fn<WorkspaceContextValue['hydrateTabs']>(
        async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
      ),
    });
    renderAt(at('alice/draft', 'Foo.md', 'trace=files'), {
      git: makeGit({ status: makeStatus('alice/draft') }),
      workspace,
    });

    await waitFor(() => expect(workspace.hydrateTabs).toHaveBeenCalled());
    fireEvent.click(screen.getByLabelText('click-baz'));
    await waitFor(() => expect(addTab).toHaveBeenCalledWith('knowledge-base/KnowledgeBase/Baz.md'));
    fireEvent.click(screen.getByLabelText('click-foo'));

    await waitFor(() =>
      expect(traceCalls(info).some((c) => c.event === 'add-tab:already-open')).toBe(true),
    );
  });

  it('logs nothing without the flag', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const hydrateTabs = vi.fn<WorkspaceContextValue['hydrateTabs']>(
      async () => makeHydrateResult({ surviving: ['knowledge-base/KnowledgeBase/Foo.md'] }),
    );
    const workspace = makeWorkspace({ hydrateTabs });
    const git = makeGit({ status: makeStatus('alice/draft') });

    renderAt(at('alice/draft', 'Foo.md'), { git, workspace });

    await waitFor(() => expect(hydrateTabs).toHaveBeenCalled());
    expect(traceCalls(info)).toHaveLength(0);
  });
});

/**
 * Someone else deleted the file on screen. The workspace marks its tab
 * (`OpenTab.deletedBy`) and the page says so in the file's place, instead of
 * the file as it was before the delete, or "Opening…" for a file that is gone.
 */
describe('FileRoute: a file deleted elsewhere', () => {
  const FOO = 'knowledge-base/KnowledgeBase/Foo.md';
  const URL = at('alice/draft', 'Foo.md');
  const hydrateTabs = () =>
    vi.fn<WorkspaceContextValue['hydrateTabs']>(async () => makeHydrateResult({ surviving: [FOO] }));
  const deletedTab = (overrides: Partial<OpenTab> = {}, name: string | null = 'Dana'): OpenTab => ({
    ...makeTab({ path: FOO, ...overrides }),
    ...('content' in overrides ? { content: overrides.content as string } : {}),
    deletedBy: { name, at: Date.now() },
  });

  it('says the file was deleted, by whom, in place of the stale file', async () => {
    const tab = deletedTab();
    renderAt(URL, { workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs: hydrateTabs() }) });

    expect(await screen.findByText('This file was deleted')).toBeInTheDocument();
    // Announced: the notice can replace the page the person is reading.
    expect(screen.getByRole('alert')).toHaveTextContent(/^Foo\.md was deleted from alice\/draft by Dana$/);
    expect(screen.getByRole('alert').closest('p')).toHaveTextContent('Foo.md was deleted from alice/draft by Dana just now.');
    expect(screen.queryByText(`content:${FOO}`)).not.toBeInTheDocument();
    expect(screen.queryByText(/Copy edits/)).not.toBeInTheDocument();
  });

  it('names nobody when the delete came with no name, such as a pull from the repository host', async () => {
    const tab = deletedTab({}, null);
    renderAt(URL, { workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs: hydrateTabs() }) });

    expect(await screen.findByText(/was deleted from/)).toHaveTextContent('Foo.md was deleted from alice/draft.');
  });

  it('keeps unsaved edits on screen with Copy edits, since they exist nowhere else', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const tab = deletedTab({ content: 'my new paragraph', savedContent: 'old', isDirty: true });
      renderAt(URL, { workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs: hydrateTabs() }) });

      expect(await screen.findByLabelText('Your unsaved edits')).toHaveTextContent('my new paragraph');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy edits' }));
      });
      expect(writeText).toHaveBeenCalledWith('my new paragraph');
      expect(screen.getByRole('status')).toHaveTextContent('Edits copied.');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says Copy edits did not land when the browser refuses the clipboard, and keeps the edits on screen', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('denied');
    });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const tab = deletedTab({ content: 'my new paragraph', savedContent: 'old', isDirty: true });
      renderAt(URL, { workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, hydrateTabs: hydrateTabs() }) });

      await screen.findByLabelText('Your unsaved edits');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy edits' }));
      });
      expect(writeText).toHaveBeenCalledWith('my new paragraph');
      expect(screen.getByRole('status')).toHaveTextContent("Couldn't copy: select the text above instead.");
      expect(screen.getByRole('status')).not.toHaveTextContent('Edits copied.');
      expect(screen.getByLabelText('Your unsaved edits')).toHaveTextContent('my new paragraph');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows the notice, not "Opening…", for a marked tab whose bytes are gone', async () => {
    const tab = { ...deletedTab(), content: null } as unknown as OpenTab;
    renderAt(URL, {
      workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, openFileContent: null, hydrateTabs: hydrateTabs() }),
    });

    expect(await screen.findByText('This file was deleted')).toBeInTheDocument();
    expect(screen.queryByText(/Opening/)).not.toBeInTheDocument();
  });

  it('Close closes the tab without asking again and lands on the tab that is left, replacing the entry', async () => {
    const tab = deletedTab({ content: 'my new paragraph', savedContent: 'old', isDirty: true });
    const closeTab = vi.fn<WorkspaceContextValue['closeTab']>(async () => ({
      closed: true,
      newActivePath: 'knowledge-base/KnowledgeBase/Bar.md',
    }));
    const BEFORE = at('alice/draft', 'Before.md');
    renderAt(URL, {
      from: BEFORE,
      workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, closeTab, hydrateTabs: hydrateTabs() }),
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    });
    expect(closeTab).toHaveBeenCalledWith(tab, { skipConfirm: true });
    await waitFor(() => expect(address()).toBe(at('alice/draft', 'Bar.md')));
    // Back skips the deleted file: its entry was replaced, not left behind.
    act(() => {
      fireEvent.click(screen.getByLabelText('back'));
    });
    expect(address()).toBe(BEFORE);
  });

  it('Close of the last tab lands on the space with no file open, on the same branch', async () => {
    const tab = deletedTab();
    const closeTab = vi.fn<WorkspaceContextValue['closeTab']>(async () => ({ closed: true, newActivePath: null }));
    renderAt(URL, {
      workspace: makeWorkspace({ openTabs: [tab], activeTab: tab, closeTab, hydrateTabs: hydrateTabs() }),
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    });
    await waitFor(() => expect(address()).toBe(at('alice/draft')));
  });
});

/**
 * `AppRegistry.outsideSpaces.find`: an address that finds no file asks the
 * distribution where what it names is now (a file that became a node, a node
 * by its id), and goes on there in place of the address. Otherwise File not
 * found stays.
 */
describe('FileRoute: an address that finds no file, and a distribution that may know where it is', () => {
  const MISSING = 'knowledge-base/KnowledgeBase/Missing.md';
  function missing() {
    return makeWorkspace({ hydrateTabs: vi.fn(async () => makeHydrateResult({ dropped: [MISSING] })) });
  }
  function outside(find: OutsideSpaces['find']): OutsideSpaces & { find: ReturnType<typeof vi.fn> } {
    return { addressOf: () => null, find: vi.fn(find) };
  }

  it('asks once, by the space and the path, and goes on there in place of the address', async () => {
    const spaces = outside(async () => '/tickets/login-slow');
    renderAt(at('main', 'Missing.md'), { git: makeGit({ status: makeStatus('main') }), workspace: missing(), outsideSpaces: spaces, from: '/knowledge' });

    await waitFor(() => expect(address()).toBe('/tickets/login-slow'));
    expect(spaces.find).toHaveBeenCalledTimes(1);
    expect(spaces.find).toHaveBeenCalledWith('KnowledgeBase/Missing.md');
    // Replaced, not added: Back goes to the page before the link.
    fireEvent.click(screen.getByLabelText('back'));
    await waitFor(() => expect(address()).toBe('/knowledge'));
    await settle();
    expect(spaces.find).toHaveBeenCalledTimes(1);
  });

  it('on a draft, asks by the same space and path', async () => {
    const spaces = outside(async () => '/tickets/login-slow');
    renderAt(at('alice/draft', 'Missing.md'), { workspace: missing(), outsideSpaces: spaces });

    await waitFor(() => expect(address()).toBe('/tickets/login-slow'));
    expect(spaces.find).toHaveBeenCalledWith('KnowledgeBase/Missing.md');
  });

  it.each([
    ['answers null', async () => null],
    ['fails', async () => {
      throw new Error('unreachable');
    }],
  ])('stays on File not found when it %s', async (_label, find) => {
    const spaces = outside(find);
    renderAt(at('main', 'Missing.md'), { git: makeGit({ status: makeStatus('main') }), workspace: missing(), outsideSpaces: spaces });

    expect(await screen.findByText(/File not found/i)).toBeInTheDocument();
    await settle();
    expect(spaces.find).toHaveBeenCalledTimes(1);
    expect(address()).toBe(at('main', 'Missing.md'));
    expect(screen.getByText(/File not found/i)).toBeInTheDocument();
  });

  it('goes nowhere when the person has left for another file before it answers', async () => {
    let answer: (to: string | null) => void = () => undefined;
    const spaces = outside(() => new Promise<string | null>((resolve) => {
      answer = resolve;
    }));
    renderAt(at('main', 'Missing.md'), { git: makeGit({ status: makeStatus('main') }), workspace: missing(), outsideSpaces: spaces });
    await waitFor(() => expect(spaces.find).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByLabelText('tree-click-bar'));
    await waitFor(() => expect(address()).toBe(at('main', 'Bar.md')));
    await act(async () => answer('/tickets/login-slow'));
    await settle();
    expect(address()).toBe(at('main', 'Bar.md'));
  });

  it('without a distribution that has such pages, File not found is all there is', async () => {
    renderAt(at('main', 'Missing.md'), { git: makeGit({ status: makeStatus('main') }), workspace: missing() });
    expect(await screen.findByText(/File not found/i)).toBeInTheDocument();
    await settle();
    expect(address()).toBe(at('main', 'Missing.md'));
  });
});
