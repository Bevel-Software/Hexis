import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { configureBranchModel, type AuthUser, type FileTreeEntry } from '@bevel-software/platform-shared';
import { FileExplorer } from '../FileExplorer';
import {
  KNOWLEDGE_UPLOAD_TARGET,
  WorkspaceContext,
  type UploadError,
  type UploadNotice,
  type UploadTarget,
  type WorkspaceContextValue,
} from '../../state/workspace.context';
import { makeWorkspaceFixture } from '../../__tests__/testFixtures';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { GitContext, type GitContextValue } from '../../../git';
import { AuthContext, type AuthContextValue } from '../../../auth';
import { OpenChangeRequestsContext } from '../../state/open-change-requests.context';
import { AdminContext, type AdminContextValue } from '../../../admin';
import { PR_STALE_EVENT } from '../../../../core/events';
import { EventBusProvider } from '../../../version-control';
import type { VersionControlEvent } from '@bevel-software/platform-shared';
import {
  AppRegistryContext,
  makeRegistry,
  type AppDef,
  type FolderMenuContext,
  type FolderMenuItemDef,
  type FolderMenuTools,
} from '../../../../core/registry';

// authFetch is the bearer-token wrapper around window.fetch. The Download
// click test asserts the URL + ?download=1 flag, so we mock it at the
// module level rather than monkey-patching globalThis.fetch.
const mockAuthFetch = vi.fn();
vi.mock('../../../../lib/api', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

// The author-cancel the sidebar's Withdraw reuses — the same function the
// file page's change box calls. The tree's job is to call it with the right
// request number and let the refetch take the rows away; the cancel itself
// is the pr module's.
const cancelMocks = vi.hoisted(() => ({
  cancelPullRequest: vi.fn(),
  deleteChangeRequest: vi.fn(),
}));
vi.mock('../../../pr', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../pr')>()), ...cancelMocks }));

// The sheet itself is covered by the access module's own tests; here only
// WHICH workspace and proposal the tree hands it matters.
// A component is composed by importing its file, never through a module's
// index (the Module Map's one allowance for React components), so the
// component's file is the surface the tree reaches it through, and the one a
// mock stands in for.
vi.mock('../../../access/components/ManageAccessDialog', () => ({
  ManageAccessDialog: (props: {
    entry: FileTreeEntry;
    workspaceId?: string;
    proposal?: { number: number; branch: string | null };
    onManageAncestor?: (entry: FileTreeEntry) => void;
  }) => (
    <div
      data-testid="manage-access-dialog"
      data-path={props.entry.relativePath}
      data-workspace={props.workspaceId ?? ''}
      data-proposal={JSON.stringify(props.proposal ?? null)}
    >
      {/* Stands in for the sheet's `Manage <folder> →` on an inherited grant. */}
      <button
        type="button"
        onClick={() =>
          props.onManageAncestor?.({ name: 'docs', relativePath: 'docs', type: 'directory', children: [] })
        }
      >
        Manage docs →
      </button>
    </div>
  ),
}));

const EMPTY_TREE: FileTreeEntry = {
  name: '.',
  relativePath: '.',
  type: 'directory',
  children: [],
};

/**
 * The name the deployment gives the repository checkout — `makeWorkspaceFixture`'s
 * `kbDirName`, and the only child of the workspace root the explorer reads.
 */
const KB_DIR = 'knowledge-base';

/**
 * The fixtures that write their own workspace paths (`knowledge-base/...`)
 * rather than short ones. Membership is stated by the fixture, never read off
 * its shape — see `inCheckout`.
 */
const CHECKOUT_ROOTED = new WeakSet<FileTreeEntry>();

/** Declare a fixture already rooted at the checkout. Returns it unchanged. */
function rootedAtCheckout(tree: FileTreeEntry): FileTreeEntry {
  CHECKOUT_ROOTED.add(tree);
  return tree;
}

/**
 * Put a fixture's contents INSIDE the checkout, which is where the explorer
 * takes its root from: the tree it is handed roots at the workspace and
 * carries `<kbDirName>/` as a child, and NOTHING above that child is read.
 * Every path is rewritten too, because a path is where a row lives — the
 * overlays that merge pending uploads and proposed files into the tree walk
 * it by path, and a short path would land them beside the checkout.
 *
 * Skipped only for a fixture that SAYS it already writes workspace paths, via
 * `rootedAtCheckout`. It used to guess that from a child named
 * `knowledge-base`, which is not something the shape can tell: a short-path
 * fixture whose own top-level folder is called `knowledge-base` is the same
 * data as a checkout-rooted one, so it would have been passed through,
 * `atPath` would have stayed the identity, and every path the harness names
 * would have been short with nothing to say so.
 */
function inCheckout(tree: FileTreeEntry): FileTreeEntry {
  if (CHECKOUT_ROOTED.has(tree)) return tree;
  const under = (e: FileTreeEntry): FileTreeEntry => ({
    ...e,
    relativePath: kbPath(e.relativePath),
    children: e.children?.map(under),
  });
  return {
    ...tree,
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: KB_DIR,
        relativePath: KB_DIR,
        type: 'directory',
        children: (tree.children ?? []).map(under),
      },
    ],
  };
}

/** A fixture's short path (`docs/a.md`) as the workspace holds it. */
const kbPath = (p: string): string => `${KB_DIR}/${p}`;

/**
 * A space that is the whole of the first repository, for the fixtures whose
 * checkout has no named roots. The suite's setup says the three first spaces,
 * which hold only what lies under `KnowledgeBase/`, `Skills/` and `Plugins/`.
 */
const WHOLE_REPOSITORY = spaceFixture({ id: 'sp-all', name: 'Everything', folder: '' });

// Most fixtures here lay their folders at the checkout's root, outside the
// three named roots. A file in no space has no address and no row, so the
// suite stands on a space that is the whole repository as well. A test about
// files in no space says the three named ones alone.
beforeEach(() => {
  configureSpaces([...firstSpaces(), WHOLE_REPOSITORY]);
});

function makeAuth(user: AuthUser | null = null): AuthContextValue {
  return {
    user,
    token: null,
    isLoading: false,
    login: async () => {},
    logout: () => {},
  };
}

function makeGit(): GitContextValue {
  return {
    status: {
      branch: 'alice/draft',
      hasUpstream: true,
      unmergedFromUpstream: false,
    },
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
}

interface RenderOptions {
  dispatchUpload?: ReturnType<typeof vi.fn>;
  clearUploadError?: ReturnType<typeof vi.fn>;
  isUploading?: boolean;
  /** Which tree the banner belongs to — the Knowledge explorer by default. */
  uploadTarget?: UploadTarget;
  uploadError?: UploadError | null;
  uploadNotice?: UploadNotice | null;
  clearUploadNotice?: ReturnType<typeof vi.fn>;
  fileTree?: FileTreeEntry | null;
  createFile?: ReturnType<typeof vi.fn>;
  createDirectory?: ReturnType<typeof vi.fn>;
  refreshFileTree?: ReturnType<typeof vi.fn>;
  deleteEntry?: ReturnType<typeof vi.fn>;
  moveEntry?: ReturnType<typeof vi.fn>;
  /**
   * The DEPLOYMENT's folder-menu entries (`AppRegistry.folderMenuItems`).
   * Omitted is the real core shape — the registry is still provided, and it is
   * empty, which is what every other test in this file renders against.
   */
  folderMenuItems?: FolderMenuItemDef[];
  /** Apps in the registry — the ones whose `roots` claim top-level folders. */
  apps?: AppDef[];
  /** Render the narrowed tree an app mounts for its roots. */
  roots?: string[];
  /** The workspace id — the encoded branch name, so it decides "protected". */
  workspaceId?: string;
  openFilePath?: string | null;
  /** Workspace-relative paths with an open change request. */
  openChangeRequestPaths?: string[];
  /** The caller's own open requests: workspace-relative path → CR number. */
  minePaths?: Map<string, number>;
  /**
   * Whether the signed-in person is an admin. Only the platform-file rows
   * read it: an admin may drag a MISPLACED one back where the platform reads
   * it, so the row lets that drag start and the server decides the rest.
   * Omitted means no `AdminProvider` at all, which is nobody's admin.
   */
  isAdmin?: boolean;
  /**
   * Which of those requests the caller AUTHORED. Defaults to all of them,
   * which is the real shape today — suggestion rows are synthesized from
   * `/mine`. A test wanting an owner's view of SOMEONE ELSE'S proposal passes
   * a narrower set, which is the only way to decouple the two here.
   */
  mineNumbers?: number[];
  /**
   * The files the synthesized request carries. One drop can become one
   * request over several files, and withdrawing takes all of them; defaults
   * to just the path the row is for.
   */
  crFiles?: string[];
  /** The URL the tree mounts at — a reload lands on whatever the query says. */
  initialEntries?: string[];
  /** False while the app shows a page of its own in place of the file viewer. */
  fileOnScreen?: boolean;
  /**
   * The fixture is the workspace tree EXACTLY as the API returns it — do not
   * put it inside the checkout. For the trees whose point is what sits beside
   * the checkout, or that there is no checkout at all.
   */
  verbatimTree?: boolean;
  /** The signed-in person; omitted, nobody is (and there is no "Personal" entry). */
  user?: AuthUser;
}

/** The router's current query, so a test can read what a click put there. */
function LocationProbe() {
  const { search, pathname } = useLocation();
  const navigationType = useNavigationType();
  return (
    <>
      <span data-testid="location-search">{search}</span>
      <span data-testid="location-pathname">{pathname}</span>
      <span data-testid="location-navigation-type">{navigationType}</span>
    </>
  );
}

function renderExplorer(opts: RenderOptions = {}) {
  const dispatchUpload = opts.dispatchUpload ?? vi.fn().mockResolvedValue(undefined);
  const clearUploadError = opts.clearUploadError ?? vi.fn();
  const createFile = opts.createFile ?? vi.fn().mockResolvedValue(undefined);
  const createDirectory = opts.createDirectory ?? vi.fn().mockResolvedValue(undefined);
  const deleteEntry = opts.deleteEntry ?? vi.fn().mockResolvedValue(undefined);
  const moveEntry = opts.moveEntry ?? vi.fn().mockResolvedValue(undefined);
  // Distinguish "caller wants null tree" from "caller didn't pass anything".
  const given = 'fileTree' in opts ? opts.fileTree ?? null : EMPTY_TREE;
  const fileTree = given && !opts.verbatimTree ? inCheckout(given) : given;
  // A fixture that was wrapped had its paths rewritten with it; the options
  // that NAME paths — the open file, the caller's proposals — are in the same
  // space and move with them. A fixture already rooted at the checkout writes
  // its own full paths and is left alone.
  const wrapped = fileTree !== null && fileTree !== given;
  const atPath = (path: string) => (wrapped ? kbPath(path) : path);
  const bannerTarget = opts.uploadTarget ?? KNOWLEDGE_UPLOAD_TARGET;
  const workspace: WorkspaceContextValue = makeWorkspaceFixture({
    fileTree,
    uploadErrors: opts.uploadError ? new Map([[bannerTarget, opts.uploadError]]) : new Map(),
    uploadNotices: opts.uploadNotice ? new Map([[bannerTarget, opts.uploadNotice]]) : new Map(),
    clearUploadNotice: opts.clearUploadNotice ?? (() => {}),
    isUploading: opts.isUploading ?? false,
    openFilePath: opts.openFilePath ? atPath(opts.openFilePath) : null,
    refreshFileTree: opts.refreshFileTree ?? (async () => fileTree),
    dispatchUpload,
    clearUploadError,
    createFile,
    createDirectory,
    deleteEntry,
    moveEntry,
    ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
    // The two travel together in the app — `WorkspaceInfo.id` is
    // `encodeURIComponent(branch)` and `workspaceBranch` is its decode — so
    // the fixture must not hand out a pair that cannot exist.
    workspaceBranch: decodeURIComponent(opts.workspaceId ?? 'ws-1'),
  });
  const registry = makeRegistry({ folderMenuItems: opts.folderMenuItems ?? [], apps: opts.apps ?? [] });
  const ui = (ws: WorkspaceContextValue, mine: Map<string, number>) => (
      <MemoryRouter initialEntries={opts.initialEntries ?? ['/']}>
        <AppRegistryContext.Provider value={registry}>
        <AuthContext.Provider value={makeAuth(opts.user ?? null)}>
          <AdminContext.Provider value={{ isAdmin: opts.isAdmin === true } as AdminContextValue}>
          <WorkspaceContext.Provider value={ws}>
            <GitContext.Provider value={makeGit()}>
                <OpenChangeRequestsContext.Provider
                  value={{
                    paths: new Set((opts.openChangeRequestPaths ?? []).map(atPath)),
                    // A suggestion row resolves its request through forPath —
                    // synthesize a summary for every minePaths entry so the
                    // shared dialog has something to open.
                    forPath: (p) => {
                      const n = mine.get(p);
                      return n === undefined
                        ? []
                        : ([
                            {
                              number: n,
                              title: 'Suggested change',
                              branch: 'suggestions/me/knowledge',
                              base: 'main',
                              state: 'open',
                              createdAt: '2026-08-01T00:00:00.000Z',
                              touchedNodePaths: opts.crFiles?.map(atPath) ?? [p],
                              author: { login: 'user-x' },
                              review: { approvals: 0, changesRequested: 0, pendingLogins: [] },
                              url: '',
                            },
                          ] as never);
                    },
                    minePaths: mine,
                    mineNumbers: new Set(opts.mineNumbers ?? [...mine.values()]),
                  }}
                >
                  <FileExplorer roots={opts.roots} fileOnScreen={opts.fileOnScreen} />
                  <LocationProbe />
                </OpenChangeRequestsContext.Provider>
            </GitContext.Provider>
          </WorkspaceContext.Provider>
          </AdminContext.Provider>
        </AuthContext.Provider>
        </AppRegistryContext.Provider>
      </MemoryRouter>
  );
  const minePaths = new Map([...(opts.minePaths ?? new Map<string, number>())].map(([k, n]) => [atPath(k), n]));
  const result = render(ui(workspace, minePaths));
  return {
    moveEntry,
    dispatchUpload,
    clearUploadError,
    createFile,
    createDirectory,
    deleteEntry,
    ...result,
    /** Re-render the same explorer as though the user switched workspace. */
    switchWorkspace: (workspaceId: string) =>
      result.rerender(
        ui({ ...workspace, workspaceId, workspaceBranch: decodeURIComponent(workspaceId) }, minePaths),
      ),
    /**
     * What the refetch behind a PR_STALE_EVENT does to a tree whose request
     * is gone: `/mine` stops listing it, so its paths leave `minePaths`. The
     * same mounted tree, re-rendered — never a reload.
     */
    requestWithdrawn: (crNumber: number) => {
      const next = new Map([...minePaths].filter(([, n]) => n !== crNumber));
      result.rerender(ui(workspace, next));
    },
  };
}

function getFileInput(): HTMLInputElement {
  return screen.getByTestId('file-explorer-file-input') as HTMLInputElement;
}

describe('FileExplorer toolbar', () => {
  beforeEach(() => {
    cleanup();
  });

  /**
   * A `//` comment placed among JSX CHILDREN is not a comment — it is text,
   * and it renders. TypeScript accepts it, the ratchet ignores it, and every
   * existing test here queries by role or test id, so a four-line source
   * comment once shipped to the top of the file tree in full view. The check
   * is cheap and the failure mode is invisible to everything else.
   */
  it('renders no source comments as page text', () => {
    // The whole container, not the root div: the comment that prompted this
    // was a SIBLING of the tree inside the top-level fragment, so anything
    // scoped to the tree itself would have walked straight past it.
    const { container } = renderExplorer();
    expect(container.textContent ?? '').not.toMatch(/\/\//);
  });

  it('renders the Add files button and the hidden file input', () => {
    renderExplorer();
    const button = screen.getByRole('button', { name: /Add files/i });
    expect(button).toBeInTheDocument();
    expect(button).not.toBeDisabled();
    const input = getFileInput();
    expect(input).toBeInTheDocument();
    expect(input.type).toBe('file');
    expect(input.multiple).toBe(true);
    expect(input.hidden).toBe(true);
  });

  it('triggers the hidden file input when the Add files button is clicked', async () => {
    const user = userEvent.setup();
    renderExplorer();
    const input = getFileInput();
    const clickSpy = vi.spyOn(input, 'click');
    await user.click(screen.getByRole('button', { name: /Add files/i }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('calls dispatchUpload with the selected file at the workspace root', async () => {
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ dispatchUpload });
    const file = new File(['hello'], 'note.md', { type: 'text/markdown' });
    const input = getFileInput();
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    expect(dispatchUpload).toHaveBeenCalledTimes(1);
    const [uploadInput, dir] = dispatchUpload.mock.calls[0];
    expect(uploadInput.kind).toBe('files');
    expect(uploadInput.files).toHaveLength(1);
    expect(uploadInput.files[0].name).toBe('note.md');
    // The root row IS the checkout folder, and a write into it is addressed
    // like any other folder's — not as a bare '' at the workspace root.
    expect(dir).toBe(KB_DIR);
  });

  it('passes every file when multiple are selected at once', async () => {
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ dispatchUpload });
    const a = new File(['a'], 'a.md');
    const b = new File(['b'], 'b.md');
    const c = new File(['c'], 'c.md');
    await act(async () => {
      fireEvent.change(getFileInput(), { target: { files: [a, b, c] } });
    });
    expect(dispatchUpload).toHaveBeenCalledTimes(1);
    const [uploadInput] = dispatchUpload.mock.calls[0];
    expect(uploadInput.kind).toBe('files');
    expect(uploadInput.files.map((f: File) => f.name)).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('resets input.value after dispatch so the same file can be re-selected', async () => {
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ dispatchUpload });
    const input = getFileInput();
    const file = new File(['x'], 'same.md');
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    expect(input.value).toBe('');
    // Second selection of the same file fires another dispatch.
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    expect(dispatchUpload).toHaveBeenCalledTimes(2);
  });

  it('does not call dispatchUpload when the user cancels the dialog', async () => {
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ dispatchUpload });
    await act(async () => {
      fireEvent.change(getFileInput(), { target: { files: [] } });
    });
    expect(dispatchUpload).not.toHaveBeenCalled();
  });

  it('disables the Add files button while an upload is in flight', () => {
    renderExplorer({ isUploading: true });
    const button = screen.getByRole('button', { name: 'Add files' });
    expect(button).toBeDisabled();
  });

  it('renders the upload error inline with filename and reason', () => {
    renderExplorer({
      uploadError: { filename: 'huge.bin', reason: 'File exceeds 52428800 byte limit' },
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't add huge.bin");
    expect(alert).toHaveTextContent('File exceeds 52428800 byte limit');
  });

  it('clears the upload error when the dismiss button is clicked', async () => {
    const user = userEvent.setup();
    const clearUploadError = vi.fn();
    renderExplorer({
      uploadError: { filename: 'oops.md', reason: 'boom' },
      clearUploadError,
    });
    await user.click(screen.getByRole('button', { name: /Dismiss upload error/i }));
    expect(clearUploadError).toHaveBeenCalledTimes(1);
  });

  it('does not render the error region when uploadError is null', () => {
    renderExplorer({ uploadError: null });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // The reported banner: "Couldn't add knowledge-base/K…" — one truncated
  // line whose reason lived in a `title` tooltip. Everything the user needs
  // is in the banner now, wrapping over as many lines as it takes.
  it('shows the whole reason in the banner, wrapped, with no tooltip-only text', () => {
    const reason =
      'You don\u2019t have permission to write to Knowledge/Legal. '
      + 'The folder is owned by the Legal group, and its access rules grant write '
      + 'to that group only.';
    renderExplorer({ uploadError: { filename: 'quarterly-report.pdf', reason } });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't add quarterly-report.pdf");
    // In full, not cut at the width of one line.
    expect(alert.textContent).toContain(reason);
    // Nothing is hidden behind a hover: no part of the message lives in a
    // `title`, and nothing is clipped to a single line.
    const titles = [...alert.querySelectorAll('[title]')].map((el) => el.getAttribute('title') ?? '');
    expect(titles.some((t) => t.includes('permission'))).toBe(false);
    expect(alert.querySelectorAll('.truncate')).toHaveLength(0);
    expect(alert.querySelector('.whitespace-pre-wrap')).not.toBeNull();
  });

  // The next step comes from the STATUS, so the backend can reword its
  // refusals — as it has — without the banner's advice going wrong. The
  // reasons here are deliberately not the ones the old wording-matcher knew.
  it('ends the error banner with what to do about it', () => {
    renderExplorer({
      uploadError: {
        filename: 'brief.docx',
        reason: 'Knowledge/Legal is owned by the Legal group; writing needs the Legal role',
        status: 403,
      },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Try another folder or ask its owner.');
    cleanup();

    renderExplorer({
      uploadError: { filename: 'huge.bin', reason: 'File exceeds 52428800 byte limit', status: 413 },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('try a smaller one');
    cleanup();

    renderExplorer({ uploadError: { filename: 'note.md', reason: 'Upstream is unreachable' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Try again, or pick another folder.');
  });

  // One shared piece of state, one banner per page: a drop into the Library's
  // Skills tree must not paint its banner over the Knowledge explorer.
  it('ignores banners stamped with another tree', () => {
    renderExplorer({
      uploadTarget: 'library:Skills',
      uploadError: { filename: 'note.md', reason: 'nope' },
      uploadNotice: { kind: 'suggestion', message: 'became a suggestion' },
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByTestId('upload-notice')).not.toBeInTheDocument();
  });

  it('renders exactly one notice for its own tree', () => {
    renderExplorer({
      uploadNotice: {
        kind: 'suggestion',
        message: "You can't write to that folder, so the upload became a suggestion.",
      },
    });
    const notices = screen.getAllByTestId('upload-notice');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toHaveTextContent('became a suggestion');
  });

  // Nothing to dismiss about an upload that has not finished; the result
  // notice that replaces it is the one the user closes.
  it('offers no dismiss on the in-progress notice and one on the result', async () => {
    const user = userEvent.setup();
    renderExplorer({ uploadNotice: { kind: 'progress', message: 'Adding report.pdf to Ops…' } });
    expect(screen.getByTestId('upload-notice')).toHaveTextContent('Adding report.pdf to Ops');
    expect(screen.queryByRole('button', { name: /Dismiss upload notice/i })).not.toBeInTheDocument();
    cleanup();

    const clearUploadNotice = vi.fn();
    renderExplorer({
      uploadNotice: { kind: 'suggestion', message: 'became a suggestion' },
      clearUploadNotice,
    });
    await user.click(screen.getByRole('button', { name: /Dismiss upload notice/i }));
    expect(clearUploadNotice).toHaveBeenCalledTimes(1);
  });

  it('routes root-level drag-and-drop through dispatchUpload (parity with the button)', async () => {
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ dispatchUpload });
    const aside = screen.getByTestId('file-explorer-root');
    const file = new File(['drop'], 'dropped.md');
    await act(async () => {
      fireEvent.drop(aside, {
        dataTransfer: {
          // No `items` (the drop handler tries FileSystem entries first,
          // falling back to `files` for raw FileList drops / older browsers).
          files: [file],
          getData: () => '',
        },
      });
    });
    expect(dispatchUpload).toHaveBeenCalledTimes(1);
    const [uploadInput, dir] = dispatchUpload.mock.calls[0];
    expect(uploadInput.kind).toBe('files');
    expect(uploadInput.files[0].name).toBe('dropped.md');
    // The tree's background is the tree's ROOT. It used to send an empty
    // target, which is the workspace directory — the file landed BESIDE the
    // checkout, where this sidebar can never show it again.
    expect(dir).toBe(KB_DIR);
  });

  it('renders the loading placeholder when fileTree is null', async () => {
    renderExplorer({ fileTree: null });
    await waitFor(() => {
      expect(screen.getByText(/Loading/i)).toBeInTheDocument();
    });
  });
});

describe('FileExplorer right-click: Download menu (per-path access)', () => {
  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
  });

  // A tree with one file and one folder so we can exercise both menu items
  // — files render `Download`, folders render `Download as zip`.
  const TREE_WITH_BOTH: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: 'reports',
        relativePath: 'reports',
        type: 'directory',
        children: [],
      },
      {
        name: 'brief.md',
        relativePath: 'brief.md',
        type: 'file',
      },
    ],
  };

  /** The `/access` body, with only the verdict this menu reads varying. */
  function accessBody(canDownload: boolean) {
    return {
      canRead: true,
      canWrite: true,
      canDownload,
      canOwner: false,
      eligible: { roles: [], users: [] },
      readers: { restricted: false, roles: [], users: [] },
      owners: { roles: [], users: [] },
      downloaders: { roles: [], users: [] },
      sources: {},
    };
  }

  /**
   * One `authFetch` for two very different calls: the menu's access preflight
   * on open, and the download itself on click. Routed by URL so a test can
   * state the verdict and the download outcome independently — which is the
   * whole point of the late-403 case, where they disagree.
   */
  function routeAuthFetch(opts: { canDownload: boolean; download?: unknown }) {
    mockAuthFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/access?')
          ? { ok: true, status: 200, json: async () => accessBody(opts.canDownload), text: async () => '' }
          : opts.download,
      ),
    );
  }

  /** The access lookups made so far, in order. */
  const accessCalls = () =>
    mockAuthFetch.mock.calls.map((c) => c[0] as string).filter((u) => u.includes('/access?'));
  /** The download requests made so far — everything that is not a lookup. */
  const downloadCalls = () =>
    mockAuthFetch.mock.calls.map((c) => c[0] as string).filter((u) => !u.includes('/access?'));

  /**
   * The blob-URL pair the download path uses. `Object.assign` rather than a
   * cast: happy-dom's URL has no object-URL methods to widen, and the cast
   * every caller used to write is the one thing a helper should absorb.
   */
  function stubObjectUrls(url = 'blob:fake-url') {
    const createObjectURL = vi.fn(() => url);
    const revokeObjectURL = vi.fn();
    Object.assign(globalThis.URL, { createObjectURL, revokeObjectURL });
    return { createObjectURL, revokeObjectURL };
  }

  function renderWithTree() {
    return renderExplorer({ fileTree: TREE_WITH_BOTH });
  }

  /** Right-click a row and wait for the menu's access lookup to land. */
  async function openMenuOn(label: string) {
    fireEvent.contextMenu(screen.getByText(label));
    await act(async () => {});
  }

  it('asks for the entry access once when the menu opens, and enables Download', async () => {
    routeAuthFetch({ canDownload: true });
    renderWithTree();
    await openMenuOn('brief.md');

    expect(accessCalls()).toHaveLength(1);
    expect(accessCalls()[0]).toContain(`/api/workspace/ws-1/access?path=${encodeURIComponent(kbPath('brief.md'))}`);
    expect(accessCalls()[0]).toContain('kind=file');
    const item = screen.getByRole('menuitem', { name: 'Download' });
    expect(item).not.toHaveAttribute('aria-disabled');
    expect(item).not.toHaveAttribute('title');
  });

  it('disables Download with the reason on a file the caller may only read', async () => {
    routeAuthFetch({ canDownload: false });
    renderWithTree();
    await openMenuOn('brief.md');

    const item = screen.getByRole('menuitem', { name: 'Download' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAttribute('title', "You don't have download permission for this item");
    // Nothing is attempted on a click, and the menu stays open saying why.
    fireEvent.click(item);
    expect(downloadCalls()).toHaveLength(0);
    expect(screen.getByRole('menuitem', { name: 'Download' })).toBeInTheDocument();
  });

  it('disables Download as zip with the reason on a folder, asked as a folder', async () => {
    routeAuthFetch({ canDownload: false });
    renderWithTree();
    await openMenuOn('reports');

    expect(accessCalls()).toHaveLength(1);
    expect(accessCalls()[0]).toContain(`path=${encodeURIComponent(kbPath('reports'))}`);
    expect(accessCalls()[0]).toContain('kind=folder');
    const item = screen.getByRole('menuitem', { name: 'Download as zip' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAttribute('title', "You don't have download permission for this item");
    fireEvent.click(item);
    expect(downloadCalls()).toHaveLength(0);
  });

  /**
   * `aria-disabled`, not `disabled`, is what keeps the reason reachable — so
   * the item is still focusable, and refusing the ACTIVATION (not the click
   * event) is what has to stop the keyboard path.
   */
  it('cannot be triggered from the keyboard while it is disabled', async () => {
    const user = userEvent.setup();
    routeAuthFetch({ canDownload: false });
    renderWithTree();
    await openMenuOn('brief.md');

    const item = screen.getByRole('menuitem', { name: 'Download' });
    item.focus();
    expect(document.activeElement).toBe(item);
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(downloadCalls()).toHaveLength(0);
    // The menu did not close either: nothing happened at all.
    expect(screen.getByRole('menuitem', { name: 'Download' })).toBeInTheDocument();
  });

  // The control for the test above: the same keys DO activate the item when
  // the verdict allows it, so the refusal above is the guard working and not
  // a menu that simply cannot be driven from the keyboard.
  it('activates Download from the keyboard when the verdict allows it', async () => {
    const user = userEvent.setup();
    routeAuthFetch({
      canDownload: true,
      download: { ok: true, status: 200, blob: async () => new Blob(['bytes']), text: async () => '' },
    });
    stubObjectUrls();
    renderWithTree();
    await openMenuOn('brief.md');

    screen.getByRole('menuitem', { name: 'Download' }).focus();
    await act(async () => {
      await user.keyboard('{Enter}');
    });
    expect(downloadCalls()).toHaveLength(1);
  });

  it('leaves Download enabled while the lookup is still in flight', async () => {
    // Never resolves: the verdict is unknown for the whole test.
    mockAuthFetch.mockImplementation(() => new Promise(() => {}));
    renderWithTree();
    fireEvent.contextMenu(screen.getByText('brief.md'));

    const item = screen.getByRole('menuitem', { name: 'Download' });
    expect(item).not.toHaveAttribute('aria-disabled');
  });

  it('leaves Download enabled when the lookup itself fails', async () => {
    mockAuthFetch.mockImplementation((url: string) =>
      url.includes('/access?')
        ? Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'boom' }), text: async () => 'boom' })
        : Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['b']), text: async () => '' }),
    );
    renderWithTree();
    await openMenuOn('brief.md');

    expect(screen.getByRole('menuitem', { name: 'Download' })).not.toHaveAttribute('aria-disabled');
  });

  /**
   * The late 403 — permission changed between the menu opening and the click.
   * It is reported where the row is, never through `window.alert`: a modal
   * popup for a refused download stops the whole app to say one line.
   */
  it('shows an inline notice, not an alert, when a download is refused after the menu opened', async () => {
    routeAuthFetch({
      canDownload: true,
      download: { ok: false, status: 403, text: async () => '{"error":"Download permission required"}' },
    });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      renderWithTree();
      await openMenuOn('brief.md');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
      });

      expect(alertSpy).not.toHaveBeenCalled();
      const notice = await screen.findByTestId('tree-download-error');
      expect(notice).toHaveAttribute('role', 'alert');
      expect(notice.textContent).toContain('brief.md');
      expect(notice.textContent).toContain("You don't have download permission for this item");

      // Dismissible, like every other banner in this tree.
      fireEvent.click(screen.getByRole('button', { name: /Dismiss download error/i }));
      expect(screen.queryByTestId('tree-download-error')).toBeNull();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('reports a non-403 download failure inline too', async () => {
    routeAuthFetch({
      canDownload: true,
      download: { ok: false, status: 500, text: async () => 'boom' },
    });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      renderWithTree();
      await openMenuOn('brief.md');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
      });
      expect(alertSpy).not.toHaveBeenCalled();
      const notice = await screen.findByTestId('tree-download-error');
      expect(notice.textContent).toContain('500');
    } finally {
      alertSpy.mockRestore();
    }
  });

  /**
   * Two downloads for the same row can overlap — the menu closes on click but
   * the ROW does not, so a second Download is one reopen away — and the two
   * can land out of order. The notice speaks for the LATEST attempt only:
   * a slow refusal arriving after a fast success would otherwise report a
   * failed download the user had just watched succeed.
   */
  it('ignores a superseded download outcome instead of reporting a stale failure', async () => {
    let releaseRefusal: () => void = () => {};
    const slowRefusal = new Promise<unknown>((resolve) => {
      releaseRefusal = () =>
        resolve({ ok: false, status: 403, text: async () => '{"error":"Download permission required"}' });
    });
    let downloadsSeen = 0;
    mockAuthFetch.mockImplementation((url: string) => {
      if (url.includes('/access?')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => accessBody(true), text: async () => '' });
      }
      downloadsSeen += 1;
      // First click hangs, second answers at once — the out-of-order case.
      return downloadsSeen === 1
        ? slowRefusal
        : Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['bytes']), text: async () => '' });
    });
    stubObjectUrls();

    renderWithTree();
    await openMenuOn('brief.md');
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
    });
    // Reopen and click again while the first attempt is still in flight.
    await openMenuOn('brief.md');
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
    });
    expect(downloadCalls()).toHaveLength(2);
    expect(screen.queryByTestId('tree-download-error')).toBeNull();

    // The stale refusal lands last. It belongs to a download two clicks ago.
    await act(async () => {
      releaseRefusal();
      await slowRefusal;
    });
    expect(screen.queryByTestId('tree-download-error')).toBeNull();
  });

  it('calls /file/raw?download=1 with the entry path and saves the blob', async () => {
    routeAuthFetch({
      canDownload: true,
      download: { ok: true, status: 200, blob: async () => new Blob(['bytes']), text: async () => '' },
    });
    const { createObjectURL, revokeObjectURL } = stubObjectUrls();

    renderWithTree();
    await openMenuOn('brief.md');
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
    });

    expect(downloadCalls()).toHaveLength(1);
    const url = downloadCalls()[0];
    expect(url).toContain('/api/workspace/ws-1/file/raw');
    expect(url).toContain(`path=${encodeURIComponent(kbPath('brief.md'))}`);
    expect(url).toContain('download=1');
    expect(createObjectURL).toHaveBeenCalled();
    // The revoke is DEFERRED a tick (setTimeout 0) so the click's download
    // starts before the blob URL dies — hence waitFor, not a sync assert.
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-url'));
  });

  it('calls /folder/zip?download=1 and triggers a <folder>.zip save when clicking Download as zip on a folder', async () => {
    routeAuthFetch({
      canDownload: true,
      download: { ok: true, status: 200, blob: async () => new Blob(['PK', 'bytes']), text: async () => '' },
    });
    stubObjectUrls('blob:fake-zip-url');

    // Spy on anchor `.download` to confirm we save as <folder>.zip.
    const anchorDownloadValues: string[] = [];
    const realCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'a') {
        Object.defineProperty(el, 'download', {
          set(val: string) { anchorDownloadValues.push(val); },
          get() { return anchorDownloadValues[anchorDownloadValues.length - 1] ?? ''; },
          configurable: true,
        });
      }
      return el;
    });

    // try/finally guarantees the spy is restored even if an assertion below
    // throws — otherwise document.createElement stays mocked at the module
    // level and contaminates later tests.
    try {
      renderWithTree();
      await openMenuOn('reports');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Download as zip' }));
      });

      expect(downloadCalls()).toHaveLength(1);
      const url = downloadCalls()[0];
      expect(url).toContain('/api/workspace/ws-1/folder/zip');
      expect(url).toContain(`path=${encodeURIComponent(kbPath('reports'))}`);
      expect(url).toContain('download=1');
      expect(anchorDownloadValues).toContain('reports.zip');
    } finally {
      createSpy.mockRestore();
    }
  });
});

