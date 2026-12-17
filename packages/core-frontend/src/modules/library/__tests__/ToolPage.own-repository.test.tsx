import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace';
import { AdminContext } from '../../admin';
import { AuthContext, type AuthContextValue } from '../../auth';
import type { ToolSecrets } from '../../secrets-vault';
import type { ToolManualDetail } from '../services/tools.api';
const secretsMock = vi.hoisted(() => ({
  listToolSecrets: vi.fn(),
  setAdminVar: vi.fn(),
  setUserVar: vi.fn(),
  deleteAdminVar: vi.fn(),
  setOAuthClientSecret: vi.fn(),
}));
vi.mock('../../secrets-vault', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../secrets-vault')>()),
  ...secretsMock,
  startToolOAuth: vi.fn(),
}));

const toolsMock = vi.hoisted(() => ({
  getToolDetail: vi.fn(),
  // The server section self-hides on null — these frame tests are not about it.
  getMcpServer: vi.fn(async () => null),
}));
vi.mock('../services/tools.api', () => ({
  getToolDetail: toolsMock.getToolDetail,
  getMcpServer: toolsMock.getMcpServer,
  putMcpServer: vi.fn(),
}));

const libraryMock = vi.hoisted(() => ({ listSkills: vi.fn(), getSkill: vi.fn() }));
vi.mock('../services/library.api', () => ({
  listSkills: libraryMock.listSkills,
  getSkill: libraryMock.getSkill,
}));

// The page resolves the tool's plugin through `useLibrary()`. With an empty
// catalog the folder name stands in as the label — which is what the frame
const sourceMock = vi.hoisted(() => ({ readFileOnBranch: vi.fn() }));
vi.mock('../../change-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../change-requests')>()),
  ...sourceMock,
}));

vi.mock('../utils/navigate-external', () => ({ navigateExternal: vi.fn() }));
/**
 * Old-layout hunt 2: the tool page's back link in a NEW deployment. Two
 * spaces of their own repositories (Knowledge "Field Notes", Skills & Tools
 * "Team Tools"), no `primary`. The catalogue names an item of a space
 * `<Space name>/<path inside the space>`, and the plugins list names a
 * plugin's folder the same way (`Team Tools/gtm`).
 */
const plugins = vi.hoisted(() => ({ summaries: [] as unknown[] }));
const libraryReload = vi.hoisted(() => vi.fn());
vi.mock('../state/library-data', () => ({
  useLibrary: () => ({ pluginSummaries: plugins.summaries, reload: libraryReload }),
}));

