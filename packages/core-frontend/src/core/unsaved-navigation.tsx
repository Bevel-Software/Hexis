import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useConfirm } from '../shared/components';
import {
  UnsavedNavigationContext,
  type UnsavedNavigationContextValue,
  type UnsavedNavigationGuard,
} from './unsaved-navigation-context';

/**
 * Holding the route while a dirty editor asks "leave anyway?".
 *
 * `useBlocker` needs a data router and this app mounts a `BrowserRouter`, so
 * the guard works one level up: while a dirty editor is registered, the
 * provider FREEZES the location the route tree renders (the shell renders
 * `<Routes location={routeLocation}>`, and the overridden location propagates
 * to every nested route and `useLocation()` reader), asks through the app's
 * own confirm dialog, and only on "Leave anyway" lets the live location
 * through. On "stay" it navigates back to the held address, which restores
 * the URL; the rendered tree never changed. The editor, and its typed text,
 * stays mounted the whole time.
 *
 * The location is passed to `<Routes>` ALWAYS, the live one when nothing is
 * held, and never toggled on and off. The toggle is not cosmetic: `<Routes>`
 * with a `location` prop wraps its matches in an extra location-context
 * layer, so flipping between prop and no-prop swaps the element tree's shape
 * and React REMOUNTS the whole routed subtree. Flipped at hold time, that
 * remount would destroy the very draft the hold exists to protect.
 *
 * The registered guard is application state in THIS provider, not a module
 * singleton: whatever mounts inside the app registers here, and an unmount
 * clears it. Navigations with no guard pass straight through, and a
 * navigation to the place already held never re-asks: a second click on the
 * same target while a question is open leaves the one question standing.
 *
 * Hooks and context live in `unsaved-navigation-context.ts`.
 */

/** Two locations are the same place when the address is the same. */
function placeOf(location: { pathname: string; search: string; hash: string }): string {
  return `${location.pathname}?${location.search}#${location.hash}`;
}

export function UnsavedNavigationProvider({
  children,
}: {
  /** The routed tree, or a render function receiving `routeLocation`: how
      the shell feeds the (possibly held) location to its `<Routes>`. */
  children: ReactNode | ((routeLocation: UnsavedNavigationContextValue['routeLocation']) => ReactNode);
}) {
  const live = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [guard, setGuardState] = useState<UnsavedNavigationGuard | null>(null);
  /** The location the tree renders; tracks `live` except while holding. */
  const [render, setRender] = useState(live);
  /** The navigation an open question is about; null when nothing is held. */
  const [pending, setPending] = useState<typeof live | null>(null);
  /**
   * A decline's homing navigation is in flight. The router's location update
   * and the promise-tail state updates are NOT one batch: a render can land
   * with the question cleared while the address still says the target, and
   * the adopt-or-hold step below would then re-ask for the very navigation
   * that was just declined. While this stands, an address that has come back
   * to the held place closes the question instead of re-opening one.
   */
  const [settling, setSettling] = useState(false);
  // Refs for the ask's async tail: it must judge and adopt whatever is live
  // THEN, not the values its closure captured before the dialog opened.
  // Synced in a layout effect, before paint and before any promise tail,
  // which only ever runs as a microtask after some event's commit.
  const liveRef = useRef(live);
  const renderRef = useRef(render);
  useLayoutEffect(() => {
    liveRef.current = live;
    renderRef.current = render;
  });
  /** The ask in flight, if any. One question at a time. */
  const askingRef = useRef(false);

  /**
   * Presence-idempotent registration: swapping a dirty guard for another
   * dirty guard (every keystroke re-registers in the editor's effect) must
   * not re-render the provider, because a per-keystroke re-render here would
   * churn the location context under the whole routed tree. The FIRST guard
   * object stays; `describe` reads current state by contract.
   */
  const setGuard = useCallback((next: UnsavedNavigationGuard | null) => {
    setGuardState((prev) => ((prev === null) === (next === null) ? prev : next));
  }, []);

  // Adopt or hold each arriving location, decided during render so the tree
  // never paints the new page for a frame under an open question. Adoption
  // compares the location OBJECT: a same-place navigation carries a new
  // object with new state, and the tree must see it.
  if (guard === null && pending !== null) {
    // Nothing left to ask about: the editor settled (saved, or unmounted)
    // while the navigation was arriving. The live location goes through and
    // the question closes, decided here so the ask effect below never has
    // to reset state synchronously.
    setSettling(false);
    setRender(live);
    setPending(null);
  } else if (settling && pending !== null && placeOf(live) === placeOf(render)) {
    // The homing navigation landed: the question is answered, close it.
    setSettling(false);
    setPending(null);
  } else if (live !== render) {
    if (guard === null) {
      setRender(live);
    } else if (placeOf(live) !== placeOf(render)) {
      // A different address while holding. The first one asks; a newer one
      // replaces the pending target and the open ask resolves against the
      // newest (accept adopts whatever is live then). An address that is
      // already the pending target is not a new navigation: it is the
      // standing one still arriving (or the decline's homing one, under
      // `settling`), and must not clear that settle.
      if (pending === null || placeOf(pending) !== placeOf(live)) {
        setPending(live);
        setSettling(false);
      }
    }
    // Same place while holding: the standing question covers it.
  }

  useEffect(() => {
    if (pending === null || guard === null || askingRef.current) return;
    askingRef.current = true;
    const described = guard.describe();
    confirm({
      title: 'Unsaved changes',
      message: `Your changes to ${described} are not saved. Leave anyway?`,
      confirmLabel: 'Leave anyway',
      destructive: true,
    }).then(({ confirmed }) => {
      askingRef.current = false;
      if (confirmed) {
        // Whatever the address says now (a redirect may have advanced the
        // live location while the question was open) goes through.
        setSettling(false);
        setRender(liveRef.current);
        setPending(null);
      } else {
        // Stay: the rendered tree never changed, so only the address has
        // to come back to it. Replacing keeps the target entry from
        // staying in this tab's history as a page the person declined.
        //
        // The question stays OPEN until that address has actually landed:
        // the router update and this promise tail are not one batch, and a
        // render between them would see the question cleared while the
        // address still says the target and re-ask for what was just
        // declined. The adopt-or-hold step closes it via `settling` once
        // the address is back on the held place.
        setSettling(true);
        const held = renderRef.current;
        navigate(
          { pathname: held.pathname, search: held.search, hash: held.hash },
          { replace: true, state: held.state },
        );
      }
    });
  }, [pending, guard, confirm, navigate]);

  const value = useMemo<UnsavedNavigationContextValue>(
    () => ({
      setGuard,
      routeLocation: pending !== null ? render : live,
    }),
    [setGuard, pending, render, live],
  );
  return (
    <UnsavedNavigationContext.Provider value={value}>
      {typeof children === 'function' ? children(value.routeLocation) : children}
    </UnsavedNavigationContext.Provider>
  );
}