// A link INSIDE a file opens a new tab; the tree is the app's own navigation
// and is not one. A click on a file row moves this tab to that file, as it
// always has, whatever view the tab was in.
describe('FileExplorer: a file click navigates this tab', () => {
  beforeEach(() => {
    cleanup();
  });

  it('opens the clicked file in place, with no new tab', async () => {
    // The tree is a checkout with no named roots, so the space is the whole repository.
    configureSpaces([WHOLE_REPOSITORY]);
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderExplorer({
      fileTree: {
        name: '.',
        relativePath: '.',
        type: 'directory',
        children: [{ name: 'Plan.md', relativePath: 'Plan.md', type: 'file' }],
      },
      initialEntries: ['/knowledge/Everything/Other.md?draft=alice%2Fdraft&fullscreen=1'],
    });
    await userEvent.setup().click(screen.getByText('Plan.md'));
    // The file's own address, in the draft this tab is in; the view the tab was in is not carried.
    expect(screen.getByTestId('location-pathname').textContent).toBe('/knowledge/Everything/Plan.md');
    expect(screen.getByTestId('location-search').textContent).toBe('?draft=alice%2Fdraft');
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('leaves out a file that lies in no space: it has no address, so its row would do nothing', async () => {
    // The three named roots alone. `Legal/` is a stray folder beside them, in none.
    configureSpaces(firstSpaces());
    renderExplorer({
      fileTree: {
        name: '.',
        relativePath: '.',
        type: 'directory',
        children: [
          {
            name: 'KnowledgeBase',
            relativePath: 'KnowledgeBase',
            type: 'directory',
            children: [{ name: 'Plan.md', relativePath: 'KnowledgeBase/Plan.md', type: 'file' }],
          },
          {
            name: 'Legal',
            relativePath: 'Legal',
            type: 'directory',
            children: [{ name: 'Terms.md', relativePath: 'Legal/Terms.md', type: 'file' }],
          },
        ],
      },
      initialEntries: ['/knowledge/KnowledgeBase'],
    });
    const user = userEvent.setup();
    await user.click(screen.getByText('Legal'));
    // The folder is there and opens, and says it holds nothing to open.
    expect(screen.queryByText('Terms.md')).not.toBeInTheDocument();
    await user.click(screen.getByText('Plan.md'));
    expect(screen.getByTestId('location-pathname').textContent).toBe('/knowledge/KnowledgeBase/Plan.md');
  });
});

// Regression coverage for the FileTreeNode collapse state machine. PR #113
// derived `autoExpanded` reactively without an escape hatch, so clicking the
// chevron on a folder that contained the open file did nothing — the user's
// `expanded=false` was shadowed by `autoExpanded=true` on the next render.
// The fix introduces a tri-state `userIntent` that overrides auto-expand and
// resets when the auto-expand trigger transitions. These tests would have
// caught the original regression.
describe('FileExplorer chevron collapse: userIntent vs autoExpanded', () => {
  beforeEach(() => {
    cleanup();
  });

  const NESTED_TREE: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: 'docs',
        relativePath: 'docs',
        type: 'directory',
        children: [
          { name: 'a.md', relativePath: 'docs/a.md', type: 'file' },
          { name: 'b.md', relativePath: 'docs/b.md', type: 'file' },
        ],
      },
    ],
  };

  function ExplorerHarness({
    openFilePath,
    fileTree,
  }: {
    openFilePath: string | null;
    fileTree: FileTreeEntry;
  }) {
    const workspace = makeWorkspaceFixture({
      fileTree: inCheckout(fileTree),
      openFilePath: openFilePath && kbPath(openFilePath),
    });
    return (
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <WorkspaceContext.Provider value={workspace}>
            <GitContext.Provider value={makeGit()}>
                <FileExplorer />
            </GitContext.Provider>
          </WorkspaceContext.Provider>
        </AuthContext.Provider>
      </MemoryRouter>
    );
  }

  it('collapses a folder whose open file lives inside it (the PR #113 regression)', () => {
    render(<ExplorerHarness openFilePath="docs/a.md" fileTree={NESTED_TREE} />);
    // Auto-expand kicked in because openFilePath is inside `docs`, so a.md
    // is initially visible in the tree.
    expect(screen.getByText('a.md')).toBeInTheDocument();
    // Click the docs row (event bubbles to the button that toggles userIntent).
    fireEvent.click(screen.getByText('docs'));
    // The whole point: user intent must beat autoExpanded.
    expect(screen.queryByText('a.md')).not.toBeInTheDocument();
    expect(screen.queryByText('b.md')).not.toBeInTheDocument();
  });

  it('re-expands a previously-collapsed folder when a different file inside it becomes the open file', () => {
    const { rerender } = render(
      <ExplorerHarness openFilePath="docs/a.md" fileTree={NESTED_TREE} />,
    );
    fireEvent.click(screen.getByText('docs'));
    expect(screen.queryByText('a.md')).not.toBeInTheDocument();
    // openFilePath transitions to a sibling — autoTrigger flips, userIntent
    // resets to null, autoExpanded re-takes the wheel.
    rerender(<ExplorerHarness openFilePath="docs/b.md" fileTree={NESTED_TREE} />);
    expect(screen.getByText('a.md')).toBeInTheDocument();
    expect(screen.getByText('b.md')).toBeInTheDocument();
  });

  it('renders ancestor folders expanded on deep-link mount so the open file row is visible', () => {
    const deepTree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [
        {
          name: 'a',
          relativePath: 'a',
          type: 'directory',
          children: [
            {
              name: 'b',
              relativePath: 'a/b',
              type: 'directory',
              children: [
                {
                  name: 'c',
                  relativePath: 'a/b/c',
                  type: 'directory',
                  children: [
                    { name: 'deep.md', relativePath: 'a/b/c/deep.md', type: 'file' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    render(<ExplorerHarness openFilePath="a/b/c/deep.md" fileTree={deepTree} />);
    // Every ancestor is auto-expanded — without this, deep-link URLs would
    // open the file in the viewer but its tree row would stay hidden.
    expect(screen.getByText('a')).toBeInTheDocument();
    expect(screen.getByText('b')).toBeInTheDocument();
    expect(screen.getByText('c')).toBeInTheDocument();
    expect(screen.getByText('deep.md')).toBeInTheDocument();
  });

  it('keeps folders at depth >= 2 collapsed by default when no file is open', () => {
    const deepTree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [
        {
          name: 'a',
          relativePath: 'a',
          type: 'directory',
          children: [
            {
              name: 'b',
              relativePath: 'a/b',
              type: 'directory',
              children: [
                {
                  name: 'c',
                  relativePath: 'a/b/c',
                  type: 'directory',
                  children: [
                    { name: 'deep.md', relativePath: 'a/b/c/deep.md', type: 'file' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    render(<ExplorerHarness openFilePath={null} fileTree={deepTree} />);
    // Root (depth 0) and `a` (depth 1) are below the `depth < 2` threshold
    // and render expanded. `b` (depth 2) renders as a row but its children
    // — `c` and `deep.md` — must not appear.
    expect(screen.getByText('a')).toBeInTheDocument();
    expect(screen.getByText('b')).toBeInTheDocument();
    expect(screen.queryByText('c')).not.toBeInTheDocument();
    expect(screen.queryByText('deep.md')).not.toBeInTheDocument();
  });
});

// The KB level splits the well-known root folders into labelled top-level
// sections — with one deliberate exception, `Plugins/`.
describe('FileExplorer sections: root folders', () => {
  beforeEach(() => {
    cleanup();
  });

  /**
   * The root names on screen, in document order. Knowledge renders open, so
   * a folder folded into it shows between it and the next section.
   */
  const sectionNames = () =>
    ['Knowledge', 'Data', 'Agents', 'Workflows', 'Pipelines', 'Legal']
      .map((name) => screen.queryByText(name))
      .filter((el): el is HTMLElement => el !== null)
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((el) => el.textContent);

  const dir = (name: string): FileTreeEntry => ({
    name,
    relativePath: name,
    type: 'directory',
    children: [],
  });

  /**
   * `Data/`, `Agents/` and `Workflows/` are never created by core — a
   * deployment that owns the agentic execution layer seeds them. When they ARE
   * there they get their own sections, and in particular must not fold into
   * Knowledge the way a stray content folder does.
   */
  it('renders Data, Agents and Workflows as their own sections when present, in that order', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('Workflows'), dir('KnowledgeBase'), dir('Agents'), dir('Data')],
    };
    renderExplorer({ fileTree: tree });
    expect(sectionNames()).toEqual(['Knowledge', 'Data', 'Agents', 'Workflows']);
  });

  /** `Pipelines` is not a name core knows: a stray folder like any other. */
  it('folds a Pipelines folder into Knowledge', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('Data'), dir('Pipelines'), dir('KnowledgeBase')],
    };
    renderExplorer({ fileTree: tree });
    expect(sectionNames()).toEqual(['Knowledge', 'Pipelines', 'Data']);
  });

  const agentsApp = (roots: string[]): AppDef => ({
    id: 'agents',
    label: 'Agents',
    path: '/agents',
    element: <div />,
    roots,
  });

  /**
   * A root an app claims is that app's to show. Left out of Knowledge
   * whether core reserves the name or not, and folded nowhere.
   */
  it('leaves out the roots an app claims, reserved or not', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('KnowledgeBase'), dir('Data'), dir('Agents'), dir('Workflows'), dir('Pipelines'), dir('Legal')],
    };
    renderExplorer({ fileTree: tree, apps: [agentsApp(['Agents', 'Workflows', 'Data', 'Pipelines'])] });
    // The stray folder still folds in; the claimed ones show nowhere.
    expect(sectionNames()).toEqual(['Knowledge', 'Legal']);
  });

  /**
   * A tree with none of core's roots falls back to the flat tree: the
   * checkout row, with its own path and actions. A claimed root is left out
   * of it, and no other folder stands in for a Knowledge section.
   */
  it('keeps a claimed root out of a tree with none of core’s roots', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('Pipelines'), dir('Legal')],
    };
    renderExplorer({ fileTree: tree, apps: [agentsApp(['Pipelines'])] });
    expect(screen.getByText('Legal')).toBeInTheDocument();
    expect(screen.queryByText('Pipelines')).not.toBeInTheDocument();
    expect(screen.queryByText('Knowledge')).not.toBeInTheDocument();
  });

  /** Root names compare case-insensitively, as the layout's do. */
  it('leaves out a root claimed in another case', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('KnowledgeBase'), dir('Agents'), dir('Legal')],
    };
    renderExplorer({ fileTree: tree, apps: [agentsApp(['agents', 'LEGAL'])] });
    expect(sectionNames()).toEqual(['Knowledge']);
  });

  /** The narrowed tree: its roots, in its order, and nothing else of the knowledge base. */
  it('shows only its roots when narrowed', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [
        dir('KnowledgeBase'),
        dir('Data'),
        dir('Agents'),
        dir('Workflows'),
        dir('Legal'),
        { name: 'roles.yaml', relativePath: 'roles.yaml', type: 'file' },
      ],
    };
    renderExplorer({
      fileTree: tree,
      apps: [agentsApp(['Agents', 'Workflows'])],
      roots: ['Workflows', 'Agents'],
    });
    expect(sectionNames()).toEqual(['Workflows', 'Agents']);
    expect(screen.queryByText('Knowledge')).not.toBeInTheDocument();
    expect(screen.queryByText('roles.yaml')).not.toBeInTheDocument();
  });

  /**
   * `Plugins/` is the Skills & Tools app's storage, and that app presents it as
   * plugins, skills and tools. Listing it here offered a second, worse way in —
   * raw markdown editing of a SKILL.md, on a folder whose access is managed
   * from the plugin page.
   *
   * Not shown, and NOT folded into Knowledge either: it is a reserved root, so
   * the "stray content folder" path must not pick it up. Both halves are
   * asserted, because dropping it from the reserved set would still hide the
   * section while quietly moving the whole folder under Knowledge.
   */
  it('never shows Plugins in the knowledge view', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('KnowledgeBase'), dir('Plugins')],
    };
    renderExplorer({ fileTree: tree });
    expect(screen.getByText('Knowledge')).toBeInTheDocument();
    expect(screen.queryByText('Plugins')).not.toBeInTheDocument();
  });

  /** A KB whose only root is Plugins still has a knowledge view — an empty one. */
  it('does not fall back to the flat tree when Plugins is the only root', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [dir('Plugins')],
    };
    renderExplorer({ fileTree: tree });
    expect(screen.queryByText('Plugins')).not.toBeInTheDocument();
  });
});

