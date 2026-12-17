import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  UNSAFE_NavigationContext,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router-dom';
import { ConfirmContext, type ConfirmRequest } from '../shared/components';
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

/** Two locations are the same page when pathname and search match: a
    fragment-only step (an in-page anchor) changes nothing a page owns. */
function addressOf(location: { pathname: string; search: string }): string {
  return `${location.pathname}?${location.search}`;
}

/** The router's position in history, for the inverse-delta restore of a
    declined back or forward step. The memory history of tests exposes it
    directly; the browser history keeps it in the session entry's state
    (react-router writes `idx` there itself). */
function historyIndex(navigator: unknown): number | null {
  const byMemory = (navigator as { index?: unknown }).index;
  if (typeof byMemory === 'number') return byMemory;
  const byBrowser = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof byBrowser === 'number' ? byBrowser : null;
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
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const navigationType = useNavigationType();
  const ask = useContext(ConfirmContext);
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
  /** How the navigation the standing question is about arrived: the decline
      restores differently for a browser back or forward step (a real history
      entry to walk back onto) than for a push-style navigation (an entry to
      replace). State, not a ref, because it is decided during render. */
  const [pendingNavType, setPendingNavType] = useState<'POP' | 'PUSH' | 'REPLACE'>('POP');
  // Refs for the ask's async tail: it must judge and adopt whatever is live
  // THEN, not the values its closure captured before the dialog opened.
  // Synced in a layout effect, before paint and before any promise tail,
  // which only ever runs as a microtask after some event's commit.
  const liveRef = useRef(live);
  const renderRef = useRef(render);
  /** The history index of the held entry, synced while nothing is asked. */
  const indexRef = useRef<number | null>(null);
  /** How the navigation that opened the standing question arrived. */
  const navTypeRef = useRef<'POP' | 'PUSH' | 'REPLACE'>('POP');
  /** The standing ask, if any; aborting it withdraws the open dialog. */
  const askLifeRef = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    liveRef.current = live;
    renderRef.current = render;
    navTypeRef.current = pendingNavType;
    // While a question stands, the index points at the TARGET; the held
    // entry's index is the last one seen with no question open.
    if (pending === null) {
      indexRef.current = historyIndex(navigator);
    }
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
  } else if (settling && pending !== null && addressOf(live) === addressOf(render)) {
    // The homing navigation landed: the question is answered, close it.
    setSettling(false);
    setPending(null);
  } else if (live !== render) {
    if (guard === null) {
      setRender(live);
    } else if (addressOf(live) === addressOf(render)) {
      // Same page, different entry: a same-place navigation (new state) or
      // a hash-only step (an in-page anchor). Nothing here leaves the page.
      // While no question stands, adopt the entry as the held baseline, so
      // a later decline restores the newest state and address.
      if (pending === null) setRender(live);
      // With a question open, the standing one covers it.
    } else if (pending === null || placeOf(pending) !== placeOf(live)) {
      // A different page while holding. The first one asks; a newer one
      // replaces the pending target and the open ask resolves against the
      // newest (accept adopts whatever is live then). An address that is
      // already the pending target is not a new navigation: it is the
      // standing one still arriving (or the decline's homing one, under
      // `settling`), and must not clear that settle.
      setPending(live);
      setSettling(false);
      setPendingNavType(navigationType);
    }
  }

  useEffect(() => {
    if (pending === null || guard === null || askingRef.current || !ask) return;
    askingRef.current = true;
    const described = guard.describe();
    const life = new AbortController();
    askLifeRef.current = life;
    const request: ConfirmRequest = {
      title: 'Unsaved changes',
      message: `Your changes to ${described} are not saved. Leave anyway?`,
      confirmLabel: 'Leave anyway',
      destructive: true,
    };
    ask(request, life.signal).then(({ confirmed }) => {
      // A question that was withdrawn (the guard cleared while it stood) or
      // superseded is no longer standing: its answer runs nothing.
      if (askLifeRef.current !== life) return;
      askLifeRef.current = null;
      askingRef.current = false;
      if (confirmed) {
        // Whatever the address says now (a redirect may have advanced the
        // live location while the question was open) goes through.
        setSettling(false);
        setRender(liveRef.current);
        setPending(null);
      } else {
        // Stay: the rendered tree never changed, so only the address has
        // to come back to it. The question stays OPEN until that address
        // has actually landed: the router update and this promise tail are
        // not one batch, and a render between them would see the question
        // cleared while the address still says the target and re-ask for
        // what was just declined. The adopt-or-hold step closes it via
        // `settling` once the address is back on the held place.
        setSettling(true);
        const held = renderRef.current;
        if (navTypeRef.current === 'POP') {
          // The answered navigation was a browser back or forward step: the
          // router already sits on a real history entry, and replacing it
          // would destroy it (a declined Back would erase the page behind
          // the editor). Step back by the inverse history delta instead,
          // which lands on the untouched held entry. Without a readable
          // index, a plain push is the safe fallback: it adds an entry
          // rather than rewriting one.
          const now = historyIndex(navigator);
          const delta =
            now === null || indexRef.current === null ? 0 : indexRef.current - now;
          if (delta !== 0) {
            navigate(delta);
            return;
          }
        }
        // A push-style navigation added its own entry: replacing it keeps
        // the declined target from staying in this tab's history as a page
        // the person declined.
        navigate(
          { pathname: held.pathname, search: held.search, hash: held.hash },
          { replace: true, state: held.state },
        );
      }
    });
  }, [pending, guard, ask, navigate, navigator]);

  // The guard cleared while a question stood (the editor saved or unmounted
  // with the question open): the question is over. Withdraw the open dialog;
  // its answer, whenever it comes, is ignored by the token check above.
  useEffect(() => {
    if (guard !== null || pending !== null) return;
    askingRef.current = false;
    const life = askLifeRef.current;
    askLifeRef.current = null;
    life?.abort();
  }, [guard, pending]);

  // The provider itself going away takes its open question with it. Aborting
  // withdraws the dialog from the confirm host, and the token check above
  // turns the late answer into a no-op, so nothing navigates or sets state
  // for a provider that is gone.
  useEffect(() => {
    return () => {
      const life = askLifeRef.current;
      askLifeRef.current = null;
      life?.abort();
    };
  }, []);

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
