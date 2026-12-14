import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  syncNow: vi.fn(),
  testOidc: vi.fn(),
  fetchGitHubApp: vi.fn(),
  startGitHubAppRegistration: vi.fn(),
  startGitHubAppInstallation: vi.fn(),
  startGitHubAppRefresh: vi.fn(),
}));
vi.mock('../services/setup.api', async () => {
  const actual = await vi.importActual<typeof import('../services/setup.api')>('../services/setup.api');
  return { ...actual, ...api };
});
// The Marketplace row's requests, answered at the network layer.
vi.mock('../../../lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/api')>();
  const { answeringMarketplace } = await import('../../../__tests__/marketplace-server');
  return { ...real, authFetch: answeringMarketplace(real.authFetch) };
});

import { GitHubConnectionRow } from '../components/GitHubConnectionRow';
import { SetupScreen } from '../components/SetupScreen';
import type { GitHubAppStatus, SettingStatus } from '../services/setup.api';

const NO_APP: GitHubAppStatus = { registeredBy: null, app: null, installation: null };
const APP = { slug: 'hexis-acme', url: 'https://github.com/apps/hexis-acme' };
const REGISTERED: GitHubAppStatus = { registeredBy: 'setup', app: APP, installation: null };
const INSTALLED: GitHubAppStatus = { ...REGISTERED, installation: { id: '77', account: 'acme' } };

const SETTINGS: SettingStatus[] = [
  { key: 'knowledgeBaseDir', section: 'knowledge-base', source: 'unset', value: '', configured: false, secret: false, restartToApply: true },
  { key: 'auditRetentionDays', envVar: 'AUDIT_RETENTION_DAYS', section: 'audit', source: 'unset', value: '', configured: false, secret: false, restartToApply: false, blankMeansDefault: true },
];

const realLocation = window.location;
function standAt(search = '', hash = '') {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...realLocation,
      href: `https://kb.acme.test/deployment${search}${hash}`,
      pathname: '/deployment',
      search,
      hash,
      origin: 'https://kb.acme.test',
      assign: vi.fn(),
      reload: vi.fn(),
    },
  });
}

/** The address as the browser keeps it: taking the outcome off is what a reload then finds. */
function keepAddress() {
  return vi.spyOn(window.history, 'replaceState').mockImplementation((_state, _title, url) => {
    const next = new URL(String(url), 'https://kb.acme.test');
    standAt(next.search, next.hash);
  });
}

const row = () => screen.getByTestId('row-github');
const statusOf = () => within(row()).queryByTestId('row-status');
const assign = () => window.location.assign as ReturnType<typeof vi.fn>;

function showRow() {
  return render(<GitHubConnectionRow />);
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.fetchGitHubApp.mockResolvedValue(NO_APP);
  standAt();
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
});

describe('GitHubConnectionRow: the closed row', () => {
  it('is a Deployment row titled "GitHub connection", at the anchor #github, closed', async () => {
    showRow();
    expect(row().tagName).toBe('DETAILS');
    expect(row()).toHaveAttribute('id', 'github');
    expect(row()).toHaveAttribute('name', 'deployment');
    expect(row()).not.toHaveAttribute('open');
    expect(screen.getByRole('group', { name: 'GitHub connection' })).toBe(row());
    await waitFor(() => expect(statusOf()).toBeInTheDocument());
  });

  it('says nothing until the status is in', () => {
    api.fetchGitHubApp.mockReturnValue(new Promise(() => {}));
    showRow();
    expect(statusOf()).toBeNull();
  });

  it('with no app: "Optional, not connected", no dot', async () => {
    showRow();
    await waitFor(() => expect(statusOf()).toHaveTextContent('Optional, not connected'));
    expect(within(row()).queryByTestId('row-status-dot')).toBeNull();
  });

  it('with an app not installed: "App created, not installed yet", which waits', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    showRow();
    await waitFor(() => expect(statusOf()).toHaveTextContent('App created, not installed yet'));
    expect(within(statusOf()!).getByTestId('row-status-dot')).toBeInTheDocument();
  });

  it('installed: "Connected to <account>"', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    showRow();
    await waitFor(() => expect(statusOf()).toHaveTextContent('Connected to acme'));
    expect(within(row()).queryByTestId('row-status-dot')).toBeNull();
  });

  it('when the status call fails: "Could not be read", in red, and the reason inside', async () => {
    api.fetchGitHubApp.mockRejectedValue(new Error('Request failed (500)'));
    showRow();
    await waitFor(() => expect(statusOf()).toHaveTextContent('Could not be read'));
    expect(statusOf()).toHaveClass('text-danger');
    expect(within(row()).getByRole('alert')).toHaveTextContent('Request failed (500)');
    // Nothing to press on a status that is not known.
    expect(within(row()).queryByRole('button')).toBeNull();
  });

  it('has no repository picker in any state', async () => {
    for (const status of [NO_APP, REGISTERED, INSTALLED]) {
      api.fetchGitHubApp.mockResolvedValue(status);
      const view = showRow();
      await waitFor(() => expect(statusOf()).toBeInTheDocument());
      expect(within(row()).queryByRole('combobox')).toBeNull();
      expect(within(row()).queryByLabelText('Repository', { exact: false })).toBeNull();
      expect(within(row()).queryByRole('button', { name: 'Save' })).toBeNull();
      view.unmount();
    }
  });
});

