import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, screen, within, fireEvent } from '@testing-library/react';
import { ConfirmProvider } from '../../../../shared/components';

// Build a single error class shared between the mock module and the tests.
// Hoisted so vi.mock can reach it during module initialization, before the
// real `workspace.api` would be imported.
const apiMocks = vi.hoisted(() => {
  class FakeWorkspaceApiError extends Error {
    status: number;
    constructor(status: number, message?: string) {
      super(message ?? `HTTP ${status}`);
      this.status = status;
      this.name = 'WorkspaceApiError';
    }
  }
  return {
    getOrCreateWorkspace: vi.fn(),
    listFiles: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    createDirectory: vi.fn(),
    uploadFile: vi.fn(),
    deleteFile: vi.fn(),
    moveEntry: vi.fn(),
    deleteWorkspace: vi.fn(),
    WorkspaceApiError: FakeWorkspaceApiError,
  };
});

vi.mock('../../services/workspace.api', () => apiMocks);

// Access + propose plumbing behind the suggestion-routed upload. Mocked so
// the routing tests decide the ACL answer and observe the propose calls.
const accessApiMock = vi.hoisted(() => ({ fetchFileAccess: vi.fn() }));
vi.mock('../../../access/api', () => ({
  fetchFileAccess: accessApiMock.fetchFileAccess,
  fetchFileAccessBatch: vi.fn(async () => ({ results: {} })),
}));
const proposeMocks = vi.hoisted(() => ({
  ensureKnowledgeSuggestionWorkspace: vi.fn(),
  ensureKnowledgeChangeRequest: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock('../../../change-requests/services/propose.api', () => proposeMocks);

import type { ReactNode } from 'react';
import { AuthContext } from '../../../auth/state/auth.context';
import { PR_STALE_EVENT, SUGGESTIONS_OPTIMISTIC_EVENT } from '../../../../core/events';
import { useWorkspaceState } from '../useWorkspaceState';
import {
  KNOWLEDGE_UPLOAD_TARGET,
  libraryUploadTarget,
  type UploadError,
  type UploadNotice,
} from '../../state/workspace.context';
import { FILE_TRACE_STORAGE_KEY } from '../../utils/file-trace';
const WorkspaceApiError = apiMocks.WorkspaceApiError;

/**
 * The upload banners are keyed by the tree that took the drop, so every
 * assertion about one names its tree. `KNOWLEDGE_UPLOAD_TARGET` is what a
 * `dispatchUpload` with no target of its own lands under.
 */
interface UploadBanners {
  uploadNotices: ReadonlyMap<string, UploadNotice>;
  uploadErrors: ReadonlyMap<string, UploadError>;
}
const noticeIn = (s: UploadBanners, target = KNOWLEDGE_UPLOAD_TARGET) => s.uploadNotices.get(target) ?? null;
const errorIn = (s: UploadBanners, target = KNOWLEDGE_UPLOAD_TARGET) => s.uploadErrors.get(target) ?? null;


const WORKSPACE_FIXTURE = {
  workspace: {
    id: 'ws-1',
    name: 'Workspace',
    absolutePath: '/tmp/ws-1',
    createdAt: '2026-04-20T00:00:00.000Z',
  },
  fileTree: {
    name: '.',
    relativePath: '.',
    type: 'directory' as const,
    children: [],
  },
};

describe('useWorkspaceState multi-tab', () => {
  beforeEach(() => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue(WORKSPACE_FIXTURE);
    apiMocks.listFiles.mockResolvedValue(WORKSPACE_FIXTURE.fileTree);
    apiMocks.readFile.mockImplementation(async (_wsId: string, path: string) => `content:${path}`);
    apiMocks.writeFile.mockResolvedValue(undefined);
    apiMocks.createDirectory.mockResolvedValue(undefined);
    apiMocks.uploadFile.mockResolvedValue(undefined);
    apiMocks.deleteFile.mockResolvedValue(undefined);
    apiMocks.moveEntry.mockResolvedValue(undefined);
    apiMocks.deleteWorkspace.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function mountReady() {
    // The unsaved-work questions are the app's own dialog, hosted here.
    const { result } = renderHook(() => useWorkspaceState(), {
      wrapper: ({ children }: { children: ReactNode }) => <ConfirmProvider>{children}</ConfirmProvider>,
    });
    await waitFor(() => expect(result.current.workspaceId).toBe('ws-1'));
    return result;
  }

  it('addTab opens a new tab and activates it', async () => {
    const result = await mountReady();
    await act(async () => {
      await expect(result.current.addTab('Knowledge/A.md')).resolves.toBe(true);
    });
    expect(result.current.openTabs).toHaveLength(1);
    expect(result.current.openTabs[0].path).toBe('Knowledge/A.md');
    expect(result.current.activeTab?.path).toBe('Knowledge/A.md');
    expect(result.current.openFileContent).toBe('content:Knowledge/A.md');
  });

  it('addTab dedups: opening the same path twice keeps one tab', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    expect(result.current.openTabs).toHaveLength(1);
  });

  it('addTab does NOT prompt when an existing tab is dirty', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });

    await act(async () => {
      await expect(result.current.addTab('Knowledge/B.md')).resolves.toBe(true);
    });

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(result.current.openTabs).toHaveLength(2);
    expect(result.current.activeTab?.path).toBe('Knowledge/B.md');
    // Tab A's dirty state survived the switch — switching never discards work.
    const tabA = result.current.openTabs.find((t) => t.path === 'Knowledge/A.md');
    expect(tabA?.isDirty).toBe(true);
  });

  /** Answer the app's open dialog by pressing one of its buttons. */
  async function answer(button: string, text?: RegExp) {
    const dialog = await screen.findByRole('dialog');
    if (text) expect(dialog.textContent).toMatch(text);
    // A per-tab question is never one you can switch off.
    expect(within(dialog).queryByText("Don't ask again")).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: button }));
  }

  it("closeTab asks in the app's dialog when the tab is dirty; Cancel keeps it, Close closes it", async () => {
    // The browser's dialogs suppressed: a stubbed confirm that always says no
    // must never be what answers.
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });

    const tabA = result.current.openTabs[0];
    let closing!: Promise<{ closed: boolean }>;
    act(() => { closing = result.current.closeTab(tabA); });
    await answer('Cancel', /You have unsaved changes in A\.md\. Close anyway\?/);
    await act(async () => { expect((await closing).closed).toBe(false); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(result.current.openTabs).toHaveLength(1);

    act(() => { closing = result.current.closeTab(tabA); });
    await answer('Close anyway');
    await act(async () => { expect((await closing).closed).toBe(true); });
    expect(result.current.openTabs).toHaveLength(0);
    expect(result.current.activeTab).toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('closeTab counts Escape as Cancel', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });
    let closing!: Promise<{ closed: boolean }>;
    act(() => { closing = result.current.closeTab(result.current.openTabs[0]); });
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => { expect((await closing).closed).toBe(false); });
    expect(result.current.openTabs).toHaveLength(1);
  });

  it('closeTab asks once when the same dirty tab is closed twice while asking', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });
    const tabA = result.current.openTabs[0];
    let first!: Promise<{ closed: boolean }>;
    let second!: Promise<{ closed: boolean }>;
    act(() => {
      first = result.current.closeTab(tabA);
      second = result.current.closeTab(tabA);
    });
    await act(async () => { expect((await second).closed).toBe(false); });
    await answer('Close anyway');
    await act(async () => { expect((await first).closed).toBe(true); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(result.current.openTabs).toHaveLength(0);
  });

  it('closeTab closes nothing when the workspace moved to another branch while it asked', async () => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'main' },
    });
    const { result } = renderHook(() => useWorkspaceState(), {
      wrapper: ({ children }: { children: ReactNode }) => <ConfirmProvider>{children}</ConfirmProvider>,
    });
    await waitFor(() => expect(result.current.workspaceId).toBe('main'));
    act(() => { result.current.setPersistenceBranch('main'); });
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });
    let closing!: Promise<{ closed: boolean }>;
    act(() => { closing = result.current.closeTab(result.current.openTabs[0]); });
    await screen.findByRole('dialog');

    // The person switches branch with the question still up, and the same
    // path is open there.
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    act(() => { result.current.setPersistenceBranch('alice/draft'); });
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });

    await answer('Close anyway');
    await act(async () => { expect((await closing).closed).toBe(false); });
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['Knowledge/A.md']);
  });

  it('a bulk close pinned to a workspace that moved on closes nothing', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/A.md'); });
    let outcome!: { closed: boolean };
    await act(async () => {
      outcome = await result.current.closeTab(result.current.openTabs[0], {
        skipConfirm: true,
        workspaceId: 'some-other-branch',
      });
    });
    expect(outcome.closed).toBe(false);
    expect(result.current.openTabs).toHaveLength(1);
  });

  it('closeTab activates the left neighbor when closing the active tab', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('a.md'); });
    await act(async () => { await result.current.addTab('b.md'); });
    await act(async () => { await result.current.addTab('c.md'); });
    expect(result.current.activeTab?.path).toBe('c.md');

    const tabC = result.current.openTabs.find((t) => t.path === 'c.md')!;
    await act(async () => { await result.current.closeTab(tabC); });
    expect(result.current.activeTab?.path).toBe('b.md');
  });

  it('closeTab activates the right neighbor when closing the leftmost tab', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('a.md'); });
    await act(async () => { await result.current.addTab('b.md'); });
    await act(async () => { result.current.activateTab(result.current.openTabs[0]); });
    expect(result.current.activeTab?.path).toBe('a.md');

    const tabA = result.current.openTabs[0];
    await act(async () => { await result.current.closeTab(tabA); });
    expect(result.current.activeTab?.path).toBe('b.md');
  });

  it('deleteEntry sweeps tabs whose path matches the deleted path', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('keep.md'); });
    await act(async () => { await result.current.addTab('drop.md'); });

    await act(async () => { await result.current.deleteEntry('drop.md'); });

    expect(result.current.openTabs.map((t) => t.path)).toEqual(['keep.md']);
  });

  it('deleteEntry sweeps tabs under a deleted directory and asks once for dirty', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Knowledge/keep.md'); });
    await act(async () => { await result.current.addTab('OldDir/a.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });
    await act(async () => { await result.current.addTab('OldDir/b.md'); });

    let deleting!: Promise<unknown>;
    act(() => { deleting = result.current.deleteEntry('OldDir'); });
    // Today's bulk question, by basename, not full path.
    await answer('Close anyway', /You have unsaved changes in:\n {2}- a\.md\nClose anyway\?/);
    await act(async () => { await deleting; });

    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(apiMocks.deleteFile).toHaveBeenCalledWith('ws-1', 'OldDir');
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['Knowledge/keep.md']);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('deleteEntry keeps everything when the unsaved-tabs question is cancelled', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('OldDir/a.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });

    let deleting!: Promise<unknown>;
    act(() => { deleting = result.current.deleteEntry('OldDir'); });
    await answer('Cancel');
    await act(async () => { expect(await deleting).toBe(false); });

    expect(apiMocks.deleteFile).not.toHaveBeenCalled();
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['OldDir/a.md']);
  });

  it('moveEntry rewrites tab paths in place', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Old/A.md'); });
    await act(async () => { await result.current.addTab('Other.md'); });
    await act(async () => { result.current.activateTab(result.current.openTabs[0]); });

    await act(async () => { await result.current.moveEntry('Old/A.md', 'New/A.md'); });

    expect(result.current.openTabs.map((t) => t.path).sort()).toEqual(['New/A.md', 'Other.md']);
    expect(result.current.activeTab?.path).toBe('New/A.md');
  });

  it('moveEntry rewrites paths under a renamed directory', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('Old/x.md'); });
    await act(async () => { await result.current.addTab('Old/y.md'); });

    await act(async () => { await result.current.moveEntry('Old', 'New'); });

    expect(result.current.openTabs.map((t) => t.path).sort()).toEqual(['New/x.md', 'New/y.md']);
  });

  it('hasUnsavedFileChanges aggregates across tabs', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('a.md'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });
    await act(async () => { await result.current.addTab('b.md'); });

    expect(result.current.activeTab?.path).toBe('b.md');
    expect(result.current.hasUnsavedFileChanges).toBe(true);
    expect(result.current.dirtyTabFilenames).toEqual(['a.md']);
  });

  it('hydrateTabs fetches in parallel and silently drops 404s', async () => {
    apiMocks.readFile.mockImplementation(async (_wsId: string, path: string) => {
      if (path === 'gone.md') throw new WorkspaceApiError(404);
      return `content:${path}`;
    });
    const result = await mountReady();

    let dropped: string[] = [];
    await act(async () => {
      const out = await result.current.hydrateTabs(['a.md', 'gone.md', 'b.md'], 'b.md');
      dropped = out.dropped;
    });

    expect(result.current.openTabs.map((t) => t.path)).toEqual(['a.md', 'b.md']);
    expect(result.current.activeTab?.path).toBe('b.md');
    expect(dropped).toEqual(['gone.md']);
  });

  it('hydrateTabs throws on non-404 errors', async () => {
    apiMocks.readFile.mockRejectedValue(new WorkspaceApiError(500));
    const result = await mountReady();
    await expect(async () => {
      await act(async () => {
        await result.current.hydrateTabs(['a.md'], 'a.md');
      });
    }).rejects.toThrow();
  });

  it('reorderTab moves a tab to a new index', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('a.md'); });
    await act(async () => { await result.current.addTab('b.md'); });
    await act(async () => { await result.current.addTab('c.md'); });

    const tabA = result.current.openTabs[0];
    await act(async () => { result.current.reorderTab(tabA, 2); });
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['b.md', 'c.md', 'a.md']);
  });

  it('preserves typed-but-unsaved bytes across a tab switch', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('a.md'); });
    expect(result.current.openFileContent).toBe('content:a.md');

    // Simulate the renderer pushing a typed value via onValueChange.
    await act(async () => { result.current.setActiveTabContent('typed bytes for a'); });
    await act(async () => { result.current.setHasUnsavedFileChanges?.(true); });
    expect(result.current.openFileContent).toBe('typed bytes for a');
    expect(result.current.openFileSavedContent).toBe('content:a.md');

    // Open another tab; A's typed value MUST survive.
    await act(async () => { await result.current.addTab('b.md'); });
    expect(result.current.activeTab?.path).toBe('b.md');
    const tabA = result.current.openTabs.find((t) => t.path === 'a.md')!;
    expect(tabA.content).toBe('typed bytes for a');
    expect(tabA.savedContent).toBe('content:a.md');
    expect(tabA.isDirty).toBe(true);

    // Switch back to A — content reflects what was typed.
    await act(async () => { result.current.activateTab(tabA); });
    expect(result.current.activeTab?.path).toBe('a.md');
    expect(result.current.openFileContent).toBe('typed bytes for a');
    expect(result.current.openFileSavedContent).toBe('content:a.md');
  });

  /**
   * The reproduction's "URL and open file disagree after fast clicks": click
   * several unopened files, then one that is already open. Reopening an open
   * tab took a shortcut that skipped the "latest open" token, so the last
   * still-in-flight read counted as the newest intent and activated ITS file
   * when it landed — the URL naming one file and the screen showing another,
   * indefinitely.
   */
  it('reopening an already-open tab outranks an older read still in flight', async () => {
    const result = await mountReady();
    await act(async () => { await result.current.addTab('b.md'); });
    expect(result.current.activeTab?.path).toBe('b.md');

    // A click on an unopened file: its read hangs.
    let releaseRead: ((content: string) => void) | undefined;
    apiMocks.readFile.mockImplementation(
      () => new Promise<string>((resolve) => { releaseRead = resolve; }),
    );
    let slowOpen: Promise<boolean> | undefined;
    act(() => { slowOpen = result.current.addTab('a.md'); });

    // A click on `b.md`, which is already open — the last thing the user asked for.
    await act(async () => { await result.current.addTab('b.md'); });
    expect(result.current.activeTab?.path).toBe('b.md');

    // Now `a.md` arrives. It opens its tab, but it does NOT steal the focus.
    await act(async () => {
      releaseRead?.('content:a.md');
      await slowOpen;
    });
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['b.md', 'a.md']);
    expect(result.current.activeTab?.path).toBe('b.md');
  });

  it('persists tabs to localStorage after hydrate, debounced', async () => {
    // A real workspace id IS the encoded branch, and the persistence key is
    // built from the branch the workspace turned out to be — so the fixture
    // has to be a branch-shaped id, not an opaque one.
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    act(() => { result.current.setPersistenceBranch('alice/draft'); });
    await act(async () => { await result.current.hydrateTabs(['a.md', 'b.md'], 'b.md'); });
    await act(async () => { await result.current.addTab('c.md'); });

    // Wait for the 200ms debounce to flush.
    await waitFor(() => {
      const raw = localStorage.getItem('bevel.tabs.alice%2Fdraft.alice/draft');
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!);
      expect(parsed.paths).toEqual(['a.md', 'b.md', 'c.md']);
      expect(parsed.activePath).toBe('c.md');
    });
  });

  /**
   * A restore and an open are different claims. The open says "this file is
   * what I want ACTIVE"; the restore says "these tabs are this branch's".
   * Sharing one token made an ordinary click mid-restore look like it had
   * retired the restore: the branch's whole tab list was dropped on the floor,
   * and — the marker for "this key has been hydrated" never being set —
   * persistence for that branch stayed off, so the list was never written
   * again either. The click wins the focus; it does not empty the strip.
   */
  it('an open during a hydration keeps the focus without discarding the restored tabs', async () => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    act(() => { result.current.setPersistenceBranch('alice/draft'); });

    // The restore's reads hang; the click's read answers at once.
    const pendingReads: ((content: string) => void)[] = [];
    apiMocks.readFile.mockImplementation(async (_wsId: string, path: string) => {
      if (path === 'c.md') return 'content:c.md';
      return new Promise<string>((resolve) => { pendingReads.push(resolve); });
    });

    let hydration: Promise<unknown> | undefined;
    act(() => { hydration = result.current.hydrateTabs(['a.md', 'b.md'], 'b.md'); });
    await act(async () => { await result.current.addTab('c.md'); });
    expect(result.current.activeTab?.path).toBe('c.md');

    await act(async () => {
      for (const resolve of pendingReads) resolve('content:restored');
      await hydration;
    });

    // Every restored tab is there, alongside the one the user clicked, and the
    // click keeps the focus it claimed.
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(result.current.activeTab?.path).toBe('c.md');

    // And persistence is live for this branch: the restore counted.
    await waitFor(() => {
      const raw = localStorage.getItem('bevel.tabs.alice%2Fdraft.alice/draft');
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw!).paths).toEqual(['a.md', 'b.md', 'c.md']);
    });
  });

  /**
   * The other half of the same split: a NEWER RESTORE does retire an older
   * one, and the older one has to say so. A caller that recorded it as done
   * would mark the branch hydrated on the strength of a result that never
   * reached the screen.
   */
  it('reports a hydration overtaken by a newer hydration as superseded', async () => {
    const { result } = await (async () => {
      const r = renderHook(() => useWorkspaceState());
      await waitFor(() => expect(r.result.current.workspaceId).toBe('ws-1'));
      return r;
    })();

    const pendingReads: ((content: string) => void)[] = [];
    apiMocks.readFile.mockImplementation(
      () => new Promise<string>((resolve) => { pendingReads.push(resolve); }),
    );
    let first: Promise<{ superseded: boolean }> | undefined;
    act(() => { first = result.current.hydrateTabs(['a.md'], 'a.md'); });

    apiMocks.readFile.mockImplementation(async (_wsId: string, path: string) => `content:${path}`);
    await act(async () => { await result.current.hydrateTabs(['b.md'], 'b.md'); });

    let firstResult: { superseded: boolean } | undefined;
    await act(async () => {
      for (const resolve of pendingReads) resolve('content:a.md');
      firstResult = await first;
    });
    expect(firstResult?.superseded).toBe(true);
    // The newer restore's strip stands, untouched by the older one.
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['b.md']);
  });

  /**
   * The crossed key from the reproduction: `bevel.tabs.main.someone/draft` —
   * one branch's workspace under another branch's name. It was written
   * mid-switch, because the persistence key took its branch from
   * `persistenceBranch`, which points at the branch being switched TO from the
   * instant the switch starts, while `workspaceId` still serves the branch
   * being left. Tabs are persisted under the key of the branch they were READ
   * from, or not at all.
   */
  it('never persists one branch\'s tabs under another branch\'s key during a switch', async () => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'main' },
    });
    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('main'));

    act(() => { result.current.setPersistenceBranch('main'); });
    await act(async () => { await result.current.hydrateTabs(['a.md'], 'a.md'); });
    await waitFor(() => {
      expect(localStorage.getItem('bevel.tabs.main.main')).not.toBeNull();
    });

    // A second hydration against `main` goes in flight…
    const pendingReads: ((content: string) => void)[] = [];
    apiMocks.readFile.mockImplementation(
      () => new Promise<string>((resolve) => { pendingReads.push(resolve); }),
    );
    let hydration: Promise<unknown> | undefined;
    act(() => { hydration = result.current.hydrateTabs(['a.md', 'b.md'], 'b.md'); });

    // …and mid-flight the user switches away. `persistenceBranch` moves to the
    // destination immediately; the destination's workspace never arrives.
    apiMocks.getOrCreateWorkspace.mockImplementation(() => new Promise(() => {}));
    act(() => { result.current.setPersistenceBranch('someone/draft'); });

    // Now `main`'s reads land. These bytes belong to `main` and to no other key.
    await act(async () => {
      for (const resolve of pendingReads) resolve('content:from-main');
      await hydration;
    });
    await new Promise((r) => setTimeout(r, 300));

    expect(localStorage.getItem('bevel.tabs.main.someone/draft')).toBeNull();
    expect(localStorage.getItem('bevel.tabs.someone%2Fdraft.someone/draft')).toBeNull();
    expect(JSON.parse(localStorage.getItem('bevel.tabs.main.main')!).paths)
      .toEqual(['a.md', 'b.md']);
  });

  /**
   * A restore overtaken by a click MERGES into the strip rather than replacing
   * it. If the strip still held the branch being left, the merge carried those
   * tabs over: shown on the new branch with the old branch's text, and
   * persisted under the new branch's key. The strip belongs to the workspace
   * it was read from, so a new workspace starts it empty.
   */
  it('a click during a switch never carries the previous branch\'s tabs into the new one', async () => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'main' },
    });
    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('main'));
    act(() => { result.current.setPersistenceBranch('main'); });
    await act(async () => { await result.current.hydrateTabs(['only-on-main.md'], 'only-on-main.md'); });
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['only-on-main.md']);

    // Switch to the draft; its workspace arrives.
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    act(() => { result.current.setPersistenceBranch('alice/draft'); });
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));

    // The draft's restore hangs; the user clicks a file meanwhile.
    const pendingReads: ((content: string) => void)[] = [];
    apiMocks.readFile.mockImplementation(async (_wsId: string, path: string) => {
      if (path === 'clicked.md') return 'content:clicked.md';
      return new Promise<string>((resolve) => { pendingReads.push(resolve); });
    });
    let hydration: Promise<unknown> | undefined;
    act(() => { hydration = result.current.hydrateTabs(['restored.md'], 'restored.md'); });
    await act(async () => { await result.current.addTab('clicked.md'); });
    await act(async () => {
      for (const resolve of pendingReads) resolve('content:restored.md');
      await hydration;
    });

    // Only the draft's tabs: the restored one and the clicked one.
    expect(result.current.openTabs.map((t) => t.path)).toEqual(['restored.md', 'clicked.md']);
    await waitFor(() => {
      const raw = localStorage.getItem('bevel.tabs.alice%2Fdraft.alice/draft');
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw!).paths).toEqual(['restored.md', 'clicked.md']);
    });
  });

  /**
   * The last read without a workspace guard: activating a tab whose bytes an
   * fs bump invalidated re-reads it in the background. If the branch switches
   * while that read is in flight, the tab of the same path on the new branch
   * is not the one it was for — its answer, bytes or a 404, is about the
   * branch that was left.
   */
  it.each([
    ['bytes', (resolve: (c: string) => void) => resolve('content:from-main')],
    ['a 404', (_resolve: (c: string) => void, reject: (e: unknown) => void) => reject(new WorkspaceApiError(404))],
  ])('an activate re-read from the branch left behind lands nowhere (%s)', async (_label, settle) => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'main' },
    });
    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('main'));
    await act(async () => { await result.current.addTab('shared.md'); });
    await act(async () => { await result.current.addTab('other.md'); });
    // An fs bump invalidates the inactive tab; re-activating it re-reads.
    act(() => { result.current.bumpFsRevision(); });
    await waitFor(() => {
      expect(result.current.openTabs.find((t) => t.path === 'shared.md')?.content).toBeNull();
    });
    let resolveOld: (c: string) => void = () => {};
    let rejectOld: (e: unknown) => void = () => {};
    apiMocks.readFile.mockImplementation((wsId: string, path: string) => {
      if (wsId === 'main') {
        return new Promise<string>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
      }
      return Promise.resolve(`content:draft:${path}`);
    });
    const invalidated = result.current.openTabs.find((t) => t.path === 'shared.md')!;
    act(() => { result.current.activateTab(invalidated); });

    // Switch to the draft and open the same path there.
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    act(() => { result.current.setPersistenceBranch('alice/draft'); });
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    await act(async () => { await result.current.addTab('shared.md'); });

    // main's answer arrives late.
    await act(async () => { settle(resolveOld, rejectOld); await Promise.resolve(); });

    const draftTab = result.current.openTabs.find((t) => t.path === 'shared.md');
    expect(draftTab?.content).toBe('content:draft:shared.md');
  });
});


