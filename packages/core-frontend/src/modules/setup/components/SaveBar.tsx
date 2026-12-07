import { useRef, type FocusEvent, type ReactNode } from 'react';
import { Button } from '../../../shared/components';

/** Where one form row's save stands. */
export type SaveBarState =
  | { kind: 'idle' }
  | { kind: 'edit'; note: string }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'restart' }
  | { kind: 'failed' };

/**
 * The end of a form row on the Deployment page: what its Save would do or
 * just did, and the button. One box in every state, the button at its right
 * and its top at the same height, so it never moves under the pointer.
 *
 * While there is something to say (an edit, a save under way, a result) the
 * bar stays at the bottom of the window for as long as its row runs past it,
 * and a field reached by keyboard is never left under it: the row's own
 * fields are passed in as `children`, so the bar sees their focus.
 */
export function SaveBar({
  state,
  disabled,
  describedBy,
  children,
}: {
  state: SaveBarState;
  /** Off for a reason outside the row's own state (another save, a question standing). */
  disabled?: boolean;
  describedBy?: string;
  /** The row's content above the bar. */
  children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const stuck = state.kind !== 'idle';
  const hasEdit = state.kind === 'edit' || state.kind === 'failed';

  /** A field under the stuck bar is brought up above it. */
  const keepFocusInView = (event: FocusEvent<HTMLDivElement>) => {
    const top = bar.current?.getBoundingClientRect().top;
    if (!stuck || top === undefined) return;
    if (event.target.getBoundingClientRect().bottom > top) {
      event.target.scrollIntoView?.({ block: 'center' });
    }
  };

  let note: ReactNode = null;
  switch (state.kind) {
    case 'edit':
      note = (
        <>
          <span aria-hidden className="mt-1.5 inline-block h-1.5 w-1.5 flex-none rounded-full bg-wait" />
          <span className="text-ink">{state.note}</span>
        </>
      );
      break;
    case 'saving':
      note = <span className="text-ink-muted">Saving…</span>;
      break;
    case 'saved':
      note = <span className="text-ok">Saved</span>;
      break;
    case 'restart':
      note = <span className="text-ink">Saved. Restart this deployment to apply it.</span>;
      break;
    case 'failed':
      note = <span className="text-danger">Could not save. Your change is still here.</span>;
      break;
  }

  return (
    <>
      <div onFocus={keepFocusInView}>{children}</div>
      <div
        ref={bar}
        data-testid="save-bar"
        data-state={state.kind}
        className={`${stuck ? 'sticky bottom-0 z-10' : ''} -mx-4 -mb-4 mt-4 flex min-h-[3.75rem] items-start gap-3 rounded-b-lg border-t border-line bg-surface px-4 py-3`}
      >
        <p role="status" className="flex min-w-0 flex-1 items-start gap-1.5 pt-1.5 text-meta">
          {note}
        </p>
        <Button
          type="submit"
          size="sm"
          className="flex-none"
          variant={hasEdit ? 'primary' : 'outline'}
          disabled={disabled || !hasEdit}
          aria-describedby={describedBy}
        >
          Save
        </Button>
      </div>
    </>
  );
}
