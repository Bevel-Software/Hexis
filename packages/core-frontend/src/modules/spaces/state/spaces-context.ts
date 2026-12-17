import { createContext, useContext } from 'react';
import type { SpaceSummary } from '../services/spaces.api';
import type { ReachableSpace } from '../utils/space-location';

export interface SpacesState {
  /** The spaces this person may open, in both apps. Empty while loading, and when the list could not be read. */
  spaces: readonly ReachableSpace[];
  /** Whether this person may make, change and remove spaces. */
  mayManage: boolean;
  /** True until the first answer, or the first failure. */
  loading: boolean;
  /**
   * The list was read. An empty list then means the deployment has no space
   * yet (D114), and the surfaces draw the list of spaces with nothing in it.
   * False while loading and when it could not be read: they then draw what
   * they drew before spaces existed.
   */
  known: boolean;
  /** Read the list again. Call it after anything that changes a space. */
  refresh(): Promise<void>;
  /** Put a space the server just answered into the list at once. The list is read again only when a read was already under way. */
  put(space: SpaceSummary): void;
}

/**
 * With no provider above: no spaces. Every surface then draws what it drew
 * before spaces existed, which is also what a failed or empty list gives.
 */
const NO_SPACES: SpacesState = {
  spaces: [],
  mayManage: false,
  loading: false,
  known: false,
  refresh: async () => {},
  put: () => {},
};

export const SpacesContext = createContext<SpacesState>(NO_SPACES);

/** The deployment's spaces, loaded once by `SpacesProvider`. */
export function useSpaces(): SpacesState {
  return useContext(SpacesContext);
}
