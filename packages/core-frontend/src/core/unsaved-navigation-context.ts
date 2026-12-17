import { createContext, useCallback, useContext } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * The hooks and context behind the held-location provider
 * (`unsaved-navigation.tsx`), in a file of their own: fast refresh only
 * allows component files to export components, and the dirty editors all
 * over the app import the guard hook from here.
 */

/**
 * What one dirty editor registers while it holds unsaved work.
 *
 * `describe` must read the CURRENT unsaved work, through a ref or state the
 * component keeps current, not values closed over at registration time: the
 * provider keeps the FIRST registered guard object while the editor stays
 * dirty, and re-registrations that only change identity are no-ops.
 */
export interface UnsavedNavigationGuard {
  /** The unsaved work, named the way the question will name it. */
  describe(): string;
}

export interface UnsavedNavigationContextValue {
  /**
   * Register `guard` when no guard is active; null clears. Repeated non-null
   * registrations are no-ops: the FIRST registered guard object stays while
   * the editor stays dirty, and `describe` reads current state by contract.
   * Stable, so handlers can call it inline.
   */
  setGuard(guard: UnsavedNavigationGuard | null): void;
  /**
   * The location the route tree renders: the live one whenever nothing is
   * held, the held one while a question is open. Always defined inside a
   * provider, and never toggled on and off (see unsaved-navigation.tsx).
   */
  routeLocation: ReturnType<typeof useLocation>;
}

export const UnsavedNavigationContext = createContext<UnsavedNavigationContextValue | null>(null);

/** The guard setter, for a dirty editor to register and clear itself with. */
export function useUnsavedNavigationGuardSetter(): (guard: UnsavedNavigationGuard | null) => void {
  const ctx = useContext(UnsavedNavigationContext);
  // Depend on the setter function, not the context object: the value changes
  // identity whenever the held location does, and a setter that churned with
  // it would re-run every registration effect below it on each hold and
  // answer. The setter itself is state, and stable for the app's life.
  const setGuard = ctx?.setGuard;
  return useCallback(
    (guard) => {
      // A setter without a provider is a no-op rather than a crash: nothing
      // is holding anything, which is the state the slice really is in.
      setGuard?.(guard);
    },
    [setGuard],
  );
}
