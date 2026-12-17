import { useEffect, useState } from 'react';
import { Banner, Button, TextField } from '../../../shared/components';
import { DeploymentRow } from '../../settings/components/DeploymentRow';
import type { RowStatusText } from '../utils/row-status';
import {
  fetchGitHubApp,
  startGitHubAppInstallation,
  startGitHubAppRefresh,
  startGitHubAppRegistration,
  type GitHubAppStatus,
} from '../services/setup.api';

/** How a round trip to GitHub ended, as the address the browser came back on says. */
const OUTCOMES: Record<string, { tone: 'ok' | 'danger' | 'wait'; text: string }> = {
  connected: {
    tone: 'ok',
    text: 'GitHub is connected. A space can now be made from a repository there: choose it in the New space dialog.',
  },
  refreshed: { tone: 'ok', text: 'What this deployment reaches on GitHub was read again.' },
  'not-installed': {
    tone: 'danger',
    text: 'The app is not installed anywhere your GitHub account can reach. Install it from here.',
  },
  several: {
    tone: 'wait',
    text: 'The app is installed in more than one place you can reach. Install it from here and choose the one to connect.',
  },
  requested: {
    tone: 'wait',
    text: 'You asked an owner of the organisation to install the app. Come back here once they have.',
  },
  'not-yours': {
    tone: 'danger',
    text: 'That installation is not one your GitHub account can reach, so it was not connected. Install the app on an account or organisation you belong to.',
  },
  'nothing-to-write': {
    tone: 'danger',
    text: 'The app reaches no repository your own GitHub account can write to, so nothing was connected. Add a repository you can write to, or ask someone who can to connect it.',
  },
  state: { tone: 'danger', text: 'The round trip to GitHub could not be verified. Start it again from here.' },
  refused: { tone: 'danger', text: 'GitHub did not complete the connection. Start it again from here.' },
  unreachable: { tone: 'danger', text: 'GitHub could not be reached. Try again shortly.' },
  'not-registered': { tone: 'danger', text: 'This deployment has no GitHub App yet. Create it first.' },
  'already-registered': { tone: 'wait', text: 'This deployment already has its GitHub App. Install it to go on.' },
};

/** The outcome on the address, read once and taken off it, so a reload does not say it again. */
function takeOutcome(): string | null {
  const outcome = new URLSearchParams(window.location.search ?? '').get('github');
  if (!outcome) return null;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('github');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // The address stays as it is: the outcome is said once more on a reload, which is all that is lost.
  }
  return outcome;
}

/**
 * Send the browser to GitHub with the manifest: a form GitHub receives, not
 * a request of ours, because the app is created in the person's own GitHub
 * session.
 */
function postManifest(action: string, manifest: Record<string, unknown>): void {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = action;
  const field = document.createElement('input');
  field.type = 'hidden';
  field.name = 'manifest';
  field.value = JSON.stringify(manifest);
  form.appendChild(field);
  document.body.appendChild(form);
  form.submit();
}

/** What the closed row says: whether the deployment reaches GitHub, and where. */
function connectionStatus(status: GitHubAppStatus | null): RowStatusText | null {
  if (!status) return null;
  if (!status.app) return { text: 'Optional, not connected' };
  if (!status.installation) return { text: 'App created, not installed yet', waits: true };
  return { text: `Connected to ${status.installation.account || 'GitHub'}` };
}

/**
 * The deployment's connection to GitHub, as a row of the Deployment page: a
 * GitHub App, in the two steps that takes, each offered when the one before
 * it is done.
 *
 *  1. The app. A deployment registers its own, in one press, unless whoever
 *     operates it supplied one.
 *  2. The installation: the admin chooses, on GitHub, which repositories
 *     the app may reach.
 *
 * Nothing is typed and no token is created or stored: GitHub issues one for
 * an hour at a time. Which repository a space is made from is chosen where
 * the space is made, among those the connection reaches. A row with no Save:
 * each button acts at once.
 */
