import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  testConnection: vi.fn(),
  syncNow: vi.fn(),
  testOidc: vi.fn(),
}));
vi.mock('../services/setup.api', async () => {
  // The error classes are real: the screen tells refusals apart by `instanceof`.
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
  RepositoryChangeNeedsConfirmation,
  SettingsProblems,
  type OidcVerification,
  type RepositoryStatus,
  type SettingStatus,
} from '../services/setup.api';
import { marketplaceServer } from '../../../__tests__/marketplace-server';

const KB = 'knowledge-base' as const;
const stored = (key: string, section: SettingStatus['section'], value: string, extra: Partial<SettingStatus> = {}): SettingStatus => ({
  key,
  section,
  source: value ? 'stored' : 'unset',
  value,
  configured: value !== '',
  secret: false,
  restartToApply: false,
  ...extra,
});

/** A deployment that is set up: a repository, a provider, a retention. `repoUrl: ''` is one with no repository yet. */
function settingsWith({
  retention = '365',
  provider = 'Okta',
  issuer = 'https://login.example.com',
  repoUrl = 'https://github.com/acme/knowledge-base.git',
} = {}): SettingStatus[] {
  return [
    stored('kbRepoUrl', KB, repoUrl),
    stored('gitToken', KB, '', { secret: true, configured: repoUrl !== '', value: undefined, source: repoUrl ? 'stored' : 'unset' }),
    stored('defaultBranch', KB, 'main'),
    stored('protectedBranches', KB, 'main'),
    stored('oidcIssuerUrl', 'sign-in', issuer),
    stored('oidcClientId', 'sign-in', issuer ? 'hexis' : ''),
    stored('oidcClientSecret', 'sign-in', '', { secret: true, configured: issuer !== '', value: undefined }),
    stored('oidcProviderLabel', 'sign-in', provider),
    // As the server says it: a blank puts the default back.
    stored('auditRetentionDays', 'audit', retention, { blankMeansDefault: true }),
  ];
}

function show({
  settings = settingsWith(),
  verification = 'verified' as OidcVerification,
  variant = 'settings' as 'settings' | 'setup',
  repository = undefined as RepositoryStatus | undefined,
} = {}) {
  return render(
    <SetupScreen
      settings={settings}
      oidcVerification={verification}
      onSaved={vi.fn()}
      variant={variant}
      repository={repository}
    />,
  );
}

const row = (title: string) => screen.getByRole('group', { name: title });
const statusOf = (title: string) => within(row(title)).queryByTestId('row-status');
const barOf = (title: string) => within(row(title)).getByTestId('save-bar');
const saveOf = (title: string) => within(row(title)).getByRole('button', { name: 'Save' });
const retention = () => screen.getByLabelText('Keep events for');

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  marketplaceServer.reset();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, hash: '', search: '', origin: 'https://example.test', reload: vi.fn() },
  });
});

