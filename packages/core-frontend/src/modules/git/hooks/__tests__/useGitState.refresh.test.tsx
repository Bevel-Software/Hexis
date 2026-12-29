import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { BranchInfo, WorkingTreeStatus } from '@bevel-software/platform-shared';
import { useGitState } from '../useGitState';
import { fetchBranches, fetchStatus } from '../../services/git.api';

/**
 * What one refresh costs: the status is read ONCE up front (it is the only
 * thing the branch switcher's mid-switch label waits on), then the branch
 * listing runs with its slow server-side `git fetch`, and the status is read
 * a second time after it so `unmergedFromUpstream` reflects the
 * freshly-fetched refs. Two status reads and one listing per cycle, and no
 * more, however many triggers asked.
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
const branch = (over: Partial<BranchInfo> = {}): BranchInfo => ({
  name: BRANCH,
  isProtected: false,
  hasRemote: true,
  ...over,
});
const status = (unmergedFromUpstream: boolean): WorkingTreeStatus => ({
  branch: BRANCH,
  hasUpstream: true,
  unmergedFromUpstream,
});

/**
 * The next refresh, asked as a focus after the 30 s floor. Nothing polls, so a
 * second refresh needs a trigger; the clock is moved, not waited for.
 */
async function nextRefresh(now: { t: number }) {
  now.t += 31_000;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
}

describe('useGitState: what one refresh costs', () => {
  let now = { t: 1_000_000 };
  beforeEach(() => {
    vi.clearAllMocks();
    now = { t: 1_000_000 };
    vi.spyOn(Date, 'now').mockImplementation(() => now.t);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a refresh reads the status up front and again after the listing, once each', async () => {
    mockFetchStatus.mockResolvedValue(status(false));
    mockFetchBranches.mockResolvedValue([branch(), branch({ name: 'main', isProtected: true })]);
    const { result } = renderHook(() => useGitState(WS));
    await waitFor(() => expect(result.current.branches).toHaveLength(2));
    await waitFor(() => expect(result.current.availability).toBe('ready'));

    expect(mockFetchBranches).toHaveBeenCalledTimes(1);
    expect(mockFetchStatus).toHaveBeenCalledTimes(2);

    // The next refresh, same shape: two status reads, one listing.
    await nextRefresh(now);
    await waitFor(() => expect(mockFetchBranches).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(mockFetchStatus).toHaveBeenCalledTimes(4);
  });

  it('the status read after the listing carries what the fetch brought', async () => {
    // The status read up front predates the fetch; the one after it shows
    // the teammate's commit.
    mockFetchStatus.mockResolvedValueOnce(status(false)).mockResolvedValue(status(true));
    mockFetchBranches.mockResolvedValue([branch()]);
    const { result } = renderHook(() => useGitState(WS));

    await waitFor(() => expect(result.current.status?.unmergedFromUpstream).toBe(true));
    expect(mockFetchStatus).toHaveBeenCalledTimes(2);
  });

  it('a coalesced refreshRemote resolves only after its follow-up lands', async () => {
    // The mount's listing is held back; a later listing carries a teammate's
    // branch. The second call must not resolve before that listing is in.
    let releaseFirst!: (bs: BranchInfo[]) => void;
    mockFetchBranches.mockImplementationOnce(
      () => new Promise<BranchInfo[]>((res) => { releaseFirst = res; }),
    );
    mockFetchBranches.mockResolvedValue([branch(), branch({ name: 'bob/other' })]);
    mockFetchStatus.mockResolvedValue(status(false));
    const { result } = renderHook(() => useGitState(WS));

    let coalesced!: Promise<void>;
    let callsAtResolve = 0;
    await act(async () => {
      coalesced = result.current.refreshRemote();
      queueMicrotask(() => releaseFirst([branch()]));
      await coalesced;
      callsAtResolve = mockFetchBranches.mock.calls.length;
    });
    // At resolution the queued follow-up has run: two listings, and the
    // teammate's branch is in the state the caller reads after it settles.
    expect(callsAtResolve).toBe(2);
    await act(async () => {});
    expect(result.current.branches.map((b) => b.name)).toContain('bob/other');
  });

  it('a focus and a visibility change that arrive together still cost one refresh', async () => {
    mockFetchStatus.mockResolvedValue(status(false));
    mockFetchBranches.mockResolvedValue([branch()]);
    const { result } = renderHook(() => useGitState(WS));
    await waitFor(() => expect(result.current.availability).toBe('ready'));
    expect(mockFetchBranches).toHaveBeenCalledTimes(1);

    now.t += 31_000;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(mockFetchBranches).toHaveBeenCalledTimes(2));
    await act(async () => {});
    // One refresh for both triggers: 2 listings, 4 status reads, not a pair
    // per trigger.
    expect(mockFetchStatus).toHaveBeenCalledTimes(4);
  });
});
