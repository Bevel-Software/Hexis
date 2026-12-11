import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AuditLogPage } from '../components/AuditLogPage';
import { groupByAccount } from '../components/principal-grouping';
import { AdminContext } from '../../admin';
import { AuthContext } from '../../auth';
import {
  listAdminActions,
  listPrincipals,
  listEvents,
  revokeAgent,
  revokeKey,
  type AdminAction,
  type AgentEvent,
  type AuditPrincipal,
} from '../services/audit.api';

vi.mock('../services/audit.api', () => ({
  listAdminActions: vi.fn(),
  listPrincipals: vi.fn(),
  listEvents: vi.fn(),
  revokeAgent: vi.fn(),
  revokeKey: vi.fn(),
}));

const ALICE = { id: 'u-alice', email: 'alice@example.com', name: 'Alice' };
const BOB = { id: 'u-bob', email: 'bob@example.com', name: 'Bob' };

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

const ALICE_CLAUDE: AuditPrincipal = {
  kind: 'agent',
  id: 'c-claude',
  label: 'Claude',
  createdAt: NOW - 12 * DAY,
  lastUsedAt: NOW - 4 * 60 * 1000,
  revokedAt: null,
  revokedBy: null,
  eventCount: 3,
  user: ALICE,
};
const ALICE_CI: AuditPrincipal = {
  kind: 'key',
  id: 'k-ci',
  label: 'CI pipeline',
  keyKind: 'key',
  createdAt: NOW - 10 * DAY,
  // No event on record, so no last call: the server answers null.
  lastUsedAt: null,
  revokedAt: null,
  revokedBy: null,
  eventCount: 0,
  user: ALICE,
};
const BOB_OLD: AuditPrincipal = {
  kind: 'key',
  id: 'k-old',
  label: 'Old script',
  keyKind: 'key',
  createdAt: NOW - 40 * DAY,
  lastUsedAt: NOW - 30 * DAY,
  revokedAt: NOW - 20 * DAY,
  revokedBy: 'admin',
  eventCount: 18,
  user: BOB,
};
const BOB_LINK: AuditPrincipal = {
  kind: 'key',
  id: 'k-link',
  label: 'Claude',
  keyKind: 'github-link',
  createdAt: NOW - DAY,
  lastUsedAt: NOW - 60 * 1000,
  revokedAt: null,
  revokedBy: null,
  eventCount: 63,
  user: BOB,
};

const EVENTS: AgentEvent[] = [
  { id: 'e1', kind: 'capability', manual: null, name: 'grep', outcome: 'ok', at: NOW - 1000 },
  { id: 'e2', kind: 'tool', manual: 'notion', name: 'notion-search', outcome: 'error', at: NOW - 2000 },
  { id: 'e3', kind: 'skill', manual: 'Plugins/Sales/rfi', name: 'rfi', outcome: 'ok', at: NOW - 3000 },
  { id: 'e4', kind: 'tool', manual: 'slack', name: 'post_message', outcome: 'denied', at: NOW - 4000 },
];

function renderPage(opts: { isAdmin?: boolean; me?: typeof ALICE } = {}) {
  const me = opts.me ?? ALICE;
  return render(
    <MemoryRouter>
      <AuthContext.Provider
        value={{
          user: { id: me.id, email: me.email, name: me.name },
          token: 'jwt',
          isLoading: false,
          login: async () => {},
          logout: () => {},
        }}
      >
        <AdminContext.Provider
          value={{
            isAdmin: opts.isAdmin ?? false,
            isAdminLoading: false,
            unreadCount: 0,
            lastSeen: null,
            markSeen: () => {},
            refresh: () => {},
            rolesConfigCorrupted: false,
            rolesConfigErrors: [],
            runRolesRecovery: async () => {},
          }}
        >
          <AuditLogPage />
        </AdminContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(listPrincipals).mockReset().mockResolvedValue([ALICE_CLAUDE, ALICE_CI, BOB_LINK, BOB_OLD]);
  vi.mocked(listEvents).mockReset().mockResolvedValue({ events: EVENTS, total: 4, nextCursor: null });
  vi.mocked(revokeAgent).mockReset().mockResolvedValue(undefined);
  vi.mocked(revokeKey).mockReset().mockResolvedValue(undefined);
  vi.mocked(listAdminActions).mockReset().mockResolvedValue({ actions: [], nextCursor: null });
});