describe('the Deployment page as closed rows', () => {
  it('shows every section as a closed row of one group, in order, each with its status', async () => {
    show();
    const rows = screen.getAllByRole('group').filter((el) => el.getAttribute('name') === 'deployment');
    // Each row is named by its title alone.
    expect(rows.map((el) => document.getElementById(el.getAttribute('aria-labelledby')!)?.textContent)).toEqual([
      'Knowledge, skills & tools',
      'Single sign-on',
      'Audit log',
      'Marketplace',
    ]);
    // Opening one closes the others: the browser's exclusive group, one name for all.
    for (const el of rows) {
      expect(el.tagName).toBe('DETAILS');
      expect(el).not.toHaveAttribute('open');
    }
    expect(statusOf('Knowledge, skills & tools')).toHaveTextContent('Connected to github.com/acme/knowledge-base');
    expect(statusOf('Single sign-on')).toHaveTextContent('Okta, verified');
    expect(statusOf('Audit log')).toHaveTextContent('Records kept 365 days');
    await waitFor(() => expect(statusOf('Marketplace')).toHaveTextContent('Optional, off'));
    // Nothing waits on the admin, so nothing has a dot, and nothing is coloured.
    expect(screen.queryAllByTestId('row-status-dot')).toHaveLength(0);
    for (const status of screen.getAllByTestId('row-status')) expect(status).toHaveClass('text-ink-muted');
  });

  it('marks the one status that waits on the admin with a dot and dark text', () => {
    show({ verification: 'unverified' });
    const signOn = statusOf('Single sign-on')!;
    expect(signOn).toHaveTextContent('Okta, sign in once to verify');
    expect(signOn).toHaveClass('text-ink');
    expect(within(signOn).getByTestId('row-status-dot')).toBeInTheDocument();
    expect(screen.getAllByTestId('row-status-dot')).toHaveLength(1);
  });

  it('says what can wait on a new deployment', async () => {
    marketplaceServer.registered = true;
    show({ settings: settingsWith({ retention: '', provider: '', issuer: '' }), verification: 'not-configured' });
    expect(statusOf('Single sign-on')).toHaveTextContent('Optional, not set up');
    expect(statusOf('Audit log')).toHaveTextContent('Default, records kept forever');
    // The window covers what admins did to app registrations too, and the row says so.
    expect(row('Audit log')).toHaveTextContent(
      'The Audit log records which tools, skills and capabilities each connected agent uses, and what admins did to app registrations. Choose how long those records are kept; unset, they are kept forever.',
    );
    await waitFor(() => expect(statusOf('Marketplace')).toHaveTextContent(/^On$/));
  });

  it('hides a row’s status while the row is open, and keeps the head one keyboard stop', async () => {
    show();
    const audit = row('Audit log');
    const summary = audit.querySelector('summary')!;
    // The status goes while open: the arrow and the title are the head.
    expect(statusOf('Audit log')).toHaveClass('group-open/more:hidden');
    // A <summary> is the row's one Tab stop, and Enter and Space toggle it natively.
    expect(summary.tagName).toBe('SUMMARY');
    expect(within(summary).queryAllByRole('button')).toHaveLength(0);
    await userEvent.click(summary);
    expect(audit).toHaveAttribute('open');
    // What the row shows open is the section as it was, without its own title line.
    expect(within(audit).getByLabelText('Keep events for')).toBeInTheDocument();
    expect(within(audit).queryByRole('heading', { name: 'Audit log' })).toBeNull();
  });

  it('arrives at /deployment#marketplace with Marketplace open and no other row', async () => {
    window.location.hash = '#marketplace';
    show();
    const marketplace = await screen.findByTestId('marketplace-deployment-section');
    expect(marketplace).toHaveAttribute('open');
    expect(marketplace).toHaveAttribute('id', 'marketplace');
    for (const title of ['Knowledge, skills & tools', 'Single sign-on', 'Audit log']) {
      expect(row(title)).not.toHaveAttribute('open');
    }
  });

  it('opens no row on arrival without a hash', () => {
    show();
    expect(screen.getByTestId('marketplace-deployment-section')).not.toHaveAttribute('open');
  });
});

