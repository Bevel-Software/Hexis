import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ConnectPending } from '../../services/connect.api';
import { ConnectToolsPage } from '../ConnectToolsPage';
import { TOOL_CREDENTIALS_STALE_EVENT } from '../../../../core/events';

/**
 * What this page owes the Library.
 *
 * The page sits inside Skills & Tools (`/skills-and-tools/connect`), under the
 * Library's provider, yet it does not call that provider: a key entered here
 * is ANNOUNCED, the one rule every writing surface in the app follows, and the
 * provider — the one behind the sidebar's setup reminder — picks it up. The
 * rest of the page's behaviour (the agent-connect mode, the Finish button) is
 * not what these tests are about.
 */

const connectMock = vi.hoisted(() => ({
  getConnectPending: vi.fn(),
  startToolOAuth: vi.fn(),
  getMcpOAuthRequest: vi.fn(),
  completeMcpOAuth: vi.fn(),
}));
vi.mock('../../services/connect.api', () => connectMock);

const varsMock = vi.hoisted(() => ({
  setUserVar: vi.fn(),
  setAdminVar: vi.fn(),
  deleteUserVar: vi.fn(),
  setOAuthClientSecret: vi.fn(),
  checkToolConnection: vi.fn(),
}));
vi.mock('../../services/tool-secrets.api', () => varsMock);
vi.mock('../../services/secrets.api', () => ({ startOAuth: vi.fn() }));

/** One tool, one per-user key, configured or not. */
function pending(configured: boolean): ConnectPending {
  return {
    tools: [
      {
        slug: 'heyreach',
        name: 'heyreach',
        path: 'Plugins/GTM/heyreach.tool',
        type: 'inline',
        canWrite: false,
        variables: [
          { name: 'API_KEY', label: null, key: 'heyreach_API_KEY', scope: 'user', configured, ownerOnly: false },
        ],
      },
    ],
    oauth: [],
    toolOAuth: [],
  };
}

/** The same tool holding two saved keys — a wipe is then two round-trips. */
function pendingPair(): ConnectPending {
  const one = pending(true);
  one.tools[0].variables.push({
    name: 'API_SECRET',
    label: null,
    key: 'heyreach_API_SECRET',
    scope: 'user',
    configured: true,
    ownerOnly: false,
  });
  return one;
}

const heard = vi.fn();

/** The router starts where each test put the window, as the browser's would. */
function renderPage() {
  return render(
    <MemoryRouter initialEntries={[window.location.pathname + window.location.search + window.location.hash]}>
      <ConnectToolsPage />
    </MemoryRouter>,
  );
}

