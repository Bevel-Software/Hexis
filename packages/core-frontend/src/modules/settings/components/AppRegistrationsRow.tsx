import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Eye, KeyRound, Trash2 } from 'lucide-react';
import { Banner, Button, IconButton, MenuItem, MenuPanel, TextField, useDismissableMenu } from '../../../shared/components';
import { Dialog } from '../../../shared/components/Dialog';
import { MoreRow, SnippetBlock } from '../../../shared/mcp';
import { useLatestRequest } from '../../../lib/latest-request';
import { cn, formatRelativeTime } from '../../../lib/utils';
import {
  AppRegistrationsRequestError,
  extendAppSecret,
  fetchAppRegistrations,
  registerApp,
  removeAppRegistration,
  replaceAppSecret,
  type AppRegistration,
  type AppSetupValues,
} from '../services/app-registrations.api';
import {
  canExtend,
  closedStatus,
  displayName,
  formatExpiryDate,
  secretLine,
  secretState,
} from '../utils/app-registrations-status';
import { DeploymentRow } from './DeploymentRow';

type List =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; registrations: AppRegistration[]; setup: AppSetupValues };

/** One extend's progress, on the registration it is for, until the list is next loaded. */
type Extend = { state: 'running' } | { state: 'failed' } | { state: 'done'; until: string };

/** The secret, shown once: after Register or after New secret. */
interface Shown {
  registration: AppRegistration;
  secret: string;
  after: 'register' | 'new-secret';
}

interface Confirming {
  kind: 'new-secret' | 'remove';
  registration: AppRegistration;
  state: 'asking' | 'running' | 'failed';
}

const HINT = 'text-detail leading-normal text-ink-muted';
const PORTAL_URL = 'https://dev.teams.microsoft.com';
const SOON_DOT = <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-wait-dot align-middle" />;

/**
 * "App registrations" on the Deployment page: the clients that sign in with a
 * client ID and secret (Microsoft Copilot's kind), whether their secrets still
 * work, and the four things an admin does to them. Rendered for admins only;
 * the server refuses every route behind it to anyone else.
 */
