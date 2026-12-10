import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AdminContext, type AdminContextValue } from '../../../admin';
import { ConfirmProvider } from '../../../../shared/components';
import { AppRegistrationsRow } from '../AppRegistrationsRow';
import { DeploymentPage } from '../DeploymentPage';
import type { AppRegistration } from '../../services/app-registrations.api';

/**
 * The "App registrations" row, driven at the network layer: every request it
 * makes goes through `authFetch`, answered here from a table each case sets.
 */

type Handler = (init?: RequestInit) => Response | Promise<Response>;
const { routes, authFetchMock } = vi.hoisted(() => {
  const routes = new Map<string, Handler>();
  return {
    routes,
    authFetchMock: vi.fn(async (url: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? 'GET'} ${url}`);
      return handler ? handler(init) : new Response('{}', { status: 404 });
    }),
  };
});
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  authFetch: authFetchMock,
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const DAY = 24 * 60 * 60_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const SETUP = {
  baseUrl: 'https://acme.hexis.software',
  authorizationEndpoint: 'https://acme.hexis.software/authorize',
  tokenEndpoint: 'https://acme.hexis.software/token',
  scope: 'mcp',
};
const EXPIRED: AppRegistration = {
  clientId: 'id-expired',
  name: 'Acme Copilot',
  createdAt: at(-35),
  secretExpiresAt: at(-5),
  people: 14,
  lastUsedAt: at(-10),
  forCopilot: true,
};
const SOON: AppRegistration = {
  clientId: 'id-soon',
  name: 'Acme Copilot (test)',
  createdAt: at(-40),
  secretExpiresAt: at(12.5),
  people: 2,
  lastUsedAt: at(-0.1),
  forCopilot: true,
};
const WELL: AppRegistration = {
  clientId: 'id-well',
  name: 'Helpdesk assistant',
  createdAt: at(-90),
  secretExpiresAt: at(270),
  people: 31,
  lastUsedAt: at(-0.01),
  forCopilot: false,
};
const LIST = 'GET /api/admin/app-registrations';
const listOf = (...registrations: AppRegistration[]) => () => json({ registrations, setup: SETUP });

beforeEach(() => {
  routes.clear();
  authFetchMock.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Under the app's confirm, as the shell mounts it: New secret and Remove ask through it. */
function renderRow() {
  return render(
    <ConfirmProvider>
      <AppRegistrationsRow />
    </ConfirmProvider>,
  );
}

/** The row, opened: its body is rendered in the closed row too, but this is how an admin reaches it. */
async function openRow() {
  const row = await screen.findByRole('group', { name: 'App registrations' });
  fireEvent.click(row.querySelector('summary')!);
  return row;
}

/** A promise the case resolves when it wants the request to answer. */
function deferred() {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

describe('the closed row', () => {
  it('says in red which app fails and for how many people', async () => {
    routes.set(LIST, listOf(SOON, EXPIRED, WELL));
    renderRow();
    const row = await screen.findByRole('group', { name: 'App registrations' });
    const status = await within(row).findByTestId('row-status');
    expect(status).toHaveTextContent('Secret expired: Acme Copilot fails for 14 people');
    expect(status).toHaveClass('text-danger');
    expect(row).toHaveAttribute('id', 'app-registrations');
  });

  it('puts a dot before a secret expiring soon', async () => {
    routes.set(LIST, listOf(SOON, WELL));
    renderRow();
    const status = await screen.findByTestId('row-status');
    expect(status).toHaveTextContent('Acme Copilot (test): secret expires in 12 days');
    expect(within(status).getByTestId('row-status-dot')).toBeInTheDocument();
  });

  it('names the first listed (the server lists newest first) when all is well, and is optional with nothing registered', async () => {
    routes.set(LIST, listOf(WELL, { ...WELL, clientId: 'b', name: 'B' }));
    const { unmount } = renderRow();
    expect(await screen.findByTestId('row-status')).toHaveTextContent('Helpdesk assistant and 1 more');
    unmount();
    routes.set(LIST, listOf());
    renderRow();
    expect(await screen.findByTestId('row-status')).toHaveTextContent('Optional, no apps registered');
  });

  it('says it could not load, in red, and offers Retry and Register app when open; Retry reads again', async () => {
    routes.set(LIST, () => json({ error: 'Could not load the app registrations' }, 500));
    renderRow();
    const status = await screen.findByTestId('row-status');
    expect(status).toHaveTextContent('Could not load');
    expect(status).toHaveClass('text-danger');
    const row = await openRow();
    expect(within(row).getByRole('alert')).toHaveTextContent('Could not load the app registrations.');
    expect(within(row).getByRole('button', { name: 'Register app' })).toBeInTheDocument();
    routes.set(LIST, listOf(WELL));
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));
    expect(await within(row).findAllByTestId('app-registration')).toHaveLength(1);
  });

  it('says it could not load when the list answers 200 with a body that is not JSON', async () => {
    routes.set(LIST, () => new Response('<html>proxy page</html>', { status: 200 }));
    renderRow();
    const status = await screen.findByTestId('row-status');
    await waitFor(() => expect(status).toHaveTextContent('Could not load'));
    expect(status).toHaveClass('text-danger');
  });
});

describe('the open row', () => {
  it('lists each registration with one line, and Extend only where a secret has run out or is running out', async () => {
    routes.set(LIST, listOf(SOON, EXPIRED, WELL));
    renderRow();
    const row = await openRow();
    expect(
      within(row).getByText('For agents that sign in with a client ID and secret, such as Microsoft Copilot. Extending adds a year from today and keeps the same secret.'),
    ).toBeInTheDocument();
    const items = await within(row).findAllByTestId('app-registration');
    expect(items.map((li) => within(li).getByTestId('secret-line').textContent)).toEqual([
      'Secret expires in 12\u00a0days',
      expect.stringMatching(/^Secret expired 5d ago, the 14\u00a0people who use it cannot sign\u00a0in$/),
      expect.stringMatching(/^Secret expires /),
    ]);
    expect(items.map((li) => within(li).queryByRole('button', { name: 'Extend 1 year' }) !== null)).toEqual([true, true, false]);
  });

  it('says only the first sentence of help when nothing can be extended', async () => {
    routes.set(LIST, listOf(WELL));
    renderRow();
    const row = await openRow();
    await within(row).findAllByTestId('app-registration');
    expect(within(row).getByText('For agents that sign in with a client ID and secret, such as Microsoft Copilot.')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Extend 1 year' })).toBeNull();
  });

  it('shows a long name whole on hover, cut after two lines', async () => {
    const long = 'acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026';
    routes.set(LIST, listOf({ ...WELL, name: long }));
    renderRow();
    const row = await openRow();
    const [item] = await within(row).findAllByTestId('app-registration');
    const name = within(item!).getByText(long);
    expect(name).toHaveAttribute('title', long);
    expect(name).toHaveClass('line-clamp-2');
  });
});

describe('Extend 1 year', () => {
  it('waits, then says the secret is extended and there is nothing to change in the agent', async () => {
    routes.set(LIST, listOf(EXPIRED));
    const answer = deferred();
    routes.set(`POST /api/admin/app-registrations/${EXPIRED.clientId}/extend`, () => answer.promise);
    renderRow();
    const row = await openRow();
    fireEvent.click(await within(row).findByRole('button', { name: 'Extend 1 year' }));
    const waiting = within(row).getByRole('button', { name: 'Extending…' });
    expect(waiting).toBeDisabled();
    const until = at(365);
    await act(async () => answer.resolve(json({ registration: { ...EXPIRED, secretExpiresAt: until } })));
    const line = within(row).getByTestId('secret-line');
    expect(line.textContent).toMatch(/^Extended to \w+ \d+, \d{4}, nothing to change in the agent$/);
    expect(line).toHaveClass('text-ok');
    expect(within(row).queryByRole('button', { name: /Extend/ })).toBeNull();
    // The closed row moves on to what else needs the admin.
    expect(within(row).getByTestId('row-status')).toHaveTextContent('Acme Copilot');
  });

  it('says it could not, keeps the button to try again, and leaves the list as it was', async () => {
    routes.set(LIST, listOf(EXPIRED, WELL));
    routes.set(`POST /api/admin/app-registrations/${EXPIRED.clientId}/extend`, () => json({ error: 'x' }, 500));
    renderRow();
    const row = await openRow();
    fireEvent.click(await within(row).findByRole('button', { name: 'Extend 1 year' }));
    const alert = await within(row).findByRole('alert');
    expect(alert).toHaveTextContent('Could not extend the secret, sign\u2011ins still fail');
    expect(within(row).getByRole('button', { name: 'Extend 1 year' })).toBeEnabled();
    expect(within(row).getAllByTestId('app-registration')).toHaveLength(2);
    expect(within(row).getByTestId('row-status')).toHaveTextContent('Secret expired: Acme Copilot fails');
  });
});

describe('Register app', () => {
  it('opens on Name, keeps Register off until there is a name, and registers without a redirect when it is empty', async () => {
    routes.set(LIST, listOf(WELL));
    let sent: unknown;
    const made: AppRegistration = { ...EXPIRED, clientId: 'id-new', name: 'Acme Copilot (EU)', secretExpiresAt: at(365), people: 0, lastUsedAt: null };
    routes.set('POST /api/admin/app-registrations', (init) => {
      sent = JSON.parse(String(init!.body));
      return json({ registration: made, secret: 'the-secret-once' }, 201);
    });
    renderRow();
    const row = await openRow();
    await within(row).findAllByTestId('app-registration');
    fireEvent.click(within(row).getByRole('button', { name: 'Register app' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register an app' });
    const name = within(dialog).getByLabelText('Name');
    await waitFor(() => expect(name).toHaveFocus());
    expect(within(dialog).getByLabelText('Redirect URL (optional)')).toBeInTheDocument();
    expect(within(dialog).getByText(/Microsoft Copilot shows/)).toBeInTheDocument();
    const register = within(dialog).getByRole('button', { name: 'Register' });
    expect(register).toBeDisabled();
    fireEvent.change(name, { target: { value: '  Acme Copilot (EU)  ' } });
    expect(register).toBeEnabled();
    fireEvent.click(register);
    const secret = await screen.findByRole('dialog', { name: 'Save the secret for Acme Copilot (EU) now' });
    expect(sent).toEqual({ name: 'Acme Copilot (EU)' });
    expect(screen.queryByRole('dialog', { name: 'Register an app' })).toBeNull();

    // Focus on the copy button; no close button; Escape and a click outside do nothing.
    await waitFor(() => expect(within(secret).getByRole('button', { name: 'Copy client secret' })).toHaveFocus());
    expect(within(secret).getByText('the-secret-once')).toBeInTheDocument();
    expect(within(secret).getByText('For Teams Developer Portal (dev.teams.microsoft.com), OAuth client registration.')).toBeInTheDocument();
    expect(within(secret).getByText(/^Needed too: Base URL, Client ID, endpoints, Scope/)).toBeInTheDocument();
    expect(within(secret).queryByRole('button', { name: /close/i })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.mouseDown(secret.parentElement!);
    fireEvent.click(secret.parentElement!);
    expect(screen.getByRole('dialog', { name: 'Save the secret for Acme Copilot (EU) now' })).toBeInTheDocument();

    fireEvent.click(within(secret).getByRole('button', { name: 'Done: I’ve saved it' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // The new registration leads the list, and the secret is nowhere on the page.
    expect(within(row).getAllByTestId('app-registration')[0]).toHaveTextContent('Acme Copilot (EU)');
    expect(document.body).not.toHaveTextContent('the-secret-once');
  });

  it('sends the redirect URL given, and says where the secret goes for an agent that is not Copilot', async () => {
    routes.set(LIST, listOf());
    let sent: unknown;
    routes.set('POST /api/admin/app-registrations', (init) => {
      sent = JSON.parse(String(init!.body));
      return json({ registration: { ...WELL, clientId: 'id-h', name: 'Helpdesk' }, secret: 's' }, 201);
    });
    renderRow();
    const row = await openRow();
    fireEvent.click(await within(row).findByRole('button', { name: 'Register app' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register an app' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Helpdesk' } });
    fireEvent.change(within(dialog).getByLabelText('Redirect URL (optional)'), { target: { value: 'https://helpdesk.acme.com/callback' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register' }));
    const secret = await screen.findByRole('dialog', { name: 'Save the secret for Helpdesk now' });
    expect(sent).toEqual({ name: 'Helpdesk', redirectUrl: 'https://helpdesk.acme.com/callback' });
    expect(within(secret).getByText(/^For the agent’s OAuth settings\. Sign.ins fail until it is.there\.$/)).toBeInTheDocument();
  });

  it('waits, then on failure stays open with what was typed and says so; a bad address is said under its field', async () => {
    routes.set(LIST, listOf());
    const answer = deferred();
    routes.set('POST /api/admin/app-registrations', () => answer.promise);
    renderRow();
    const row = await openRow();
    fireEvent.click(await within(row).findByRole('button', { name: 'Register app' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register an app' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Acme Copilot (EU)' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register' }));
    expect(within(dialog).getByRole('button', { name: 'Registering…' })).toBeDisabled();
    await act(async () => answer.resolve(json({ error: 'Could not register the app' }, 500)));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Could not register Acme Copilot (EU). Try again.');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Acme Copilot (EU)');

    routes.set('POST /api/admin/app-registrations', () =>
      json({ error: 'Enter a full address that starts with https://', field: 'redirectUrl' }, 400),
    );
    fireEvent.change(within(dialog).getByLabelText('Redirect URL (optional)'), { target: { value: 'helpdesk' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register' }));
    expect(await within(dialog).findByText('Enter a full address that starts with https://')).toBeInTheDocument();

    routes.set('POST /api/admin/app-registrations', () => json({ error: 'x', kind: 'no-encryption-key' }, 409));
    fireEvent.change(within(dialog).getByLabelText('Redirect URL (optional)'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register' }));
    expect(await within(dialog).findByText(/This deployment cannot keep a secret yet: it has no encryption key/)).toBeInTheDocument();
    expect(within(row).queryAllByTestId('app-registration')).toHaveLength(0);
  });
});

describe('the menu', () => {
  async function openMenu(row: HTMLElement, name: string) {
    fireEvent.click(await within(row).findByRole('button', { name: `More actions for ${name}` }));
    return within(row).getByRole('menu', { name: `More actions for ${name}` });
  }

  it('offers New secret, Show client ID and URLs, and Remove registration in red', async () => {
    routes.set(LIST, listOf(SOON));
    renderRow();
    const row = await openRow();
    const menu = await openMenu(row, SOON.name!);
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['New secret…', 'Show client ID and URLs', 'Remove registration…']);
    expect(items[2]).toHaveClass('text-danger');
  });

  it('shows the five values in Microsoft’s order with a copy button each, and that the secret was shown once', async () => {
    routes.set(LIST, listOf(SOON));
    renderRow();
    const row = await openRow();
    fireEvent.click(within(await openMenu(row, SOON.name!)).getByRole('menuitem', { name: 'Show client ID and URLs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Client ID and URLs for Acme Copilot (test)' });
    expect(within(dialog).getAllByRole('button', { name: /^Copy / }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Copy base URL',
      'Copy client ID',
      'Copy authorization endpoint',
      'Copy token endpoint',
      'Copy scope',
    ]);
    for (const label of ['Base URL', 'Client ID', 'Client secret', 'Authorization endpoint', 'Token endpoint, also the Refresh endpoint', 'Scope']) {
      expect(within(dialog).getByText(label)).toBeInTheDocument();
    }
    expect(within(dialog).getByText(/^Shown only once, when it was made\./)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Teams Developer Portal' })).toHaveAttribute('href', 'https://dev.teams.microsoft.com');
    expect(within(dialog).getByText(SOON.clientId)).toBeInTheDocument();
  });

  it('asks before a new secret, waits, says when it fails, and shows the new secret once', async () => {
    routes.set(LIST, listOf(SOON));
    const answer = deferred();
    routes.set(`POST /api/admin/app-registrations/${SOON.clientId}/secret`, () => answer.promise);
    renderRow();
    const row = await openRow();
    fireEvent.click(within(await openMenu(row, SOON.name!)).getByRole('menuitem', { name: 'New secret…' }));
    const confirm = await screen.findByRole('dialog', { name: 'New secret' });
    expect(confirm).toHaveTextContent(
      'Issue a new secret for “Acme Copilot (test)”? The current one stops working now, and the 2 people who sign in with it cannot sign in until the new one is in Microsoft Copilot.',
    );
    fireEvent.click(within(confirm).getByRole('button', { name: 'New secret' }));
    // The confirm closes on its answer; the registration's line waits, its menu off.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New secret' })).toBeNull());
    expect(within(row).getByTestId('secret-line')).toHaveTextContent('Working…');
    // Read out, not only drawn: the dialog that had focus is gone.
    expect(within(row).getByTestId('secret-line')).toHaveAttribute('role', 'status');
    expect(within(row).getByRole('button', { name: `More actions for ${SOON.name}` })).toBeDisabled();
    await act(async () => answer.resolve(json({ error: 'x' }, 500)));
    expect(within(row).getByRole('alert')).toHaveTextContent('Could not do that. Try again.');
    expect(within(row).getByRole('button', { name: `More actions for ${SOON.name}` })).toBeEnabled();

    routes.set(`POST /api/admin/app-registrations/${SOON.clientId}/secret`, () =>
      json({ registration: { ...SOON, secretExpiresAt: at(365) }, secret: 'brand-new-secret' }),
    );
    fireEvent.click(within(await openMenu(row, SOON.name!)).getByRole('menuitem', { name: 'New secret…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'New secret' })).getByRole('button', { name: 'New secret' }));
    const secret = await screen.findByRole('dialog', { name: 'Save the secret for Acme Copilot (test) now' });
    expect(within(secret).getByText('brand-new-secret')).toBeInTheDocument();
    expect(within(secret).getByText(/^Not changed: Base URL, Client ID, endpoints, Scope/)).toBeInTheDocument();
    await waitFor(() => expect(within(secret).getByRole('button', { name: 'Copy client secret' })).toHaveFocus());
    expect(within(row).queryByRole('alert')).toBeNull();
  });

  it('does nothing when the confirm is cancelled', async () => {
    routes.set(LIST, listOf(SOON));
    renderRow();
    const row = await openRow();
    fireEvent.click(within(await openMenu(row, SOON.name!)).getByRole('menuitem', { name: 'New secret…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'New secret' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(authFetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
    expect(within(row).getByTestId('secret-line')).toHaveTextContent(/^Secret expires in 12 days/);
  });

  it('asks before removing, naming who signs in with it and when it was last used, and takes it off the list', async () => {
    routes.set(LIST, listOf(SOON, WELL));
    routes.set(`DELETE /api/admin/app-registrations/${WELL.clientId}`, () => json({ error: 'x' }, 500));
    renderRow();
    const row = await openRow();
    fireEvent.click(within(await openMenu(row, WELL.name!)).getByRole('menuitem', { name: 'Remove registration…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove registration' });
    expect(confirm.textContent).toMatch(
      /Remove “Helpdesk assistant”\? The 31 people who sign in with it lose access, and it cannot be brought back\. Last used (just now|\d+m ago)\./,
    );
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('Could not do that. Try again.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(row).getAllByTestId('app-registration')).toHaveLength(2);

    routes.set(`DELETE /api/admin/app-registrations/${WELL.clientId}`, () => json({ status: 'removed' }));
    fireEvent.click(within(await openMenu(row, WELL.name!)).getByRole('menuitem', { name: 'Remove registration…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Remove registration' })).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(within(row).getAllByTestId('app-registration')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(row).getAllByTestId('app-registration').map((li) => li.textContent)).toEqual([expect.stringContaining('Acme Copilot (test)')]);
  });

  it('drops an earlier extend’s “nothing to change in the agent” once a new secret replaces the secret', async () => {
    routes.set(LIST, listOf(EXPIRED));
    routes.set(`POST /api/admin/app-registrations/${EXPIRED.clientId}/extend`, () =>
      json({ registration: { ...EXPIRED, secretExpiresAt: at(365) } }),
    );
    routes.set(`POST /api/admin/app-registrations/${EXPIRED.clientId}/secret`, () =>
      json({ registration: { ...EXPIRED, secretExpiresAt: at(365) }, secret: 'replaced' }),
    );
    renderRow();
    const row = await openRow();
    fireEvent.click(await within(row).findByRole('button', { name: 'Extend 1 year' }));
    await waitFor(() => expect(within(row).getByTestId('secret-line')).toHaveTextContent(/nothing to change in the agent/));
    fireEvent.click(within(await openMenu(row, EXPIRED.name!)).getByRole('menuitem', { name: 'New secret…' }));
    const confirm = await screen.findByRole('dialog', { name: 'New secret' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'New secret' }));
    const secret = await screen.findByRole('dialog', { name: 'Save the secret for Acme Copilot now' });
    fireEvent.click(within(secret).getByRole('button', { name: 'Done: I’ve saved it' }));
    expect(within(row).getByTestId('secret-line').textContent).toMatch(/^Secret expires \w+ \d+, \d{4}$/);
  });

  it('keeps an app registered while the list is still loading: the list is read again', async () => {
    const made: AppRegistration = { ...WELL, clientId: 'id-early', name: 'Early bird', secretExpiresAt: at(365), people: 0, lastUsedAt: null };
    const first = deferred();
    routes.set(LIST, () => first.promise);
    routes.set('POST /api/admin/app-registrations', () => json({ registration: made, secret: 's' }, 201));
    renderRow();
    const row = await openRow();
    fireEvent.click(within(row).getByRole('button', { name: 'Register app' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register an app' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Early bird' } });
    // The second read sees the registration; the first, read before it, answers late.
    routes.set(LIST, listOf(made, WELL));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register' }));
    const secret = await screen.findByRole('dialog', { name: 'Save the secret for Early bird now' });
    fireEvent.click(within(secret).getByRole('button', { name: 'Done: I’ve saved it' }));
    await waitFor(() => expect(within(row).getAllByTestId('app-registration')).toHaveLength(2));
    await act(async () => first.resolve(json({ registrations: [WELL], setup: SETUP })));
    expect(within(row).getAllByTestId('app-registration')[0]).toHaveTextContent('Early bird');
  });

  it('moves a secret on to expired while the page stays open', async () => {
    const tick = vi.spyOn(window, 'setInterval');
    const goes = new Date(Date.now() + 90_000).toISOString();
    routes.set(LIST, listOf({ ...SOON, secretExpiresAt: goes }));
    renderRow();
    expect(await screen.findByTestId('row-status')).toHaveTextContent('Acme Copilot (test): secret expires today');
    const minute = tick.mock.calls.find(([, ms]) => ms === 60_000)![0] as () => void;
    vi.spyOn(Date, 'now').mockReturnValue(new Date(goes).getTime() + 1000);
    act(() => minute());
    expect(screen.getByTestId('row-status')).toHaveTextContent('Secret expired: Acme Copilot (test) fails for 2 people');
  });

  it('describes the confirmation by its message, worded for one person', async () => {
    routes.set(LIST, listOf({ ...WELL, people: 1 }));
    renderRow();
    const row = await openRow();
    fireEvent.click(within(await openMenu(row, WELL.name!)).getByRole('menuitem', { name: 'Remove registration…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove registration' });
    expect(confirm).toHaveAccessibleDescription(/^Remove “Helpdesk assistant” ?\? The 1 person who signs in with it loses access, and it cannot be brought back\./);
  });

  it('says nobody signs in yet when nobody does', async () => {
    const unused = { ...WELL, people: 0, lastUsedAt: null };
    routes.set(LIST, listOf(unused));
    renderRow();
    const row = await openRow();
    fireEvent.click(within(await openMenu(row, WELL.name!)).getByRole('menuitem', { name: 'Remove registration…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove registration' });
    expect(confirm).toHaveTextContent('Remove “Helpdesk assistant”? Nobody signs in with it yet, and it cannot be brought back.');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(await openMenu(row, WELL.name!)).getByRole('menuitem', { name: 'New secret…' }));
    expect(await screen.findByRole('dialog', { name: 'New secret' })).toHaveTextContent(
      'Issue a new secret for “Helpdesk assistant”? The current one stops working now. Put the new one in the agent.',
    );
  });
});

describe('who sees it', () => {
  it('is not on the page for a member, and its list is never asked for', () => {
    render(
      <AdminContext.Provider value={{ isAdmin: false } as AdminContextValue}>
        <DeploymentPage />
      </AdminContext.Provider>,
    );
    expect(screen.queryByText('App registrations')).toBeNull();
    expect(authFetchMock.mock.calls.filter(([url]) => String(url).includes('app-registrations'))).toEqual([]);
  });
});
