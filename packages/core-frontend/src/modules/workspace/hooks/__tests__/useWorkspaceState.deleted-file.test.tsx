import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, act, waitFor, screen, within, fireEvent } from '@testing-library/react';
import { useEffect, useRef, type ReactNode } from 'react';
import type { VersionControlEvent, VersionControlEventPayload } from '@bevel-software/platform-shared';
import { ConfirmProvider } from '../../../../shared/components';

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

import { useWorkspaceState } from '../useWorkspaceState';
import { EventBusContext, type EventBusContextValue } from '../../../version-control/state/event-bus.context';

const WorkspaceApiError = apiMocks.WorkspaceApiError;
const TREE = { name: '.', relativePath: '.', type: 'directory' as const, children: [] };

/**
 * An open file that is deleted: by this page (the tree's Delete), or by
 * someone else (a teammate, an agent, a pull from the repository host).
 *
 * This page's own delete closes the tabs it takes and says which tab is left
 * active, so the caller can move the address there. Someone else's delete
 * keeps the tab, marked, so the file page can say so. Either way the editor's
 * save on the way out never writes the file back.
 */
describe('useWorkspaceState: an open file that is deleted', () => {
  /** Files that are gone: a read answers 404. */
  let gone: Set<string>;

  beforeEach(() => {
    gone = new Set();
    apiMocks.getOrCreateWorkspace.mockResolvedValue({ workspace: { id: 'ws-1', kbDirName: 'kb' }, fileTree: TREE });
    apiMocks.listFiles.mockResolvedValue(TREE);
    apiMocks.readFile.mockImplementation(async (_ws: string, path: string) => {
      if (gone.has(path)) throw new WorkspaceApiError(404);
      return `content:${path}`;
    });
    apiMocks.writeFile.mockResolvedValue(undefined);
    apiMocks.deleteFile.mockImplementation(async (_ws: string, path: string) => {
      gone.add(path);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
  });

  function fakeBus() {
    const handlers = new Map<string, Set<(e: VersionControlEvent) => void>>();
    const value: EventBusContextValue = {
      subscribe: (kind, handler) => {
        const set = handlers.get(kind) ?? new Set();
        set.add(handler as (e: VersionControlEvent) => void);
        handlers.set(kind, set);
        return () => set.delete(handler as (e: VersionControlEvent) => void);
      },
      setFocus: () => {},
      watchWorkspace: () => () => {},
    };
    const emit = (event: VersionControlEventPayload) => {
      for (const h of handlers.get(event.kind) ?? []) {
        h({ id: 1, ts: new Date().toISOString(), ...event } as VersionControlEvent);
      }
    };
    return { value, emit };
  }

  async function mount(...paths: string[]) {
    const bus = fakeBus();
    const { result } = renderHook(() => useWorkspaceState(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <EventBusContext.Provider value={bus.value}>
          <ConfirmProvider>{children}</ConfirmProvider>
        </EventBusContext.Provider>
      ),
    });
    await waitFor(() => expect(result.current.workspaceId).toBe('ws-1'));
    for (const path of paths) {
      await act(async () => { await result.current.addTab(path); });
    }
    return { result, bus };
  }

  /** Someone else deletes `path`: the server's event, then any read 404s. */
  function deletedElsewhere(
    bus: ReturnType<typeof fakeBus>,
    path: string,
    by: { id: string; name: string } = { id: 'u-sam', name: 'Sam Rivera' },
  ) {
    gone.add(path);
    act(() => {
      bus.emit({
        kind: 'file-changed',
        workspaceId: 'ws-1',
        branch: 'main',
        path,
        newSha: 'abc',
        byUserId: by.id,
        byUserName: by.name,
      });
    });
  }

  async function answer(button: string) {
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: button }));
  }

  describe("this page's own delete", () => {
    it('deleting the only open file leaves no tab active, and says so', async () => {
      const { result } = await mount('Solo.md');
      let done: unknown;
      await act(async () => { done = await result.current.deleteEntry('Solo.md'); });
      expect(done).toEqual({ activePath: null, closedActive: true });
      expect(result.current.openTabs).toEqual([]);
      expect(result.current.activeTab).toBeNull();
    });

    it('deleting the active file with others open says which tab is left active', async () => {
      const { result } = await mount('Keep.md', 'Other.md', 'Gone.md');
      expect(result.current.activeTab?.path).toBe('Gone.md');
      let done: unknown;
      await act(async () => { done = await result.current.deleteEntry('Gone.md'); });
      expect(done).toEqual({ activePath: 'Other.md', closedActive: true });
      expect(result.current.activeTab?.path).toBe('Other.md');
      expect(result.current.openTabs.map((t) => t.path)).toEqual(['Keep.md', 'Other.md']);
    });

    it('deleting a folder that holds the active file says which tab is left active', async () => {
      const { result } = await mount('Keep.md', 'Dir/Inner/Gone.md');
      let done: unknown;
      await act(async () => { done = await result.current.deleteEntry('Dir'); });
      expect(done).toEqual({ activePath: 'Keep.md', closedActive: true });
      expect(result.current.activeTab?.path).toBe('Keep.md');
    });

    it('deleting a file that is not active closes its tab and keeps the active one', async () => {
      const { result } = await mount('Gone.md', 'Keep.md');
      let done: unknown;
      await act(async () => { done = await result.current.deleteEntry('Gone.md'); });
      expect(done).toEqual({ activePath: 'Keep.md', closedActive: false });
      expect(result.current.openTabs.map((t) => t.path)).toEqual(['Keep.md']);
    });

    it('decides by the tabs when the delete lands: a file opened under the folder meanwhile is closed and left', async () => {
      const { result } = await mount('Keep.md', 'Dir/A.md');
      let finish!: () => void;
      apiMocks.deleteFile.mockImplementationOnce(
        () => new Promise<void>((resolve) => {
          finish = () => { gone.add('Dir/A.md'); gone.add('Dir/B.md'); resolve(); };
        }),
      );
      let deleting!: Promise<unknown>;
      act(() => { deleting = result.current.deleteEntry('Dir'); });
      // While the server works, the person opens another file of the folder.
      await act(async () => { await result.current.addTab('Dir/B.md'); });
      expect(result.current.activeTab?.path).toBe('Dir/B.md');
      let done: unknown;
      await act(async () => { finish(); done = await deleting; });
      expect(done).toEqual({ activePath: 'Keep.md', closedActive: true });
      expect(result.current.activeTab?.path).toBe('Keep.md');
      expect(result.current.openTabs.map((t) => t.path)).toEqual(['Keep.md']);
    });

    it('a delete called off over unsaved edits resolves false and keeps the tab', async () => {
      const { result } = await mount('Gone.md');
      await act(async () => { result.current.setHasUnsavedFileChanges!(true); });
      let deleting!: Promise<unknown>;
      act(() => { deleting = result.current.deleteEntry('Gone.md'); });
      await answer('Cancel');
      await act(async () => { expect(await deleting).toBe(false); });
      expect(apiMocks.deleteFile).not.toHaveBeenCalled();
      expect(result.current.activeTab?.path).toBe('Gone.md');
    });

    it('a delete the server refuses rejects and keeps the tab', async () => {
      const { result } = await mount('Gone.md');
      apiMocks.deleteFile.mockRejectedValueOnce(new WorkspaceApiError(403, 'Not yours to delete'));
      await act(async () => {
        await expect(result.current.deleteEntry('Gone.md')).rejects.toThrow('Not yours to delete');
      });
      expect(result.current.activeTab?.path).toBe('Gone.md');
    });

    it("does not write the deleted file back when its editor saves on the way out", async () => {
      // The editor as the file page mounts it: one per open file, and on its
      // way out it saves its buffer (what `useFileLock` does on unmount).
      function Editor({ path, content, save }: {
        path: string;
        content: string | null;
        save: (path: string, content: string) => Promise<void>;
      }) {
        const buffer = useRef(content);
        useEffect(() => { buffer.current = content; }, [content]);
        useEffect(() => () => { save(path, buffer.current ?? '').catch(() => {}); }, [path, save]);
        return null;
      }
      let ws!: ReturnType<typeof useWorkspaceState>;
      function Page() {
        ws = useWorkspaceState();
        return ws.openFilePath
          ? <Editor key={ws.openFilePath} path={ws.openFilePath} content={ws.openFileContent} save={ws.saveFile} />
          : null;
      }
      render(
        <EventBusContext.Provider value={fakeBus().value}>
          <ConfirmProvider><Page /></ConfirmProvider>
        </EventBusContext.Provider>,
      );
      await waitFor(() => expect(ws.workspaceId).toBe('ws-1'));
      await act(async () => { await ws.addTab('Keep.md'); });
      await act(async () => { await ws.addTab('Gone.md'); });
      await act(async () => {
        ws.setActiveTabContent('edited, not saved');
        ws.setHasUnsavedFileChanges!(true);
      });
      let deleting!: Promise<unknown>;
      act(() => { deleting = ws.deleteEntry('Gone.md'); });
      await answer('Close anyway');
      await act(async () => { await deleting; });
      expect(ws.activeTab?.path).toBe('Keep.md');
      expect(apiMocks.writeFile).not.toHaveBeenCalledWith('ws-1', 'Gone.md', expect.anything());
    });

    it('does not mark the file it is deleting itself when the change event arrives first', async () => {
      const { result, bus } = await mount('Keep.md', 'Gone.md');
      let finish!: () => void;
      apiMocks.deleteFile.mockImplementationOnce(
        (_ws: string, path: string) => new Promise<void>((resolve) => {
          finish = () => { gone.add(path); resolve(); };
        }),
      );
      let deleting!: Promise<unknown>;
      act(() => { deleting = result.current.deleteEntry('Gone.md'); });
      // The server's per-file event lands while the request is still out.
      deletedElsewhere(bus, 'Gone.md', { id: 'u-me', name: 'Me' });
      await act(async () => { await Promise.resolve(); });
      expect(result.current.openTabs.find((t) => t.path === 'Gone.md')?.deletedBy).toBeUndefined();
      await act(async () => { finish(); await deleting; });
      expect(result.current.openTabs.map((t) => t.path)).toEqual(['Keep.md']);
    });
  });

  describe("someone else's delete", () => {
    it('keeps the file open, marked with who deleted it, and the address target stays active', async () => {
      const { result, bus } = await mount('Keep.md', 'Shared.md');
      deletedElsewhere(bus, 'Shared.md');
      await waitFor(() => {
        expect(result.current.activeTab?.deletedBy).toEqual({ name: 'Sam Rivera', at: expect.any(Number) });
      });
      expect(result.current.activeTab?.path).toBe('Shared.md');
      expect(result.current.openTabs.map((t) => t.path)).toEqual(['Keep.md', 'Shared.md']);
    });

    it('names nobody for a pull from the repository host', async () => {
      const { result, bus } = await mount('Shared.md');
      deletedElsewhere(bus, 'Shared.md', { id: 'system', name: 'Git sync' });
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeDefined());
      expect(result.current.activeTab?.deletedBy?.name).toBeNull();
    });

    it('keeps the unsaved edits of a file deleted under them', async () => {
      const { result, bus } = await mount('Draft.md');
      await act(async () => {
        result.current.setActiveTabContent('my unsaved paragraph');
        result.current.setHasUnsavedFileChanges!(true);
      });
      deletedElsewhere(bus, 'Draft.md');
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeDefined());
      // The editor goes when the notice comes, and clears the flag on its way
      // out, as the file viewer does when it unmounts.
      await act(async () => { result.current.setHasUnsavedFileChanges!(false); });
      expect(result.current.activeTab?.content).toBe('my unsaved paragraph');
      expect(result.current.activeTab?.isDirty).toBe(true);
    });

    it('marks a tab that is not active without moving the active one', async () => {
      const { result, bus } = await mount('Shared.md', 'Keep.md');
      deletedElsewhere(bus, 'Shared.md');
      await waitFor(() => {
        expect(result.current.openTabs.find((t) => t.path === 'Shared.md')?.deletedBy).toBeDefined();
      });
      expect(result.current.activeTab?.path).toBe('Keep.md');
    });

    it('refuses to write a file someone else deleted back', async () => {
      const { result, bus } = await mount('Shared.md');
      deletedElsewhere(bus, 'Shared.md');
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeDefined());
      await act(async () => {
        await expect(result.current.saveFile('Shared.md', 'stale buffer')).rejects.toThrow(/was deleted/);
      });
      expect(apiMocks.writeFile).not.toHaveBeenCalled();
    });

    it('takes the mark away when the file is put back', async () => {
      const { result, bus } = await mount('Shared.md');
      deletedElsewhere(bus, 'Shared.md');
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeDefined());
      gone.delete('Shared.md');
      act(() => {
        bus.emit({
          kind: 'file-changed', workspaceId: 'ws-1', branch: 'main', path: 'Shared.md',
          newSha: 'def', byUserId: 'u-sam', byUserName: 'Sam Rivera',
        });
      });
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeUndefined());
    });

    it('marks a file whose agent preview is under review, keeping the preview', async () => {
      const { result, bus } = await mount('Shared.md');
      await act(async () => { result.current.setPendingContent('the agent draft'); });
      deletedElsewhere(bus, 'Shared.md');
      await waitFor(() => expect(result.current.activeTab?.deletedBy?.name).toBe('Sam Rivera'));
      expect(result.current.activeTab?.pendingFileContent).toBe('the agent draft');
    });

    it('takes the mark away from a file under review that is put back, keeping the preview and its baseline', async () => {
      const { result, bus } = await mount('Shared.md');
      await act(async () => { result.current.setPendingContent('the agent draft'); });
      deletedElsewhere(bus, 'Shared.md');
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeDefined());
      gone.delete('Shared.md');
      apiMocks.readFile.mockResolvedValueOnce('put back with other text');
      act(() => {
        bus.emit({
          kind: 'file-changed', workspaceId: 'ws-1', branch: 'main', path: 'Shared.md',
          newSha: 'def', byUserId: 'u-sam', byUserName: 'Sam Rivera',
        });
      });
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeUndefined());
      expect(result.current.activeTab?.pendingFileContent).toBe('the agent draft');
      expect(result.current.activeTab?.content).toBe('content:Shared.md');
    });

    it('closes a file under review whose read access was taken away, preview and all, as it does any tab', async () => {
      const { result, bus } = await mount('Keep.md', 'Shared.md');
      await act(async () => { result.current.setPendingContent('the agent draft'); });
      apiMocks.readFile.mockRejectedValueOnce(new WorkspaceApiError(403));
      act(() => {
        bus.emit({
          kind: 'file-changed', workspaceId: 'ws-1', branch: 'main', path: 'Shared.md',
          newSha: 'def', byUserId: 'u-sam', byUserName: 'Sam Rivera',
        });
      });
      await waitFor(() => expect(result.current.openTabs.map((t) => t.path)).toEqual(['Keep.md']));
    });

    it('marks the active file when the re-read after a tree change answers 404, instead of closing it', async () => {
      const { result } = await mount('Keep.md', 'Shared.md');
      gone.add('Shared.md');
      await act(async () => { result.current.bumpFsRevision(); });
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toEqual({ name: null, at: expect.any(Number) }));
      expect(result.current.activeTab?.path).toBe('Shared.md');
    });

    it('marks a tab switched to whose re-read answers 404, instead of closing it', async () => {
      const { result } = await mount('Shared.md', 'Keep.md');
      // A change elsewhere invalidates the inactive tab's bytes…
      await act(async () => { result.current.bumpFsRevision(); });
      await waitFor(() => {
        expect(result.current.openTabs.find((t) => t.path === 'Shared.md')?.content).toBeNull();
      });
      // …and it was deleted with no event for it (a large pull announces the tree only).
      gone.add('Shared.md');
      await act(async () => {
        result.current.activateTab(result.current.openTabs.find((t) => t.path === 'Shared.md')!);
      });
      await waitFor(() => expect(result.current.activeTab?.deletedBy).toBeDefined());
      expect(result.current.activeTab?.path).toBe('Shared.md');
    });
  });
});
