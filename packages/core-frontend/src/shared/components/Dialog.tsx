import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
} from 'react';
import { X } from 'lucide-react';
import { useModalLayer } from './useModalLayer';
import { useLatestRef } from './useLatestRef';

/**
 * The one centered-modal primitive for the app. Before this existed every
 * dialog hand-rolled the same `fixed inset-0` overlay, focus trap, Escape
 * handler and header — so they drifted (three different backdrop tints, subtly
 * different a11y). Route everything through here instead.
 *
 * Backdrop is a dark 40%-opacity scrim (`bg-scrim`) — the standard the
 * gear-menu dialogs share. The panel is capped at 90vh and lays out as a flex
 * column: `header` and `footer` stay pinned while `children` scroll, so a long
 * body never pushes the dialog past the top/bottom of the viewport.
 *
 * Sizing: `size` maps to a Tailwind max-width. Use `sm`/`md` for short forms,
 * `2xl`/`4xl`/`5xl` for data-heavy panels (routines, roles).
 */

const SIZE_CLASS = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '4xl': 'max-w-4xl',
  '5xl': 'max-w-5xl',
} as const;

export type DialogSize = keyof typeof SIZE_CLASS;

interface DialogProps {
  open: boolean;
  onClose(): void;
  /** Rendered in the header bar, before the header actions and the close button (when there is one). */
  title: ReactNode;
  /**
   * Id of the element that describes the dialog (`aria-describedby`): the
   * question a confirmation asks, so a screen reader reads it with the title.
   */
  describedBy?: string;
  children: ReactNode;
  /** Pinned footer (e.g. action buttons). Omit for a bodyless dialog. */
  footer?: ReactNode;
  /** Extra controls in the header, left of the close button (when there is one). */
  headerActions?: ReactNode;
  size?: DialogSize;
  /**
   * When true, clicking the backdrop, pressing Escape, and the X button are all
   * inert — for dialogs that must not be dismissed mid-operation (submitting,
   * a one-time key still being shown, etc.).
   */
  busy?: boolean;
  /**
   * Leave the cross out of the header. Pair it with `busy` for a dialog whose
   * footer button must be the only way out (a one-time key): `busy` makes
   * Escape and the backdrop inert, `hideClose` removes the cross that would
   * otherwise sit there doing nothing. On its own it only hides the cross.
   */
  hideClose?: boolean;
  /**
   * Drop the default padded/scrolling body wrapper and render `children`
   * flush against the panel. For panels that own their own internal layout
   * (their own scroll regions, toolbars, split panes).
   */
  bare?: boolean;
  /** Extra classes for the body wrapper (ignored when `bare`). */
  bodyClassName?: string;
}

export function Dialog({
  open,
  onClose,
  title,
  describedBy,
  children,
  footer,
  headerActions,
  size = '2xl',
  busy = false,
  hideClose = false,
  bare = false,
  bodyClassName = '',
}: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  // What had the focus when the dialog opened, to give it back on close. Read
  // while rendering: a field's `autoFocus` takes the focus as the dialog is
  // committed, before any effect runs, and would be read as the opener there.
  const opener = useMemo(() => (open ? (document.activeElement as HTMLElement | null) : null), [open]);

  // Callers pass a fresh `onClose` arrow each render; mirror it into a ref so
  // the trap effect below doesn't re-fire (and re-snapshot focus) every render.
  const onCloseRef = useLatestRef(onClose);
  const busyRef = useLatestRef(busy);

  // Only the topmost open modal layer reacts to Escape / backdrop clicks, so a
  // nested modal (its own or a hand-rolled one that opts in) can be dismissed
  // without also closing this dialog behind it.
  const isTopLayer = useModalLayer(open);
  // Whether the pointer went DOWN on the scrim itself, with this dialog as
  // the top layer. Both halves matter, and both must be judged at mousedown:
  //
  // - A menu inside the dialog dismisses itself on `mousedown` and pops its
  //   layer as it unmounts, so by the time the scrim's `click` fires the
  //   dialog is topmost again — and would close on the same gesture that
  //   closed the menu. Escape peels one layer at a time; so does the scrim.
  // - A drag that STARTS inside the panel and releases on the scrim (text
  //   selection overshooting the panel edge) makes the browser fire `click`
  //   on their common ancestor — this scrim container. The panel's own
  //   stopPropagation can't help: the click never happened inside it. Only
  //   the mousedown target says where the gesture began.
  //
  // Recorded here rather than in each menu, so no menu has to learn to defer
  // its own pop.
  const scrimPointerDown = useRef(false);

  // Dialog a11y: move focus into the panel on open, trap focus + Escape closes
  // + restore focus on close.
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = opener;

    // Pull focus into the dialog so keyboard users can't tab straight into the
    // background behind the modal. Prefer the first focusable control; fall back
    // to the panel itself (which carries tabIndex={-1}) when the body is empty.
    const panel = panelRef.current;
    const firstFocusable = panel?.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    // A field that asked for the focus (`autoFocus`) already has it when this
    // runs, and keeps it: the first control is the header's Close, and Enter
    // there would shut a dialog the person was typing a name into.
    const alreadyInside = panel !== null && document.activeElement !== panel && panel.contains(document.activeElement);
    if (!alreadyInside) (firstFocusable ?? panel)?.focus?.();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (busyRef.current || !isTopLayer()) return;
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      const enabled = Array.from(focusable).filter((el) => !el.hasAttribute('disabled'));
      if (enabled.length === 0) return;
      const first = enabled[0];
      const last = enabled[enabled.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
    // The refs are stable for the component's life; listed for the linter.
  }, [open, opener, isTopLayer, onCloseRef, busyRef]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-scrim flex items-center justify-center p-4"
      onMouseDown={(e) => {
        scrimPointerDown.current = e.target === e.currentTarget && isTopLayer();
      }}
      onClick={() => {
        const startedOnScrim = scrimPointerDown.current;
        scrimPointerDown.current = false;
        if (busy || !startedOnScrim || !isTopLayer()) return;
        onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={`bg-white border border-line rounded-lg shadow-xl w-full ${SIZE_CLASS[size]} max-h-[90vh] flex flex-col`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-line shrink-0">
          <h2 id={titleId} className="text-sm font-semibold">
            {title}
          </h2>
          <div className="flex items-center gap-2">
            {headerActions}
            {!hideClose && (
              <button
                onClick={() => {
                  if (busy) return;
                  onClose();
                }}
                disabled={busy}
                className="p-1 rounded hover:bg-hover text-ink-muted hover:text-ink disabled:opacity-50"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>

        {bare ? (
          children
        ) : (
          <div className={`px-4 py-3 overflow-y-auto ${bodyClassName}`}>{children}</div>
        )}

        {footer && (
          <div className="flex justify-end gap-2 px-4 py-3 border-t border-line shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
