import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type { UploadInput } from '../state/workspace.context';
import { snapshotEntries } from '../utils/readDroppedEntries';

/** What a person did on the row of a space that was closed: asked for its menu, or dropped files on it. */
export type SpaceGesture = { kind: 'menu'; x: number; y: number } | { kind: 'upload'; input: UploadInput };

/** A gesture carried to the row of the space it was made on, for that row to act on once. */
export interface SpaceArrival {
  gesture: SpaceGesture;
  /** The row has acted on it. */
  done(): void;
}

/** How long a gesture waits for its space to open. A space that opens later than this opens plainly. */
const ARRIVAL_WAIT_MS = 10_000;

/**
 * A right-click or a drop of files on a CLOSED space, for a sidebar that
 * lists spaces (`SpaceList`).
 *
 * A closed space has no tree on screen, and its files may be in another
 * repository than the workspace's. So the gesture opens the space (`enter`,
 * what a click does) and is handed to the space's own row once that row is
 * drawn: the row then opens its menu at the pointer, or takes the files, as
 * if the gesture had been made on it. One row acts on it, once.
 */
export function useSpaceArrival<S extends { id: string }>(enter: (space: S) => void) {
  const [pending, setPending] = useState<{ spaceId: string; gesture: SpaceGesture } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const carry = useCallback(
    (space: S, gesture: SpaceGesture) => {
      if (timer.current) clearTimeout(timer.current);
      setPending({ spaceId: space.id, gesture });
      // A space that never opens (unsaved text holds the page) must not act on this later.
      timer.current = setTimeout(() => setPending(null), ARRIVAL_WAIT_MS);
      enter(space);
    },
    [enter],
  );

  const onMenu = useCallback((space: S, at: { x: number; y: number }) => carry(space, { kind: 'menu', ...at }), [carry]);

  const onFilesDropped = useCallback(
    (space: S, e: DragEvent) => {
      // Snapshot now: the browser empties the drop once this handler returns.
      const entries = e.dataTransfer.items ? snapshotEntries(e.dataTransfer.items) : [];
      if (entries.length > 0) {
        carry(space, { kind: 'upload', input: { kind: 'items', entries } });
        return;
      }
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) carry(space, { kind: 'upload', input: { kind: 'files', files } });
    },
    [carry],
  );

  const arrivalFor = useCallback(
    (spaceId: string): SpaceArrival | undefined => {
      if (pending?.spaceId !== spaceId) return undefined;
      const { gesture } = pending;
      // Only this gesture: a newer one, made since on another space, stays.
      return { gesture, done: () => setPending((now) => (now?.gesture === gesture ? null : now)) };
    },
    [pending],
  );

  return { onMenu, onFilesDropped, arrivalFor };
}
