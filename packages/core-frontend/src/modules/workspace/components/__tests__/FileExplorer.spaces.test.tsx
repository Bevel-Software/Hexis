import { primaryBranch } from '../../../../__tests__/branch-refs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';

const mockAuthFetch = vi.fn();
vi.mock('../../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

import { FileExplorer } from '../FileExplorer';
import { WorkspaceContext, type WorkspaceContextValue } from '../../state/workspace.context';
import { OpenChangeRequestsContext } from '../../state/open-change-requests.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { GitContext, type GitContextValue } from '../../../git';
import { AuthContext } from '../../../auth';
import { AdminContext, type AdminContextValue } from '../../../admin';
import { AppRegistryContext, makeRegistry } from '../../../../core/registry';
import type { SpaceSummary } from '../../../spaces';
import { SpacesProvider } from '../../../spaces/components/SpacesProvider';

/**
 * The spaces in the Knowledge sidebar. The list comes from the server, so
 * these tests answer `GET /api/spaces` and look at what a person sees: every
 * space they may open, none they may not reach, an empty list when there is
 * no space, and nothing while the list could not be read.
 */

const KB_DIR = 'knowledge-base';

const FIRST: SpaceSummary = {
  id: 'sp-kb',
  app: 'knowledge',
  name: 'KnowledgeBase',
  description: '',
  owned: false,
  kind: 'space',
  source: 'hexis',
  repositoryKey: 'primary',
  defaultBranch: primaryBranch('main'),
  folder: 'KnowledgeBase',
  mirror: null,
};
const SALES: SpaceSummary = {
  ...FIRST,
  id: 'sp-sales',
  name: 'Sales Playbook',
  source: 'hexis',
  repositoryKey: 'sales-playbook',
  defaultBranch: '~sales-playbook~main',
  folder: '',
};
const DOCS: SpaceSummary = {
  ...FIRST,
  id: 'sp-docs',
  name: 'Product Docs',
  source: 'mirror',
  repositoryKey: 'docs',
  defaultBranch: '~docs~main',
  folder: 'content',
  mirror: {
    url: 'https://github.com/example-org/docs.git',
    branch: primaryBranch('main'),
    hasToken: true,
    syncDirection: 'hexis',
    crMirror: null,
    lastSyncAt: null,
    lastSyncError: null,
  },
};
const NOT_REACHABLE: SpaceSummary = {
  ...FIRST,
  id: 'sp-db',
  name: 'Kept in the database',
  source: 'database',
  repositoryKey: null,
  defaultBranch: null,
  folder: '',
};
const OF_SKILLS: SpaceSummary = { ...FIRST, id: 'sp-skills', app: 'skills', name: 'Skills', folder: 'Skills' };

const dir = (path: string, children: FileTreeEntry[] = []): FileTreeEntry => ({
  name: path.split('/').pop()!,
  relativePath: `${KB_DIR}/${path}`,
  type: 'directory',
  children,
});
const file = (path: string): FileTreeEntry => ({
  name: path.split('/').pop()!,
  relativePath: `${KB_DIR}/${path}`,
  type: 'file',
});
const workspaceTree = (children: FileTreeEntry[]): FileTreeEntry => ({
  name: '.',
  relativePath: '.',
  type: 'directory',
  children: [{ name: KB_DIR, relativePath: KB_DIR, type: 'directory', children }],
});

/** The checkout every deployment has today: the knowledge root and a data root. */
const FIRST_TREE = workspaceTree([dir('KnowledgeBase', [file('KnowledgeBase/handbook.md')]), dir('Data')]);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Answer the list of spaces; every other request of the tree finds nothing. */
function serveSpaces(answer: () => Response) {
  const asked = vi.fn();
  mockAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/spaces' && (init?.method ?? 'GET') === 'GET') {
      asked();
      return answer();
    }
    return json({ error: 'Not found' }, 404);
  });
  return asked;
}