describe('ConnectToolsPage: telling the Library a credential landed', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/skills-and-tools/connect');
    sessionStorage.clear();
    heard.mockReset();
    connectMock.getConnectPending.mockReset().mockResolvedValue(pending(false));
    connectMock.getMcpOAuthRequest.mockReset();
    varsMock.setUserVar.mockReset().mockResolvedValue(undefined);
    varsMock.deleteUserVar.mockReset().mockResolvedValue(undefined);
    // Reset, not clear: a test that forgets to state what its probe answers
    // must not inherit its neighbour's implementation and pass by accident.
    varsMock.checkToolConnection.mockReset();
    window.addEventListener(TOOL_CREDENTIALS_STALE_EVENT, heard);
  });
  afterEach(() => window.removeEventListener(TOOL_CREDENTIALS_STALE_EVENT, heard));

  // An unconfigured tool is INCLUDED to begin with — its key fields are there
  // on arrival, because the page is reached from a banner saying it needs one.

  it('announces a saved key', async () => {
    renderPage();

    fireEvent.change(await screen.findByLabelText('API_KEY value'), { target: { value: 'k' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
  });

  it('announces the wipe behind unticking a configured tool', async () => {
    // Skipping a tool is a DELETE — the tool must not register for the agent —
    // so the Library's "needs setup" is wrong from the moment it lands.
    connectMock.getConnectPending.mockResolvedValue(pending(true));
    renderPage();

    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Skip this tool (removes your saved keys and sign-ins for it)',
      }),
    );

    await waitFor(() => expect(varsMock.deleteUserVar).toHaveBeenCalledWith('heyreach', 'API_KEY', null));
    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
  });

  it('announces an OAuth return, and consumes the fragment', async () => {
    window.history.replaceState(null, '', '/skills-and-tools/connect#authorized');
    renderPage();

    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(window.location.hash).toBe('');
  });

  it('announces a failed OAuth return too, and consumes that fragment', async () => {
    // A refused sign-in is still news: the provider may have revoked what was
    // there, and the Library's copy predates the browser leaving either way.
    window.history.replaceState(null, '', '/skills-and-tools/connect#error=Nope.');
    renderPage();

    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(window.location.hash).toBe('');
  });

  it('announces a wipe that failed halfway — the first key really is gone', async () => {
    connectMock.getConnectPending.mockResolvedValue(pendingPair());
    varsMock.deleteUserVar
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Nope.'));
    renderPage();

    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Skip this tool (removes your saved keys and sign-ins for it)',
      }),
    );

    // Both keys were attempted; only the first one actually went.
    await waitFor(() => expect(varsMock.deleteUserVar).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
  });

  it('announces nothing when the very first delete of a wipe fails', async () => {
    connectMock.getConnectPending.mockResolvedValue(pending(true));
    varsMock.deleteUserVar.mockRejectedValue(new Error('Nope.'));
    renderPage();

    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Skip this tool (removes your saved keys and sign-ins for it)',
      }),
    );

    expect(await screen.findByText('Nope.')).toBeInTheDocument();
    expect(heard).not.toHaveBeenCalled();
  });

  it('announces nothing when the save fails', async () => {
    varsMock.setUserVar.mockRejectedValue(new Error('Nope.'));
    renderPage();

    fireEvent.change(await screen.findByLabelText('API_KEY value'), { target: { value: 'k' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Nope.')).toBeInTheDocument();
    expect(heard).not.toHaveBeenCalled();
  });

  /**
   * What the provider makes of the key that was just typed here.
   *
   * This page used to store a value and stop. A tester saved a deliberately
   * invalid key and the row answered `Key saved` — true, and useless: the
   * provider had already refused it and nothing said so until an agent tripped
   * over the tool hours later, by which time the key was no longer to hand and
   * nobody remembered typing it.
   *
   * Asserted through the ROW, not the hook: what matters is that the person
   * looking at the field they just filled can see the answer beside it.
   */
  describe('the saved key is probed', () => {
    const saveKey = async (secret = 'k') => {
      renderPage();
      fireEvent.change(await screen.findByLabelText('API_KEY value'), {
        target: { value: secret },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };

    it('shows the quiet connected state when the provider accepts it', async () => {
      varsMock.checkToolConnection.mockResolvedValue({
        status: 'ok',
        detail: null,
        checkedAt: new Date().toISOString(),
      });

      await saveKey();

      const row = await screen.findByTestId('saved-key-probe');
      expect(row).toHaveTextContent('Connected');
      expect(row).toHaveAttribute('data-probe-state', 'connected');
      // The probe is the tool's, by slug — the row is only where the answer lands.
      expect(varsMock.checkToolConnection).toHaveBeenCalledWith('heyreach', null);
      // Quiet: a working tool needs nobody.
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it("shows the provider's own status text when it rejects it", async () => {
      varsMock.checkToolConnection.mockResolvedValue({
        status: 'failed',
        detail: '401 Unauthorized: bad credentials',
        checkedAt: new Date().toISOString(),
      });

      await saveKey();

      // `alert`, not `status`: this is the one outcome that needs a person, and
      // the person is still here holding the key.
      const row = await screen.findByTestId('saved-key-probe');
      expect(row).toHaveAttribute('data-probe-state', 'rejected');
      expect(row).toHaveTextContent('401 Unauthorized: bad credentials');
      expect(row).toHaveAttribute('role', 'alert');
    });

    it('says Unverified, and why, when the manual defines no health check', async () => {
      varsMock.checkToolConnection.mockResolvedValue({
        status: 'unverifiable',
        detail: "This tool doesn't offer a way to test its connection.",
        checkedAt: new Date().toISOString(),
      });

      await saveKey();

      const row = await screen.findByTestId('saved-key-probe');
      expect(row).toHaveAttribute('data-probe-state', 'unverified');
      expect(row).toHaveTextContent('Unverified');
      // The one-line explanation is ON THE PAGE, not hidden in a title.
      expect(row).toHaveTextContent("This tool doesn't offer a way to test its connection.");
      // It needs nobody, so it does not shout.
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says the check could not run — not that the key is wrong — when the probe fails', async () => {
      // Our own network trouble is not evidence about someone else's credential.
      varsMock.checkToolConnection.mockRejectedValue(new Error('Network down'));

      await saveKey();

      const row = await screen.findByTestId('saved-key-probe');
      expect(row).toHaveAttribute('data-probe-state', 'unreachable');
      expect(row).toHaveTextContent('Saved, but not tested.');
      expect(row).toHaveTextContent('Network down');
      expect(row).not.toHaveTextContent('Not working');
    });

    it('stores the value first: a probe that never answers never blocks the save', async () => {
      varsMock.checkToolConnection.mockReturnValue(new Promise(() => {}));

      await saveKey('k');

      // Stored, announced, and the field emptied — all while the probe hangs.
      await waitFor(() => expect(varsMock.setUserVar).toHaveBeenCalledWith('heyreach', 'API_KEY', 'k', null, null));
      await waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByLabelText('API_KEY value')).toHaveValue(''),
      );
      expect(await screen.findByTestId('saved-key-probe')).toHaveAttribute(
        'data-probe-state',
        'checking',
      );
    });

    it('moves the one answer to whichever key was saved last', async () => {
      // A probe is a call carrying the tool's WHOLE credential set, not a test
      // of one `${VAR}`. Leaving the first row's "Connected" up after the
      // second row changed those credentials would rebuild the stale claim
      // this ticket exists to remove, one level down.
      connectMock.getConnectPending.mockResolvedValue(pendingPair());
      varsMock.checkToolConnection.mockResolvedValue({
        status: 'ok',
        detail: null,
        checkedAt: new Date().toISOString(),
      });
      renderPage();

      const rowOf = (name: string) =>
        screen.getByLabelText(`${name} value`).closest('li') as HTMLElement;

      fireEvent.change(await screen.findByLabelText('API_KEY value'), { target: { value: 'a' } });
      fireEvent.click(within(rowOf('API_KEY')).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(within(rowOf('API_KEY')).getByTestId('saved-key-probe')).toHaveTextContent(
          'Connected',
        ),
      );

      fireEvent.change(screen.getByLabelText('API_SECRET value'), { target: { value: 'b' } });
      fireEvent.click(within(rowOf('API_SECRET')).getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(within(rowOf('API_SECRET')).getByTestId('saved-key-probe')).toBeInTheDocument(),
      );
      // One answer on the page, and it is on the row that asked for it.
      expect(screen.getAllByTestId('saved-key-probe')).toHaveLength(1);
      expect(within(rowOf('API_KEY')).queryByTestId('saved-key-probe')).toBeNull();
    });

    it('never repeats the submitted secret, whatever the probe says', async () => {
      const secret = 'sk-live-DO-NOT-ECHO-4242';
      varsMock.checkToolConnection.mockResolvedValue({
        status: 'failed',
        detail: 'The API key you supplied was rejected.',
        checkedAt: new Date().toISOString(),
      });

      await saveKey(secret);

      await screen.findByTestId('saved-key-probe');
      // The FIELD first, checked as a field. A controlled input's value lives
      // on the DOM property — neither `textContent` nor the serialized
      // `innerHTML` carries it — so a password box still holding the key would
      // pass both document-level checks below while sitting in plain sight of
      // the next person at the desk, and of anything that reads the form.
      expect(screen.getByLabelText('API_KEY value')).toHaveValue('');
      // Then the whole document, for every other way it could have escaped:
      // the verdict line, a title attribute, an error banner quoting a request.
      expect(document.body.textContent).not.toContain(secret);
      expect(document.body.innerHTML).not.toContain(secret);
    });
  });

  /**
   * A LIST load is an answer about the tools, and answers arrive out of order.
   *
   * Every save starts one, and the page had no way to tell a fresh answer from
   * a late one — so the row a person had just filled in could flip back to
   * `Needs a key` on the strength of a request that left before they typed it.
   * The same newest-wins rule the probe follows, for the same reason.
   */
  describe('a late list load cannot undo a newer one', () => {
    beforeEach(() => {
      varsMock.checkToolConnection.mockResolvedValue({
        status: 'ok',
        detail: null,
        checkedAt: new Date().toISOString(),
      });
    });

    const save = async (value: string) => {
      fireEvent.change(await screen.findByLabelText('API_KEY value'), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };

    it('shows the newest list even when an older load answers last', async () => {
      /** Each load after the first is held open, so the order is ours to pick. */
      const held: ((p: ConnectPending) => void)[] = [];
      connectMock.getConnectPending
        .mockReset()
        .mockResolvedValueOnce(pending(false))
        .mockImplementation(() => new Promise<ConnectPending>((resolve) => held.push(resolve)));

      renderPage();
      await save('a');
      await waitFor(() => expect(held).toHaveLength(1));
      await save('b');
      await waitFor(() => expect(held).toHaveLength(2));

      // The newer load lands first, then the one that left before the key was
      // typed — the shape of the bug, which no amount of retrying fixes.
      held[1](pending(true));
      await screen.findByText('Set');
      held[0](pending(false));

      await waitFor(() => expect(screen.getByText('Set')).toBeInTheDocument());
      expect(screen.queryByText('Needs a key')).toBeNull();
    });

    it('keeps a verdict on the row when the header Refresh is pressed', async () => {
      // The loud refresh dropped the page to "Loading…", unmounting the row
      // that holds the only copy of the probe's answer. Nothing persists a
      // verdict, so the answer was simply gone — and pressing Refresh is
      // exactly what someone does while waiting for one.
      //
      // Every load after the first reports the key as SET, which is what the
      // server actually says once a save has landed. Feeding the pre-save list
      // back instead would leave the badge reading `Needs a key` under a
      // verdict reading `Connected` — a contradiction the real flow never
      // produces, and not a state worth pinning a test to.
      connectMock.getConnectPending
        .mockReset()
        .mockResolvedValueOnce(pending(false))
        .mockResolvedValue(pending(true));
      renderPage();
      await save('a');
      expect(await screen.findByTestId('saved-key-probe')).toHaveTextContent('Connected');

      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

      await waitFor(() => expect(connectMock.getConnectPending).toHaveBeenCalledTimes(3));
      expect(screen.queryByText('Loading…')).toBeNull();
      // The row is coherent: the badge agrees with the verdict beneath it.
      expect(screen.getByText('Set')).toBeInTheDocument();
      expect(screen.getByTestId('saved-key-probe')).toHaveTextContent('Connected');
      // Survived, not re-asked — a refresh is not a reason to call the provider.
      expect(varsMock.checkToolConnection).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ConnectToolsPage: inside Skills & Tools', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/skills-and-tools/connect');
    sessionStorage.clear();
    connectMock.getConnectPending.mockReset().mockResolvedValue(pending(false));
    connectMock.getMcpOAuthRequest.mockReset();
    connectMock.completeMcpOAuth.mockReset();
  });

  // The link existed because the page had no other way back. The sidebar and
  // the selected tab are that way now, as on every Skills & Tools page.
  it('carries no back link of its own', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Connect your tools' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Refresh/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Skills & tools/i })).toBeNull();
    expect(screen.queryByText(/‹/)).toBeNull();
  });

  // The page scrolls as a document inside the Skills & Tools pane, so the
  // title and Refresh would leave the screen on a long list — unless the
  // header sticks to the top of that pane, which it does. jsdom lays nothing
  // out, so what is pinned here is the mechanism: the header is sticky at
  // the top, and the page keeps no scroller of its own that would take the
  // header away from the pane's.
  it('keeps its title and Refresh in reach on a long list: the header sticks to the top of the pane', async () => {
    renderPage();
    const heading = await screen.findByRole('heading', { name: 'Connect your tools' });
    const header = heading.closest('header')!;
    expect(header).toHaveClass('sticky', 'top-0');
    expect(within(header).getByRole('button', { name: /Refresh/ })).toBeInTheDocument();
    // Neither the page's root nor its content carries a scroll region: the
    // layout's pane scrolls, and the sticky header sticks to it.
    const root = header.parentElement!;
    expect(root.className).not.toMatch(/overflow-y-auto|h-full/);
    for (const el of root.querySelectorAll('div')) {
      expect(el.className).not.toMatch(/overflow-y-auto/);
    }
  });

  it('shows a sign-in that came back to it', async () => {
    window.history.replaceState(null, '', '/skills-and-tools/connect?from=agent#authorized=1');
    renderPage();
    await screen.findByLabelText('API_KEY value');
    expect(
      screen.getByText('Signed in. You can go back to your agent and try again.'),
    ).toBeInTheDocument();
    // The fragment is consumed; the address and its query stay.
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/skills-and-tools/connect?from=agent',
    );
  });

  // The page's first load answers right after the fragment is read, and a
  // successful load clears the page's error — which used to wipe a refusal
  // before anyone saw it. Waiting for the list proves the load has landed.
  it('shows a refused sign-in that came back to it, after the list has loaded', async () => {
    window.history.replaceState(null, '', '/skills-and-tools/connect#error=The%20provider%20said%20no.');
    renderPage();
    await screen.findByLabelText('API_KEY value');
    expect(screen.getByRole('alert')).toHaveTextContent('The provider said no.');
    expect(window.location.hash).toBe('');
  });

  it('says the sign-in failed when the refusal carries no reason', async () => {
    window.history.replaceState(null, '', '/skills-and-tools/connect#error=');
    renderPage();
    await screen.findByLabelText('API_KEY value');
    expect(screen.getByRole('alert')).toHaveTextContent('Authorization failed.');
  });

  it('keeps agent-connect mode: the per-tool include/skip control, and Finish back to the agent', async () => {
    window.history.replaceState(null, '', '/skills-and-tools/connect?oauth=signed-state');
    connectMock.getMcpOAuthRequest.mockResolvedValue({ clientName: 'Claude', scope: null, resource: null });
    connectMock.completeMcpOAuth.mockResolvedValue('/agent-callback?code=abc');
    renderPage();

    expect(
      await screen.findByRole('checkbox', {
        name: 'Skip this tool (removes your saved keys and sign-ins for it)',
      }),
    ).toBeInTheDocument();
    const finish = await screen.findByRole('button', { name: 'Finish & return to your agent' });

    // jsdom does not navigate, so hold the address in a plain object for the
    // click: what Finish writes to it is where the browser would have gone.
    const realLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...realLocation, href: realLocation.href },
    });
    try {
      fireEvent.click(finish);
      await waitFor(() => expect(window.location.href).toBe('/agent-callback?code=abc'));
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
    }
    // Nothing chosen: the connection is made as Everything, exactly as before.
    expect(connectMock.completeMcpOAuth).toHaveBeenCalledWith('signed-state', null);
    expect(connectMock.getMcpOAuthRequest).toHaveBeenCalledWith('signed-state');
  });

  describe('"Connect as"', () => {
    const OPS = { id: 'ops', name: 'ops', description: 'Watches the dashboards.', address: 'ops@agent.hexis', unavailable: null };

    /** Click Finish with the address held, as above; resolves once the browser would have left. */
    async function finish() {
      const realLocation = window.location;
      Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, href: realLocation.href } });
      try {
        fireEvent.click(await screen.findByRole('button', { name: 'Finish & return to your agent' }));
        await waitFor(() => expect(window.location.href).toBe('/agent-callback?code=abc'));
      } finally {
        Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
      }
    }

    /** Whom each list load was for: the bot the page acted for when it asked, or null for the person. */
    let loadedFor: (string | null)[] = [];

    /** Pick a row of the "Connect as" dropdown: open it, then click the row. */
    async function connectAs(name: RegExp) {
      fireEvent.click(await screen.findByRole('combobox', { name: 'Connect as' }));
      fireEvent.click(await screen.findByRole('option', { name }));
    }

    beforeEach(() => {
      window.history.replaceState(null, '', '/skills-and-tools/connect?oauth=signed-state');
      connectMock.getMcpOAuthRequest.mockResolvedValue({ clientName: 'Claude', scope: null, resource: null, bots: [OPS] });
      connectMock.completeMcpOAuth.mockResolvedValue('/agent-callback?code=abc');
      loadedFor = [];
      const answer = connectMock.getConnectPending.getMockImplementation();
      connectMock.getConnectPending.mockImplementation(async (...args: unknown[]) => {
        loadedFor.push((args[0] as string | null | undefined) ?? null);
        return answer ? answer(...(args as [])) : pending(false);
      });
    });

    it('offers Myself, selected, before the person approves, and each bot by name with its description', async () => {
      renderPage();
      const group = await screen.findByRole('group', { name: 'Connect as' });
      const box = within(group).getByRole('combobox', { name: 'Connect as' });
      expect(box).toHaveTextContent(/^Myself/);
      fireEvent.click(box);
      expect(within(group).getByRole('option', { name: /Myself/ })).toHaveAttribute('aria-selected', 'true');
      expect(await within(group).findByRole('option', { name: /ops.*Bot · Watches the dashboards\./ })).toHaveAttribute('aria-selected', 'false');
    });

    it('asks nothing when there is no bot to connect as: the connection is the person\'s, as it always was', async () => {
      connectMock.getMcpOAuthRequest.mockResolvedValue({ clientName: 'Claude', scope: null, resource: null, bots: [] });
      renderPage();
      await finish();
      expect(screen.queryByRole('group', { name: 'Connect as' })).toBeNull();
      expect(connectMock.completeMcpOAuth).toHaveBeenCalledWith('signed-state', null);
    });

    it('says when the bots could not be loaded, and approves Myself only once that is confirmed', async () => {
      connectMock.getMcpOAuthRequest.mockResolvedValue({ clientName: 'Claude', scope: null, resource: null, bots: [], botsUnavailable: true });
      renderPage();
      expect(await screen.findByRole('alert')).toHaveTextContent(/bots couldn't be loaded/);
      expect(screen.getByRole('button', { name: 'Finish & return to your agent' })).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Connect as Myself anyway' }));
      await finish();
      expect(connectMock.completeMcpOAuth).toHaveBeenCalledWith('signed-state', null);
    });

    it('keeps Finish disabled until the bots on offer have answered', async () => {
      let answer!: (r: unknown) => void;
      connectMock.getMcpOAuthRequest.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      renderPage();
      const finishButton = await screen.findByRole('button', { name: 'Finish & return to your agent' });
      expect(finishButton).toBeDisabled();
      await act(async () => answer({ clientName: 'Claude', scope: null, resource: null, bots: [OPS] }));
      expect(finishButton).toBeEnabled();
    });

    it('approving with a bot picked connects as that bot', async () => {
      renderPage();
      await connectAs(/ops/);
      await finish();
      expect(connectMock.completeMcpOAuth).toHaveBeenCalledWith('signed-state', 'ops');
    });

    it('lists the bot\'s tools and sign-ins for the chosen bot, quietly, and the person\'s again for Myself', async () => {
      renderPage();
      await screen.findByLabelText('API_KEY value');
      expect(loadedFor.at(-1)).toBeNull();
      connectMock.getConnectPending.mockImplementation(async (bot?: string | null) => {
        loadedFor.push(bot ?? null);
        return { tools: [], oauth: [], toolOAuth: [] };
      });
      await connectAs(/ops/);
      await waitFor(() => expect(loadedFor.at(-1)).toBe('ops'));
      expect(await screen.findByRole('status')).toHaveTextContent(/none of the tools the bot ops may reach/);
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
      connectMock.getConnectPending.mockImplementation(async (bot?: string | null) => {
        loadedFor.push(bot ?? null);
        return pending(false);
      });
      await connectAs(/Myself/);
      await waitFor(() => expect(loadedFor.at(-1)).toBeNull());
      await screen.findByLabelText('API_KEY value');
    });

    it('keeps the choice across a tool sign-in\'s round-trip, and a new authorization starts at Myself', async () => {
      const first = renderPage();
      await connectAs(/ops/);
      first.unmount();
      window.history.replaceState(null, '', '/skills-and-tools/connect');
      const back = renderPage();
      expect(await screen.findByRole('combobox', { name: 'Connect as' })).toHaveTextContent(/^ops/);
      await waitFor(() => expect(loadedFor.at(-1)).toBe('ops'));
      back.unmount();
      window.history.replaceState(null, '', '/skills-and-tools/connect?oauth=another-state');
      renderPage();
      expect(await screen.findByRole('combobox', { name: 'Connect as' })).toHaveTextContent(/^Myself/);
    });
    it('while a newly chosen identity\'s list is on its way, the rows on screen still act for whom they were listed for', async () => {
      varsMock.setUserVar.mockReset().mockResolvedValue(undefined);
      connectMock.getConnectPending.mockImplementation(async (bot?: string | null) => {
        loadedFor.push(bot ?? null);
        // The bot's list never arrives in this test.
        if (bot) return new Promise(() => {});
        return pending(false);
      });
      renderPage();
      await screen.findByLabelText('API_KEY value');
      await connectAs(/ops/);
      await waitFor(() => expect(loadedFor.at(-1)).toBe('ops'));
      // The person's rows are still on screen: a save there is the person's.
      fireEvent.change(screen.getByLabelText('API_KEY value'), { target: { value: 'k' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(varsMock.setUserVar).toHaveBeenCalledWith('heyreach', 'API_KEY', 'k', null, null));
    });
  });

  describe('opened for a bot by a link naming it', () => {
    it('acts for that bot while it is open, and for the person again once it leaves', async () => {
      varsMock.setUserVar.mockReset().mockResolvedValue(undefined);
      varsMock.checkToolConnection.mockReset().mockResolvedValue({ status: 'ok', checkedAt: '2026-11-22T00:00:00Z' });
      window.history.replaceState(null, '', '/skills-and-tools/connect?bot=ops');
      const seen: (string | null)[] = [];
      connectMock.getConnectPending.mockImplementation(async (bot?: string | null) => {
        seen.push(bot ?? null);
        return pending(false);
      });
      const page = renderPage();
      await screen.findByLabelText('API_KEY value');
      expect(seen[0]).toBe('ops');
      expect(screen.getByText(/the bot ops may reach/)).toBeInTheDocument();
      // A key saved here is the bot's, and so is the probe that follows it.
      fireEvent.change(screen.getByLabelText('API_KEY value'), { target: { value: 'k' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(varsMock.setUserVar).toHaveBeenCalledWith('heyreach', 'API_KEY', 'k', null, 'ops'));
      await waitFor(() => expect(varsMock.checkToolConnection).toHaveBeenCalledWith('heyreach', 'ops'));
      page.unmount();

      // Opened again without the bot, the page is the person's: every list
      // load and every credential call after it acts for the person.
      window.history.replaceState(null, '', '/skills-and-tools/connect');
      seen.length = 0;
      varsMock.setUserVar.mockClear();
      varsMock.checkToolConnection.mockClear();
      renderPage();
      await screen.findByLabelText('API_KEY value');
      expect(seen).toEqual([null]);
      expect(screen.queryByText(/the bot ops/)).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('API_KEY value'), { target: { value: 'k2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(varsMock.setUserVar).toHaveBeenCalledWith('heyreach', 'API_KEY', 'k2', null, null));
      await waitFor(() => expect(varsMock.checkToolConnection).toHaveBeenCalledWith('heyreach', null));
    });

    it('a tool sign-in started for the bot comes back to the bot\'s page', async () => {
      window.history.replaceState(null, '', '/skills-and-tools/connect?bot=ops');
      connectMock.getConnectPending.mockResolvedValue({
        tools: [],
        oauth: [],
        toolOAuth: [
          { slug: 'weather', varName: 'TOKEN', toolName: 'weather', key: 'weather_TOKEN', label: 'Weather', authorized: false, needsReauth: false, ownerConfigured: true, ownerOnly: false },
        ],
      });
      connectMock.startToolOAuth.mockResolvedValue('about:blank');
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: /Authorize/ }));
      await waitFor(() =>
        expect(connectMock.startToolOAuth).toHaveBeenCalledWith('weather', 'TOKEN', { returnTo: '/skills-and-tools/connect?bot=ops' }, 'ops'),
      );
    });

  });
});