// Regression: creating a file in a folder the user can't write to used to
// spam the "Failed to create …" alert in a loop. The create input's onBlur
// re-fires onSubmit, and the native alert() steals+returns focus — so
// dismissing the alert blurred the still-mounted input, which re-submitted
// the same doomed create, which re-alerted, forever. The fix closes the
// input (setCreating(null)) BEFORE the fallible create, so there's nothing
// left to re-blur-submit.
describe('FileExplorer create: no alert loop on a write-denied path', () => {
  beforeEach(() => {
    cleanup();
  });

  it('shows the create failure alert exactly once and closes the input', async () => {
    const createFile = vi
      .fn()
      .mockRejectedValue(
        new Error('You don\'t have permission to write to "onboarding/KnowledgeBase/j.md". Eligible: Admin.'),
      );
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      renderExplorer({ createFile });

      // Open the inline "New file" input on the root row, type a name, Enter.
      await act(async () => {
        fireEvent.click(screen.getAllByTitle('New file')[0]);
      });
      const input = screen.getByPlaceholderText('filename') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(input, { target: { value: 'j.md' } });
        fireEvent.keyDown(input, { key: 'Enter' });
      });

      // The create was attempted once and rejected.
      expect(createFile).toHaveBeenCalledTimes(1);
      // The input is gone — so it can no longer re-blur-submit.
      expect(screen.queryByPlaceholderText('filename')).not.toBeInTheDocument();

      // Simulate the focus returning after the user dismisses the native
      // alert. Before the fix this blur re-fired onSubmit; now the input is
      // unmounted so nothing happens.
      await act(async () => {
        fireEvent.blur(input);
      });

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(createFile).toHaveBeenCalledTimes(1);
      expect(alertSpy.mock.calls[0][0]).toContain('Failed to create j.md');
    } finally {
      alertSpy.mockRestore();
    }
  });
});

// ── WP2: names and one caret, nothing else ──

describe('FileExplorer rows: the prototype tree', () => {
  const TREE: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      { name: 'reports', relativePath: 'reports', type: 'directory', children: [] },
      {
        name: 'docs',
        relativePath: 'docs',
        type: 'directory',
        children: [{ name: 'a.md', relativePath: 'docs/a.md', type: 'file' }],
      },
      { name: 'brief.md', relativePath: 'brief.md', type: 'file' },
    ],
  };

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
  });

  // The folder icon repeated what the caret said and the file icon repeated
  // what the extension said. Both are gone; the row is a name and a caret.
  it('renders no folder or per-extension file icons', () => {
    const { container } = renderExplorer({ fileTree: TREE });
    // The iconify glyphs mounted as <svg> siblings of the name; lucide's
    // Folder/FolderOpen did too. What survives in a row is at most the caret.
    expect(container.querySelector('.iconify')).toBeNull();
    const row = screen.getByText('brief.md').closest('button')!;
    expect(row.querySelectorAll('svg')).toHaveLength(0);
  });

  it('gives a childless folder the caret, like any folder', () => {
    renderExplorer({ fileTree: TREE });
    // Without the caret an empty folder reads as a file.
    const empty = screen.getByText('reports').closest('button')!;
    expect(empty.querySelectorAll('svg')).toHaveLength(1);
    expect(empty).toHaveAttribute('aria-expanded');

    const withKids = screen.getByText('docs').closest('button')!;
    expect(withKids.querySelectorAll('svg')).toHaveLength(1);
  });

  it('shows one muted, inert "Empty" row under an open empty folder', () => {
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [
        {
          name: 'outer',
          relativePath: 'outer',
          type: 'directory',
          children: [{ name: 'reports', relativePath: 'outer/reports', type: 'directory', children: [] }],
        },
      ],
    };
    renderExplorer({ fileTree: tree });
    // Depth 2 starts closed, so nothing says "Empty" until it is opened.
    const reports = screen.getByText('reports').closest('button')!;
    expect(reports).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Empty')).not.toBeInTheDocument();

    fireEvent.click(reports);
    expect(reports).toHaveAttribute('aria-expanded', 'true');
    const emptyRows = screen.getAllByText('Empty');
    expect(emptyRows).toHaveLength(1);
    const emptyRow = emptyRows[0].closest('[data-tree-empty]') as HTMLElement;
    expect(emptyRow).toHaveClass('text-ink-faint');
    // A statement, not a row: no controls, no path, nothing to focus.
    expect(emptyRow.querySelector('button, [tabindex], svg')).toBeNull();
    expect(emptyRow).not.toHaveAttribute('data-tree-path');
    // One indent step deeper than the folder, where a first child would sit.
    expect(emptyRow.style.paddingLeft).toBe(`${parseInt(reports.parentElement!.style.paddingLeft) + 13}px`);

    fireEvent.click(reports);
    expect(screen.queryByText('Empty')).not.toBeInTheDocument();
  });

  it('truncates a long file name in the middle, keeping its last 8 characters', () => {
    const name = 'Sidebar-Rows-Say-What-They-Are.md';
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [{ name, relativePath: name, type: 'file' }],
    };
    renderExplorer({ fileTree: tree });
    const row = screen.getByRole('button', { name });
    const lead = row.querySelector('[data-name-lead]')!;
    const tail = row.querySelector('[data-name-tail]')!;
    // The lead is what shrinks behind an ellipsis; the tail never does.
    expect(lead.textContent).toBe('Sidebar-Rows-Say-What-The');
    expect(lead).toHaveClass('truncate');
    expect(tail.textContent).toBe('y-Are.md');
    expect(tail).toHaveClass('flex-none');
    expect(tail).not.toHaveClass('truncate');
    // Together they are the whole name, so a name that fits is unchanged.
    expect(`${lead.textContent}${tail.textContent}`).toBe(name);
  });

  it('renders a short file name whole, in one piece', () => {
    renderExplorer({ fileTree: TREE });
    const name = screen.getByText('brief.md');
    expect(name.tagName).toBe('SPAN');
    expect(name).toHaveClass('truncate');
    expect(name.closest('button')!.querySelector('[data-name-tail]')).toBeNull();
  });

  it('keeps end truncation for a folder name — no extension to protect', () => {
    const folder = 'a-very-long-folder-name-that-will-not-fit';
    const tree: FileTreeEntry = {
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [{ name: folder, relativePath: folder, type: 'directory', children: [] }],
    };
    renderExplorer({ fileTree: tree });
    const name = screen.getByText(folder);
    expect(name).toHaveClass('truncate');
    expect(name.closest('button')!.querySelector('[data-name-tail]')).toBeNull();
  });

  it('marks directory rows with aria-expanded and the open file with aria-current', () => {
    renderExplorer({ fileTree: TREE, openFilePath: 'docs/a.md' });
    expect(screen.getByText('docs').closest('button')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('a.md').closest('button')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('brief.md').closest('button')).toHaveAttribute('aria-current', 'false');
  });

  // The one prototype context-menu item the platform never had.
  // Root-anchored, so the text pasted into a Markdown link opens the file from
  // any folder rather than resolving against the linking file's own folder.
  it('offers Copy path in the context menu and writes the root-anchored entry path', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('brief.md'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Copy path/i }));
    });
    expect(writeText).toHaveBeenCalledWith(`/${kbPath('brief.md')}`);
  });

  it('copies a nested entry as its full root-anchored path', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('a.md'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Copy path/i }));
    });
    expect(writeText).toHaveBeenCalledWith(`/${kbPath('docs/a.md')}`);
  });

  // The root row is the CHECKOUT folder — copying its path hands over the
  // repository, which is not a destination anything links to.
  it('does not offer Copy path on the tree\'s root row', () => {
    renderExplorer({ fileTree: TREE });
    fireEvent.contextMenu(screen.getByText('reports'));
    expect(screen.getByRole('menuitem', { name: /Copy path/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.contextMenu(screen.getAllByText(KB_DIR)[0]);
    expect(screen.queryByRole('menuitem', { name: /Copy path/i })).not.toBeInTheDocument();
  });

  it('offers Copy path on a folder row too', () => {
    renderExplorer({ fileTree: TREE });
    fireEvent.contextMenu(screen.getByText('reports'));
    expect(screen.getByRole('menuitem', { name: /Copy path/i })).toBeInTheDocument();
  });

  // MenuPanel is presentation only, so the dismissal is the caller's — and a
  // menu you can only close by picking something is a keyboard trap.
  it('closes the context menu on Escape and hands focus back to the row', async () => {
    renderExplorer({ fileTree: TREE });
    const row = screen.getByText('brief.md').closest('button')!;
    fireEvent.contextMenu(screen.getByText('brief.md'));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(row);
  });

  it('closes the context menu on an outside click', async () => {
    renderExplorer({ fileTree: TREE });
    fireEvent.contextMenu(screen.getByText('brief.md'));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await act(async () => {
      fireEvent.mouseDown(document.body);
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('still deletes from the context menu, once confirmed', async () => {
    const deleteEntry = vi.fn(async () => {});
    renderExplorer({ fileTree: TREE, deleteEntry });
    fireEvent.contextMenu(screen.getByText('brief.md'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/i }));
    });
    expect(deleteEntry).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });
    expect(deleteEntry).toHaveBeenCalledWith(kbPath('brief.md'));
  });

  // WP6: the tree consumes the SHARED, workspace-relative set. The two path
  // spaces are joined in the provider; here the row just has to light up for
  // the path the tree actually holds.
  it('marks a row whose file has an open change request', () => {
    renderExplorer({
      fileTree: TREE,
      openChangeRequestPaths: ['brief.md'],
    });
    const marked = screen.getByText('brief.md').closest('button')!;
    expect(marked.querySelector('[title="Open change request"]')).not.toBeNull();
    const unmarked = screen.getByText('docs').closest('button')!;
    expect(unmarked.querySelector('[title="Open change request"]')).toBeNull();
  });

  /**
   * The tree shows files from two places: this branch, and the caller's own
   * open change requests. A proposed file that does not exist on the branch
   * is synthesized in — coloured differently, and a click opens the change
   * request, because there is no content on this branch to open.
   */
  it('shows my proposed-only file as a suggestion row that opens the change request', async () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([['docs/new-idea.md', 12]]),
    });

    // Synthesized into its real place in the tree, under `docs/`.
    const row = screen
      .getByTitle('Proposed by you: opens the change request')
      .closest('button')!;
    expect(row).toHaveTextContent('new-idea.md');
    expect(row.className).toContain('text-accent');

    // The click opens the SHARED change-request dialog — there is no content
    // on this branch to open.
    fireEvent.click(row);
    expect(
      await screen.findByRole('dialog', { name: /Change request: Suggested change/ }),
    ).toBeInTheDocument();
  });

  /**
   * "Not in the tree" is ambiguous: new on the suggestions branch, or FILTERED
   * by the server (.bevelignore, read gates). The overlay may only resurrect
   * the first — a proposal under a hidden root folder must not conjure that
   * folder back into the sidebar.
   */
  it('does not synthesize a row under a root folder the server hid', () => {
    renderExplorer({
      fileTree: TREE,
      // `Plugins` is not in TREE — the server filtered it (bevelignored). The
      // touched file underneath must NOT appear.
      minePaths: new Map([['Plugins/newsletter/SKILL.md', 12]]),
    });
    expect(screen.queryByTitle('Proposed by you: opens the change request')).toBeNull();
    expect(screen.queryByText('Plugins')).toBeNull();
    expect(screen.queryByText('SKILL.md')).toBeNull();
  });

  it('keeps a file that exists on the branch as a normal row even when my request touches it', () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([['brief.md', 12]]),
    });

    // Not synthesized, not recoloured — the branch's own file wins, and the
    // open-request signal for it stays the amber dot (asserted above).
    expect(screen.queryByTitle('Proposed by you: opens the change request')).toBeNull();
    const row = screen.getByText('brief.md').closest('button')!;
    expect(row.className).not.toContain('text-accent');
    // A normal row opens the FILE, never the dialog.
    fireEvent.click(row);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /**
   * A proposed-only file's access lives where the file does: on the change
   * request's branch. Its right-click offers Manage access, and the sheet is
   * handed that request — never the viewed branch, where the file is absent.
   */
  it('opens Manage access on a proposed-only file against its change request', () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([['docs/new-idea.md', 12]]),
    });

    const row = screen.getByTitle('Proposed by you: opens the change request').closest('button')!;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });

    // Only what applies to a file this branch does not have.
    expect(screen.queryByRole('menuitem', { name: /Rename/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Delete/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Download/i })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage access/i }));

    const dialog = screen.getByTestId('manage-access-dialog');
    expect(dialog.dataset.path).toBe(kbPath('docs/new-idea.md'));
    expect(JSON.parse(dialog.dataset.proposal!)).toEqual({
      number: 12,
      branch: 'suggestions/me/knowledge',
    });
  });

  it('keeps an existing file on the viewed branch even when my request modifies it', () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([['brief.md', 12]]),
    });

    fireEvent.contextMenu(screen.getByText('brief.md'), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage access/i }));

    const dialog = screen.getByTestId('manage-access-dialog');
    expect(dialog.dataset.path).toBe(kbPath('brief.md'));
    // No proposal, no pinned workspace: the ambient branch, exactly as before.
    expect(JSON.parse(dialog.dataset.proposal!)).toBeNull();
    expect(dialog.dataset.workspace).toBe('');
  });

  /**
   * An inherited grant on a proposed file was read on the request's branch, so
   * following it to the folder keeps editing there — the folder path alone
   * would resolve to the viewed branch.
   */
  it('keeps the change request when a proposed file retargets to its folder', () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([['docs/new-idea.md', 12]]),
    });

    const row = screen.getByTitle('Proposed by you: opens the change request').closest('button')!;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage access/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage docs →' }));

    const dialog = screen.getByTestId('manage-access-dialog');
    expect(dialog.dataset.path).toBe('docs');
    expect(JSON.parse(dialog.dataset.proposal!)).toEqual({
      number: 12,
      branch: 'suggestions/me/knowledge',
    });
  });

  it('retargets an ordinary file to its folder on the viewed branch', () => {
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('brief.md'), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage access/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage docs →' }));

    const dialog = screen.getByTestId('manage-access-dialog');
    expect(dialog.dataset.path).toBe('docs');
    expect(JSON.parse(dialog.dataset.proposal!)).toBeNull();
  });

  it('forgets a retargeted change request on the next right-click', () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([['docs/new-idea.md', 12]]),
    });

    const row = screen.getByTitle('Proposed by you: opens the change request').closest('button')!;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage access/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage docs →' }));

    // A fresh right-click on an ordinary file is a new sheet on the viewed branch.
    fireEvent.contextMenu(screen.getByText('brief.md'), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage access/i }));

    const dialog = screen.getByTestId('manage-access-dialog');
    expect(dialog.dataset.path).toBe(kbPath('brief.md'));
    expect(JSON.parse(dialog.dataset.proposal!)).toBeNull();
  });
});

// ── Taking a suggestion back from the row that shows it ──
//
// Withdraw already existed — on the file page's change box, and in the
// change-request dialog. Neither is where the accent-coloured row leads, and
// the notice that announced the suggestion said nothing about undoing it, so
// the reporter concluded an accidental upload was permanent. The row's
// right-click menu is where the user looks; this is that menu.
describe('FileExplorer: withdrawing my own suggestion from its row', () => {
  const TREE: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: 'docs',
        relativePath: 'docs',
        type: 'directory',
        children: [{ name: 'a.md', relativePath: 'docs/a.md', type: 'file' }],
      },
      { name: 'brief.md', relativePath: 'brief.md', type: 'file' },
    ],
  };
  const PROPOSED = 'docs/new-idea.md';
  const proposedRow = () =>
    screen.getByTitle('Proposed by you: opens the change request').closest('button')!;

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    cancelMocks.cancelPullRequest.mockReset();
    cancelMocks.cancelPullRequest.mockResolvedValue({ ok: true });
  });

  it('offers Withdraw suggestion on a proposed row of my own request', () => {
    renderExplorer({ fileTree: TREE, minePaths: new Map([[PROPOSED, 12]]) });
    fireEvent.contextMenu(proposedRow(), { clientX: 40, clientY: 40 });
    expect(screen.getByRole('menuitem', { name: /Withdraw suggestion/i })).toBeInTheDocument();
  });

  /**
   * The rows are synthesized from `/mine` today, so this is the gate holding
   * the line rather than a case the tree can reach — which is exactly why it
   * is tested. An owner seeing another user's proposal must be offered no
   * Withdraw: their "no" is Decline, and it stays in the dialog.
   */
  it('offers no Withdraw on a proposed row from someone else’s request', () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([[PROPOSED, 12]]),
      // The row is there; the request is not the caller's.
      mineNumbers: [],
    });
    fireEvent.contextMenu(proposedRow(), { clientX: 40, clientY: 40 });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Withdraw/i })).toBeNull();
    // And nothing else about the row changed.
    expect(screen.getByRole('menuitem', { name: /Manage access/i })).toBeInTheDocument();
  });

  it('names the file in the confirmation when the request carries one', async () => {
    renderExplorer({ fileTree: TREE, minePaths: new Map([[PROPOSED, 12]]) });
    fireEvent.contextMenu(proposedRow(), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Withdraw suggestion/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Withdraw suggestion' });
    expect(dialog).toHaveTextContent('Withdraw new-idea.md?');
  });

  /**
   * Withdrawal is per REQUEST: a multi-file drop became one change request,
   * and cancelling it cancels all of it. The user right-clicked one row, so
   * the count is said before they confirm — not discovered afterwards.
   */
  it('says the whole suggestion goes when the request carries several files', async () => {
    renderExplorer({
      fileTree: TREE,
      minePaths: new Map([[PROPOSED, 12]]),
      crFiles: ['docs/new-idea.md', 'docs/budget.csv', 'docs/plan.md'],
    });
    fireEvent.contextMenu(proposedRow(), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Withdraw suggestion/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Withdraw suggestion' });
    expect(dialog).toHaveTextContent('This withdraws the whole suggestion: 3 files');
    // The single-file sentence must not also be there — it would name one of
    // the three and contradict the count.
    expect(dialog).not.toHaveTextContent('new-idea.md');
  });

  it('cancels the request and the row goes, without a reload', async () => {
    const view = renderExplorer({ fileTree: TREE, minePaths: new Map([[PROPOSED, 12]]) });
    const stale = vi.fn();
    window.addEventListener(PR_STALE_EVENT, stale);
    try {
      fireEvent.contextMenu(proposedRow(), { clientX: 40, clientY: 40 });
      fireEvent.click(screen.getByRole('menuitem', { name: /Withdraw suggestion/i }));
      const dialog = await screen.findByRole('dialog', { name: 'Withdraw suggestion' });

      // Nothing is sent until Confirm.
      expect(cancelMocks.cancelPullRequest).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
      });

      // The existing author-cancel path, called with the REQUEST number —
      // not the path, and not a new endpoint of the tree's own.
      expect(cancelMocks.cancelPullRequest).toHaveBeenCalledWith(12);
      // The signal every consumer of the request list listens for. This is
      // what takes the row away: `/mine` stops carrying the request.
      expect(stale).toHaveBeenCalled();

      view.requestWithdrawn(12);
      expect(screen.queryByTitle('Proposed by you: opens the change request')).toBeNull();
      expect(screen.queryByText('new-idea.md')).toBeNull();
    } finally {
      window.removeEventListener(PR_STALE_EVENT, stale);
    }
  });

  /**
   * Already applied, or declined meanwhile. The rows must still re-read from
   * the server — a refused cancel means the row was describing something no
   * longer open, and leaving it there is the one outcome worse than the error.
   */
  it('refreshes the rows even when the cancel is refused', async () => {
    cancelMocks.cancelPullRequest.mockRejectedValue(new Error('Change request #12 is already merged'));
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const stale = vi.fn();
    window.addEventListener(PR_STALE_EVENT, stale);
    try {
      renderExplorer({ fileTree: TREE, minePaths: new Map([[PROPOSED, 12]]) });
      fireEvent.contextMenu(proposedRow(), { clientX: 40, clientY: 40 });
      fireEvent.click(screen.getByRole('menuitem', { name: /Withdraw suggestion/i }));
      const dialog = await screen.findByRole('dialog', { name: 'Withdraw suggestion' });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
      });

      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      expect(String(alertSpy.mock.calls[0][0])).toMatch(/already merged/);
      expect(stale).toHaveBeenCalled();
    } finally {
      window.removeEventListener(PR_STALE_EVENT, stale);
      alertSpy.mockRestore();
    }
  });

  it('leaves an ordinary row’s menu without a Withdraw', () => {
    renderExplorer({ fileTree: TREE, minePaths: new Map([[PROPOSED, 12]]) });
    fireEvent.contextMenu(screen.getByText('brief.md'), { clientX: 40, clientY: 40 });
    expect(screen.queryByRole('menuitem', { name: /Withdraw/i })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Delete/i })).toBeInTheDocument();
  });
});