describe('a row’s Save bar', () => {
  it('goes from off, to an edit, to saving, to saved, without moving the button', async () => {
    let land!: (v: unknown) => void;
    api.saveSettings.mockReturnValue(new Promise((r) => (land = r)));
    show();

    // No edit: Save is outlined and off.
    expect(barOf('Audit log')).toHaveAttribute('data-state', 'idle');
    const save = saveOf('Audit log');
    expect(save).toBeDisabled();
    expect(save).toHaveClass('bg-transparent');

    // An edit: a dot and the value still in force, Save filled.
    await userEvent.clear(retention());
    await userEvent.type(retention(), '90');
    expect(barOf('Audit log')).toHaveAttribute('data-state', 'edit');
    expect(barOf('Audit log')).toHaveTextContent('Not saved, still 365 days');
    expect(saveOf('Audit log')).toBe(save);
    expect(save).toBeEnabled();
    expect(save).not.toHaveClass('bg-transparent');

    // Saving: said, and off.
    await userEvent.click(save);
    expect(barOf('Audit log')).toHaveTextContent('Saving…');
    expect(save).toBeDisabled();
    expect(api.saveSettings).toHaveBeenCalledWith({ auditRetentionDays: '90' });

    // Saved: in green, Save off again.
    land({ restartRequired: false, complete: true, settings: settingsWith({ retention: '90' }) });
    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'saved'));
    expect(within(barOf('Audit log')).getByText('Saved')).toHaveClass('text-ok');
    expect(saveOf('Audit log')).toBe(save);
    expect(save).toBeDisabled();
  });

  it('says when a save needs a restart to apply', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: true, complete: true, settings: settingsWith() });
    show();
    await userEvent.type(retention(), '0');
    await userEvent.click(saveOf('Audit log'));
    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'restart'));
    expect(barOf('Audit log')).toHaveTextContent('Saved. Restart this deployment to apply it.');
    expect(saveOf('Audit log')).toBeDisabled();
  });

  it('keeps the change after a failed save, says so in red, and gives the reason in the row above the bar', async () => {
    api.saveSettings.mockRejectedValue(new Error('The server could not be reached.'));
    show();
    await userEvent.clear(retention());
    await userEvent.type(retention(), '90');
    await userEvent.click(saveOf('Audit log'));

    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'failed'));
    expect(within(barOf('Audit log')).getByText('Could not save. Your change is still here.')).toHaveClass('text-danger');
    expect(saveOf('Audit log')).toBeEnabled();
    expect(retention()).toHaveValue('90');
    const reason = within(row('Audit log')).getByRole('alert');
    expect(reason).toHaveTextContent('The server could not be reached.');
    expect(reason.compareDocumentPosition(barOf('Audit log')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Not above the rows as well.
    expect(screen.getAllByText('The server could not be reached.')).toHaveLength(1);
  });

  it('gives the reason the server refused a value directly above the bar, after every field of the row, and brings it into view', async () => {
    api.saveSettings.mockRejectedValue(
      new SettingsProblems({ oidcClientSecret: 'The provider rejected the application ID or secret.' }),
    );
    // What each scrolled element said when it was scrolled: a scroll that runs
    // before the notice is drawn brings up an empty answer, which is no answer.
    const scrolledText: string[] = [];
    const scrolled = vi.fn(function (this: Element) {
      scrolledText.push(this.textContent ?? '');
    });
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    // The next frame may come before React draws the answer, as it did in a
    // browser at 1440 by 900; here it comes at once.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    try {
      show();
      const secret = screen.getByLabelText('Application secret');
      await userEvent.type(secret, 'wrong');
      await userEvent.click(saveOf('Single sign-on'));

      await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'failed'));
      const notice = within(row('Single sign-on')).getByTestId('row-problems-sign-in');
      expect(notice).toHaveTextContent('The provider rejected the application ID or secret.');
      expect(notice).toHaveAttribute('role', 'alert');
      // The field still says it is the one refused, and points at the reason.
      expect(secret).toHaveAttribute('aria-invalid', 'true');
      expect(document.getElementById(secret.getAttribute('aria-describedby')!)).toBe(
        within(notice).getByText('The provider rejected the application ID or secret.'),
      );
      // Said once, and below every control of the row: nothing sits between it and the bar.
      expect(screen.getAllByText('The provider rejected the application ID or secret.')).toHaveLength(1);
      const controls = within(row('Single sign-on'))
        .getAllByRole('textbox')
        .concat(within(row('Single sign-on')).queryAllByRole('button').filter((b) => !barOf('Single sign-on').contains(b)));
      for (const control of controls.concat(secret)) {
        expect(control.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      expect(notice.compareDocumentPosition(barOf('Single sign-on')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // Brought up above the stuck bar rather than left under it.
      await waitFor(() => expect(scrolled.mock.contexts).toContain(notice.parentElement));
      // On the FIRST refusal, and with the reason already in it.
      const atScroll = scrolled.mock.contexts.indexOf(notice.parentElement!);
      expect(scrolledText[atScroll]).toContain('The provider rejected the application ID or secret.');
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
      frame.mockRestore();
    }
  });

  it('brings a field reached by keyboard out from under the stuck bar, and leaves one above it alone', async () => {
    show();
    const bar = barOf('Audit log');
    expect(bar).not.toHaveClass('sticky');
    await userEvent.type(retention(), '1');
    // With an edit the bar stays at the bottom of the window while its row runs on.
    expect(bar).toHaveClass('sticky', 'bottom-0');
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ top: 800 } as DOMRect);
    const field = retention();
    const scrollIntoView = vi.fn();
    field.scrollIntoView = scrollIntoView;

    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ bottom: 760 } as DOMRect);
    fireEvent.focusIn(field);
    expect(scrollIntoView).not.toHaveBeenCalled();

    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ bottom: 820 } as DOMRect);
    fireEvent.focusIn(field);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
  });

  it('brings the head of the row just opened into the window', async () => {
    show();
    const summary = row('Audit log').querySelector('summary')!;
    const scrollIntoView = vi.fn();
    summary.scrollIntoView = scrollIntoView;
    await userEvent.click(summary);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }));
  });

  it('names the edited field in a row with several, and how many more', async () => {
    show();
    await userEvent.type(screen.getByLabelText('Access token'), 'new-token');
    expect(barOf('Knowledge, skills & tools')).toHaveTextContent('Not saved: "Access token"');
    await userEvent.clear(screen.getByLabelText('Application ID'));
    await userEvent.type(screen.getByLabelText('Application ID'), 'other');
    await userEvent.type(screen.getByLabelText('Application secret'), 'shh');
    expect(barOf('Single sign-on')).toHaveTextContent('Not saved: "Application ID" and 1 more');
  });
});

