import type { ReactNode } from 'react';
import { useSetupStatus } from '../hooks/useSetupStatus';
import { SetupScreen } from './SetupScreen';

/**
 * Stands between a signed-in session and the application, and only lets it
 * through once the deployment can reach its knowledge base.
 *
 * WHY IT SITS INSIDE THE AUTH GATE. Setup is not public — it is where a
 * repository URL and an access token are entered. It works on an unconfigured
 * deployment because the bootstrap admin (`ADMIN_EMAIL`) is recognised without
 * consulting the roles, so the one person who can finish setup can always
 * sign in even though nothing has been cloned yet.
 *
 * WHY NON-ADMINS GET A DIFFERENT SCREEN RATHER THAN THE APP. Every surface
 * behind here reads from a workspace that cannot exist yet; letting someone in
 * would show them a broken file tree and a stream of failed requests. "Still
 * being set up" is both true and useful, and it does not tell them what is
 * missing — that is the admin's business.
 *
 * A FAILED STATUS CHECK OPENS THE GATE. The check is a guard against an
 * unconfigured deployment, not an authorisation boundary: if it cannot be
 * reached, the app behind it is no less usable than it was, and blocking on a
 * transient network failure would lock everyone out of a working deployment.
 */
export function SetupGate({ children }: { children: ReactNode }) {
  // The status is read the shared way (`useSetupStatus`): only the latest
  // read lands, so a late answer cannot undo what a newer one said.
  const { status, failed, loaded, refresh } = useSetupStatus();

  // Nothing is claimed until the answer is in. Rendering the app here and
  // replacing it a moment later would flash a broken workspace at exactly the
  // people this gate exists to protect from one.
  if (!loaded) {
    return (
      <div className="flex h-full items-center justify-center bg-surface text-ui text-ink-muted">
        Loading…
      </div>
    );
  }

  if (!status || failed || status.complete) return <>{children}</>;

  if (!status.isAdmin || !status.settings) {
    return (
      <div className="flex h-full items-center justify-center bg-sunken px-6">
        <div className="max-w-[46ch] text-center">
          <h1 className="text-title font-semibold text-ink">Still being set up</h1>
          <p className="mt-2 text-body text-ink-muted">
            An admin is connecting this deployment to the place its knowledge, skills and tools
            will live. It will be ready shortly; try again in a few minutes.
          </p>
        </div>
      </div>
    );
  }

  // A deployment that names no repository keeps one itself and never comes
  // here (D127). What does is one whose repository on a host cannot be
  // reached yet, or lacks an answer: the full form says which.
  return (
    <SetupScreen
      settings={status.settings}
      sync={status.sync}
      kbInit={status.kbInit}
      oidcVerification={status.oidcVerification}
      repository={status.repository}
      onSaved={refresh}
    />
  );
}
