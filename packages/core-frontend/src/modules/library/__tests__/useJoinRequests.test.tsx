import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AccessRequestRow } from '../../access';
import { LibraryToastProvider } from '../state/toast';
import { useJoinRequests, type JoinRequestsApi } from '../hooks/useJoinRequests';

/**
 * Requests belong to the plugin they were fetched for. A page that moves
 * from one skill to the next without unmounting must show nothing of the
 * previous one while the next one's answer is on its way: a banner still
 * listing A's requests over B would answer A's request as if it were B's.
 */
const request = (id: string): AccessRequestRow => ({
  id,
  requesterName: 'Ali',
  requesterEmail: 'ali@example.com',
  level: 'read',
  createdAt: '2026-01-01T00:00:00.000Z',
});

const wrapper = ({ children }: { children: ReactNode }) => <LibraryToastProvider>{children}</LibraryToastProvider>;

describe('useJoinRequests', () => {
  it('shows only the requests of the plugin it is asked about, never a previous one\'s', async () => {
    let releaseB: (rows: AccessRequestRow[]) => void = () => {};
    const api: JoinRequestsApi = {
      list: vi.fn((name: string) =>
        name === 'A' ? Promise.resolve([request('a-1')]) : new Promise<AccessRequestRow[]>((resolve) => (releaseB = resolve)),
      ),
      answer: vi.fn().mockResolvedValue(undefined),
    };
    const { result, rerender } = renderHook(({ plugin }) => useJoinRequests(plugin, api), {
      wrapper,
      initialProps: { plugin: 'A' },
    });
    await waitFor(() => expect(result.current.requests.map((r) => r.id)).toEqual(['a-1']));

    rerender({ plugin: 'B' });
    // B's answer has not arrived: nothing, not A's rows.
    expect(result.current.requests).toEqual([]);

    releaseB([request('b-2')]);
    await waitFor(() => expect(result.current.requests.map((r) => r.id)).toEqual(['b-2']));
  });
});
