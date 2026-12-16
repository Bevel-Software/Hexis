import { primaryBranch } from '../../../__tests__/branch-refs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { AuthContext } from '../../auth/state/auth.context';
import { authValue } from '../../library/__tests__/auth-harness';
import { AdminContext, type AdminContextValue } from '../../admin/state/admin.context';
import { WorkspaceContext } from '../../workspace/state/workspace.context';
import { SpacesContext, type SpacesState } from '../../spaces';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { makeWorkspaceFixture } from '../../workspace/__tests__/testFixtures';
import { GetStartedColumn } from '../components/GetStartedColumn';
import { InviteDialogProvider } from '../state/invite-dialog';
import { resetOnboardingForTests } from '../state/onboarding';
import { WELCOME_PATH } from '../paths';
import { WorkspaceApiError } from '../../workspace/services/workspace.api';
import type { AccountSummary } from '../../auth/services/account.api';
import type { PluginSummary } from '../../library/services/plugins.api';
import type { AgentConnection } from '../services/agent-connection.api';
import { FIRST_PAGE_PROMPT, chatGptPromptUrl, claudePromptUrl } from '../first-page-prompt';
import type { StarterPacksAnswer } from '../services/starter-packs.api';
import { SearchPalette } from '../../toolbar/components/SearchPalette';
import { COMMAND_MENU_SHORTCUT_LABEL } from '../../toolbar/commands/command-menu';
import { AGENT_RECHECK_MS } from '../state/agent-connection';
import { notePluginCreated } from '../../library/state/plugins-revision';

/**
 * The "Get set up" column: every tick is derived from state the app already
 * has, the admin-only steps stay out of a member's list, and the column gets
 * out of the way — on the welcome page, when narrow, when done, when closed.
 */

const { listAccountsMock, listPluginsMock, openWorkspacePathMock, fetchAgentConnectionMock, authFetchMock } =
  vi.hoisted(() => ({
    listAccountsMock: vi.fn<() => Promise<AccountSummary[]>>(),
    listPluginsMock: vi.fn<() => Promise<PluginSummary[]>>(),
    openWorkspacePathMock: vi.fn<(path: string, options?: { edit?: boolean }) => void>(),
    fetchAgentConnectionMock: vi.fn<() => Promise<AgentConnection>>(),
    // The onboarding write (`markDone`) is the only thing that reaches it.
    authFetchMock: vi.fn(async () => ({ ok: true, status: 200 }) as Response),
  }));

vi.mock('../../../lib/api', () => ({ authFetch: authFetchMock }));

/**
 * The repo-relative folders the person may write, as the batch access
 * endpoint answers them. The top of Knowledge by default — what an admin
 * may, and what every test before this ticket assumed. `readable` is what a
 * draft branch asks the same endpoint instead: there the server's only gate
 * on a new page is that its author may read where it lands.
 */
type AccessVerb = 'write' | 'owner' | 'read';
const { access } = vi.hoisted(() => ({
  access: {
    writable: new Set<string>(),
    readable: new Set<string>(),
    batch: vi.fn<(workspaceId: string, paths: string[], verb?: AccessVerb) => Promise<{ results: Record<string, boolean> }>>(),
  },
}));
vi.mock('../../access/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../access/api')>()),
  fetchFileAccessBatch: access.batch,
}));
vi.mock('../services/agent-connection.api', () => ({ fetchAgentConnection: fetchAgentConnectionMock }));
const { fetchStarterPacksMock } = vi.hoisted(() => ({
  fetchStarterPacksMock: vi.fn<() => Promise<StarterPacksAnswer>>(),
}));
vi.mock('../services/starter-packs.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/starter-packs.api')>()),
  fetchStarterPacks: fetchStarterPacksMock,
}));
vi.mock('../../auth/services/account.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../auth/services/account.api')>()),
  listAccounts: listAccountsMock,
}));
vi.mock('../../library/services/library.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../library/services/library.api')>()),
  listSkills: vi.fn(async () => []),
}));
vi.mock('../../secrets-vault/services/tool-secrets.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../secrets-vault/services/tool-secrets.api')>()),
  listToolSecrets: vi.fn(async () => []),
}));
vi.mock('../../library/services/plugins.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../library/services/plugins.api')>()),
  listPlugins: listPluginsMock,
}));
// The real hook needs the git context for its branch; the column only ever
// asks it to open a workspace path, which is the call these tests assert.
vi.mock('../../workspace/routing/kb-routes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workspace/routing/kb-routes')>()),
  useFileNav: () => ({
    openFile: vi.fn(),
    openLink: vi.fn(),
    openWorkspacePath: openWorkspacePathMock,
    closeFile: vi.fn(),
  }),
}));

const KB = 'kb';
const GUIDE = `${KB}/KnowledgeBase/How to get started.md`;

/** A workspace tree holding exactly `files` (workspace-relative paths). */
function treeOf(files: string[]): FileTreeEntry {
  const root: FileTreeEntry = { name: '', relativePath: '', type: 'directory', children: [] };
  for (const file of files) {
    const parts = file.split('/');
    let node = root;
    parts.forEach((name, i) => {
      const relativePath = parts.slice(0, i + 1).join('/');
      const isFile = i === parts.length - 1;
      let child = node.children!.find((c) => c.name === name);
      if (!child) {
        child = isFile
          ? { name, relativePath, type: 'file' }
          : { name, relativePath, type: 'directory', children: [] };
        node.children!.push(child);
      }
      node = child;
    });
  }
  return root;
}

const STARTER_TREE = [GUIDE, `${KB}/KnowledgeBase/.gitkeep`, `${KB}/Plugins/.gitkeep`];

function account(email: string, over: Partial<AccountSummary> = {}): AccountSummary {
  return {
    id: email,
    email,
    name: email,
    hasPassword: false,
    isEnvAdmin: false,
    isOwner: false,
    ownerCanBeDeleted: false,
    deactivatedAt: null,
    isSystem: false,
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function plugin(folder: string): PluginSummary {
  return {
    name: folder.split('/').pop()!,
    folders: [folder],
    canRead: true,
    canWrite: true,
    isOwner: true,
    skillCount: 0,
    toolCount: 0,
    owners: { roles: [], users: [] },
    writers: { roles: [], users: [] },
    readers: { roles: [], users: [], restricted: false },
    hasRequested: false,
    requestId: null,
  };
}

function adminValue(isAdmin: boolean): AdminContextValue {
  return {
    isAdmin,
    isAdminLoading: false,
    unreadCount: 0,
    lastSeen: null,
    markSeen: () => {},
    refresh: () => {},
  };
}

function LocationProbe() {
  return <div data-testid="pathname">{useLocation().pathname}</div>;
}

/** The router's `navigate`, handed out so a test can move the app around under the column. */
let navigateTo: NavigateFunction = () => {};
function NavigateHandle() {
  const navigate = useNavigate();
  useEffect(() => {
    navigateTo = navigate;
  }, [navigate]);
  return null;
}

function setViewportWidth(width: number): void {
  (window as typeof window & { happyDOM: { setInnerWidth(v: number): void } }).happyDOM.setInnerWidth(width);
}

type MountOptions = {
  admin?: boolean;
  onboardingDone?: boolean;
  /** The workspace's files; null while the tree has not loaded. */
  files?: string[] | null;
  openFilePath?: string | null;
  route?: string;
  createFile?: (relativePath: string, content?: string, options?: { ifAbsent?: boolean }) => Promise<void>;
  /** Mount the toolbar's command menu beside the column, as the app does. */
  withPalette?: boolean;
  /** The branch on screen; the default one (the test setup's) unless a test is about a draft. */
  workspaceBranch?: string | null;
  /**
   * The spaces the provider says. A deployment older than spaces, read, unless
   * said: its first repository's knowledge folder is a Knowledge space, which
   * is where New page writes on a page of no space (864690236).
   */
  spaces?: Partial<SpacesState>;
};

/** The default branch the test setup pins: where a starter pack lands. */
const DEFAULT_BRANCH = primaryBranch('target-company-state');

/** The column in every context it reads; `rerender` it to move the app's state under it. */
function columnUi({
  admin = false,
  onboardingDone = false,
  files = STARTER_TREE,
  openFilePath = null as string | null,
  route = '/knowledge',
  createFile = async () => {},
  withPalette = false,
  workspaceBranch = DEFAULT_BRANCH,
  spaces = {},
}: MountOptions = {}) {
  const auth = authValue({ user: sessionUser(onboardingDone) });
  const ui = (
    <MemoryRouter initialEntries={[route]}>
      <AuthContext.Provider value={auth}>
        <AdminContext.Provider value={adminValue(admin)}>
          <WorkspaceContext.Provider
            value={makeWorkspaceFixture({
              kbDirName: KB,
              fileTree: files ? treeOf(files) : null,
              openFilePath,
              createFile,
              workspaceBranch,
            })}
          >
            <SpacesContext.Provider
              value={{ spaces: firstSpaces(), personal: [], mayManage: false, loading: false, known: true, refresh: async () => {}, put: () => {}, ...spaces }}
            >
              <InviteDialogProvider>
                {withPalette && <SearchPalette compact />}
                <GetStartedColumn />
                <LocationProbe />
                <NavigateHandle />
              </InviteDialogProvider>
            </SpacesContext.Provider>
          </WorkspaceContext.Provider>
        </AdminContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
  return ui;
}

/**
 * Mount the column and let the question of where New page may write answer
 * (the list waits for it, so nothing is on screen before it does).
 */
async function mount(options: MountOptions = {}) {
  const ui = columnUi(options);
  const rendered = render(ui);
  await settle();
  return { ...rendered, ui };
}

/** Let pending requests answer: one macrotask runs every queued microtask. */
async function settle() {
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Longer than the write check's debounce (250 ms, private to the hook). */
const PAST_WRITE_CHECK_DEBOUNCE_MS = 300;

/** Wait past the write check's debounce, so a tree change has been asked about. */
async function settleRecheck() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, PAST_WRITE_CHECK_DEBOUNCE_MS));
  });
  await settle();
}