// ── The right-click menu has to land on screen ──
//
// The panel is `position: fixed`, so whatever falls past the bottom edge of
// the window is unreachable: the page will not scroll to a fixed box, and the
// wheel scrolls the tree out from under a menu that stays where it was. A
// folder's menu is nine rows, so pinning it to the raw pointer put `Manage
// access`, `Rename` and `Delete` below the fold for any right-click in the
// lower quarter of the sidebar.
/** jsdom's own viewport, read at import before any test has stubbed it. */
const REAL_VIEWPORT = { width: window.innerWidth, height: window.innerHeight };

describe('FileExplorer right-click: the menu stays inside the window', () => {
  const TREE: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      { name: 'reports', relativePath: 'reports', type: 'directory', children: [] },
      { name: 'brief.md', relativePath: 'brief.md', type: 'file' },
    ],
  };

  const MENU_W = 200;
  const MENU_H = 300;

  // jsdom lays nothing out, so every `offsetWidth`/`offsetHeight` is 0 and the
  // placement would have nothing to react to. Give a size to the one element
  // the hook measures: the fixed wrapper, identified by the `role="menu"`
  // panel it holds.
  const isMenuBox = (el: HTMLElement) => el.firstElementChild?.getAttribute('role') === 'menu';
  let restoreLayout: (() => void) | null = null;

  function stubViewport(width: number, height: number) {
    const w = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
    const h = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    // jsdom defines these as own accessors on `window`, so the descriptor is
    // real and putting it back restores the getter rather than freezing a
    // number in its place.
    const iw = Object.getOwnPropertyDescriptor(window, 'innerWidth')!;
    const ih = Object.getOwnPropertyDescriptor(window, 'innerHeight')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return isMenuBox(this) ? MENU_W : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return isMenuBox(this) ? MENU_H : 0;
      },
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
    restoreLayout = () => {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', w);
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', h);
      Object.defineProperty(window, 'innerWidth', iw);
      Object.defineProperty(window, 'innerHeight', ih);
    };
  }

  /** The fixed wrapper the placement writes to: the `role="menu"` panel's parent. */
  const menuBox = () => screen.getByRole('menu').parentElement as HTMLElement;

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
  });

  afterEach(() => {
    restoreLayout?.();
    restoreLayout = null;
  });

  it('flips a folder menu above the pointer when it would run off the bottom', () => {
    stubViewport(1280, 800);
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('reports'), { clientX: 120, clientY: 760 });

    // Above the pointer, with the 4px gap that keeps the cursor off the last
    // row: 760 - 4 - 300. Without the gap the pointer would come to rest on
    // `Delete`, which is exactly the row it should not be resting on.
    const box = menuBox();
    expect(box.style.top).toBe('456px');
    expect(parseInt(box.style.top, 10) + MENU_H).toBeLessThanOrEqual(window.innerHeight);
  });

  it('keeps every row of a folder menu reachable, Manage access included', () => {
    stubViewport(1280, 800);
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('reports'), { clientX: 120, clientY: 780 });

    // The impact line, asserted: the row that is the only route to a folder's
    // access control has to be inside the window, not merely rendered.
    expect(screen.getByRole('menuitem', { name: /Manage access/i })).toBeInTheDocument();
    const top = parseInt(menuBox().style.top, 10);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + MENU_H).toBeLessThanOrEqual(window.innerHeight - 8);
  });

  it('leaves a menu that already fits where the pointer put it', () => {
    stubViewport(1280, 800);
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('brief.md'), { clientX: 120, clientY: 100 });

    // Down and to the right of the pointer is what every desktop shell does,
    // and it leaves the cursor on the first row, which is never destructive.
    const box = menuBox();
    expect(box.style.top).toBe('100px');
    expect(box.style.left).toBe('120px');
  });

  it('clamps to the top margin when the window is shorter than the menu', () => {
    stubViewport(1280, 250);
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('reports'), { clientX: 120, clientY: 200 });

    // Neither side fits, so the panel keeps its top rows rather than losing
    // both ends.
    expect(menuBox().style.top).toBe('8px');
  });

  it('re-places an open menu when the window is resized under it', () => {
    stubViewport(1280, 800);
    renderExplorer({ fileTree: TREE });

    // Opens with room to spare, so the menu sits at the pointer.
    fireEvent.contextMenu(screen.getByText('reports'), { clientX: 120, clientY: 400 });
    expect(menuBox().style.top).toBe('400px');

    // Shrink the window with the menu still open. Dragging a window edge would
    // have closed it, since that is a mousedown outside the panel, but zoom,
    // fullscreen and OS window snapping resize without one.
    act(() => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
      window.dispatchEvent(new Event('resize'));
    });

    // 400 + 300 no longer fits under 500, and 400 - 4 - 300 clears the margin,
    // so it flips rather than hanging off the bottom of the new viewport.
    expect(menuBox().style.top).toBe('96px');
  });

  it('pulls the menu back from the right edge of the window', () => {
    stubViewport(300, 800);
    renderExplorer({ fileTree: TREE });

    fireEvent.contextMenu(screen.getByText('brief.md'), { clientX: 250, clientY: 100 });

    // 300 - 200 - 8: the whole panel, not just its left edge, is on screen.
    expect(menuBox().style.left).toBe('92px');
  });
});

// The stub above is only safe if it puts the window back. A viewport left at
// the last case's 300px would silently narrow whatever runs next, including a
// block someone appends below this one.
describe('FileExplorer right-click: the viewport stub cleans up after itself', () => {
  it('leaves window.innerWidth and innerHeight as it found them', () => {
    expect(window.innerWidth).toBe(REAL_VIEWPORT.width);
    expect(window.innerHeight).toBe(REAL_VIEWPORT.height);
  });
});

