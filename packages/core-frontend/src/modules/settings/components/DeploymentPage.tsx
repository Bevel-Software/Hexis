import { PageShell } from '../../../shared/components/PageShell';
import { Banner, Button } from '../../../shared/components';
import { SlotBoundary } from '../../../shared/components/SlotBoundary';
import { useAdmin } from '../../admin';
import { useSetupStatus } from '../../setup';
import { SetupScreen } from '../../setup/components/SetupScreen';
import { useAppRegistry } from '../../../core/registry';
import { AgentInstructionsCard } from './AgentInstructionsCard';
import { AppRegistrationsRow } from './AppRegistrationsRow';

/**
 * Deployment settings, routed at `/deployment` — the first-run setup screen
 * given a permanent address.
 *
 * Setup used to be reachable exactly once: the gate showed it while the
 * deployment was unconfigured and never again, so adding single sign-on (or
 * rotating its client secret, or renaming a branch) later meant knowing which
 * environment variable to set and restarting — the very thing the setup
 * screen exists to spare people. The FORM was never the limitation — the
 * backend accepts these writes from any admin at any time — only the door
 * was. This page is that door.
 *
 * It reuses `SetupScreen` whole rather than extracting the SSO half: the
 * knowledge-base connection and branch model are exactly as legitimate to
 * revisit, and one form means the env-lock rule, the connection test and the
 * restart notices cannot drift between first run and later.
 *
 * Admin-gated as presentation only — the backend enforces the same gate on
 * every settings endpoint, and non-admin status responses carry no settings
 * at all.
 */
export function DeploymentPage() {
  const { isAdmin } = useAdmin();
  // What the distribution adds to this page, if anything — see the slot.
  const { deploymentPanel: DeploymentPanel } = useAppRegistry();
  // Read the shared way (`useSetupStatus`: latest read wins, a failed read
  // keeps the last status). Non-admins never read: the endpoint would answer
  // them safely (status without settings), but this page has already told them
  // it is not theirs — a request whose answer nothing renders is noise.
  const { status, failed, loaded, refresh } = useSetupStatus(isAdmin);

  if (!isAdmin) {
    return (
      <PageShell title="Deployment" width="4xl">
        <div className="text-sm text-ink-muted">
          Admins only. Ask an admin if the sign-in method or the repository connection needs
          changing.
        </div>
      </PageShell>
    );
  }

  // What every connecting agent is told about this knowledge base, then the
  // app registrations (the clients that sign in with a secret). Workspace
  // settings, so they sit with the other workspace settings and not on the
  // page each member opens to connect their own agent. Core's last rows: only
  // a distribution's panel comes after them. They need no settings, so they
  // are there when those cannot be read. They wait for their first answer,
  // though: shown while they load, they would move into the form's column
  // when it arrives and start again, losing a row opened or an edit begun.
  const agentInstructions = (
    <>
      <AgentInstructionsCard />
      <AppRegistrationsRow />
    </>
  );

  // One column of closed rows, no outer card, as on External agent access: the
  // page fits one screen until a row is opened.
  return (
    <PageShell title="Deployment" width="3xl" card={false}>
      {!loaded && <div className="mt-6 text-sm text-ink-muted">Loading…</div>}

      {/* A failed fetch never clears `status`, so a refresh that breaks
          AFTER a save leaves the form (and any restart notice inside it)
          mounted below this banner — the failure costs a retry button, never
          the confirmation of what was just saved. The copy tells the two
          apart: nothing on screen yet is a load problem, a form still on
          screen is a refresh problem. */}
      {loaded && (failed || !status?.settings) && (
        <Banner tone="danger" role="alert" className="mt-6">
          {status?.settings
            ? "Couldn't refresh the deployment settings."
            : "Couldn't load the deployment settings."}
          <Button variant="outline" size="sm" className="ml-3" onClick={refresh}>
            Try again
          </Button>
        </Banner>
      )}

      {/* The form's rows, then Marketplace's and this page's own, in one column. */}
      {loaded && status?.settings ? (
          <SetupScreen
            settings={status.settings}
            sync={status.sync}
            oidcVerification={status.oidcVerification}
            repository={status.repository}
            kbInit={status.kbInit}
            onSaved={refresh}
            variant="settings"
            trailingRows={agentInstructions}
          />
      ) : (
        loaded && <div className="mt-6 space-y-3">{agentInstructions}</div>
      )}

      {/* The distribution's panel, last on the page and outside every
          condition above: it does not depend on the settings, so neither a
          load in flight nor a failed one takes it away.

          And the other way round: the panel is code core did not write, so
          it renders inside a boundary. A throw in it costs its own place on
          the page and not the form above — the form is where an admin fixes
          the sign-in or the repository connection, and must not go down with
          a panel it has nothing to do with. */}
      {DeploymentPanel && (
        <div className="mt-10" data-testid="deployment-panel">
          <SlotBoundary label="workspace panel">
            <DeploymentPanel />
          </SlotBoundary>
        </div>
      )}
    </PageShell>
  );
}