describe('Save sends its own row', () => {
  it('saves one row’s edits and keeps another row’s, in its field and in its status', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsWith() });
    show();
    await userEvent.clear(retention());
    await userEvent.type(retention(), '90');
    await userEvent.clear(screen.getByLabelText('Application ID'));
    await userEvent.type(screen.getByLabelText('Application ID'), 'other-app');

    await userEvent.click(saveOf('Single sign-on'));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledTimes(1));
    expect(api.saveSettings).toHaveBeenCalledWith({ oidcClientId: 'other-app' });
    // No repository was proven for a save that does not carry it.
    expect(api.testConnection).not.toHaveBeenCalled();

    await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'saved'));
    expect(retention()).toHaveValue('90');
    expect(barOf('Audit log')).toHaveAttribute('data-state', 'edit');
    const audit = statusOf('Audit log')!;
    expect(audit).toHaveTextContent('Unsaved changes. Saved: records kept 365 days');
    expect(within(audit).getByTestId('row-status-dot')).toBeInTheDocument();
    expect(statusOf('Single sign-on')).toHaveTextContent('Okta, verified');
  });

  it('keeps what another row’s save answered: its Saved or Restart stays', async () => {
    api.saveSettings.mockResolvedValueOnce({ restartRequired: true, complete: true, settings: settingsWith() });
    api.saveSettings.mockResolvedValueOnce({ restartRequired: false, complete: true, settings: settingsWith() });
    show();
    await userEvent.clear(retention());
    await userEvent.type(retention(), '90');
    await userEvent.click(saveOf('Audit log'));
    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'restart'));

    await userEvent.clear(screen.getByLabelText('Application ID'));
    await userEvent.type(screen.getByLabelText('Application ID'), 'other-app');
    await userEvent.click(saveOf('Single sign-on'));
    await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'saved'));
    expect(barOf('Audit log')).toHaveAttribute('data-state', 'restart');
    expect(barOf('Audit log')).toHaveTextContent('Saved. Restart this deployment to apply it.');
  });

  it('keeps what was typed on a repository tab the save did not send', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsWith() });
    show({ repository: { mode: 'token', chosen: 'token', modes: ['managed', 'token'] } });
    await userEvent.type(screen.getByLabelText('Access token'), 'typed-token');
    await userEvent.click(screen.getByRole('tab', { name: 'Hexis takes care of it' }));
    await userEvent.click(saveOf('Knowledge, skills & tools'));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ gitMode: 'managed' }));
    await waitFor(() => expect(barOf('Knowledge, skills & tools')).not.toHaveAttribute('data-state', 'saving'));

    await userEvent.click(screen.getByRole('tab', { name: 'Address and token' }));
    expect(screen.getByLabelText('Access token')).toHaveValue('typed-token');
  });

  it('counts a first way of having a repository, picked on a deployment that has none, as an edit Save sends', async () => {
    // A deployment with no repository: no address, no token, no way chosen.
    const none = settingsWith({ repoUrl: '' });
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: none });
    show({ settings: none, repository: { mode: null, chosen: null, modes: ['token', 'managed'] } });
    expect(barOf('Knowledge, skills & tools')).toHaveAttribute('data-state', 'idle');
    await userEvent.click(screen.getByRole('tab', { name: 'Hexis takes care of it' }));
    expect(barOf('Knowledge, skills & tools')).toHaveAttribute('data-state', 'edit');
    expect(barOf('Knowledge, skills & tools')).toHaveTextContent('Not saved: "Hexis takes care of it"');
    expect(saveOf('Knowledge, skills & tools')).toBeEnabled();
    await userEvent.click(saveOf('Knowledge, skills & tools'));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ gitMode: 'managed' }));
  });

  it('saves a row on Enter in one of its fields, and only that row', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsWith() });
    show();
    await userEvent.type(screen.getByLabelText('Access token'), 'tok');
    await userEvent.clear(retention());
    await userEvent.type(retention(), '30{Enter}');
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ auditRetentionDays: '30' }));
  });
});