import { ToolPage } from '../components/tool-page/ToolPage';
import { configureSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import type { PluginSummary } from '../services/plugins.api';

const NOTES = spaceFixture({ id: 'notes', app: 'knowledge', name: 'Field Notes', repositoryKey: 'field-notes', defaultBranch: '~field-notes~main', folder: '' });
const TOOLS = spaceFixture({ id: 'tools', app: 'skills', name: 'Team Tools', repositoryKey: 'team-tools', defaultBranch: '~team-tools~main', folder: '' });

/** The plugin `gtm` at the top of "Team Tools": `gtm/plugin.json` in the space's repository. */
const GTM: PluginSummary = {
  name: 'gtm',
  displayName: 'GTM',
  folders: ['Team Tools/gtm'],
  canRead: true,
  canWrite: false,
  isOwner: false,
  linksAreManaged: true,
  skillCount: 0,
  toolCount: 1,
  brokenLinks: 0,
  owners: { roles: [], users: [] },
  writers: { roles: [], users: [] },
  readers: { restricted: false, roles: [], users: [] },
  hasRequested: false,
  requestId: null,
} as PluginSummary;

function tool(path: string): ToolSecrets {
  return { slug: 'heyreach', name: 'heyreach', path, type: 'inline', setup: null, canWrite: false, variables: [] };
}
function detail(path: string): ToolManualDetail {
  return { slug: 'heyreach', name: 'heyreach', path, type: 'inline', description: 'Runs LinkedIn outreach campaigns.', capabilities: [] };
}

const workspace = {
  workspaceId: encodeURIComponent('~team-tools~main'),
  kbDirName: 'knowledge-base',
} as unknown as WorkspaceContextValue;

function admin() {
  return { isAdmin: false, unreadCount: 0, lastSeen: null, markSeen: vi.fn(), refresh: vi.fn() };
}
function LocationProbe() {
  const location = useLocation();
  return <div aria-label="pathname">{location.pathname}</div>;
}
const AUTH = {
  user: { email: 'user@x.com', name: 'User' },
  token: 't',
  isLoading: false,
  login: vi.fn(),
  logout: vi.fn(),
} as unknown as AuthContextValue;

function renderPage(path: string) {
  secretsMock.listToolSecrets.mockResolvedValue([tool(path)]);
  toolsMock.getToolDetail.mockResolvedValue(detail(path));
  return render(
    <MemoryRouter initialEntries={['/skills-and-tools/tools/heyreach']}>
      <AuthContext.Provider value={AUTH}>
        <AdminContext.Provider value={admin()}>
          <WorkspaceContext.Provider value={workspace}>
            <Routes>
              <Route path="/skills-and-tools/tools/:slug" element={<ToolPage />} />
              <Route path="*" element={<div>Elsewhere</div>} />
            </Routes>
          </WorkspaceContext.Provider>
        </AdminContext.Provider>
      </AuthContext.Provider>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  configureSpaces([NOTES, TOOLS]);
  plugins.summaries = [];
  window.history.replaceState(null, '', '/skills-and-tools/tools/heyreach');
  secretsMock.listToolSecrets.mockReset();
  toolsMock.getToolDetail.mockReset();
  toolsMock.getMcpServer.mockClear();
  libraryMock.listSkills.mockReset().mockResolvedValue([]);
  libraryMock.getSkill.mockReset().mockResolvedValue({ allowedTools: [] });
  sourceMock.readFileOnBranch.mockReset().mockResolvedValue('---\nname: heyreach\n---\n');
});

describe('ToolPage in a space of its own repository', () => {
  it('a tool loose at the top of the space goes back to Everything', async () => {
    renderPage('Team Tools/heyreach.tool');
    await screen.findByRole('heading', { name: 'heyreach', level: 1 });
    expect(screen.getByRole('button', { name: '‹ Everything' })).toBeInTheDocument();
  });

  // Was a FAULT (fixed in "fix: name a tool's plugin from the plugins list first").
  // Rendered: "‹ Everything", to `/skills-and-tools`. The plugins list
  // says `gtm` holds `Team Tools/gtm`, but `pluginNameForPath`
  // (utils/plugin-summary.ts:22) asks `pluginOfPath` first, which answers
  // null for any path not under a top `Plugins/`, and returns null before
  // the catalogue is consulted. A person who opened the tool off the GTM
  // plugin page is sent back to the Library root instead.
  it("goes back to its plugin's page, as the plugins list names it", async () => {
    plugins.summaries = [GTM];
    renderPage('Team Tools/gtm/heyreach.tool');
    await screen.findByRole('heading', { name: 'heyreach', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: '‹ GTM' }));
    await waitFor(() => expect(screen.getByLabelText('pathname').textContent).toBe('/skills-and-tools/plugins/gtm'));
  });

  // Was a FAULT (fixed in "fix: read a plugin from a folder name only in the
  // old shared layout"). A space a person named "Plugins" in a new
  // deployment: catalogue paths start `Plugins/`, and `pluginOfPath` took its
  // first folder for a plugin. Rendered: "‹ notes", to
  // `/skills-and-tools/plugins/notes`, the page of a plugin that does not
  // exist. No plugin is listed here.
  it('a tool in a folder of a space named "Plugins" is in no plugin', async () => {
    configureSpaces([NOTES, { ...TOOLS, name: 'Plugins' }]);
    renderPage('Plugins/notes/heyreach.tool');
    await screen.findByRole('heading', { name: 'heyreach', level: 1 });
    expect(screen.getByRole('button', { name: '‹ Everything' })).toBeInTheDocument();
  });
});
