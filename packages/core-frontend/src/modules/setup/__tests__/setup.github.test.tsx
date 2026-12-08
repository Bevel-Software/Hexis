import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({
  fetchSetupStatus: vi.fn(),
  saveSettings: vi.fn(),
  testConnection: vi.fn(),
  testOidc: vi.fn(),
  syncNow: vi.fn(),
  fetchGitHubApp: vi.fn(),
  fetchGitHubRepositories: vi.fn(),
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

import { SetupScreen } from '../components/SetupScreen';
import {
  SettingsProblems,
  type GitHubAppStatus,
  type GitMode,
  type RepositoryStatus,
  type SettingStatus,
} from '../services/setup.api';
import { saveButton } from '../../../__tests__/save-button';

const setting = (key: string, extra: Partial<SettingStatus> = {}): SettingStatus => ({
  key,
  section: 'knowledge-base',
  source: 'unset',
  value: '',
  configured: false,
  secret: false,
  restartToApply: false,
  ...extra,
});

const settingsOf = (repository = ''): SettingStatus[] => [
  setting('gitMode', { restartToApply: true }),
  setting('githubRepository', repository ? { source: 'stored', configured: true, value: repository } : {}),
  setting('kbRepoUrl'),
  setting('gitToken', { secret: true, value: undefined }),
  setting('defaultBranch'),
  setting('protectedBranches'),
];

const MODES: GitMode[] = ['managed', 'github-app', 'token'];
const NO_APP: GitHubAppStatus = { registeredBy: null, app: null, installation: null, repository: null };
const APP = { slug: 'hexis-acme', url: 'https://github.com/apps/hexis-acme' };
const REGISTERED: GitHubAppStatus = { registeredBy: 'setup', app: APP, installation: null, repository: null };
const INSTALLED: GitHubAppStatus = { ...REGISTERED, installation: { id: '77', account: 'acme' } };
const REPOSITORIES = {
  repositories: [
    { fullName: 'acme/kb', private: true, defaultBranch: 'main', writable: true },
    { fullName: 'acme/website', private: false, defaultBranch: 'trunk', writable: true },
  ],
  more: false,
};

const realLocation = window.location;
function standAt(search = '') {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, href: `https://kb.acme.test/${search}`, search, origin: 'https://kb.acme.test', reload: vi.fn() },
  });
}

function show(opts: { mode?: GitMode | null; stored?: string; variant?: 'setup' | 'settings'; modes?: GitMode[] } = {}) {
  const repository: RepositoryStatus = { mode: opts.mode ?? null, modes: opts.modes ?? MODES };
  render(<SetupScreen settings={settingsOf(opts.stored)} onSaved={() => {}} variant={opts.variant ?? 'setup'} repository={repository} />);
}

const openGitHub = () => userEvent.click(screen.getByRole('tab', { name: 'GitHub' }));
const save = () => userEvent.click(saveButton());

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.fetchGitHubApp.mockResolvedValue(NO_APP);
  api.fetchGitHubRepositories.mockResolvedValue(REPOSITORIES);
  standAt();
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
});

describe('SetupScreen: the GitHub tab', () => {
  it('is offered second, between the repository the deployment keeps and an address', () => {
    show();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Hexis takes care of it', 'GitHub', 'Address and token']);
    expect(screen.getByRole('tab', { name: 'Hexis takes care of it' })).toHaveAttribute('aria-selected', 'true');
  });

  it('is not drawn by a deployment that cannot connect to GitHub', () => {
    show({ modes: ['managed', 'token'] });
    expect(screen.queryByRole('tab', { name: 'GitHub' })).toBeNull();
  });

  it('asks GitHub nothing until it is opened', async () => {
    show();
    expect(api.fetchGitHubApp).not.toHaveBeenCalled();
    await openGitHub();
    await waitFor(() => expect(api.fetchGitHubApp).toHaveBeenCalled());
  });
});

