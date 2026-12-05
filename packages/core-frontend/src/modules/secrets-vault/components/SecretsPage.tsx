import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Badge, Banner, Button, Surface, TextField } from '../../../shared/components';
import { PageShell } from '../../../shared/components/PageShell';
import { pathForTool, readOAuthFragment, ToolLogo } from '../../library';
import {
  listSecrets,
  createOAuthSecret,
  deleteSecret,
  startOAuth,
  type SecretSummary,
} from '../services/secrets.api';
import { listToolSecrets, type ToolSecrets } from '../services/tool-secrets.api';
import { ToolSecretsPanel } from './ToolSecretsPanel';
import { ActingForBot, botFromLocation, useActingForBot } from '../services/acting-for';

/**
 * The Secrets page, routed standalone at `/secrets` (below the persistent
 * toolbar). Primary surface is PER-TOOL: each `.tool` manual declares which
 * `${VAR}`s are set by the tool owner (shared) vs by each user, and the panels
 * let the right people fill the right values. OAuth credentials (per-user)
 * live under "Advanced" — the callback/refresh flow is keyed by secret id.
 *
 * `/secrets` is also the standalone-secret OAuth landing: the backend
 * callback returns the browser here with the outcome in the URL fragment
 * (`#authorized` / `#error`), which the page surfaces and then strips.
 *
 * Visually this is the Library's sibling: tool logos lead the cards, statuses
 * say `Connected` / `Set` / `Needs …` in the same grammar, and everything sits
 * on the shared components rather than hand-rolled borders.
 */