/** The checklist row titled `title`, or null when the column does not list it. */
function row(title: RegExp | string) {
  const column = screen.getByRole('complementary', { name: 'Get set up' });
  const heading = within(column).queryByText(title);
  return heading ? (heading.closest('li') as HTMLElement) : null;
}

const isDone = (title: RegExp | string) => within(row(title)!).queryByText('(done)') !== null;

/**
 * The signed-in user of the test at hand, one object per test and per
 * onboarding state, never mutated: what the app keeps per signed-in user
 * (the starter-pack answer) lives across a rerender, and never leaks into
 * the next test, which signs in afresh.
 */
type SessionUser = { id: string; email: string; name: string; onboardingDone: boolean };
let sessionUsers: Record<'done' | 'pending', SessionUser>;
const sessionUser = (onboardingDone: boolean) => sessionUsers[onboardingDone ? 'done' : 'pending'];

beforeEach(() => {
  resetOnboardingForTests();
  const juan = { id: 'u1', email: 'juan@bevel.software', name: 'Juan Viera' };
  sessionUsers = { done: { ...juan, onboardingDone: true }, pending: { ...juan, onboardingDone: false } };
  fetchStarterPacksMock.mockReset().mockResolvedValue({ offered: false, chosen: null, packs: [], chosenPack: null });
  setViewportWidth(1400);
  listAccountsMock.mockReset().mockResolvedValue([account('juan@bevel.software')]);
  listPluginsMock.mockReset().mockResolvedValue([]);
  openWorkspacePathMock.mockReset();
  fetchAgentConnectionMock.mockReset().mockResolvedValue({ connected: false });
  authFetchMock.mockClear();
  access.writable = new Set(['KnowledgeBase']);
  access.readable = new Set(['KnowledgeBase']);
  access.batch.mockReset().mockImplementation(async (_ws, paths, verb = 'write') => ({
    results: Object.fromEntries(paths.map((p) => [p, (verb === 'read' ? access.readable : access.writable).has(p)])),
  }));
});

/** The verb every access check so far asked: `read` on a draft, `write` anywhere else. */
const accessVerbsAsked = () => new Set(access.batch.mock.calls.map((c) => c[2] ?? 'write'));

/** Calls to the onboarding write — the one `markDone` makes. */
const doneWrites = () =>
  authFetchMock.mock.calls.filter((c) => (c as unknown[])[0] === '/api/auth/onboarding-done').length;

