import { useCallback, useEffect, useState } from 'react';
import { useLatestRef } from '../../../shared/components';
import type { AccessRequestRow } from '../requests.api';

/**
 * The requests for access one item's managers can answer, and the two ways to
 * answer them.
 *
 * A request asks for one level for one person. Approving it gives that person
 * that level at once, and declining it closes it; either is one call, and the
 * server does the whole of it. Someone who wants to give something other than
 * what was asked uses Manage access and declines the request.
 *
 * Fetching is unconditional and degrades to `[]` — the endpoints answer `[]`
 * to people who may not answer rather than 403, so "may I answer these" stays
 * a question only the server answers.
 */
export interface AccessRequestsState {
  requests: AccessRequestRow[];
  /** Approve a request: the requester gets what they asked for. */
  accept(request: AccessRequestRow): Promise<void>;
  /** Decline a request. */
  decline(request: AccessRequestRow): Promise<void>;
  /** Why answering a request failed, by request id. Cleared by a retry. */
  errors: Readonly<Record<string, string>>;
  /** Ids of the requests being answered right now. */
  busy: Readonly<Record<string, boolean>>;
  reload(): void;
}

/** Where the requests come from — one item's listing and its two answers. */
export interface AccessRequestsSource {
  list(): Promise<AccessRequestRow[]>;
  approve(requestId: string): Promise<void>;
  decline(requestId: string): Promise<void>;
}

export interface UseAccessRequestsOptions {
  /**
   * What identifies the item. Requests are shown only while the key they
   * arrived for is still the one being asked about: a page that moves from
   * skill A to skill B without unmounting must not show A's requests until
   * B's arrive — a banner that lets a manager answer A's request as if it
   * were B's.
   */
  itemKey: string | null;
  source: AccessRequestsSource;
  /** Run after an approval lands — where the caller re-reads what it shows. */
  onGranted?(): void | Promise<void>;
  /** Told what went wrong, on top of the per-request `errors` map. */
  onError?(message: string): void;
  /** Told what landed, for surfaces that announce it. */
  onAccepted?(message: string): void;
}

export function useAccessRequests(opts: UseAccessRequestsOptions): AccessRequestsState {
  const { itemKey, source, onGranted, onError, onAccepted } = opts;
  // Keyed by the item they came from — see `itemKey`.
  const [loaded, setLoaded] = useState<{ key: string; rows: AccessRequestRow[] } | null>(null);
  const requests = loaded && itemKey !== null && loaded.key === itemKey ? loaded.rows : [];
  const [revision, setRevision] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  // Held in a ref rather than in the effect's deps: these are values the
  // caller rebuilds on every render, and depending on them would refetch the
  // listing on every render — including the re-render the listing's own answer
  // causes. Read only from effects and event handlers, never during render.
  const live = useLatestRef({ source, onGranted, onError, onAccepted });

  useEffect(() => {
    if (itemKey === null) return;
    let cancelled = false;
    live.current.source
      .list()
      .then((rows) => {
        if (!cancelled) setLoaded({ key: itemKey, rows });
      })
      .catch(() => {
        // Silent: a manager's surface that fails must not put an error banner
        // in front of somebody who came to read the item.
      });
    return () => {
      cancelled = true;
    };
  // `live` is a stable ref object; it is listed only to satisfy the rule.
  }, [itemKey, revision, live]);

  const reload = useCallback(() => setRevision((r) => r + 1), []);

  const mark = (id: string, running: boolean) => setBusy((b) => ({ ...b, [id]: running }));

  const clearError = (id: string) =>
    setErrors((e) => {
      if (!(id in e)) return e;
      const next = { ...e };
      delete next[id];
      return next;
    });

  /** Take one request off the list now; the refetch is what makes it true. */
  const drop = useCallback(
    (id: string) =>
      setLoaded((cur) =>
        cur && itemKey !== null && cur.key === itemKey
          ? { ...cur, rows: cur.rows.filter((r) => r.id !== id) }
          : cur,
      ),
    [itemKey],
  );

  const accept = useCallback(async (request: AccessRequestRow) => {
    clearError(request.id);
    mark(request.id, true);
    try {
      await live.current.source.approve(request.id);
    } catch (err) {
      // The request STAYS: nothing was granted, and hiding the line would
      // lose the only place the refusal is visible.
      const message = err instanceof Error ? err.message : "Couldn't grant that: try again.";
      setErrors((e) => ({ ...e, [request.id]: message }));
      live.current.onError?.(message);
      mark(request.id, false);
      setRevision((r) => r + 1);
      return;
    }
    drop(request.id);
    const { onAccepted: ok, onGranted: granted } = live.current;
    ok?.(`${request.requesterName} now has ${request.level} access.`);
    // The caller re-reads what it shows: the new holder has to be on screen.
    await Promise.resolve(granted?.()).catch(() => undefined);
    mark(request.id, false);
    setRevision((r) => r + 1);
  }, [drop, live]);

  const decline = useCallback(async (request: AccessRequestRow) => {
    clearError(request.id);
    mark(request.id, true);
    try {
      await live.current.source.decline(request.id);
      drop(request.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't dismiss that: try again.";
      setErrors((e) => ({ ...e, [request.id]: message }));
      live.current.onError?.(message);
    }
    mark(request.id, false);
    setRevision((r) => r + 1);
  }, [drop, live]);

  return { requests, accept, decline, errors, busy, reload };
}
