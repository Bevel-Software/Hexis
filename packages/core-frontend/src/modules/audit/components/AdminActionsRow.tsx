import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Banner, Button } from '../../../shared/components';
import { MoreRow } from '../../../shared/mcp';
import { formatRelativeTime } from '../../../lib/utils';
import { listAdminActions, type AdminAction } from '../services/audit.api';

/** One sentence per entry: who did what to which registration, the two names in dark text. */
function sentence(a: AdminAction): ReactNode {
  const who = <span className="font-medium text-ink">{a.actor}</span>;
  const app = <span className="font-medium text-ink">{a.target}</span>;
  switch (a.action) {
    case 'app_registration.registered':
      return (
        <>
          {who} registered the app {app}
        </>
      );
    case 'app_registration.extended':
      return (
        <>
          {who} extended the secret of {app} by a year
        </>
      );
    case 'app_registration.secret_replaced':
      return (
        <>
          {who} issued a new secret for {app}
        </>
      );
    case 'app_registration.removed':
      return (
        <>
          {who} removed the registration {app}
        </>
      );
  }
}

/**
 * The Audit log's "Admin actions" row, for admins: what admins did to app
 * registrations, newest first, twenty at a time. Closed, its status says when
 * the latest one was; it loads with the page so that it can.
 */
export function AdminActionsRow() {
  const [actions, setActions] = useState<AdminAction[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  // Which read failed: the first page (nothing to show) or a further one (the list stays).
  const [failed, setFailed] = useState<'first' | 'more' | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Only the newest read may write: a Retry pressed while an older read is
  // still out must not be overwritten by it.
  const gen = useRef(0);

  const loadFirst = useCallback(() => {
    const mine = ++gen.current;
    setFailed(null);
    listAdminActions()
      .then((page) => {
        if (mine !== gen.current) return;
        setActions(page.actions);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (mine === gen.current) setFailed('first');
      });
  }, []);

  useEffect(loadFirst, [loadFirst]);

  const loadMore = () => {
    if (!nextCursor || loadingMore) return;
    const mine = gen.current;
    setLoadingMore(true);
    setFailed(null);
    listAdminActions(nextCursor)
      .then((page) => {
        if (mine !== gen.current) return;
        setActions((prev) => [...(prev ?? []), ...page.actions]);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (mine === gen.current) setFailed('more');
      })
      .finally(() => setLoadingMore(false));
  };

  const couldNotLoad = (retry: () => void) => (
    <Banner tone="danger" role="alert">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span>Could not load the admin actions.</span>
        <Button size="sm" onClick={retry}>
          Retry
        </Button>
      </div>
    </Banner>
  );

  const status =
    failed === 'first' ? (
      <span className="font-medium text-danger">Could not load</span>
    ) : actions === null ? null : actions.length === 0 ? (
      'None yet'
    ) : (
      `Latest ${formatRelativeTime(actions[0]!.at)}`
    );

  return (
    <MoreRow
      variant="card"
      data-testid="admin-actions-row"
      summary={
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="whitespace-nowrap">Admin actions</span>
          {/* A status is what a closed row says; open, the list says it. */}
          {status !== null && (
            <span data-testid="admin-actions-status" className="text-meta font-normal text-ink-muted group-open/more:hidden">
              {status}
            </span>
          )}
        </span>
      }
    >
      <div className="space-y-3">
        <p className="text-detail text-ink-muted">What admins did to app registrations.</p>
        {failed === 'first' ? (
          couldNotLoad(loadFirst)
        ) : actions === null ? (
          <p className="text-detail text-ink-muted">Loading…</p>
        ) : actions.length === 0 ? (
          <p className="text-detail text-ink-muted">Nothing yet.</p>
        ) : (
          <>
            <ul className="divide-y divide-line rounded-md border border-line" aria-label="Admin actions">
              {actions.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2">
                  <span className="min-w-0 text-detail text-ink-muted [overflow-wrap:anywhere]">{sentence(a)}</span>
                  <span className="whitespace-nowrap text-meta text-ink-muted" title={new Date(a.at).toLocaleString()}>
                    {formatRelativeTime(a.at)}
                  </span>
                </li>
              ))}
            </ul>
            {failed === 'more'
              ? couldNotLoad(loadMore)
              : nextCursor && (
                  <div>
                    <Button size="sm" onClick={loadMore} disabled={loadingMore}>
                      Show 20 more
                    </Button>
                  </div>
                )}
          </>
        )}
      </div>
    </MoreRow>
  );
}
