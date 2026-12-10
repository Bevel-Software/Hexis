/**
 * What the settings module offers the other modules. A consumer outside the
 * module imports from here, never from the files: they are the module's own
 * layout and free to move. Export what another module needs; nothing more.
 */
// Whether the deployment is registered with Claude, for the page that offers
// the Cowork route (External agent access): read each time its plugins row is
// opened, and again on a retry.
export { useMarketplaceRegistration } from './useMarketplaceRegistration';
export { isSettingsNavPath, registrySettingsPages, useMenuSections, useSettingsNavPaths } from './settings-nav-items';
export type { MenuSections } from './settings-nav-items';
// Which row of the Deployment page arrives open: the setup form decides it for the rows it holds.
export { RowArrival } from './row-arrival';
// "What agents are told", the closed last line of the connect card on External agent access.
export { AgentInstructionsCard } from './components/AgentInstructionsCard';