describe('an emptied field the server would leave alone', () => {
  const KNOWLEDGE = 'Knowledge, skills & tools';
  const address = () => screen.getByLabelText('Repository address');

  it('is no edit: Save stays off, the closed row says what is saved, and nothing is sent', async () => {
    show();
    await userEvent.clear(address());
    expect(address()).toHaveValue('');
    expect(barOf(KNOWLEDGE)).toHaveAttribute('data-state', 'idle');
    expect(barOf(KNOWLEDGE)).not.toHaveTextContent('Not saved');
    expect(within(barOf(KNOWLEDGE)).queryByTestId('row-status-dot')).toBeNull();
    expect(saveOf(KNOWLEDGE)).toBeDisabled();
    expect(saveOf(KNOWLEDGE)).toHaveClass('bg-transparent');
    // The closed row: what is saved, with no "Unsaved changes" and no dot.
    expect(statusOf(KNOWLEDGE)).toHaveTextContent('Connected to github.com/acme/knowledge-base');
    expect(statusOf(KNOWLEDGE)).not.toHaveTextContent('Unsaved changes');
    // Enter in the field saves nothing, and nothing says Saved.
    await userEvent.type(address(), '{Enter}');
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(barOf(KNOWLEDGE)).not.toHaveAttribute('data-state', 'saved');
  });

  it('shows the saved value again when focus leaves it', async () => {
    show();
    await userEvent.clear(address());
    expect(address()).toHaveValue('');
    await userEvent.tab();
    expect(address()).not.toHaveFocus();
    expect(address()).toHaveValue('https://github.com/acme/knowledge-base.git');
    expect(barOf(KNOWLEDGE)).toHaveAttribute('data-state', 'idle');
  });

  it('leaves a field that was typed into as it is when focus leaves it', async () => {
    show();
    await userEvent.clear(screen.getByLabelText('Application ID'));
    await userEvent.type(screen.getByLabelText('Application ID'), 'other-app');
    await userEvent.tab();
    expect(screen.getByLabelText('Application ID')).toHaveValue('other-app');
  });

  it('beside a real edit, is not named and not sent: the real edit is', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsWith() });
    show();
    await userEvent.clear(screen.getByLabelText('Provider address'));
    await userEvent.clear(screen.getByLabelText('Application ID'));
    await userEvent.type(screen.getByLabelText('Application ID'), 'other-app');
    expect(barOf('Single sign-on')).toHaveTextContent('Not saved: "Application ID"');
    expect(barOf('Single sign-on')).not.toHaveTextContent('and 1 more');
    expect(barOf('Single sign-on')).not.toHaveTextContent('Provider address');

    await userEvent.click(saveOf('Single sign-on'));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledTimes(1));
    expect(api.saveSettings).toHaveBeenCalledWith({ oidcClientId: 'other-app' });
    await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'saved'));
  });

  it('is an edit for a setting whose blank means its default: emptying the retention is sent, and the default applies', async () => {
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: settingsWith({ retention: '' }) });
    show();
    await userEvent.clear(retention());
    expect(barOf('Audit log')).toHaveAttribute('data-state', 'edit');
    expect(statusOf('Audit log')).toHaveTextContent('Unsaved changes');
    // Leaving it does not take the edit back.
    await userEvent.tab();
    expect(retention()).toHaveValue('');
    await userEvent.click(saveOf('Audit log'));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ auditRetentionDays: '' }));
    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'saved'));
  });

  it('leaves an empty secret field as it always was: no edit', async () => {
    show();
    await userEvent.type(screen.getByLabelText('Application secret'), 'x');
    await userEvent.clear(screen.getByLabelText('Application secret'));
    expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'idle');
  });
});