/**
 * An upload into a KB folder the caller may NOT write neither fails nor
 * forces its way in: it lands on the personal suggestions branch and becomes
 * (or extends) their one Knowledge change request — the same review path a
 * typed proposal takes.
 */
describe('dispatchUpload: suggestion routing', () => {
  // `target-company-state` is protected in the test branch model, and the
  // workspace id IS the encoded branch name — which is how the hook recovers
  // the branch to ask "is this protected?".
  const PROTECTED_FIXTURE = {
    workspace: {
      id: 'target-company-state',
      name: 'Workspace',
      absolutePath: '/tmp/ws',
      createdAt: '2026-04-20T00:00:00.000Z',
      kbDirName: 'knowledge-base',
    },
    fileTree: { name: '.', relativePath: '.', type: 'directory' as const, children: [] },
  };

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <AuthContext.Provider
        value={{
          user: { id: 'u1', email: 'reader@example.com', name: 'Rae Reader' },
          token: 't',
          isLoading: false,
          login: async () => {},
          logout: () => {},
        }}
      >
        {children}
      </AuthContext.Provider>
    );
  }

  beforeEach(() => {
    apiMocks.getOrCreateWorkspace.mockReset().mockResolvedValue(PROTECTED_FIXTURE);
    apiMocks.listFiles.mockReset().mockResolvedValue(PROTECTED_FIXTURE.fileTree);
    apiMocks.uploadFile.mockReset().mockResolvedValue(undefined);
    accessApiMock.fetchFileAccess.mockReset();
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockReset().mockResolvedValue({
      branch: 'suggestions/reader/knowledge',
      workspaceId: 'suggestions%2Freader%2Fknowledge',
      kbDirName: 'knowledge-base',
      existingCr: null,
    });
    proposeMocks.ensureKnowledgeChangeRequest.mockReset().mockResolvedValue({
      number: 12,
      title: 'Changes from Rae Reader. Knowledge',
      branch: 'suggestions/reader/knowledge',
      base: 'target-company-state',
      state: 'open',
      createdAt: '2026-08-06T00:00:00.000Z',
      touchedNodePaths: [],
      author: { login: 'user-x' },
      review: { approvals: 0, changesRequested: 0, pendingLogins: [] },
      url: '',
    });
  });

  async function mountProtected() {
    const { result } = renderHook(() => useWorkspaceState(), { wrapper });
    await waitFor(() => expect(result.current.workspaceId).toBe('target-company-state'));
    return result;
  }

  it('routes an upload into a no-write folder to the suggestions branch', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: false,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const result = await mountProtected();
    const onStale = vi.fn();
    window.addEventListener(PR_STALE_EVENT, onStale);
    const onAnnounce = vi.fn();
    window.addEventListener(SUGGESTIONS_OPTIMISTIC_EVENT, onAnnounce);
    try {
      const file = new File(['hello'], 'note.md', { type: 'text/markdown' });
      await act(async () => {
        await result.current.dispatchUpload(
          { kind: 'files', files: [file] },
          'knowledge-base/KnowledgeBase/Ops',
        );
      });

      // The ACL was asked about the TARGET folder, repo-relative.
      expect(accessApiMock.fetchFileAccess).toHaveBeenCalledWith(
        'target-company-state',
        'KnowledgeBase/Ops',
      );
      // The bytes went to the SUGGESTIONS workspace, same relative path.
      expect(apiMocks.uploadFile).toHaveBeenCalledWith(
        'suggestions%2Freader%2Fknowledge',
        'knowledge-base/KnowledgeBase/Ops/note.md',
        file,
        { defer: false },
      );
      // The change request exists, listeners were told, and the user was
      // told where the files went — silence would read as a failed upload.
      expect(proposeMocks.ensureKnowledgeChangeRequest).toHaveBeenCalled();
      expect(onStale).toHaveBeenCalled();
      // The rows are announced OPTIMISTICALLY, with the uploaded paths — the
      // server's touched-path diff may trail the commit worker for seconds.
      expect(onAnnounce).toHaveBeenCalledTimes(1);
      const detail = (onAnnounce.mock.calls[0][0] as CustomEvent).detail;
      expect(detail.number).toBe(12);
      expect(detail.touchedNodePaths).toContain('KnowledgeBase/Ops/note.md');
      expect(noticeIn(result.current)?.message).toMatch(/became a suggestion/);
      expect(noticeIn(result.current)?.kind).toBe('suggestion');
      // …and where to undo it. The notice used to say a thing happened and
      // nothing about reversing it, and the accent-coloured row it produces
      // said nothing either — which is how an accidental upload into a folder
      // you cannot write came to read as permanent.
      expect(noticeIn(result.current)?.message).toMatch(
        /To take it back, right-click the file and choose Withdraw suggestion\.$/,
      );
      expect(errorIn(result.current)).toBeNull();
    } finally {
      window.removeEventListener(PR_STALE_EVENT, onStale);
      window.removeEventListener(SUGGESTIONS_OPTIMISTIC_EVENT, onAnnounce);
    }
  });

  it('refuses an upload into a folder the caller cannot READ — no suggestion, no bytes, a banner', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canRead: false,
      canWrite: false,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const result = await mountProtected();
    const file = new File(['hello'], 'brief.pdf', { type: 'application/pdf' });
    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'files', files: [file] },
        'knowledge-base/KnowledgeBase/Sealed',
      );
    });
    // Nothing was provisioned and nothing moved: the same gate would have
    // refused every file on the suggestions branch, one by one.
    expect(proposeMocks.ensureKnowledgeSuggestionWorkspace).not.toHaveBeenCalled();
    expect(apiMocks.uploadFile).not.toHaveBeenCalled();
    // The refusal is in this tree's banner, with the server's sentence and
    // the status its gate would have answered.
    expect(errorIn(result.current)).toMatchObject({
      filename: 'brief.pdf',
      status: 403,
      reason: 'You don\'t have read access to "KnowledgeBase/Sealed"; only what you can read can be created, changed or removed.',
    });
    expect(result.current.isUploading).toBe(false);
  });

  it('leaves a folder directly under a root to the server: a drop there may start a new folder', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canRead: false,
      canWrite: false,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const result = await mountProtected();
    const file = new File(['hello'], 'note.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload({ kind: 'files', files: [file] }, 'knowledge-base/KnowledgeBase');
    });
    // Routed as any no-write folder is; the server decides per file.
    expect(proposeMocks.ensureKnowledgeSuggestionWorkspace).toHaveBeenCalled();
    expect(errorIn(result.current)).toBeNull();
  });

  it('uploads normally when the caller may write the folder', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const result = await mountProtected();
    const file = new File(['hello'], 'note.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'files', files: [file] },
        'knowledge-base/KnowledgeBase/Ops',
      );
    });

    expect(apiMocks.uploadFile).toHaveBeenCalledWith(
      'target-company-state',
      'knowledge-base/KnowledgeBase/Ops/note.md',
      file,
      { defer: false },
    );
    expect(proposeMocks.ensureKnowledgeSuggestionWorkspace).not.toHaveBeenCalled();
    expect(noticeIn(result.current)).toBeNull();
  });

  it('never routes on a draft branch, even without write access', async () => {
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...PROTECTED_FIXTURE,
      workspace: { ...PROTECTED_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    const { result } = renderHook(() => useWorkspaceState(), { wrapper });
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    const file = new File(['hello'], 'note.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'files', files: [file] },
        'knowledge-base/KnowledgeBase/Ops',
      );
    });
    // Drafts are free-for-all: no ACL question, no suggestion detour.
    expect(accessApiMock.fetchFileAccess).not.toHaveBeenCalled();
    expect(apiMocks.uploadFile).toHaveBeenCalledWith(
      'alice%2Fdraft',
      'knowledge-base/KnowledgeBase/Ops/note.md',
      file,
      { defer: false },
    );
  });
});

