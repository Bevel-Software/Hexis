import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { useLocation } from 'react-router-dom';
import { Maximize2, Minimize2 } from 'lucide-react';
import { IconButton, useModalLayer, useLatestRef } from '../../../shared/components';
import { isFrameEscape } from '../utils/frameEscape';
import { isFullScreenAddress, useFullScreenView } from '../hooks/useFullScreenView';
import { FullScreenCoverContext } from '../state/full-screen-cover';

/**
 * Names the way in, so leaving the view can hand focus back to it: the
 * control that was pressed is withdrawn while the view fills the window, and
 * the one that comes back is a new element.
 */
export const FULL_SCREEN_ENTRY_SELECTOR = '[data-full-screen-entry]';

/** The way in: an icon button beside the file's other actions. */
export function FullScreenButton({ onEnter }: { onEnter(): void }) {
  return (
    <IconButton data-full-screen-entry="" aria-label="Full screen" title="Full screen" onClick={onEnter}>
      <Maximize2 size={14} />
    </IconButton>
  );
}

/**
 * The way out: one small control pinned to the viewport's top right, and
 * Escape.
 *
 * `fixed` and a layer above the surface it sits in, so neither the renderer's
 * own content nor an HTML page's iframe can scroll it away or cover it.
 * Escape goes through the modal layer stack: a dialog opened on top of the
 * view registers after it, so it is the topmost layer and takes Escape first.
 *
 * An Escape pressed inside a page's frame never reaches this document, so the
 * frame posts one the page left alone instead (`bevel.key`, see
 * `htmlSandbox.ts`), a task after the key. One that comes from a frame inside
 * `surface` (`isFrameEscape`) is pressed here again, on the document, so it
 * meets the app's document- and window-level Escape listeners in their usual
 * order — the modal layer's among them, so a card over the page takes it
 * first. A handler on an element of the app's does not see it: none of them
 * had focus. Any other window's message is not the view's to act on.
 */
export function ExitFullScreenButton({
  onExit,
  surface,
  ref,
}: {
  onExit(): void;
  /** The element filling the window; only frames inside it are heard. */
  surface: RefObject<HTMLElement | null>;
  /** The view moves focus here when it opens with none in the renderer. */
  ref?: Ref<HTMLButtonElement>;
}) {
  const isTopLayer = useModalLayer(true);
  const onExitRef = useLatestRef(onExit);
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !isTopLayer()) return;
      e.stopPropagation();
      onExitRef.current();
    }
    function onFrameKey(e: MessageEvent) {
      if (!isFrameEscape(e, surface.current)) return;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    }
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('message', onFrameKey);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('message', onFrameKey);
    };
  }, [isTopLayer, onExitRef, surface]);

  return (
    <IconButton
      ref={ref}
      data-testid="exit-full-screen"
      aria-label="Exit full screen"
      title="Exit full screen (Esc)"
      aria-keyshortcuts="Escape"
      onClick={onExit}
      className="fixed right-3 top-3 z-[41] bg-surface shadow-md"
    >
      <Minimize2 size={14} />
    </IconButton>
  );
}

/**
 * The classes that make the read pane fill the viewport: above the app's
 * chrome (the sidebar's grip is z-30, its drawer's scrim z-40 only at phone
 * width, where the view hides the toggle that opens it), BELOW the dialogs
 * and menus (z-50 and up), so a confirm opened from the renderer still shows
 * on top.
 */
export const FULL_SCREEN_SURFACE = 'fixed inset-0 z-40 overflow-auto bg-canvas';

/**
 * The app, and the one cover over it while a link that opens a file filling
 * the window (`?fullscreen=1`) is on its way to the file.
 *
 * The app is drawn around a file on every address: the toolbar, the file
 * tree, the pane that names the file and its branch. The view covers all of
 * that once the file is in. A person sent the link to read one page should
 * not see it before that either.
 *
 * The way to the file is several waits, each known to a different part of the
 * app: who is signed in, the list of spaces, which file an id is, the file
 * itself. Each draws {@link FullScreenWait} for as long as it lasts, and the
 * cover is up while any does. It stands here, above all of them, so it is one
 * element from the first wait to the last. A wait that ends as the next one
 * begins changes nothing on screen, nor where the focus is.
 *
 * `inert` keeps the focus and assistive technology out of everything drawn
 * inside, and `isolate` keeps every layer in there below the cover: the
 * sidebar is a drawer at z-50 on a phone. Only while the cover is up, since at
 * other times those layers are ordered against what is on the body. What a part
 * of the app puts on the body (a menu, a panel) is outside both, and opens only
 * by a press on a control that is inside.
 */
export function FullScreenCover({ children }: { children: ReactNode }) {
  const { search } = useLocation();
  const [waits, setWaits] = useState(0);
  const hold = useCallback(() => {
    setWaits((n) => n + 1);
    return () => setWaits((n) => n - 1);
  }, []);
  const covered = waits > 0 && isFullScreenAddress(search);
  const value = useMemo(() => ({ covered, hold }), [covered, hold]);
  return (
    <FullScreenCoverContext.Provider value={value}>
      <div className={covered ? 'isolate h-full' : 'h-full'} inert={covered}>
        {children}
      </div>
      {covered && <FullScreenLoading />}
    </FullScreenCoverContext.Provider>
  );
}

/**
 * Drawn by whatever stands between an address and its file, beside what it
 * shows in the app meanwhile. Draws nothing itself. In a layout effect, so
 * the cover is up before the browser paints the wait.
 */
export function FullScreenWait() {
  const { hold } = useContext(FullScreenCoverContext);
  useLayoutEffect(() => hold(), [hold]);
  return null;
}

/**
 * The cover: the window, and one quiet word.
 *
 * The same surface as the view itself, so nothing moves when the file takes
 * its place, and modal like it. And the same way out, in the same corner: the
 * cover hides the toolbar, so a read that never answers would otherwise leave
 * nothing to press. Leaving drops `?fullscreen=1`, and the wait goes on where
 * it used to be, in the app.
 *
 * Focus goes to the way out, and back to where it was when the cover goes,
 * unless something has taken it by then. The view that follows the cover
 * takes it for itself (`FileViewer`).
 */
function FullScreenLoading() {
  const { leave } = useFullScreenView();
  const surface = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  // Read while rendering: once the app is inert, its focus is gone.
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useLayoutEffect(() => exit.current?.focus({ preventScroll: true }), []);
  // Not in a layout effect: the app is still inert when those are cleaned up.
  useEffect(
    () => () => {
      if (document.activeElement === document.body) before?.focus({ preventScroll: true });
    },
    [before],
  );
  return (
    <div
      ref={surface}
      data-full-screen-loading=""
      role="dialog"
      aria-modal
      aria-label="Loading, full screen"
      className={`${FULL_SCREEN_SURFACE} flex items-center justify-center text-sm text-ink-muted`}
    >
      <span role="status" aria-live="polite">
        Loading…
      </span>
      <ExitFullScreenButton ref={exit} onExit={leave} surface={surface} />
    </div>
  );
}