export function GitHubConnectionRow() {
  const [status, setStatus] = useState<GitHubAppStatus | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [outcome] = useState(takeOutcome);
  const [organization, setOrganization] = useState('');
  const [starting, setStarting] = useState(false);
  /** GitHub was opened in another tab: what was changed there is not known here until it is read again. */
  const [managed, setManaged] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetchGitHubApp()
      .then((found) => mounted && setStatus(found))
      .catch((err: unknown) => mounted && setFailed(err instanceof Error ? err.message : 'Could not read the GitHub connection.'));
    return () => {
      mounted = false;
    };
  }, []);

  /** One press that ends with the browser on GitHub; a failure to get there is said and the buttons come back. */
  async function leaveFor(go: () => Promise<void>, couldNot: string) {
    setFailed(null);
    setStarting(true);
    try {
      await go();
    } catch (err) {
      setFailed(err instanceof Error ? err.message : couldNot);
      setStarting(false);
    }
  }

  const register = () =>
    leaveFor(async () => {
      const { action, manifest } = await startGitHubAppRegistration(organization.trim());
      postManifest(action, manifest);
    }, 'Could not start creating the app.');

  /** Ask where on GitHub the app is installed, and go there. Asking is what starts the round trip. */
  const install = () =>
    leaveFor(async () => window.location.assign(await startGitHubAppInstallation()), 'Could not open GitHub.');

  /** Sign in on GitHub and come straight back, so what may be connected is read again. */
  const refresh = () =>
    leaveFor(async () => window.location.assign(await startGitHubAppRefresh()), 'Could not open GitHub.');

  /**
   * Open the installation's settings on GitHub IN ANOTHER TAB. Once the app
   * is installed, the address that installs it leads there, and GitHub
   * offers no way back from that page. The tab is opened at the press,
   * before the address is known, because a tab opened after an answer has
   * arrived is one browsers block.
   */
  async function manage() {
    setFailed(null);
    const tab = window.open('', '_blank');
    try {
      const address = await startGitHubAppInstallation();
      if (tab) {
        // The page on GitHub gets no handle on this one.
        tab.opener = null;
        tab.location.href = address;
        setManaged(true);
      } else {
        window.location.assign(address);
      }
    } catch (err) {
      tab?.close();
      setFailed(err instanceof Error ? err.message : 'Could not open GitHub.');
    }
  }

  const said = outcome ? (OUTCOMES[outcome] ?? OUTCOMES.refused!) : null;
  const installed = status?.installation ?? null;

  return (
    <DeploymentRow
      id="github"
      title="GitHub connection"
      status={failed && !status ? { text: 'Could not be read', danger: true } : connectionStatus(status)}
      testId="row-github"
      // Back from GitHub: what the trip came to is said in this row.
      arrivesOpen={outcome !== null}
    >
      <div className="space-y-5">
        <p className="text-detail text-ink-muted">
          Optional. Lets a space be made from a repository on GitHub without a token: this deployment gets a GitHub
          App, which you install on the repositories it may reach. A repository on any other host, or on GitHub with a
          token, needs none of this.
        </p>
        {said && (
          <Banner tone={said.tone} role="status">
            {said.text}
          </Banner>
        )}
        {failed && (
          <Banner tone="danger" role="alert">
            {failed}
          </Banner>
        )}

        {status && !status.app && (
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-detail font-medium text-ink">Organisation</span>
              <TextField
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  void register();
                }}
                placeholder="acme"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={starting}
                aria-describedby="github-organisation-help"
              />
              <span id="github-organisation-help" className="block text-meta text-ink-muted">
                The GitHub organisation that owns the repositories, as it appears in their addresses. Leave blank if
                they are under your own account.
              </span>
            </label>
            <Button type="button" variant="primary" size="sm" onClick={() => void register()} disabled={starting}>
              {starting ? 'Opening GitHub…' : 'Create the GitHub App'}
            </Button>
            <p className="text-meta text-ink-muted">
              GitHub asks you to confirm, then to choose which repositories the app may reach.
            </p>
          </div>
        )}

        {status?.app && !installed && (
          <div className="space-y-3">
            <p className="text-detail text-ink">
              The GitHub App <span className="font-medium">{status.app.slug}</span> is ready. Install it on the account
              or organisation that owns the repositories, and choose which ones it may reach.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="primary" size="sm" onClick={() => void install()} disabled={starting}>
                {starting ? 'Opening GitHub…' : 'Install the app on GitHub'}
              </Button>
              {/* Installed where this browser never came back from: by an
                  owner who approved it later, or in another browser. */}
              <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={starting}>
                Already installed? Check again
              </Button>
            </div>
          </div>
        )}

        {status?.app && installed && (
          <div className="space-y-2" data-testid="github-connection">
            <p className="text-detail text-ink-muted">
              Connected to <span className="font-medium text-ink">{installed.account || 'GitHub'}</span> through the
              app <span className="font-medium text-ink">{status.app.slug}</span>.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void manage()} disabled={starting}>
                Change repositories on GitHub
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={starting}>
                {starting ? 'Opening GitHub…' : 'Read them again'}
              </Button>
            </div>
            {managed ? (
              <Banner tone="wait" role="status" data-testid="github-managed">
                GitHub is open in another tab. When you have saved your changes there, come back here and press
                &ldquo;Read them again&rdquo;.
              </Banner>
            ) : (
              <p className="text-meta text-ink-muted">
                GitHub opens in another tab, where you choose which repositories the app reaches. Read them again
                afterwards: the New space dialog lists the ones your own GitHub account can write to, as they were
                when last read.
              </p>
            )}
          </div>
        )}
      </div>
    </DeploymentRow>
  );
}
