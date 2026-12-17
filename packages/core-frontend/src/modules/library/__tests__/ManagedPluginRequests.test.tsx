import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { JoinRequest } from '../services/plugins.api';

/**
 * The landing page's banners, one per managed plugin, share ONE listing of
 * every managed plugin's join requests. A manager of 40 plugins used to send
 * 40 listings per page load.
 */
const pluginsMock = vi.hoisted(() => ({
  listJoinRequests: vi.fn(),
  listManagedJoinRequests: vi.fn(),
  reconcileJoinRequest: vi.fn(),
}));
vi.mock('../services/plugins.api', () => pluginsMock);

const libraryMock = vi.hoisted(() => ({
  pluginSummaries: [] as { name: string; canWrite: boolean; folders: string[] }[],
}));
vi.mock('../state/library-data', () => ({
  useLibrary: () => ({
    pluginSummaries: libraryMock.pluginSummaries,
    reload: vi.fn(),
    reloadPlugins: vi.fn(),
  }),
}));
vi.mock('../../workspace', () => ({
  useWorkspace: () => ({ kbDirName: 'knowledge-base' }),
}));
vi.mock('../../access/components/ManageAccessDialog', () => ({
  ManageAccessDialog: ({ onClose }: { onClose(): void }) => (
    <button type="button" onClick={onClose}>
      Close dialog
    </button>
  ),
}));
vi.mock('../../access/api', () => ({ grantAccess: vi.fn() }));
vi.mock('../../pr/services/pr-cancel.api', () => ({ cancelPullRequest: vi.fn() }));

import { LibraryToastProvider } from '../state/toast';
import { ManagedPluginRequests } from '../components/ManagedPluginRequests';

const request = (requester: string, number: number): JoinRequest => ({
  number,
  branch: `join-${number}`,
  requesterName: requester,
  createdAt: '2026-01-01T00:00:00.000Z',
  proposals: [
    {
      verb: 'read',
      id: `user:${requester}`,
      principal: { kind: 'user', email: `${requester}@bevel.software`, displayName: requester },
      label: requester,
    },
  ],
});

const PLUGINS = Array.from({ length: 40 }, (_, i) => `P${String(i).padStart(2, '0')}`);

function renderPage() {
  render(
    <LibraryToastProvider>
      <ManagedPluginRequests />
    </LibraryToastProvider>,
  );
}

describe('ManagedPluginRequests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    libraryMock.pluginSummaries = [
      ...PLUGINS.map((name) => ({ name, canWrite: true, folders: [`Plugins/${name}`] })),
      { name: 'Unmanaged', canWrite: false, folders: ['Plugins/Unmanaged'] },
    ];
    pluginsMock.listManagedJoinRequests.mockResolvedValue({
      ...Object.fromEntries(PLUGINS.map((name) => [name, []])),
      P03: [request('Ali', 3)],
      P17: [request('Juan', 17)],
    });
    pluginsMock.listJoinRequests.mockResolvedValue([]);
  });

  it('40 managed plugins send one listing, and each banner shows its own rows', async () => {
    renderPage();
    expect(await screen.findByText(/Ali asked for access to P03/)).toBeInTheDocument();
    expect(await screen.findByText(/Juan asked for access to P17/)).toBeInTheDocument();
    expect(pluginsMock.listManagedJoinRequests).toHaveBeenCalledTimes(1);
    expect(pluginsMock.listJoinRequests).not.toHaveBeenCalled();
    expect(screen.queryByText(/asked for access to Unmanaged/)).toBeNull();
  });

  it('an access edit refetches with one listing again', async () => {
    renderPage();
    await screen.findByText(/Ali asked for access to P03/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Manage access' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Close dialog' }));
    await waitFor(() => expect(pluginsMock.listManagedJoinRequests).toHaveBeenCalledTimes(2));
    // Let every banner settle, then check none of them asked on its own.
    await screen.findByText(/Ali asked for access to P03/);
    expect(pluginsMock.listJoinRequests).not.toHaveBeenCalled();
  });

  it('a plugin the listing does not name is asked about on its own', async () => {
    pluginsMock.listManagedJoinRequests.mockResolvedValue(
      Object.fromEntries(PLUGINS.filter((name) => name !== 'P05').map((name) => [name, []])),
    );
    pluginsMock.listJoinRequests.mockResolvedValue([request('Olga', 5)]);
    renderPage();
    expect(await screen.findByText(/Olga asked for access to P05/)).toBeInTheDocument();
    expect(pluginsMock.listJoinRequests).toHaveBeenCalledTimes(1);
    expect(pluginsMock.listJoinRequests).toHaveBeenCalledWith('P05');
    expect(pluginsMock.listManagedJoinRequests).toHaveBeenCalledTimes(1);
  });
});