export function AppRegistrationsRow() {
  const [list, setList] = useState<List>({ status: 'loading' });
  const [extending, setExtending] = useState<Record<string, Extend>>({});
  const [registering, setRegistering] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [values, setValues] = useState<AppRegistration | null>(null);
  // The moment the lines are worded at: read when the list arrives and once
  // a minute after, so one render words every line at the same moment and a
  // page left open still moves a secret to "soon" or "expired" when it gets there.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(tick);
  }, []);

  const mounted = useRef(true);
  const reads = useLatestRequest<Awaited<ReturnType<typeof fetchAppRegistrations>> | null>();
  /** Read the list; only the newest read may land (`LatestRequest`), and only while the row is mounted. */
  const fetchList = useCallback(() => {
    void reads.run(
      () => fetchAppRegistrations().catch(() => null),
      (data) => {
        if (!mounted.current) return;
        if (!data) {
          setList({ status: 'error' });
          return;
        }
        setNow(Date.now());
        setExtending({});
        setList({ status: 'ready', ...data });
      },
    );
  }, [reads]);
  useEffect(() => {
    mounted.current = true;
    fetchList();
    return () => {
      mounted.current = false;
    };
  }, [fetchList]);
  const retry = () => {
    setList({ status: 'loading' });
    fetchList();
  };

  /** Put one registration's new state in the list, leaving the rest as they are. */
  const replaceInList = (registration: AppRegistration) =>
    setList((l) =>
      l.status === 'ready'
        ? { ...l, registrations: l.registrations.map((r) => (r.clientId === registration.clientId ? registration : r)) }
        : l,
    );

  const extend = async (r: AppRegistration) => {
    setExtending((e) => ({ ...e, [r.clientId]: { state: 'running' } }));
    try {
      const { registration } = await extendAppSecret(r.clientId);
      if (!mounted.current) return;
      replaceInList(registration);
      setExtending((e) => ({ ...e, [r.clientId]: { state: 'done', until: registration.secretExpiresAt ?? '' } }));
    } catch {
      if (mounted.current) setExtending((e) => ({ ...e, [r.clientId]: { state: 'failed' } }));
    }
  };

  const confirm = async () => {
    if (!confirming || confirming.state === 'running') return;
    const { kind, registration } = confirming;
    setConfirming({ ...confirming, state: 'running' });
    try {
      if (kind === 'new-secret') {
        const issued = await replaceAppSecret(registration.clientId);
        if (!mounted.current) return;
        replaceInList(issued.registration);
        // An earlier extend's "nothing to change in the agent" is no longer true.
        setExtending((e) => {
          const rest = { ...e };
          delete rest[registration.clientId];
          return rest;
        });
        setShown({ ...issued, after: 'new-secret' });
      } else {
        await removeAppRegistration(registration.clientId);
        if (!mounted.current) return;
        setList((l) =>
          l.status === 'ready'
            ? { ...l, registrations: l.registrations.filter((x) => x.clientId !== registration.clientId) }
            : l,
        );
      }
      setConfirming(null);
    } catch {
      if (mounted.current) setConfirming({ ...confirming, state: 'failed' });
    }
  };

  const registrations = list.status === 'ready' ? list.registrations : [];
  const extendable = registrations.some((r) => canExtend(r, now));

  return (
    <DeploymentRow id="app-registrations" title="App registrations" status={closedStatus(list, now)} testId="app-registrations-row">
      <div className="space-y-3">
        <p className="max-w-[60ch] text-detail text-ink-muted">
          For agents that sign in with a client ID and secret, such as Microsoft Copilot.
          {extendable && ' Extending adds a year from today and keeps the same secret.'}
        </p>

        {list.status === 'loading' && <p className="text-meta text-ink-muted">Loading…</p>}
        {list.status === 'error' && (
          <Banner tone="danger" role="alert">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>Could not load the app registrations.</span>
              <Button size="tiny" className="flex-none" onClick={retry}>
                Retry
              </Button>
            </div>
          </Banner>
        )}

        {registrations.length > 0 && (
          <ul className="divide-y divide-line rounded-md border border-line" aria-label="App registrations">
            {registrations.map((r) => (
              <RegistrationItem
                key={r.clientId}
                registration={r}
                now={now}
                extend={extending[r.clientId]}
                onExtend={() => void extend(r)}
                onNewSecret={() => setConfirming({ kind: 'new-secret', registration: r, state: 'asking' })}
                onShowValues={() => setValues(r)}
                onRemove={() => setConfirming({ kind: 'remove', registration: r, state: 'asking' })}
              />
            ))}
          </ul>
        )}

        <div>
          <Button size="sm" onClick={() => setRegistering(true)}>
            Register app
          </Button>
        </div>
      </div>

      {registering && (
        <RegisterDialog
          onClose={() => setRegistering(false)}
          onRegistered={(issued) => {
            setRegistering(false);
            setShown({ ...issued, after: 'register' });
            // The new registration leads the list from now on. A list not yet
            // read when Register was pressed may be read from before it
            // existed: read it again, and the newer read replaces the older.
            if (list.status === 'ready') {
              setList((l) => (l.status === 'ready' ? { ...l, registrations: [issued.registration, ...l.registrations] } : l));
            } else {
              fetchList();
            }
          }}
        />
      )}

      {shown && (
        <SecretDialog shown={shown} setup={list.status === 'ready' ? list.setup : null} onDone={() => setShown(null)} />
      )}

      {confirming && (
        <ConfirmDialog confirming={confirming} onCancel={() => setConfirming(null)} onConfirm={() => void confirm()} />
      )}

      {values && list.status === 'ready' && (
        <Dialog
          open
          onClose={() => setValues(null)}
          title={`Client ID and URLs for ${displayName(values)}`}
          size="xl"
          footer={<Button onClick={() => setValues(null)}>Done</Button>}
        >
          <div className="space-y-3">
            <p className={HINT}>
              Same field names as in{' '}
              <a href={PORTAL_URL} target="_blank" rel="noreferrer" className="text-ink underline underline-offset-2">
                Teams Developer Portal
              </a>
              , OAuth client registration.
            </p>
            <SetupValues registration={values} setup={list.setup} secretGone />
          </div>
        </Dialog>
      )}
    </DeploymentRow>
  );
}