const GIT: GitContextValue = {
  status: { branch: primaryBranch('main'), hasUpstream: true, unmergedFromUpstream: false },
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
};

function Address() {
  const location = useLocation();
  return <div aria-label="address">{`${location.pathname}${location.search}`}</div>;
}

async function renderSidebar(
  opts: { branch?: string; tree?: FileTreeEntry; openFilePath?: string; dispatchUpload?: WorkspaceContextValue['dispatchUpload'] } = {},
) {
  const branch = opts.branch ?? primaryBranch('main');
  const fileTree = opts.tree ?? FIRST_TREE;
  const workspace = makeWorkspaceFixture({
    fileTree,
    workspaceId: encodeURIComponent(branch),
    workspaceBranch: branch,
    openFilePath: opts.openFilePath ?? null,
    refreshFileTree: async () => fileTree,
    ...(opts.dispatchUpload ? { dispatchUpload: opts.dispatchUpload } : {}),
  });
  render(
    <MemoryRouter initialEntries={['/knowledge']}>
      <AppRegistryContext.Provider value={makeRegistry({ folderMenuItems: [], apps: [] })}>
        <AuthContext.Provider value={{ user: null, token: null, isLoading: false, login: async () => {}, logout: () => {} }}>
          <AdminContext.Provider value={{ isAdmin: false } as AdminContextValue}>
            <WorkspaceContext.Provider value={workspace}>
              <GitContext.Provider value={GIT}>
                <OpenChangeRequestsContext.Provider
                  value={{ paths: new Set(), forPath: () => [], minePaths: new Map(), mineNumbers: new Set() }}
                >
                  <SpacesProvider>
                    <FileExplorer />
                  </SpacesProvider>
                  <Address />
                </OpenChangeRequestsContext.Provider>
              </GitContext.Provider>
            </WorkspaceContext.Provider>
          </AdminContext.Provider>
        </AuthContext.Provider>
      </AppRegistryContext.Provider>
    </MemoryRouter>,
  );
  // Let the list of spaces land, whatever it answers.
  await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledWith('/api/spaces'));
  await act(async () => {});
}

const spaceRows = () =>
  [...screen.getByTestId('space-list').querySelectorAll<HTMLElement>('[data-space-row]')].map((row) => ({
    id: row.dataset.spaceRow,
    open: row.dataset.spaceOpen === 'true',
  }));
const address = () => screen.getByLabelText('address').textContent;

