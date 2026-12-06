import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, KeyRound, Trash2 } from 'lucide-react';
import { Banner, Button, IconButton, MenuItem, MenuPanel, Surface, TextField, useConfirm } from '../shared/components';
import { Dialog } from '../shared/components/Dialog';
import { MoreRow, SnippetBlock } from '../shared/mcp';
import { cn, formatRelativeTime } from '../lib/utils';

/**
 * UX MOCK, not product code: the "App registrations" section proposed for the
 * Deployment page (admins only), next to "What agents are told". Static data,
 * no API calls. The state to show comes from the mock page's `?s=`.
 */

export type AppRegScreen =
  | 'open'
  | 'ok'
  | 'open-no-expiry'
  | 'long'
  | 'other'
  | 'menu'
  | 'extending'
  | 'extend-failed'
  | 'extended'
  | 'confirm-secret'
  | 'confirm-remove'
  | 'values'
  | 'register-form'
  | 'registering'
  | 'register-failed'
  | 'reveal'
  | 'reveal-values'
  | 'reveal-other'
  | 'registered'
  | 'empty'
  | 'error';

/** Who uses a registration, as one plain sentence. */
function usage(r: { users: number; lastUsedAt: number | null }): string {
  return r.lastUsedAt === null
    ? 'Not used yet'
    : `${r.users} people sign in with it, last used ${formatRelativeTime(r.lastUsedAt)}`;
}

type SecretState = 'ok' | 'soon' | 'expired' | 'extended';

interface Registration {
  id: string;
  name: string;
  /** Where the values go, as the dialogs name it. */
  place: string;
  /** What the registration is for, as a confirm names it. */
  agent: string;
  registeredAt: number;
  /** When the secret runs out, or ran out. */
  expiresAt: number;
  users: number;
  lastUsedAt: number | null;
  secret: SecretState;
}

const DAY = 24 * 3600_000;
const now = Date.now();
const NEXT_YEAR = now + 365 * DAY;
/** Microsoft's own screen for these values (Teams Developer Portal), named as it names itself. */
const COPILOT_PLACE = 'Teams Developer Portal, OAuth client registration';
const PORTAL_URL = 'https://dev.teams.microsoft.com';

/** Where the values go: Microsoft's portal is a link, so nobody has to look for it. */
function Place({ r, link = true, short = false }: { r: Registration; link?: boolean; short?: boolean }) {
  if (r.place === COPILOT_PLACE && short) return <>Teams Developer Portal</>;
  if (r.place === COPILOT_PLACE && !link)
    return <>Teams Developer Portal (dev.teams.microsoft.com), OAuth client registration</>;
  if (r.place !== COPILOT_PLACE) return <>{r.place}</>;
  return (
    <>
      <a href={PORTAL_URL} target="_blank" rel="noreferrer" className="text-ink underline underline-offset-2">
        Teams Developer Portal
      </a>
      , OAuth client registration
    </>
  );
}

const SAMPLE: Registration[] = [
  {
    id: 'a',
    name: 'Acme Copilot',
    place: COPILOT_PLACE,
    agent: 'Microsoft Copilot',
    registeredAt: now - 35 * DAY,
    expiresAt: now - 5 * DAY,
    users: 14,
    lastUsedAt: now - 10 * DAY,
    secret: 'expired',
  },
  {
    id: 'b',
    name: 'Acme Copilot (test)',
    place: COPILOT_PLACE,
    agent: 'Microsoft Copilot',
    registeredAt: now - 18 * DAY,
    expiresAt: now + 12 * DAY,
    users: 2,
    lastUsedAt: now - 2 * 3600_000,
    secret: 'soon',
  },
  {
    id: 'c',
    name: 'Helpdesk assistant',
    place: 'the agent’s OAuth settings',
    agent: 'the agent',
    registeredAt: new Date(2026, 8, 2).getTime(),
    expiresAt: new Date(2027, 8, 2).getTime(),
    users: 31,
    lastUsedAt: now - 5 * 60_000,
    secret: 'ok',
  },
];

