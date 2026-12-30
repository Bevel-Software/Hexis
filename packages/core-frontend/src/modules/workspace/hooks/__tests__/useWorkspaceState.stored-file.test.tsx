import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ConfirmProvider } from '../../../../shared/components';
import { standInEventStream, type EventStream } from '../../../../__tests__/event-stream';

const apiMock = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  authFetch: apiMock.authFetch,
}));

import { useWorkspaceState } from '../useWorkspaceState';
import { EventBusProvider } from '../../../version-control';

const TREE = { name: '.', relativePath: '.', type: 'directory', children: [] };
const PSD = 'kb/master.psd';

/** A file the object storage keeps opens with no text of it, through the server's own answers. */
describe('useWorkspaceState: an open file the object storage keeps', () => {
  let stream: EventStream;
  /** What the server answers a read of the file with. */
  let answer: () => Response;
  const stored = (state: string) => () =>
    Response.json({ content: null, stored: { url: 'https://bucket.test/k?sig=s', bytes: 60 * 1024 * 1024, state, text: false } });

  beforeEach(() => {
    stream = standInEventStream();
    answer = stored('key-1@');
    apiMock.authFetch.mockImplementation(async (url: string) => {
      if (url.includes('/file?path=')) return answer();
      if (url.endsWith('/files')) return Response.json(TREE);
      if (url.startsWith('/api/workspace')) return Response.json({ workspace: { id: 'ws-1', kbDirName: 'kb' }, fileTree: TREE });
      return Response.json({});
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function open() {
    const { result } = renderHook(() => useWorkspaceState(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <EventBusProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </EventBusProvider>
      ),
    });
    await waitFor(() => expect(result.current.workspaceId).toBe('ws-1'));
    await act(async () => { await result.current.addTab(PSD); });
    return result;
  }

  const replaced = () =>
    act(() => {
      stream.emit({ kind: 'file-changed', workspaceId: 'ws-1', branch: 'main', path: PSD, newSha: 'abc', byUserId: 'u-sam', byUserName: 'Sam' });
    });

  it('opens a tab that says why it holds no text', async () => {
    const result = await open();
    expect(result.current.activeTab).toMatchObject({ path: PSD, content: '', isDirty: false, notShown: { reason: 'not-text', state: 'key-1@' } });
  });

  it('learns of other bytes at the path, and of text put in its place', async () => {
    const result = await open();
    answer = stored('key-2@');
    replaced();
    await waitFor(() => expect(result.current.activeTab?.notShown?.state).toBe('key-2@'));

    answer = () => Response.json({ content: 'a note now' });
    replaced();
    await waitFor(() => expect(result.current.activeTab?.content).toBe('a note now'));
    expect(result.current.activeTab?.notShown).toBeUndefined();
  });
});
