import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { WorkspaceContext } from '../../workspace/state/workspace.context';
import { AdminContext } from '../../admin/state/admin.context';
import type { LibraryData } from '../hooks/useLibraryData';
const dataMock = vi.hoisted(() => ({ useLibraryData: vi.fn() }));
vi.mock('../hooks/useLibraryData', () => ({ useLibraryData: dataMock.useLibraryData }));
const pluginsMock = vi.hoisted(() => ({ listPlugins: vi.fn(), listJoinRequests: vi.fn(), createPlugin: vi.fn() }));
vi.mock('../services/plugins.api', () => ({
  listPlugins: pluginsMock.listPlugins,
  listJoinRequests: pluginsMock.listJoinRequests,
  createPlugin: pluginsMock.createPlugin,
  answerJoinRequest: vi.fn(),
  requestPluginAccess: vi.fn(),
  repairPluginLinks: vi.fn().mockResolvedValue({ repaired: [], skipped: [] }),
  AlreadyReadableError: class AlreadyReadableError extends Error {},
}));
vi.mock('../services/teams.api', () => ({ listTeams: vi.fn().mockResolvedValue([]) }));
vi.mock('../../workspace/components/FileRoute', () => ({ FileRoute: () => <div aria-label="file-view" /> }));
vi.mock('../../git/components/PullRequestsForMe', () => ({ PullRequestsForMe: () => null }));
vi.mock('../components/skill-page/SkillPage', () => ({ SkillPage: () => <div aria-label="skill-page" /> }));
vi.mock('../hooks/useToolPage', () => ({ useToolPage: vi.fn() }));
const wsApi = vi.hoisted(() => ({ getOrCreateWorkspace: vi.fn() }));
vi.mock('../../workspace/services/workspace.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workspace/services/workspace.api')>()),
  getOrCreateWorkspace: wsApi.getOrCreateWorkspace,
}));

import { LibraryRoutes } from '../routes/LibraryRoutes';
import { SpacesContext, type ReachableSpace, type SpacesState } from '../../spaces';
import { withAuth } from './auth-harness';

/**
 * Old-layout hunt 2: "New plugin" in a NEW deployment. Two spaces of their
 * own repositories (Knowledge "Field Notes", Skills & Tools "Team Tools"),
 * no `primary`. "Team Tools" is on screen; its repository's top is the
 * space. A person keeps folders `Sales` and `personal-finance` in it.
 */
const KB = 'knowledge-base';
const MAIN = '~team-tools~main';
const NOTES = spaceFixture({ id: 'notes', app: 'knowledge', name: 'Field Notes', repositoryKey: 'field-notes', defaultBranch: '~field-notes~main', folder: '' });
const TOOLS = spaceFixture({ id: 'tools', app: 'skills', name: 'Team Tools', repositoryKey: 'team-tools', defaultBranch: MAIN, folder: '' });
const SPACES: ReachableSpace[] = [NOTES, TOOLS];

const f = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'file' });
const d = (rel: string, children: FileTreeEntry[] = []): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'directory', children });
const TREE = d('.', [
  d(KB, [
    d(`${KB}/Sales`, [f(`${KB}/Sales/notes.md`)]),
    d(`${KB}/personal-finance`, [f(`${KB}/personal-finance/budget.md`)]),
  ]),
]);

const NOTHING: LibraryData = {
  loading: false,
  error: null,
  skills: [],
  pendingSkills: [],
  pendingTools: [],
  tools: [],
  ownedSkills: new Set(),
  writableSkills: new Set(),
  ownedTools: new Set(),
  allowedToolsBySkill: new Map(),
  crs: [],
  myCrNumbers: new Set(),
  reload: vi.fn(),
};

beforeEach(() => {
  configureSpaces(SPACES);
  dataMock.useLibraryData.mockReturnValue(NOTHING);
  pluginsMock.listPlugins.mockResolvedValue([]);
  pluginsMock.listJoinRequests.mockResolvedValue([]);
  pluginsMock.createPlugin.mockReset().mockResolvedValue({ folder: 'x', name: 'Design', displayName: 'Design' });
  wsApi.getOrCreateWorkspace.mockReset().mockImplementation(async (branch: string) => ({ workspace: { id: encodeURIComponent(branch), kbDirName: KB }, fileTree: TREE }));
});
afterEach(() => configureSpaces(firstSpaces()));

function Harness() {
  const state: SpacesState = { spaces: SPACES, personal: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {} };
  const value = makeWorkspaceFixture({ kbDirName: KB, workspaceBranch: MAIN, workspaceId: encodeURIComponent(MAIN), fileTree: TREE, setPersistenceBranch: vi.fn(), hasUnsavedFileChanges: false });
  return (
    <MemoryRouter initialEntries={['/skills-and-tools/Team%20Tools']}>
      <SpacesContext.Provider value={state}>
        <AdminContext.Provider value={{ isAdmin: false, unreadCount: 0, lastSeen: null, markSeen: vi.fn(), refresh: vi.fn() }}>
          <WorkspaceContext.Provider value={value}>
            {withAuth(
              <Routes>
                <Route path="/skills-and-tools/*" element={<LibraryRoutes />} />
              </Routes>,
            )}
          </WorkspaceContext.Provider>
        </AdminContext.Provider>
      </SpacesContext.Provider>
    </MemoryRouter>
  );
}

const nav = () => screen.getByRole('navigation', { name: 'Library navigation' });

async function menuOf(rowName: string) {
  render(<Harness />);
  const t = await within(nav()).findByTestId(`space-tree-${TOOLS.id}`);
  await waitFor(() => expect(pluginsMock.listPlugins).toHaveBeenCalled());
  await waitFor(() => {
    fireEvent.contextMenu(within(t).getByRole('button', { name: rowName }));
    expect(screen.getByRole('menu', { name: `Actions for ${rowName}` })).toBeInTheDocument();
  });
  return screen.getByRole('menu', { name: `Actions for ${rowName}` });
}

describe('Skills & Tools in a space of its own repository: New plugin', () => {
  it('is offered on a folder of the space', async () => {
    const menu = await menuOf('Sales');
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'New plugin' })).toBeInTheDocument());
  });

  // ACCEPTED by the lead, no fix: the pin stays. FAULT. Rendered: the folder's menu has no "New plugin". `isGroupingFolder`
  // (components/LibraryLayout.tsx:161) refuses any folder at any depth whose
  // name `isPersonalPluginFolder` matches (`personal`, `personal-…`): the
  // personal shelves of the old `Plugins/` root. A space of its own
  // repository has no such root, and `personal-finance` is a folder the
  // person named; nothing else in it is personal.
  it.fails('is offered on a folder the person called personal-finance', async () => {
    const menu = await menuOf('personal-finance');
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'New plugin' })).toBeInTheDocument(), { timeout: 1500 });
  });
});