describe('FileExplorer: the spaces of Knowledge', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('lists every space of Knowledge the person may open, and only those', async () => {
    serveSpaces(() => json({ spaces: [FIRST, SALES, DOCS, NOT_REACHABLE, OF_SKILLS], mayManage: false }));
    await renderSidebar();

    expect(spaceRows().map((row) => row.id)).toEqual(['sp-kb', 'sp-sales', 'sp-docs']);
    const list = within(screen.getByTestId('space-list'));
    expect(list.getByText('KnowledgeBase')).toBeInTheDocument();
    expect(list.getByText('Sales Playbook')).toBeInTheDocument();
    expect(list.getByText('Product Docs')).toBeInTheDocument();
    // A space with nowhere to read it from is not offered, nor one of the other app.
    expect(screen.queryByText('Kept in the database')).toBeNull();
    expect(screen.queryByText('Skills')).toBeNull();
    // The name a branch of another repository is passed around as is never on screen.
    expect(document.body.textContent).not.toContain('~');
  });

  it('opens the space of this checkout, with its folder as the root of the tree', async () => {
    serveSpaces(() => json({ spaces: [FIRST, SALES, DOCS], mayManage: false }));
    await renderSidebar();

    expect(spaceRows()).toEqual([
      { id: 'sp-kb', open: true },
      { id: 'sp-sales', open: false },
      { id: 'sp-docs', open: false },
    ]);
    // Its files are listed under the space's name. The folder is not a row of its own.
    expect(screen.getByText('handbook.md')).toBeInTheDocument();
    expect(screen.getAllByText('KnowledgeBase')).toHaveLength(1);
    // The space stands where "Knowledge" stood: there are not two rows for one folder.
    expect(screen.queryByText('Knowledge')).toBeNull();
  });

  it("offers Add files and Add folder on the open space's row, and uploads into the space's folder", async () => {
    serveSpaces(() => json({ spaces: [FIRST, SALES], mayManage: false }));
    const dispatchUpload = vi.fn(async () => {});
    await renderSidebar({ dispatchUpload });

    // One of each, on the open space's row.
    const addFiles = screen.getByRole('button', { name: 'Add files' });
    expect(addFiles.closest<HTMLElement>('[data-space-row]')?.dataset.spaceRow).toBe('sp-kb');
    expect(screen.getAllByRole('button', { name: 'Add folder' })).toHaveLength(1);

    const picked = new File([new Uint8Array(20)], 'master.psd');
    await userEvent.upload(screen.getByTestId('file-explorer-file-input'), picked);
    expect(dispatchUpload).toHaveBeenCalledTimes(1);
    expect(dispatchUpload.mock.calls[0]?.slice(0, 2)).toEqual([{ kind: 'files', files: [picked] }, `${KB_DIR}/KnowledgeBase`]);
  });

  it('draws nothing outside the spaces: a top folder in no space has no row', async () => {
    serveSpaces(() => json({ spaces: [FIRST, SALES], mayManage: false }));
    await renderSidebar();
    expect(screen.getByText('handbook.md')).toBeInTheDocument();
    expect(screen.queryByText('Data')).toBeNull();
    expect(document.querySelector('[data-tree-path="knowledge-base/Data"]')).toBeNull();
  });

  it('draws the list of spaces with nothing in it when the list is empty, and no folder of the checkout', async () => {
    serveSpaces(() => json({ spaces: [], mayManage: true }));
    await renderSidebar();

    const list = await screen.findByTestId('space-list');
    expect(list.querySelectorAll('[data-space-row]')).toHaveLength(0);
    expect(within(list).getAllByRole('button', { name: 'New space' }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Knowledge')).toBeNull();
    expect(screen.queryByText('handbook.md')).toBeNull();
    expect(screen.queryByText('Data')).toBeNull();
  });

  it.each([
    ['could not be read', () => json({ error: 'The spaces could not be listed.' }, 500)],
    ['is refused', () => json({ error: 'Sign in first.' }, 401)],
  ])('draws no list and no old layout when the list %s', async (_what, answer) => {
    serveSpaces(answer);
    await renderSidebar();

    expect(screen.queryByTestId('space-list')).toBeNull();
    expect(screen.queryByText('Spaces')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New space' })).toBeNull();
    expect(screen.queryByText('Knowledge')).toBeNull();
    expect(screen.queryByText('handbook.md')).toBeNull();
    expect(screen.queryByText('Data')).toBeNull();
    expect(document.querySelector('[data-tree-path]')).toBeNull();
  });

  it('offers "New space" and the settings only to a person who may manage spaces', async () => {
    serveSpaces(() => json({ spaces: [FIRST, DOCS], mayManage: false }));
    await renderSidebar();
    expect(screen.queryByRole('button', { name: 'New space' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings of Product Docs' })).toBeNull();
  });

  it('opens the dialog for a new space of Knowledge', async () => {
    serveSpaces(() => json({ spaces: [FIRST], mayManage: true }));
    await renderSidebar();
    await userEvent.click(screen.getAllByRole('button', { name: 'New space' })[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('New space in Bevel');
    expect(dialog).toHaveTextContent('This space is added to Knowledge.');
  });

  describe('a loose file at the root of the repository', () => {
    const WITH_LOOSE_FILE = workspaceTree([
      dir('KnowledgeBase', [file('KnowledgeBase/handbook.md')]),
      dir('Data'),
      file('notes.txt'),
    ]);

    it('is not listed under the spaces: it is in none', async () => {
      serveSpaces(() => json({ spaces: [FIRST], mayManage: false }));
      await renderSidebar({ tree: WITH_LOOSE_FILE });
      await screen.findByTestId('space-list');
      expect(document.querySelector('[data-tree-path="knowledge-base/notes.txt"]')).toBeNull();
      // What is in the space is still there.
      expect(document.querySelector('[data-tree-path="knowledge-base/KnowledgeBase/handbook.md"]')).not.toBeNull();
    });

    it('is not listed when there are no spaces either', async () => {
      const asked = serveSpaces(() => json({ spaces: [], mayManage: false }));
      await renderSidebar({ tree: WITH_LOOSE_FILE });
      await waitFor(() => expect(asked).toHaveBeenCalled());
      expect(document.querySelector('[data-tree-path="knowledge-base/notes.txt"]')).toBeNull();
      expect(screen.getByTestId('space-list')).toBeInTheDocument();
    });
  });

  /**
   * A new deployment starts with no space (D114): its first repository has
   * none of the old folders. Once the list is read and holds nothing, the
   * sidebar is the list of spaces with nothing in it, which is where the
   * first one is made, and not the first repository's own files.
   */
  describe('a new deployment, which has no space', () => {
    // What the tree shows of a new deployment's first repository: its rules
    // file and its dot-files (`.bevelignore` hides `mcp-description.md`).
    const NEW_DEPLOYMENT = workspaceTree([file('.bevelignore'), file('access.md')]);

    it('draws the list of spaces with nothing in it, and not the first repository\'s files', async () => {
      serveSpaces(() => json({ spaces: [], mayManage: true }));
      await renderSidebar({ tree: NEW_DEPLOYMENT });
      const list = await screen.findByTestId('space-list');
      expect(list.querySelectorAll('[data-space-row]')).toHaveLength(0);
      expect(within(list).getAllByRole('button', { name: 'New space' }).length).toBeGreaterThan(0);
      expect(document.querySelector('[data-tree-path="knowledge-base/access.md"]')).toBeNull();
      expect(screen.queryByText('access.md')).toBeNull();
      // Nor the notice about an empty tree: the list says where to begin.
      expect(screen.queryByTestId('tree-empty-notice')).toBeNull();
    });

    it('does not count a personal space as a space of the list', async () => {
      serveSpaces(() => json({ spaces: [{ ...NOT_REACHABLE, kind: 'personal', owned: true }], mayManage: false }));
      await renderSidebar({ tree: NEW_DEPLOYMENT });
      const list = await screen.findByTestId('space-list');
      expect(list.querySelectorAll('[data-space-row]')).toHaveLength(0);
      expect(screen.queryByText('access.md')).toBeNull();
    });

    it('draws no tree of a first repository with other files at its top, beside the empty list', async () => {
      serveSpaces(() => json({ spaces: [], mayManage: true }));
      await renderSidebar({ tree: workspaceTree([file('.bevelignore'), file('access.md'), file('notes.txt')]) });
      await screen.findByTestId('space-list');
      expect(document.querySelector('[data-tree-path="knowledge-base/notes.txt"]')).toBeNull();
      expect(screen.queryByTestId('tree-empty-notice')).toBeNull();
    });

    it.each([
      ['could not be read', () => json({ error: 'The spaces could not be listed.' }, 500)],
      ['is refused', () => json({ error: 'Sign in first.' }, 401)],
    ])('draws neither the list nor the repository when the list %s: an empty list is only known once read', async (_what, answer) => {
      serveSpaces(answer);
      await renderSidebar({ tree: NEW_DEPLOYMENT });
      expect(screen.queryByTestId('space-list')).toBeNull();
      expect(document.querySelector('[data-tree-path="knowledge-base/access.md"]')).toBeNull();
    });

    it('lists the first space once there is one', async () => {
      serveSpaces(() => json({ spaces: [SALES], mayManage: false }));
      await renderSidebar({ tree: NEW_DEPLOYMENT });
      expect(spaceRows().map((row) => row.id)).toEqual(['sp-sales']);
    });
  });

  it("opens a space's settings from its row", async () => {
    serveSpaces(() => json({ spaces: [FIRST, DOCS], mayManage: true }));
    await renderSidebar();
    await userEvent.click(screen.getByRole('button', { name: 'Settings of Product Docs' }));
    expect(address()).toBe('/knowledge?space-settings=sp-docs');
  });

  it('enters a space kept in another repository at its own address, which says no branch', async () => {
    serveSpaces(() => json({ spaces: [FIRST, SALES], mayManage: false }));
    await renderSidebar();
    await userEvent.click(screen.getByRole('button', { name: /Sales Playbook/ }));
    expect(address()).toBe('/knowledge/Sales%20Playbook');
  });

  it('opens another space of the same checkout in place', async () => {
    const pages: SpaceSummary = { ...FIRST, id: 'sp-pages', name: 'Pages', folder: 'Dashboards' };
    serveSpaces(() => json({ spaces: [FIRST, pages], mayManage: false }));
    await renderSidebar({
      tree: workspaceTree([
        dir('KnowledgeBase', [file('KnowledgeBase/handbook.md')]),
        dir('Dashboards', [file('Dashboards/roadmap.html')]),
      ]),
    });
    expect(screen.queryByText('roadmap.html')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /Pages/ }));
    // One space is open at a time.
    expect(spaceRows()).toEqual([
      { id: 'sp-kb', open: false },
      { id: 'sp-pages', open: true },
    ]);
    expect(screen.getByText('roadmap.html')).toBeInTheDocument();
    expect(screen.queryByText('handbook.md')).toBeNull();
    expect(address()).toBe('/knowledge');
  });

  it('reads the open space from the address: the branch names the repository, the path the folder', async () => {
    serveSpaces(() => json({ spaces: [FIRST, SALES, DOCS], mayManage: false }));
    await renderSidebar({
      branch: '~docs~main',
      tree: workspaceTree([dir('content', [file('content/guide.md')]), file('README.md')]),
      openFilePath: `${KB_DIR}/content/guide.md`,
    });

    expect(spaceRows()).toEqual([
      { id: 'sp-kb', open: false },
      { id: 'sp-sales', open: false },
      { id: 'sp-docs', open: true },
    ]);
    expect(screen.getByText('guide.md')).toBeInTheDocument();
    // The space is its folder: what lies beside it in the repository is not part of it.
    expect(screen.queryByText('README.md')).toBeNull();
    expect(screen.queryByText('content')).toBeNull();
    // The other spaces stay listed: they are the way back.
    expect(screen.getByRole('button', { name: /KnowledgeBase/ })).toBeInTheDocument();
  });
});

/**
 * Old-layout hunt, by space: `treeHasVisibleEntries` (utils/fileTree.ts) does
 * not count a top folder named like an old root (`KB_ROOT_DIRS`). CLEARED: it
 * is read only by `EmptyTreeNotice`, which only the old `Skills/` tree draws
 * (`SkillsTree`), and there with `rootPath` null only when the checkout is
 * missing, where it answers before `KB_ROOT_DIRS` is asked. The Knowledge
 * sidebar of a space draws no such notice: proven here on "Sales Playbook",
 * a space that is its whole repository, with only a folder called Skills.
 */
describe('FileExplorer: the empty-tree notice in a space of its own repository', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('draws the folder a person called Skills, empty, and no empty-tree notice', async () => {
    serveSpaces(() => json({ spaces: [SALES], mayManage: false }));
    await renderSidebar({ branch: SALES.defaultBranch!, tree: workspaceTree([dir('Skills')]) });
    expect(document.querySelector(`[data-tree-path="${KB_DIR}/Skills"]`)).not.toBeNull();
    expect(screen.queryByTestId('tree-empty-notice')).toBeNull();
  });
});
