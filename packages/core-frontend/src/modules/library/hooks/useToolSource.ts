import { useEffect, useRef, useState } from 'react';
import { readFileOnBranch } from '../../change-requests';
import { cataloguePlaceOf } from '../../spaces';

/**
 * The raw bytes of a tool's definition file, read LAZILY — nothing is asked
 * for until the caller says the source section is open.
 *
 * Why the official version and not the reader's current branch: the tool
 * catalog is resolved against each space's default branch, so that is the file the
 * platform actually runs AND the file whose read verdict admitted the tool to
 * the page in the first place. Reading any other branch could 404 (or refuse)
 * a file the listing just showed, and would show a draft as if it were live.
 *
 * Access needs no check here. `GET /api/workspace/:id/file` applies the same
 * per-file read rule the tool listing filters on, against the same
 * repo-relative path — so the endpoint is the authority, and a refusal simply
 * lands as the error state.
 *
 * Not `useFileOnBranch`, which would read the same file from the same branch:
 * that hook collapses "still reading" and "could not read" into one `null`,
 * because its callers (a diff, an editor seed) render nothing either way. A
 * disclosure must tell them apart — it owes the reader a visible answer when
 * the read fails, and a silent spinner is not one.
 */
export type ToolSourceStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface ToolSourceState {
  status: ToolSourceStatus;
  /** The file's text, verbatim — only on `loaded`. */
  content: string | null;
}

const IDLE: ToolSourceState = { status: 'idle', content: null };
const LOADING: ToolSourceState = { status: 'loading', content: null };
const FAILED: ToolSourceState = { status: 'error', content: null };

/** A path in no space has nowhere to be read from: said at once, with no request. */
function stateForKey(key: string | null): ToolSourceState {
  return key === null ? IDLE : cataloguePlaceOf(key) ? LOADING : FAILED;
}

export function useToolSource(path: string | null, open: boolean): ToolSourceState {
  const requestRef = useRef(0);

  /**
   * `null` while closed, which is what makes the fetch lazy and what makes a
   * close-then-reopen RETRY: the key changes on both edges, so a failed read is
   * never cached as the section's permanent answer.
   *
   * Reset during render against the previous key, not in the effect — the same
   * rule `useToolPage` follows. An effect would repaint the previous tool's
   * source under the new heading for a frame, and the synchronous setState is
   * what `react-hooks/set-state-in-effect` flags.
   */
  const key = open && path ? path : null;
  // The first render decides from the key as well: a hook mounted open on a
  // path in no space owes its error at once, as a key change does.
  const [state, setState] = useState<ToolSourceState>(() => stateForKey(key));
  const [seenKey, setSeenKey] = useState(key);
  if (key !== seenKey) {
    setSeenKey(key);
    setState(stateForKey(key));
  }

  useEffect(() => {
    // Bumped on every pass, closes included, so an answer for a path the
    // reader has already navigated (or closed) away from can never land.
    const request = ++requestRef.current;
    if (key === null) return;

    // `key` is the tool's catalogue path: read where its space keeps it.
    const place = cataloguePlaceOf(key);
    if (!place) return;
    readFileOnBranch(place.branch, place.path)
      .then((content) => {
        if (requestRef.current === request) setState({ status: 'loaded', content });
      })
      .catch(() => {
        // Deliberately not the backend's message: a read refusal and a missing
        // file must read the same, the way the page's not-found state does.
        if (requestRef.current === request) setState(FAILED);
      });
  }, [key]);

  return state;
}