describe('GitHubConnectionRow: with no app', () => {
  it('creates the app by posting the manifest to GitHub, with the organisation typed', async () => {
    api.startGitHubAppRegistration.mockResolvedValue({
      action: 'https://github.com/organizations/acme/settings/apps/new?state=abc',
      manifest: { name: 'Hexis kb.acme.test', public: false },
    });
    const submitted: HTMLFormElement[] = [];
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
      submitted.push(this);
    });
    try {
      showRow();
      await userEvent.type(await screen.findByLabelText('Organisation', { exact: false }), '  acme ');
      await userEvent.click(screen.getByRole('button', { name: 'Create the GitHub App' }));
      await waitFor(() => expect(submitted).toHaveLength(1));
      expect(api.startGitHubAppRegistration).toHaveBeenCalledWith('acme');
      const form = submitted[0]!;
      expect(form.method).toBe('post');
      expect(form.action).toBe('https://github.com/organizations/acme/settings/apps/new?state=abc');
      expect(JSON.parse((form.elements.namedItem('manifest') as HTMLInputElement).value)).toEqual({
        name: 'Hexis kb.acme.test',
        public: false,
      });
      // While the browser leaves, the button says so and is off.
      expect(screen.getByRole('button', { name: 'Opening GitHub…' })).toBeDisabled();
    } finally {
      submit.mockRestore();
    }
  });

  it('a blank organisation means the person’s own account', async () => {
    api.startGitHubAppRegistration.mockResolvedValue({ action: 'https://github.com/settings/apps/new', manifest: {} });
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    try {
      showRow();
      await userEvent.click(await screen.findByRole('button', { name: 'Create the GitHub App' }));
      await waitFor(() => expect(api.startGitHubAppRegistration).toHaveBeenCalledWith(''));
    } finally {
      submit.mockRestore();
    }
  });

  it('Enter in the Organisation field creates the app, and is kept from any form around it', async () => {
    api.startGitHubAppRegistration.mockResolvedValue({ action: 'https://github.com/settings/apps/new', manifest: {} });
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    try {
      showRow();
      const field = await screen.findByLabelText('Organisation', { exact: false });
      expect(fireEvent.keyDown(field, { key: 'a' })).toBe(true);
      expect(api.startGitHubAppRegistration).not.toHaveBeenCalled();
      await userEvent.type(field, 'acme');
      expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
      await waitFor(() => expect(api.startGitHubAppRegistration).toHaveBeenCalledWith('acme'));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    } finally {
      submit.mockRestore();
    }
  });

  it('says so in place when the app cannot be started, and gives the button back', async () => {
    api.startGitHubAppRegistration.mockRejectedValue(new Error('This deployment already has a GitHub App.'));
    showRow();
    await userEvent.click(await screen.findByRole('button', { name: 'Create the GitHub App' }));
    expect(await within(row()).findByRole('alert')).toHaveTextContent('This deployment already has a GitHub App.');
    expect(screen.getByRole('button', { name: 'Create the GitHub App' })).toBeEnabled();
    // The status was read: the row still says it, not "Could not be read".
    expect(statusOf()).toHaveTextContent('Optional, not connected');
  });

  it('offers neither installing nor changing repositories yet', async () => {
    showRow();
    await screen.findByRole('button', { name: 'Create the GitHub App' });
    expect(screen.queryByRole('button', { name: 'Install the app on GitHub' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change repositories on GitHub' })).toBeNull();
  });
});

describe('GitHubConnectionRow: with an app, not installed', () => {
  it('installs it by asking where on GitHub, then sending the browser there', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    api.startGitHubAppInstallation.mockResolvedValue('https://github.com/apps/hexis-acme/installations/new?state=abc');
    showRow();
    expect(await screen.findByText('hexis-acme')).toBeInTheDocument();
    expect(screen.queryByLabelText('Organisation', { exact: false })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Install the app on GitHub' }));
    await waitFor(() => expect(assign()).toHaveBeenCalledWith('https://github.com/apps/hexis-acme/installations/new?state=abc'));
    expect(api.startGitHubAppRefresh).not.toHaveBeenCalled();
  });

  it('has no link that starts a round trip', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    showRow();
    await screen.findByRole('button', { name: 'Install the app on GitHub' });
    expect(within(row()).queryAllByRole('link')).toHaveLength(0);
  });

  it('"Already installed? Check again" reads it again by a sign-in that comes straight back', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    api.startGitHubAppRefresh.mockResolvedValue('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc');
    showRow();
    await userEvent.click(await screen.findByRole('button', { name: 'Already installed? Check again' }));
    await waitFor(() => expect(assign()).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc'));
    expect(api.startGitHubAppInstallation).not.toHaveBeenCalled();
  });

  it('says so in place when GitHub cannot be opened', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    api.startGitHubAppInstallation.mockRejectedValue(new Error('GitHub could not be reached.'));
    showRow();
    await userEvent.click(await screen.findByRole('button', { name: 'Install the app on GitHub' }));
    expect(await within(row()).findByRole('alert')).toHaveTextContent('GitHub could not be reached.');
    expect(assign()).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Install the app on GitHub' })).toBeEnabled();
  });
});

