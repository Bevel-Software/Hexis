import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useSpaces } from '../state/spaces-context';
import { currentSpaceAddresses, parseSpaceAddress, type SpaceLocation } from '../utils/space-address';

/**
 * The place in a space this tab's address names, or null when the address
 * is another page. The one way a component reads a space, a branch or a file
 * out of the address: nobody takes `location.pathname` apart by hand.
 */
export function useSpaceLocation(): SpaceLocation | null {
  const { pathname, search } = useLocation();
  // Read so that a changed list of spaces draws this again. The list itself
  // is the one the builders read, which the provider sets before its children draw.
  useSpaces();
  const known = currentSpaceAddresses();
  return useMemo(() => parseSpaceAddress(pathname, search, known), [pathname, search, known]);
}