describe('each row keeps its own refusal reason', () => {
  const refuseSignOn = async () => {
    api.saveSettings.mockRejectedValueOnce(new Error('The provider address is not reachable.'));
    await userEvent.clear(screen.getByLabelText('Application ID'));
    await userEvent.type(screen.getByLabelText('Application ID'), 'other-app');
    await userEvent.click(saveOf('Single sign-on'));
    await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'failed'));
  };
  const editRetention = async () => {
    await userEvent.clear(retention());
    await userEvent.type(retention(), '90');
  };
  const reasonIn = (title: string) => within(row(title)).queryByRole('alert');

  it('survives another row’s successful save', async () => {
    show();
    await refuseSignOn();
    api.saveSettings.mockResolvedValueOnce({ restartRequired: false, complete: true, settings: settingsWith({ retention: '90' }) });
    await editRetention();
    await userEvent.click(saveOf('Audit log'));
    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'saved'));

    expect(reasonIn('Single sign-on')).toHaveTextContent('The provider address is not reachable.');
    expect(barOf('Single sign-on')).toHaveTextContent('Could not save. Your change is still here.');
  });

  it('survives another row’s failed save, each row saying its own', async () => {
    show();
    await refuseSignOn();
    api.saveSettings.mockRejectedValueOnce(new Error('The server could not be reached.'));
    await editRetention();
    await userEvent.click(saveOf('Audit log'));
    await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'failed'));

    expect(reasonIn('Single sign-on')).toHaveTextContent('The provider address is not reachable.');
    expect(reasonIn('Single sign-on')).not.toHaveTextContent('The server could not be reached.');
    expect(barOf('Single sign-on')).toHaveTextContent('Could not save. Your change is still here.');
    expect(reasonIn('Audit log')).toHaveTextContent('The server could not be reached.');
  });

  describe('a reason the server gave for one value', () => {
    const refuseSecret = async () => {
      api.saveSettings.mockRejectedValueOnce(
        new SettingsProblems({ oidcClientSecret: 'The provider rejected the application ID or secret.' }),
      );
      await userEvent.type(screen.getByLabelText('Application secret'), 'wrong');
      await userEvent.click(saveOf('Single sign-on'));
      await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'failed'));
    };
    const stillRefused = () => {
      expect(within(row('Single sign-on')).getByTestId('row-problems-sign-in')).toHaveTextContent(
        'The provider rejected the application ID or secret.',
      );
      expect(screen.getByLabelText('Application secret')).toHaveAttribute('aria-invalid', 'true');
      expect(barOf('Single sign-on')).toHaveTextContent('Could not save. Your change is still here.');
    };

    it('survives another row’s save refused for one of its values', async () => {
      show();
      await refuseSecret();
      api.saveSettings.mockRejectedValueOnce(new SettingsProblems({ auditRetentionDays: 'Keep records for at least 1 day.' }));
      await editRetention();
      await userEvent.click(saveOf('Audit log'));
      await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'failed'));

      stillRefused();
      expect(within(row('Audit log')).getByTestId('row-problems-audit')).toHaveTextContent('Keep records for at least 1 day.');
      expect(within(row('Single sign-on')).queryByText('Keep records for at least 1 day.')).toBeNull();
    });

    it('survives another row’s save that failed outright or succeeded', async () => {
      show();
      await refuseSecret();
      api.saveSettings.mockRejectedValueOnce(new Error('The server could not be reached.'));
      await editRetention();
      await userEvent.click(saveOf('Audit log'));
      await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'failed'));
      stillRefused();

      api.saveSettings.mockResolvedValueOnce({ restartRequired: false, complete: true, settings: settingsWith({ retention: '90' }) });
      await userEvent.click(saveOf('Audit log'));
      await waitFor(() => expect(barOf('Audit log')).toHaveAttribute('data-state', 'saved'));
      stillRefused();
    });

    it('goes on that row’s next save', async () => {
      show();
      await refuseSecret();
      api.saveSettings.mockResolvedValueOnce({ restartRequired: false, complete: true, settings: settingsWith() });
      await userEvent.click(saveOf('Single sign-on'));
      await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'saved'));
      expect(within(row('Single sign-on')).queryByTestId('row-problems-sign-in')).toBeNull();
    });
  });

  it('goes on that row’s next save', async () => {
    show();
    await refuseSignOn();
    api.saveSettings.mockResolvedValueOnce({ restartRequired: false, complete: true, settings: settingsWith() });
    await userEvent.click(saveOf('Single sign-on'));
    await waitFor(() => expect(barOf('Single sign-on')).toHaveAttribute('data-state', 'saved'));
    expect(reasonIn('Single sign-on')).toBeNull();
  });
});

