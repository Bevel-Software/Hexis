import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AdminProvider, useAdmin } from '../state/admin.context';
import { AdminRolesPage } from '../components/AdminRolesPage';
import { DirectoryGroupsPage } from '../components/DirectoryGroupsPage';
import { AuthContext, type AuthContextValue } from '../../auth/state/auth.context';
import { AppRegistryContext, makeRegistry } from '../../../core/registry';
import { sendServerEvent, stubServerEvents, withServerEvents } from '../../../__tests__/server-events';
import { fetchAdminAccess } from '../services/admin.api';
import { fetchRoles, RolesApiError, type RoleRosterEntry } from '../services/roles.api';
import { getGroupsRoster, type GroupsRoster } from '../services/groups.api';

/**
 * Roles and groups live in the database, and a change to one applies at
 * once. The server says so to every session with one event,
 * `roles-groups-changed`, which names nothing. Whatever shows a role or a
 * group asks the server again when it arrives.
 */

vi.mock('../services/admin.api', () => ({ fetchAdminAccess: vi.fn() }));
vi.mock('../services/roles.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/roles.api')>()),
  fetchRoles: vi.fn(),
}));
vi.mock('../services/groups.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/groups.api')>()),
  getGroupsRoster: vi.fn(),
}));

const auth = {
  user: { id: 'u1', email: 'root@example.com', name: 'Root' },
  token: 't',
  isLoading: false,
  login: async () => {},
  logout: () => {},
} as AuthContextValue;

const role = (members: string[]): RoleRosterEntry => ({
  canonical: 'editor',
  displayName: 'Editor',
  members,
  groups: [],
  isAdmin: false,
  capability: { description: 'Can edit everything.', groupAssignable: true },
  referencedBy: [],
});

const groups = (members: string[]): GroupsRoster => ({
  mode: 'manual',
  groups: [{ canonical: 'design', displayName: 'Design', members, referencedBy: [], assignedToRoles: [] }],
});

/** The app's own providers around a page: the event bus, the signed-in person, the admin verdict. */
function renderSignedIn(children: ReactNode) {
  return render(
    withServerEvents(
      <MemoryRouter>
        <AuthContext.Provider value={auth}>
          <AppRegistryContext.Provider value={makeRegistry({})}>
            <AdminProvider>{children}</AdminProvider>
          </AppRegistryContext.Provider>
        </AuthContext.Provider>
      </MemoryRouter>,
    ),
  );
}

function Verdict() {
  return <span data-testid="verdict">{useAdmin().isAdmin ? 'admin' : 'not an admin'}</span>;
}

beforeEach(() => {
  stubServerEvents();
  // The bus tells the server which workspace it watches: answered, never read here.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 })));
  vi.mocked(fetchAdminAccess).mockReset().mockResolvedValue({ isAdmin: true });
  vi.mocked(fetchRoles).mockReset().mockResolvedValue([role(['pat@example.com'])]);
  vi.mocked(getGroupsRoster).mockReset().mockResolvedValue(groups(['pat@example.com']));
});
afterEach(() => vi.unstubAllGlobals());

describe('when a role or a group changes on the server', () => {
  it('asks again whether the signed-in person is an admin, and keeps the answer on screen meanwhile', async () => {
    vi.mocked(fetchAdminAccess).mockResolvedValueOnce({ isAdmin: false }).mockResolvedValue({ isAdmin: true });
    renderSignedIn(<Verdict />);
    await waitFor(() => expect(fetchAdminAccess).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('verdict')).toHaveTextContent('not an admin');

    sendServerEvent({ kind: 'roles-groups-changed' });
    await waitFor(() => expect(screen.getByTestId('verdict')).toHaveTextContent(/^admin$/));
    expect(fetchAdminAccess).toHaveBeenCalledTimes(2);
  });

  it('reads the roles again on the roles page', async () => {
    renderSignedIn(<AdminRolesPage />);
    expect(await screen.findByText('pat@example.com')).toBeInTheDocument();

    vi.mocked(fetchRoles).mockResolvedValue([role(['pat@example.com', 'sam@example.com'])]);
    sendServerEvent({ kind: 'roles-groups-changed' });
    expect(await screen.findByText('sam@example.com')).toBeInTheDocument();
  });

  it('reads the groups again on the groups page', async () => {
    renderSignedIn(<DirectoryGroupsPage />);
    expect(await screen.findByText('pat@example.com')).toBeInTheDocument();

    vi.mocked(getGroupsRoster).mockResolvedValue(groups(['pat@example.com', 'sam@example.com']));
    sendServerEvent({ kind: 'roles-groups-changed' });
    expect(await screen.findByText('sam@example.com')).toBeInTheDocument();
  });
});

describe("the roles page and the server's refusal", () => {
  it("shows the server's sentence as it comes when the roles route answers 403", async () => {
    // `{ error, kind: 'admin-required' }`: the person stopped being an Admin on the server.
    vi.mocked(fetchRoles).mockRejectedValue(
      new RolesApiError('Only an Admin can see and change app roles. Ask an Admin.', 403, 'admin-required'),
    );
    renderSignedIn(<AdminRolesPage />);
    expect(await screen.findByText('Only an Admin can see and change app roles. Ask an Admin.')).toBeInTheDocument();
  });
});
