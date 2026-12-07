import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminContext, type AdminContextValue } from '../../../admin';
import { AppRegistryContext, EMPTY_REGISTRY, type AppRegistry } from '../../../../core/registry';

/**
 * The deployment settings page — first-run setup with a permanent address.
 * What is worth testing is the door itself: an admin gets the real form (with
 * the same fields the setup gate shows), a non-admin gets told this is not
 * theirs, and a failed status load offers a retry instead of a blank page.
 * The form's own behaviour is covered by the setup suite — same component.
 *
 * The setup module is driven at the network layer, not through its files: the
 * page asks for its status and the form saves the way they do in the app.
 * `server.status` and `server.save` answer those requests, one Response each;
 * anything else the page asks is answered 404.
 */

const server = vi.hoisted(() => ({
  status: vi.fn<() => Promise<Response>>(),
  save: vi.fn<() => Promise<Response>>(),
}));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  authFetch: vi.fn(async (input: RequestInfo | URL) => {
    if (input === '/api/setup/status') return server.status();
    if (input === '/api/setup/settings') return server.save();
    return new Response('{}', { status: 404 });
  }),
}));

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (body: unknown) => answer(200, body);

// The Marketplace section reads the registration state on mount, and the
// credentials only once its drawer opens — the count is asserted below.
const facadeMock = vi.hoisted(() => ({
  fetchGitHubFacade: vi.fn(async () => ({
    host: 'kb.test', appId: '123456', clientId: 'Iv1.x', clientSecret: 's', webhookSecret: 'w',
    privateKeyPem: 'p', marketplaceUrl: 'https://kb.test/git/marketplace.git', createdAt: 0, rotatedAt: null,
  })),
  rotateGitHubFacade: vi.fn(),
  fetchMarketplaceRegistration: vi.fn(async () => false),
  setMarketplaceRegistration: vi.fn(),
}));
vi.mock('../../services/github-facade.api', () => facadeMock);

import { DeploymentPage } from '../DeploymentPage';
import { saveButton, findSaveButton } from '../../../../__tests__/save-button';

function admin(isAdmin: boolean): AdminContextValue {
  return { isAdmin } as AdminContextValue;
}

/** A settled status: setup is COMPLETE — this page exists for exactly then. */
const COMPLETE_STATUS = {
  complete: true,
  awaitingRestart: false,
  isAdmin: true,
  settings: [
    { key: 'kbRepoUrl', section: 'knowledge-base', source: 'saved', value: 'https://git.example.com/kb.git' },
    { key: 'oidcIssuerUrl', section: 'sign-in', source: 'saved', value: '' },
    { key: 'oidcClientId', section: 'sign-in', source: 'saved', value: '' },
    { key: 'oidcClientSecret', section: 'sign-in', source: 'saved', value: '' },
  ],
};

function renderPage(value: AdminContextValue, registry: AppRegistry = EMPTY_REGISTRY) {
  return render(
    <AppRegistryContext.Provider value={registry}>
      <AdminContext.Provider value={value}>
        <DeploymentPage />
      </AdminContext.Provider>
    </AppRegistryContext.Provider>,
  );
}

/** What a distribution would put at the foot of the page. */
function WorkspacePanel() {
  return <section aria-label="Workspace">Delete this workspace</section>;
}
const WITH_PANEL: AppRegistry = { ...EMPTY_REGISTRY, deploymentPanel: WorkspacePanel };