/** The one just made, where it lands: first in the list. */
const NEW: Registration = {
  id: 'n',
  name: 'Acme Copilot (EU)',
  place: COPILOT_PLACE,
  agent: 'Microsoft Copilot',
  registeredAt: now,
  expiresAt: NEXT_YEAR,
  users: 0,
  lastUsedAt: null,
  secret: 'ok',
};

/** An adverse sample: a name with no place to break, and a long one that has some. */
const LONG_NAMES: Record<string, string> = {
  a: 'acme-copilot-production-tenant-europe-west-3-registered-by-platform-team-2026',
  c: 'Helpdesk assistant for the customer service team in the northern region, second line',
};

const HINT = 'text-detail leading-normal text-ink-muted';
/** A colour is never the only carrier of small text: "soon" is a dot and plain words. */
const SECRET_TONE: Record<SecretState, string> = {
  ok: '',
  soon: 'font-medium text-ink',
  expired: 'font-medium text-danger',
  extended: 'font-medium text-ok',
};
const SOON_DOT = <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-wait-dot align-middle" />;

/** What a row says about its secret, in words, with the page's own date formatter. */
function secretLine(r: Registration, noExpiry: boolean, failed: boolean, lean = false): string {
  // A failure is said on the registration it was for, where its button is, with the next step.
  if (failed)
    return lean
      ? 'Could not extend the secret, sign‑ins still\u00a0fail'
      : 'Could not extend the secret, sign‑ins still fail. Try again';
  if (noExpiry) return `Registered ${formatRelativeTime(r.registeredAt)}`;
  // One line per row in the lean variant: how many people it hits is said where it matters, on the broken one.
  if (r.secret === 'expired' && lean)
    return `Secret expired ${formatRelativeTime(r.expiresAt)}, the ${r.users}\u00a0people who use it cannot sign\u00a0in`;
  if (r.secret === 'expired') return `Secret expired ${formatRelativeTime(r.expiresAt)}, sign‑ins fail`;
  if (r.secret === 'soon') return `Secret expires in ${Math.round((r.expiresAt - now) / DAY)}\u00a0days`;
  // The same secret goes on working: say so, or the admin goes looking in the agent's settings.
  if (r.secret === 'extended') return `Extended to ${formatRelativeTime(r.expiresAt)}, nothing to change in the agent`;
  return `Secret expires ${formatRelativeTime(r.expiresAt)}`;
}

/**
 * The values the agent's form asks for, in the order and with the labels of
 * Microsoft's own form, one copy button each (the owner's decision). The
 * secret sits in its place in that order: shown once, never here again.
 */
function SetupValues({ secret }: { secret: 'here' | 'gone' | 'none' }) {
  return (
    <>
      <SnippetBlock label="Base URL" value="https://acme.hexis.software" copyLabel="Copy base URL" wrap />
      <SnippetBlock label="Client ID" value="7f3a2c1e-58b4-4d0a-9c6e-2b1f0e9d4a77" copyLabel="Copy client ID" wrap />
      {secret === 'gone' && (
        <div>
          <div className="mb-1.5 text-meta text-ink-muted">Client secret</div>
          <p className="text-detail text-ink-muted">
            Shown only once, when it was made. Lost it? Close this and use New secret in the ⋯ menu on its row.
          </p>
        </div>
      )}
      <SnippetBlock
        label="Authorization endpoint"
        value="https://acme.hexis.software/authorize"
        copyLabel="Copy authorization endpoint"
        wrap
      />
      <SnippetBlock
        label="Token endpoint, also the Refresh endpoint"
        value="https://acme.hexis.software/token"
        copyLabel="Copy token endpoint"
        wrap
      />
      <SnippetBlock label="Scope" value="mcp" copyLabel="Copy scope" wrap />
    </>
  );
}

