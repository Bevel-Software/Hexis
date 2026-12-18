import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({
  fetchSetupStatus: vi.fn(),
  saveSettings: vi.fn(),
  syncNow: vi.fn(),
  fetchGitHubApp: vi.fn(),
}));
vi.mock('../services/setup.api', async () => {
  // The error class is real — the screen distinguishes field problems from a
  // general failure by `instanceof`, so a stub would defeat the test.
  const actual = await vi.importActual<typeof import('../services/setup.api')>(
    '../services/setup.api',
  );
  return { ...actual, ...api };
});

// The Marketplace row's requests, answered at the network layer.
vi.mock('../../../lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/api')>();
  const { answeringMarketplace } = await import('../../../__tests__/marketplace-server');
  return { ...real, authFetch: answeringMarketplace(real.authFetch) };
});

import { SetupGate } from '../components/SetupGate';
import { SetupScreen } from '../components/SetupScreen';
import { SettingsProblems, type SettingStatus } from '../services/setup.api';
import { saveButton } from '../../../__tests__/save-button';
import { marketplaceServer } from '../../../__tests__/marketplace-server';

const KB = 'knowledge-base' as const;
/** What the server sends today: the folder names, the hook secret, the cleanup, and the sign-in and audit settings. */
const SETTINGS: SettingStatus[] = [
  { key: 'kbDirName', envVar: 'KB_DIR_NAME', section: KB, source: 'unset', value: '', configured: false, secret: false, restartToApply: true },
  // The layout settings carry no `envVar`: they are entered here and nowhere else.
  { key: 'knowledgeBaseDir', section: KB, source: 'unset', value: '', configured: false, secret: false, restartToApply: true },
  { key: 'skillsDir', section: KB, source: 'unset', value: '', configured: false, secret: false, restartToApply: true },
  { key: 'pluginsDir', section: KB, source: 'unset', value: '', configured: false, secret: false, restartToApply: true },
  { key: 'retireMergedBranches', envVar: 'RETIRE_MERGED_BRANCHES', section: KB, source: 'unset', value: '', configured: false, secret: false, restartToApply: false },
  { key: 'oidcIssuerUrl', envVar: 'OIDC_ISSUER_URL', section: 'sign-in', source: 'unset', value: '', configured: false, secret: false, restartToApply: false },
  { key: 'oidcClientSecret', envVar: 'OIDC_CLIENT_SECRET', section: 'sign-in', source: 'unset', configured: false, secret: true, restartToApply: false },
  { key: 'auditRetentionDays', envVar: 'AUDIT_RETENTION_DAYS', section: 'audit', source: 'unset', value: '', configured: false, secret: false, restartToApply: false, blankMeansDefault: true },
];

beforeEach(() => {
  api.fetchSetupStatus.mockReset();
  api.saveSettings.mockReset();
  api.syncNow.mockReset();
  api.fetchGitHubApp.mockReset().mockResolvedValue({ registeredBy: null, app: null, installation: null });
  marketplaceServer.reset();
});

const APP = <div>The application</div>;

/**
 * The gate holds only while a start runs or after one failed (D114): a
 * deployment has nothing to be set up first, so it never shows a form.
 */
