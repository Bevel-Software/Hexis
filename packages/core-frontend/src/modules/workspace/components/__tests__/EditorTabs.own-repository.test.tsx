import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { EditorTabs } from '../EditorTabs';
import {
  WorkspaceContext,
  type WorkspaceContextValue,
  type OpenTab,
} from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { OpenChangeRequestsContext } from '../../state/open-change-requests.context';
import { configureSpaces, spaceFixture } from '../../../../__tests__/space-addresses';

const NOTES = spaceFixture({ id: 'notes', app: 'knowledge', name: 'Field Notes', repositoryKey: 'field-notes', defaultBranch: '~field-notes~main', folder: '' });
const TOOLS = spaceFixture({ id: 'tools', app: 'skills', name: 'Team Tools', repositoryKey: 'team-tools', defaultBranch: '~team-tools~main', folder: '' });
import { ConfirmProvider } from '../../../../shared/components';

function makeTab(path: string, overrides: Partial<OpenTab> = {}): OpenTab {
  const content = overrides.content ?? `content:${path}`;
  return {
    path,
    content,
    savedContent: content,
    isDirty: false,
    pendingFileContent: null,
    ...overrides,
  };
}

function makeWorkspace(
  tabs: OpenTab[],
  activePath: string | null,
  overrides: Partial<WorkspaceContextValue> = {},
): WorkspaceContextValue {
  const activeTab = tabs.find((t) => t.path === activePath) ?? null;
  return makeWorkspaceFixture({
    openTabs: tabs,
    activeTab,
    dirtyTabFilenames: tabs.filter((t) => t.isDirty).map((t) => {
      const i = t.path.lastIndexOf('/');
      return i >= 0 ? t.path.slice(i + 1) : t.path;
    }),
    openFilePath: activeTab?.path ?? null,
    openFileContent: activeTab?.content ?? null,
    openFileSavedContent: activeTab?.savedContent ?? null,
    hasUnsavedFileChanges: tabs.some((t) => t.isDirty),
    pendingFileContent: activeTab?.pendingFileContent ?? null,
    ...overrides,
  });
}

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// useFileNav reads gitState.status.branch from GitContext. To keep these
// tests focused on the tab strip, stub useFileNav directly.
vi.mock('../../routing/kb-routes', () => ({
  useFileNav: () => ({
    openFile: (path: string) => mockNavigate(path),
    closeFile: () => mockNavigate(null),
  }),
}));

function Wrap({
  workspace,
  changeRequestPaths = [],
  children,
}: {
  workspace: WorkspaceContextValue;
  /** Workspace-relative paths with an open change request. */
  changeRequestPaths?: string[];
  children: ReactNode;
}) {
  return (
    <MemoryRouter>
      <ConfirmProvider>
      <WorkspaceContext.Provider value={workspace}>
        <OpenChangeRequestsContext.Provider
          value={{ paths: new Set(changeRequestPaths), forPath: () => [], minePaths: new Map(), mineNumbers: new Set() }}
        >
          {children}
        </OpenChangeRequestsContext.Provider>
      </WorkspaceContext.Provider>
      </ConfirmProvider>
    </MemoryRouter>
  );
}

/**
 * Old-layout hunt 2: a tab's name in a NEW deployment. Two spaces of their
 * own repositories (Knowledge "Field Notes", Skills & Tools "Team Tools"),
 * no `primary`. "Team Tools" is on screen; its repository's top is the
 * space, so its plugin `gtm` is the folder `gtm/` with `gtm/plugin.json`.
 */
describe('EditorTabs in a space of its own repository', () => {
  const ON_SCREEN = { workspaceBranch: '~team-tools~main', kbDirName: 'knowledge-base' };
  beforeEach(() => {
    configureSpaces([NOTES, TOOLS]);
  });

  it('names an ordinary file by its file name', () => {
    const tabs = [makeTab('knowledge-base/gtm/mcp.json')];
    render(<Wrap workspace={makeWorkspace(tabs, tabs[0]!.path, ON_SCREEN)}><EditorTabs /></Wrap>);
    expect(screen.getByRole('tab').querySelector('.truncate')?.textContent).toBe('mcp.json');
  });

  // Was a FAULT (fixed in "fix: call a plugin.json Plugin settings by the
  // space that holds it"). Rendered: the tab read "plugin.json".
  // `isPluginManifest` (utils/display-file-name.ts) named a manifest "Plugin
  // settings" only under the top `Plugins/` folder of the old layout; a
  // plugin of a space of its own repository has no such folder, so its
  // settings file went by its raw name in the tab, the tree and the page header.
  it("names a plugin's plugin.json Plugin settings", () => {
    const tabs = [makeTab('knowledge-base/gtm/plugin.json')];
    render(<Wrap workspace={makeWorkspace(tabs, tabs[0]!.path, ON_SCREEN)}><EditorTabs /></Wrap>);
    expect(screen.getByRole('tab').querySelector('.truncate')?.textContent).toBe('Plugin settings');
  });

  it('keeps the name of a plugin.json under a folder called Plugins in a Knowledge space', () => {
    const tabs = [makeTab('knowledge-base/Plugins/gtm/plugin.json')];
    const onNotes = { ...ON_SCREEN, workspaceBranch: '~field-notes~main' };
    render(<Wrap workspace={makeWorkspace(tabs, tabs[0]!.path, onNotes)}><EditorTabs /></Wrap>);
    expect(screen.getByRole('tab').querySelector('.truncate')?.textContent).toBe('plugin.json');
  });
});
