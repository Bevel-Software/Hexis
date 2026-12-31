import type { ReactNode } from 'react';
import { Button } from '../../../shared/components';
import { FullScreenWait } from '../../workspace/components/FullScreenView';
import { useSetupStatus } from '../hooks/useSetupStatus';

/**
 * Stands between a signed-in session and the application, and lets it
 * through once the deployment has started.
 *
 * A deployment has nothing to be set up first (D114): it keeps a repository
 * itself from its first start, and its first step is to make a space, in the
 * application. So the gate holds only while a start is still running on a
 * server-worker, or when a start failed: every surface behind it reads from
 * repositories that are not there yet, and letting someone in would show
 * them a broken tree and a stream of failed requests.
 *
 * An admin is told why the start failed, because they are the one who can
 * do something about it. Anyone else is told to come back.
 *
 * A FAILED STATUS CHECK OPENS THE GATE. The check is a guard against a
 * deployment that has not started, not an authorisation boundary: if it
 * cannot be reached, the app behind it is no less usable than it was, and
 * blocking on a transient network failure would lock everyone out of a
 * working deployment.
 */
export function SetupGate({ children }: { children: ReactNode }) {
  // The status is read the shared way (`useSetupStatus`): only the latest
  // read lands, so a late answer cannot undo what a newer one said.
  const { status, failed, loaded, refresh } = useSetupStatus();

  if (!loaded) {
    return (
      <div className="flex h-full items-center justify-center bg-surface text-ui text-ink-muted">
        <FullScreenWait />
        Loading…
      </div>
    );
  }

  if (!status || failed || status.complete) return <>{children}</>;

  const failure = status.isAdmin ? status.kbInit : undefined;
  return (
    <div className="flex h-full items-center justify-center bg-sunken px-6">
      <div className="max-w-[52ch] text-center">
        <h1 className="text-title font-semibold text-ink">{failure ? 'This deployment could not start' : 'Starting up'}</h1>
        <p className="mt-2 text-body text-ink-muted">
          {failure
            ? 'Its repositories could not be brought up. Fix what is said below, then restart the server.'
            : status.isAdmin
              ? 'The deployment is bringing its repositories up. This page opens by itself when it is done.'
              : 'The deployment is starting. It will be ready shortly; try again in a few minutes.'}
        </p>
        {failure && (
          <p className="mt-4 rounded-md bg-surface px-4 py-3 text-left text-ui text-ink" role="alert">
            {failure.cause}
          </p>
        )}
        <Button variant="outline" size="sm" className="mt-6" onClick={refresh}>
          Check again
        </Button>
      </div>
    </div>
  );
}
