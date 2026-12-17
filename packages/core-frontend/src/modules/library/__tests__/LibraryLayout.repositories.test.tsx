import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace/state/workspace.context';
import { AdminContext } from '../../admin/state/admin.context';
import type { LibraryData } from '../hooks/useLibraryData';

/**
 * Skills & Tools moves the workspace to the open space's repository, and
 * then gives every space the tree that edits. Repository A (`primary`)
 * holds the first space; repository B (`field`) holds the others: one that
 * is the whole repository, one a folder some levels deep, one a top folder,
 * and one whose nested folder is not there.
 *
 * The reading tree reads through `getOrCreateWorkspace` (stubbed, answering
 * `read-only.md`); the editable tree draws the workspace on screen (its
 * files are named `*-editable.md`), so which file shows says which tree it is.
 */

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

const KB = 'knowledge-base';
const A_MAIN = '~primary~target-company-state';
const B_MAIN = '~field~main';

const SKILLS = spaceFixture({ id: 'sp-skills', app: 'skills', name: 'Skills', folder: 'Skills', defaultBranch: A_MAIN });
const WHOLE = spaceFixture({ id: 'sp-whole', app: 'skills', name: 'Field Skills', folder: '', repositoryKey: 'field', defaultBranch: B_MAIN });
const NESTED = spaceFixture({ id: 'sp-nested', app: 'skills', name: 'Team plugins', folder: 'Plugins/Teams', repositoryKey: 'field', defaultBranch: B_MAIN });
const TOP = spaceFixture({ id: 'sp-top', app: 'skills', name: 'Tools', folder: 'Tools', repositoryKey: 'field', defaultBranch: B_MAIN });
const ABSENT = spaceFixture({ id: 'sp-absent', app: 'skills', name: 'Missing', folder: 'Plugins/Missing/Deep', repositoryKey: 'field', defaultBranch: B_MAIN });
const SPACES: ReachableSpace[] = [SKILLS, WHOLE, NESTED, TOP, ABSENT];

const f = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'file' });
const d = (rel: string, children: FileTreeEntry[] = []): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'directory', children });

/** The checkout of B as the workspace on screen holds it. */
const B_TREE = d('.', [
  d(KB, [
    f(`${KB}/root-editable.md`),
    d(`${KB}/Sales`, [f(`${KB}/Sales/sales-editable.md`)]),
    d(`${KB}/Plugins`, [d(`${KB}/Plugins/Teams`, [f(`${KB}/Plugins/Teams/teams-editable.md`)])]),
    d(`${KB}/Tools`, [f(`${KB}/Tools/tools-editable.md`)]),
  ]),
]);
/** The checkout of A as the workspace on screen holds it. */
const A_TREE = d('.', [d(KB, [d(`${KB}/Skills`, [f(`${KB}/Skills/a-editable.md`)])])]);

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

let setPersistenceBranch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  configureSpaces(SPACES);
  dataMock.useLibraryData.mockReturnValue(NOTHING);
  pluginsMock.listPlugins.mockResolvedValue([]);
  pluginsMock.listJoinRequests.mockResolvedValue([]);
  pluginsMock.createPlugin.mockReset().mockResolvedValue({ folder: 'x', name: 'Design', displayName: 'Design' });
  setPersistenceBranch = vi.fn();
  // Every space read on its own branch: one file, at the space's root.
  wsApi.getOrCreateWorkspace.mockReset().mockImplementation(async (branch: string) => ({
    workspace: { id: encodeURIComponent(branch), kbDirName: KB },
    fileTree: d('.', [
      d(KB, [
        f(`${KB}/read-only.md`),
        d(`${KB}/Skills`, [f(`${KB}/Skills/read-only.md`)]),
        d(`${KB}/Plugins`, [d(`${KB}/Plugins/Teams`, [f(`${KB}/Plugins/Teams/read-only.md`)])]),
        d(`${KB}/Tools`, [f(`${KB}/Tools/read-only.md`)]),
      ]),
    ]),
  }));
});
afterEach(() => configureSpaces(firstSpaces()));