function RegistrationItem({
  registration: r,
  now,
  extend,
  onExtend,
  onNewSecret,
  onShowValues,
  onRemove,
}: {
  registration: AppRegistration;
  now: number;
  extend: Extend | undefined;
  onExtend(): void;
  onNewSecret(): void;
  onShowValues(): void;
  onRemove(): void;
}) {
  const name = displayName(r);
  const state = secretState(r, now);
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useDismissableMenu<HTMLDivElement>({ open: menuOpen, onClose: () => setMenuOpen(false), returnFocusTo: trigger });
  const pick = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };

  let line: string;
  let tone: string;
  if (extend?.state === 'done') {
    line = `Extended to ${formatExpiryDate(extend.until)}, nothing to change in the agent`;
    tone = 'font-medium text-ok';
  } else if (extend?.state === 'failed') {
    line =
      state === 'expired' ? 'Could not extend the secret, sign\u2011ins still\u00a0fail' : 'Could not extend the secret';
    tone = 'font-medium text-danger';
  } else {
    line = secretLine(r, now);
    tone = state === 'expired' ? 'font-medium text-danger' : state === 'soon' ? 'font-medium text-ink' : '';
  }
  const showExtend = extend?.state !== 'done' && canExtend(r, now);

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="app-registration">
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-ui font-medium text-ink [overflow-wrap:anywhere]" title={name}>
          {name}
        </div>
        <div
          role={extend?.state === 'failed' ? 'alert' : undefined}
          className={cn('text-meta text-ink-muted', tone)}
          data-testid="secret-line"
        >
          {state === 'soon' && extend?.state !== 'failed' && SOON_DOT}
          {line}
        </div>
      </div>
      {showExtend && (
        <div className="order-3 basis-full sm:order-none sm:basis-auto">
          <Button size="sm" disabled={extend?.state === 'running'} onClick={onExtend}>
            {extend?.state === 'running' ? 'Extending…' : 'Extend 1 year'}
          </Button>
        </div>
      )}
      <div className="relative flex-none self-start sm:self-center">
        <IconButton
          ref={trigger}
          aria-label={`More actions for ${name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          active={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          <span aria-hidden className="text-strong leading-none">
            ⋯
          </span>
        </IconButton>
        {menuOpen && (
          <div ref={panel} className="absolute right-0 top-[calc(100%+5px)] z-40">
            <MenuPanel role="menu" aria-label={`More actions for ${name}`} className="min-w-[212px]">
              <MenuItem role="menuitem" onClick={pick(onNewSecret)}>
                <span className="flex items-center gap-2">
                  <KeyRound size={14} />
                  New secret…
                </span>
              </MenuItem>
              <MenuItem role="menuitem" onClick={pick(onShowValues)}>
                <span className="flex items-center gap-2">
                  <Eye size={14} />
                  Show client ID and URLs
                </span>
              </MenuItem>
              <MenuItem role="menuitem" tone="danger" onClick={pick(onRemove)}>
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
}

function RegisterDialog({
  onClose,
  onRegistered,
}: {
  onClose(): void;
  onRegistered(issued: { registration: AppRegistration; secret: string }): void;
}) {
  const [name, setName] = useState('');
  const [redirect, setRedirect] = useState('');
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [redirectError, setRedirectError] = useState<string | null>(null);
  const nameId = useId();
  const redirectId = useId();
  const redirectHintId = useId();
  // A form dialog starts on its first field, not on its close button. This
  // effect runs after the dialog's own, which focuses its first control.
  useEffect(() => document.getElementById(nameId)?.focus(), [nameId]);

  const canRegister = name.trim() !== '' && !running;
  const submit = async () => {
    if (!canRegister) return;
    setRunning(true);
    setFailure(null);
    setRedirectError(null);
    try {
      const issued = await registerApp({ name: name.trim(), ...(redirect.trim() ? { redirectUrl: redirect.trim() } : {}) });
      onRegistered(issued);
    } catch (err) {
      setRunning(false);
      if (err instanceof AppRegistrationsRequestError && err.field === 'redirectUrl') setRedirectError(err.message);
      else if (err instanceof AppRegistrationsRequestError && err.kind === 'no-encryption-key')
        setFailure('This deployment cannot keep a secret yet: it has no encryption key. Set one and restart, then register.');
      else setFailure(`Could not register ${name.trim()}. Try again.`);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Register an app"
      size="md"
      busy={running}
      footer={
        <>
          <Button variant="quiet" onClick={onClose} disabled={running}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!canRegister} onClick={() => void submit()}>
            {running ? 'Registering…' : 'Register'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-meta text-ink-muted">
            Name
          </label>
          <TextField
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Copilot for the sales team"
            maxLength={200}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={redirectId} className="text-meta text-ink-muted">
            Redirect URL (optional)
          </label>
          <TextField
            id={redirectId}
            aria-describedby={redirectHintId}
            value={redirect}
            onChange={(e) => {
              setRedirect(e.target.value);
              setRedirectError(null);
            }}
            aria-invalid={redirectError ? true : undefined}
          />
          {redirectError ? (
            <span id={redirectHintId} role="alert" className="text-meta text-danger">
              {redirectError}
            </span>
          ) : (
            <span id={redirectHintId} className="text-meta text-ink-faint">
              From the agent’s own setup page, if it shows one. Microsoft Copilot shows{'\u00a0'}none.
            </span>
          )}
        </div>
        {failure && (
          <Banner tone="danger" role="alert">
            {failure}
          </Banner>
        )}
        {/* Enter in a field registers, as the button does. */}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

function SecretDialog({ shown, setup, onDone }: { shown: Shown; setup: AppSetupValues | null; onDone(): void }) {
  const body = useRef<HTMLDivElement>(null);
  // Focus opens on the secret's copy button: copying it is the one thing to do here.
  useEffect(() => body.current?.querySelector<HTMLButtonElement>('button[aria-label="Copy client secret"]')?.focus(), []);
  const name = displayName(shown.registration);
  return (
    <Dialog
      open
      onClose={() => {}}
      title={`Save the secret for ${name} now`}
      size="xl"
      busy
      hideClose
      footer={
        <Button variant="primary" onClick={onDone}>
          Done: I’ve saved it
        </Button>
      }
    >
      <div ref={body} className="space-y-3">
        <p className={HINT}>
          <span className="block">
            {shown.registration.forCopilot
              ? 'For Teams Developer Portal (dev.teams.microsoft.com), OAuth client registration.'
              : 'For the agent’s OAuth settings. Sign\u2011ins fail until it is\u00a0there.'}
          </span>
          <span className="block">Lost it? Use New secret in the ⋯ menu on its row.</span>
        </p>
        <SnippetBlock label="Client secret, shown only now" value={shown.secret} copyLabel="Copy client secret" wrap />
        {setup && (
          <MoreRow
            summary={
              shown.after === 'new-secret'
                ? 'Not changed: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row'
                : 'Needed too: Base URL, Client ID, endpoints, Scope. Also under ⋯ on its row'
            }
            group="app-registration-values"
          >
            <div className="space-y-3">
              <SetupValues registration={shown.registration} setup={setup} />
            </div>
          </MoreRow>
        )}
      </div>
    </Dialog>
  );
}

/**
 * The values the agent's form asks for, in the order and with the labels of
 * Microsoft's own form, one copy button each. Where the secret goes in that
 * order, a sentence: it was shown once and is never shown again.
 */
function SetupValues({
  registration,
  setup,
  secretGone = false,
}: {
  registration: AppRegistration;
  setup: AppSetupValues;
  secretGone?: boolean;
}) {
  return (
    <>
      <SnippetBlock label="Base URL" value={setup.baseUrl} copyLabel="Copy base URL" wrap />
      <SnippetBlock label="Client ID" value={registration.clientId} copyLabel="Copy client ID" wrap />
      {secretGone && (
        <div>
          <div className="mb-1.5 text-meta text-ink-muted">Client secret</div>
          <p className="text-detail text-ink-muted">
            Shown only once, when it was made. Lost it? Close this and use New secret in the ⋯ menu on its row.
          </p>
        </div>
      )}
      <SnippetBlock
        label="Authorization endpoint"
        value={setup.authorizationEndpoint}
        copyLabel="Copy authorization endpoint"
        wrap
      />
      <SnippetBlock
        label="Token endpoint, also the Refresh endpoint"
        value={setup.tokenEndpoint}
        copyLabel="Copy token endpoint"
        wrap
      />
      <SnippetBlock label="Scope" value={setup.scope} copyLabel="Copy scope" wrap />
    </>
  );
}

function ConfirmDialog({
  confirming,
  onCancel,
  onConfirm,
}: {
  confirming: Confirming;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { kind, registration: r, state } = confirming;
  const target = <span className="font-medium">&ldquo;{displayName(r)}&rdquo;</span>;
  const agent = r.forCopilot ? 'Microsoft Copilot' : 'the agent';
  const people = r.people === 1 ? 'the 1 person who signs' : `the ${r.people} people who sign`;
  const running = state === 'running';
  const messageId = useId();
  let message: ReactNode;
  if (kind === 'new-secret') {
    message =
      r.people > 0 ? (
        <>
          Issue a new secret for {target}? The current one stops working now, and {people} in with it cannot sign in
          until the new one is in {agent}.
        </>
      ) : (
        <>
          Issue a new secret for {target}? The current one stops working now. Put the new one in {agent}.
        </>
      );
  } else {
    message =
      r.people > 0 ? (
        <>
          Remove {target}? {people.charAt(0).toUpperCase() + people.slice(1)} in with it{' '}
          {r.people === 1 ? 'loses' : 'lose'} access, and it cannot be brought back.{r.lastUsedAt ? ` Last used ${formatRelativeTime(r.lastUsedAt)}.` : ''}
        </>
      ) : (
        <>Remove {target}? Nobody signs in with it yet, and it cannot be brought back.</>
      );
  }
  return (
    <Dialog
      open
      onClose={onCancel}
      title={kind === 'new-secret' ? 'New secret' : 'Remove registration'}
      size="md"
      busy={running}
      describedBy={messageId}
      footer={
        <>
          <Button variant="quiet" onClick={onCancel} disabled={running}>
            Cancel
          </Button>
          <Button variant="danger" disabled={running} onClick={onConfirm}>
            {running ? 'Working…' : kind === 'new-secret' ? 'New secret' : 'Remove'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p id={messageId} className="text-detail leading-snug text-ink">
          {message}
        </p>
        {state === 'failed' && (
          <Banner tone="danger" role="alert">
            Could not do that. Try again.
          </Banner>
        )}
      </div>
    </Dialog>
  );
}