// Delete asked nothing and a drop moved a file into another folder without a
// word about what that means. Both now ask first — and a move says that access
// follows the destination, plus whatever else about it is worth knowing.
describe('FileExplorer: delete and move ask first', () => {
  const DRAG_MIME = 'application/x-workspace-path';
  const KB = 'knowledge-base';
  const TREE: FileTreeEntry = rootedAtCheckout({
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: KB,
        relativePath: KB,
        type: 'directory',
        children: [
          {
            name: 'KnowledgeBase',
            relativePath: `${KB}/KnowledgeBase`,
            type: 'directory',
            children: [
              {
                name: 'Legal',
                relativePath: `${KB}/KnowledgeBase/Legal`,
                type: 'directory',
                children: [
                  { name: 'contract.pdf', relativePath: `${KB}/KnowledgeBase/Legal/contract.pdf`, type: 'file' },
                  { name: 'access.md', relativePath: `${KB}/KnowledgeBase/Legal/access.md`, type: 'file' },
                  {
                    name: 'Old',
                    relativePath: `${KB}/KnowledgeBase/Legal/Old`,
                    type: 'directory',
                    children: [
                      { name: 'nda.md', relativePath: `${KB}/KnowledgeBase/Legal/Old/nda.md`, type: 'file' },
                      // The folder in Juan's case carries its own rules, which
                      // travel with it — the reason the resolver answers the
                      // same holders on both sides of its move.
                      { name: 'access.md', relativePath: `${KB}/KnowledgeBase/Legal/Old/access.md`, type: 'file' },
                    ],
                  },
                ],
              },
              { name: 'Sales', relativePath: `${KB}/KnowledgeBase/Sales`, type: 'directory', children: [] },
            ],
          },
          { name: 'Data', relativePath: `${KB}/Data`, type: 'directory', children: [] },
        ],
      },
    ],
  });
  const CONTRACT = `${KB}/KnowledgeBase/Legal/contract.pdf`;

  /** One side of the prospective-access answer. */
  type Side = { read?: unknown[]; write?: unknown[] };
  const group = (name: string) => ({ kind: 'group', name });
  const person = (name: string, email: string) => ({ kind: 'person', name, email });

  /**
   * Answer the move dialog's access lookup with these before/after holders —
   * and the `changes` the server derives from the resolver, which this stand-in
   * derives from the two sides, since no rule here denies anyone by name — and
   * everything else (the destination-writable preflight) with a writable
   * verdict; the warnings suite covers that one on its own.
   */
  function answerAccess(before: Side, after: Side, opts: { canWrite?: boolean } = {}) {
    const side = (s: Side) => ({ read: s.read ?? [], write: s.write ?? [] });
    const keyOf = (p: unknown) => {
      const { kind, name, email } = p as { kind: string; name: string; email?: string };
      return kind === 'person' ? `person:${(email ?? name).toLowerCase()}` : `${kind}:${name.toLowerCase()}`;
    };
    const changesOf = (b: Side, a: Side) => {
      const lose: unknown[] = [];
      const gain: unknown[] = [];
      for (const verb of ['read', 'write'] as const) {
        const had = new Set((b[verb] ?? []).map(keyOf));
        const has = new Set((a[verb] ?? []).map(keyOf));
        for (const p of b[verb] ?? []) if (!has.has(keyOf(p))) lose.push({ ...(p as object), verb });
        for (const p of a[verb] ?? []) if (!had.has(keyOf(p))) gain.push({ ...(p as object), verb });
      }
      return { lose, gain };
    };
    mockAuthFetch.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes('/access/prospective')) {
        return {
          ok: true,
          json: async () => ({ before: side(before), after: side(after), changes: changesOf(before, after) }),
        };
      }
      if (u.includes('/access?')) {
        return { ok: true, json: async () => ({ canWrite: opts.canWrite ?? true }) };
      }
      // Anything else is another case's call, left unanswered as it was
      // before the move dialog asked about access at all.
      return undefined;
    });
  }

  /** The move dialog once its access lookup has landed. */
  async function openMoveDialog(rowName: string, sourcePath: string) {
    await dropOn(rowName, sourcePath);
    await waitFor(() =>
      expect(
        mockAuthFetch.mock.calls.some((c) => String(c[0]).includes('/access/prospective')),
      ).toBe(true),
    );
    // Let the answer render.
    await act(async () => {});
    return screen.getByRole('dialog');
  }

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    // Most cases are not about the access change; default to one that found
    // nothing so the dialog settles instead of sitting on its fallback note.
    answerAccess({}, {});
  });
  // The branch model is module-global; put back what the shared test setup
  // applied, so a case that protects `main` does not leak into the next suite.
  afterEach(() => {
    configureBranchModel({
      defaultBranch: 'target-company-state',
      protectedBranches: ['current-company-state', 'target-company-state'],
    });
  });

  /** Open Legal so its rows render (Knowledge's children start collapsed). */
  function openLegal() {
    fireEvent.click(screen.getByText('Legal'));
  }

  async function dropOn(rowName: string, sourcePath: string) {
    await act(async () => {
      fireEvent.drop(screen.getByText(rowName), {
        dataTransfer: {
          getData: (t: string) => (t === DRAG_MIME ? sourcePath : ''),
          files: [],
        },
      });
    });
  }

  async function chooseDelete(rowName: string) {
    fireEvent.contextMenu(screen.getByText(rowName));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/i }));
    });
  }

  describe('delete', () => {
    it('names the file and deletes it on Confirm', async () => {
      const { deleteEntry } = renderExplorer({ fileTree: TREE });
      openLegal();
      await chooseDelete('contract.pdf');
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveTextContent('Delete contract.pdf?');
      expect(deleteEntry).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      });
      expect(deleteEntry).toHaveBeenCalledWith(CONTRACT);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('counts every file under a folder, nested ones included', async () => {
      renderExplorer({ fileTree: TREE });
      await chooseDelete('Legal');
      // `contract.md`, `access.md`, `Old/nda.md` and `Old/access.md` — the
      // nested ones and the rules files count, because the delete takes them.
      expect(screen.getByRole('dialog')).toHaveTextContent('Delete Legal and its 4 files?');
    });

    it('deletes nothing on Cancel', async () => {
      const { deleteEntry } = renderExplorer({ fileTree: TREE });
      await chooseDelete('Sales');
      expect(screen.getByRole('dialog')).toHaveTextContent('Delete Sales and its 0 files?');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(deleteEntry).not.toHaveBeenCalled();
    });

    /**
     * Deleting the file on screen moves the address to the tab the delete
     * left active, replacing the entry. The workspace closes the tab; without
     * the address moving too, the file page kept waiting on "Opening…" for
     * the file that was gone. Whether it was on screen is the workspace's
     * answer when the delete lands (`closedActive`), not the tree's guess
     * from when it was asked.
     */
    describe('the file on screen', () => {
      const NDA = `${KB}/KnowledgeBase/Legal/Old/nda.md`;
      const KEEP = `${KB}/KnowledgeBase/Legal/access.md`;
      // In the KnowledgeBase space, in the draft the workspace is on.
      const ON_SCREEN_PATH = '/knowledge/KnowledgeBase/Legal/contract.pdf';
      const IN_DRAFT = '?draft=alice%2Fdraft';
      const ON_SCREEN = `${ON_SCREEN_PATH}${IN_DRAFT}`;

      async function deleteRow(
        row: string,
        deleteEntry: ReturnType<typeof vi.fn>,
        openFilePath = CONTRACT,
        fileOnScreen?: boolean,
      ) {
        renderExplorer({ fileTree: TREE, openFilePath, deleteEntry, initialEntries: [ON_SCREEN], fileOnScreen });
        // The tree reveals the file on screen, so its folders are already open.
        if (fileOnScreen === false) openLegal();
        await chooseDelete(row);
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        });
      }
      const pathname = () => screen.getByTestId('location-pathname').textContent;
      const search = () => screen.getByTestId('location-search').textContent;
      const navigationType = () => screen.getByTestId('location-navigation-type').textContent;

      it('lands on the tab that is left, in the same draft, replacing the entry', async () => {
        await deleteRow('contract.pdf', vi.fn().mockResolvedValue({ activePath: KEEP, closedActive: true }));
        await waitFor(() =>
          expect(pathname()).toBe('/knowledge/KnowledgeBase/Legal/access.md'),
        );
        expect(search()).toBe(IN_DRAFT);
        expect(navigationType()).toBe('REPLACE');
      });

      it('lands on the space with no file open, in the same draft, when no tab is left', async () => {
        await deleteRow('contract.pdf', vi.fn().mockResolvedValue({ activePath: null, closedActive: true }));
        await waitFor(() => expect(pathname()).toBe('/knowledge/KnowledgeBase'));
        expect(search()).toBe(IN_DRAFT);
        expect(navigationType()).toBe('REPLACE');
      });

      it('lands when the folder deleted holds the file on screen', async () => {
        const deleteEntry = vi.fn().mockResolvedValue({ activePath: KEEP, closedActive: true });
        await deleteRow('Old', deleteEntry, NDA);
        expect(deleteEntry).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Legal/Old`);
        await waitFor(() =>
          expect(pathname()).toBe('/knowledge/KnowledgeBase/Legal/access.md'),
        );
      });

      it('leaves the page as it is when the file deleted is not the one on screen', async () => {
        const deleteEntry = vi.fn().mockResolvedValue({ activePath: CONTRACT, closedActive: false });
        await deleteRow('Sales', deleteEntry);
        expect(deleteEntry).toHaveBeenCalledWith(`${KB}/KnowledgeBase/Sales`);
        expect(pathname()).toBe(ON_SCREEN_PATH);
        expect(navigationType()).toBe('POP');
      });

      it('lands when the file came on screen while the delete ran', async () => {
        // Another file was open when the delete was asked; by the time it
        // landed the person had switched to the one it took.
        await deleteRow('contract.pdf', vi.fn().mockResolvedValue({ activePath: KEEP, closedActive: true }), NDA);
        await waitFor(() =>
          expect(pathname()).toBe('/knowledge/KnowledgeBase/Legal/access.md'),
        );
        expect(navigationType()).toBe('REPLACE');
      });

      it('moves nothing while the app shows a page of its own in place of the file', async () => {
        const deleteEntry = vi.fn().mockResolvedValue({ activePath: KEEP, closedActive: true });
        await deleteRow('contract.pdf', deleteEntry, CONTRACT, false);
        expect(deleteEntry).toHaveBeenCalledWith(CONTRACT);
        expect(pathname()).toBe(ON_SCREEN_PATH);
        expect(navigationType()).toBe('POP');
      });

      it('leaves the address as it is when the delete is called off over unsaved edits', async () => {
        await deleteRow('contract.pdf', vi.fn().mockResolvedValue(false));
        expect(pathname()).toBe(ON_SCREEN_PATH);
        expect(navigationType()).toBe('POP');
      });

      it('leaves the address as it is when the delete fails', async () => {
        const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          await deleteRow('contract.pdf', vi.fn().mockRejectedValue(new Error('refused')));
          expect(alert).toHaveBeenCalledWith(expect.stringContaining('refused'));
          expect(pathname()).toBe(ON_SCREEN_PATH);
          expect(navigationType()).toBe('POP');
        } finally {
          alert.mockRestore();
          error.mockRestore();
        }
      });
    });
  });

  describe('move', () => {
    it('says nobody loses or gains access when the lookup finds no change, and moves on Confirm', async () => {
      const { moveEntry } = renderExplorer({ fileTree: TREE });
      const dialog = await openMoveDialog('Sales', CONTRACT);
      expect(dialog).toHaveTextContent("Move contract.pdf to Sales? Nobody's access changes.");
      // A move between two folders of the same root, on a draft: nothing else to say.
      expect(screen.queryAllByRole('note')).toHaveLength(0);
      expect(moveEntry).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Move' }));
      });
      expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Sales/contract.pdf`);
    });

    it('sends nothing on Cancel', async () => {
      const { moveEntry } = renderExplorer({ fileTree: TREE });
      await openMoveDialog('Sales', CONTRACT);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(moveEntry).not.toHaveBeenCalled();
      // The lookup describes the move; it never performs any part of it.
      expect(
        mockAuthFetch.mock.calls.every((c) => String(c[0]).includes('/access')),
      ).toBe(true);
    });

    it('drops an open confirmation when the workspace changes under it', async () => {
      const { moveEntry, switchWorkspace } = renderExplorer({ fileTree: TREE, workspaceId: 'draft-a' });
      await dropOn('Sales', CONTRACT);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      await act(async () => {
        switchWorkspace('draft-b');
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      // Nor does switching back resurrect it.
      await act(async () => {
        switchWorkspace('draft-a');
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(moveEntry).not.toHaveBeenCalled();
    });

    it('does nothing on a drop onto the folder the entry is already in', async () => {
      const { moveEntry } = renderExplorer({ fileTree: TREE });
      await dropOn('Legal', CONTRACT);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(moveEntry).not.toHaveBeenCalled();
    });

    it('never asks about a platform file: the move is refused, not confirmed', async () => {
      // There used to be a warning here ("moving it changes how the platform
      // reads it") on a move the dialog then went ahead with. Moving one out
      // of its folder breaks the workspace, so it is not a choice to confirm.
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      try {
        const { moveEntry } = renderExplorer({ fileTree: TREE });
        await dropOn('Sales', `${KB}/KnowledgeBase/Legal/access.md`);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(moveEntry).not.toHaveBeenCalled();
        expect(alertSpy).toHaveBeenCalledWith('access.md is a platform file and stays in its folder.');
      } finally {
        alertSpy.mockRestore();
      }
    });

    it('warns when the move crosses from one root into another', async () => {
      renderExplorer({ fileTree: TREE });
      await openMoveDialog('Data', CONTRACT);
      expect(screen.getByRole('note')).toHaveTextContent(
        'This moves it out of KnowledgeBase/ into Data/ — the two roots are handled differently.',
      );
    });

    it('warns that a move into a folder the caller cannot write will be refused', async () => {
      configureBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
      answerAccess({}, {}, { canWrite: false });
      renderExplorer({ fileTree: TREE, workspaceId: 'main' });
      await dropOn('Sales', CONTRACT);
      expect(await screen.findByRole('note')).toHaveTextContent(
        "You can't write to Sales — the move will be refused.",
      );
      // The lookup is the folder's, repo-relative — what the access route resolves.
      const writable = mockAuthFetch.mock.calls
        .map((c) => String(c[0]))
        .find((u) => u.includes('/access?'));
      expect(writable).toContain(
        `/api/workspace/main/access?path=${encodeURIComponent('KnowledgeBase/Sales')}&kind=folder`,
      );
    });

    it('adds no refusal warning when the caller can write the destination', async () => {
      configureBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
      renderExplorer({ fileTree: TREE, workspaceId: 'main' });
      await openMoveDialog('Sales', CONTRACT);
      expect(screen.queryAllByRole('note')).toHaveLength(0);
    });
  });

  /**
   * A rename or a drop onto a name that is taken is refused by the server —
   * nothing is overwritten — and the sentence it sends ("A file named X
   * already exists in Y.") is what the sidebar shows, where the action was.
   * Neither refusal goes through `window.alert`, and neither moves a row.
   */
  describe('a destination that is already taken', () => {
    const TAKEN = 'A file named nda.md already exists in Legal.';

    async function startRename(rowName: string) {
      fireEvent.contextMenu(screen.getByText(rowName));
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: /Rename/i }));
      });
      return screen.getByRole('textbox') as HTMLInputElement;
    }

    async function typeAndSubmit(input: HTMLInputElement, name: string) {
      await act(async () => {
        fireEvent.change(input, { target: { value: name } });
        fireEvent.keyDown(input, { key: 'Enter' });
      });
    }

    it('shows the refusal in the rename box and keeps the box open on the name that was typed', async () => {
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      try {
        const moveEntry = vi.fn().mockRejectedValue(new Error(TAKEN));
        renderExplorer({ fileTree: TREE, moveEntry });
        openLegal();

        const input = await startRename('contract.pdf');
        await typeAndSubmit(input, 'nda.md');

        expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Legal/nda.md`);
        expect(screen.getByTestId('rename-error')).toHaveTextContent(TAKEN);
        // Still open, still holding what was typed: the name is there to fix.
        expect(screen.getByRole('textbox')).toHaveValue('nda.md');
        expect(alertSpy).not.toHaveBeenCalled();
      } finally {
        alertSpy.mockRestore();
      }
    });

    it('sends the rename once more after the name is changed, and closes the box when it lands', async () => {
      const moveEntry = vi.fn()
        .mockRejectedValueOnce(new Error(TAKEN))
        .mockResolvedValueOnce(undefined);
      renderExplorer({ fileTree: TREE, moveEntry });
      openLegal();

      const input = await startRename('contract.pdf');
      await typeAndSubmit(input, 'nda.md');
      expect(screen.getByTestId('rename-error')).toBeInTheDocument();

      // Editing clears the refusal — the new name has not been refused.
      await act(async () => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'deal.pdf' } });
      });
      expect(screen.queryByTestId('rename-error')).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      });
      expect(moveEntry).toHaveBeenLastCalledWith(CONTRACT, `${KB}/KnowledgeBase/Legal/deal.pdf`);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('ignores edits made while the rename is in flight, so the answer lands on the name it was about', async () => {
      // A name typed while the request is out would be thrown away by the row
      // unmounting on success, and a refusal coming back would appear under a
      // name it was never about. The box is frozen for that window instead.
      let land: (() => void) | undefined;
      const moveEntry = vi.fn().mockImplementation(
        () => new Promise<void>((resolve) => { land = resolve; }),
      );
      renderExplorer({ fileTree: TREE, moveEntry });
      openLegal();

      const input = await startRename('contract.pdf');
      await typeAndSubmit(input, 'nda.md');
      expect(moveEntry).toHaveBeenCalledTimes(1);

      const inFlight = screen.getByRole('textbox') as HTMLInputElement;
      expect(inFlight).toHaveAttribute('readonly');
      await act(async () => {
        fireEvent.change(inFlight, { target: { value: 'something-else.md' } });
        fireEvent.keyDown(inFlight, { key: 'Enter' });
      });
      // Neither the edit nor the second Enter took: one request, one name.
      expect(screen.getByRole('textbox')).toHaveValue('nda.md');
      expect(moveEntry).toHaveBeenCalledTimes(1);

      await act(async () => { land?.(); });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Legal/nda.md`);
    });

    it('an ordinary rename closes the box and moves the file, as before', async () => {
      const moveEntry = vi.fn().mockResolvedValue(undefined);
      renderExplorer({ fileTree: TREE, moveEntry });
      openLegal();

      const input = await startRename('contract.pdf');
      await typeAndSubmit(input, 'agreement.pdf');

      expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Legal/agreement.pdf`);
      expect(screen.queryByTestId('rename-error')).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('a refused drop says so under the row and leaves both entries where they were', async () => {
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      try {
        const clash = 'A file named contract.pdf already exists in Sales.';
        const moveEntry = vi.fn().mockRejectedValue(new Error(clash));
        renderExplorer({ fileTree: TREE, moveEntry });
        openLegal();

        await dropOn('Sales', CONTRACT);
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Move' }));
        });

        expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Sales/contract.pdf`);
        const notice = screen.getByTestId('tree-move-error');
        expect(notice).toHaveTextContent(clash);
        expect(notice).toHaveAttribute('role', 'alert');
        expect(alertSpy).not.toHaveBeenCalled();
        // The dragged row and the row it was dropped on both stayed.
        expect(screen.getByText('contract.pdf')).toBeInTheDocument();
        expect(screen.getByText('Sales')).toBeInTheDocument();

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Dismiss move error' }));
        });
        expect(screen.queryByTestId('tree-move-error')).not.toBeInTheDocument();
      } finally {
        alertSpy.mockRestore();
      }
    });

    /**
     * The one drag test that actually DRAGS.
     *
     * Every other drop here hands the handler a `dataTransfer` built by the
     * test, with the source path written in by hand. That skips the handshake:
     * `handleDragStart` writing the payload, and `handleDrop` reading it back
     * under the same MIME key — one key, the dragged row's path, since the
     * dialog stopped needing the row's kind. Stop setting the payload, rename
     * the key, or leave the row undraggable, and all of those tests still pass
     * while no real drag in the app does anything at all.
     *
     * This one grabs the row, lets the component's own `dragStart` fill a
     * DataTransfer that behaves like the browser's (what `setData` stores is
     * what `getData` returns), and drops THAT on the folder. So the refused
     * drag is evidenced end to end in the one place it can be: the criterion
     * has otherwise gone unevidenced through local, staging and production
     * testing, each time for want of a safe live fixture to drag.
     */
    it('a real drag — payload written by dragStart, read by drop — is refused with the sentence', async () => {
      const clash = 'A file named contract.pdf already exists in Sales.';
      const moveEntry = vi.fn().mockRejectedValue(new Error(clash));
      renderExplorer({ fileTree: TREE, moveEntry });
      openLegal();

      // A row you cannot pick up cannot be dragged onto anything.
      const source = screen.getByText('contract.pdf').closest('[draggable]');
      expect(source).toHaveAttribute('draggable', 'true');

      // Stands in for the browser's DataTransfer: a store, not a script.
      const store = new Map<string, string>();
      const dataTransfer = {
        setData: (type: string, value: string) => void store.set(type, value),
        getData: (type: string) => store.get(type) ?? '',
        files: [],
        items: undefined,
        effectAllowed: 'none',
        dropEffect: 'none',
      };

      await act(async () => {
        fireEvent.dragStart(source!, { dataTransfer });
      });
      // The component put the drag's subject where the drop handler looks.
      expect(store.get(DRAG_MIME)).toBe(CONTRACT);

      await act(async () => {
        fireEvent.drop(screen.getByText('Sales'), { dataTransfer });
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Move' }));
      });

      // The destination was derived from the dragged row, not from the test.
      expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Sales/contract.pdf`);
      expect(screen.getByTestId('tree-move-error')).toHaveTextContent(clash);
      // Both entries where they were: the tree still shows each row.
      expect(screen.getByText('contract.pdf')).toBeInTheDocument();
      expect(screen.getByText('Sales')).toBeInTheDocument();
    });

    it('a drop that lands says nothing', async () => {
      renderExplorer({ fileTree: TREE });
      openLegal();

      await dropOn('Sales', CONTRACT);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Move' }));
      });

      expect(screen.queryByTestId('tree-move-error')).not.toBeInTheDocument();
    });
  });

  // The move warning this replaced said only that access would follow the
  // destination's rules. A tester read that and could not tell what it meant
  // for anyone, so the dialog now names who loses and who gains — by the
  // group, role or person the grant names, never expanded into members.
  describe('move: who loses and who gains access', () => {
    it('names the group that loses access and the one that gains it', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess(
        { read: [group('Engineering')], write: [group('Engineering')] },
        { read: [group('Product')] },
      );
      const dialog = await openMoveDialog('Sales', CONTRACT);

      expect(dialog).toHaveTextContent('Move contract.pdf to Sales?');
      expect(dialog).not.toHaveTextContent("Nobody's access changes.");
      expect(screen.getByText('Will lose access:')).toBeInTheDocument();
      expect(screen.getByText('Engineering: can no longer open')).toBeInTheDocument();
      expect(screen.getByText('Engineering: can no longer edit')).toBeInTheDocument();
      expect(screen.getByText('Will gain access:')).toBeInTheDocument();
      expect(screen.getByText('Product: can open')).toBeInTheDocument();
    });

    it('shows only the lose block when nobody gains', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess({ write: [group('Engineering')] }, {});
      await openMoveDialog('Sales', CONTRACT);

      expect(screen.getByText('Engineering: can no longer edit')).toBeInTheDocument();
      expect(screen.queryByText('Will gain access:')).not.toBeInTheDocument();
    });

    it('shows only the gain block when nobody loses', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess({}, { read: [group('Product')] });
      await openMoveDialog('Sales', CONTRACT);

      expect(screen.getByText('Product: can open')).toBeInTheDocument();
      expect(screen.queryByText('Will lose access:')).not.toBeInTheDocument();
    });

    it('names a directly granted person, not the group they might be in', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess({ read: [person('Ali Raza', 'ali@bevel.software')] }, {});
      await openMoveDialog('Sales', CONTRACT);

      expect(screen.getByText('Ali Raza: can no longer open')).toBeInTheDocument();
    });

    it('shows six lines and folds the rest into "and N more"', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess({ read: Array.from({ length: 9 }, (_, i) => group(`Team ${i + 1}`)) }, {});
      await openMoveDialog('Sales', CONTRACT);

      expect(screen.getByText('Team 6: can no longer open')).toBeInTheDocument();
      expect(screen.queryByText('Team 7: can no longer open')).not.toBeInTheDocument();
      expect(screen.getByText('and 3 more')).toBeInTheDocument();
    });

    it('asks the destination FOLDER, repo-relative, for the file being moved', async () => {
      renderExplorer({ fileTree: TREE, workspaceId: 'main' });
      await openMoveDialog('Sales', CONTRACT);

      const url = mockAuthFetch.mock.calls
        .map((c) => String(c[0]))
        .find((u) => u.includes('/access/prospective'))!;
      expect(url).toContain('/api/workspace/main/access/prospective');
      expect(url).toContain(`from=${encodeURIComponent('KnowledgeBase/Legal/contract.pdf')}`);
      expect(url).toContain(`toDir=${encodeURIComponent('KnowledgeBase/Sales')}`);
    });

    it('falls back to the one-sentence form, with a note, when the lookup fails — and Move stays enabled', async () => {
      const { moveEntry } = renderExplorer({ fileTree: TREE });
      mockAuthFetch.mockImplementation(async (url: string) => {
        if (String(url).includes('/access/prospective')) throw new Error('network down');
        return { ok: true, json: async () => ({ canWrite: true }) };
      });
      // The lookup is still made; it just never answers usefully.
      const dialog = await openMoveDialog('Sales', CONTRACT);

      expect(dialog).toHaveTextContent(
        "Move contract.pdf to Sales? Access to it will follow Sales' rules from now on.",
      );
      expect(screen.getByRole('note')).toHaveTextContent("Couldn't work out the access change.");
      expect(screen.queryByText('Will lose access:')).not.toBeInTheDocument();

      const move = screen.getByRole('button', { name: 'Move' });
      expect(move).toBeEnabled();
      await act(async () => {
        fireEvent.click(move);
      });
      expect(moveEntry).toHaveBeenCalledWith(CONTRACT, `${KB}/KnowledgeBase/Sales/contract.pdf`);
    });

    it('leaves Move enabled while the lookup is still out', async () => {
      renderExplorer({ fileTree: TREE });
      mockAuthFetch.mockImplementation(async (url: string) =>
        String(url).includes('/access/prospective')
          ? new Promise(() => {}) // never settles — the two-second budget is the caller's
          : { ok: true, json: async () => ({ canWrite: true }) },
      );
      await dropOn('Sales', CONTRACT);

      expect(screen.getByRole('button', { name: 'Move' })).toBeEnabled();
      expect(screen.getByRole('dialog')).toHaveTextContent('Move contract.pdf to Sales?');
      expect(screen.queryByRole('note')).not.toBeInTheDocument();
    });

    it('names a group and a role that share a name as two separate lines', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess(
        { read: [group('Engineering'), { kind: 'role', name: 'Engineering' }] },
        {},
      );
      await openMoveDialog('Sales', CONTRACT);

      // Two principals whose lines READ the same are still two principals; the
      // block shows both rather than collapsing them into one.
      expect(screen.getAllByText('Engineering: can no longer open')).toHaveLength(2);
    });

    it('asks about a folder being dragged too, and names what its move costs', async () => {
      const { moveEntry } = renderExplorer({ fileTree: TREE, workspaceId: 'main' });
      // A folder's rules are the `access.md` files inside it, and they travel
      // with it — the resolver counts them where they land, so the question
      // is worth asking for a folder as much as for a file.
      answerAccess({ read: [group('Engineering')] }, {});
      await dropOn('Sales', `${KB}/KnowledgeBase/Legal/Old`);
      await waitFor(() =>
        expect(
          mockAuthFetch.mock.calls.some((c) => String(c[0]).includes('/access/prospective')),
        ).toBe(true),
      );
      await act(async () => {});

      const url = mockAuthFetch.mock.calls
        .map((c) => String(c[0]))
        .find((u) => u.includes('/access/prospective'))!;
      expect(url).toContain(`from=${encodeURIComponent('KnowledgeBase/Legal/Old')}`);
      expect(url).toContain(`toDir=${encodeURIComponent('KnowledgeBase/Sales')}`);
      expect(screen.getByText('Engineering: can no longer open')).toBeInTheDocument();

      // And it is still an ordinary move.
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Move' }));
      });
      expect(moveEntry).toHaveBeenCalledWith(
        `${KB}/KnowledgeBase/Legal/Old`,
        `${KB}/KnowledgeBase/Sales/Old`,
      );
    });

    /**
     * Juan's case, in the dialog. `Legal/Old` carries its own `access.md`
     * (see the tree above), so the resolver answers the same holders on both
     * sides — that resolution is the BACKEND's, proven over a real tree in
     * `access-control.preview-relocation.test.ts` and
     * `workspace.tools.test.ts`; the route is a mock here, as it is in every
     * case in this suite.
     *
     * What this case proves is the half the dialog owns: given an answer with
     * nothing in it, the dialog says so. It used to say nothing here because
     * it asked nothing about a folder; now it says nothing because the answer
     * says nothing, and the two are not the same sentence.
     */
    it('says nobody loses access when the answer is the same on both sides of a folder move', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess(
        { read: [group('Engineering')], write: [group('Engineering')] },
        { read: [group('Engineering')], write: [group('Engineering')] },
      );
      const dialog = await (async () => {
        await dropOn('Sales', `${KB}/KnowledgeBase/Legal/Old`);
        await waitFor(() =>
          expect(
            mockAuthFetch.mock.calls.some((c) => String(c[0]).includes('/access/prospective')),
          ).toBe(true),
        );
        await act(async () => {});
        return screen.getByRole('dialog');
      })();

      // Not "could not work it out" and not a warning either: the question
      // was asked, answered, and the answer is that nothing changes.
      expect(dialog).toHaveTextContent("Move Old to Sales? Nobody's access changes.");
      expect(screen.queryByText('Will lose access:')).not.toBeInTheDocument();
      expect(screen.queryByText("Couldn't work out the access change.")).not.toBeInTheDocument();
    });

    it('never decorates the next move with the last one’s answer', async () => {
      renderExplorer({ fileTree: TREE });
      answerAccess({ read: [group('Engineering')] }, {});
      await openMoveDialog('Sales', CONTRACT);
      expect(screen.getByText('Engineering: can no longer open')).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      });
      answerAccess({}, { read: [group('Product')] });
      await openMoveDialog('Data', CONTRACT);

      expect(screen.queryByText('Engineering: can no longer open')).not.toBeInTheDocument();
      expect(screen.getByText('Product: can open')).toBeInTheDocument();
    });
  });

  describe('keyboard', () => {
    it('confirms on Enter and moves focus to the row it was dropped on', async () => {
      const { moveEntry } = renderExplorer({ fileTree: TREE });
      openLegal();
      // The dragged row leaves the tree once the move lands; the target stays.
      const row = screen.getByText('Sales').closest('button')!;
      await dropOn('Sales', CONTRACT);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move' }));
      await act(async () => {
        fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
      });
      expect(moveEntry).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(row);
    });

    it('cancels on Escape and returns focus to the row', async () => {
      const { deleteEntry } = renderExplorer({ fileTree: TREE });
      openLegal();
      const row = screen.getByText('contract.pdf').closest('button')!;
      await chooseDelete('contract.pdf');
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      await act(async () => {
        fireEvent.keyDown(document, { key: 'Escape' });
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(deleteEntry).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(row);
    });

    it('returns focus to the containing folder after a confirmed delete', async () => {
      const { deleteEntry } = renderExplorer({ fileTree: TREE });
      openLegal();
      const folder = screen.getByText('Legal').closest('button')!;
      await chooseDelete('contract.pdf');
      await act(async () => {
        fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
      });
      expect(deleteEntry).toHaveBeenCalledWith(CONTRACT);
      expect(document.activeElement).toBe(folder);
    });

    it('lets Enter press Cancel when Cancel has focus', async () => {
      const { deleteEntry } = renderExplorer({ fileTree: TREE });
      await chooseDelete('Sales');
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      cancel.focus();
      await act(async () => {
        fireEvent.keyDown(cancel, { key: 'Enter' });
      });
      expect(deleteEntry).not.toHaveBeenCalled();
    });
  });
});

// A folder holding files proposed in open change requests. Its delete used to
// ask the plain question, count the proposed rows as files it would take, and
// leave them behind: the folder came straight back holding only the proposed
// rows, and deleting THAT reached the server for a path the branch did not
// have. The dialog now names the requests and asks what to do with them.
describe('FileExplorer: deleting a folder with proposed files', () => {
  const KB = 'knowledge-base';
  const REPORTS = `${KB}/Data/Reports`;
  const PROPOSED = `${REPORTS}/proposed.md`;
  /** One committed file on the branch; `proposed.md` exists only in request #12. */
  const TREE: FileTreeEntry = rootedAtCheckout({
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: KB,
        relativePath: KB,
        type: 'directory',
        children: [
          {
            name: 'Data',
            relativePath: `${KB}/Data`,
            type: 'directory',
            children: [
              {
                name: 'Reports',
                relativePath: REPORTS,
                type: 'directory',
                children: [{ name: 'committed.md', relativePath: `${REPORTS}/committed.md`, type: 'file' }],
              },
            ],
          },
        ],
      },
    ],
  });
  /** The branch after "Delete current content only": the folder is gone, the proposal is not. */
  // Derived from a checkout-rooted fixture, so it says so itself: the
  // declaration is per-object, and a spread is a new object.
  const TREE_WITHOUT_REPORTS: FileTreeEntry = rootedAtCheckout({
    ...TREE,
    children: [
      { name: KB, relativePath: KB, type: 'directory', children: [{ name: 'Data', relativePath: `${KB}/Data`, type: 'directory', children: [] }] },
    ],
  });

  const request = (over: Record<string, unknown> = {}) => ({
    number: 12,
    title: 'Quarterly numbers',
    authorName: 'Razvan',
    mine: true,
    paths: ['Data/Reports/proposed.md'],
    mayRemove: true,
    ...over,
  });
  const json = (body: unknown, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });

  const removal = (over: Record<string, unknown> = {}) => ({
    number: 12,
    removedPaths: ['Data/Reports/proposed.md'],
    withdrawn: true,
    stillProposed: [],
    keptForSaves: false,
    ...over,
  });

  function answer(requests: unknown[], results: unknown[] = [removal()]) {
    mockAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/workflow/change-requests/under-folder?')) return json({ requests });
      if (url === '/api/workflow/change-requests/under-folder/remove' && init?.method === 'POST') {
        return json({ results });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
  }

  const renderWithProposal = (fileTree: FileTreeEntry = TREE) =>
    renderExplorer({
      fileTree,
      minePaths: new Map([[PROPOSED, 12]]),
      openChangeRequestPaths: [PROPOSED],
    });

  async function chooseDelete(rowName: string) {
    fireEvent.contextMenu(screen.getByText(rowName));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/i }));
    });
  }

  let alertSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    alertSpy.mockRestore();
  });

  it('names the open requests and offers the three actions, counting only the files on this branch', async () => {
    answer([request()]);
    renderWithProposal();
    await chooseDelete('Reports');
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('#12 “Quarterly numbers” by you (1 proposed file)'));
    expect(dialog).toHaveTextContent('Delete Reports and its 1 file?');
    expect(mockAuthFetch).toHaveBeenCalledWith('/api/workflow/change-requests/under-folder?path=Data%2FReports');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete current content only' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete folder and its proposed changes' })).toBeEnabled();
  });

  it('"Delete current content only" deletes the branch copy and leaves the requests alone', async () => {
    answer([request()]);
    const retracted = vi.fn();
    window.addEventListener('bevel:suggestions-retracted', retracted);
    const { deleteEntry } = renderWithProposal();
    try {
      await chooseDelete('Reports');
      const onlyFolder = await screen.findByRole('button', { name: 'Delete current content only' });
      await act(async () => {
        fireEvent.click(onlyFolder);
      });
      expect(deleteEntry).toHaveBeenCalledWith(REPORTS);
      expect(mockAuthFetch).not.toHaveBeenCalledWith(
        '/api/workflow/change-requests/under-folder/remove',
        expect.anything(),
      );
      // The requests stay open, so their proposed rows stay listed.
      expect(retracted).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('bevel:suggestions-retracted', retracted);
    }
  });

  it('"Delete folder and its proposed changes" deletes the branch copy, then empties the requests, then clears the markers', async () => {
    answer([request()]);
    const events: string[] = [];
    const onRetract = (e: Event) =>
      events.push(`retract:${(e as CustomEvent<{ folder: string }>).detail.folder}`);
    const onStale = () => events.push('stale');
    window.addEventListener('bevel:suggestions-retracted', onRetract);
    window.addEventListener('bevel:pr-stale', onStale);
    const deleteEntry = vi.fn(async () => {
      events.push('delete');
    });
    renderExplorer({
      fileTree: TREE,
      deleteEntry,
      minePaths: new Map([[PROPOSED, 12]]),
      openChangeRequestPaths: [PROPOSED],
    });
    try {
      await chooseDelete('Reports');
      const both = await screen.findByRole('button', { name: 'Delete folder and its proposed changes' });
      await waitFor(() => expect(both).toBeEnabled());
      await act(async () => {
        fireEvent.click(both);
      });
      await waitFor(() => expect(events).toContain('stale'));
      expect(deleteEntry).toHaveBeenCalledWith(REPORTS);
      const removeCall = mockAuthFetch.mock.calls.find(
        ([url]) => url === '/api/workflow/change-requests/under-folder/remove',
      );
      expect(JSON.parse((removeCall?.[1] as RequestInit).body as string)).toEqual({ path: 'Data/Reports' });
      // Branch first, requests second, markers last.
      expect(events).toEqual(['delete', 'retract:Data/Reports', 'stale']);
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('bevel:suggestions-retracted', onRetract);
      window.removeEventListener('bevel:pr-stale', onStale);
    }
  });

  it('says what the removal left behind: a file proposed meanwhile, a request kept open for a save still landing', async () => {
    answer(
      [request(), request({ number: 40, mine: false, authorName: 'Ana', paths: ['Data/Reports/q3.md'] })],
      [
        removal({ withdrawn: false, stillProposed: ['Data/Reports/notes.md'] }),
        removal({ number: 40, removedPaths: ['Data/Reports/q3.md'], withdrawn: false, keptForSaves: true }),
      ],
    );
    renderWithProposal();
    await chooseDelete('Reports');
    const both = await screen.findByRole('button', { name: 'Delete folder and its proposed changes' });
    await waitFor(() => expect(both).toBeEnabled());
    await act(async () => {
      fireEvent.click(both);
    });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    const message = String(alertSpy.mock.calls[0]![0]);
    expect(message).toContain('Deleted Reports and its proposed changes, except:');
    expect(message).toContain('#12 still proposes Data/Reports/notes.md — added while the folder was being deleted.');
    expect(message).toContain('#40 stays open: a save to it was still landing.');
  });

  it('does not touch the requests when the branch delete was called off', async () => {
    answer([request()]);
    const deleteEntry = vi.fn().mockResolvedValue(false);
    renderExplorer({
      fileTree: TREE,
      deleteEntry,
      minePaths: new Map([[PROPOSED, 12]]),
      openChangeRequestPaths: [PROPOSED],
    });
    await chooseDelete('Reports');
    const both = await screen.findByRole('button', { name: 'Delete folder and its proposed changes' });
    await act(async () => {
      fireEvent.click(both);
    });
    expect(deleteEntry).toHaveBeenCalled();
    expect(mockAuthFetch).not.toHaveBeenCalledWith(
      '/api/workflow/change-requests/under-folder/remove',
      expect.anything(),
    );
  });

  it('disables the second action with the reason when one request is not the caller’s to change', async () => {
    answer([
      request(),
      request({
        number: 40,
        title: 'Colleague draft',
        authorName: 'Ana',
        mine: false,
        paths: ['Data/Reports/q3.md'],
        mayRemove: false,
        reason: '#40 was proposed by Ana; only its author, an admin or someone who can write every file it proposes here can change it.',
      }),
    ]);
    renderWithProposal();
    await chooseDelete('Reports');
    const both = await screen.findByRole('button', { name: 'Delete folder and its proposed changes' });
    expect(both).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('#40 was proposed by Ana');
    expect(screen.getByRole('dialog')).toHaveTextContent('#40 “Colleague draft” by Ana (1 proposed file)');
    expect(screen.getByRole('button', { name: 'Delete current content only' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('never reaches the server for a folder that only proposed files put in the tree (the reproduction case)', async () => {
    answer([request()]);
    const { deleteEntry } = renderWithProposal(TREE_WITHOUT_REPORTS);
    // The proposal alone keeps the folder in the tree.
    await chooseDelete('Reports');
    const onlyFolder = await screen.findByRole('button', { name: 'Delete current content only' });
    expect(screen.getByRole('dialog')).toHaveTextContent('Delete Reports and its 0 files?');
    await act(async () => {
      fireEvent.click(onlyFolder);
    });
    expect(deleteEntry).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('opens the plain delete at once for a folder no request touches, and keeps it when the check agrees', async () => {
    answer([]);
    renderExplorer({ fileTree: TREE });
    await chooseDelete('Reports');
    expect(screen.getByRole('dialog')).toHaveTextContent('Delete Reports and its 1 file?');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    await waitFor(() =>
      expect(mockAuthFetch).toHaveBeenCalledWith('/api/workflow/change-requests/under-folder?path=Data%2FReports'),
    );
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Delete current content only' })).not.toBeInTheDocument();
  });

  it('still asks about proposals when the shared request list has not shown any (loading or failed)', async () => {
    answer([request()]);
    // No proposed paths in the shared list, yet the server knows of #12.
    renderExplorer({ fileTree: TREE });
    await chooseDelete('Reports');
    expect(await screen.findByRole('button', { name: 'Delete folder and its proposed changes' })).toBeEnabled();
    expect(screen.getByRole('dialog')).toHaveTextContent('#12 “Quarterly numbers” by you (1 proposed file)');
  });

  it('says nothing about a failed check for a folder the shared list shows no proposals under', async () => {
    mockAuthFetch.mockResolvedValue(json({ error: 'boom' }, 500));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      renderExplorer({ fileTree: TREE });
      await chooseDelete('Reports');
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
      expect(screen.queryByText(/Couldn't check which change requests/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    } finally {
      warn.mockRestore();
    }
  });

  it('still offers the plain delete, with a note, when the requests cannot be checked', async () => {
    mockAuthFetch.mockResolvedValue(json({ error: 'boom' }, 500));
    const { deleteEntry } = renderWithProposal();
    await chooseDelete('Reports');
    await screen.findByText(/Couldn't check which change requests propose files here/);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });
    expect(deleteEntry).toHaveBeenCalledWith(REPORTS);
  });
});

/**
 * Read is default-deny, so an empty explorer has two causes that look the
 * same: nothing is shared with the caller, or nothing exists yet. The listing
 * root's `withheld` count tells them apart; the explorer says which, and says
 * nothing once a single entry is on screen.
 */
describe('FileExplorer: an empty tree says why', () => {
  const KBD = 'knowledge-base';
  const dirAt = (rel: string, children: FileTreeEntry[] = []): FileTreeEntry => ({
    name: rel.split('/').pop()!,
    relativePath: rel,
    type: 'directory',
    children,
  });
  const fileAt = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'file' });
  /** A seeded knowledge base: the reserved roots, forced visible, with `kb` under KnowledgeBase. */
  const seeded = (kb: FileTreeEntry[], extra: Partial<FileTreeEntry> = {}, loose: FileTreeEntry[] = []): FileTreeEntry => rootedAtCheckout({
    ...dirAt('.', [
      dirAt(KBD, [
        dirAt(`${KBD}/KnowledgeBase`, kb),
        dirAt(`${KBD}/Plugins`),
        dirAt(`${KBD}/Skills`),
        ...loose,
      ]),
    ]),
    ...extra,
  });

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
  });
  afterEach(() => {
    configureBranchModel({
      defaultBranch: 'target-company-state',
      protectedBranches: ['current-company-state', 'target-company-state'],
    });
  });

  it('says nothing is shared when entries were withheld and none are visible', () => {
    renderExplorer({ fileTree: seeded([], { withheld: 12 }) });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent(
      'Nothing here is shared with you yet. Ask an admin to grant you access.',
    );
    expect(screen.queryByText(/This knowledge base is empty/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-empty-create-hint')).not.toBeInTheDocument();
  });

  it('says the knowledge base is empty, with the create hint, when nothing was withheld and the caller may write', () => {
    // A draft branch: writable without asking.
    renderExplorer({ fileTree: seeded([]), workspaceId: 'alice%2Fdraft' });
    const notice = screen.getByTestId('tree-empty-notice');
    expect(notice).toHaveTextContent(/^This knowledge base is empty\./);
    expect(screen.getByTestId('tree-empty-create-hint')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing here is shared/)).not.toBeInTheDocument();
    expect(mockAuthFetch).not.toHaveBeenCalled();
  });

  it('still says "empty" when the only root entry is .bevelignore', () => {
    renderExplorer({ fileTree: seeded([], {}, [fileAt(`${KBD}/.bevelignore`)]), workspaceId: 'alice%2Fdraft' });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent('This knowledge base is empty.');
  });

  it('leaves the create hint out when the caller may not write at the root', async () => {
    mockAuthFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ canWrite: false }) });
    renderExplorer({ fileTree: seeded([]), workspaceId: 'target-company-state' });
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
    const url = mockAuthFetch.mock.calls[0][0] as string;
    expect(url).toContain('/access?path=KnowledgeBase&kind=folder');
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent('This knowledge base is empty.');
    expect(screen.queryByTestId('tree-empty-create-hint')).not.toBeInTheDocument();
  });

  it('asks about the KB clone folder, not the workspace root, for a tree that predates the split', async () => {
    mockAuthFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ canWrite: false }) });
    renderExplorer({ fileTree: rootedAtCheckout(dirAt('.', [dirAt(KBD)])), workspaceId: 'target-company-state' });
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
    expect(mockAuthFetch.mock.calls[0][0] as string).toContain(`/access?path=${KBD}&kind=folder`);
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent('This knowledge base is empty.');
    expect(screen.queryByTestId('tree-empty-create-hint')).not.toBeInTheDocument();
  });

  it('shows the create hint on a protected branch once the root is known writable', async () => {
    mockAuthFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ canWrite: true }) });
    renderExplorer({ fileTree: seeded([]), workspaceId: 'target-company-state' });
    expect(await screen.findByTestId('tree-empty-create-hint')).toBeInTheDocument();
  });

  it('shows neither message with one visible entry, withheld or not', () => {
    renderExplorer({ fileTree: seeded([fileAt(`${KBD}/KnowledgeBase/Handbook.md`)], { withheld: 3 }) });
    expect(screen.queryByTestId('tree-empty-notice')).not.toBeInTheDocument();
    cleanup();
    renderExplorer({ fileTree: seeded([dirAt(`${KBD}/KnowledgeBase/Finance`)]) });
    expect(screen.queryByTestId('tree-empty-notice')).not.toBeInTheDocument();
  });

  it('shows nothing while the tree is still loading', () => {
    renderExplorer({ fileTree: null });
    expect(screen.queryByTestId('tree-empty-notice')).not.toBeInTheDocument();
  });

  /**
   * A root an app claims is not in Knowledge's tree, so what it holds does
   * not make that tree non-empty: the notice and its hint still show.
   */
  const hostingApp = (roots: string[]): AppDef => ({
    id: 'agents',
    label: 'Agents',
    path: '/agents',
    element: <div />,
    roots,
  });

  it('says "empty" when the only content is under a claimed root', () => {
    renderExplorer({
      fileTree: seeded([], {}, [dirAt(`${KBD}/Agents`, [fileAt(`${KBD}/Agents/Planner.md`)])]),
      apps: [hostingApp(['Agents'])],
      workspaceId: 'alice%2Fdraft',
    });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent('This knowledge base is empty.');
    expect(screen.getByTestId('tree-empty-create-hint')).toBeInTheDocument();
  });

  it('says "empty" for a tree that predates the split whose only folder is claimed', () => {
    renderExplorer({
      fileTree: rootedAtCheckout(
        dirAt('.', [dirAt(KBD, [dirAt(`${KBD}/Pipelines`, [fileAt(`${KBD}/Pipelines/run.workflow`)])])]),
      ),
      apps: [hostingApp(['Pipelines'])],
      workspaceId: 'alice%2Fdraft',
    });
    expect(screen.queryByText('Pipelines')).not.toBeInTheDocument();
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent('This knowledge base is empty.');
    expect(screen.getByTestId('tree-empty-create-hint')).toBeInTheDocument();
  });

  it('still counts that content when no app claims the root', () => {
    renderExplorer({
      fileTree: seeded([], {}, [dirAt(`${KBD}/Agents`, [fileAt(`${KBD}/Agents/Planner.md`)])]),
    });
    expect(screen.queryByTestId('tree-empty-notice')).not.toBeInTheDocument();
  });
});

// The sidebar refuses a platform file's drag and its rename itself, with the
// sentence the server refuses with. It is not a second opinion: the same
// predicate decides on both sides (`@bevel-software/platform-shared`), so the
// tree can answer without a round trip and cannot answer differently.
describe('FileExplorer: platform files stay put', () => {
  const DRAG_MIME = 'application/x-workspace-path';
  const KB = 'knowledge-base';
  const sentence = (name: string) => `${name} is a platform file and stays in its folder.`;

  const file = (p: string): FileTreeEntry => ({
    name: p.slice(p.lastIndexOf('/') + 1),
    relativePath: p,
    type: 'file',
  });

  const TREE: FileTreeEntry = rootedAtCheckout({
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: KB,
        relativePath: KB,
        type: 'directory',
        children: [
          file(`${KB}/access.md`),
          file(`${KB}/.bevelignore`),
          // The organisation's own conventions file: the platform's guide is
          // served from code, so an AGENTS.md is content wherever it sits —
          // the server says the same.
          file(`${KB}/AGENTS.md`),
          file(`${KB}/Handbook/AGENTS.md`),
          file(`${KB}/Handbook/notes.md`),
          { name: 'Sales', relativePath: `${KB}/Sales`, type: 'directory', children: [] },
        ],
      },
    ],
  });

  const PLATFORM = ['access.md', '.bevelignore'];
  /** What a platform file's row says: access.md reads as "Who has access". */
  const shown = (name: string) => (name === 'access.md' ? 'Who has access' : name);

  let alertSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    alertSpy.mockRestore();
  });

  function row(name: string): HTMLElement {
    return screen.getAllByText(name)[0].closest('button')!;
  }

  it.each(PLATFORM)('%s cannot be dragged: the row refuses to start one', (name) => {
    renderExplorer({ fileTree: TREE });
    expect(row(shown(name))).toHaveAttribute('draggable', 'false');
  });

  it.each(PLATFORM)('a drop carrying %s is refused with the sentence, and nothing is sent', async (name) => {
    const { moveEntry } = renderExplorer({ fileTree: TREE });
    await act(async () => {
      fireEvent.drop(screen.getByText('Sales'), {
        dataTransfer: {
          getData: (t: string) => (t === DRAG_MIME ? `${KB}/${name}` : ''),
          files: [],
        },
      });
    });
    expect(alertSpy).toHaveBeenCalledWith(sentence(name));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(moveEntry).not.toHaveBeenCalled();
  });

  it.each(PLATFORM)('the Rename action on %s says the sentence and opens nothing', async (name) => {
    const { moveEntry } = renderExplorer({ fileTree: TREE });
    fireEvent.contextMenu(row(shown(name)));
    const rename = screen.getByRole('menuitem', { name: /Rename/i });
    expect(rename).toHaveAttribute('aria-disabled', 'true');
    expect(rename).toHaveAttribute('title', sentence(name));
    await act(async () => {
      fireEvent.click(rename);
    });
    // No rename box: the row still shows its name, and nothing was sent.
    expect(screen.getAllByText(shown(name))[0]).toBeInTheDocument();
    expect(moveEntry).not.toHaveBeenCalled();
  });

  it('an ordinary file is untouched: it drags, and Rename is on offer', async () => {
    const { moveEntry } = renderExplorer({ fileTree: TREE });
    expect(row('notes.md')).toHaveAttribute('draggable', 'true');
    fireEvent.contextMenu(row('notes.md'));
    const rename = screen.getByRole('menuitem', { name: /Rename/i });
    expect(rename).not.toHaveAttribute('aria-disabled');
    await act(async () => {
      fireEvent.drop(screen.getByText('Sales'), {
        dataTransfer: {
          getData: (t: string) => (t === DRAG_MIME ? `${KB}/Handbook/notes.md` : ''),
          files: [],
        },
      });
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('Move notes.md to Sales?');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    });
    expect(moveEntry).toHaveBeenCalledWith(`${KB}/Handbook/notes.md`, `${KB}/Sales/notes.md`);
  });

  // The recovery the refusal must not swallow: an admin putting a MISPLACED
  // platform file back where the platform reads it. The row cannot know the
  // destination, so it keeps only what it is sure of — the root's own copy
  // never moves, and nobody but an admin moves any of them — and lets the
  // server answer the rest, which is the only place the answer lives.
  describe('an admin may drag a misplaced one back', () => {
    const MISPLACED: FileTreeEntry = rootedAtCheckout({
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [
        {
          name: KB,
          relativePath: KB,
          type: 'directory',
          children: [
            file(`${KB}/access.md`),
            file(`${KB}/Misplaced/.bevelignore`),
            { name: 'Sales', relativePath: `${KB}/Sales`, type: 'directory', children: [] },
          ],
        },
      ],
    });

    function misplacedRow(): HTMLElement {
      return screen.getAllByText('.bevelignore')[0].closest('button')!;
    }

    it('the misplaced row drags, and the drop asks rather than refusing', async () => {
      const { moveEntry } = renderExplorer({ fileTree: MISPLACED, isAdmin: true });
      expect(misplacedRow()).toHaveAttribute('draggable', 'true');
      await act(async () => {
        fireEvent.drop(screen.getByText('Sales'), {
          dataTransfer: {
            getData: (t: string) => (t === DRAG_MIME ? `${KB}/Misplaced/.bevelignore` : ''),
            files: [],
          },
        });
      });
      expect(alertSpy).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Move' }));
      });
      expect(moveEntry).toHaveBeenCalledWith(
        `${KB}/Misplaced/.bevelignore`,
        `${KB}/Sales/.bevelignore`,
      );
    });

    it('a drop that means the top level lands in the clone, not beside it', async () => {
      // The restore the root-only names need: a drop on the tree's own root
      // row, which resolves to no folder. Sent bare, that move would put
      // `.bevelignore` BESIDE the clone — out of the repository, where nothing
      // reads it and git never sees it again — so it resolves to the clone's
      // root instead. (The split explorer draws the clone's roots and its
      // loose files but no row for the clone itself, so there the repository
      // root is reached from the API and the agent's tool, not by dragging.)
      const { moveEntry } = renderExplorer({ fileTree: MISPLACED, isAdmin: true });
      await act(async () => {
        fireEvent.drop(screen.getByRole('button', { name: KB }), {
          dataTransfer: {
            getData: (t: string) => (t === DRAG_MIME ? `${KB}/Misplaced/.bevelignore` : ''),
            files: [],
          },
        });
      });
      expect(alertSpy).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toHaveTextContent('to the top level');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Move' }));
      });
      expect(moveEntry).toHaveBeenCalledWith(`${KB}/Misplaced/.bevelignore`, `${KB}/.bevelignore`);
    });

    it("the root's own copy still cannot be dragged, admin or not", () => {
      renderExplorer({ fileTree: MISPLACED, isAdmin: true });
      expect(row('Who has access')).toHaveAttribute('draggable', 'false');
    });

    it('a non-admin gets no exception: the misplaced row is refused like any other', async () => {
      const { moveEntry } = renderExplorer({ fileTree: MISPLACED, isAdmin: false });
      expect(misplacedRow()).toHaveAttribute('draggable', 'false');
      await act(async () => {
        fireEvent.drop(screen.getByText('Sales'), {
          dataTransfer: {
            getData: (t: string) => (t === DRAG_MIME ? `${KB}/Misplaced/.bevelignore` : ''),
            files: [],
          },
        });
      });
      expect(alertSpy).toHaveBeenCalledWith(sentence('.bevelignore'));
      expect(moveEntry).not.toHaveBeenCalled();
    });

    it('a rename is never the recovery, so an admin is refused it', async () => {
      renderExplorer({ fileTree: MISPLACED, isAdmin: true });
      fireEvent.contextMenu(misplacedRow());
      const rename = screen.getByRole('menuitem', { name: /Rename/i });
      expect(rename).toHaveAttribute('aria-disabled', 'true');
      expect(rename).toHaveAttribute('title', sentence('.bevelignore'));
    });
  });

  it('a FOLDER named like a platform file refuses the rename too, not just the drag', () => {
    // The server reads the path, not the kind. Offering Rename here opened an
    // editor that could only fail on the round trip.
    const WITH_FOLDER: FileTreeEntry = rootedAtCheckout({
      name: '.',
      relativePath: '.',
      type: 'directory',
      children: [
        {
          name: KB,
          relativePath: KB,
          type: 'directory',
          children: [
            { name: 'access.md', relativePath: `${KB}/access.md`, type: 'directory', children: [] },
          ],
        },
      ],
    });
    renderExplorer({ fileTree: WITH_FOLDER });
    // The folder row's draggable sits on the wrapper around the name button.
    expect(screen.getByText('access.md').closest('[draggable]')).toHaveAttribute('draggable', 'false');
    fireEvent.contextMenu(row('access.md'));
    const rename = screen.getByRole('menuitem', { name: /Rename/i });
    expect(rename).toHaveAttribute('aria-disabled', 'true');
    expect(rename).toHaveAttribute('title', sentence('access.md'));
  });

  it('an access.md row reads Who has access, with the file name on hover', () => {
    renderExplorer({ fileTree: TREE });
    const access = row('Who has access');
    expect(access).toHaveAttribute('data-tree-path', `${KB}/access.md`);
    expect(access).toHaveAttribute('title', 'access.md');
    expect(screen.queryByText('access.md')).not.toBeInTheDocument();
    // Other platform files are not renamed for display.
    expect(row('.bevelignore')).not.toHaveAttribute('title');
  });

  it('an AGENTS.md is content, not a platform file, at the root and nested: it drags like any other row', () => {
    renderExplorer({ fileTree: TREE });
    const rows = screen.getAllByText('AGENTS.md').map((n) => n.closest('button')!);
    for (const at of [`${KB}/AGENTS.md`, `${KB}/Handbook/AGENTS.md`]) {
      const row = rows.find((r) => r.getAttribute('data-tree-path') === at);
      expect(row, at).toHaveAttribute('draggable', 'true');
    }
  });
});

/**
 * A proposed row is a link to the request's view of ONE file. Clicking it has
 * to arrive there, and the URL has to carry enough for a reload to arrive
 * there too — a request bundling twenty proposals otherwise opens on whatever
 * file happens to be first.
 */
describe('FileExplorer: a proposed row opens its request at that file', () => {
  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    // The dialog's detail read goes through authFetch; an unresolved promise
    // keeps it on its loading state, which is all these assertions need.
    mockAuthFetch.mockImplementation(() => new Promise(() => {}));
  });

  const TREE_WITH_DOCS: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [{ name: 'docs', relativePath: 'docs', type: 'directory', children: [] }],
  };

  const search = () => screen.getByTestId('location-search').textContent;

  it('puts the request and the clicked file in the URL', async () => {
    renderExplorer({
      fileTree: TREE_WITH_DOCS,
      minePaths: new Map([['docs/new-idea.md', 12]]),
    });
    fireEvent.click(screen.getByTitle('Proposed by you: opens the change request').closest('button')!);

    expect(
      await screen.findByRole('dialog', { name: /Change request: Suggested change/ }),
    ).toBeInTheDocument();
    expect(search()).toBe(`?cr=12&file=${encodeURIComponent(kbPath('docs/new-idea.md'))}`);
  });

  it('opens straight from the URL, so a reload lands on the same file', async () => {
    renderExplorer({
      fileTree: TREE_WITH_DOCS,
      minePaths: new Map([['docs/new-idea.md', 12]]),
      initialEntries: [`/knowledge?cr=12&file=${encodeURIComponent(kbPath('docs/new-idea.md'))}`],
    });
    // No click: the query alone opened it.
    expect(
      await screen.findByRole('dialog', { name: /Change request: Suggested change/ }),
    ).toBeInTheDocument();
  });

  it('drops both parameters when the dialog closes', async () => {
    renderExplorer({
      fileTree: TREE_WITH_DOCS,
      minePaths: new Map([['docs/new-idea.md', 12]]),
      initialEntries: [`/knowledge?cr=12&file=${encodeURIComponent(kbPath('docs/new-idea.md'))}`],
    });
    const dialog = await screen.findByRole('dialog', { name: /Change request: Suggested change/ });
    fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
    await waitFor(() => expect(search()).toBe(''));
  });

  it('opens nothing for a request the caller does not have', async () => {
    renderExplorer({
      fileTree: TREE_WITH_DOCS,
      minePaths: new Map([['docs/new-idea.md', 12]]),
      initialEntries: [`/knowledge?cr=999&file=${encodeURIComponent(kbPath('docs/new-idea.md'))}`],
    });
    await waitFor(() => expect(screen.getByTestId('location-search')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

/**
 * WHERE the explorer takes its root from. The repository is the `<kbDirName>/`
 * child of the workspace tree, by name, and the sections are that folder's
 * children — never a folder found by searching the tree for a well-known
 * name, which on core-staging found a stray `KnowledgeBase/` beside the
 * checkout and rendered it as the whole knowledge base.
 */
describe('FileExplorer: the root is the checkout', () => {
  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
  });

  const d = (rel: string, children: FileTreeEntry[] = []): FileTreeEntry => ({
    name: rel.split('/').pop()!,
    relativePath: rel,
    type: 'directory',
    children,
  });
  const f = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'file' });

  /** The checkout as a seeded knowledge base: the split, a stray content folder, a loose file. */
  const CHECKOUT = d(KB_DIR, [
    d(`${KB_DIR}/KnowledgeBase`, [f(`${KB_DIR}/KnowledgeBase/Handbook.md`)]),
    d(`${KB_DIR}/Data`, [f(`${KB_DIR}/Data/rows.csv`)]),
    d(`${KB_DIR}/Plugins`, [d(`${KB_DIR}/Plugins/GTM`)]),
    d(`${KB_DIR}/Skills`, [d(`${KB_DIR}/Skills/Sales`)]),
    d(`${KB_DIR}/Legal`, [f(`${KB_DIR}/Legal/Terms.md`)]),
    f(`${KB_DIR}/roles.yaml`),
  ]);

  /** Exactly what sat beside the checkout on core-staging on 2026-09-22. */
  const STRAYS: FileTreeEntry[] = [
    d('KnowledgeBase', [f('KnowledgeBase/Planted.md')]),
    d('Plugins', [d('Plugins/zz-stray', [f('Plugins/zz-stray/plugin.json')])]),
    d('Skills', [d('Skills/stray-scope', [f('Skills/stray-scope/SKILL.md')])]),
    f('Stray.docx'),
  ];

  const workspace = (...children: FileTreeEntry[]): FileTreeEntry => d('.', children);

  /** Every row on screen, in order — the tree as the reader sees it. */
  const rendered = () =>
    Array.from(document.querySelectorAll('[data-tree-path]')).map(
      (el) => `${(el as HTMLElement).dataset.treePath}:${el.textContent}`,
    );

  it('splits the checkout into its sections, and renders the same tree with strays beside it', () => {
    renderExplorer({ fileTree: workspace(CHECKOUT), verbatimTree: true });
    const clean = rendered();
    expect(clean.length).toBeGreaterThan(0);
    cleanup();

    renderExplorer({ fileTree: workspace(...STRAYS, CHECKOUT), verbatimTree: true });
    expect(rendered()).toEqual(clean);
  });

  it('renders no entry from outside the checkout — not one path, not one name', () => {
    renderExplorer({ fileTree: workspace(...STRAYS, CHECKOUT), verbatimTree: true });
    for (const path of rendered().map((r) => r.split(':')[0])) {
      expect(path === KB_DIR || path.startsWith(`${KB_DIR}/`)).toBe(true);
    }
    expect(screen.queryByText('Planted.md')).toBeNull();
    expect(screen.queryByText('zz-stray')).toBeNull();
    expect(screen.queryByText('stray-scope')).toBeNull();
    expect(screen.queryByText('Stray.docx')).toBeNull();
  });

  /**
   * How the bug showed itself: with the root one level too high, the real
   * checkout was just another content folder and folded into Knowledge.
   */
  it('never folds the checkout folder itself into Knowledge', () => {
    renderExplorer({ fileTree: workspace(...STRAYS, CHECKOUT), verbatimTree: true });
    // Knowledge is drawn at the checkout's `KnowledgeBase/`, and the stray
    // content folder inside the checkout is the only thing folded in.
    expect(screen.getByText('Knowledge')).toBeInTheDocument();
    expect(screen.getByText('Legal')).toBeInTheDocument();
    expect(screen.queryByText(KB_DIR)).toBeNull();
  });

  it('shows the empty state naming the missing checkout, and nothing else, when it is absent', () => {
    renderExplorer({ fileTree: workspace(...STRAYS), verbatimTree: true });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent(
      'Nothing to show here: the repository checkout is missing.',
    );
    expect(rendered()).toEqual([]);
    expect(screen.queryByText('Knowledge')).toBeNull();
    expect(screen.queryByText('Planted.md')).toBeNull();
    expect(screen.queryByText('Stray.docx')).toBeNull();
  });

  /**
   * The drop the sidebar accepts goes where the sidebar reads from. With no
   * checkout there is no such place: the notice says the repository is
   * missing, and a drop taken anyway would be written beside the missing
   * folder and never appear.
   */
  it('drops onto the background into the checkout, and refuses them when there is none', async () => {
    const drop = async () => {
      const file = new File(['drop'], 'dropped.md');
      await act(async () => {
        fireEvent.drop(screen.getByTestId('file-explorer-root'), {
          dataTransfer: { files: [file], getData: () => '' },
        });
      });
    };

    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ fileTree: workspace(...STRAYS, CHECKOUT), verbatimTree: true, dispatchUpload });
    await drop();
    expect(dispatchUpload).toHaveBeenCalledTimes(1);
    expect(dispatchUpload.mock.calls[0][1]).toBe(KB_DIR);
    cleanup();

    const refused = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ fileTree: workspace(...STRAYS), verbatimTree: true, dispatchUpload: refused });
    await drop();
    expect(refused).not.toHaveBeenCalled();
  });

  /** A checkout that is merely EMPTY is a different answer, and keeps its own. */
  it('says the knowledge base is empty, not missing, when the checkout is there but bare', () => {
    renderExplorer({ fileTree: workspace(d(KB_DIR, [d(`${KB_DIR}/KnowledgeBase`)])), verbatimTree: true });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent(/^This knowledge base is empty\./);
  });
});

// ── A deployment's own entries in a folder's right-click menu ──
//
// `AppRegistry.folderMenuItems`. Core registers none — "New ontology" belongs
// to the distribution that has ontologies — so the registration point and the
// no-change-with-nothing-registered case are tested together: the second is
// what a core deployment actually ships.

describe("FileExplorer folder menu: a deployment's own entries", () => {
  const TREE: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      { name: 'reports', relativePath: 'reports', type: 'directory', children: [] },
      { name: 'brief.md', relativePath: 'brief.md', type: 'file' },
    ],
  };

  /** An entry with the parts a test does not care about already filled in. */
  function anEntry(over: Partial<FolderMenuItemDef> & { id: string }): FolderMenuItemDef {
    return {
      label: over.id,
      appliesTo: () => true,
      run: () => {},
      ...over,
    };
  }

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    // The fixture's workspace is `ws-1`, which this model leaves unprotected —
    // so the write lookup short-circuits and no test here answers `/access`
    // unless it is about a protected branch and says so.
    configureBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
  });

  /** The labels of the open menu's items, top to bottom. */
  const menuLabels = () =>
    [...screen.getByRole('menu').querySelectorAll('[role="menuitem"]')].map((el) =>
      (el.textContent ?? '').trim(),
    );

  /** Right-click a row and let any lookup the menu makes land. */
  async function openMenuOn(label: string) {
    fireEvent.contextMenu(screen.getByText(label));
    await act(async () => {});
  }

  /** `/access` answering one verdict, for the protected-branch cases. */
  function answerCanWrite(canWrite: boolean) {
    mockAuthFetch.mockImplementation(async (url: string) =>
      String(url).includes('/access?')
        ? { ok: true, status: 200, json: async () => ({ canRead: true, canWrite }) }
        : undefined,
    );
  }

  const separator = () => screen.queryByTestId('folder-menu-registered-separator');

  it('shows a registered entry last, behind a separator, after the tree\'s own entries', async () => {
    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [anEntry({ id: 'new-thing', label: 'New thing' })],
    });
    await openMenuOn('reports');

    const labels = menuLabels();
    expect(labels).toContain('New thing');
    // Last, and after Delete — the tree's own vocabulary ends before it starts.
    expect(labels[labels.length - 1]).toBe('New thing');
    expect(labels.indexOf('New thing')).toBeGreaterThan(labels.indexOf('Delete'));
    const item = screen.getByRole('menuitem', { name: 'New thing' });
    expect(item.previousElementSibling).toBe(separator());
  });

  it('draws registered entries in the order registered', async () => {
    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [
        anEntry({ id: 'one', label: 'First thing' }),
        anEntry({ id: 'two', label: 'Second thing' }),
        anEntry({ id: 'three', label: 'Third thing' }),
      ],
    });
    await openMenuOn('reports');

    expect(menuLabels().slice(-3)).toEqual(['First thing', 'Second thing', 'Third thing']);
    // One separator for the group, not one per entry.
    expect(screen.getAllByTestId('folder-menu-registered-separator')).toHaveLength(1);
  });

  /**
   * The negative half of the registration point, and the shape core ships:
   * with nothing registered the menu is NOT "the same plus an empty group" —
   * there is no separator either, and the item list is untouched.
   */
  it('leaves the menu exactly as it is when nothing is registered', async () => {
    renderExplorer({ fileTree: TREE });
    await openMenuOn('reports');
    const asShipped = menuLabels();
    expect(separator()).toBeNull();
    cleanup();

    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [anEntry({ id: 'new-thing', label: 'New thing' })],
    });
    await openMenuOn('reports');
    // Nothing of the tree's own moved, changed or disappeared — the entry is
    // an addition and only that.
    expect(menuLabels()).toEqual([...asShipped, 'New thing']);
  });

  it('registers nothing of its own', () => {
    expect(makeRegistry({}).folderMenuItems).toEqual([]);
  });

  it('offers them on every folder, and on no file row', async () => {
    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [anEntry({ id: 'new-thing', label: 'New thing' })],
    });
    await openMenuOn('reports');
    expect(screen.getByRole('menuitem', { name: 'New thing' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.contextMenu(screen.getAllByText(KB_DIR)[0]);
    await act(async () => {});
    expect(screen.getByRole('menuitem', { name: 'New thing' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    await openMenuOn('brief.md');
    // A file's menu is out of scope: the entries are a folder's verbs.
    expect(screen.queryByRole('menuitem', { name: 'New thing' })).toBeNull();
    expect(separator()).toBeNull();
  });

  it('tells appliesTo the path, the branch, the write verdict and whether the branch is protected', async () => {
    const appliesTo = vi.fn(() => true);
    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [anEntry({ id: 'new-thing', appliesTo })],
    });
    await openMenuOn('reports');

    expect(appliesTo).toHaveBeenCalledWith({
      path: kbPath('reports'),
      branch: 'ws-1',
      canWrite: true,
      branchProtected: false,
    } satisfies FolderMenuContext);
  });

  it('tells appliesTo the branch is protected, and what the viewer may write there', async () => {
    answerCanWrite(false);
    const appliesTo = vi.fn(() => true);
    renderExplorer({
      fileTree: TREE,
      workspaceId: 'main',
      folderMenuItems: [anEntry({ id: 'new-thing', appliesTo })],
    });
    await openMenuOn('reports');
    await waitFor(() =>
      expect(appliesTo).toHaveBeenCalledWith(
        expect.objectContaining({ branch: 'main', branchProtected: true, canWrite: false }),
      ),
    );
    // Asked as a folder, repo-relative — the question the access route answers.
    // (The menu's Download preflight asks about the same row on the same
    // route, workspace-relative; this is the write lookup, not that one.)
    expect(mockAuthFetch.mock.calls.map((c) => String(c[0]))).toContain(
      `/api/workspace/main/access?path=${encodeURIComponent('reports')}&kind=folder`,
    );
  });

  it('leaves an entry out of the folders its appliesTo refuses', async () => {
    const writableOnly = anEntry({
      id: 'new-thing',
      label: 'New thing',
      appliesTo: (folder) => folder.canWrite,
    });

    answerCanWrite(false);
    renderExplorer({ fileTree: TREE, workspaceId: 'main', folderMenuItems: [writableOnly] });
    await openMenuOn('reports');
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('menuitem', { name: 'New thing' })).toBeNull();
    expect(separator()).toBeNull();
    cleanup();

    answerCanWrite(true);
    renderExplorer({ fileTree: TREE, workspaceId: 'main', folderMenuItems: [writableOnly] });
    await openMenuOn('reports');
    expect(await screen.findByRole('menuitem', { name: 'New thing' })).toBeInTheDocument();
  });

  it('leaves out an entry whose appliesTo throws, logs it, and keeps the rest of the menu', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderExplorer({
        fileTree: TREE,
        folderMenuItems: [
          anEntry({
            id: 'broken',
            label: 'Broken thing',
            appliesTo: () => {
              throw new Error('no idea');
            },
          }),
          anEntry({ id: 'fine', label: 'Fine thing' }),
        ],
      });
      await openMenuOn('reports');

      expect(screen.queryByRole('menuitem', { name: 'Broken thing' })).toBeNull();
      // The other registered entry, and the tree's own, are unaffected.
      expect(screen.getByRole('menuitem', { name: 'Fine thing' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /New folder/ })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Delete/ })).toBeInTheDocument();
      expect(errorSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
        'Folder menu entry "broken" failed appliesTo',
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('says a broken appliesTo once per menu, not once per render', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const complaints = () =>
      errorSpy.mock.calls.filter((c) => String(c[0]).includes('"broken" failed appliesTo')).length;
    try {
      // On a protected branch the write lookup actually goes out, and it
      // answers `true` where the menu had assumed `false` — so the verdict
      // MOVES, the folder the predicates are asked about is rebuilt, and
      // every predicate is asked a second time.
      answerCanWrite(true);
      const broken = anEntry({
        id: 'broken',
        label: 'Broken thing',
        appliesTo: () => {
          throw new Error('no idea');
        },
      });
      renderExplorer({ fileTree: TREE, workspaceId: 'main', folderMenuItems: [broken] });
      await openMenuOn('reports');
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
      await act(async () => {});

      expect(complaints()).toBe(1);

      // A second opening is a second menu, and says so again.
      fireEvent.keyDown(document, { key: 'Escape' });
      await openMenuOn('reports');
      await act(async () => {});
      expect(complaints()).toBe(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('creates what an action asks for through the workspace\'s own routes, and refreshes the tree', async () => {
    const createDirectory = vi.fn().mockResolvedValue(undefined);
    const createFile = vi.fn().mockResolvedValue(undefined);
    const refreshFileTree = vi.fn().mockResolvedValue(null);
    let seen: { folder: FolderMenuContext; tools: FolderMenuTools } | null = null;
    renderExplorer({
      fileTree: TREE,
      createDirectory,
      createFile,
      refreshFileTree,
      folderMenuItems: [
        anEntry({
          id: 'new-thing',
          label: 'New thing',
          run: async (folder, tools) => {
            seen = { folder, tools };
            await tools.createFolder(`${folder.path}/Thing`);
            await tools.createFolder(`${folder.path}/Thing/Parts`);
            await tools.createFile(`${folder.path}/Thing/index.md`, '# Thing\n');
            await tools.refreshTree();
          },
        }),
      ],
    });
    await openMenuOn('reports');
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'New thing' }));
    });

    // The SAME calls `New file` and `New folder` make — so the access rules,
    // the platform-file rules and the protected-branch rules reach an entry
    // without the entry knowing they exist.
    expect(createDirectory.mock.calls).toEqual([
      [kbPath('reports/Thing')],
      [kbPath('reports/Thing/Parts')],
    ]);
    expect(createFile).toHaveBeenCalledWith(kbPath('reports/Thing/index.md'), '# Thing\n');
    expect(refreshFileTree).toHaveBeenCalled();
    // The action is told exactly what the predicate was told.
    expect(seen!.folder).toEqual({
      path: kbPath('reports'),
      branch: 'ws-1',
      canWrite: true,
      branchProtected: false,
    } satisfies FolderMenuContext);
    expect(Object.keys(seen!.tools).sort()).toEqual([
      'createFile',
      'createFolder',
      'openPath',
      'refreshTree',
      'showError',
    ]);
  });

  it('opens a path an action asks it to open', async () => {
    // The fixture's folders lie at the checkout's root: the space is the whole repository.
    configureSpaces([WHOLE_REPOSITORY]);
    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [
        anEntry({
          id: 'new-thing',
          label: 'New thing',
          run: (folder, tools) => tools.openPath(`${folder.path}/Thing/index.md`),
        }),
      ],
    });
    await openMenuOn('reports');
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'New thing' }));
    });

    expect(screen.getByTestId('location-pathname').textContent).toBe('/knowledge/Everything/reports/Thing/index.md');
  });

  /**
   * The route refuses, not the menu: an entry that creates into a folder the
   * viewer may not write gets the server's own sentence, and it is shown
   * through the same `window.alert` a refused "New folder" uses — the two must
   * not drift into two different ways of saying the same no.
   */
  it('shows a refused create the way New folder shows one', async () => {
    const refusal = 'You don\'t have permission to write to "reports"';
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      const createDirectory = vi.fn().mockRejectedValue(new Error(refusal));
      renderExplorer({
        fileTree: TREE,
        workspaceId: 'main',
        createDirectory,
        folderMenuItems: [
          anEntry({
            id: 'new-thing',
            label: 'New thing',
            run: (folder, tools) => tools.createFolder(`${folder.path}/Thing`),
          }),
        ],
      });
      answerCanWrite(true);
      await openMenuOn('reports');
      await act(async () => {
        fireEvent.click(await screen.findByRole('menuitem', { name: 'New thing' }));
      });

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(String(alertSpy.mock.calls[0][0])).toBe(`New thing failed:\n${refusal}`);
      alertSpy.mockClear();

      // The tree's own New folder, refused by the same route, says the same
      // thing in the same place.
      await act(async () => {
        fireEvent.click(screen.getByLabelText('New folder in reports'));
      });
      const input = screen.getByPlaceholderText('folder name');
      await act(async () => {
        fireEvent.change(input, { target: { value: 'Thing' } });
        fireEvent.keyDown(input, { key: 'Enter' });
      });
      expect(String(alertSpy.mock.calls[0][0])).toContain(refusal);
      // One route, so one refusal: both asked the same workspace call.
      expect(createDirectory.mock.calls).toEqual([
        [kbPath('reports/Thing')],
        [kbPath('reports/Thing')],
      ]);
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('closes the menu when an entry\'s action fails, and when it succeeds', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      renderExplorer({
        fileTree: TREE,
        folderMenuItems: [
          anEntry({
            id: 'boom',
            label: 'Boom',
            run: () => {
              throw new Error('fell over');
            },
          }),
          anEntry({ id: 'quiet', label: 'Quiet' }),
        ],
      });

      await openMenuOn('reports');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Boom' }));
      });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(String(alertSpy.mock.calls[0][0])).toBe('Boom failed:\nfell over');

      await openMenuOn('reports');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Quiet' }));
      });
      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('reports a rejected action, and one that reports itself, the same way', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      renderExplorer({
        fileTree: TREE,
        folderMenuItems: [
          anEntry({ id: 'rejects', label: 'Rejects', run: async () => { throw new Error('said no'); } }),
          anEntry({
            id: 'reports',
            label: 'Reports',
            run: (_folder, tools) => tools.showError('said no'),
          }),
        ],
      });

      await openMenuOn('reports');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Rejects' }));
      });
      await openMenuOn('reports');
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'Reports' }));
      });

      expect(alertSpy.mock.calls.map((c) => String(c[0]))).toEqual([
        'Rejects failed:\nsaid no',
        'Reports failed:\nsaid no',
      ]);
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('is reached and run with the keyboard, exactly as the tree\'s own entries are', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    renderExplorer({
      fileTree: TREE,
      folderMenuItems: [anEntry({ id: 'new-thing', label: 'New thing', run })],
    });
    await openMenuOn('reports');

    const registered = screen.getByRole('menuitem', { name: 'New thing' });
    // An ordinary button, like `New folder` — nothing takes it out of the tab
    // order and nothing refuses its activation.
    expect(registered.tagName).toBe(screen.getByRole('menuitem', { name: /New folder/ }).tagName);
    expect(registered).not.toHaveAttribute('aria-disabled');
    expect(registered).not.toHaveAttribute('disabled');

    // Tab in from the row the menu was opened on and collect what the keyboard
    // reaches, so "reachable" is the keyboard's answer and not an assumption
    // about the DOM.
    screen.getByText('reports').closest('button')!.focus();
    const reached: string[] = [];
    for (let i = 0; i < 30 && document.activeElement !== registered; i++) {
      await user.tab();
      const el = document.activeElement as HTMLElement | null;
      if (el?.getAttribute('role') === 'menuitem') reached.push((el.textContent ?? '').trim());
    }
    expect(document.activeElement).toBe(registered);
    // The tree's own entries are reached the same way, on the way in.
    expect(reached).toContain('New folder');
    expect(reached).toContain('New thing');

    await act(async () => {
      await user.keyboard('{Enter}');
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

// Delete follows its own rule, narrower than the move's: the root's
// `access.md` is the repository's own and deleted by nobody, with the
// sentence the server refuses with; a nested `access.md` is deleted
// like any file its caller may write — the server's write gate decides.
describe('FileExplorer: deleting platform files', () => {
  const KB = 'knowledge-base';
  const sentence = (name: string) => `${name} is the repository's own file and cannot be deleted.`;
  const file = (p: string): FileTreeEntry => ({ name: p.slice(p.lastIndexOf('/') + 1), relativePath: p, type: 'file' });

  const TREE: FileTreeEntry = rootedAtCheckout({
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: KB,
        relativePath: KB,
        type: 'directory',
        children: [
          file(`${KB}/access.md`),
          file(`${KB}/roles.yaml`),
          {
            name: 'Team',
            relativePath: `${KB}/Team`,
            type: 'directory',
            children: [file(`${KB}/Team/access.md`), file(`${KB}/Team/roles.yaml`)],
          },
        ],
      },
    ],
  });

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
  });

  // The rows show the file's plain name (`access.md` reads "Who has access");
  // the sentence keeps the file's own.
  it('a roles.yaml is an ordinary file now, at the root too: Delete is on offer', () => {
    renderExplorer({ fileTree: TREE, isAdmin: true });
    fireEvent.contextMenu(screen.getAllByText('roles.yaml')[0].closest('button')!);
    const del = screen.getByRole('menuitem', { name: /Delete/i });
    expect(del).not.toHaveAttribute('aria-disabled');
    expect(del).not.toHaveAttribute('title');
  });

  it.each([
    ['access.md', 'Who has access'],
  ])('the root %s shows Delete disabled with the sentence, for an admin too', async (name, label) => {
    const deleteEntry = vi.fn(async () => {});
    renderExplorer({ fileTree: TREE, deleteEntry, isAdmin: true });
    // The root's copy is the first row of that name.
    fireEvent.contextMenu(screen.getAllByText(label)[0].closest('button')!);
    const del = screen.getByRole('menuitem', { name: /Delete/i });
    expect(del).toHaveAttribute('aria-disabled', 'true');
    expect(del).toHaveAttribute('title', sentence(name));
    await act(async () => {
      fireEvent.click(del);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleteEntry).not.toHaveBeenCalled();
  });

  it('a nested access.md offers Delete, and deletes once confirmed', async () => {
    const deleteEntry = vi.fn(async () => {});
    renderExplorer({ fileTree: TREE, deleteEntry, isAdmin: true });
    const rows = screen.getAllByText('Who has access');
    expect(rows).toHaveLength(2);
    fireEvent.contextMenu(rows[1].closest('button')!);
    const del = screen.getByRole('menuitem', { name: /Delete/i });
    expect(del).not.toHaveAttribute('aria-disabled');
    expect(del).not.toHaveAttribute('title');
    await act(async () => {
      fireEvent.click(del);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });
    expect(deleteEntry).toHaveBeenCalledWith(`${KB}/Team/access.md`);
  });
});