/**
 * The reported silence: "first upload to Skills, nothing happened; second one
 * showed the message". Reproduced from the code path, because the difference
 * between the two uploads is entirely in how long the FIRST one takes to
 * learn where the bytes go.
 *
 * Every scrap of feedback used to wait on `resolveSuggestionRouting`, and the
 * first suggestion of a session is the one time that answer is slow: the
 * server creates the caller's personal branch and clones a workspace for it
 * before `ensureKnowledgeSuggestionWorkspace` resolves, and only then is the
 * change request opened. A suggestion-routed upload also draws no optimistic
 * rows, deliberately — the files never land on the branch being viewed — so
 * for the whole of that wait the tree showed nothing whatsoever: no spinner,
 * no row, no banner. The SECOND upload finds the branch, the workspace and
 * the open request all there and answers at once, which is the whole of the
 * difference the user saw.
 *
 * The fix is to say something on the first tick, in the tree that took the
 * drop. These tests pin that, and pin that the result still replaces it.
 */
describe('dispatchUpload: the drop is never silent', () => {
  const PROTECTED_FIXTURE = {
    workspace: {
      id: 'target-company-state',
      name: 'Workspace',
      absolutePath: '/tmp/ws',
      createdAt: '2026-04-20T00:00:00.000Z',
      kbDirName: 'knowledge-base',
    },
    fileTree: { name: '.', relativePath: '.', type: 'directory' as const, children: [] },
  };

  /** The Library's Skills tree — the surface the report came from. */
  const SKILLS_TREE = libraryUploadTarget('Skills');
  const SKILLS_FOLDER = 'knowledge-base/Skills/house-writing-standards';

  const SUGGESTION_TARGET = {
    branch: 'suggestions/reader/knowledge',
    workspaceId: 'suggestions%2Freader%2Fknowledge',
    kbDirName: 'knowledge-base',
    existingCr: null,
  };

  const CHANGE_REQUEST = {
    number: 12,
    title: 'Changes from Rae Reader. Knowledge',
    branch: 'suggestions/reader/knowledge',
    base: 'target-company-state',
    state: 'open',
    createdAt: '2026-09-17T00:00:00.000Z',
    touchedNodePaths: [],
    author: { login: 'user-x' },
    review: { approvals: 0, changesRequested: 0, pendingLogins: [] },
    url: '',
  };

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <AuthContext.Provider
        value={{
          user: { id: 'u1', email: 'bo@example.com', name: 'Bo Business' },
          token: 't',
          isLoading: false,
          login: async () => {},
          logout: () => {},
        }}
      >
        {children}
      </AuthContext.Provider>
    );
  }

  /** Every relativePath in a server tree, for "did the row arrive?". */
  function pathsIn(node: { relativePath: string; children?: unknown[] } | null): string[] {
    if (!node) return [];
    const out = [node.relativePath];
    for (const child of (node.children ?? []) as { relativePath: string; children?: unknown[] }[]) {
      out.push(...pathsIn(child));
    }
    return out;
  }

  beforeEach(() => {
    apiMocks.getOrCreateWorkspace.mockReset().mockResolvedValue(PROTECTED_FIXTURE);
    apiMocks.listFiles.mockReset().mockResolvedValue(PROTECTED_FIXTURE.fileTree);
    apiMocks.uploadFile.mockReset().mockResolvedValue(undefined);
    accessApiMock.fetchFileAccess.mockReset();
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockReset().mockResolvedValue(SUGGESTION_TARGET);
    proposeMocks.ensureKnowledgeChangeRequest.mockReset().mockResolvedValue(CHANGE_REQUEST);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function mountProtected() {
    const { result } = renderHook(() => useWorkspaceState(), { wrapper });
    await waitFor(() => expect(result.current.workspaceId).toBe('target-company-state'));
    return result;
  }

  it('reports the drop before the suggestion routing has answered', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: false,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    // The FIRST suggestion of a session: the branch and its workspace clone do
    // not exist yet, so this is the call that takes seconds. Held open here so
    // the assertions land inside the window the user was staring at.
    let releaseRouting: (target: typeof SUGGESTION_TARGET) => void = () => {};
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockReturnValue(
      new Promise((resolve) => { releaseRouting = resolve; }),
    );
    const result = await mountProtected();

    const file = new File(['hello'], 'report.pdf', { type: 'application/pdf' });
    let dispatched: Promise<void> | undefined;
    await act(async () => {
      dispatched = result.current.dispatchUpload(
        { kind: 'files', files: [file] },
        SKILLS_FOLDER,
        SKILLS_TREE,
      );
      await Promise.resolve();
    });

    // Nothing has been uploaded yet, and nothing is going to appear in this
    // branch's tree when it is — so the notice is the only thing there is.
    expect(apiMocks.uploadFile).not.toHaveBeenCalled();
    expect(result.current.isUploading).toBe(true);
    expect(noticeIn(result.current, SKILLS_TREE)).toEqual({
      kind: 'progress',
      message: 'Adding report.pdf to house-writing-standards…',
    });

    await act(async () => {
      releaseRouting(SUGGESTION_TARGET);
      await dispatched;
    });

    // The result replaces it — in the same tree, once.
    expect(result.current.uploadNotices.size).toBe(1);
    expect(noticeIn(result.current, SKILLS_TREE)).toEqual({
      kind: 'suggestion',
      message: expect.stringContaining('became a suggestion'),
    });
    expect(errorIn(result.current, SKILLS_TREE)).toBeNull();
    expect(result.current.isUploading).toBe(false);
  });

  it('says so on the FIRST suggestion as reliably as on a repeat', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: false,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const result = await mountProtected();
    const upload = (name: string) =>
      act(async () => {
        await result.current.dispatchUpload(
          { kind: 'files', files: [new File(['x'], name)] },
          SKILLS_FOLDER,
          SKILLS_TREE,
        );
      });

    // First: the branch has to be made and the request opened.
    await upload('first.pdf');
    expect(noticeIn(result.current, SKILLS_TREE)?.kind).toBe('suggestion');
    expect(result.current.uploadNotices.size).toBe(1);

    // Second: the request is already there, so nothing is created.
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockResolvedValue({
      ...SUGGESTION_TARGET,
      existingCr: CHANGE_REQUEST,
    });
    await upload('second.pdf');
    expect(noticeIn(result.current, SKILLS_TREE)?.kind).toBe('suggestion');
    expect(result.current.uploadNotices.size).toBe(1);
  });

  // Two drops in flight at once. The notices are per-TREE and the progress
  // one is retired per-tree too, because over a single shared slot the drop
  // that settled first pulled the other's notice off the screen — and a
  // suggestion-routed upload has nothing else to show, so that drop went
  // silent, which is the whole failure this feature exists to prevent.
  it('keeps a second drop\u2019s notice when the first settles', async () => {
    accessApiMock.fetchFileAccess.mockImplementation(async (_ws: string, path: string) => ({
      // The Knowledge drop may write (ordinary upload, settles at once); the
      // Skills drop may not, so it goes off to the routing round-trip.
      canWrite: !path.startsWith('Skills/'),
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    }));
    let releaseRouting: (target: typeof SUGGESTION_TARGET) => void = () => {};
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockReturnValue(
      new Promise((resolve) => { releaseRouting = resolve; }),
    );
    const result = await mountProtected();

    // The slow one first: dropped into Skills, still waiting on its branch.
    let skillsDrop: Promise<void> | undefined;
    await act(async () => {
      skillsDrop = result.current.dispatchUpload(
        { kind: 'files', files: [new File(['x'], 'report.pdf')] },
        SKILLS_FOLDER,
        SKILLS_TREE,
      );
      await Promise.resolve();
    });
    expect(noticeIn(result.current, SKILLS_TREE)?.kind).toBe('progress');

    // And an ordinary drop into Knowledge, which runs to completion.
    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'files', files: [new File(['y'], 'note.md')] },
        'knowledge-base/KnowledgeBase/Ops',
      );
    });

    // Knowledge has its rows and no notice; Skills is still waiting, and is
    // still saying so.
    expect(noticeIn(result.current)).toBeNull();
    expect(noticeIn(result.current, SKILLS_TREE)?.kind).toBe('progress');

    await act(async () => {
      releaseRouting(SUGGESTION_TARGET);
      await skillsDrop;
    });
    expect(noticeIn(result.current, SKILLS_TREE)?.kind).toBe('suggestion');
  });

  // Same tree, two drops: the first to finish must not retire the notice the
  // second is still relying on.
  it('keeps the notice up while a sibling drop into the same tree is still running', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    // The second drop's ACL answer is held, so it is still in its pre-UI
    // window when the first drop settles.
    let releaseSecondAcl: () => void = () => {};
    const result = await mountProtected();

    // `dispatchUpload` is async, but its prefix — the error reset, the
    // progress notice, `isUploading` — runs synchronously on the call, so the
    // start goes inside `act` like every other dispatch in this file. The
    // `await first` below still works: the captured promise resolves in
    // flight.
    let first: Promise<void> | undefined;
    act(() => {
      first = result.current.dispatchUpload(
        { kind: 'files', files: [new File(['x'], 'one.md')] },
        'knowledge-base/KnowledgeBase/Ops',
      );
    });
    accessApiMock.fetchFileAccess.mockReturnValue(new Promise((resolve) => {
      releaseSecondAcl = () => resolve({
        canWrite: true,
        eligible: { roles: [], users: [] },
        owners: { roles: [], users: [] },
      });
    }));
    let second: Promise<void> | undefined;
    await act(async () => {
      second = result.current.dispatchUpload(
        { kind: 'files', files: [new File(['y'], 'two.md')] },
        'knowledge-base/KnowledgeBase/Ops',
      );
      await first;
    });

    // The first is done. The second has drawn nothing yet — its notice is
    // all it has, and it is still there.
    expect(noticeIn(result.current)?.kind).toBe('progress');

    await act(async () => {
      releaseSecondAcl();
      await second;
    });
    expect(noticeIn(result.current)).toBeNull();
  });

  // A drop still routing when the user changes branch never runs its own
  // cleanup — its result belongs to the branch it was dispatched from. Left
  // alone, its "Adding …" sat over the new tree forever.
  it('drops the banners of a branch the user has left', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: false,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    let releaseRouting: (target: typeof SUGGESTION_TARGET) => void = () => {};
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockReturnValue(
      new Promise((resolve) => { releaseRouting = resolve; }),
    );
    const result = await mountProtected();

    let dropped: Promise<void> | undefined;
    await act(async () => {
      dropped = result.current.dispatchUpload(
        { kind: 'files', files: [new File(['x'], 'report.pdf')] },
        SKILLS_FOLDER,
        SKILLS_TREE,
      );
      await Promise.resolve();
    });
    expect(noticeIn(result.current, SKILLS_TREE)?.kind).toBe('progress');

    // Off to another branch while the routing is still open.
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...PROTECTED_FIXTURE,
      workspace: { ...PROTECTED_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    act(() => { result.current.setPersistenceBranch('alice/draft'); });
    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    expect(result.current.uploadNotices.size).toBe(0);

    // And the stale upload settling later does not put it back.
    await act(async () => {
      releaseRouting(SUGGESTION_TARGET);
      await dropped;
    });
    expect(result.current.uploadNotices.size).toBe(0);
    expect(result.current.uploadErrors.size).toBe(0);
  });

  it('hands an ordinary upload over to its rows, which survive the refresh', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const uploadedPath = 'knowledge-base/KnowledgeBase/Ops/note.md';
    /** The server's tree, with the uploaded file in it or without. */
    const serverTree = (withNote: boolean) => ({
      name: '.',
      relativePath: '.',
      type: 'directory' as const,
      children: [{
        name: 'knowledge-base',
        relativePath: 'knowledge-base',
        type: 'directory' as const,
        children: [{
          name: 'KnowledgeBase',
          relativePath: 'knowledge-base/KnowledgeBase',
          type: 'directory' as const,
          children: [{
            name: 'Ops',
            relativePath: 'knowledge-base/KnowledgeBase/Ops',
            type: 'directory' as const,
            children: withNote
              ? [{ name: 'note.md', relativePath: uploadedPath, type: 'file' as const }]
              : [],
          }],
        }],
      }],
    });
    // The commit is what puts the file on the server, so every read BEFORE it
    // answers without the file. Staggered deliberately: with the finished tree
    // mocked from the start, the bootstrap fetch alone would satisfy "the row
    // is there" and the test would pass with the post-upload refresh deleted —
    // which is the regression it exists to catch.
    let committed = false;
    apiMocks.listFiles.mockImplementation(async () => serverTree(committed));
    // Hold the upload open so the mid-flight state is observable.
    let releaseUpload: () => void = () => {};
    apiMocks.uploadFile.mockReturnValue(new Promise<void>((resolve) => {
      releaseUpload = () => { committed = true; resolve(); };
    }));
    const result = await mountProtected();
    // Nothing has been uploaded yet, so nothing in the tree on screen is the
    // file — anything asserting otherwise later had to be put there by the
    // upload.
    expect(pathsIn(result.current.fileTree)).not.toContain(uploadedPath);

    let dispatched: Promise<void> | undefined;
    act(() => {
      dispatched = result.current.dispatchUpload(
        { kind: 'files', files: [new File(['hi'], 'note.md')] },
        'knowledge-base/KnowledgeBase/Ops',
      );
    });

    // The optimistic row is in the tree within the frame — and because it is,
    // the progress notice steps aside rather than sitting over it.
    await waitFor(() => expect(result.current.pendingUploads.has(uploadedPath)).toBe(true));
    await waitFor(() => expect(noticeIn(result.current)).toBeNull());
    // Mid-flight the server still has no such file: the row on screen is the
    // optimistic one, and nothing else.
    expect(pathsIn(result.current.fileTree)).not.toContain(uploadedPath);

    await act(async () => {
      releaseUpload();
      await dispatched;
    });

    // The real row arrives and the optimistic one is retired — no reload.
    await waitFor(() => expect(pathsIn(result.current.fileTree)).toContain(uploadedPath));
    await waitFor(() => expect(result.current.pendingUploads.has(uploadedPath)).toBe(false));
    expect(noticeIn(result.current)).toBeNull();
    expect(errorIn(result.current)).toBeNull();
  });

  it('names the file, not its workspace path, and stamps the tree that asked', async () => {
    accessApiMock.fetchFileAccess.mockResolvedValue({
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    const reason = 'You do not have permission to write to Knowledge/Legal';
    // The refusal as it arrives: the backend's words AND the status the
    // banner's next step is chosen from.
    apiMocks.uploadFile.mockRejectedValue(new WorkspaceApiError(403, reason));
    const result = await mountProtected();

    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'files', files: [new File(['x'], 'quarterly-report.pdf')] },
        SKILLS_FOLDER,
        SKILLS_TREE,
      );
    });

    // "Couldn't add knowledge-base/K…" was the whole of the reported banner:
    // a path long enough that the reason never made it onto the screen.
    expect(errorIn(result.current, SKILLS_TREE)).toEqual({
      filename: 'quarterly-report.pdf',
      reason,
      status: 403,
    });
    // In THAT tree and no other — the Knowledge explorer never saw this drop.
    expect(result.current.uploadErrors.size).toBe(1);
    // And the in-progress notice does not outlive the upload it described.
    expect(noticeIn(result.current, SKILLS_TREE)).toBeNull();
  });
});