describe('GetStartedColumn: what a member sees', () => {
  it('lists the five member steps, hides the admin-only ones, and asks the server nothing', async () => {
    await mount();
    expect(screen.getByText('1 of 5')).toBeInTheDocument();
    expect(row('Create your workspace')).not.toBeNull();
    expect(row('Connect your agent')).not.toBeNull();
    expect(row('Read “How to get started”')).not.toBeNull();
    expect(row('Write your first page')).not.toBeNull();
    expect(row(/^Find or do anything with/)).not.toBeNull();
    expect(row('Choose where your knowledge lives')).toBeNull();
    expect(row('Create a plugin for your team')).toBeNull();
    expect(row('Invite your team')).toBeNull();
    expect(listAccountsMock).not.toHaveBeenCalled();
    expect(listPluginsMock).not.toHaveBeenCalled();
  });

  it('ticks "Connect your agent" from the server onboarding flag', async () => {
    await mount({ onboardingDone: true });
    expect(isDone('Connect your agent')).toBe(true);
    expect(isDone('Create your workspace')).toBe(true);
    expect(screen.getByText('2 of 5')).toBeInTheDocument();
  });

  it('sends "Connect" to the welcome page', async () => {
    await mount();
    await userEvent.click(within(row('Connect your agent')!).getByRole('button', { name: 'Connect' }));
    expect(screen.getByTestId('pathname')).toHaveTextContent(WELCOME_PATH);
  });

  it('opens the starter guide and ticks it', async () => {
    await mount();
    expect(isDone('Read “How to get started”')).toBe(false);
    await userEvent.click(within(row('Read “How to get started”')!).getByRole('button', { name: 'Open it' }));
    expect(openWorkspacePathMock).toHaveBeenCalledWith(GUIDE);
    expect(isDone('Read “How to get started”')).toBe(true);
  });

  it('ticks the guide when it is opened by any route, and remembers it', async () => {
    const { unmount } = await mount({ openFilePath: GUIDE });
    expect(isDone('Read “How to get started”')).toBe(true);
    unmount();
    await mount();
    expect(isDone('Read “How to get started”')).toBe(true);
  });

  it('leaves the guide step out when the knowledge base has no such page', async () => {
    await mount({ files: [`${KB}/KnowledgeBase/.gitkeep`] });
    expect(row('Read “How to get started”')).toBeNull();
    expect(screen.getByText('1 of 4')).toBeInTheDocument();
  });

  it('ticks "Write your first page" only for content other than the starter page', async () => {
    const { unmount } = await mount({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/access.md`] });
    await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalled());
    expect(isDone('Write your first page')).toBe(false);
    expect(
      within(row('Write your first page')!).getByText(
        'Start one here, or drop files into the file tree.',
      ),
    ).toBeInTheDocument();
    unmount();
    await mount({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/Product/Roadmap.md`] });
    // Ticked once the starter-pack answer is in (none chosen here).
    await waitFor(() => expect(isDone('Write your first page')).toBe(true));
  });

  it('"New page" creates Untitled.md in the Knowledge folder and opens it for editing', async () => {
    const createFile = vi.fn(async () => {});
    await mount({ createFile });
    await userEvent.click(within(row('Write your first page')!).getByRole('button', { name: 'New page' }));
    expect(createFile).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(openWorkspacePathMock).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled.md`, { edit: true });
  });

  it('"New page" takes the next free name when Untitled.md is taken', async () => {
    const createFile = vi.fn(async () => {});
    // Any page would already tick the step and hide the button, so what holds
    // the name here is an (otherwise empty) folder called `Untitled.md` and
    // `Untitled 2.md` — a name the tree has is taken, whatever it is.
    await mount({
      createFile,
      files: [
        ...STARTER_TREE,
        `${KB}/KnowledgeBase/Untitled.md/.gitkeep`,
        `${KB}/KnowledgeBase/Untitled 2.md/.gitkeep`,
      ],
    });
    await userEvent.click(within(row('Write your first page')!).getByRole('button', { name: 'New page' }));
    expect(createFile).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled 3.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(openWorkspacePathMock).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled 3.md`, { edit: true });
  });

  /**
   * The tree can be a moment behind: a page made elsewhere since it loaded
   * holds the name the column picked. The create is exclusive, so the
   * backend refuses (409) instead of replacing that page, and the column
   * moves on to the next name.
   */
  it('"New page" never overwrites: a name taken since the tree loaded moves on to the next', async () => {
    const taken = new Set([`${KB}/KnowledgeBase/Untitled.md`, `${KB}/KnowledgeBase/Untitled 2.md`]);
    const createFile = vi.fn(async (path: string) => {
      if (taken.has(path)) throw new WorkspaceApiError(409, `"${path}" already exists.`);
    });
    await mount({ createFile });
    await userEvent.click(within(row('Write your first page')!).getByRole('button', { name: 'New page' }));
    await waitFor(() =>
      expect(openWorkspacePathMock).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled 3.md`, { edit: true }),
    );
    expect(createFile.mock.calls.map((c) => c[0])).toEqual([
      `${KB}/KnowledgeBase/Untitled.md`,
      `${KB}/KnowledgeBase/Untitled 2.md`,
      `${KB}/KnowledgeBase/Untitled 3.md`,
    ]);
    expect(within(row('Write your first page')!).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('"New page" gives up after a few taken names, and says so on the step', async () => {
    const createFile = vi.fn(async (path: string) => {
      throw new WorkspaceApiError(409, `"${path}" already exists.`);
    });
    await mount({ createFile });
    await userEvent.click(within(row('Write your first page')!).getByRole('button', { name: 'New page' }));
    expect(await within(row('Write your first page')!).findByRole('alert')).toHaveTextContent(
      `Couldn’t create the page: "${KB}/KnowledgeBase/Untitled 5.md" already exists.`,
    );
    expect(createFile).toHaveBeenCalledTimes(5);
    expect(openWorkspacePathMock).not.toHaveBeenCalled();
  });

  // Mid-switch, the URL names the destination branch while the workspace on
  // screen (and `createFile`) is still the branch being left; a page made in
  // that gap would land on the old branch and open on the new one, nowhere.
  // The column reads where a page goes from `useCreatePage` (864690236), which
  // names no place until the workspace on screen is the branch the address
  // names: the step offers no New page meanwhile, rather than one that refuses.
  it('"New page" creates nothing while the workspace on screen is not the branch the URL names', async () => {
    const createFile = vi.fn(async () => {});
    await mount({ createFile, route: '/knowledge/KnowledgeBase?draft=alice%2Fdraft' });
    expect(screen.queryByRole('button', { name: 'New page' })).toBeNull();
    expect(createFile).not.toHaveBeenCalled();
    expect(openWorkspacePathMock).not.toHaveBeenCalled();
  });

  // A protected branch's gate refuses with 403 too; the fresh access check
  // still says the folder may be written, so the refusal is said as it was.
  it('"New page" goes quietly when a refusal is not about the folder: the check still says it may be written', async () => {
    const createFile = vi.fn(async () => {
      throw new WorkspaceApiError(403, 'Branch "main" is protected — writing is not allowed.');
    });
    const { rerender } = await mount({ createFile });
    await userEvent.click(within(row('Write your first page')!).getByRole('button', { name: 'New page' }));
    await waitFor(() => expect(row('Write your first page')).toBeNull());
    expect(createFile).toHaveBeenCalledTimes(1);
    expect(access.batch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/protected|not allowed|permission|Eligible/)).not.toBeInTheDocument();
    // It stays gone through a later tree change on the same branch.
    // A folder, not a page: a page would tick the step and hide it on its own.
    const later = [...STARTER_TREE, `${KB}/KnowledgeBase/Notes/.gitkeep`];
    rerender(columnUi({ createFile, files: later }));
    await settleRecheck();
    expect(row('Write your first page')).toBeNull();
    // A switch away and back lifts it: the branch is asked about afresh.
    rerender(columnUi({ createFile, files: later, workspaceBranch: primaryBranch('alice/draft') }));
    await settle();
    rerender(columnUi({ createFile, files: later }));
    await settle();
    expect(row('Write your first page')).not.toBeNull();
  });

  it('"New page" says "Creating…" while it works, and says why it failed on the step', async () => {
    let refuse!: (err: Error) => void;
    const createFile = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          refuse = reject;
        }),
    );
    await mount({ createFile });
    await userEvent.click(within(row('Write your first page')!).getByRole('button', { name: 'New page' }));
    expect(within(row('Write your first page')!).getByRole('button', { name: 'Creating…' })).toBeDisabled();

    await act(async () => {
      refuse(new Error('The server did not answer.'));
    });
    expect(within(row('Write your first page')!).getByRole('alert')).toHaveTextContent(
      'Couldn’t create the page: The server did not answer.',
    );
    expect(within(row('Write your first page')!).getByRole('button', { name: 'New page' })).toBeEnabled();
    expect(openWorkspacePathMock).not.toHaveBeenCalled();
    expect(isDone('Write your first page')).toBe(false);
  });
});

/**
 * New page writes where the person may write: the top of Knowledge when they
 * may (admins), else the folder of the page on screen, else the first folder
 * they may write in file tree order — and someone who may write nowhere is
 * not shown the step at all.
 */
describe('GetStartedColumn: where New page writes', () => {
  const SALES = `${KB}/KnowledgeBase/Sales`;
  const SUPPORT = `${KB}/KnowledgeBase/Support`;
  const PRODUCT = `${KB}/KnowledgeBase/Product`;
  const FOLDERS_TREE = [
    ...STARTER_TREE,
    `${PRODUCT}/.gitkeep`,
    `${SALES}/.gitkeep`,
    `${SALES}/Team/.gitkeep`,
    `${SUPPORT}/.gitkeep`,
  ];
  const STEP = 'Write your first page';
  const newPage = () => within(row(STEP)!).getByRole('button', { name: 'New page' });

  it('leaves the step out for someone who may write no Knowledge folder, and counts without it', async () => {
    access.writable = new Set();
    await mount({ files: FOLDERS_TREE });
    expect(row(STEP)).toBeNull();
    // Workspace, agent, guide, command menu: one fewer than with the step.
    expect(screen.getByText('1 of 4')).toBeInTheDocument();
    expect(row('Connect your agent')).not.toBeNull();
  });

  it('completes the list without the step', async () => {
    access.writable = new Set();
    window.localStorage.setItem('bevel.onboarding.commandMenuOpened.juan@bevel.software', '1');
    await mount({ onboardingDone: true, openFilePath: GUIDE });
    expect(await screen.findByRole('heading', { name: 'You’re set up' })).toBeInTheDocument();
  });

  it('shows nothing until it knows, so the step never appears and then vanishes', async () => {
    let answer!: (a: { results: Record<string, boolean> }) => void;
    access.batch.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const seen: boolean[] = [];
    const observer = new MutationObserver(() => seen.push(screen.queryByText(STEP) !== null));
    observer.observe(document.body, { childList: true, subtree: true });
    await mount({ files: FOLDERS_TREE });
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
    await act(async () => answer({ results: {} }));
    await settle();
    observer.disconnect();
    expect(screen.getByRole('complementary', { name: 'Get set up' })).toBeInTheDocument();
    expect(row(STEP)).toBeNull();
    expect(seen).not.toContain(true);
  });

  it('hides the step while the check fails, for an admin too', async () => {
    access.batch.mockRejectedValue(new Error('HTTP 500'));
    await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(row(STEP)).toBeNull();
  });

  it('creates the page at the top of Knowledge for an admin, even with a page open in another folder they may write', async () => {
    access.writable = new Set(['KnowledgeBase', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    await mount({ admin: true, createFile, files: FOLDERS_TREE, openFilePath: `${SUPPORT}/FAQ.md` });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(openWorkspacePathMock).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled.md`, { edit: true });
  });

  it('otherwise uses the first folder they may write, in file tree order', async () => {
    access.writable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE });
    // The step reads as today, wording and all.
    expect(within(row(STEP)!).getByText('Start one here, or drop files into the file tree.')).toBeInTheDocument();
    expect(within(row(STEP)!).getByText('Connect your agent and it can write pages for you.')).toBeInTheDocument();
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${SALES}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(openWorkspacePathMock).toHaveBeenCalledWith(`${SALES}/Untitled.md`, { edit: true });
    // One question for the lot: the top, then every folder in tree order.
    expect(access.batch.mock.calls[0]![1]).toEqual([
      'KnowledgeBase',
      'KnowledgeBase/Product',
      'KnowledgeBase/Sales',
      'KnowledgeBase/Sales/Team',
      'KnowledgeBase/Support',
    ]);
  });

  it('prefers the folder of the page on screen when they may write it', async () => {
    access.writable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE, openFilePath: `${SUPPORT}/FAQ.md` });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
  });

  it('passes over the folder on screen when they may not write it', async () => {
    access.writable = new Set(['KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE, openFilePath: `${PRODUCT}/Roadmap.md` });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
  });

  it('finds a folder nested inside one they may only read', async () => {
    access.writable = new Set(['KnowledgeBase/Sales/Team']);
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${SALES}/Team/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
  });

  it('brings the step once a folder shared later shows in the tree, without a remount', async () => {
    access.writable = new Set();
    const { rerender } = await mount();
    expect(row(STEP)).toBeNull();
    // An admin shares Sales: the tree now shows it, and it may be written.
    access.writable = new Set(['KnowledgeBase/Sales']);
    rerender(columnUi({ files: [...STARTER_TREE, `${SALES}/.gitkeep`] }));
    await settleRecheck();
    expect(row(STEP)).not.toBeNull();
    expect(screen.getByText('1 of 5')).toBeInTheDocument();
  });

  it('shows the step with the list for someone who may write only a folder below, asking once the tree is in', async () => {
    access.writable = new Set(['KnowledgeBase/Sales/Team']);
    const { rerender } = await mount({ files: null });
    expect(access.batch).not.toHaveBeenCalled();
    rerender(columnUi({ files: FOLDERS_TREE }));
    // No debounce to wait out: the first answer for this workspace is asked at once.
    await settle();
    expect(row(STEP)).not.toBeNull();
    expect(access.batch).toHaveBeenCalledTimes(1);
    expect(access.batch.mock.calls[0]![1]).toContain('KnowledgeBase/Sales/Team');
  });

  it('asks again before writing when the page on screen changed since the last answer', async () => {
    access.writable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    const { rerender } = await mount({ createFile, files: FOLDERS_TREE, openFilePath: `${SALES}/Leads.md` });
    // Straight to Support and New page, inside the debounce: the answer on hand is Sales's.
    rerender(columnUi({ createFile, files: FOLDERS_TREE, openFilePath: `${SUPPORT}/FAQ.md` }));
    await userEvent.click(newPage());
    await waitFor(() => expect(createFile).toHaveBeenCalled());
    expect(createFile).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(createFile).toHaveBeenCalledTimes(1);
  });

  it('asks again before writing after a switch of branch, not writing where the last branch allowed', async () => {
    access.writable = new Set(['KnowledgeBase/Sales']);
    const createFile = vi.fn(async () => {});
    const { rerender } = await mount({ createFile, files: FOLDERS_TREE });
    access.writable = new Set(['KnowledgeBase/Support']);
    // Every answer for the new branch — the switch's own check and the one
    // New page asks before writing — is held until the test lets it through.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = access.batch.getMockImplementation()!;
    access.batch.mockImplementation(async (ws, paths, verb) => {
      await gate;
      return real(ws, paths, verb);
    });
    // The other protected branch: a draft asks about reading instead.
    rerender(columnUi({ createFile, files: FOLDERS_TREE, workspaceBranch: primaryBranch('current-company-state') }));
    await userEvent.click(newPage());
    await settle();
    // The answer on hand still says Sales, but it was for the other branch: nothing is written yet.
    expect(createFile).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(createFile).toHaveBeenCalled());
    expect(createFile).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(createFile).toHaveBeenCalledTimes(1);
  });

  it('on a draft branch writes at the top of Knowledge for anyone who can read it, asking no write check', async () => {
    // Writes nothing on the protected branches — but a draft takes any
    // reader's write, as the server's read-before-write gate does.
    access.writable = new Set();
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE, workspaceBranch: primaryBranch('alice/draft') });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(access.batch.mock.calls[0]![1]).toContain('KnowledgeBase');
    expect(accessVerbsAsked()).toEqual(new Set(['read']));
  });

  // Local Testing at db782b2f: the tree shows Knowledge because Product is
  // shared with John, yet the top itself is not readable, and the server
  // refused KnowledgeBase/Untitled.md ("You don't have read access").
  it('on a draft branch passes over a top of Knowledge shown only for a folder inside it', async () => {
    access.writable = new Set();
    access.readable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE, workspaceBranch: primaryBranch('alice/draft') });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${SALES}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
    expect(createFile).toHaveBeenCalledTimes(1);
    expect(accessVerbsAsked()).toEqual(new Set(['read']));
  });

  it('on a draft branch prefers the folder of the page on screen when they may read it', async () => {
    access.readable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async () => {});
    await mount({ createFile, files: FOLDERS_TREE, workspaceBranch: primaryBranch('alice/draft'), openFilePath: `${SUPPORT}/FAQ.md` });
    await userEvent.click(newPage());
    expect(createFile).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true });
  });

  // Mia at db782b2f: shown the step on a draft where she reads nothing in
  // Knowledge; a click was refused and the step vanished.
  it('on a draft branch leaves the step out for someone who may read no Knowledge folder', async () => {
    access.readable = new Set();
    await mount({ files: FOLDERS_TREE, workspaceBranch: primaryBranch('alice/draft') });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(row(STEP)).toBeNull();
    expect(screen.getByText('1 of 4')).toBeInTheDocument();
  });

  it('on a draft branch offers nothing when the tree shows no Knowledge folder, asking nothing', async () => {
    await mount({ files: [`${KB}/Skills/.gitkeep`], workspaceBranch: primaryBranch('alice/draft') });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(row(STEP)).toBeNull();
    expect(access.batch).not.toHaveBeenCalled();
  });

  it('a refusal whose recheck answers after a switch of branch withdraws nothing there or back', async () => {
    access.writable = new Set(['KnowledgeBase/Sales']);
    let release!: () => void;
    let held = false;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = access.batch.getMockImplementation()!;
    access.batch.mockImplementation(async (ws, paths, verb) => {
      if (held) await gate;
      return real(ws, paths, verb);
    });
    const createFile = vi.fn(async (path: string) => {
      // Refused although the check keeps saying Sales may be written; the
      // check that would withdraw New page is held past a switch.
      held = true;
      throw new WorkspaceApiError(403, `You don't have permission to write to "${path}". Eligible: Admin.`);
    });
    const { rerender } = await mount({ createFile, files: FOLDERS_TREE });
    await userEvent.click(newPage());
    await settle();
    rerender(columnUi({ createFile, files: FOLDERS_TREE, workspaceBranch: primaryBranch('current-company-state') }));
    await act(async () => release());
    await settle();
    // The withdrawal was for the branch left behind: the one on screen keeps New page…
    expect(row(STEP)).not.toBeNull();
    // …and so does the branch it was for, once the person comes back.
    rerender(columnUi({ createFile, files: FOLDERS_TREE }));
    await settle();
    expect(row(STEP)).not.toBeNull();
    expect(screen.queryByText(/Eligible|permission/)).not.toBeInTheDocument();
  });

  it('a refused write asks again and moves to the next folder they may write, with no permission text', async () => {
    access.writable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async (path: string) => {
      if (path.startsWith(`${SALES}/`)) {
        // Sales was taken away since the check.
        access.writable = new Set(['KnowledgeBase/Support']);
        throw new WorkspaceApiError(
          403,
          'You don\'t have permission to write to "KnowledgeBase/Sales/Untitled.md". Eligible: Admin.',
        );
      }
    });
    await mount({ createFile, files: FOLDERS_TREE });
    await userEvent.click(newPage());
    await waitFor(() =>
      expect(openWorkspacePathMock).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, { edit: true }),
    );
    expect(createFile.mock.calls.map((c) => c[0])).toEqual([`${SALES}/Untitled.md`, `${SUPPORT}/Untitled.md`]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/Eligible|permission/)).not.toBeInTheDocument();
  });

  it('a refused write with nowhere left removes the step, with no permission text', async () => {
    access.writable = new Set(['KnowledgeBase/Sales']);
    const createFile = vi.fn(async () => {
      access.writable = new Set();
      throw new WorkspaceApiError(
        403,
        'You don\'t have permission to write to "KnowledgeBase/Sales/Untitled.md". Eligible: Admin.',
      );
    });
    await mount({ createFile, files: FOLDERS_TREE });
    await userEvent.click(newPage());
    await waitFor(() => expect(row(STEP)).toBeNull());
    expect(createFile).toHaveBeenCalledTimes(1);
    expect(openWorkspacePathMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/Eligible|permission/)).not.toBeInTheDocument();
  });

  it('a fallback write refused too asks again once more and moves on, with no permission text', async () => {
    access.writable = new Set(['KnowledgeBase/Product', 'KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const refuse = (path: string) =>
      new WorkspaceApiError(403, `You don't have permission to write to "${path}". Eligible: Admin.`);
    const createFile = vi.fn(async (path: string) => {
      // Product, then Sales, are taken away between the check and the write.
      if (path.startsWith(`${PRODUCT}/`)) {
        access.writable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
        throw refuse(path);
      }
      if (path.startsWith(`${SALES}/`)) {
        access.writable = new Set(['KnowledgeBase/Support']);
        throw refuse(path);
      }
    });
    await mount({ createFile, files: FOLDERS_TREE });
    await userEvent.click(newPage());
    await waitFor(() =>
      expect(openWorkspacePathMock).toHaveBeenCalledWith(`${SUPPORT}/Untitled.md`, { edit: true }),
    );
    expect(createFile.mock.calls.map((c) => c[0])).toEqual([
      `${PRODUCT}/Untitled.md`,
      `${SALES}/Untitled.md`,
      `${SUPPORT}/Untitled.md`,
    ]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/Eligible|permission/)).not.toBeInTheDocument();
  });

  it('a fallback write refused where the check still allows it removes the step, with no permission text', async () => {
    access.writable = new Set(['KnowledgeBase/Sales', 'KnowledgeBase/Support']);
    const createFile = vi.fn(async (path: string) => {
      if (path.startsWith(`${SALES}/`)) access.writable = new Set(['KnowledgeBase/Support']);
      // Support is refused although the check keeps saying it may be written.
      throw new WorkspaceApiError(403, `You don't have permission to write to "${path}". Eligible: Admin.`);
    });
    await mount({ createFile, files: FOLDERS_TREE });
    await userEvent.click(newPage());
    await waitFor(() => expect(row(STEP)).toBeNull());
    expect(createFile.mock.calls.map((c) => c[0])).toEqual([`${SALES}/Untitled.md`, `${SUPPORT}/Untitled.md`]);
    expect(openWorkspacePathMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/Eligible|permission/)).not.toBeInTheDocument();
  });

  it('names the folder in the agent’s request when the page goes below the top of Knowledge', async () => {
    access.writable = new Set(['KnowledgeBase/Sales']);
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount({ files: FOLDERS_TREE });
    const ask = await within(row(STEP)!).findByRole('link', { name: 'Ask Claude to write it' });
    const inSales = FIRST_PAGE_PROMPT.replace('write a page in Knowledge', 'write a page in Knowledge/Sales');
    expect(inSales).toContain('write a page in Knowledge/Sales about our company');
    expect(ask).toHaveAttribute('href', claudePromptUrl(inSales));
  });

  it('leaves an admin’s request as it was', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount({ admin: true, files: FOLDERS_TREE });
    const ask = await within(row(STEP)!).findByRole('link', { name: 'Ask Claude to write it' });
    expect(ask).toHaveAttribute('href', claudePromptUrl(FIRST_PAGE_PROMPT));
  });

  it('offers no Create new page in the command menu, and C does nothing, when there is nowhere to write', async () => {
    access.writable = new Set();
    const createFile = vi.fn(async () => {});
    const user = userEvent.setup();
    const { rerender } = await mount({ withPalette: true, createFile, files: STARTER_TREE });
    await user.keyboard('c');
    expect(createFile).not.toHaveBeenCalled();
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('option', { name: /^Create new page/ })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Connect your agent' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    // A folder shared later brings the command, and its key, too.
    access.writable = new Set(['KnowledgeBase/Sales']);
    rerender(columnUi({ withPalette: true, createFile, files: [...STARTER_TREE, `${SALES}/.gitkeep`] }));
    await settleRecheck();
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('option', { name: /^Create new page/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.keyboard('c');
    await waitFor(() =>
      expect(createFile).toHaveBeenCalledWith(`${SALES}/Untitled.md`, '# Untitled\n\n', { ifAbsent: true }),
    );
  });
});