export function SecretsPage() {
  const [tools, setTools] = useState<ToolSecrets[]>([]);
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [loading, setLoading] = useState(true);
  /** A refetch is in flight over a list that is already on screen. */
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The OAuth-callback outcome carried in the fragment (`#authorized` /
  // `#error=<message>`), read ONCE, synchronously, with the Library's reader
  // before the fragment is stripped below. Kept in its own slot (not the API
  // `error` above) so the initial refresh() — whose success path clears the
  // API error — can't race the outcome away.
  const [oauthOutcome] = useState(readOAuthFragment);

  /**
   * Which load is allowed to publish. Saving two rows in quick succession
   * starts two refetches, and the first can answer last: its list still says
   * the second variable needs a key, so the row that was just saved flips back
   * to `Needs a key` and stays there. The same newest-wins rule the probe
   * itself follows, for the same reason — a late answer describing an earlier
   * state is worse than no answer.
   */
  const loadSeq = useRef(0);

  // Opened for a bot by a link naming it (`?bot=<id>`): every request this
  // page and what it renders makes reads and writes that bot's secrets — the
  // page passes the bot to its own calls and provides it to its panels
  // (`ActingForBot`). Nothing outside the page sees it, so nothing is "as
  // the bot" once the page is left. Read from the router's location, so the
  // page follows its URL: a link to another bot's page, or back to the
  // person's own, reads and writes for whom the URL now names.
  const location = useLocation();
  const bot = useMemo(() => botFromLocation(location.search), [location.search]);
  /**
   * Whom the lists ON SCREEN were loaded for — set with the lists, in the
   * same load. Every action a row offers (Sign in, Remove, a panel's save)
   * acts for THIS identity, never for the one the URL names now: between a
   * change of `?bot=` and the new lists' arrival — or after that load
   * failed — the rows still on screen are the previous identity's, and a
   * click on one must not act in, or delete from, the newly named one's
   * vault. Undefined until the first lists have arrived.
   */
  const [listedFor, setListedFor] = useState<string | null | undefined>(undefined);
  const shownFor = listedFor === undefined ? bot : listedFor;

  /**
   * @param quiet keep the panels on screen while they refetch.
   *
   * The loud refresh drops the page to "Loading…", which UNMOUNTS every panel
   * — and a panel row holds the verdict of the probe its own save just
   * started. Nothing persists a verdict, so a loud refetch after a save throws
   * away the only copy of the answer the save was waiting for. Same fix
   * `useToolPage` made for the tool page, for the same reason.
   */
  const refresh =useCallback(async (quiet = false) => {
    const mine = ++loadSeq.current;
    if (!quiet) setLoading(true);
    setRefreshing(true);
    try {
      const [t, s] = await Promise.all([listToolSecrets(undefined, bot), listSecrets(bot)]);
      if (loadSeq.current !== mine) return;
      setTools(t);
      setSecrets(s);
      setListedFor(bot);
      setError(null);
    } catch (err) {
      // Inside the guard too: an older load failing after a newer one
      // succeeded would raise an alert about a request nobody is waiting on.
      if (loadSeq.current === mine) setError(err instanceof Error ? err.message : String(err));
    } finally {
      // `loading` is the FIRST paint's spinner, and only the newest load may
      // take it down — an orphan clearing it would uncover an empty page.
      if (loadSeq.current === mine) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [bot]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Strip the consumed fragment so a refresh doesn't re-announce the outcome.
  useEffect(() => {
    // The query stays: it names the bot the page was opened for.
    if (oauthOutcome) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, [oauthOutcome]);

  // A live API error wins over the (historical) callback outcome; otherwise
  // the callback error stays visible even after the list load succeeds.
  const shownError = error ?? (oauthOutcome?.kind === 'error' ? oauthOutcome.message : null);
  const notice = oauthOutcome?.kind === 'authorized' ? 'Authorization complete.' : null;

  const oauthSecrets = secrets.filter((s) => s.kind === 'oauth');

  const onDelete = async (id: string) => {
    try {
      await deleteSecret(id, shownFor);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onAuthorize = async (id: string) => {
    try {
      const url = await startOAuth(id, shownFor);
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <ActingForBot.Provider value={shownFor}>
    <PageShell
      title="Secrets"
      // The header's Refresh is QUIET, like the refetch a save triggers: a loud
      // one drops the page to "Loading…", which unmounts the panel holding the
      // verdict of a probe still in flight and throws away the only copy of it.
      // Disabling the button is the feedback instead — the list it would
      // replace with a spinner is already on screen.
      actions={
        <Button
          variant="quiet"
          size="sm"
          disabled={loading || refreshing}
          onClick={() => void refresh(true)}
        >
          Refresh
        </Button>
      }
    >
      {shownError && (
        <Banner role="alert" tone="danger" className="mb-3">
          {shownError}
        </Banner>
      )}
      {notice && (
        <Banner role="status" tone="ok" className="mb-3">
          {notice}
        </Banner>
      )}

      {shownFor && (
        <p className="mb-2 text-ui font-medium text-ink" data-testid="secrets-of-bot">
          Secrets of {shownFor}
        </p>
      )}
      <p className="mb-5 text-ui text-ink-muted">
        Secrets back the{' '}
        <code className="rounded-sm bg-sunken px-1 py-0.5 font-mono text-meta text-ink">
          {'${VARIABLE}'}
        </code>{' '}
        placeholders in your tool manuals. Each tool declares which variables its owner sets once
        (shared by everyone) and which each user sets for themselves. Values are never displayed
        after saving.
      </p>

      {loading ? (
        <p className="py-10 text-center text-ui text-ink-faint">Loading…</p>
      ) : tools.length === 0 ? (
        <p className="py-10 text-center text-ui text-ink-faint">
          No tools you can access declare secrets yet.
        </p>
      ) : (
        <ul className="mb-6 flex flex-col gap-2.5">
          {tools.map((tool) => (
            <li key={tool.slug}>
              <Surface tone="surface" radius="xl" elevation="card" padded>
              <div className="mb-3 flex items-center gap-2.5">
                <ToolLogo slug={tool.slug} name={tool.name} />
                {/* The tool's own page is where its description, capabilities
                    and owner-side setup live — this panel only shows the
                    values. */}
                <Link
                  to={pathForTool(tool.slug)}
                  className="truncate rounded-xs text-ui font-semibold text-ink hover:underline"
                  aria-label={`Open ${tool.name}`}
                >
                  {tool.name}
                </Link>
                <span className="truncate text-meta text-ink-faint">{tool.path}</span>
                {tool.canWrite && (
                  <Badge tone="outline" size="xs" className="ml-auto shrink-0">
                    You can edit shared secrets
                  </Badge>
                )}
              </div>
                <ToolSecretsPanel tool={tool} onChanged={() => void refresh(true)} />
              </Surface>
            </li>
          ))}
        </ul>
      )}

      <details>
        <summary className="cursor-pointer text-detail font-semibold text-ink-muted">
          Advanced: OAuth credentials
        </summary>
        <div className="mt-3 flex flex-col gap-3.5">
          <p className="text-detail text-ink-muted">
            OAuth secrets are per-user. Name the variable key exactly as the tool references it{' '}
            <code className="rounded-sm bg-sunken px-1 py-0.5 font-mono text-meta text-ink">
              {'<Manual>_<VAR>'}
            </code>
            , then sign in to complete the flow.
          </p>
          {oauthSecrets.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {oauthSecrets.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2.5"
                >
                  <code className="rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-meta text-ink">
                    {`\${${s.key}}`}
                  </code>
                  <Badge tone={s.authorized ? 'ok' : 'wait'} size="xs" className="shrink-0">
                    {/* "Signed in", not "Connected": a stored token is the whole
                        of what this page knows, and only a probe that called the
                        provider may claim the connection works. */}
                    {s.authorized ? 'Signed in' : 'Needs your sign-in'}
                  </Badge>
                  <span className="ml-auto flex shrink-0 items-center gap-1.5">
                    <Button variant="outline" size="tiny" onClick={() => void onAuthorize(s.id)}>
                      {s.authorized ? 'Reconnect' : 'Sign in'}
                    </Button>
                    {/* The accessible name has to START with the visible word
                        (WCAG 2.5.3): "Delete secret" meant voice control could
                        not act on a button that reads "Remove". The key is what
                        makes it unambiguous in a list of otherwise identical
                        rows, so it comes after. */}
                    <Button
                      variant="quiet"
                      size="tiny"
                      aria-label={`Remove ${s.key}`}
                      onClick={() => void onDelete(s.id)}
                    >
                      Remove
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Surface tone="sunken" radius="lg" elevation="none" padded>
            {/* Keyed by whose vault is shown: what was typed for one identity is never saved into another's. */}
            <OAuthSecretForm key={shownFor ?? ''} onSaved={() => void refresh()} onError={setError} />
          </Surface>
        </div>
      </details>
    </PageShell>
    </ActingForBot.Provider>
  );
}

function OAuthSecretForm({ onSaved, onError }: { onSaved: () => void; onError: (m: string) => void }) {
  const [key, setKey] = useState('');
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const [tokenUrl, setTokenUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [scopes, setScopes] = useState('');
  // On by default: MCP-spec providers require PKCE, and one that doesn't
  // implement it ignores the extra parameters — off is the rare exception.
  const [pkce, setPkce] = useState(true);
  const [busy, setBusy] = useState(false);
  const bot = useActingForBot();

  const submit = async () => {
    setBusy(true);
    try {
      await createOAuthSecret({
        key: key.trim(),
        provider: {
          authorizationUrl: authorizationUrl.trim(),
          tokenUrl: tokenUrl.trim(),
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim() || undefined,
          scopes: scopes.split(/[\s,]+/).filter(Boolean),
          pkce,
        },
      }, bot);
      onSaved();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <Field label="Variable key (Manual_VAR)">
        <TextField
          className="w-full"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="github_GITHUB_TOKEN"
        />
      </Field>
      <Field label="Authorization URL">
        <TextField className="w-full" value={authorizationUrl} onChange={(e) => setAuthorizationUrl(e.target.value)} />
      </Field>
      <Field label="Token URL">
        <TextField className="w-full" value={tokenUrl} onChange={(e) => setTokenUrl(e.target.value)} />
      </Field>
      <Field label="Client ID">
        <TextField className="w-full" value={clientId} onChange={(e) => setClientId(e.target.value)} />
      </Field>
      <Field label="Client secret (optional)">
        <TextField
          className="w-full"
          type="password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
        />
      </Field>
      <Field label="Scopes (space or comma separated)">
        <TextField className="w-full" value={scopes} onChange={(e) => setScopes(e.target.value)} />
      </Field>
      <label className="flex items-center gap-2 text-detail text-ink-muted">
        <input type="checkbox" checked={pkce} onChange={(e) => setPkce(e.target.checked)} />
        PKCE (S256) — required by MCP servers; harmless for providers that ignore it
      </label>
      <p className="text-detail text-ink-muted">
        Save first, then click “Sign in” on the secret to complete the flow.
      </p>
      <div>
        <Button
          variant="primary"
          size="sm"
          disabled={busy || !key.trim() || !authorizationUrl.trim() || !tokenUrl.trim() || !clientId.trim()}
          onClick={() => void submit()}
        >
          Save OAuth secret
        </Button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-detail font-medium text-ink-muted">{label}</span>
      {children}
    </label>
  );
}