/**
 * `?trace=files`: the bootstrap is one of the gates a blank file page waits on,
 * so its start and outcome are logged, and nothing else about it changes.
 */
describe('useWorkspaceState: bootstrap trace', () => {
  beforeEach(() => {
    sessionStorage.clear();
    apiMocks.getOrCreateWorkspace.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  function traceCalls(info: ReturnType<typeof vi.spyOn>) {
    return info.mock.calls
      .filter((c: unknown[]) => c[0] === '[trace:files]')
      .map((c: unknown[]) => ({ event: c[1] as string, fields: c[2] as Record<string, unknown> }));
  }

  it('logs the start and the workspace a successful bootstrap produced', async () => {
    sessionStorage.setItem(FILE_TRACE_STORAGE_KEY, '1');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    apiMocks.getOrCreateWorkspace.mockResolvedValue(WORKSPACE_FIXTURE);

    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('ws-1'));

    const calls = traceCalls(info);
    expect(calls.map((c) => c.event)).toEqual(['bootstrap:start', 'bootstrap:ok']);
    expect(calls[0].fields).toMatchObject({ branch: null });
    expect(calls[1].fields).toMatchObject({ branch: null, workspaceId: 'ws-1', cancelled: false });
  });

  it('logs the status and message of a failed bootstrap, which still surfaces as bootstrapError', async () => {
    sessionStorage.setItem(FILE_TRACE_STORAGE_KEY, '1');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    apiMocks.getOrCreateWorkspace.mockRejectedValue(new WorkspaceApiError(500));

    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(traceCalls(info).some((c) => c.event === 'bootstrap:failed')).toBe(true));

    expect(traceCalls(info).find((c) => c.event === 'bootstrap:failed')?.fields).toMatchObject({
      branch: null,
      status: 500,
      message: 'HTTP 500',
      cancelled: false,
    });
    expect(traceCalls(info).some((c) => c.event === 'bootstrap:ok')).toBe(false);
    await waitFor(() => expect(result.current.bootstrapError).toMatchObject({ status: 500 }));
    expect(result.current.workspaceId).toBeNull();
  });

  /**
   * A bootstrap failure used to be terminal for the session: the workspace
   * never came up, the file route waited on it forever, and only a full page
   * reload could try again. `retryBootstrap` re-runs the same request for the
   * same branch, which is what the file page's Retry is wired to.
   */
  it('retryBootstrap re-runs the request for the same branch and recovers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    apiMocks.getOrCreateWorkspace.mockRejectedValue(new WorkspaceApiError(500));

    const { result } = renderHook(() => useWorkspaceState());
    act(() => { result.current.setPersistenceBranch('alice/draft'); });
    await waitFor(() =>
      expect(result.current.bootstrapError)
        .toMatchObject({ branch: 'alice/draft', status: 500, message: 'HTTP 500' }),
    );
    expect(result.current.workspaceId).toBeNull();

    // The outage clears; the reader presses Retry.
    apiMocks.getOrCreateWorkspace.mockResolvedValue({
      ...WORKSPACE_FIXTURE,
      workspace: { ...WORKSPACE_FIXTURE.workspace, id: 'alice%2Fdraft' },
    });
    act(() => { result.current.retryBootstrap(); });

    await waitFor(() => expect(result.current.workspaceId).toBe('alice%2Fdraft'));
    expect(result.current.bootstrapError).toBeNull();
    // Retried for the branch that was asked for, not the default.
    expect(apiMocks.getOrCreateWorkspace).toHaveBeenLastCalledWith('alice/draft');
  });

  it('logs nothing without the flag', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    apiMocks.getOrCreateWorkspace.mockResolvedValue(WORKSPACE_FIXTURE);

    const { result } = renderHook(() => useWorkspaceState());
    await waitFor(() => expect(result.current.workspaceId).toBe('ws-1'));

    expect(traceCalls(info)).toHaveLength(0);
  });
});