/**
 * The agent-connection answer, asked once: it ticks "Connect your agent" for
 * someone who connected without ever opening the welcome page (and concludes
 * the onboarding for them), and it is what puts the one-click prompt on
 * "Write your first page".
 */
describe('GetStartedColumn: a connected agent', () => {
  it('ticks "Connect your agent" from the endpoint, and concludes the onboarding once', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount();
    await waitFor(() => expect(isDone('Connect your agent')).toBe(true));
    expect(doneWrites()).toBe(1);
    await act(async () => {});
    expect(doneWrites()).toBe(1);
  });

  it('asks once, not on a timer', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(fetchAgentConnectionMock).toHaveBeenCalledTimes(1);
      expect(isDone('Connect your agent')).toBe(false);
      expect(doneWrites()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Connecting somewhere else — another window, the External agent access
   * page — still ticks the list: it asks again when the person comes back to
   * the tab, though not more than once in a while.
   */
  it('asks again when you come back to the tab, at most once in a while', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchAgentConnectionMock).toHaveBeenCalledTimes(1);
      // Straight back: too soon to ask again.
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(fetchAgentConnectionMock).toHaveBeenCalledTimes(1);

      fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(AGENT_RECHECK_MS);
      });
      expect(fetchAgentConnectionMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchAgentConnectionMock).toHaveBeenCalledTimes(2);
      expect(isDone('Connect your agent')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not conclude again for an account the server already concluded', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount({ onboardingDone: true });
    await waitFor(() => expect(row('Write your first page')).not.toBeNull());
    await act(async () => {});
    expect(doneWrites()).toBe(0);
  });

  it('asks nothing once the column was closed', async () => {
    window.localStorage.setItem('bevel.onboarding.setupDismissed.juan@bevel.software', '1');
    await mount();
    await act(async () => {});
    expect(fetchAgentConnectionMock).not.toHaveBeenCalled();
  });

  it('keeps the one-click prompt out of "Write your first page" until an agent is connected', async () => {
    await mount();
    await act(async () => {});
    const page = row('Write your first page')!;
    expect(within(page).queryByRole('link', { name: 'Ask Claude to write it' })).not.toBeInTheDocument();
    expect(within(page).queryByRole('link', { name: 'Open in ChatGPT' })).not.toBeInTheDocument();
    expect(within(page).queryByRole('button', { name: 'Copy prompt' })).not.toBeInTheDocument();
    expect(within(page).getByRole('button', { name: 'New page' })).toBeInTheDocument();
    expect(within(page).getByText('Connect your agent and it can write pages for you.')).toBeInTheDocument();
  });

  it('offers "Ask Claude to write it" first once connected, keeping New page beside it', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount();
    const ask = await within(row('Write your first page')!).findByRole('link', { name: 'Ask Claude to write it' });
    expect(ask).toHaveAttribute('href', claudePromptUrl(FIRST_PAGE_PROMPT));
    expect(ask).toHaveAttribute('target', '_blank');
    expect(ask).toHaveAttribute('rel', 'noopener noreferrer');

    const page = row('Write your first page')!;
    const chatGpt = within(page).getByRole('link', { name: 'Open in ChatGPT' });
    expect(chatGpt).toHaveAttribute('href', chatGptPromptUrl(FIRST_PAGE_PROMPT));
    expect(chatGpt).toHaveAttribute('target', '_blank');
    expect(chatGpt).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(page).getByRole('button', { name: 'New page' })).toBeInTheDocument();
    expect(within(page).queryByText('Connect your agent and it can write pages for you.')).not.toBeInTheDocument();
  });

  /**
   * A team that chose a starter pack gets the pack's own request, and the
   * pack's pages — placeholders until someone fills one in — do not count as
   * the first page.
   */
  /**
   * A pack lands in spaces of its own (D126): its pages are not in the tree
   * on screen, and whether anyone wrote a page in its Knowledge space is the
   * server's answer (`chosenPack.written`).
   */
  describe('after a starter pack', () => {
    const SALES_PAGES = ['Sales/Customers.md', 'Sales/Pricing.md'];
    const SALES_PROMPT = 'Using our Hexis knowledge base, fill in the Customers page.';
    const chosen = (written: boolean, space: string | null = 'Sales'): StarterPacksAnswer => ({
      offered: false,
      chosen: 'sales',
      packs: [],
      chosenPack: {
        id: 'sales',
        name: 'Sales',
        firstPagePrompt: `${SALES_PROMPT}\n`,
        space,
        starterPages: space === null ? [] : written ? [SALES_PAGES[1]!] : SALES_PAGES,
        written,
      },
    });

    it("asks the agent with the pack's prompt", async () => {
      fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
      fetchStarterPacksMock.mockResolvedValue(chosen(false));
      await mount();
      const page = row('Write your first page')!;
      await waitFor(() =>
        expect(within(page).getByRole('link', { name: 'Ask Claude to write it' })).toHaveAttribute(
          'href',
          claudePromptUrl(SALES_PROMPT),
        ),
      );
      expect(within(page).getByRole('link', { name: 'Open in ChatGPT' })).toHaveAttribute(
        'href',
        chatGptPromptUrl(SALES_PROMPT),
      );
    });

    it('leaves the step open while nobody wrote in the pack\'s space, and ticks it from the server\'s answer once somebody did', async () => {
      fetchStarterPacksMock.mockResolvedValue(chosen(false));
      const { rerender } = await mount();
      await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalledTimes(1));
      expect(isDone('Write your first page')).toBe(false);

      // Somebody fills in Customers: the tree is fetched again, and the
      // server says the pack's space has a written page.
      fetchStarterPacksMock.mockResolvedValue(chosen(true));
      rerender(columnUi({ files: [...STARTER_TREE] }));
      await waitFor(() => expect(isDone('Write your first page')).toBe(true));
      expect(fetchStarterPacksMock).toHaveBeenCalledTimes(2);
    });

    it('ticks at once when the server already says the pack\'s space has a written page, whatever the tree on screen holds', async () => {
      fetchStarterPacksMock.mockResolvedValue(chosen(true));
      await mount();
      await waitFor(() => expect(isDone('Write your first page')).toBe(true));
    });

    it("judges a pack with a space by the server alone: a page in the first repository's folder does not tick it", async () => {
      fetchStarterPacksMock.mockResolvedValue(chosen(false));
      await mount({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/Ours.md`] });
      await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalled());
      await act(async () => {});
      expect(isDone('Write your first page')).toBe(false);
    });

    it('keeps the generic prompt when the team skipped', async () => {
      fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
      fetchStarterPacksMock.mockResolvedValue({ offered: false, chosen: 'none', packs: [], chosenPack: null });
      await mount();
      const ask = await within(row('Write your first page')!).findByRole('link', { name: 'Ask Claude to write it' });
      await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalled());
      expect(ask).toHaveAttribute('href', claudePromptUrl(FIRST_PAGE_PROMPT));
    });

    it('does not tick the step before the answer is in', async () => {
      let answer!: (a: StarterPacksAnswer) => void;
      fetchStarterPacksMock.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      await mount();
      await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalled());
      expect(isDone('Write your first page')).toBe(false);
      answer(chosen(false));
      // Still open: nobody wrote in the pack's space.
      await act(async () => {});
      expect(isDone('Write your first page')).toBe(false);
    });

    it('asks no more once the pack\'s space is gone: the step reads the tree on screen', async () => {
      fetchStarterPacksMock.mockResolvedValue(chosen(false, null));
      const { rerender } = await mount();
      await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalledTimes(1));
      expect(isDone('Write your first page')).toBe(false);
      rerender(columnUi({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/Ours.md`] }));
      await waitFor(() => expect(isDone('Write your first page')).toBe(true));
      expect(fetchStarterPacksMock).toHaveBeenCalledTimes(1);
    });

    it('asks again for a tree change that lands while the previous answer is still on its way', async () => {
      const resolvers: ((a: StarterPacksAnswer) => void)[] = [];
      fetchStarterPacksMock.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
      const files = [...STARTER_TREE];
      const { rerender } = await mount({ files });
      await waitFor(() => expect(resolvers).toHaveLength(1));
      resolvers[0]!(chosen(false));
      await waitFor(() => expect(isDone('Write your first page')).toBe(false));

      // Two tree changes in a row: the first starts a request, the second
      // lands while it is out. One more request follows, and it is that one
      // which reports the page written.
      rerender(columnUi({ files: [...files] }));
      await waitFor(() => expect(resolvers).toHaveLength(2));
      rerender(columnUi({ files: [...files] }));
      resolvers[1]!(chosen(false));
      await waitFor(() => expect(resolvers).toHaveLength(3));
      resolvers[2]!(chosen(true));
      await waitFor(() => expect(isDone('Write your first page')).toBe(true));
    });
  });

  it('leads with "Ask ChatGPT to write it" for a ChatGPT connection, Claude quiet beside Copy prompt', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'ChatGPT', kind: 'agent' });
    await mount();
    const ask = await within(row('Write your first page')!).findByRole('link', { name: 'Ask ChatGPT to write it' });
    expect(ask).toHaveAttribute('href', chatGptPromptUrl(FIRST_PAGE_PROMPT));
    const page = row('Write your first page')!;
    expect(within(page).getByRole('link', { name: 'Open in Claude' })).toHaveAttribute(
      'href',
      claudePromptUrl(FIRST_PAGE_PROMPT),
    );
    expect(within(page).getByRole('button', { name: 'Copy prompt' })).toBeInTheDocument();
    expect(within(page).queryByRole('link', { name: 'Ask Claude to write it' })).not.toBeInTheDocument();
    expect(within(page).queryByText(/Paste it into/)).not.toBeInTheDocument();
  });

  it('leads with Copy prompt for an agent no link opens, and says where to paste it', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude Code · local server on LAPTOP-1', kind: 'agent' });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      await mount();
      const copy = await within(row('Write your first page')!).findByRole('button', { name: 'Copy prompt' });
      const page = row('Write your first page')!;
      expect(within(page).getByText('Paste it into Claude Code.')).toBeInTheDocument();
      expect(within(page).getByRole('link', { name: 'Open in Claude' })).toBeInTheDocument();
      expect(within(page).getByRole('link', { name: 'Open in ChatGPT' })).toBeInTheDocument();
      expect(within(page).queryByRole('link', { name: /to write it/ })).not.toBeInTheDocument();
      expect(within(page).getByRole('button', { name: 'New page' })).toBeInTheDocument();
      await userEvent.click(copy);
      expect(writeText).toHaveBeenCalledWith(FIRST_PAGE_PROMPT);
      expect(within(row('Write your first page')!).getByRole('status')).toHaveTextContent('Prompt copied');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('leads with Copy prompt for a connection key, whatever its label says', async () => {
    // A key's label is free text: "ChatGPT CLI" names the key, not an app
    // that a chatgpt.com link would reach.
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'ChatGPT CLI', kind: 'key' });
    await mount();
    const page = await waitFor(() => {
      const r = row('Write your first page')!;
      within(r).getByRole('button', { name: 'Copy prompt' });
      return r;
    });
    expect(within(page).queryByRole('link', { name: /to write it/ })).not.toBeInTheDocument();
    expect(within(page).getByText('Paste it into your agent.')).toBeInTheDocument();
  });

  it('says "your agent" when the connection has no name to offer', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Unnamed agent', kind: 'agent' });
    await mount();
    expect(await within(row('Write your first page')!).findByText('Paste it into your agent.')).toBeInTheDocument();
  });

  it('copies the prompt and says so', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      await mount();
      const copy = await within(row('Write your first page')!).findByRole('button', { name: 'Copy prompt' });
      await userEvent.click(copy);
      expect(writeText).toHaveBeenCalledWith(FIRST_PAGE_PROMPT);
      expect(within(row('Write your first page')!).getByRole('status')).toHaveTextContent('Prompt copied');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('ticks the page step by itself when the agent’s page lands, whoever wrote it', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/About us.md`] });
    await waitFor(() => expect(isDone('Connect your agent')).toBe(true));
    expect(isDone('Write your first page')).toBe(true);
    expect(screen.queryByRole('link', { name: 'Ask Claude to write it' })).not.toBeInTheDocument();
  });
});

describe('GetStartedColumn: what an admin sees', () => {
  // Nobody chooses where the knowledge lives any more (D127): that step is gone.
  it('lists all seven steps, with no step about where the knowledge lives', async () => {
    await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(screen.getByText('1 of 7')).toBeInTheDocument();
    expect(row('Choose where your knowledge lives')).toBeNull();
    expect(isDone('Create a plugin for your team')).toBe(false);
    expect(isDone('Invite your team')).toBe(false);
  });

  it('ticks the plugin step for a team plugin, not a personal shelf', async () => {
    listPluginsMock.mockResolvedValue([plugin('Plugins/personal-juan')]);
    const { unmount } = await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(isDone('Create a plugin for your team')).toBe(false);
    unmount();

    listPluginsMock.mockResolvedValue([plugin('Plugins/GTM')]);
    await mount({ admin: true });
    await waitFor(() => expect(isDone('Create a plugin for your team')).toBe(true));
  });

  // FAULT (old-layout hunt, by space). `isTeamPlugin` (components/GetStartedColumn.tsx:80)
  // asks `isPersonalPluginDir` of the plugin's folder, which reads a first
  // segment `Plugins` as the old plugins root. In a new deployment a Skills &
  // Tools space a person named "Plugins" has catalogue folders `Plugins/<folder>`,
  // so its team plugin in a folder `personal-finance` reads as a personal
  // shelf. Rendered: the step stays undone. Same class as F3 and F7.
  it.fails('ticks the plugin step for a plugin of a space named Plugins in a folder called personal-finance', async () => {
    const tools = spaceFixture({ id: 'tools', app: 'skills', name: 'Plugins', repositoryKey: 'team-tools', defaultBranch: '~team-tools~main', folder: '' });
    configureSpaces([tools]);
    listPluginsMock.mockResolvedValue([plugin('Plugins/personal-finance')]);
    await mount({ admin: true, spaces: { spaces: [tools] } });
    await waitFor(() => expect(isDone('Create a plugin for your team')).toBe(true));
  });

  it('ticks the invite step for a second person, never for a system account', async () => {
    listAccountsMock.mockResolvedValue([
      account('juan@bevel.software'),
      account('recovery-bot@bevel.local', { isSystem: true }),
    ]);
    const { unmount } = await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(isDone('Invite your team')).toBe(false);
    unmount();

    listAccountsMock.mockResolvedValue([account('juan@bevel.software'), account('ana@bevel.software')]);
    await mount({ admin: true });
    await waitFor(() => expect(isDone('Invite your team')).toBe(true));
  });

  it('does not count a switched-off account as a teammate', async () => {
    listAccountsMock.mockResolvedValue([
      account('juan@bevel.software'),
      account('ana@bevel.software', { deactivatedAt: '2026-09-01T00:00:00Z' }),
    ]);
    await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(isDone('Invite your team')).toBe(false);
  });

  /**
   * The plugin question is asked on entering Skills & Tools and when this tab
   * creates a plugin — not on every move between Library pages.
   */
  it('asks for plugins again on entering Skills & Tools and on a plugin created, not on every Library page', async () => {
    await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    expect(listPluginsMock).toHaveBeenCalledTimes(1);

    await act(async () => navigateTo('/skills-and-tools'));
    await waitFor(() => expect(listPluginsMock).toHaveBeenCalledTimes(2));
    await act(async () => navigateTo('/skills-and-tools/owned'));
    await act(async () => navigateTo('/skills-and-tools/plugins/GTM'));
    expect(listPluginsMock).toHaveBeenCalledTimes(2);

    listPluginsMock.mockResolvedValue([plugin('Plugins/GTM')]);
    act(() => notePluginCreated());
    await waitFor(() => expect(isDone('Create a plugin for your team')).toBe(true));
    expect(listPluginsMock).toHaveBeenCalledTimes(3);

    // Found is final: leaving and coming back asks nothing more.
    await act(async () => navigateTo('/workspace'));
    await act(async () => navigateTo('/skills-and-tools'));
    expect(listPluginsMock).toHaveBeenCalledTimes(3);
  });

  it('opens the invite dialog from the invite step', async () => {
    await mount({ admin: true });
    await screen.findByRole('complementary', { name: 'Get set up' });
    await userEvent.click(within(row('Invite your team')!).getByRole('button', { name: 'Invite people' }));
    expect(screen.getByRole('dialog', { name: 'Invite your team' })).toBeInTheDocument();
  });

});

/**
 * A new deployment, which has no Knowledge space (D114, b34e9d7a8): on a page
 * of no space there is nowhere to write a page, and the column draws without
 * the step, rather than waiting for an answer nobody asks for.
 */
describe('GetStartedColumn: no Knowledge space', () => {
  it('draws on the Knowledge home without the "Write your first page" step', async () => {
    await mount({ files: [`${KB}/access.md`], spaces: { spaces: [], known: true } });
    expect(await screen.findByRole('complementary', { name: 'Get set up' })).toBeInTheDocument();
    expect(row('Create your workspace')).not.toBeNull();
    expect(row('Write your first page')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New page' })).toBeNull();
  });
});

/**
 * Finishing the list is a moment, not a disappearance: the column says
 * "You're set up" — when the last tick lands, or on arrival for a list that
 * was finished and never celebrated — and goes for good once that is closed.
 */
describe('GetStartedColumn: all done', () => {
  const WITH_PAGE = [...STARTER_TREE, `${KB}/KnowledgeBase/Notes.md`];
  const complete = () => screen.queryByRole('heading', { name: 'You’re set up' });

  // The command menu has been opened, by whatever route.
  beforeEach(() => {
    window.localStorage.setItem('bevel.onboarding.commandMenuOpened.juan@bevel.software', '1');
  });

  it('says "You’re set up" when the last step ticks, in place of the list', async () => {
    listPluginsMock.mockResolvedValue([plugin('Plugins/GTM')]);
    listAccountsMock.mockResolvedValue([account('juan@bevel.software'), account('ana@bevel.software')]);
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    const everythingBut = { admin: true, onboardingDone: true, openFilePath: GUIDE };
    // One step short, the settled column shows the six it has...
    const { rerender } = await mount(everythingBut);
    expect(await screen.findByText('6 of 7')).toBeInTheDocument();
    expect(complete()).toBeNull();
    // ...and the page landing in the tree finishes it.
    rerender(columnUi({ ...everythingBut, files: WITH_PAGE }));
    expect(await screen.findByRole('heading', { name: 'You’re set up' })).toBeInTheDocument();
    const column = screen.getByRole('complementary', { name: 'Get set up' });
    expect(within(column).getByRole('status')).toHaveTextContent(
      'Your agent can read and write your knowledge base, and your team can join you.',
    );
    expect(within(column).queryByRole('list')).not.toBeInTheDocument();
    expect(within(column).queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('celebrates a list finished elsewhere on arrival, and does not mention a team to a member', async () => {
    fetchAgentConnectionMock.mockResolvedValue({ connected: true, client: 'Claude', kind: 'agent' });
    await mount({ onboardingDone: true, openFilePath: GUIDE, files: WITH_PAGE });
    expect(await screen.findByRole('heading', { name: 'You’re set up' })).toBeInTheDocument();
    expect(screen.getByText('Your agent can read and write your knowledge base.')).toBeInTheDocument();
    expect(screen.queryByText(/your team/)).not.toBeInTheDocument();
  });

  /**
   * "Connect your agent" also ticks when the onboarding was concluded with no
   * agent ever calling in (the pill's ×), so the line does not claim one.
   */
  it('claims no agent when none has connected', async () => {
    await mount({ onboardingDone: true, openFilePath: GUIDE, files: WITH_PAGE });
    expect(await screen.findByRole('heading', { name: 'You’re set up' })).toBeInTheDocument();
    expect(screen.getByText('Your knowledge base is ready.')).toBeInTheDocument();
    expect(screen.queryByText(/Your agent can/)).not.toBeInTheDocument();
  });

  it('Close retires the column for good, and remembers it per account', async () => {
    const { unmount } = await mount({ onboardingDone: true, openFilePath: GUIDE, files: WITH_PAGE });
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
    expect(window.localStorage.getItem('bevel.onboarding.setupCompleteClosed.juan@bevel.software')).toBe('1');
    unmount();
    // Not shown again — not even if a step comes undone later.
    fetchAgentConnectionMock.mockClear();
    await mount({ onboardingDone: true, openFilePath: GUIDE });
    await act(async () => {});
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
    expect(fetchAgentConnectionMock).not.toHaveBeenCalled();
  });
});

/**
 * The command menu is taught by being opened: "Try it" opens it, and the
 * step ticks once it has been opened by any route — and stays ticked.
 */
describe('GetStartedColumn: the command menu', () => {
  const STEP = `Find or do anything with ${COMMAND_MENU_SHORTCUT_LABEL}`;

  it('is a step for everyone, named with this platform’s keys', async () => {
    await mount();
    expect(row(STEP)).not.toBeNull();
    expect(isDone(STEP)).toBe(false);
    expect(
      within(row(STEP)!).getByText('Type what you want: a page, a skill, or an action like Invite people.'),
    ).toBeInTheDocument();
  });

  it('"Try it" opens the command menu, and that ticks the step', async () => {
    const user = userEvent.setup();
    await mount({ withPalette: true });
    await user.click(within(row(STEP)!).getByRole('button', { name: 'Try it' }));
    expect(screen.getByRole('combobox', { name: 'Search or run a command' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(isDone(STEP)).toBe(true);
  });

  it('ticks when the menu is opened any other way, and remembers it per account', async () => {
    const user = userEvent.setup();
    const { unmount } = await mount({ withPalette: true });
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('combobox', { name: 'Search or run a command' })).toBeInTheDocument();
    expect(isDone(STEP)).toBe(true);
    expect(window.localStorage.getItem('bevel.onboarding.commandMenuOpened.juan@bevel.software')).toBe('1');
    unmount();
    await mount();
    expect(isDone(STEP)).toBe(true);
  });
});

/**
 * The first-page step reads the file tree. Until the tree is in, the guide
 * looks absent and the first page unwritten, so the list waits for it rather
 * than showing a shorter, falsely open one.
 */
describe('GetStartedColumn: the file tree', () => {
  it('stays hidden until the tree has loaded', async () => {
    const { rerender } = await mount({ files: null });
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
    // Nothing is asked about where a page may go before the tree says what is there.
    expect(access.batch).not.toHaveBeenCalled();
    rerender(columnUi({}));
    await settle();
    expect(screen.getByRole('complementary', { name: 'Get set up' })).toBeInTheDocument();
    expect(row('Read “How to get started”')).not.toBeNull();
  });

  it('skips exactly `access.md`, the name the platform reserves — not another spelling', async () => {
    const { unmount } = await mount({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/Sales/access.md`] });
    await waitFor(() => expect(fetchStarterPacksMock).toHaveBeenCalled());
    expect(isDone('Write your first page')).toBe(false);
    unmount();
    await mount({ files: [...STARTER_TREE, `${KB}/KnowledgeBase/Sales/Access.md`] });
    await waitFor(() => expect(isDone('Write your first page')).toBe(true));
  });
});

