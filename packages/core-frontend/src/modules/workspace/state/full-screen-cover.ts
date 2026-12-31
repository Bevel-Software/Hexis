import { createContext, useContext } from 'react';

/** What `FullScreenCover` (`components/FullScreenView.tsx`) says to the app under it. */
export interface FullScreenCoverState {
  /** Whether the loading cover is up. */
  covered: boolean;
  /** Asks for the cover, until the function it answers is called. */
  hold(): () => void;
}

/** With no cover above, a wait asks nobody and nothing is covered. */
export const FullScreenCoverContext = createContext<FullScreenCoverState>({
  covered: false,
  hold: () => () => {},
});

/** Whether the loading cover is up. What is under it cannot take the focus until it is gone. */
export function useFullScreenCovered(): boolean {
  return useContext(FullScreenCoverContext).covered;
}