/**
 * The browser-side preflight: a dropped SKILL.md is judged by THE shared
 * validator before any byte moves. A refusal names the rules, lands with the
 * skill-validation status the server's own gate would answer, and refuses the
 * WHOLE drop: the backend refuses such an upload whole, and a half-landed
 * drop is two operations for one gesture.
 */
describe('dispatchUpload: the skill preflight', () => {
  const PROTECTED_FIXTURE = {
    workspace: {
      id: 'target-company-state',
      name: 'Workspace',
      absolutePath: '/tmp/ws',
      createdAt: '2026-04-20T00:00:00.000Z',
      kbDirName: 'knowledge-base',
    },
    fileTree: { name: '.', relativePath: '.', type: 'directory' as const, children: [] },
  };

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <AuthContext.Provider
        value={{
          user: { id: 'u1', email: 'reader@example.com', name: 'Rae Reader' },
          token: 't',
          isLoading: false,
          login: async () => {},
          logout: () => {},
        }}
      >
        {children}
      </AuthContext.Provider>
    );
  }

  const VALID_SKILL = [
    '---',
    'name: newsletter',
    'description: Drafts the Friday newsletter for review.',
    'allowed-tools: slack_post_message',
    '---',
    '# Newsletter drafter',
  ].join('\n');
  const INVALID_SKILL = VALID_SKILL.replace('description: Drafts the Friday newsletter for review.\n', '');

  beforeEach(() => {
    apiMocks.getOrCreateWorkspace.mockReset().mockResolvedValue(PROTECTED_FIXTURE);
    apiMocks.listFiles.mockReset().mockResolvedValue(PROTECTED_FIXTURE.fileTree);
    apiMocks.uploadFile.mockReset().mockResolvedValue(undefined);
    accessApiMock.fetchFileAccess.mockReset().mockResolvedValue({
      canWrite: true,
      eligible: { roles: [], users: [] },
      owners: { roles: [], users: [] },
    });
    proposeMocks.ensureKnowledgeSuggestionWorkspace.mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function mountReady() {
    const { result } = renderHook(() => useWorkspaceState(), { wrapper });
    await waitFor(() => expect(result.current.workspaceId).toBe('target-company-state'));
    return result;
  }

  it('refuses an invalid SKILL.md before any byte moves, with the structured rules', async () => {
    const result = await mountReady();
    const skill = new File([INVALID_SKILL], 'SKILL.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload({ kind: 'files', files: [skill] }, 'knowledge-base/Skills/newsletter');
    });

    expect(apiMocks.uploadFile).not.toHaveBeenCalled();
    const err = errorIn(result.current);
    expect(err).toMatchObject({ filename: 'SKILL.md', status: 422 });
    // The prose stays a headline; the rules render once, per rule, from the
    // structured list under it.
    expect(err?.reason).toBe('The upload was blocked; nothing was uploaded.');
    // The structured diagnostics ride along for the banner's per-rule list.
    expect(err?.validation?.length ?? 0).toBeGreaterThan(0);
    expect(err?.validation?.some((d) => d.field === 'description')).toBe(true);
    expect(result.current.isUploading).toBe(false);
  });

  it('uploads a valid SKILL.md through unchanged', async () => {
    const result = await mountReady();
    const skill = new File([VALID_SKILL], 'SKILL.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload({ kind: 'files', files: [skill] }, 'knowledge-base/Skills/newsletter');
    });
    expect(apiMocks.uploadFile).toHaveBeenCalledWith(
      'target-company-state',
      'knowledge-base/Skills/newsletter/SKILL.md',
      skill,
      { defer: false },
    );
    expect(errorIn(result.current)).toBeNull();
  });

  it('refuses a whole drop when one SKILL.md in it fails, and the valid companion stays home too', async () => {
    const result = await mountReady();
    const companion = new File(['# notes'], 'notes.md', { type: 'text/markdown' });
    const skill = new File([INVALID_SKILL], 'SKILL.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'files', files: [companion, skill] },
        'knowledge-base/Skills/newsletter',
      );
    });
    expect(apiMocks.uploadFile).not.toHaveBeenCalled();
    expect(errorIn(result.current)?.status).toBe(422);
  });

  it('leaves files that are not governed SKILL.md files alone', async () => {
    const result = await mountReady();
    const notes = new File(['# no frontmatter at all'], 'NOTES.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload({ kind: 'files', files: [notes] }, 'knowledge-base/KnowledgeBase/Ops');
    });
    // No skill rules apply: the upload runs as it always did.
    expect(apiMocks.uploadFile).toHaveBeenCalledWith(
      'target-company-state',
      'knowledge-base/KnowledgeBase/Ops/NOTES.md',
      notes,
      { defer: false },
    );
    expect(errorIn(result.current)).toBeNull();
  });

  /** A minimal stand-in for the FileSystemFileEntry the walker consumes. */
  function fileEntry(name: string, file: File): FileSystemEntry {
    return {
      isFile: true,
      isDirectory: false,
      name,
      file: (cb: (f: File) => void) => cb(file),
    } as unknown as FileSystemEntry;
  }

  it('preflights a whole folder walk before any byte moves', async () => {
    const result = await mountReady();
    // The companion comes FIRST in the walk: under a lazy preflight it would
    // already be uploaded by the time the invalid SKILL.md is judged.
    const companion = new File(['# notes'], 'notes.md', { type: 'text/markdown' });
    const skill = new File([INVALID_SKILL], 'SKILL.md', { type: 'text/markdown' });
    await act(async () => {
      await result.current.dispatchUpload(
        { kind: 'items', entries: [fileEntry('notes.md', companion), fileEntry('SKILL.md', skill)] },
        'knowledge-base/Skills/newsletter',
      );
    });
    // The refusal holds the WHOLE drop home, folder walk included.
    expect(apiMocks.uploadFile).not.toHaveBeenCalled();
    expect(errorIn(result.current)?.status).toBe(422);
  });
});