describe('DeploymentPage', () => {
  beforeEach(() => {
    server.status.mockReset();
    server.status.mockImplementation(async () => ok(COMPLETE_STATUS));
    server.save.mockReset();
  });

  it('shows whether the single sign-on configuration is verified', async () => {
    server.status.mockImplementation(async () => ok({ ...COMPLETE_STATUS, oidcVerification: 'unverified' }));
    renderPage(admin(true));
    expect(await screen.findByTestId('oidc-verification')).toHaveTextContent(
      'Unverified — sign in once to confirm',
    );
    expect(screen.getByRole('button', { name: 'Test sign-in configuration' })).toBeInTheDocument();
  });

  it('shows the setup form to an admin — AFTER setup is complete', async () => {
    renderPage(admin(true));
    // The single-sign-on fields are reachable again: the whole point of the page.
    expect(await screen.findByText('Provider address')).toBeInTheDocument();
    // And the same redirect-URI helper the setup screen shows.
    expect(screen.getByText(/api\/auth\/oidc\/callback/)).toBeInTheDocument();
    // Post-setup only: the caution against repointing a LIVE deployment at a
    // different repository (first-run has nothing to lose yet).
    expect(
      screen.getByText(/Only change this if the same repository was moved or renamed/),
    ).toBeInTheDocument();
  });

  /**
   * The settings host of the Marketplace section: the same section the first
   * run shows, here without "Optional" (there is nothing to skip past), and
   * with its credentials still waiting for the drawer.
   */
  it('renders the Marketplace section below the form, credentials unfetched until opened', async () => {
    facadeMock.fetchGitHubFacade.mockClear();
    renderPage(admin(true));
    const section = await screen.findByTestId('marketplace-deployment-section');
    expect(section).toHaveAttribute('id', 'marketplace');
    expect(screen.getByRole('group', { name: 'Marketplace' })).toBe(section);
    expect(screen.getByText('Register this deployment with your Claude organization')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    // A row after the form's rows, and outside every form: no Save sends it.
    const save = saveButton();
    expect(save.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.closest('form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save and continue' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Mark as registered' })).toBeInTheDocument();
    expect(facadeMock.fetchGitHubFacade).not.toHaveBeenCalled();
  });

  /**
   * The distribution's slot: what a deployment is beyond its settings (a
   * hosted workspace's plan, its deletion) is not core's to know, so the page
   * gives it a place and nothing more.
   */
  it('renders the distribution panel last on the page, after the form and its save button', async () => {
    renderPage(admin(true), WITH_PANEL);
    const panel = await screen.findByRole('region', { name: 'Workspace' });
    const save = await findSaveButton();
    expect(save.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('deployment-panel')).toContainElement(panel);
  });

  it('keeps the distribution panel when the settings cannot be loaded', async () => {
    server.status.mockImplementationOnce(async () => answer(500, { error: 'down' }));
    renderPage(admin(true), WITH_PANEL);
    expect(await screen.findByText(/Couldn't load the deployment settings/)).toBeInTheDocument();
    // A way out of the deployment must not depend on its settings being readable.
    expect(screen.getByRole('region', { name: 'Workspace' })).toBeInTheDocument();
  });

  it('shows the distribution panel to admins only, and nothing in its place without one', async () => {
    renderPage(admin(false), WITH_PANEL);
    expect(screen.getByText(/Admins only/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Workspace' })).toBeNull();
    expect(screen.queryByTestId('deployment-panel')).toBeNull();
  });

  it('ends with the form when no distribution panel is registered', async () => {
    renderPage(admin(true));
    await screen.findByText('Provider address');
    expect(screen.queryByTestId('deployment-panel')).toBeNull();
  });

  /**
   * The other direction of the same independence: the panel is code core did
   * not write, and a throw in it must cost the panel's own place, not the
   * form an admin came here to use.
   */
  it('keeps the settings form when the distribution panel throws, and says so in its place', async () => {
    function BrokenPanel(): never {
      throw new Error('the distribution has a bug');
    }
    // React reports a caught render error on the console, and so does the
    // boundary; both are expected here and neither belongs in the run's output.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      renderPage(admin(true), { ...EMPTY_REGISTRY, deploymentPanel: BrokenPanel });
      expect(await screen.findByText('Provider address')).toBeInTheDocument();
      expect(saveButton()).toBeInTheDocument();
      const slot = screen.getByTestId('deployment-panel');
      expect(slot).toHaveTextContent(/workspace panel couldn.t be shown/);
      expect(slot).toHaveTextContent(/rest of this page is unaffected/);
      expect(quiet).toHaveBeenCalled();
    } finally {
      quiet.mockRestore();
    }
  });

  it('tells a non-admin this is not theirs, and never fetches the settings', () => {
    renderPage(admin(false));
    expect(screen.getByText(/Admins only/)).toBeInTheDocument();
    expect(screen.queryByText('Provider address')).toBeNull();
    expect(screen.queryByTestId('marketplace-deployment-section')).toBeNull();
    // Never fetched, not merely never rendered: the page already told them
    // this is not theirs, so a request nothing renders is pure noise.
    expect(server.status).not.toHaveBeenCalled();
  });

  it('a failed refresh after an awaiting-restart save keeps the form AND the notice', async () => {
    // The save landed; only the follow-up status fetch died. The page must
    // not trade the confirmation of what was saved for a load error — the
    // form stays mounted with its restart notice, and the banner above it
    // says "refresh", not "load", with a retry.
    server.save.mockImplementation(async () =>
      ok({ restartRequired: true, complete: false, awaitingRestart: true, settings: COMPLETE_STATUS.settings }),
    );
    renderPage(admin(true));
    await screen.findByText('Provider address');
    server.status.mockImplementationOnce(async () => answer(500, { error: 'down' }));

    // A row's Save sends an edit: there has to be one.
    fireEvent.change(screen.getByLabelText('Provider address'), { target: { value: 'https://login.example.com' } });
    fireEvent.click(saveButton('Single sign-on'));

    expect(await screen.findByText(/needs a restart/)).toBeInTheDocument();
    expect(await screen.findByText(/Couldn't refresh the deployment settings/)).toBeInTheDocument();
    // Still the form, not a blank page: the last good settings render on.
    expect(screen.getByText('Provider address')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('an out-of-date status answer cannot bring back a failure a retry cleared', async () => {
    const WRITE_REFUSED = { kind: 'write-refused' as const, cause: 'Grant the token push access, then retry.' };
    const FAILED = { ...COMPLETE_STATUS, complete: false, kbInit: WRITE_REFUSED };
    server.status.mockImplementationOnce(async () => ok(FAILED));
    renderPage(admin(true));
    await screen.findByTestId('kb-init-failure');

    // The refresh after a failed save is slow to answer…
    let answerStale!: (s: Response) => void;
    server.status.mockImplementationOnce(() => new Promise((r) => (answerStale = r)));
    server.save.mockImplementationOnce(async () => answer(500, { kbInit: WRITE_REFUSED }));
    fireEvent.change(screen.getByLabelText('Provider address'), { target: { value: 'https://login.example.com' } });
    fireEvent.click(saveButton('Single sign-on'));
    await waitFor(() => expect(server.status).toHaveBeenCalledTimes(2));

    // …a retry succeeds meanwhile, and its refresh answers first.
    server.status.mockImplementationOnce(async () => ok(COMPLETE_STATUS));
    server.save.mockImplementationOnce(async () => ok({ ...COMPLETE_STATUS, restartRequired: false }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry initialization' }));
    await waitFor(() => expect(server.status).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId('kb-init-failure')).toBeNull());

    await act(async () => answerStale(ok(FAILED)));
    expect(screen.queryByTestId('kb-init-failure')).toBeNull();
  });

  it('offers a retry when the status cannot be loaded, and the retry fetches again', async () => {
    server.status.mockImplementationOnce(async () => answer(500, { error: 'down' }));
    renderPage(admin(true));
    expect(await screen.findByText(/Couldn't load the deployment settings/)).toBeInTheDocument();
    expect(server.status).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.status).toHaveBeenCalledTimes(2));
    // The second answer (the beforeEach default) is the real settings.
    expect(await screen.findByText('Provider address')).toBeInTheDocument();
  });
});