describe('SetupGate', () => {
  it('lets a started deployment straight through', async () => {
    api.fetchSetupStatus.mockResolvedValue({ complete: true, isAdmin: true, settings: SETTINGS });
    render(<SetupGate>{APP}</SetupGate>);
    expect(await screen.findByText('The application')).toBeInTheDocument();
  });

  /**
   * The check guards against a deployment that has not started; it is not an
   * authorisation boundary. Blocking on a transient failure would lock everyone
   * out of a deployment that works.
   */
  it('opens the gate when the status check itself fails', async () => {
    api.fetchSetupStatus.mockRejectedValue(new Error('offline'));
    render(<SetupGate>{APP}</SetupGate>);
    expect(await screen.findByText('The application')).toBeInTheDocument();
  });

  it('claims nothing until the answer is in', () => {
    api.fetchSetupStatus.mockReturnValue(new Promise(() => {}));
    render(<SetupGate>{APP}</SetupGate>);
    expect(screen.queryByText('The application')).toBeNull();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('tells a non-admin the deployment is starting, not the app, and nothing about why', async () => {
    api.fetchSetupStatus.mockResolvedValue({
      complete: false,
      isAdmin: false,
      // A cause reaching a non-admin is still not theirs to read.
      kbInit: { kind: 'write-refused', cause: 'The token cannot push to main.' },
    });
    render(<SetupGate>{APP}</SetupGate>);
    expect(await screen.findByRole('heading', { name: 'Starting up' })).toBeInTheDocument();
    expect(screen.getByText(/The deployment is starting\. It will be ready shortly/)).toBeInTheDocument();
    expect(screen.queryByText('The application')).toBeNull();
    expect(screen.queryByText(/cannot push/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells an admin the repositories are coming up while a start runs', async () => {
    api.fetchSetupStatus.mockResolvedValue({ complete: false, isAdmin: true, settings: SETTINGS });
    render(<SetupGate>{APP}</SetupGate>);
    expect(await screen.findByRole('heading', { name: 'Starting up' })).toBeInTheDocument();
    expect(screen.getByText(/bringing its repositories up/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never shows the settings form, whatever the status carries', async () => {
    api.fetchSetupStatus.mockResolvedValue({ complete: false, isAdmin: true, settings: SETTINGS });
    render(<SetupGate>{APP}</SetupGate>);
    await screen.findByRole('heading', { name: 'Starting up' });
    expect(screen.queryByRole('heading', { name: /Set up this deployment/ })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByTestId('deployment-rows')).toBeNull();
  });

  it('tells an admin why the start failed, and Check again lets them in once it has started', async () => {
    api.fetchSetupStatus.mockResolvedValueOnce({
      complete: false,
      isAdmin: true,
      settings: SETTINGS,
      kbInit: { kind: 'write-refused', cause: 'The token cannot push to main. Give it write access.' },
    });
    render(<SetupGate>{APP}</SetupGate>);
    expect(await screen.findByRole('heading', { name: 'This deployment could not start' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The token cannot push to main. Give it write access.');
    expect(screen.queryByText('The application')).toBeNull();

    api.fetchSetupStatus.mockResolvedValueOnce({ complete: true, isAdmin: true, settings: SETTINGS });
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('The application')).toBeInTheDocument();
    expect(api.fetchSetupStatus).toHaveBeenCalledTimes(2);
  });

  it('Check again while still starting keeps the page, then opens once the start is done', async () => {
    api.fetchSetupStatus.mockResolvedValue({ complete: false, isAdmin: false });
    render(<SetupGate>{APP}</SetupGate>);
    await screen.findByRole('heading', { name: 'Starting up' });
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(api.fetchSetupStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('heading', { name: 'Starting up' })).toBeInTheDocument();

    api.fetchSetupStatus.mockResolvedValue({ complete: true, isAdmin: false });
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('The application')).toBeInTheDocument();
  });
});

describe('SetupScreen: the Deployment rows', () => {
  it('has no first-run heading, no single form, and no repository fields', () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    expect(screen.queryByRole('heading', { name: /Set up this deployment/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save and continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
    for (const gone of ['Repository address', 'Access token', 'Token username', 'Main branch']) {
      expect(screen.queryByLabelText(gone)).toBeNull();
    }
    // One form per row, each with its own Save.
    const forms = screen.getAllByRole('form');
    expect(forms.map((f) => f.getAttribute('aria-label'))).toEqual(['Folders and updates', 'Single sign-on', 'Audit log']);
    for (const form of forms) expect(within(form).getAllByRole('button', { name: 'Save' })).toHaveLength(1);
    for (const row of ['row-knowledge-base', 'row-sign-in', 'row-audit']) {
      expect(screen.getByTestId(row)).toBeInTheDocument();
    }
  });

  it('puts the GitHub connection after the form rows and before Marketplace, then the page’s own rows', async () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} trailingRows={<div data-testid="trailing">x</div>} />);
    const rows = screen.getByTestId('deployment-rows');
    const order = [...rows.querySelectorAll('[data-testid]')]
      .map((el) => el.getAttribute('data-testid'))
      .filter((id) => ['row-knowledge-base', 'row-sign-in', 'row-audit', 'row-github', 'marketplace-deployment-section', 'trailing'].includes(id!));
    expect(order).toEqual(['row-knowledge-base', 'row-sign-in', 'row-audit', 'row-github', 'marketplace-deployment-section', 'trailing']);
    await waitFor(() => expect(api.fetchGitHubApp).toHaveBeenCalled());
  });

  it('the leftover-branch cleanup is a checkbox under Advanced, on by default, saved as false when cleared', async () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: SETTINGS });

    const advanced = within(screen.getByTestId('row-knowledge-base')).getByText(/^Advanced/, { selector: 'summary' });
    await userEvent.click(advanced);
    expect(advanced.closest('details')).toHaveAttribute('open');
    const box = screen.getByRole('checkbox', { name: 'Remove branches left over from merged change requests' });
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(box).not.toBeChecked();
    await userEvent.click(saveButton());

    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ retireMergedBranches: 'false' }));
  });

  it('a field put back to its stored value is no edit: the row’s Save has nothing to send', async () => {
    const stored = SETTINGS.map((s) =>
      s.key === 'knowledgeBaseDir' ? { ...s, source: 'stored' as const, value: 'Docs', configured: true } : s,
    );
    render(<SetupScreen settings={stored} onSaved={vi.fn()} />);
    const folder = screen.getByLabelText('Knowledge folder');
    await userEvent.type(folder, 'X');
    expect(saveButton()).toBeEnabled();
    await userEvent.type(folder, '{backspace}');
    expect(saveButton()).toBeDisabled();
  });

  it('a row’s Save sends that row’s edits only, and settles with "Saved"', async () => {
    const onSaved = vi.fn();
    render(<SetupScreen settings={SETTINGS} onSaved={onSaved} />);
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: SETTINGS });
    await userEvent.type(screen.getByLabelText('Skills folder'), 'skills');
    await userEvent.type(screen.getByLabelText('Provider address'), 'https://login.example.com');
    await userEvent.click(saveButton());

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    expect(api.saveSettings).toHaveBeenCalledWith({ skillsDir: 'skills' });
    const bar = within(screen.getByRole('form', { name: 'Folders and updates' })).getByTestId('save-bar');
    expect(bar).toHaveAttribute('data-state', 'saved');
    expect(bar).toHaveTextContent('Saved');
    // The sign-in edit is still there, and still its row's to save.
    expect(screen.getByLabelText('Provider address')).toHaveValue('https://login.example.com');
    expect(saveButton('Single sign-on')).toBeEnabled();
  });

  it('says a refused value in the row’s notice, marking the field, never under it', async () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    api.saveSettings.mockRejectedValue(
      new SettingsProblems({ skillsDir: 'The three folder names must differ.' }),
    );
    await userEvent.type(screen.getByLabelText('Skills folder'), 'KnowledgeBase');
    await userEvent.click(saveButton());

    const notice = await screen.findByTestId('row-problems-knowledge-base');
    expect(notice).toHaveTextContent('The three folder names must differ.');
    const field = screen.getByLabelText('Skills folder');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAttribute('aria-describedby', 'skillsDir-problem');
    // The notice is the only place the reason is said.
    expect(screen.getAllByText('The three folder names must differ.')).toHaveLength(1);
    const bar = within(screen.getByRole('form', { name: 'Folders and updates' })).getByTestId('save-bar');
    expect(bar).toHaveAttribute('data-state', 'failed');
    expect(bar).toHaveTextContent('Could not save. Your change is still here.');
    expect(field).toHaveValue('KnowledgeBase');
  });

  it('says a problem about a field the form does not draw in the row', async () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    api.saveSettings.mockRejectedValue(new SettingsProblems({ somethingElse: 'That value is not allowed.' }));
    await userEvent.type(screen.getByLabelText('Plugins folder'), 'plugins');
    await userEvent.click(saveButton());
    expect(await within(screen.getByTestId('row-knowledge-base')).findByRole('alert')).toHaveTextContent(
      'That value is not allowed.',
    );
  });

  it('opens Advanced when the problem is inside it', async () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    const advanced = within(screen.getByTestId('row-knowledge-base')).getByText(/^Advanced/, { selector: 'summary' }).closest('details')!;
    expect(advanced).not.toHaveAttribute('open');
    api.saveSettings.mockRejectedValue(new SettingsProblems({ kbDirName: 'Use letters, digits and hyphens.' }));
    await userEvent.type(screen.getByLabelText('Knowledge folder'), 'Docs');
    await userEvent.click(saveButton());
    await waitFor(() => expect(advanced).toHaveAttribute('open'));
    expect(await screen.findByTestId('row-problems-knowledge-base')).toHaveTextContent('Use letters, digits and hyphens.');
  });

  /**
   * A stored secret is never sent back, so there is nothing to prefill. The
   * field says what leaving it blank means instead of looking empty-and-unset.
   */
  it('does not pretend to show a saved secret', () => {
    render(
      <SetupScreen
        settings={SETTINGS.map((s) => (s.key === 'oidcClientSecret' ? { ...s, source: 'stored' as const, configured: true } : s))}
        onSaved={vi.fn()}
      />,
    );
    const secret = screen.getByLabelText('Application secret');
    expect(secret).toHaveValue('');
    expect(secret).toHaveAttribute('placeholder', 'Saved. Type to replace');
  });

  /**
   * A value the environment supplies cannot be overwritten from a browser —
   * the server refuses it, so offering an input would be a lie. The variable is
   * named instead, which is the actionable thing.
   */
  it('lists what the environment sets instead of offering to edit it', () => {
    render(
      <SetupScreen
        settings={SETTINGS.map((s) => (s.key === 'kbDirName' ? { ...s, source: 'env' as const, value: 'kb', configured: true } : s))}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Folder name')).toBeNull();
    const list = screen.getByRole('heading', { name: 'Set by the environment' }).parentElement!;
    expect(within(list).getByText('KB_DIR_NAME')).toBeInTheDocument();
    expect(within(list).queryByText('AUDIT_RETENTION_DAYS')).toBeNull();
  });

  it('shows the redirect URI to register with the provider', () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    expect(screen.getByText(`${window.location.origin}/api/auth/oidc/callback`)).toBeInTheDocument();
  });

  it('omits a form row the environment fully owns', () => {
    render(
      <SetupScreen
        settings={SETTINGS.map((s) => (s.section === 'sign-in' ? { ...s, source: 'env' as const, configured: true } : s))}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByRole('form', { name: 'Single sign-on' })).toBeNull();
    expect(screen.getByRole('form', { name: 'Folders and updates' })).toBeInTheDocument();
  });

  it('a save that needs a restart says so in its bar and above the rows, and still refreshes', async () => {
    const onSaved = vi.fn();
    render(<SetupScreen settings={SETTINGS} onSaved={onSaved} />);
    api.saveSettings.mockResolvedValue({ restartRequired: true, complete: true, settings: SETTINGS });
    await userEvent.type(screen.getByLabelText('Knowledge folder'), 'Docs');
    await userEvent.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(await screen.findByText(/restart it\s+when convenient/)).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: 'Folders and updates' })).getByTestId('save-bar')).toHaveTextContent(
      'Saved. Restart this deployment to apply it.',
    );
  });

  it('a save that needs no restart claims none', async () => {
    const onSaved = vi.fn();
    render(<SetupScreen settings={SETTINGS} onSaved={onSaved} />);
    api.saveSettings.mockResolvedValue({ restartRequired: false, complete: true, settings: SETTINGS });
    await userEvent.type(screen.getByLabelText('Keep events for'), '30');
    await userEvent.click(saveButton('Audit log'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.saveSettings).toHaveBeenCalledWith({ auditRetentionDays: '30' });
    expect(screen.queryByText(/when convenient/)).toBeNull();
    expect(screen.queryByText(/needs a restart/)).toBeNull();
  });

  /** The agent guide is served by the platform: there is no file name to choose. */
  it('offers no guide file name', () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('Knowledge folder')).toBeInTheDocument();
    expect(screen.queryByLabelText('Agent guide file')).toBeNull();
  });
});