export function AppRegistrationsSection({
  screen,
  lean = false,
  notice = true,
}: {
  screen: AppRegScreen;
  /**
   * The shorter variant drawn after the owner's review: one line under each name, who uses a
   * registration said where an action would cost them (the broken row, the two confirms), and the
   * add form behind one button.
   */
  lean?: boolean;
  /** The line at the top of the page. Off where the section's own status is on the first screen. */
  notice?: boolean;
}) {
  const titleId = useId();
  const confirm = useConfirm();
  const filled = screen === 'registering' || screen === 'register-failed';
  const [name, setName] = useState(filled ? NEW.name : screen === 'other' ? 'Helpdesk assistant (EU)' : '');
  const [redirect, setRedirect] = useState(screen === 'other' ? 'https://helpdesk.acme.com/callback' : '');

  // The variant for the expiry question: a registration made here never expires, like an API key.
  const noExpiry = screen === 'open-no-expiry';
  const failedToLoad = screen === 'error';

  const rows: Registration[] =
    screen === 'empty' || failedToLoad
      ? []
      : screen === 'extended'
        ? SAMPLE.map((r) => (r.id === 'a' ? { ...r, secret: 'extended' as const, expiresAt: NEXT_YEAR } : r))
        : noExpiry
          ? SAMPLE.map((r) => ({
              ...r,
              secret: 'ok' as const,
              lastUsedAt: r.id === 'a' ? now - 3600_000 : r.lastUsedAt,
            }))
          : screen === 'ok'
            ? // All well: every secret has most of its year left.
              SAMPLE.map((r) => ({
                ...r,
                secret: 'ok' as const,
                expiresAt: r.id === 'a' ? now + 330 * DAY : r.id === 'b' ? now + 347 * DAY : r.expiresAt,
                lastUsedAt: r.id === 'a' ? now - 3600_000 : r.lastUsedAt,
              }))
            : screen === 'long'
              ? SAMPLE.map((r) => ({ ...r, name: LONG_NAMES[r.id] ?? r.name }))
              : screen === 'reveal-other'
                ? SAMPLE.map((r) => (r.id === 'c' ? { ...r, expiresAt: NEXT_YEAR } : r))
                : screen === 'registered' || screen === 'reveal' || screen === 'reveal-values'
                  ? [NEW, ...SAMPLE]
                  : SAMPLE;

  const expired = rows.filter((r) => r.secret === 'expired').length;
  const soon = rows.filter((r) => r.secret === 'soon').length;
  const hit = rows.filter((r) => r.secret === 'expired').reduce((n, r) => n + r.users, 0);
  // Beside the title, the worst state wins, so an admin scrolling past sees what needs them.
  // A closed row is all the admin sees of the section, so it names the app: that says what kind of thing
  // is registered here, and which one needs them. Open, the list below names them, and the head only counts.
  const firstExpired = rows.find((r) => r.secret === 'expired');
  const firstSoon = rows.find((r) => r.secret === 'soon');
  const soonDays = firstSoon ? Math.round((firstSoon.expiresAt - now) / DAY) : 0;
  const status = failedToLoad ? (
    lean ? (
      <span className="font-medium text-danger">Could not load</span>
    ) : (
      'Could not load'
    )
  ) : expired > 0 ? (
    <span className="font-medium text-danger">
      <span data-mock-open-only>
        {expired} secret{expired > 1 ? 's' : ''} expired
      </span>
      {lean && (
        <span data-mock-closed-only>
          {expired === 1
            ? `Secret expired: ${firstExpired!.name} fails for ${hit}\u00a0people`
            : `${expired} secrets expired: their apps fail for ${hit}\u00a0people`}
        </span>
      )}
    </span>
  ) : soon > 0 ? (
    <span className="font-medium text-ink">
      {SOON_DOT}
      <span data-mock-open-only>
        {lean && soon === 1
          ? `1 secret expires in ${soonDays}\u00a0days`
          : `${soon} secret${soon > 1 ? 's expire' : ' expires'} soon`}
      </span>
      {lean && (
        <span data-mock-closed-only>
          {soon === 1 ? `${firstSoon!.name}: secret expires in ${soonDays}\u00a0days` : `${soon} secrets expire soon`}
        </span>
      )}
    </span>
  ) : rows.length > 0 ? (
    lean ? (
      rows.length === 1 ? (
        rows[0]!.name
      ) : (
        `${rows[0]!.name} and ${rows.length - 1} more`
      )
    ) : (
      `${rows.length} active`
    )
  ) : (
    // A closed row always says something: with nothing registered, that, and that nothing is owed.
    lean && 'Optional, no apps registered'
  );

  const canExtend = !noExpiry && rows.some((r) => r.secret === 'expired' || r.secret === 'soon');
  // Whose secret the dialog hands over: the one just registered, or one that is not Copilot.
  const made = screen === 'reveal-other' ? SAMPLE[2]! : NEW;

  // The two menu actions that cost something ask first, with the product's own confirm.
  useEffect(() => {
    const target = <span className="font-medium">&ldquo;{SAMPLE[1]!.name}&rdquo;</span>;
    if (screen === 'confirm-secret') {
      void confirm({
        title: 'New secret',
        message: (
          <p className="text-detail leading-snug text-ink">
            Issue a new secret for {target}? The current one stops working now, and the {SAMPLE[1]!.users} people who
            sign in with it cannot until the new one is in {SAMPLE[1]!.agent}.
          </p>
        ),
        confirmLabel: 'New secret',
        destructive: true,
      });
    }
    if (screen === 'confirm-remove') {
      void confirm({
        title: 'Remove registration',
        message: (
          <p className="text-detail leading-snug text-ink">
            Remove {target}? The {SAMPLE[1]!.users} people who sign in with it lose access, and it cannot be brought
            back. Last used {formatRelativeTime(SAMPLE[1]!.lastUsedAt!)}.
          </p>
        ),
        confirmLabel: 'Remove',
        destructive: true,
      });
    }
  }, [screen, confirm]);

  const canRegister = name.trim() !== '';

  // A form dialog starts on its first field, not on its close button.
  const registerOpen = lean && ['register-form', 'other', 'registering', 'register-failed'].includes(screen);
  useEffect(() => {
    if (registerOpen) document.querySelector<HTMLInputElement>('[data-mock-register-name]')?.focus();
  }, [registerOpen]);

  // The line at the top of the Deployment page (the owner's choice): the section sits below the whole
  // setup form, so while a secret needs the admin the page says so where it opens. The mock places it
  // through a portal at the top of the page's content; in the product the page renders it there.
  const [top, setTop] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const content = document.querySelector('[data-testid=deployment-panel]')?.parentElement;
    if (!content) return;
    const node = document.createElement('div');
    node.className = 'mb-6 w-full max-w-2xl empty:hidden';
    content.insertBefore(node, content.firstChild);
    setTop(node);
    return () => node.remove();
  }, []);
  const needsAdmin = !noExpiry && (expired > 0 || soon > 0);
  const topLine =
    expired > 0
      ? `App registrations: the secret of ${rows
          .filter((r) => r.secret === 'expired')
          .map((r) => r.name)
          .join(', ')} expired, so sign‑ins fail.`
      : firstSoon
        ? `App registrations: the secret of ${firstSoon.name} expires in ${Math.round((firstSoon.expiresAt - now) / DAY)}\u00a0days, then sign\u2011ins fail.`
        : '';
  // Focus follows the jump, so the next Tab lands on the first fix instead of the top of the page.
  const showSection = () => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document
      .querySelector('[data-testid=app-registrations-row]')
      ?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    document.getElementById(titleId)?.focus({ preventScroll: true });
  };

  return (
    // The form's own column, so it shares one right edge with the sections above.
    <div className="w-full max-w-2xl">
      {top &&
        notice &&
        needsAdmin &&
        createPortal(
          <Banner tone={expired > 0 ? 'danger' : 'wait'} role="status" data-testid="app-registrations-notice">
            <div className="flex items-center justify-between gap-3">
              <span>{topLine}</span>
              <Button size="tiny" className="flex-none" onClick={showSection}>
                Go to it
              </Button>
            </div>
          </Banner>,
          top,
        )}
      <Surface
        as="section"
        tone="surface"
        radius="lg"
        elevation="card"
        className="p-6 space-y-4"
        aria-labelledby={titleId}
        data-testid="app-registrations-row"
      >
        <div>
          {/* On a phone a long status takes its own line; the title is never broken for it. */}
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 id={titleId} tabIndex={-1} className="whitespace-nowrap text-title font-semibold text-ink outline-none">
              App registrations
            </h2>
            <span className="ml-auto text-meta text-ink-muted" data-mock-status>
              {status}
            </span>
          </div>
          <p className="mt-1 max-w-[60ch] text-detail text-ink-muted">
            For agents that sign in with a client ID and secret, such as Microsoft Copilot.
            {/* Said before the click, where there is something to extend: the agent keeps what it has. */}
            {canExtend &&
              (lean
                ? ' Extending adds a year from today and keeps the same secret.'
                : ' Extending keeps the same secret.')}
          </p>
        </div>

        {/* A failure to load, once, where the list would be, with the way out beside it. */}
        {failedToLoad && (
          <Banner tone="danger" role="alert">
            <div className="flex items-center justify-between gap-3">
              <span>Could not load the app registrations.</span>
              <Button size="tiny" className="flex-none">
                Retry
              </Button>
            </div>
          </Banner>
        )}

        {/* The list leads: an admin comes back here to keep a registration working, not to add one. */}
        {rows.length > 0 && (
          <ul className="divide-y divide-line rounded-md border border-line" aria-label="App registrations">
            {rows.map((r) => {
              const failed = screen === 'extend-failed' && r.id === 'a';
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    {/* A long name takes a second line, then is cut, with the full name on hover. */}
                    <div className="line-clamp-2 text-ui font-medium text-ink [overflow-wrap:anywhere]" title={r.name}>
                      {r.name}
                    </div>
                    {/* Two lines at every width: the secret's state, then a plain sentence of facts. No "·" can end or
                        start a line, and what an action says on the first line does not move the facts. */}
                    <div className="text-meta text-ink-muted">
                      <span
                        role={failed ? 'alert' : undefined}
                        className={cn(
                          'block',
                          !noExpiry && (failed ? 'font-medium text-danger' : SECRET_TONE[r.secret]),
                        )}
                      >
                        {!noExpiry && !failed && r.secret === 'soon' && SOON_DOT}
                        {secretLine(r, noExpiry, failed, lean)}
                      </span>
                      {!lean && <span className="block">{usage(r)}</span>}
                    </div>
                  </div>
                  {/* One fix where a secret is running out or has run out; everything else is in the menu.
                      On a phone it drops under the text, and the menu stays in the row's top corner. */}
                  {!noExpiry && (r.secret === 'expired' || r.secret === 'soon') && (
                    <div className="order-3 basis-full sm:order-none sm:basis-auto">
                      <Button size="sm" disabled={screen === 'extending' && r.id === 'a'}>
                        {screen === 'extending' && r.id === 'a' ? 'Extending…' : 'Extend 1 year'}
                      </Button>
                    </div>
                  )}
                  <div className="relative flex-none self-start sm:self-center">
                    <IconButton
                      aria-label={`More actions for ${r.name}`}
                      aria-haspopup="menu"
                      aria-expanded={screen === 'menu' && r.id === 'b'}
                      active={screen === 'menu' && r.id === 'b'}
                    >
                      <span aria-hidden className="text-strong leading-none">
                        ⋯
                      </span>
                    </IconButton>
                    {screen === 'menu' && r.id === 'b' && (
                      <div className="absolute right-0 top-[calc(100%+5px)] z-40">
                        <MenuPanel role="menu" aria-label={`More actions for ${r.name}`} className="min-w-[212px]">
                          <MenuItem role="menuitem">
                            <span className="flex items-center gap-2">
                              <KeyRound size={14} />
                              New secret…
                            </span>
                          </MenuItem>
                          <MenuItem role="menuitem">
                            <span className="flex items-center gap-2">
                              <Eye size={14} />
                              Show client ID and URLs
                            </span>
                          </MenuItem>
                          <MenuItem role="menuitem" tone="danger">
                            <span className="flex items-center gap-2">
                              <Trash2 size={14} />
                              Remove registration…
                            </span>
                          </MenuItem>
                        </MenuPanel>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {lean ? (
          // Adding one is rare, so it is one button; its two fields live in a dialog.
          <div>
            <Button size="sm">Register app</Button>
          </div>
        ) : (
          <>
            {/* Adding one comes last. The redirect URL is the only thing that differs between agents,
            so it is one optional field that says when it is needed, not a choice to make first. */}
            <div>
              {rows.length > 0 && <div className="mb-2 text-detail font-medium text-ink">New registration</div>}
              {/* Labels above the fields, as on the page's other forms, so a filled field still says what it is.
              On a phone the fields take a line each. */}
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex min-w-[216px] flex-1 flex-col gap-1">
                  <span className="text-meta text-ink-muted">Name</span>
                  <TextField
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Acme Copilot"
                    maxLength={200}
                    className="py-[7px]"
                  />
                </label>
                <label className="flex min-w-[216px] flex-1 flex-col gap-1">
                  <span className="text-meta text-ink-muted">Redirect URL, not needed for Copilot</span>
                  <TextField
                    value={redirect}
                    onChange={(e) => setRedirect(e.target.value)}
                    placeholder="From the agent’s settings"
                    className="py-[7px]"
                  />
                </label>
                {/* Off until there is something to register, as Create key is. */}
                {/* One width in every state, so the form does not jump while it registers. */}
                <Button className="min-w-[118px] flex-none" disabled={!canRegister || screen === 'registering'}>
                  {screen === 'registering' ? 'Registering…' : 'Register'}
                </Button>
              </div>
              {screen === 'register-failed' && (
                <Banner tone="danger" role="alert" className="mt-3">
                  Could not register {NEW.name}. Try again.
                </Banner>
              )}
            </div>
          </>
        )}
      </Surface>

      {/* The lean variant's add form: asked for once, so it is a dialog, where labels are expected. */}
      <Dialog
        open={registerOpen}
        onClose={() => {}}
        title="Register an app"
        size="md"
        footer={
          <>
            <Button variant="quiet">Cancel</Button>
            <Button variant="primary" disabled={!canRegister || screen === 'registering'}>
              {screen === 'registering' ? 'Registering…' : 'Register'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-meta text-ink-muted">Name</span>
            <TextField
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Copilot for the sales team"
              maxLength={200}
              data-mock-register-name
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-meta text-ink-muted">Redirect URL (optional)</span>
            <TextField value={redirect} onChange={(e) => setRedirect(e.target.value)} />
            <span className="text-meta text-ink-faint">
              From the agent’s own setup page, if it shows one. Microsoft Copilot shows{'\u00a0'}none.
            </span>
          </label>
          {screen === 'register-failed' && (
            <Banner tone="danger" role="alert">
              Could not register {NEW.name}. Try again.
            </Banner>
          )}
        </div>
      </Dialog>

      {/* After Register and after "New secret…". The secret is the one thing shown once, so it leads
          alone; the values that never change wait in a closed row. */}
      <Dialog
        open={screen === 'reveal' || screen === 'reveal-values' || screen === 'reveal-other'}
        onClose={() => {}}
        title={`Save the secret for ${made.name} now`}
        size="xl"
        busy
        hideClose
        footer={<Button variant="primary">Done: I’ve saved it</Button>}
      >
        <div className="space-y-3">
          <p className={HINT}>
            {/* Plain text here: the dialog's first focus belongs on the secret's copy button. */}
            <span className="block">
              For <Place r={made} link={false} />.
              {/* After New secret the old one has already stopped: say so, and what fixes it. */}
              {screen === 'reveal-other' && ' Sign\u2011ins fail until it is\u00a0there.'}
            </span>
            <span className="block">Lost it? Use New secret in the ⋯ menu on its row.</span>
          </p>
          <SnippetBlock
            label="Client secret, shown only now"
            value="hxs_Qm9yZy1hY21lLWNvcGlsb3Q4ZjFjOWUwMmFi"
            copyLabel="Copy client secret"
            wrap
          />
          <MoreRow
            summary={
              screen === 'reveal-other'
                ? 'Not changed: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row'
                : 'Needed too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row'
            }
            group="reg-values"
            open={screen === 'reveal-values'}
          >
            <SetupValues secret="none" />
          </MoreRow>
        </div>
      </Dialog>

      {/* "Show client ID and URLs" in the menu: the same values, any time, and where the secret went. */}
      <Dialog
        open={screen === 'values'}
        onClose={() => {}}
        title={`Client ID and URLs for ${SAMPLE[1]!.name}`}
        size="xl"
        footer={<Button>Done</Button>}
      >
        <div className="space-y-3">
          <p className={HINT}>
            Same field names as in <Place r={SAMPLE[1]!} />.
          </p>
          <SetupValues secret="gone" />
        </div>
      </Dialog>
    </div>
  );
}