describe('GetStartedColumn: getting out of the way', () => {
  it('stays dismissed once closed, across remounts', async () => {
    const { unmount } = await mount();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss Get set up' }));
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
    expect(window.localStorage.getItem('bevel.onboarding.setupDismissed.juan@bevel.software')).toBe('1');
    unmount();
    await mount();
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
  });

  /**
   * The notes are per browser, so a tab already open hears another tab's
   * close through `storage` — not at its next reload.
   */
  it('goes when another tab closes it', async () => {
    await mount();
    expect(screen.getByRole('complementary', { name: 'Get set up' })).toBeInTheDocument();
    const key = 'bevel.onboarding.setupDismissed.juan@bevel.software';
    window.localStorage.setItem(key, '1');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: '1' }));
    });
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
  });

  it('ticks the guide when another tab opened it', async () => {
    await mount();
    expect(isDone('Read “How to get started”')).toBe(false);
    const key = 'bevel.onboarding.readGuide.juan@bevel.software';
    window.localStorage.setItem(key, '1');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: '1' }));
    });
    expect(isDone('Read “How to get started”')).toBe(true);
  });

  it('is not shown on the welcome page', async () => {
    await mount({ route: WELCOME_PATH });
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
  });

  it('is shown in an ordinary laptop window', async () => {
    setViewportWidth(1000);
    await mount();
    expect(screen.getByRole('complementary', { name: 'Get set up' })).toBeInTheDocument();
  });

  it('is not shown at or below 900px, where the sidebar turns into a drawer', async () => {
    setViewportWidth(900);
    await mount();
    expect(screen.queryByRole('complementary', { name: 'Get set up' })).not.toBeInTheDocument();
  });
});