describe('groupByAccount', () => {
  it('groups in server order and drops revoked rows (and accounts left empty) when they are hidden', () => {
    const groups = groupByAccount([ALICE_CLAUDE, ALICE_CI, BOB_OLD], { includeRevoked: false });
    expect(groups.map((g) => g.user.id)).toEqual(['u-alice']);
    expect(groups[0].principals.map((p) => p.id)).toEqual(['c-claude', 'k-ci']);
    expect(groupByAccount([ALICE_CLAUDE, BOB_OLD], { includeRevoked: true }).map((g) => g.user.id)).toEqual(['u-alice', 'u-bob']);
  });

  it('narrows by person or by row label', () => {
    const all = [ALICE_CLAUDE, ALICE_CI, BOB_LINK];
    expect(groupByAccount(all, { includeRevoked: true, query: 'bob' }).map((g) => g.user.id)).toEqual(['u-bob']);
    const byLabel = groupByAccount(all, { includeRevoked: true, query: 'CI' });
    expect(byLabel).toHaveLength(1);
    expect(byLabel[0].principals.map((p) => p.id)).toEqual(['k-ci']);
  });
});

describe('AuditLogPage', () => {
  it("asks for the member's own rows and lists them without account headers", async () => {
    vi.mocked(listPrincipals).mockResolvedValue([ALICE_CLAUDE, ALICE_CI]);
    renderPage({ isAdmin: false });
    await waitFor(() => expect(screen.getByText('CI pipeline')).toBeInTheDocument());

    expect(listPrincipals).toHaveBeenCalledWith('me');
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('Agent · OAuth')).toBeInTheDocument();
    expect(screen.getByText('Connection key')).toBeInTheDocument();
    expect(screen.getByText(/Connected 1w ago/)).toBeInTheDocument();
    expect(screen.getByText(/3 events/)).toBeInTheDocument();
    expect(screen.getByText(/No events yet/)).toBeInTheDocument();
    // Last used is the newest call on record. With none, the row says so,
    // not "never": calls older than the retention window are pruned.
    const rowOf = (label: string) => screen.getByText(label).closest('li') as HTMLElement;
    expect(rowOf('Claude')).toHaveTextContent('Last used 4m ago');
    expect(rowOf('CI pipeline')).toHaveTextContent('No calls on record');
    expect(rowOf('CI pipeline')).not.toHaveTextContent(/never/i);
    // A member sees no per-account header: the page is theirs alone.
    expect(screen.queryByText('alice@example.com')).not.toBeInTheDocument();
    expect(screen.getByText(/2 live/)).toBeInTheDocument();
    // What admins did is for admins: no row, and nothing asked for.
    expect(screen.queryByText('Admin actions')).not.toBeInTheDocument();
    expect(listAdminActions).not.toHaveBeenCalled();
  });

  it('asks for every account for an admin, grouped per person, hiding revoked rows by default', async () => {
    renderPage({ isAdmin: true });
    await waitFor(() => expect(screen.getByText('CI pipeline')).toBeInTheDocument());

    expect(listPrincipals).toHaveBeenCalledWith('all');
    const alice = screen.getByRole('region', { name: 'Agents, keys and pages for alice@example.com' });
    expect(within(alice).getByText('Alice')).toBeInTheDocument();
    expect(within(alice).getByText('CI pipeline')).toBeInTheDocument();
    const bob = screen.getByRole('region', { name: 'Agents, keys and pages for bob@example.com' });
    expect(within(bob).getByText('Claude link')).toBeInTheDocument();
    expect(within(bob).queryByText('Old script')).not.toBeInTheDocument();
    expect(screen.getByText(/2 accounts · 3 live · 1 revoked/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Show revoked' }));
    expect(within(bob).getByText('Old script')).toBeInTheDocument();
    expect(within(bob).getByText('Revoked by an admin')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke key for Old script/ })).not.toBeInTheDocument();
  });

  it('shows as whom each connection and key is connected: you, a bot, or a bot it stopped acting as', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([
      { ...ALICE_CLAUDE, connectedAs: { kind: 'bot', name: 'delivery-coder', stopped: null } },
      { ...ALICE_CI, connectedAs: { kind: 'myself' } },
      { ...ALICE_CI, id: 'k-old-release', label: 'Old release script', connectedAs: { kind: 'bot', name: 'release-helper', stopped: 'you may no longer edit this bot' } },
    ]);
    renderPage({ isAdmin: true });
    await waitFor(() => expect(screen.getByText('CI pipeline')).toBeInTheDocument());
    const rowOf = (label: string) => screen.getAllByText(label)[0]!.closest('li') as HTMLElement;
    expect(rowOf('Claude')).toHaveTextContent('Connected as delivery-coder');
    expect(rowOf('CI pipeline')).toHaveTextContent('Connected as you');
    expect(rowOf('Old release script')).toHaveTextContent('Connected as release-helper · stopped: you may no longer edit this bot');
  });

  it('shows an admin a key its owner deleted for good, marked as such, with its history intact', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([{ ...BOB_OLD, deletedAt: NOW - 10 * DAY, eventCount: 18 }]);
    renderPage({ isAdmin: true });
    await waitFor(() => expect(screen.getByText(/1 revoked/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show revoked' }));
    expect(screen.getByText('Old script')).toBeInTheDocument();
    expect(screen.getByText('Deleted by owner')).toBeInTheDocument();
    expect(screen.getByText(/18 events/)).toBeInTheDocument();
  });

  it("lists a page under its viewer by its path, with its refused calls, and offers nothing to revoke", async () => {
    const page: AuditPrincipal = {
      kind: 'page',
      id: 'cGFnZQ',
      label: 'Dashboards/Roadmap.html',
      createdAt: NOW - DAY,
      lastUsedAt: NOW - 60 * 1000,
      revokedAt: null,
      revokedBy: null,
      eventCount: 2,
      user: ALICE,
    };
    vi.mocked(listPrincipals).mockResolvedValue([page]);
    vi.mocked(listEvents).mockResolvedValue({
      events: [
        { id: 'e1', kind: 'capability', manual: null, name: 'read_file', outcome: 'ok', at: NOW - 2 * 60 * 1000 },
        { id: 'e2', kind: 'capability', manual: null, name: 'edit_file', outcome: 'refused', at: NOW - 60 * 1000 },
      ],
      total: 2,
      nextCursor: null,
    });
    renderPage();
    const row = await screen.findByRole('button', { name: /Dashboards\/Roadmap\.html/, expanded: false });
    expect(within(row).getByText('Page')).toBeInTheDocument();
    // A page is not a live connection: counted apart from them.
    expect(screen.getByText(/0 live · 1 page/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
    await userEvent.click(row);
    await waitFor(() => expect(screen.getByText('refused')).toBeInTheDocument());
    expect(listEvents).toHaveBeenCalledWith('page', 'cGFnZQ', { limit: 50 });
    expect(screen.getByText('edit_file')).toBeInTheDocument();
  });

  it('expands a row to its events once, keeps them across a collapse, and filters them', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([ALICE_CLAUDE]);
    renderPage();
    const row = await screen.findByRole('button', { name: /Claude/, expanded: false });

    await userEvent.click(row);
    await waitFor(() => expect(screen.getByText('grep')).toBeInTheDocument());
    expect(listEvents).toHaveBeenCalledWith('agent', 'c-claude', { limit: 50 });
    expect(row).toHaveAttribute('aria-expanded', 'true');

    // Skills and tools link to their pages; a capability is plain text.
    expect(screen.getByRole('link', { name: 'rfi' })).toHaveAttribute('href', '/skills-and-tools/skills/rfi');
    expect(screen.getByRole('link', { name: /notion-search/ })).toHaveAttribute('href', '/skills-and-tools/tools/notion');
    expect(screen.queryByRole('link', { name: 'grep' })).not.toBeInTheDocument();
    expect(screen.getByText('needs sign-in')).toBeInTheDocument();
    expect(screen.getByText(/Showing 4 of 4 events/)).toBeInTheDocument();

    // Errors only: the ok rows go, the error and the denied one stay.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Errors only' }));
    expect(screen.queryByText('grep')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /notion-search/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /post_message/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Errors only' }));

    // Type chips narrow to one kind.
    await userEvent.click(screen.getByRole('button', { name: 'Skill', pressed: false }));
    expect(screen.getByRole('link', { name: 'rfi' })).toBeInTheDocument();
    expect(screen.queryByText('grep')).not.toBeInTheDocument();

    // Collapse and re-expand: no second request.
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(listEvents).toHaveBeenCalledTimes(1);
  });

  it('offers to try again when the first load fails, and names its panel only once it exists', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([ALICE_CLAUDE]);
    vi.mocked(listEvents)
      .mockRejectedValueOnce(new Error('Could not load events'))
      .mockResolvedValueOnce({ events: EVENTS, total: 4, nextCursor: null });
    renderPage();
    const row = await screen.findByRole('button', { name: /Claude/, expanded: false });
    // Nothing to control yet: the panel is mounted on the first open.
    expect(row).not.toHaveAttribute('aria-controls');

    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-controls', expect.stringContaining('c-claude'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not load events'));

    // A collapse keeps the panel, so the failure would otherwise be permanent.
    await userEvent.click(row);
    await userEvent.click(row);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText('grep')).toBeInTheDocument());
    expect(listEvents).toHaveBeenCalledTimes(2);
  });

  it('loads older events through the cursor', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([ALICE_CLAUDE]);
    vi.mocked(listEvents)
      .mockResolvedValueOnce({ events: EVENTS.slice(0, 2), total: 4, nextCursor: 'cur-2' })
      .mockResolvedValueOnce({ events: EVENTS.slice(2), total: 4, nextCursor: null });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Claude/, expanded: false }));
    await waitFor(() => expect(screen.getByText(/Showing 2 of 4 events/)).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Load older events' }));
    await waitFor(() => expect(screen.getByText(/Showing 4 of 4 events/)).toBeInTheDocument());
    expect(listEvents).toHaveBeenLastCalledWith('agent', 'c-claude', { before: 'cur-2', limit: 50 });
    expect(screen.queryByRole('button', { name: 'Load older events' })).not.toBeInTheDocument();
  });

  it('revokes an agent after confirmation and marks the row at once', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([ALICE_CLAUDE]);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke access for Claude (alice@example.com)' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Every token it holds stops working now/)).toBeInTheDocument();
    // The reload after the revoke sees the server's view of it.
    vi.mocked(listPrincipals).mockResolvedValue([{ ...ALICE_CLAUDE, revokedAt: NOW, revokedBy: 'owner' }]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke access' }));

    await waitFor(() => expect(revokeAgent).toHaveBeenCalledWith('c-claude'));
    expect(revokeKey).not.toHaveBeenCalled();
    // Revoked rows hide by default; the toggle now offers them.
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Show revoked' }));
    expect(screen.getByText('Disconnected by owner')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke access for Claude/ })).not.toBeInTheDocument();
  });

  it("revokes someone else's key as an admin, marked as an admin's doing", async () => {
    vi.mocked(listPrincipals).mockResolvedValue([BOB_LINK]);
    renderPage({ isAdmin: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke key for Claude (bob@example.com)' }));
    vi.mocked(listPrincipals).mockResolvedValue([{ ...BOB_LINK, revokedAt: NOW, revokedBy: 'admin' }]);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke key' }));

    await waitFor(() => expect(revokeKey).toHaveBeenCalledWith('k-link'));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Show revoked' }));
    expect(screen.getByText('Revoked by an admin')).toBeInTheDocument();
  });

  it('keeps the rows and shows the error when a revoke fails', async () => {
    vi.mocked(listPrincipals).mockResolvedValue([ALICE_CI]);
    vi.mocked(revokeKey).mockRejectedValue(new Error('Could not revoke this key'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke key for CI pipeline (alice@example.com)' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke key' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not revoke this key'));
    expect(screen.getByRole('button', { name: 'Revoke key for CI pipeline (alice@example.com)' })).toBeInTheDocument();
  });

  it('shows the load error instead of an empty log when the list cannot be fetched', async () => {
    vi.mocked(listPrincipals).mockRejectedValue(new Error('Could not load the audit log'));
    renderPage();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not load the audit log'));
    expect(screen.queryByText(/Nothing connected/)).not.toBeInTheDocument();
  });
});

describe('AuditLogPage — Admin actions', () => {
  const action = (i: number, over: Partial<AdminAction> = {}): AdminAction => ({
    id: `a${i}`,
    action: 'app_registration.registered',
    actor: 'Dana Admin',
    target: `App ${i}`,
    at: NOW - (i + 1) * 60 * 60 * 1000,
    ...over,
  });
  const row = () => screen.getByTestId('admin-actions-row');
  const open = async () => userEvent.click(within(row()).getByText('Admin actions'));

  it('sits closed under the opening line, above the counts and the filter, saying when the latest action was', async () => {
    vi.mocked(listAdminActions).mockResolvedValue({ actions: [action(0, { at: NOW - 2 * 60 * 60 * 1000 })], nextCursor: null });
    renderPage({ isAdmin: true });
    await waitFor(() => expect(within(row()).getByTestId('admin-actions-status')).toHaveTextContent('Latest 2h ago'));
    expect(row().tagName).toBe('DETAILS');
    expect(row()).not.toHaveAttribute('open');
    // Order on the page: the opening line, this row, then the counts and the filter.
    const intro = screen.getByText(/Every agent and connection key on this deployment/);
    const counts = await screen.findByText(/2 accounts/);
    const filter = screen.getByRole('textbox', { name: 'Filter by person or agent' });
    expect(intro.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row().compareDocumentPosition(counts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row().compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(intro.nextElementSibling).toBe(row());
  });

  it('says "None yet" closed and "Nothing yet." open when no admin has done anything', async () => {
    renderPage({ isAdmin: true });
    await waitFor(() => expect(within(row()).getByTestId('admin-actions-status')).toHaveTextContent('None yet'));
    await open();
    expect(within(row()).getByText('What admins did to app registrations.')).toBeVisible();
    expect(within(row()).getByText('Nothing yet.')).toBeVisible();
  });

  it('says in red that it could not load, offers Retry, and the rest of the page still works', async () => {
    vi.mocked(listAdminActions).mockRejectedValueOnce(new Error('boom'));
    renderPage({ isAdmin: true });
    const status = await within(row()).findByText('Could not load');
    expect(status).toHaveClass('text-danger');
    // The agents and keys below load and work.
    expect(await screen.findByText('CI pipeline')).toBeInTheDocument();
    await open();
    expect(within(row()).getByText('Could not load the admin actions.')).toBeVisible();
    vi.mocked(listAdminActions).mockResolvedValueOnce({ actions: [action(0)], nextCursor: null });
    await userEvent.click(within(row()).getByRole('button', { name: 'Retry' }));
    expect(await within(row()).findByText('App 0')).toBeInTheDocument();
    expect(within(row()).queryByText('Could not load the admin actions.')).not.toBeInTheDocument();
  });

  it('lists one sentence per action, newest first, the names in dark text and the exact time on hover', async () => {
    const at = NOW - 3 * 24 * 60 * 60 * 1000;
    vi.mocked(listAdminActions).mockResolvedValue({
      actions: [
        action(0, { action: 'app_registration.removed', actor: 'Sam Ops', target: 'Acme Copilot (old tenant)' }),
        action(1, { action: 'app_registration.secret_replaced', target: 'Helpdesk assistant', at }),
        action(2, { action: 'app_registration.extended', target: 'Acme Copilot' }),
        action(3, { action: 'app_registration.registered', target: 'Acme Copilot (test)' }),
      ],
      nextCursor: null,
    });
    renderPage({ isAdmin: true });
    await open();
    const items = await within(row()).findAllByRole('listitem');
    expect(items.map((li) => li.firstElementChild!.textContent)).toEqual([
      'Sam Ops removed the registration Acme Copilot (old tenant)',
      'Dana Admin issued a new secret for Helpdesk assistant',
      'Dana Admin extended the secret of Acme Copilot by a year',
      'Dana Admin registered the app Acme Copilot (test)',
    ]);
    expect(within(items[0]!).getByText('Sam Ops')).toHaveClass('text-ink', 'font-medium');
    expect(within(items[0]!).getByText('Acme Copilot (old tenant)')).toHaveClass('text-ink', 'font-medium');
    expect(items[0]!.firstElementChild).toHaveClass('text-ink-muted');
    const time = within(items[1]!).getByText('3d ago');
    expect(time).toHaveAttribute('title', new Date(at).toLocaleString());
    // Open, the head carries no status.
    expect(within(row()).getByTestId('admin-actions-status')).toHaveClass('group-open/more:hidden');
  });

  it('shows twenty, and "Show 20 more" while older ones exist', async () => {
    const all = Array.from({ length: 45 }, (_, i) => action(i));
    vi.mocked(listAdminActions).mockImplementation(async (before) => {
      const from = before ? Number(before) : 0;
      return { actions: all.slice(from, from + 20), nextCursor: from + 20 < all.length ? String(from + 20) : null };
    });
    renderPage({ isAdmin: true });
    await open();
    await waitFor(() => expect(within(row()).getAllByRole('listitem')).toHaveLength(20));
    await userEvent.click(within(row()).getByRole('button', { name: 'Show 20 more' }));
    await waitFor(() => expect(within(row()).getAllByRole('listitem')).toHaveLength(40));
    await userEvent.click(within(row()).getByRole('button', { name: 'Show 20 more' }));
    await waitFor(() => expect(within(row()).getAllByRole('listitem')).toHaveLength(45));
    expect(within(row()).queryByRole('button', { name: 'Show 20 more' })).not.toBeInTheDocument();
    expect(listAdminActions).toHaveBeenLastCalledWith('40');
    // The page's filter is about agents and keys, not this row.
    await userEvent.type(screen.getByRole('textbox', { name: 'Filter by person or agent' }), 'zzz');
    expect(within(row()).getAllByRole('listitem')).toHaveLength(45);
  });

  it("keeps the list when a further page cannot be read, and Retry asks for that page again", async () => {
    vi.mocked(listAdminActions)
      .mockResolvedValueOnce({ actions: Array.from({ length: 20 }, (_, i) => action(i)), nextCursor: "c20" })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ actions: [action(20)], nextCursor: null });
    renderPage({ isAdmin: true });
    await open();
    await waitFor(() => expect(within(row()).getAllByRole("listitem")).toHaveLength(20));
    await userEvent.click(within(row()).getByRole("button", { name: "Show 20 more" }));
    expect(await within(row()).findByText("Could not load the admin actions.")).toBeVisible();
    expect(within(row()).getAllByRole("listitem")).toHaveLength(20);
    await userEvent.click(within(row()).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(row()).getAllByRole("listitem")).toHaveLength(21));
    expect(listAdminActions).toHaveBeenLastCalledWith("c20");
  });
});