describe('GitHubConnectionRow: installed', () => {
  it('says where it is connected, through which app', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    showRow();
    const connection = await screen.findByTestId('github-connection');
    expect(connection).toHaveTextContent('Connected to acme through the app hexis-acme.');
    expect(screen.queryByRole('button', { name: 'Install the app on GitHub' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create the GitHub App' })).toBeNull();
    expect(screen.queryByTestId('github-managed')).toBeNull();
  });

  it('"Change repositories on GitHub" opens another tab, given no handle on this one, and says to read them again', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    api.startGitHubAppInstallation.mockResolvedValue('https://github.com/apps/hexis-acme/installations/new?state=abc');
    const tab = { opener: window as unknown, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    try {
      showRow();
      await userEvent.click(await screen.findByRole('button', { name: 'Change repositories on GitHub' }));
      await waitFor(() => expect(tab.location.href).toBe('https://github.com/apps/hexis-acme/installations/new?state=abc'));
      expect(open).toHaveBeenCalledWith('', '_blank');
      expect(tab.opener).toBeNull();
      expect(assign()).not.toHaveBeenCalled();
      expect(await screen.findByTestId('github-managed')).toHaveTextContent(
        'GitHub is open in another tab. When you have saved your changes there, come back here and press “Read them again”.',
      );
    } finally {
      open.mockRestore();
    }
  });

  it('goes itself when no tab may be opened, and closes the tab when GitHub cannot be asked', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    api.startGitHubAppInstallation.mockResolvedValue('https://github.com/apps/hexis-acme/installations/new?state=abc');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      showRow();
      await userEvent.click(await screen.findByRole('button', { name: 'Change repositories on GitHub' }));
      await waitFor(() => expect(assign()).toHaveBeenCalledWith('https://github.com/apps/hexis-acme/installations/new?state=abc'));
      expect(screen.queryByTestId('github-managed')).toBeNull();

      const tab = { opener: window as unknown, location: { href: '' }, close: vi.fn() };
      open.mockReturnValue(tab as unknown as Window);
      api.startGitHubAppInstallation.mockRejectedValue(new Error('GitHub could not be reached.'));
      await userEvent.click(screen.getByRole('button', { name: 'Change repositories on GitHub' }));
      expect(await within(row()).findByRole('alert')).toHaveTextContent('GitHub could not be reached.');
      expect(tab.close).toHaveBeenCalled();
      expect(tab.location.href).toBe('');
    } finally {
      open.mockRestore();
    }
  });

  it('"Read them again" signs in on GitHub and comes straight back', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    api.startGitHubAppRefresh.mockResolvedValue('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc');
    showRow();
    await userEvent.click(await screen.findByRole('button', { name: 'Read them again' }));
    await waitFor(() => expect(assign()).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc'));
    expect(api.startGitHubAppInstallation).not.toHaveBeenCalled();
  });
});

