/**
 * The page entry `full-screen-link.browser.ts` bundles: the REAL app shell on
 * `#root`, booted the way `apps/web` boots it. Nothing here stands in for the
 * app; what it asks the server is answered at the network by the test.
 */
import { createRoot } from 'react-dom/client';
import { CoreAppShell, loadServerConfig, makeRegistry } from '../../src/index';

const root = document.getElementById('root')!;
void loadServerConfig().then(() => createRoot(root).render(<CoreAppShell registry={makeRegistry({})} />));
