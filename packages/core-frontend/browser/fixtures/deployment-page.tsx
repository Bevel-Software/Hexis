/**
 * The page entry `deployment-rows.browser.ts` bundles: the REAL Deployment
 * page, as an admin sees it, mounted on `#root`. Nothing here stands in for
 * the page, the form or the rows; what the page asks the server is answered
 * at the network by the test (`page.route`), the way the server would.
 */
import { createRoot } from 'react-dom/client';
import { AdminContext, type AdminContextValue } from '../../src/modules/admin';
import { AppRegistryContext, EMPTY_REGISTRY } from '../../src/core/registry';
import { ConfirmProvider } from '../../src/shared/components';
// Imported as the app shell imports it (`CoreAppShell`): this entry stands
// where the shell does, routing `/deployment` to the page.
import { DeploymentPage } from '../../src/modules/settings/components/DeploymentPage';
// The first-run screen, as the app shell stands it before the application.
import { SetupGate } from '../../src/modules/setup/components/SetupGate';

declare global {
  interface Window {
    /** Mount the Deployment page on `#root`, as an admin. */
    mountDeploymentPage(): void;
    /** Mount the first-run gate on `#root`: the setup form while the deployment is not set up. */
    mountFirstRunSetup(): void;
  }
}

window.mountDeploymentPage = () => {
  const host = document.getElementById('root');
  if (!host) throw new Error('no #root to mount on');
  createRoot(host).render(
    <AppRegistryContext.Provider value={EMPTY_REGISTRY}>
      <AdminContext.Provider value={{ isAdmin: true } as AdminContextValue}>
        {/* The app's confirmation dialog, which the shell puts above every
            route (`CoreAppShell`): the page asks through it before removing
            single sign-on. */}
        <ConfirmProvider>
          <DeploymentPage />
        </ConfirmProvider>
      </AdminContext.Provider>
    </AppRegistryContext.Provider>,
  );
};

window.mountFirstRunSetup = () => {
  const host = document.getElementById('root');
  if (!host) throw new Error('no #root to mount on');
  createRoot(host).render(
    <ConfirmProvider>
      <SetupGate>
        <div data-testid="application" />
      </SetupGate>
    </ConfirmProvider>,
  );
};