describe('GitHubConnectionRow: back from GitHub', () => {
  /** Every outcome the row has words for, and what it says; an unknown one gets the refusal's. */
  const SAID: Array<[string, string]> = [
    ['connected', 'GitHub is connected. A space can now be made from a repository there: choose it in the New space dialog.'],
    ['refreshed', 'What this deployment reaches on GitHub was read again.'],
    ['not-installed', 'The app is not installed anywhere your GitHub account can reach. Install it from here.'],
    ['several', 'The app is installed in more than one place you can reach. Install it from here and choose the one to connect.'],
    ['requested', 'You asked an owner of the organisation to install the app. Come back here once they have.'],
    ['not-yours', 'That installation is not one your GitHub account can reach, so it was not connected. Install the app on an account or organisation you belong to.'],
    ['nothing-to-write', 'The app reaches no repository your own GitHub account can write to, so nothing was connected. Add a repository you can write to, or ask someone who can to connect it.'],
    ['state', 'The round trip to GitHub could not be verified. Start it again from here.'],
    ['refused', 'GitHub did not complete the connection. Start it again from here.'],
    ['unreachable', 'GitHub could not be reached. Try again shortly.'],
    ['not-registered', 'This deployment has no GitHub App yet. Create it first.'],
    ['already-registered', 'This deployment already has its GitHub App. Install it to go on.'],
    ['something-unknown', 'GitHub did not complete the connection. Start it again from here.'],
  ];

  it.each(SAID)('arrives at ?github=%s with the row open, saying it once, and takes it off the address', async (outcome, said) => {
    const replace = keepAddress();
    try {
      standAt(`?github=${outcome}&tab=x`);
      showRow();
      expect(row()).toHaveAttribute('open');
      expect(within(row()).getByRole('status')).toHaveTextContent(said);
      expect(screen.getAllByText(said)).toHaveLength(1);
      // Only the outcome goes: the rest of the address is kept.
      expect(replace).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe('?tab=x');
      expect(window.location.pathname).toBe('/deployment');
    } finally {
      replace.mockRestore();
    }
  });

  it('says nothing, and arrives closed, on the reload after it', async () => {
    const replace = keepAddress();
    try {
      standAt('?github=refused');
      const first = showRow();
      expect(screen.getByText('GitHub did not complete the connection. Start it again from here.')).toBeInTheDocument();
      expect(window.location.search).toBe('');
      first.unmount();

      showRow();
      expect(row()).not.toHaveAttribute('open');
      expect(screen.queryByText('GitHub did not complete the connection. Start it again from here.')).toBeNull();
      await waitFor(() => expect(statusOf()).toBeInTheDocument());
    } finally {
      replace.mockRestore();
    }
  });

  it('arrives open at #github without an outcome, saying nothing', async () => {
    standAt('', '#github');
    showRow();
    expect(row()).toHaveAttribute('open');
    await waitFor(() => expect(statusOf()).toBeInTheDocument());
    expect(within(row()).queryByRole('status')).toBeNull();
  });

  it('does not open on any other address', async () => {
    standAt('?other=1', '#marketplace');
    showRow();
    expect(row()).not.toHaveAttribute('open');
    await waitFor(() => expect(statusOf()).toBeInTheDocument());
  });
});

describe('GitHubConnectionRow on the Deployment page', () => {
  const rows = () => [...document.querySelectorAll('details[name="deployment"]')];

  it('comes after the form rows and before Marketplace', async () => {
    render(<SetupScreen settings={SETTINGS} onSaved={() => {}} />);
    const ids = rows().map((el) => el.getAttribute('data-testid'));
    expect(ids.indexOf('row-github')).toBe(ids.indexOf('row-audit') + 1);
    expect(ids.indexOf('marketplace-deployment-section')).toBe(ids.indexOf('row-github') + 1);
    await waitFor(() => expect(statusOf()).toHaveTextContent('Optional, not connected'));
    expect(api.fetchGitHubApp).toHaveBeenCalledTimes(1);
  });

  it('back from GitHub: it is the one row open', async () => {
    const replace = keepAddress();
    try {
      standAt('?github=connected');
      render(<SetupScreen settings={SETTINGS} onSaved={() => {}} />);
      expect(rows().filter((el) => el.hasAttribute('open'))).toEqual([row()]);
    } finally {
      replace.mockRestore();
    }
  });

  /**
   * The rows share one exclusive group: at most one is open. The row a
   * return from GitHub answers is the one that opens; an anchor on the same
   * address does not open another beside it.
   */
  it('back from GitHub: it opens rather than the row the address also names by its anchor', async () => {
    const replace = keepAddress();
    try {
      standAt('?github=connected', '#marketplace');
      render(<SetupScreen settings={SETTINGS} onSaved={() => {}} />);
      expect(row()).toHaveAttribute('open');
      expect(await screen.findByTestId('marketplace-deployment-section')).not.toHaveAttribute('open');
    } finally {
      replace.mockRestore();
    }
  });
});
