import { createElement, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type {
  BranchInfo,
  VersionControlEventPayload,
  WorkingTreeStatus,
} from '@bevel-software/platform-shared';
import { useGitState } from '../useGitState';
import { fetchBranches, fetchStatus } from '../../services/git.api';
import { EventBusContext, type EventBusContextValue } from '../../../version-control/state/event-bus.context';

/**
 * Nothing polls the branch list. The remote state (status + branch list, the
 * list carrying the server-side `git fetch`) is read again only on: mount, a
 * workspace change, the tab showing or the window focusing after 30 s, the
 * branch picker opening, and an event that moves the remote state: a commit
 * on this workspace, a merged change request, a recovered sync, or a resync.
 * Fake timers drive the clock.
 */

vi.mock('../../services/git.api', () => ({
  fetchStatus: vi.fn(),
  fetchBranches: vi.fn(),
  createBranch: vi.fn(),
  deleteBranch: vi.fn(),
  pull: vi.fn(),
  fetchForkBase: vi.fn(),
  fetchFileHistory: vi.fn(),
  fetchFileDiff: vi.fn(),
  fetchFileAtChange: vi.fn(),
  fetchFileComparison: vi.fn(),
}));

const mockFetchBranches = vi.mocked(fetchBranches);
const mockFetchStatus = vi.mocked(fetchStatus);

const BRANCH = 'alice/draft';
const WS = encodeURIComponent(BRANCH);
const branch = (name: string, isProtected = false): BranchInfo => ({
  name,
  isProtected,
  hasRemote: true,
});
const status: WorkingTreeStatus = { branch: BRANCH, hasUpstream: true, unmergedFromUpstream: false };

/** A bus that keeps its handlers, so a test can emit an event by kind. */
function makeBus() {
  const handlers = new Map<string, Set<(e: never) => void>>();
  const value: EventBusContextValue = {
    subscribe: (kind, handler) => {
      const set = handlers.get(kind) ?? new Set();
      set.add(handler as (e: never) => void);
      handlers.set(kind, set);
      return () => set.delete(handler as (e: never) => void);
    },
    setFocus: () => {},
    watchWorkspace: () => () => {},
  };
  const emit = (event: VersionControlEventPayload) => {
    for (const h of handlers.get(event.kind) ?? []) h(event as never);
  };
  return { value, emit };
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}
const settle = () => act(async () => {});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useGitState: no branch poll, refresh on triggers', () => {
  let bus: ReturnType<typeof makeBus>;

  async function mount() {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(EventBusContext.Provider, { value: bus.value }, children);
    const hook = renderHook(() => useGitState(WS), { wrapper });
    await settle();
    return hook;
  }
  const requests = () => ({ branches: mockFetchBranches.mock.calls.length, status: mockFetchStatus.mock.calls.length });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.clearAllMocks();
    setVisibility('visible');
    bus = makeBus();
    mockFetchStatus.mockResolvedValue(status);
    mockFetchBranches.mockResolvedValue([branch(BRANCH), branch('main', true), branch('bob/other')]);
  });
  afterEach(() => {
    vi.useRealTimers();
    setVisibility('visible');
  });

  it('mount reads the remote state once', async () => {
    await mount();
    expect(requests()).toEqual({ branches: 1, status: 2 });
  });

  it('10 idle visible minutes send no request', async () => {
    await mount();
    await advance(10 * 60_000);
    expect(requests()).toEqual({ branches: 1, status: 2 });
  });

  it('focus after more than 30 s refreshes once', async () => {
    await mount();
    await advance(31_000);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('focus within 30 s refreshes nothing', async () => {
    await mount();
    await advance(29_000);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 1, status: 2 });
  });

  it('focus after exactly 30 s refreshes once', async () => {
    await mount();
    await advance(30_000);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('the tab becoming visible after more than 30 s refreshes once; a hidden tab sends nothing', async () => {
    await mount();
    setVisibility('hidden');
    await advance(5 * 60_000);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 1, status: 2 });

    setVisibility('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('a focus and a visibility change that arrive together make one refresh', async () => {
    await mount();
    await advance(31_000);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('opening the picker (refreshRemote) refreshes once with a forced fetch, with no 30 s floor', async () => {
    const { result } = await mount();
    await act(async () => { await result.current.refreshRemote({ fresh: true }); });
    expect(requests()).toEqual({ branches: 2, status: 4 });
    expect(mockFetchBranches).toHaveBeenLastCalledWith(WS, { fresh: true });
  });

  it('a commit on the current workspace refreshes once', async () => {
    await mount();
    await advance(10_000);
    // Events carry the decoded workspace spelling; the hook compares canonical forms.
    act(() => bus.emit({ kind: 'file-changed', workspaceId: BRANCH, branch: BRANCH, path: 'README.md', newSha: 'abc123', byUserId: 'u1', byUserName: 'U1' }));
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('a disk-only write (newSha null) refreshes nothing', async () => {
    await mount();
    await advance(10_000);
    act(() => bus.emit({ kind: 'file-changed', workspaceId: BRANCH, branch: BRANCH, path: 'README.md', newSha: null, byUserId: 'u1', byUserName: 'U1' }));
    await advance(60_000);
    expect(requests()).toEqual({ branches: 1, status: 2 });
  });

  it('a commit on another workspace refreshes nothing, now or later', async () => {
    await mount();
    await advance(10_000);
    act(() => bus.emit({ kind: 'file-changed', workspaceId: 'bob/other', branch: 'bob/other', path: 'README.md', newSha: 'abc123', byUserId: 'u2', byUserName: 'U2' }));
    await advance(60_000);
    expect(requests()).toEqual({ branches: 1, status: 2 });
  });

  it('a merged change request refreshes once', async () => {
    await mount();
    await advance(10_000);
    act(() => bus.emit({ kind: 'change-request-merged', number: 7 }));
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('a resync refreshes once', async () => {
    await mount();
    await advance(10_000);
    act(() => bus.emit({ kind: 'resync', reason: 'buffer truncated' }));
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('a recovered sync on the current workspace refreshes once', async () => {
    await mount();
    await advance(10_000);
    act(() => bus.emit({ kind: 'git-sync-recovered', workspaceId: BRANCH, branch: BRANCH }));
    await advance(0);
    await settle();
    expect(requests()).toEqual({ branches: 2, status: 4 });
  });

  it('a burst of events inside the 5 s floor makes one trailing refresh, not one per event', async () => {
    await mount();
    await advance(10_000);
    for (let i = 0; i < 5; i += 1) {
      act(() => bus.emit({ kind: 'file-changed', workspaceId: BRANCH, branch: BRANCH, path: 'README.md', newSha: `sha-${i}`, byUserId: 'u1', byUserName: 'U1' }));
      await advance(500);
    }
    // The first event refreshed at once; the other four wait for the floor.
    expect(requests().branches).toBe(2);
    await advance(5_000);
    expect(requests().branches).toBe(3);
    await advance(60_000);
    expect(requests().branches).toBe(3);
  });

  it('an event for the current branch while the tab is hidden sends nothing until the tab shows', async () => {
    await mount();
    setVisibility('hidden');
    act(() => bus.emit({ kind: 'file-changed', workspaceId: BRANCH, branch: BRANCH, path: 'README.md', newSha: 'abc123', byUserId: 'u1', byUserName: 'U1' }));
    await advance(60_000);
    expect(requests().branches).toBe(1);

    setVisibility('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(0);
    await settle();
    // Inside the 30 s floor, but the event marked the state old.
    expect(requests().branches).toBe(2);
  });

  it('an unmounted tab sends nothing and keeps no timer', async () => {
    const { unmount } = await mount();
    await advance(10_000);
    act(() => bus.emit({ kind: 'file-changed', workspaceId: BRANCH, branch: BRANCH, path: 'README.md', newSha: 'abc123', byUserId: 'u1', byUserName: 'U1' }));
    await advance(100);
    act(() => bus.emit({ kind: 'file-changed', workspaceId: BRANCH, branch: BRANCH, path: 'README.md', newSha: 'abc456', byUserId: 'u1', byUserName: 'U1' }));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(requests().branches).toBe(2);
  });

  it('a failed status retries every 30 s while visible, and stops once it answers', async () => {
    mockFetchStatus.mockRejectedValue(new Error('down'));
    const { result } = await mount();
    expect(result.current.availability).toBe('error');
    expect(requests().status).toBe(2);

    await advance(29_000);
    expect(requests().status).toBe(2);
    await advance(2_000);
    expect(requests().status).toBe(4);
    await advance(30_000);
    expect(requests().status).toBe(6);

    mockFetchStatus.mockResolvedValue(status);
    await advance(30_000);
    expect(result.current.availability).toBe('ready');
    const after = requests();
    await advance(10 * 60_000);
    expect(requests()).toEqual(after);
  });

  it('a failed status in a hidden tab does not retry until the tab shows', async () => {
    mockFetchStatus.mockRejectedValue(new Error('down'));
    await mount();
    setVisibility('hidden');
    await advance(5 * 60_000);
    expect(requests().status).toBe(2);

    setVisibility('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(0);
    await settle();
    expect(requests().status).toBe(4);
  });

  it('counts the branch-list requests of one visible tab in one hour: 1 (was 120)', async () => {
    await mount();
    await advance(60 * 60_000);
    expect(mockFetchBranches).toHaveBeenCalledTimes(1);
  });
});