describe('FileExplorer: a document the server could not read', () => {
  // Legal is open (a folder above depth 2 opens by default); Archive/Old is
  // at depth 2 and starts closed, so its file has no row on screen until opened.
  const TREE: FileTreeEntry = {
    name: '.',
    relativePath: '.',
    type: 'directory',
    children: [
      {
        name: 'Legal',
        relativePath: 'Legal',
        type: 'directory',
        children: [
          { name: 'Supplier-Agreement.pdf', relativePath: 'Legal/Supplier-Agreement.pdf', type: 'file' },
          { name: 'Terms-2026.md', relativePath: 'Legal/Terms-2026.md', type: 'file' },
        ],
      },
      {
        name: 'Archive',
        relativePath: 'Archive',
        type: 'directory',
        children: [
          {
            name: 'Old',
            relativePath: 'Archive/Old',
            type: 'directory',
            children: [{ name: 'Hidden.pdf', relativePath: 'Archive/Old/Hidden.pdf', type: 'file' }],
          },
        ],
      },
    ],
  };

  /**
   * The app's own event bus, driven as the server drives it. jsdom ships no
   * EventSource, so the provider gets this stand-in for the stream it opens
   * on mount; `deliver` hands it one server event the way the stream would.
   */
  class FakeEventSource {
    static current: FakeEventSource | null = null;
    private readonly listeners = new Map<string, ((e: Event) => void)[]>();
    constructor() {
      FakeEventSource.current = this;
    }
    addEventListener(type: string, fn: (e: Event) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    removeEventListener(type: string, fn: (e: Event) => void) {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
    }
    close() {}
    deliver(event: VersionControlEvent) {
      for (const fn of [...(this.listeners.get('message') ?? [])]) {
        fn(new MessageEvent('message', { data: JSON.stringify(event) }));
      }
    }
  }

  beforeEach(() => {
    FakeEventSource.current = null;
    vi.stubGlobal('EventSource', FakeEventSource);
    // The provider posts its focus to the server; nothing here reads the answer.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 })));
    window.sessionStorage.setItem('bevel-event-bus-session-id', 'sess-explorer');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  function renderWithBus() {
    const workspace = makeWorkspaceFixture({ fileTree: inCheckout(TREE) });
    render(
      <MemoryRouter>
        <AuthContext.Provider value={makeAuth()}>
          <WorkspaceContext.Provider value={workspace}>
            <GitContext.Provider value={makeGit()}>
              <EventBusProvider>
                <FileExplorer />
              </EventBusProvider>
            </GitContext.Provider>
          </WorkspaceContext.Provider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    let id = 1;
    const push = (payload: { workspaceId: string; path: string; reason: string }) =>
      act(() => {
        const event = { id: id++, ts: new Date().toISOString(), kind: 'document-unreadable', ...payload } as VersionControlEvent;
        FakeEventSource.current!.deliver(event);
      });
    return { push };
  }

  const damaged = kbPath('Legal/Supplier-Agreement.pdf');

  it('shows the notice under the row of the file, with the reason after "Could not be read:"', () => {
    const { push } = renderWithBus();
    push({ workspaceId: 'ws-1', path: damaged, reason: "could not extract the PDF's text (Bad (uncompressed) XRef entry: 4R)" });
    const notice = screen.getByTestId('tree-unreadable-notice');
    expect(notice).toHaveTextContent("Could not be read: could not extract the PDF's text (Bad (uncompressed) XRef entry: 4R)");
    // Under THAT row: the row's own element is the one right before it.
    const row = screen.getByText('Supplier-Agreement.pdf').closest('button')!;
    expect(row.nextElementSibling).toBe(notice);
    // The row itself carries no marker of its own.
    expect(within(row).queryByTestId('tree-unreadable-notice')).toBeNull();
  });

  it('words a timeout as the mock does, and Dismiss removes it for good', () => {
    const { push } = renderWithBus();
    push({ workspaceId: 'ws-1', path: damaged, reason: 'extracting its text took longer than 10 seconds' });
    expect(screen.getByTestId('tree-unreadable-notice')).toHaveTextContent(
      'Could not be read: extracting its text took longer than 10 seconds.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss could not be read' }));
    expect(screen.queryByTestId('tree-unreadable-notice')).toBeNull();
  });

  it('shows nothing for a file in another workspace, or for another file', () => {
    const { push } = renderWithBus();
    push({ workspaceId: 'someone%2Felse', path: damaged, reason: 'x' });
    push({ workspaceId: 'ws-1', path: kbPath('Legal/Terms-2026.md.pdf'), reason: 'x' });
    expect(screen.queryByTestId('tree-unreadable-notice')).toBeNull();
  });

  it('keeps nothing for a row that was not on screen when the failure was pushed', () => {
    const { push } = renderWithBus();
    expect(screen.queryByText('Hidden.pdf')).toBeNull();
    push({ workspaceId: 'ws-1', path: kbPath('Archive/Old/Hidden.pdf'), reason: 'x' });
    fireEvent.click(screen.getByText('Old'));
    expect(screen.getByText('Hidden.pdf')).toBeInTheDocument();
    expect(screen.queryByTestId('tree-unreadable-notice')).toBeNull();
  });
});

/**
 * The caller's personal knowledge folder: one "Personal" entry above
 * Knowledge, marked private, there whether or not the folder exists; never
 * the raw `personal/<email part>-<id>` folder inside Knowledge. The first item
 * added under it makes the folder first, and nothing is added when that fails.
 */
describe('FileExplorer: the Personal entry', () => {
  const ALI = { id: 'u1', email: 'ali@x.io', name: 'Ali' } as AuthUser;
  const OWN = kbPath('KnowledgeBase/personal/ali-u1');
  const dir = (name: string, relativePath: string, children: FileTreeEntry[] = []): FileTreeEntry => ({
    name,
    relativePath,
    type: 'directory',
    children,
  });
  const file = (name: string, relativePath: string): FileTreeEntry => ({ name, relativePath, type: 'file' });
  const tree = (...knowledge: FileTreeEntry[]): FileTreeEntry =>
    dir('.', '.', [dir('KnowledgeBase', 'KnowledgeBase', [dir('Sales', 'KnowledgeBase/Sales'), ...knowledge])]);
  const personalRow = () => document.querySelector(`[data-tree-path="${OWN}"]`) as HTMLElement | null;

  beforeEach(() => {
    cleanup();
    mockAuthFetch.mockReset();
    // The fixture's workspace (`ws-1`) is the default branch: the folder is
    // made there, and only there.
    configureBranchModel({ defaultBranch: 'ws-1', protectedBranches: ['ws-1'] });
  });
  afterEach(() => {
    configureBranchModel({ defaultBranch: 'main', protectedBranches: ['main'] });
  });

  it('shows "Personal", marked private, above Knowledge before the folder exists', () => {
    renderExplorer({ fileTree: tree(), user: ALI });
    const row = personalRow();
    expect(row).not.toBeNull();
    expect(within(row!).getByText('Personal')).toBeInTheDocument();
    expect(within(row!).getByText('Private')).toBeInTheDocument();
    // First of the folders: before the Knowledge row.
    const knowledge = screen.getByText('Knowledge');
    expect(row!.compareDocumentPosition(knowledge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the folder once, as Personal, and not as a folder inside Knowledge; nobody signed in, no entry', async () => {
    const own = dir('ali-u1', 'KnowledgeBase/personal/ali-u1', [file('diary.md', 'KnowledgeBase/personal/ali-u1/diary.md')]);
    renderExplorer({ fileTree: tree(dir('personal', 'KnowledgeBase/personal', [own])), user: ALI });
    await act(async () => {
      fireEvent.click(within(personalRow()!).getByText('Personal'));
    });
    expect(screen.getByText('diary.md')).toBeInTheDocument();
    // Knowledge is open (its other folder shows), and holds neither folder.
    expect(screen.getByText('Sales')).toBeInTheDocument();
    expect(screen.queryByText('ali-u1')).toBeNull();
    expect(screen.queryByText('personal')).toBeNull();

    cleanup();
    renderExplorer({ fileTree: tree(dir('personal', 'KnowledgeBase/personal', [own])) });
    expect(screen.queryByText('Personal')).toBeNull();
  });

  it('finds the folder by the id after the email changed, and keeps files a personal folder already held in Knowledge', async () => {
    const old = dir('ali.old-u1', 'KnowledgeBase/personal/ali.old-u1', [file('diary.md', 'KnowledgeBase/personal/ali.old-u1/diary.md')]);
    const theirs = file('README.md', 'KnowledgeBase/personal/README.md');
    renderExplorer({ fileTree: tree(dir('personal', 'KnowledgeBase/personal', [old, theirs])), user: ALI });
    const row = document.querySelector(`[data-tree-path="${kbPath('KnowledgeBase/personal/ali.old-u1')}"]`) as HTMLElement;
    expect(within(row).getByText('Personal')).toBeInTheDocument();
    // The folder of the knowledge base's own files stays, without the personal folder in it.
    await act(async () => {
      fireEvent.click(screen.getByText('personal'));
    });
    expect(screen.getByText('README.md')).toBeInTheDocument();
    expect(screen.queryByText('ali.old-u1')).toBeNull();
  });

  it('shows a folder made at a later name (<email part>-<n>-<id>) as Personal, once', () => {
    const later = dir('ali-2-u1', 'KnowledgeBase/personal/ali-2-u1', [file('diary.md', 'KnowledgeBase/personal/ali-2-u1/diary.md')]);
    renderExplorer({ fileTree: tree(dir('personal', 'KnowledgeBase/personal', [later])), user: ALI });
    const row = document.querySelector(`[data-tree-path="${kbPath('KnowledgeBase/personal/ali-2-u1')}"]`) as HTMLElement;
    expect(within(row).getByText('Personal')).toBeInTheDocument();
    expect(screen.queryByText('ali-2-u1')).toBeNull();
    expect(screen.queryByText('personal')).toBeNull();
  });

  it('shows "Personal" to a reader who may read nothing in the knowledge root, and a first page there makes the folder', async () => {
    // The tree the server sends such a reader: the reserved root kept as an
    // empty folder, everything in it withheld (workspace.routes.read-gate.test.ts
    // pins the server half).
    const denied = dir('.', '.', [{ ...dir('KnowledgeBase', 'KnowledgeBase'), withheld: 3 }]);
    mockAuthFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ path: 'KnowledgeBase/personal/ali-u1', created: true }) });
    const createFile = vi.fn(async () => {});
    renderExplorer({ fileTree: denied, user: ALI, createFile });
    expect(within(personalRow()!).getByText('Personal')).toBeInTheDocument();
    await addPageUnderPersonal('notes.md');
    expect(mockAuthFetch).toHaveBeenCalledWith('/api/knowledge/personal', expect.objectContaining({ method: 'POST' }));
    expect(createFile).toHaveBeenCalledWith(kbPath('KnowledgeBase/personal/ali-u1/notes.md'));
  });

  async function addPageUnderPersonal(name: string) {
    await act(async () => {
      fireEvent.click(within(personalRow()!.parentElement!).getByTitle('New file'));
    });
    const input = screen.getByPlaceholderText('filename') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: name } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
  }

  it('a first page under Personal makes the folder, then adds the page in the folder the server answered', async () => {
    const calls: string[] = [];
    mockAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      // The server found the folder by the id, under an older email part.
      return { ok: true, status: 200, json: async () => ({ path: 'KnowledgeBase/personal/ali.old-u1', created: false }) };
    });
    const createFile = vi.fn(async () => {
      calls.push('createFile');
    });
    renderExplorer({ fileTree: tree(), user: ALI, createFile });
    await addPageUnderPersonal('notes.md');
    expect(calls).toEqual(['POST /api/knowledge/personal', 'createFile']);
    expect(createFile).toHaveBeenCalledWith(kbPath('KnowledgeBase/personal/ali.old-u1/notes.md'));
  });

  it('adds nothing, and says so under Personal, when the folder cannot be made', async () => {
    mockAuthFetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'No free name was found for your personal folder.' }) });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      const createFile = vi.fn();
      renderExplorer({ fileTree: tree(), user: ALI, createFile });
      await addPageUnderPersonal('notes.md');
      expect(createFile).not.toHaveBeenCalled();
      // In the tree, under the row, where a screenshot shows it: never a native alert.
      const notice = await screen.findByTestId('tree-personal-error');
      expect(notice).toHaveAttribute('role', 'alert');
      expect(notice).toHaveTextContent("Couldn't save to your personal folder: No free name was found for your personal folder.");
      expect(alertSpy).not.toHaveBeenCalled();
      fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss personal folder error' }));
      expect(screen.queryByTestId('tree-personal-error')).toBeNull();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('an upload under Personal that succeeds after a failed one clears the failure notice', async () => {
    mockAuthFetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'No free name was found for your personal folder.' }) });
    mockAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ path: 'KnowledgeBase/personal/ali-u1', created: true }) });
    const dispatchUpload = vi.fn();
    renderExplorer({ fileTree: tree(), user: ALI, dispatchUpload });
    const drop = async () => {
      await act(async () => {
        fireEvent.drop(within(personalRow()!).getByText('Personal'), {
          dataTransfer: { getData: () => '', files: [new File(['x'], 'scan.pdf')] },
        });
      });
    };
    await drop();
    expect(await screen.findByTestId('tree-personal-error')).toHaveTextContent('No free name was found');
    expect(dispatchUpload).not.toHaveBeenCalled();
    await drop();
    await waitFor(() => expect(dispatchUpload).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('tree-personal-error')).toBeNull();
  });

  it('adds nothing on another branch, says so, and never asks the server: the folder and its rules are made on the default branch', async () => {
    // A draft forked before the folder was made has no rules there, so a page
    // written into it would be read under the knowledge root's rules.
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      const createFile = vi.fn();
      const dispatchUpload = vi.fn();
      renderExplorer({ fileTree: tree(), user: ALI, createFile, dispatchUpload, workspaceId: 'ali%2Fdraft' });
      await addPageUnderPersonal('notes.md');
      await act(async () => {
        fireEvent.drop(within(personalRow()!).getByText('Personal'), {
          dataTransfer: { getData: () => '', files: [new File(['x'], 'scan.pdf')] },
        });
      });
      await waitFor(() => expect(screen.getByTestId('tree-personal-error')).toHaveTextContent('Your personal notes are kept on'));
      expect(alertSpy).not.toHaveBeenCalled();
      expect(createFile).not.toHaveBeenCalled();
      expect(dispatchUpload).not.toHaveBeenCalled();
      expect(mockAuthFetch).not.toHaveBeenCalledWith('/api/knowledge/personal', expect.anything());
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('a first folder under Personal makes the folder, then adds the folder in it; nothing when that fails', async () => {
    const newFolder = async () => {
      await act(async () => {
        fireEvent.click(within(personalRow()!.parentElement!).getByTitle('New folder'));
      });
      const input = screen.getByPlaceholderText('folder name') as HTMLInputElement;
      await act(async () => {
        fireEvent.change(input, { target: { value: 'Ideas' } });
        fireEvent.keyDown(input, { key: 'Enter' });
      });
    };
    const calls: string[] = [];
    mockAuthFetch.mockImplementation(async (url: string) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ path: 'KnowledgeBase/personal/ali-u1', created: true }) };
    });
    const createDirectory = vi.fn(async () => {
      calls.push('createDirectory');
    });
    renderExplorer({ fileTree: tree(), user: ALI, createDirectory });
    await newFolder();
    expect(calls).toEqual(['/api/knowledge/personal', 'createDirectory']);
    expect(createDirectory).toHaveBeenCalledWith(`${OWN}/Ideas`);

    cleanup();
    mockAuthFetch.mockReset();
    mockAuthFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: 'Try again shortly.' }) });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      const refused = vi.fn();
      renderExplorer({ fileTree: tree(), user: ALI, createDirectory: refused });
      await newFolder();
      expect(refused).not.toHaveBeenCalled();
      expect(await screen.findByTestId('tree-personal-error')).toHaveTextContent('Try again shortly.');
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('a page moved onto Personal makes the folder first, then moves into it; nothing moves when that fails', async () => {
    const MEMO = kbPath('KnowledgeBase/memo.md');
    const moveOntoPersonal = async () => {
      await act(async () => {
        fireEvent.drop(within(personalRow()!).getByText('Personal'), {
          dataTransfer: { getData: (t: string) => (t === 'application/x-workspace-path' ? MEMO : ''), files: [] },
        });
      });
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
      });
    };
    const answer = (ensure: () => object) => async (url: string) => {
      if (String(url) === '/api/knowledge/personal') return ensure();
      // The dialog's access lookup: nothing to report.
      return { ok: false, status: 500, json: async () => ({}) };
    };
    const calls: string[] = [];
    mockAuthFetch.mockImplementation(
      // Recorded when the answer is read, so 'ensure' means the request completed.
      answer(() => ({
        ok: true,
        status: 200,
        json: async () => {
          calls.push('ensure');
          return { path: 'KnowledgeBase/personal/ali-u1', created: true };
        },
      })),
    );
    const moveEntry = vi.fn(async () => {
      calls.push('move');
    });
    renderExplorer({ fileTree: tree(file('memo.md', 'KnowledgeBase/memo.md')), user: ALI, moveEntry });
    await moveOntoPersonal();
    await waitFor(() => expect(moveEntry).toHaveBeenCalledWith(MEMO, `${OWN}/memo.md`));
    expect(mockAuthFetch).toHaveBeenCalledWith('/api/knowledge/personal', expect.objectContaining({ method: 'POST' }));
    expect(calls).toEqual(['ensure', 'move']);

    cleanup();
    mockAuthFetch.mockReset();
    mockAuthFetch.mockImplementation(answer(() => ({ ok: false, status: 503, json: async () => ({ error: 'Try again shortly.' }) })));
    const refused = vi.fn();
    renderExplorer({ fileTree: tree(file('memo.md', 'KnowledgeBase/memo.md')), user: ALI, moveEntry: refused });
    await moveOntoPersonal();
    await waitFor(() => expect(screen.getByText(/Try again shortly\./)).toBeInTheDocument());
    expect(refused).not.toHaveBeenCalled();
  });

  it('files dropped on Personal before the folder exists make it first, then upload into it', async () => {
    const calls: string[] = [];
    mockAuthFetch.mockImplementation(async (url: string) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ path: 'KnowledgeBase/personal/ali-u1', created: true }) };
    });
    const dispatchUpload = vi.fn(async () => {
      calls.push('upload');
    });
    renderExplorer({ fileTree: tree(), user: ALI, dispatchUpload });
    const dropped = new File(['x'], 'scan.pdf');
    await act(async () => {
      fireEvent.drop(within(personalRow()!).getByText('Personal'), { dataTransfer: { getData: () => '', files: [dropped] } });
    });
    await waitFor(() => expect(dispatchUpload).toHaveBeenCalled());
    expect(calls).toEqual(['/api/knowledge/personal', 'upload']);
    expect(dispatchUpload).toHaveBeenCalledWith({ kind: 'files', files: [dropped] }, OWN, KNOWLEDGE_UPLOAD_TARGET);
  });

  it('uploads nothing, and says so, when the folder for files dropped on Personal cannot be made', async () => {
    mockAuthFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: 'Try again shortly.' }) });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      const dispatchUpload = vi.fn();
      renderExplorer({ fileTree: tree(), user: ALI, dispatchUpload });
      await act(async () => {
        fireEvent.drop(within(personalRow()!).getByText('Personal'), {
          dataTransfer: { getData: () => '', files: [new File(['x'], 'scan.pdf')] },
        });
      });
      expect(await screen.findByTestId('tree-personal-error')).toHaveTextContent('Try again shortly.');
      expect(alertSpy).not.toHaveBeenCalled();
      expect(mockAuthFetch).toHaveBeenCalledWith('/api/knowledge/personal', expect.objectContaining({ method: 'POST' }));
      expect(dispatchUpload).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('a page added where the tree already shows a folder still asks the server first, and goes where it answers', async () => {
    // The tree's view decides nothing: a folder it shows may lack its rules
    // (made by hand) or be another folder whose name ends in the same id.
    const shown = dir('x-ali-u1', 'KnowledgeBase/personal/x-ali-u1');
    mockAuthFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ path: 'KnowledgeBase/personal/ali-u1', created: false }) });
    const createFile = vi.fn().mockResolvedValue(undefined);
    renderExplorer({ fileTree: tree(dir('personal', 'KnowledgeBase/personal', [shown])), user: ALI, createFile });
    await act(async () => {
      fireEvent.click(within(document.querySelector(`[data-tree-path="${kbPath('KnowledgeBase/personal/x-ali-u1')}"]`)!.parentElement as HTMLElement).getByTitle('New file'));
    });
    const input = screen.getByPlaceholderText('filename') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: 'notes.md' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(mockAuthFetch).toHaveBeenCalledWith('/api/knowledge/personal', expect.objectContaining({ method: 'POST' }));
    expect(createFile).toHaveBeenCalledWith(`${OWN}/notes.md`);
  });

  it('offers neither Manage access nor anything else that acts on the folder directly before it exists', () => {
    renderExplorer({ fileTree: tree(), user: ALI });
    fireEvent.contextMenu(within(personalRow()!).getByText('Personal'), { clientX: 40, clientY: 40 });
    expect(screen.queryByRole('menuitem', { name: /Manage access/i })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /New file/i })).toBeInTheDocument();

    cleanup();
    renderExplorer({ fileTree: tree(dir('personal', 'KnowledgeBase/personal', [dir('ali-u1', 'KnowledgeBase/personal/ali-u1')])), user: ALI });
    fireEvent.contextMenu(within(personalRow()!).getByText('Personal'), { clientX: 40, clientY: 40 });
    expect(screen.getByRole('menuitem', { name: /Manage access/i })).toBeInTheDocument();
  });
});