describe('the three steps of connecting GitHub', () => {
  it('starts with creating the app, which sends the browser to GitHub with the manifest', async () => {
    api.startGitHubAppRegistration.mockResolvedValue({
      action: 'https://github.com/organizations/acme/settings/apps/new?state=abc',
      manifest: { name: 'Hexis kb.acme.test', public: false },
    });
    const submitted: HTMLFormElement[] = [];
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
      submitted.push(this);
    });
    try {
      show();
      await openGitHub();
      await userEvent.type(await screen.findByLabelText('Organisation', { exact: false }), 'acme');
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
      // GitHub's form, on the page, never inside the settings form.
      expect(form.closest('#setup-settings-form')).toBeNull();
      expect(api.saveSettings).not.toHaveBeenCalled();
    } finally {
      submit.mockRestore();
    }
  });

  it('keeps Enter in the organisation field from saving the settings form', async () => {
    show();
    await openGitHub();
    const field = await screen.findByLabelText('Organisation', { exact: false });
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(field, { key: 'a' })).toBe(true);
  });

  it('says so in place when the app cannot be started', async () => {
    api.startGitHubAppRegistration.mockRejectedValue(new Error('This deployment already has a GitHub App.'));
    show();
    await openGitHub();
    await userEvent.click(await screen.findByRole('button', { name: 'Create the GitHub App' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already has a GitHub App');
    expect(screen.getByRole('button', { name: 'Create the GitHub App' })).toBeEnabled();
  });

  it('goes on to installing an app that exists, asking where on GitHub before it sends the browser there', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    api.startGitHubAppInstallation.mockResolvedValue('https://github.com/apps/hexis-acme/installations/new?state=abc');
    const assign = vi.fn();
    standAt();
    Object.assign(window.location, { assign });
    show();
    await openGitHub();
    await userEvent.click(await screen.findByRole('button', { name: 'Install the app on GitHub' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.com/apps/hexis-acme/installations/new?state=abc'));
    expect(screen.queryByRole('button', { name: 'Create the GitHub App' })).toBeNull();
    expect(api.fetchGitHubRepositories).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  /** A round trip is started by asking, never by a link someone could be sent. */
  it('has no link that starts a round trip', async () => {
    for (const status of [REGISTERED, INSTALLED]) {
      api.fetchGitHubApp.mockResolvedValue(status);
      const { unmount } = render(
        <SetupScreen settings={settingsOf()} onSaved={() => {}} repository={{ mode: 'github-app', chosen: 'github-app', modes: MODES }} />,
      );
      await screen.findByText(/hexis-acme/);
      expect(screen.queryAllByRole('link').filter((a) => (a.getAttribute('href') ?? '').includes('/api/'))).toEqual([]);
      unmount();
    }
  });

  it('says so in place when GitHub cannot be opened', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    api.startGitHubAppInstallation.mockRejectedValue(new Error('This deployment has no GitHub App yet. Create it first.'));
    show();
    await openGitHub();
    await userEvent.click(await screen.findByRole('button', { name: 'Install the app on GitHub' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('has no GitHub App yet');
    expect(screen.getByRole('button', { name: 'Install the app on GitHub' })).toBeEnabled();
  });

  it('ends with choosing a repository among those the installation reaches', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    show();
    await openGitHub();
    const picker = await screen.findByRole('combobox', { name: 'Repository' });
    await waitFor(() => expect(picker).toBeEnabled());
    expect(screen.getByTestId('github-repository')).toHaveTextContent('Connected to acme through the app hexis-acme');
    expect(Array.from((picker as HTMLSelectElement).options).map((o) => o.value)).toEqual(['', 'acme/kb', 'acme/website']);
    // What the list is, and how it is brought up to date.
    expect(screen.getByTestId('github-repository')).toHaveTextContent('your own GitHub account can write to');
    expect(screen.getByRole('button', { name: 'Refresh the list' })).toBeEnabled();
  });

  /**
   * Which repositories the app reaches is decided on GitHub, first; the list
   * is what came of it. So the connection's controls come before the list.
   */
  it('puts the connection to GitHub above the repository it is chosen through', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    show();
    await openGitHub();
    const picker = await screen.findByRole('combobox', { name: 'Repository' });
    for (const name of ['Change repositories on GitHub', 'Refresh the list']) {
      const button = screen.getByRole('button', { name });
      expect(button.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING, name).toBeTruthy();
    }
  });

  /**
   * With the app installed, the address that installs it opens the
   * installation's settings on GitHub, and GitHub offers no way back from
   * there. In this tab the admin would be left on GitHub, the setup screen
   * gone.
   */
  it('opens GitHub in another tab to change what the app reaches, and stays where it is', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    api.startGitHubAppInstallation.mockResolvedValue('https://github.com/apps/hexis-acme/installations/new?state=abc');
    const assign = vi.fn();
    standAt();
    Object.assign(window.location, { assign });
    const tab = { opener: window as unknown, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    try {
      show();
      await openGitHub();
      await userEvent.click(await screen.findByRole('button', { name: 'Change repositories on GitHub' }));
      await waitFor(() => expect(tab.location.href).toBe('https://github.com/apps/hexis-acme/installations/new?state=abc'));
      // Opened at the press, in a tab of its own, which is given no handle on this one.
      expect(open).toHaveBeenCalledWith('', '_blank');
      expect(tab.opener).toBeNull();
      expect(assign).not.toHaveBeenCalled();
      // And the way back is said: nothing changed there is in the list yet.
      expect(await screen.findByTestId('github-managed')).toHaveTextContent('Refresh the list');
      expect(screen.getByRole('combobox', { name: 'Repository' })).toBeInTheDocument();
    } finally {
      open.mockRestore();
    }
  });

  it('goes itself when no tab may be opened, and closes the tab when GitHub cannot be asked', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    api.startGitHubAppInstallation.mockResolvedValue('https://github.com/apps/hexis-acme/installations/new?state=abc');
    const assign = vi.fn();
    standAt();
    Object.assign(window.location, { assign });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      show();
      await openGitHub();
      await userEvent.click(await screen.findByRole('button', { name: 'Change repositories on GitHub' }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.com/apps/hexis-acme/installations/new?state=abc'));

      const tab = { opener: window as unknown, location: { href: '' }, close: vi.fn() };
      open.mockReturnValue(tab as unknown as Window);
      api.startGitHubAppInstallation.mockRejectedValue(new Error('GitHub could not be reached.'));
      await userEvent.click(screen.getByRole('button', { name: 'Change repositories on GitHub' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('GitHub could not be reached');
      expect(tab.close).toHaveBeenCalled();
      expect(tab.location.href).toBe('');
    } finally {
      open.mockRestore();
    }
  });

  it('refreshes the list by a sign-in that comes straight back', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    api.startGitHubAppRefresh.mockResolvedValue('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc');
    const assign = vi.fn();
    standAt();
    Object.assign(window.location, { assign });
    show();
    await openGitHub();
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh the list' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc'));
    expect(api.startGitHubAppInstallation).not.toHaveBeenCalled();
  });

  it('says the list is up to date when the browser comes back from refreshing it', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    standAt('?github=refreshed');
    show();
    expect(await screen.findByText('The list of repositories is up to date.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'GitHub' })).toHaveAttribute('aria-selected', 'true');
  });

  /** Installed by an owner who approved it later, in a browser of their own. */
  it('offers to check again for an app that was installed somewhere this browser never came back from', async () => {
    api.fetchGitHubApp.mockResolvedValue(REGISTERED);
    api.startGitHubAppRefresh.mockResolvedValue('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc');
    const assign = vi.fn();
    standAt();
    Object.assign(window.location, { assign });
    show();
    await openGitHub();
    await userEvent.click(await screen.findByRole('button', { name: 'Already installed? Check again' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?client_id=Iv1.x&state=abc'));
  });
});

describe('saving a repository on GitHub', () => {
  beforeEach(() => api.fetchGitHubApp.mockResolvedValue(INSTALLED));

  it('sends the way and the repository, and leaves the proof to the server', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsOf('acme/kb'), repository: { mode: 'github-app', modes: MODES } });
    show();
    await openGitHub();
    const picker = await screen.findByRole('combobox', { name: 'Repository' });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'acme/kb');
    await save();
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ gitMode: 'github-app', githubRepository: 'acme/kb' }));
    expect(api.testConnection).not.toHaveBeenCalled();
  });

  it('does not send a repository that was chosen on a tab that was then left', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsOf(), repository: { mode: 'managed', modes: MODES } });
    show();
    await openGitHub();
    const picker = await screen.findByRole('combobox', { name: 'Repository' });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'acme/kb');
    await userEvent.click(screen.getByRole('tab', { name: 'Hexis takes care of it' }));
    await save();
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ gitMode: 'managed' }));
  });

  it('shows a refusal above the row’s Save bar, the repository marked and its tab opened', async () => {
    const refusal = 'The GitHub App cannot reach that repository. Add the repository to the app’s installation on GitHub.';
    api.saveSettings.mockRejectedValue(new SettingsProblems({ githubRepository: refusal }));
    show({ mode: 'github-app', stored: 'acme/gone', variant: 'settings' });
    await screen.findByRole('combobox', { name: 'Repository' });
    await userEvent.click(screen.getByRole('tab', { name: 'Hexis takes care of it' }));
    await userEvent.click(screen.getByRole('tab', { name: 'GitHub' }));
    // Something for the row's Save to send: it is off with nothing edited.
    const picker = screen.getByRole('combobox', { name: 'Repository' });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'acme/kb');
    await save();
    expect(await screen.findByText(refusal)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'GitHub' })).toHaveAttribute('aria-selected', 'true');
    const marked = screen.getByRole('combobox', { name: 'Repository' });
    expect(marked).toHaveAttribute('aria-invalid', 'true');
    // Said once, in the row's notice; the picker points at it, and keeps its help.
    expect(screen.getAllByText(refusal)).toHaveLength(1);
    const [reason, help, ...rest] = marked.getAttribute('aria-describedby')!.split(' ');
    expect(document.getElementById(reason)).toHaveTextContent(refusal);
    expect(help).toBe('github-repository-help');
    expect(document.getElementById(help)).toHaveTextContent('Where your knowledge, skills and tools are kept.');
    expect(rest).toEqual([]);
    expect(screen.getByTestId('row-problems-knowledge-base')).toHaveTextContent(refusal);
  });

  it('keeps showing a stored repository the installation no longer reaches, so it is not replaced unseen', async () => {
    show({ mode: 'github-app', stored: 'acme/gone', variant: 'settings' });
    const picker = (await screen.findByRole('combobox', { name: 'Repository' })) as HTMLSelectElement;
    await waitFor(() => expect(picker).toBeEnabled());
    expect(picker.value).toBe('acme/gone');
    expect(Array.from(picker.options).map((o) => o.value)).toEqual(['', 'acme/gone', 'acme/kb', 'acme/website']);
  });

  it('says so when the repositories cannot be listed', async () => {
    api.fetchGitHubRepositories.mockRejectedValue(new Error('GitHub could not be reached. Try again shortly.'));
    show();
    await openGitHub();
    expect(await screen.findByText('GitHub could not be reached. Try again shortly.')).toBeInTheDocument();
  });
});

