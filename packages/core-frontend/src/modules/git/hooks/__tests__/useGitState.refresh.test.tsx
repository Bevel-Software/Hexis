import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { BranchInfo, WorkingTreeStatus } from '@bevel-software/platform-shared';
import { useGitState } from '../useGitState';
import { fetchBranches, fetchStatus } from '../../services/git.api';

/**
 * One refresh of the git state asks for the branch status ONCE. The status
 * is read up front, beside the branch listing (which carries the slow
 * server-side fetch); it is read again only when that listing moved the
 * current branch, so `unmergedFromUpstream` still follows a teammate's push.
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
  ahead: 0,
  behind: 0,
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

describe('useGitState: one status request per refresh', () => {
  let now = { t: 1_000_000 };
  beforeEach(() => {
    vi.clearAllMocks();
    now = { t: 1_000_000 };
    vi.spyOn(Date, 'now').mockImplementation(() => now.t);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a refresh whose listing leaves the current branch alone asks for status once', async () => {
    mockFetchStatus.mockResolvedValue(status(false));
    mockFetchBranches.mockResolvedValue([branch(), branch({ name: 'main', isProtected: true })]);
    const { result } = renderHook(() => useGitState(WS));
    await waitFor(() => expect(result.current.branches).toHaveLength(2));
    await waitFor(() => expect(result.current.availability).toBe('ready'));

    expect(mockFetchBranches).toHaveBeenCalledTimes(1);
    expect(mockFetchStatus).toHaveBeenCalledTimes(1);

    // The next refresh: the same listing, again one status request.
    await nextRefresh(now);
    await waitFor(() => expect(mockFetchBranches).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(mockFetchStatus).toHaveBeenCalledTimes(2);
  });

  it('a listing that shows the current branch behind its upstream refreshes the status', async () => {
    // The status read up front predates the fetch; the listing after it
    // shows the teammate's commit.
    mockFetchStatus.mockResolvedValueOnce(status(false)).mockResolvedValue(status(true));
    mockFetchBranches.mockResolvedValue([branch({ behind: 1 })]);
    const { result } = renderHook(() => useGitState(WS));

    await waitFor(() => expect(result.current.status?.unmergedFromUpstream).toBe(true));
    expect(mockFetchStatus).toHaveBeenCalledTimes(2);
  });

  it('a later listing that changed the current branch refreshes the status too', async () => {
    mockFetchStatus.mockResolvedValue(status(false));
    mockFetchBranches.mockResolvedValue([branch()]);
    const { result } = renderHook(() => useGitState(WS));
    await waitFor(() => expect(result.current.availability).toBe('ready'));
    expect(mockFetchStatus).toHaveBeenCalledTimes(1);

    // Pushed from elsewhere: ahead moved, and the next status says so.
    mockFetchBranches.mockResolvedValue([branch({ ahead: 2 })]);
    await nextRefresh(now);
    await waitFor(() => expect(mockFetchStatus).toHaveBeenCalledTimes(3));
    expect(mockFetchBranches).toHaveBeenCalledTimes(2);
  });
});
