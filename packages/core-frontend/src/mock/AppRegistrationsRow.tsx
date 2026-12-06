import { useEffect, useId, useState } from 'react';
import { Eye, KeyRound, Trash2 } from 'lucide-react';
import { Banner, Button, IconButton, MenuItem, MenuPanel, TextField, useConfirm } from '../shared/components';
import { Dialog } from '../shared/components/Dialog';
import { MoreRow, SnippetBlock } from '../shared/mcp';
import { SegmentedChoice } from '../modules/onboarding/components/SegmentedChoice';
import { cn, formatRelativeTime } from '../lib/utils';

/**
 * UX MOCK, not product code: the "App registrations" row proposed for the
 * External agent access page (admins only). Static data, no API calls. The
 * screen to show comes from `window.__APP_REG__`.
 */

export type AppRegScreen =
  | 'closed'
  | 'closed-ok'
  | 'closed-error'
  | 'open'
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
  | 'registering'
  | 'register-failed'
  | 'reveal'
  | 'reveal-values'
  | 'reveal-other'
  | 'registered'
  | 'empty'
  | 'error';

type SecretState = 'ok' | 'soon' | 'expired' | 'extended';

interface Registration {
  id: string;
  name: string;
  /** What the registration is for, as the row names it. */
  agent: string;
  registeredAt: number;
  /** When the secret runs out, or ran out. */
  expiresAt: number;
  people: number;
  lastUsedAt: number | null;
  secret: SecretState;
}

const DAY = 24 * 3600_000;
const now = Date.now();
const NEXT_YEAR = now + 365 * DAY;

const SAMPLE: Registration[] = [
  {
    id: 'a',
    name: 'Acme Copilot',
    agent: 'Microsoft Copilot',
    registeredAt: now - 35 * DAY,
    expiresAt: now - 5 * DAY,
    people: 14,
    lastUsedAt: now - 10 * DAY,
    secret: 'expired',
  },
  {
    id: 'b',
    name: 'Acme Copilot (test)',
    agent: 'Microsoft Copilot',
    registeredAt: now - 18 * DAY,
    expiresAt: now + 12 * DAY,
    people: 2,
    lastUsedAt: now - 2 * 3600_000,
    secret: 'soon',
  },
  {
    id: 'c',
    name: 'Helpdesk assistant',
    agent: 'the agent',
    registeredAt: new Date(2026, 8, 2).getTime(),
    expiresAt: new Date(2027, 8, 2).getTime(),
    people: 31,
    lastUsedAt: now - 5 * 60_000,
    secret: 'ok',
  },
];