describe('coming back from GitHub', () => {
  it('opens on the GitHub tab, says what came of it, and takes it off the address', async () => {
    api.fetchGitHubApp.mockResolvedValue(INSTALLED);
    const replace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined);
    try {
      standAt('?github=connected');
      show();
      expect(screen.getByRole('tab', { name: 'GitHub' })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByText('GitHub is connected. Choose the repository below.')).toBeInTheDocument();
      expect(replace).toHaveBeenCalledWith({}, '', '/');
    } finally {
      replace.mockRestore();
    }
  });

  it.each([
    ['not-yours', /not one your GitHub account can reach/],
    ['nothing-to-write', /no repository your own GitHub account can write to/],
    ['requested', /asked an owner of the organisation/],
    ['unreachable', /could not be reached/],
    ['something-new', /did not complete the connection/],
  ])('says what %s means', async (outcome, said) => {
    const replace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => undefined);
    try {
      standAt(`?github=${outcome}`);
      show();
      expect(await screen.findByText(said)).toBeInTheDocument();
    } finally {
      replace.mockRestore();
    }
  });

  it('opens where it always does on a deployment that does not offer GitHub', () => {
    standAt('?github=connected');
    show({ modes: ['managed', 'token'] });
    expect(screen.getByRole('tab', { name: 'Hexis takes care of it' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('coming back from GitHub to the Deployment page', () => {
  const KNOWLEDGE = 'Knowledge, skills & tools';
  /** Every outcome the panel has words for, and what it says; an unknown one gets the refusal's. */
  const SAID: Array<[string, string]> = [
    ['connected', 'GitHub is connected. Choose the repository below.'],
    ['refreshed', 'The list of repositories is up to date.'],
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
  const rowNamed = (title: string) => screen.getByRole('group', { name: title });
  const rows = () => [...document.querySelectorAll('details[name="deployment"]')];

  /** A deployment that is set up on its address, so the GitHub tab is not the one it opens on. */
  function showPage(opts: { modes?: GitMode[]; pinned?: boolean } = {}) {
    const repository: RepositoryStatus = {
      mode: 'token',
      chosen: 'token',
      modes: opts.modes ?? MODES,
      ...(opts.pinned ? { pinned: 'KB_REPO_URL' } : {}),
    };
    const settings = settingsOf().map((s) =>
      s.key === 'kbRepoUrl' ? { ...s, source: 'stored' as const, configured: true, value: 'https://github.com/acme/kb.git' } : s,
    );
    return render(<SetupScreen settings={settings} onSaved={() => {}} variant="settings" repository={repository} />);
  }

  /** An anchor on the address, as a link to a row puts it there. */
  const nameInAddress = (hash: string) =>
    Object.assign(window.location, { hash, href: `${window.location.href}${hash}` });

  /** The address as the browser keeps it: taking the outcome off is what a reload then finds. */
  function keepAddress() {
    return vi.spyOn(window.history, 'replaceState').mockImplementation((_state, _title, url) => {
      const next = new URL(String(url), 'https://kb.acme.test');
      standAt(next.search);
      window.location.hash = next.hash;
    });
  }

  it.each(SAID)('arrives at ?github=%s with the Knowledge row open, in view, on its GitHub tab, saying it', async (outcome, said) => {
    const replace = keepAddress();
    const scrolled = vi.fn();
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      standAt(`?github=${outcome}`);
      showPage();
      const knowledge = rowNamed(KNOWLEDGE);
      expect(knowledge).toHaveAttribute('open');
      expect(rows().filter((el) => el.hasAttribute('open'))).toEqual([knowledge]);
      expect(screen.getByRole('tab', { name: 'GitHub' })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(knowledge).toContainElement(screen.getByText(said));
      expect(scrolled.mock.contexts).toContain(knowledge);
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
      replace.mockRestore();
    }
  });

  it('arrives with every row closed and nothing said on the reload after it', async () => {
    const replace = keepAddress();
    try {
      standAt('?github=refused');
      const first = showPage();
      expect(await screen.findByText('GitHub did not complete the connection. Start it again from here.')).toBeInTheDocument();
      expect(window.location.search).toBe('');
      first.unmount();

      showPage();
      expect(rows().filter((el) => el.hasAttribute('open'))).toEqual([]);
      expect(screen.queryByText('GitHub did not complete the connection. Start it again from here.')).toBeNull();
      expect(screen.getByRole('tab', { name: 'Address and token' })).toHaveAttribute('aria-selected', 'true');
    } finally {
      replace.mockRestore();
    }
  });

  it('opens the Knowledge row rather than the row the address also names by its anchor', async () => {
    const replace = keepAddress();
    try {
      standAt('?github=connected');
      nameInAddress('#marketplace');
      showPage();
      expect(rowNamed(KNOWLEDGE)).toHaveAttribute('open');
      expect(await screen.findByTestId('marketplace-deployment-section')).not.toHaveAttribute('open');
    } finally {
      replace.mockRestore();
    }
  });

  it.each([
    ['whose repository the environment sets', { pinned: true }],
    ['that does not offer GitHub', { modes: ['managed', 'token'] as GitMode[] }],
  ])('opens no row for it on a deployment %s', async (_case, opts) => {
    standAt('?github=connected');
    showPage(opts);
    expect(rows().filter((el) => el.hasAttribute('open'))).toEqual([]);
    // An anchor still opens its row, as it does without the outcome.
    cleanup();
    standAt('?github=connected');
    nameInAddress('#marketplace');
    showPage(opts);
    expect(await screen.findByTestId('marketplace-deployment-section')).toHaveAttribute('open');
  });
});
