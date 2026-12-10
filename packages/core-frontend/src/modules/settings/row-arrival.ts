import { createContext } from 'react';

/**
 * Whether a row of the Deployment page arrives open by the page's own choice
 * (`DeploymentRow`'s `arrivesOpen`), so no row the address names by its anchor
 * arrives open beside it: the rows share one group, and at most one of them
 * is open.
 */
export const RowArrival = createContext(false);