/** The one just made, where it lands: first in the list. */
const NEW: Registration = {
  id: 'n',
  name: 'Acme Copilot (EU)',
  agent: 'Microsoft Copilot',
  registeredAt: now,
  expiresAt: NEXT_YEAR,
  people: 0,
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
function secretLine(r: Registration, noExpiry: boolean, failed: boolean): string {
  // A failure is said on the registration it was for, where its button is.
  if (failed) return 'Could not extend the secret, sign-ins still fail';
  if (noExpiry) return `Registered ${formatRelativeTime(r.registeredAt)}`;
  if (r.secret === 'expired') return `Secret expired ${formatRelativeTime(r.expiresAt)}, sign-ins fail`;
  if (r.secret === 'soon') return `Secret expires in ${Math.round((r.expiresAt - now) / DAY)} days`;
  // The same secret goes on working: say so, or the admin goes looking in the agent's settings.
  if (r.secret === 'extended')
    return `Secret extended to ${formatRelativeTime(r.expiresAt)}. Nothing to change in the agent.`;
  return `Secret expires ${formatRelativeTime(r.expiresAt)}`;
}

type Kind = 'copilot' | 'other';

const CLOSED: AppRegScreen[] = ['closed', 'closed-ok', 'closed-error'];
const SETUP_VALUES = (
  <>
    <SnippetBlock label="Client ID" value="7f3a2c1e-58b4-4d0a-9c6e-2b1f0e9d4a77" copyLabel="Copy client ID" wrap />
    <SnippetBlock
      label="Authorization URL"
      value="https://acme.hexis.software/authorize"
      copyLabel="Copy authorization URL"
      wrap
    />
    <SnippetBlock
      label="Token URL, also the refresh URL"
      value="https://acme.hexis.software/token"
      copyLabel="Copy token URL"
      wrap
    />
    <SnippetBlock label="Scope" value="mcp" copyLabel="Copy scope" wrap />
  </>
);

export function AppRegistrationsRow({ screen }: { screen: AppRegScreen }) {
  const titleId = useId();
  const confirm = useConfirm();
  const filled = screen === 'registering' || screen === 'register-failed';
  const [kind, setKind] = useState<Kind>(screen === 'other' ? 'other' : 'copilot');
  const [name, setName] = useState(filled ? NEW.name : '');
  const [redirect, setRedirect] = useState('');

  // The variant for open question 1: a registration made here never expires, like an API key.
  const noExpiry = screen === 'open-no-expiry';
  const failedToLoad = screen === 'error' || screen === 'closed-error';

  const rows: Registration[] =
    screen === 'empty' || failedToLoad
      ? []
      : screen === 'extended'
        ? SAMPLE.map((r) => (r.id === 'a' ? { ...r, secret: 'extended' as const, expiresAt: NEXT_YEAR } : r))
        : screen === 'closed-ok' || noExpiry
          ? SAMPLE.map((r) => ({
              ...r,
              secret: 'ok' as const,
              expiresAt: r.id === 'c' ? r.expiresAt : NEXT_YEAR,
              lastUsedAt: r.id === 'a' ? now - 3600_000 : r.lastUsedAt,
            }))
          : screen === 'long'
            ? SAMPLE.map((r) => ({ ...r, name: LONG_NAMES[r.id] ?? r.name }))
            : screen === 'registered'
              ? [NEW, ...SAMPLE]
              : SAMPLE;

  const expired = rows.filter((r) => r.secret === 'expired').length;
  const soon = rows.filter((r) => r.secret === 'soon').length;
  // The closed row already says when something needs the admin: the worst state wins.
  const status = failedToLoad ? (
    'Could not load'
  ) : expired > 0 ? (
    <span className="font-medium text-danger">
      {expired} secret{expired > 1 ? 's' : ''} expired
    </span>
  ) : soon > 0 ? (
    <span className="font-medium text-ink">
      {SOON_DOT}
      {soon} secret{soon > 1 ? 's' : ''} expire{soon > 1 ? '' : 's'} soon
    </span>
  ) : (
    rows.length > 0 && `${rows.length} active`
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
            Issue a new secret for {target}? The current one stops working now, and sign-ins fail until the new one is
            in {SAMPLE[1]!.agent}.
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
            Remove {target}? The 2 people who use it can no longer sign in, and it cannot be brought back.
          </p>
        ),
        confirmLabel: 'Remove',
        destructive: true,
      });
    }
  }, [screen, confirm]);

  const canRegister = name.trim() !== '' && (kind === 'copilot' || redirect.trim() !== '');

  return (
    <>
      <MoreRow
        variant="card"
        group="access-rows"
        className="mt-3"
        data-testid="app-registrations-row"
        aria-labelledby={titleId}
        open={!CLOSED.includes(screen)}
        summary={
          <>
            <span id={titleId}>App registrations</span>
            <span className="ml-auto text-meta font-normal text-ink-muted">{status}</span>
          </>
        }
      >
        <p className={HINT}>
          For agents that ask for a client ID and secret, such as Microsoft Copilot.
          {/* Said before the click, where there is something to extend: the agent keeps what it has. */}
          {canExtend && ' Extending keeps the same secret.'}
        </p>

        {/* A failure, once, where the list would be, with the way out beside it. */}
        <div className="mt-3 space-y-3 empty:hidden">
          {screen === 'error' && (
            <Banner tone="danger" role="alert">
              <div className="flex items-center justify-between gap-3">
                <span>Could not load the app registrations.</span>
                <Button size="tiny" className="flex-none">
                  Retry
                </Button>
              </div>
            </Banner>
          )}
        </div>

        {/* The list leads: an admin comes back here to keep a registration working, not to add one. */}
        {rows.length > 0 && (
          <ul className="mt-3 divide-y divide-line rounded-md border border-line" aria-label="App registrations">
            {rows.map((r) => {
              const said = !noExpiry && r.secret === 'extended';
              const failed = screen === 'extend-failed' && r.id === 'a';
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    {/* A long name takes a second line, then is cut, with the full name on hover. */}
                    <div className="line-clamp-2 text-ui font-medium text-ink [overflow-wrap:anywhere]" title={r.name}>
                      {r.name}
                    </div>
                    {/* Each fact stays whole: a narrow row breaks between facts, never inside one. */}
                    <div className="text-meta text-ink-muted">
                      {/* What an action just did is a longer line: it joins the facts only where there is room. */}
                      <span
                        role={failed ? 'alert' : undefined}
                        className={cn(
                          'block',
                          said || failed ? 'lg:inline' : 'sm:inline',
                          !noExpiry && SECRET_TONE[r.secret],
                        )}
                      >
                        {!noExpiry && r.secret === 'soon' && SOON_DOT}
                        {secretLine(r, noExpiry, failed)}
                      </span>
                      {r.lastUsedAt === null ? (
                        <>
                          <span className="hidden sm:inline"> · </span>
                          <span className="whitespace-nowrap">Not used yet</span>
                        </>
                      ) : (
                        <>
                          <span className={cn('hidden', said || failed ? 'lg:inline' : 'sm:inline')}> · </span>
                          <span className="whitespace-nowrap">{r.people} users so far ·</span>{' '}
                          <span className="whitespace-nowrap">Last used {formatRelativeTime(r.lastUsedAt)}</span>
                        </>
                      )}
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
                              Show setup values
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

        {/* Adding one comes last. The choice sits with the form it changes, so it cannot read as a filter of the list. */}
        {rows.length > 0 && <div className="mt-4 text-meta text-ink-muted">New registration</div>}
        <SegmentedChoice
          label="Which agent the registration is for"
          className={rows.length > 0 ? 'mt-1.5' : 'mt-3'}
          options={[
            { id: 'copilot', label: 'Microsoft Copilot' },
            { id: 'other', label: 'Another agent' },
          ]}
          value={kind}
          onChange={setKind}
        />
        {/* On a phone the fields take a line each, so a placeholder is never cut. */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <TextField
            aria-label="Name of the new registration"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name, e.g. Acme Copilot"
            maxLength={200}
            className="min-w-[180px] flex-1 py-[7px]"
          />
          {/* Only another agent needs it said: Copilot's redirect address is always the same. */}
          {kind === 'other' && (
            <TextField
              aria-label="Redirect address of the agent"
              value={redirect}
              onChange={(e) => setRedirect(e.target.value)}
              placeholder="Redirect address, https://…"
              className="min-w-[180px] flex-1 py-[7px]"
            />
          )}
          {/* Off until there is something to register, as Create key is. */}
          <Button className="flex-none" disabled={!canRegister || screen === 'registering'}>
            {screen === 'registering' ? 'Registering…' : 'Register'}
          </Button>
        </div>
        {screen === 'register-failed' && (
          <Banner tone="danger" role="alert" className="mt-3">
            Could not register {NEW.name}. Try again.
          </Banner>
        )}
      </MoreRow>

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
          <p className={HINT}>Paste it into {made.agent}’s OAuth settings now. It is not shown again.</p>
          <SnippetBlock
            label="Client secret"
            value="hxs_Qm9yZy1hY21lLWNvcGlsb3Q4ZjFjOWUwMmFi"
            copyLabel="Copy client secret"
            wrap
          />
          <MoreRow
            summary="Setup values, also shown later: client ID, URLs, scope"
            group="reg-values"
            open={screen === 'reveal-values'}
          >
            {SETUP_VALUES}
          </MoreRow>
        </div>
      </Dialog>

      {/* "Show setup values" in the menu: the same values, any time, without the secret. */}
      <Dialog
        open={screen === 'values'}
        onClose={() => {}}
        title={`Setup values for ${SAMPLE[1]!.name}`}
        size="xl"
        footer={<Button>Done</Button>}
      >
        <div className="space-y-3">
          <p className={HINT}>For {SAMPLE[1]!.agent}’s OAuth settings. They stay the same and can be shown any time.</p>
          {SETUP_VALUES}
        </div>
      </Dialog>
    </>
  );
}
