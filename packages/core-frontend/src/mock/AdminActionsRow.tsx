/**
 * UX MOCK, not product code: the proposed "Admin actions" row on the Audit log
 * page. Static data, no API calls; each `screen` is one state. Built from the
 * product's own components so that what is approved can be built as shown.
 */
import { Banner, Button } from '../shared/components';
import { MoreRow } from '../shared/mcp';
import { formatRelativeTime } from '../lib/utils';

export type AdminActionsScreen = 'closed' | 'open' | 'empty' | 'error' | 'many' | 'closed-empty';

type Action = 'registered' | 'extended' | 'new-secret' | 'removed';
interface Entry {
  id: string;
  admin: string;
  action: Action;
  app: string;
  at: number;
}

const now = Date.now();
const H = 3600_000;
const D = 24 * H;
const ENTRIES: Entry[] = [
  { id: '1', admin: 'Dana Admin', action: 'extended', app: 'Acme Copilot', at: now - 2 * H },
  { id: '2', admin: 'Dana Admin', action: 'new-secret', app: 'Helpdesk assistant', at: now - 3 * D },
  { id: '3', admin: 'Sam Ops', action: 'removed', app: 'Acme Copilot (old tenant)', at: now - 9 * D },
  { id: '4', admin: 'Sam Ops', action: 'registered', app: 'Acme Copilot (test)', at: now - 18 * D },
  { id: '5', admin: 'Dana Admin', action: 'registered', app: 'Helpdesk assistant', at: now - 95 * D },
];
const MANY: Entry[] = Array.from({ length: 20 }, (_, i) => ({
  ...ENTRIES[i % ENTRIES.length]!,
  id: `m${i}`,
  at: now - (i * 6 + 2) * D - (i === 0 ? -2 * D + 2 * H : 0),
}));

/** One sentence per entry: who did what to which registration. */
function sentence(e: Entry) {
  const who = <span className="font-medium text-ink">{e.admin}</span>;
  const app = <span className="font-medium text-ink">{e.app}</span>;
  if (e.action === 'registered')
    return (
      <>
        {who} registered the app {app}
      </>
    );
  if (e.action === 'extended')
    return (
      <>
        {who} extended the secret of {app} by a year
      </>
    );
  if (e.action === 'new-secret')
    return (
      <>
        {who} issued a new secret for {app}
      </>
    );
  return (
    <>
      {who} removed the registration {app}
    </>
  );
}

export function AdminActionsRow({ screen }: { screen: AdminActionsScreen }) {
  const entries =
    screen === 'empty' || screen === 'closed-empty' || screen === 'error' ? [] : screen === 'many' ? MANY : ENTRIES;
  const open = screen !== 'closed' && screen !== 'closed-empty';
  const status =
    screen === 'error' ? (
      <span className="font-medium text-danger">Could not load</span>
    ) : entries.length === 0 ? (
      'None yet'
    ) : (
      `Latest ${formatRelativeTime(entries[0]!.at)}`
    );
  return (
    <MoreRow
      variant="card"
      open={open}
      data-testid="admin-actions-row"
      summary={
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="whitespace-nowrap">Admin actions</span>
          {/* A status is what a closed row says; open, the list says it. */}
          {!open && <span className="text-meta font-normal text-ink-muted">{status}</span>}
        </span>
      }
    >
      <div className="space-y-3">
        <p className="text-detail text-ink-muted">What admins did to app registrations.</p>
        {screen === 'error' ? (
          <Banner tone="danger" role="alert">
            <div className="flex items-center justify-between gap-3">
              <span>Could not load the admin actions.</span>
              <Button size="sm">Retry</Button>
            </div>
          </Banner>
        ) : entries.length === 0 ? (
          <p className="text-detail text-ink-muted">Nothing yet.</p>
        ) : (
          <>
            <ul className="divide-y divide-line rounded-md border border-line" aria-label="Admin actions">
              {entries.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2">
                  <span className="min-w-0 text-detail text-ink-muted">{sentence(e)}</span>
                  <span className="whitespace-nowrap text-meta text-ink-muted" title={new Date(e.at).toLocaleString()}>
                    {formatRelativeTime(e.at)}
                  </span>
                </li>
              ))}
            </ul>
            {screen === 'many' && (
              <div>
                <Button size="sm">Show 20 more</Button>
              </div>
            )}
          </>
        )}
      </div>
    </MoreRow>
  );
}