describe('SetupScreen — the three root folders', () => {
  it('are in the main part of Folders and updates, not under Advanced', () => {
    render(<SetupScreen settings={SETTINGS} onSaved={vi.fn()} />);
    for (const label of ['Knowledge folder', 'Skills folder', 'Plugins folder']) {
      const field = screen.getByLabelText(label);
      expect(field.closest('form')).toHaveAccessibleName('Folders and updates');
      // The nearest disclosure is the row itself, not its Advanced box.
      expect(field.closest('details')).toBe(screen.getByTestId('row-knowledge-base'));
      // Nothing about what the repository holds: that came from the connection test, which is gone.
      expect(field).not.toHaveAttribute('list');
    }
    expect(screen.getByText(/The three folder names must differ\. Case matters/)).toBeInTheDocument();
  });
});

describe('SetupScreen — remote sync panel', () => {
  const SYNC_SETTING: SettingStatus = {
    key: 'kbSyncSecret', envVar: 'KB_SYNC_SECRET', section: KB, source: 'unset', configured: false, secret: true, restartToApply: false,
  };
  const SYNC = {
    url: 'https://hexis.example.test/api/sync',
    last: {
      at: Date.UTC(2026, 8, 4, 12, 0, 0),
      by: 'github-signature',
      status: 'synced' as const,
      results: [{ branch: 'main', outcome: 'updated' as const, from: 'aaa', to: 'bbb' }],
    },
  };

  it('shows the address a hook calls, a copy button and Update now', () => {
    render(<SetupScreen settings={[...SETTINGS, SYNC_SETTING]} sync={SYNC} onSaved={() => {}} />);
    expect(screen.getByText('https://hexis.example.test/api/sync/<branch>')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy the hook address' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update now' })).toBeTruthy();
  });

  it('keeps the panel when the secret is set by the environment', () => {
    const fromEnv: SettingStatus = { ...SYNC_SETTING, source: 'env', configured: true };
    render(<SetupScreen settings={[...SETTINGS, fromEnv]} sync={SYNC} onSaved={() => {}} />);
    expect(screen.getByText('KB_SYNC_SECRET')).toBeTruthy();
    expect(screen.getByText('https://hexis.example.test/api/sync/<branch>')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update now' })).toBeTruthy();
  });

  it('says what the last sync did, and Update now reports the result and refreshes', async () => {
    api.syncNow.mockResolvedValue({
      ok: true,
      status: 'synced',
      results: [
        { branch: 'main', outcome: 'updated' },
        { branch: 'ali/x', outcome: 'up-to-date' },
      ],
    });
    const onSaved = vi.fn();
    render(<SetupScreen settings={[...SETTINGS, SYNC_SETTING]} sync={SYNC} onSaved={onSaved} />);
    expect(screen.getByText(/Last update .* by github-signature: main updated\./)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await waitFor(() => expect(screen.getByText('Updated: main updated, ali/x up to date.')).toBeTruthy());
    expect(api.syncNow).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalled();
    // Update now saves nothing.
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('a conflict comes back as the branch’s own message', async () => {
    api.syncNow.mockResolvedValue({
      ok: false,
      status: 'partial',
      results: [
        { branch: 'main', outcome: 'conflict', error: 'main is not in sync yet: a.md changed both in Hexis and on the git host.' },
      ],
    });
    render(<SetupScreen settings={[...SETTINGS, SYNC_SETTING]} sync={{ ...SYNC, last: null }} onSaved={() => {}} />);
    expect(screen.getByText('No updates since this server started.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await waitFor(() => expect(screen.getByText(/main is not in sync yet: a\.md changed both/)).toBeTruthy());
  });

  it('a failure to ask is said in the panel', async () => {
    api.syncNow.mockRejectedValue(new Error('Couldn’t get the latest changes (502)'));
    render(<SetupScreen settings={[...SETTINGS, SYNC_SETTING]} sync={SYNC} onSaved={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Update now' }));
    expect(await screen.findByText('Couldn’t get the latest changes (502)')).toBeInTheDocument();
  });

  it('when the whole knowledge-base row is env-set: the panel in a row of its own, with no Save', () => {
    const KB_FROM_ENV: SettingStatus[] = SETTINGS.map((s) =>
      s.section === 'knowledge-base' ? { ...s, envVar: s.envVar ?? 'X', source: 'env', configured: true } : s,
    );
    render(
      <SetupScreen
        settings={[...KB_FROM_ENV, { ...SYNC_SETTING, source: 'env', configured: true }]}
        sync={{ url: 'https://hexis.example.test/api/sync', last: null }}
        onSaved={() => {}}
      />,
    );
    expect(screen.queryByRole('form', { name: 'Folders and updates' })).toBeNull();
    expect(screen.getByText('https://hexis.example.test/api/sync/<branch>')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update now' })).toBeTruthy();
    const row = screen.getByRole('group', { name: 'Updates from your git host' });
    expect(row).toHaveTextContent('Set by the environment');
    expect(within(row).queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