function Harness({ path, workspace }: { path: string; workspace: Partial<WorkspaceContextValue> }) {
  const state: SpacesState = { spaces: SPACES, personal: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {} };
  const value = makeWorkspaceFixture({ kbDirName: KB, setPersistenceBranch, hasUnsavedFileChanges: false, ...workspace });
  return (
    <MemoryRouter initialEntries={[path]}>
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
const tree = (space: ReachableSpace) => within(nav()).findByTestId(`space-tree-${space.id}`);
const ON_A = { workspaceBranch: A_MAIN, workspaceId: encodeURIComponent(A_MAIN), fileTree: A_TREE };
const ON_B = { workspaceBranch: B_MAIN, workspaceId: encodeURIComponent(B_MAIN), fileTree: B_TREE };

describe('Skills & Tools: the open space in another repository than the workspace', () => {
  it("moves the workspace to the space's default branch, reads until it is there, then edits", async () => {
    const { rerender } = render(<Harness path="/skills-and-tools/Field%20Skills" workspace={ON_A} />);
    await waitFor(() => expect(setPersistenceBranch).toHaveBeenCalledWith(B_MAIN));
    // Still on A: the reading tree, read on B's own branch.
    expect(await within(await tree(WHOLE)).findByText('read-only.md')).toBeInTheDocument();
    expect(wsApi.getOrCreateWorkspace).toHaveBeenCalledWith(B_MAIN);
    expect(within(nav()).queryByText('root-editable.md')).toBeNull();

    // The workspace arrived on B: the editable tree, the workspace's own files.
    rerender(<Harness path="/skills-and-tools/Field%20Skills" workspace={ON_B} />);
    expect(await within(await tree(WHOLE)).findByText('root-editable.md')).toBeInTheDocument();
    expect(within(nav()).queryByText('read-only.md')).toBeNull();
    // Nowhere else to go: it is not moved again.
    expect(setPersistenceBranch).toHaveBeenCalledTimes(1);
  });

  it('does not move while a tab holds unsaved text, and the reading tree stays', async () => {
    render(<Harness path="/skills-and-tools/Field%20Skills" workspace={{ ...ON_A, hasUnsavedFileChanges: true }} />);
    expect(await within(await tree(WHOLE)).findByText('read-only.md')).toBeInTheDocument();
    expect(setPersistenceBranch).not.toHaveBeenCalled();
    expect(within(nav()).queryByText('root-editable.md')).toBeNull();
  });

  it('does not move for a space of the repository the workspace is in, and edits at once', async () => {
    render(<Harness path="/skills-and-tools/Skills" workspace={ON_A} />);
    expect(await within(await tree(SKILLS)).findByText('a-editable.md')).toBeInTheDocument();
    expect(setPersistenceBranch).not.toHaveBeenCalled();
  });
});

describe('Skills & Tools: the editable tree for every kind of space', () => {
  it.each([
    ['a whole repository', WHOLE, 'root-editable.md', ['sales-editable.md', 'Sales']],
    ['a folder some levels deep', NESTED, 'teams-editable.md', ['root-editable.md', 'tools-editable.md']],
    ['a top folder', TOP, 'tools-editable.md', ['root-editable.md', 'teams-editable.md']],
  ] as const)('draws %s from the workspace', async (_kind, space, shown, notShown) => {
    render(<Harness path={`/skills-and-tools/${encodeURIComponent(space.name)}`} workspace={ON_B} />);
    const t = await tree(space);
    expect(await within(t).findByText(shown)).toBeInTheDocument();
    // A whole repository shows its folders too; a folder shows only what is in it.
    if (space === WHOLE) expect(within(t).getByText('Sales')).toBeInTheDocument();
    else for (const name of notShown) expect(within(t).queryByText(name)).toBeNull();
    expect(within(t).queryByText('read-only.md')).toBeNull();
  });

  it('draws an absent nested folder empty', async () => {
    render(<Harness path="/skills-and-tools/Missing" workspace={ON_B} />);
    const t = await tree(ABSENT);
    expect(await within(t).findByText('Empty')).toBeInTheDocument();
    expect(within(t).queryByText('teams-editable.md')).toBeNull();
  });
});

describe('Skills & Tools: "New plugin" in a space that is a whole repository', () => {
  async function newPluginOn(rowName: string, expected: string) {
    render(<Harness path="/skills-and-tools/Field%20Skills" workspace={ON_B} />);
    const t = await tree(WHOLE);
    await waitFor(() => expect(pluginsMock.listPlugins).toHaveBeenCalled());
    await waitFor(() => {
      fireEvent.contextMenu(within(t).getByRole('button', { name: rowName }));
      expect(screen.getByRole('menu', { name: `Actions for ${rowName}` })).toBeInTheDocument();
    });
    fireEvent.click(within(screen.getByRole('menu', { name: `Actions for ${rowName}` })).getByRole('menuitem', { name: 'New plugin' }));
    const dialog = await screen.findByRole('dialog', { name: 'New plugin' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Plugin name' }), { target: { value: 'Design' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create plugin' }));
    await waitFor(() => expect(pluginsMock.createPlugin).toHaveBeenCalledWith('Design', expected));
  }

  it('names a folder of it by the space and its whole path in the repository', async () => {
    await newPluginOn('Sales', 'Field Skills/Sales');
  });

  it('names its root by the space alone', async () => {
    await newPluginOn('Field Skills', 'Field Skills');
  });
});

describe('Skills & Tools: the page of a space', () => {
  it('lists the files of a space of the first repository too', async () => {
    render(<Harness path="/skills-and-tools/Skills" workspace={ON_A} />);
    const files = await screen.findByRole('region', { name: 'Files' });
    expect(within(files).getByText('read-only.md')).toBeInTheDocument();
    expect(wsApi.getOrCreateWorkspace).toHaveBeenCalledWith(A_MAIN);
  });
});