describe('what the Knowledge row’s save answers, inside the row', () => {
  it('puts the refusal of a connection the repository turned down above the row’s Save bar', async () => {
    api.testConnection.mockResolvedValue({ ok: false, error: 'The host rejected those.' });
    show();
    await userEvent.type(screen.getByLabelText('Access token'), 'bad-token');
    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await screen.findByText(/host rejected those/);

    const knowledge = row('Knowledge, skills & tools');
    const refusal = within(knowledge).getByText('The repository turned that connection down. Fix it above and test again.');
    expect(refusal.compareDocumentPosition(barOf('Knowledge, skills & tools')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(saveOf('Knowledge, skills & tools')).toBeDisabled();
    expect(saveOf('Knowledge, skills & tools')).toHaveAttribute('aria-describedby', 'connection-refusal');
  });

  it('asks "Move this deployment to another repository?" inside the row, with Save off until it is answered', async () => {
    api.testConnection.mockResolvedValue({ ok: true, branches: ['main'], defaultBranch: 'main', empty: false });
    api.saveSettings.mockRejectedValue(new RepositoryChangeNeedsConfirmation(0));
    show();
    await userEvent.clear(screen.getByLabelText('Repository address'));
    await userEvent.type(screen.getByLabelText('Repository address'), 'https://github.com/acme/other.git');
    await userEvent.click(saveOf('Knowledge, skills & tools'));

    const question = await screen.findByTestId('repository-change-confirm');
    expect(question).toHaveTextContent('Move this deployment to another repository?');
    expect(row('Knowledge, skills & tools')).toContainElement(question);
    expect(question.compareDocumentPosition(barOf('Knowledge, skills & tools')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(saveOf('Knowledge, skills & tools')).toBeDisabled();
    // Not a failure: nothing was saved, and the edit is still the edit.
    expect(barOf('Knowledge, skills & tools')).toHaveAttribute('data-state', 'edit');
  });
});

describe('the first-run setup screen', () => {
  it('is as it was: open sections, one "Save and continue", no rows and no Save bars', () => {
    show({ variant: 'setup', settings: settingsWith({ retention: '', provider: '', issuer: '' }) });
    expect(screen.getByRole('button', { name: 'Save and continue' })).toHaveAttribute('form', 'setup-settings-form');
    expect(screen.queryAllByTestId('save-bar')).toHaveLength(0);
    expect(document.querySelectorAll('details[name="deployment"]')).toHaveLength(0);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Knowledge, skills & tools',
      'Single sign-on',
    ]);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
