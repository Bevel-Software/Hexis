import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog } from '../../../shared/components/Dialog';
import { PageShell } from '../../../shared/components/PageShell';
import { Banner, Button, TextField } from '../../../shared/components';
import { formatRelativeTime } from '../../../lib/utils';
import {
  MoreRow,
  SnippetBlock,
  claudeCodeCommand,
  hexisMcpClaudeCommand,
  hexisMcpJsonSnippet,
  jsonConfigSnippet,
  langdockSnippet,
  mcpEndpointUrl,
  workspaceBaseUrl,
} from '../../../shared/mcp';
import { CODEX_LOGIN_NOTE, GITHUB_LINK_KIND, marketplaceCommands } from '../../../shared/marketplace-url';
import { CoworkSetupSteps } from './CoworkSetupSteps';
import { useAdmin } from '../../admin';
import { useMarketplaceRegistration } from '../../settings';
import { connectedAsLabel, listAgentChoices, useConnectAsChoice } from '../../agents';
import { ConnectAsChoice } from '../../agents/components/ConnectAsChoice';
import { ConnectYourAgent, useAgentConnection } from '../../onboarding';
import {
  type ExternalApiKeySummary,
  type MintedExternalApiKey,
  createExternalApiKey,
  deleteExternalApiKey,
  disconnectExternalApiKey,
  listExternalApiKeys,
} from '../services/external-api-keys.api';

const MAX_LABEL_LEN = 200;

/**
 * The shared formatter, plus the one word it deliberately leaves to the caller:
 * a key that has never been used has no instant to describe.
 */
function formatRelative(ts: number | null): string {
  return formatRelativeTime(ts) || 'never';
}

/** A white card on the settings canvas, as on the sibling settings pages. */
const CARD = 'rounded-lg border border-line bg-white';
/** A line that says what to do: the reading size, never the size of a date. */
const HINT = 'text-detail leading-normal text-ink-muted';

/** The name of a key made for an install command: found again by what it is for and when. */
function pluginKeyName(): string {
  return `Plugins, ${new Date().toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
}

/** What a new key was made for: decides what its dialog leads with. */
type KeyUse = 'key' | 'plugins';

/**
 * The External agent access page, routed at `/external-agent-access` inside
 * the settings layout, in the settings pages' own shell.
 *
 * One task is open: connect your agent (`ConnectYourAgent`, the same one the
 * welcome page shows). Everything else is a closed row (`MoreRow`), a card
 * that is its title until someone opens it:
 *
 *  - "API keys": for agents that cannot open a browser. Lists existing keys,
 *    mints new ones, disconnects live ones, permanently deletes disconnected
 *    ones. The plaintext of a minted key is shown once. It also lists the
 *    Claude accounts the person connected for Cowork and claude.ai, so they
 *    can be disconnected here whether or not those steps can be reached.
 *  - "Install skills as native plugins": a plugin command carries a key, so
 *    the row makes one, through the same "Connect as" choice and the same
 *    gate as API keys, and the key dialog shows the command with the key
 *    filled in. The Cowork and claude.ai tutorial opens from the same row, in
 *    a dialog, on a deployment registered with Claude.
 *
 * What agents are told (`AgentInstructionsCard`) is a workspace setting and
 * lives on the Deployment page.
 *
 * Glossary terms used in copy: "External API key", "Disconnect" (= revoke),
 * "External agent" (= MCP client). See docs/glossary.md.
 */
export function ExternalAgentAccessPage() {
  const labelInputId = useId();
  /** Where focus was when a key was made, to hand it back when its dialog closes. */
  const returnFocus = useRef<HTMLElement | null>(null);

  /**
   * What this deployment says its own address is. Read ONCE here and threaded
   * down, so the interactive tab and the key-bearing snippets in the reveal
   * modal cannot end up quoting different servers — which is exactly what
   * happened while six separate sites each rebuilt it from
   * `window.location.origin`.
   */
  const mcpUrl = mcpEndpointUrl();

  /**
   * The LOCAL server's address is the one exception to "everything quotes
   * `mcpUrl`": `hexis-mcp` takes the workspace's base and resolves the MCP
   * endpoint from it itself, so handing it the endpoint would be wrong twice
   * over. See `workspaceBaseUrl` for why the origin is the right base.
   */
  const workspaceUrl = workspaceBaseUrl();

  const [coworkOpen, setCoworkOpen] = useState(false);
  // Whether this deployment is registered with Claude: asked each time the
  // plugins row is opened, and that read alone decides whether the Cowork
  // steps are offered (opening them asks nothing more). Until the first
  // answer is in, the row says it is checking.
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const registration = useMarketplaceRegistration(pluginsOpen);
  const [keyUse, setKeyUse] = useState<KeyUse>('key');
  // "Did it work?", answered in the card. Asked always here: this page is
  // where someone comes back to connect, whether or not their onboarding is
  // still open.
  const agent = useAgentConnection();
  // Admins get the way to set Cowork up; the tutorial is the same for everyone.
  const { isAdmin } = useAdmin();
  const [keys, setKeys] = useState<ExternalApiKeySummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  // "Connect as" for a new key, whichever button makes it: Everything unless
  // an agent is picked. Until the agents answer, no key is made; when they
  // could not be loaded, Everything waits to be confirmed.
  const connectAs = useConnectAsChoice();
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  /** Which action the error belongs to, so it shows beside that one only. */
  const [createErrorFor, setCreateErrorFor] = useState<KeyUse>('key');

  // The plaintext of a freshly minted key. Held in state for the lifetime
  // of the reveal modal — never persisted, and cleared when the user
  // dismisses the reveal step.
  const [reveal, setReveal] = useState<MintedExternalApiKey | null>(null);

  // The key awaiting a confirmation. Disconnect and Delete both end a key's
  // use for good (a disconnected key cannot be connected again), so both ask
  // first, in the same dialog. `acting` keeps the request in flight so the
  // confirm can't be dismissed mid-way; a failure stays IN the dialog, beside
  // the action that failed, instead of surfacing under an unrelated control.
  const [pending, setPending] = useState<{
    id: string;
    label: string;
    action: 'disconnect' | 'delete';
    /** A Claude account's link: it can be resumed by connecting again from Claude. */
    claudeLink?: boolean;
  } | null>(null);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      setKeys(await listExternalApiKeys());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load external API keys.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load; refresh sets state once it answers
    void refresh();
  }, [refresh]);

  // The agents a key may be minted as. A failure costs only the choice —
  // Everything is always on offer — and is shown, not passed off as none.
  const settleConnectAs = connectAs.settle;
  useEffect(() => {
    let cancelled = false;
    listAgentChoices().then(
      (agents) => {
        if (!cancelled) settleConnectAs({ agents });
      },
      () => {
        if (!cancelled) settleConnectAs({ agents: [], failed: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [settleConnectAs]);

  /** Whether a key may be made now, by either button: one gate (see `canConnectAs`). */
  const mayMint = !creating && connectAs.mayConnect;

  /**
   * The one way this page makes a key, for both buttons that make one ("Create
   * key" and "Create install command"): the same gate, and the agent the
   * "Connect as" choice names. Shown once, opened on the place it is meant for.
   */
  async function createKey(name: string, use: KeyUse) {
    if (name.length === 0 || name.length > MAX_LABEL_LEN || !mayMint) return;
    setCreating(true);
    setCreateError(null);
    setCreateErrorFor(use);
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      const minted = await createExternalApiKey(name, connectAs.value);
      setReveal(minted);
      setKeyUse(use);
      if (use === 'key') setLabel('');
      // The next key starts from Everything again, whichever button made this one.
      connectAs.setValue(null);
      // Optimistic-ish: refresh the list so the new row shows up underneath
      // the reveal modal.
      void refresh();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Couldn't create external API key.");
    } finally {
      setCreating(false);
    }
  }

  const handleCreate = () => createKey(label.trim(), 'key');

  async function confirmPending() {
    if (!pending || acting) return;
    setActing(true);
    setActionError(null);
    try {
      if (pending.action === 'delete') await deleteExternalApiKey(pending.id);
      else await disconnectExternalApiKey(pending.id);
      setPending(null);
      await refresh();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : pending.action === 'delete'
            ? "Couldn't delete this key."
            : "Couldn't disconnect this key.",
      );
    } finally {
      setActing(false);
    }
  }

  /** Done on the key dialog. Focus goes back to where the key was made. */
  function closeReveal() {
    setReveal(null);
    const target = returnFocus.current;
    requestAnimationFrame(() => {
      if (target?.isConnected && !(target as HTMLButtonElement).disabled) target.focus();
      else document.getElementById(labelInputId)?.focus();
    });
  }

  function closePending() {
    setPending(null);
    setActionError(null);
  }

  const trimmed = label.trim();
  const canSubmit = trimmed.length > 0 && trimmed.length <= MAX_LABEL_LEN && mayMint;

  // Surface the keys that matter: active keys first (most-recently-used at the
  // top, never-used ones last among the active), with disconnected keys sunk
  // to the bottom. Non-destructive — nothing is hidden or deleted, just ordered
  // so a long list of stale/test keys doesn't bury the ones in use.
  // ONE list from the server, two lists in the API keys row: live Claude
  // links (minted by connecting a Claude account, not created here) under
  // their own heading, everything else (hand-made keys, and Claude links once
  // disconnected, so they can be deleted) as API keys. Told apart by the
  // stored kind, never the label.
  const isClaudeLink = (k: ExternalApiKeySummary) => k.kind === GITHUB_LINK_KIND;
  const claudeLinks = keys.filter((k) => isClaudeLink(k) && k.revokedAt === null);
  const sortedKeys = keys.filter((k) => !isClaudeLink(k) || k.revokedAt !== null).sort((a, b) => {
    const aRevoked = a.revokedAt !== null;
    const bRevoked = b.revokedAt !== null;
    if (aRevoked !== bRevoked) return aRevoked ? 1 : -1;
    return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
  });

  const sectionIds = { agent: useId(), keys: useId(), claude: useId() };
  const active = sortedKeys.filter((k) => k.revokedAt === null).length + claudeLinks.length;

  // What a new key may load, before each button that makes one. One choice
  // for both: the two rows close each other, so a reader has one in view.
  const connectAsChoice = (
    <div className="mt-3 empty:hidden">
      <ConnectAsChoice
        agents={connectAs.agents}
        value={connectAs.value}
        disabled={creating}
        onChange={connectAs.setValue}
        unavailable={connectAs.unavailable}
      />
    </div>
  );

  return (
    <>
      {/* The settings pages' own shell: the same canvas, title and cards as
          Secrets, Account and the rest, so this page is one of them. */}
      <PageShell title="External agent access" card={false}>
        {/* The one open task. Everything else on the page is a closed row. */}
        <section aria-labelledby={sectionIds.agent} className={`${CARD} p-4`} data-testid="agent-connection-section">
          <h2 id={sectionIds.agent} className="text-ui font-semibold text-ink">
            {agent.connected ? 'Your agent' : 'Connect your agent'}
          </h2>
          {/* Connected, the result leads and no button asks for a job that is done. */}
          <ConnectYourAgent mcpUrl={mcpUrl} agent={agent} summarizeWhenConnected className="mt-3" />
        </section>

        <MoreRow
          variant="card"
          group="access-rows"
          className="mt-3"
          data-testid="keys-section"
          aria-labelledby={sectionIds.keys}
          summary={
            <>
              <span id={sectionIds.keys}>API keys</span>
              <span className="ml-auto text-meta font-normal text-ink-muted">
                {loadError ? 'Could not load' : active > 0 && `${active} active`}
              </span>
            </>
          }
        >
          <p className={HINT}>
            For pipelines and scheduled jobs that cannot sign in through a browser. A key acts as you.
          </p>
          {connectAsChoice}
          <div className="mt-3 flex items-center gap-2">
            <TextField
              id={labelInputId}
              aria-label="Name of the new API key"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Name, e.g. Nightly pipeline"
              maxLength={MAX_LABEL_LEN}
              className="py-[7px]"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canSubmit) void handleCreate();
              }}
            />
            <Button onClick={() => void handleCreate()} disabled={!canSubmit} className="flex-none">
              {creating ? 'Creating…' : 'Create key'}
            </Button>
          </div>
          <div className="mt-3 space-y-3 empty:hidden">
            {createError && createErrorFor === 'key' && (
              <Banner tone="danger" role="alert">
                {createError}
              </Banner>
            )}
            {/* Once, where the lists would be, with the way out beside it. */}
            {loadError && (
              <Banner tone="danger" role="alert">
                <div className="flex items-center justify-between gap-3">
                  <span>Could not load your keys. {loadError}</span>
                  <Button size="tiny" onClick={() => void refresh()} className="flex-none">
                    Retry
                  </Button>
                </div>
              </Banner>
            )}
          </div>

          {sortedKeys.length > 0 && (
            <ul className="mt-3 divide-y divide-line rounded-md border border-line" aria-label="Your API keys">
              {sortedKeys.map((k) => {
                const revoked = k.revokedAt !== null;
                const usage = !revoked ? k.llmUsage : undefined;
                const cap = usage?.dailyTokenCap ?? 0;
                const used = usage?.usedTodayTokens ?? 0;
                const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
                const overCap = cap > 0 && used >= cap;
                return (
                  <li key={k.id} className={`flex items-center gap-3 px-3 py-2.5 ${revoked ? 'opacity-60' : ''}`}>
                    <div className="min-w-0 flex-1">
                      {/* The full name on hover: a long one is cut to the row. */}
                      <div className="truncate text-ui font-medium text-ink" title={k.label}>
                        {k.label}
                      </div>
                      <div className="text-meta text-ink-muted">
                        {/* Only a key made as an agent says so; Everything is what a key
                            is unless it says otherwise, and needs no tag. */}
                        {k.agentPath && (
                          <>
                            <span title={k.agentPath}>As {connectedAsLabel(k.agentPath)}</span> ·{' '}
                          </>
                        )}
                        Created {formatRelative(k.createdAt)} ·{' '}
                        {k.lastUsedAt === null ? 'Never used' : `Last used ${formatRelative(k.lastUsedAt)}`}
                        {/* A key an admin took is not one you can reconnect: say so,
                            or people try. Your own disconnect keeps its word. */}
                        {revoked && (k.revokedBy === 'admin' ? ' · Revoked by an admin' : ' · Disconnected')}
                      </div>
                      {/* No bar without a cap: "0 / 0 tokens" measures nothing. */}
                      {usage && cap > 0 && (
                        <div className="mt-1 max-w-xs">
                          <div
                            className={`flex items-center justify-between text-meta ${
                              overCap ? 'text-danger' : 'text-ink-muted'
                            }`}
                          >
                            <span>Model usage today</span>
                            <span>
                              {used.toLocaleString()} / {cap.toLocaleString()} tokens
                            </span>
                          </div>
                          {/* Not the accent: blue on this page means "do this". */}
                          <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-sunken">
                            <div
                              className={`h-full ${overCap ? 'bg-danger' : 'bg-ink-muted'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                    {revoked ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => setPending({ id: k.id, label: k.label, action: 'delete' })}
                      >
                        Delete
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => setPending({ id: k.id, label: k.label, action: 'disconnect' })}
                      >
                        Disconnect
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* Claude accounts connected for Cowork and claude.ai: listed here,
              in the row every reader can open, so each can be disconnected
              whatever the registration says and whether or not it could be
              checked. */}
          {claudeLinks.length > 0 && (
            <div className="mt-3">
              <div id={sectionIds.claude} className="mb-1.5 text-meta text-ink-muted">
                Your Claude connections
              </div>
              <ul className="divide-y divide-line rounded-md border border-line" aria-labelledby={sectionIds.claude}>
                {claudeLinks.map((k) => (
                  <li key={k.id} className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui font-medium text-ink" title={k.label}>
                        {k.label}
                      </div>
                      <div className="text-meta text-ink-muted">
                        Connected {formatRelative(k.createdAt)} ·{' '}
                        {k.lastUsedAt === null ? 'Never used' : `Last used ${formatRelative(k.lastUsedAt)}`}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      onClick={() => setPending({ id: k.id, label: k.label, action: 'disconnect', claudeLink: true })}
                    >
                      Disconnect
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </MoreRow>

        {/* A plugin command carries a key, so the way to the command is to make
            the key: the dialog then shows it with the key filled in, and
            nothing here can be copied half-made. */}
        <MoreRow
          variant="card"
          group="access-rows"
          className="mt-3"
          data-testid="plugins-row"
          onToggle={(e) => setPluginsOpen(e.currentTarget.open)}
          summary={
            <>
              <span>Install skills as native plugins</span>
              <span className="text-meta font-normal text-ink-muted">Optional</span>
            </>
          }
        >
          <p className={HINT}>
            A connected agent already has your skills. This also installs them as plugins in Claude Code or Codex,
            with a command that includes a new API key.
          </p>
          {/* What the reader gets is the command; the key behind it is made
              for them, as the choice above says, and named so it can be found
              among their keys. */}
          {connectAsChoice}
          <Button className="mt-3" onClick={() => void createKey(pluginKeyName(), 'plugins')} disabled={!mayMint}>
            {creating ? 'Creating…' : 'Create install command'}
          </Button>
          {createError && createErrorFor === 'plugins' && (
            <Banner tone="danger" role="alert" className="mt-3">
              {createError}
            </Banner>
          )}
          {/* Cowork and claude.ai install from a marketplace an admin sets
              up once. Registered: the steps. Not registered: an admin is
              sent where it is set up, and a member sees nothing to do. A
              check that failed is said, with a way to ask again: hiding the
              route would read as "not set up" when nobody knows. */}
          {registration.error ? (
            <p className={`mt-3 ${HINT}`} role="alert">
              Could not check whether Cowork and claude.ai are set up.{' '}
              <button type="button" className="underline hover:text-ink" onClick={registration.retry}>
                Try again
              </button>
            </p>
          ) : registration.registered === null ? (
            <p className={`mt-3 ${HINT}`}>Checking whether Cowork and claude.ai are set up…</p>
          ) : registration.registered ? (
            <p className={`mt-3 ${HINT}`}>
              In Cowork and claude.ai:{' '}
              <button type="button" className="underline hover:text-ink" onClick={() => setCoworkOpen(true)}>
                show the steps
              </button>
              .
            </p>
          ) : (
            isAdmin && (
              <p className={`mt-3 ${HINT}`}>
                Cowork and claude.ai need a marketplace first:{' '}
                <Link to="/deployment#marketplace" className="underline hover:text-ink">
                  set it up in Deployment
                </Link>
                .
              </p>
            )
          )}
        </MoreRow>
      </PageShell>

      {/* The Cowork and claude.ai tutorial, opened from the plugins row only
          on a registered deployment. */}
      <Dialog open={coworkOpen} onClose={() => setCoworkOpen(false)} title="Skills in Cowork and claude.ai" size="xl">
        <div className="space-y-3.5" data-testid="cowork-section">
          <CoworkSetupSteps />
          <p className={HINT}>
            Once connected, your Claude account is listed under API keys on this page, where you can disconnect it.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={pending !== null}
        onClose={closePending}
        title={pending?.action === 'delete' ? 'Delete API key' : pending?.claudeLink ? 'Disconnect Claude account' : 'Disconnect API key'}
        size="sm"
        busy={acting}
        footer={
          <>
            <Button variant="quiet" onClick={closePending} disabled={acting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirmPending()} disabled={acting}>
              {pending?.action === 'delete'
                ? acting
                  ? 'Deleting…'
                  : 'Delete'
                : acting
                  ? 'Disconnecting…'
                  : 'Disconnect'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-detail leading-snug text-ink">
            {pending?.action === 'delete' ? (
              <>
                Permanently delete <span className="font-medium">&ldquo;{pending?.label}&rdquo;</span>? This
                removes it and its usage history for good.
              </>
            ) : pending?.claudeLink ? (
              <>
                Disconnect <span className="font-medium">&ldquo;{pending?.label}&rdquo;</span>? Its
                marketplace stops updating. Connect again from Claude to resume.
              </>
            ) : (
              <>
                Disconnect <span className="font-medium">&ldquo;{pending?.label}&rdquo;</span>? The agent
                using it loses access now, and this key cannot be connected again.
              </>
            )}
          </p>
          {actionError && (
            <Banner tone="danger" role="alert">
              {actionError}
            </Banner>
          )}
        </div>
      </Dialog>

      {/* The app's own Dialog, so focus moves into it and stays in it while
          it is open. `busy` is the dialog's switch for "a one-time key still
          being shown": Escape and the backdrop are inert, `hideClose` leaves
          the cross out, and Done is the only way out. Done hands focus back to
          the button that made the key, or to the name field when that button
          is gone or disabled. */}
      <Dialog
        open={reveal !== null}
        onClose={closeReveal}
        title={keyUse === 'plugins' ? 'Install your skills' : 'Save this key now'}
        size="xl"
        busy
        hideClose
        footer={
          <Button variant="primary" onClick={closeReveal}>
            {keyUse === 'plugins' ? 'Done' : 'Done: I’ve saved it'}
          </Button>
        }
      >
        {reveal && (
          <>
            {keyUse === 'plugins' ? (
              <div className="space-y-3">
                {/* Made for plugins: the command is the thing to copy. It holds the key. */}
                <p className={HINT}>Run this in your terminal. It is shown only now, and running it once is enough.</p>
                <SnippetBlock
                  value={marketplaceCommands(reveal.plaintext).claude}
                  copyLabel="Copy: Claude Code marketplace command"
                  wrap
                />
                <MoreRow summary="Codex" group="key-use">
                  <p className="leading-normal">Add the marketplace, install the plugin, sign in, check. {CODEX_LOGIN_NOTE}</p>
                  <SnippetBlock value={marketplaceCommands(reveal.plaintext).codex} copyLabel="Copy: Codex marketplace command" />
                </MoreRow>
                <MoreRow summary="Any other agent, through the skills CLI" group="key-use">
                  <SnippetBlock value={marketplaceCommands(reveal.plaintext).skills} copyLabel="Copy: skills CLI command" />
                </MoreRow>
                <MoreRow summary="The key alone" group="key-use">
                  <SnippetBlock value={reveal.plaintext} copyLabel="Copy API key" />
                </MoreRow>
              </div>
            ) : (
              <div className="space-y-3">
                {/* The key is the thing to copy. Where it goes is a closed row each. */}
                <p className={HINT}>Shown only now. If you lose it, disconnect it and create a new one.</p>
                <SnippetBlock value={reveal.plaintext} copyLabel="Copy API key" />
                <MoreRow summary="Use it in a pipeline or CI" group="key-use">
                  <SnippetBlock value={jsonConfigSnippet(mcpUrl, reveal.plaintext)} copyLabel="Copy: JSON configuration" />
                </MoreRow>
                <MoreRow summary="Use it in Claude Code" group="key-use">
                  <SnippetBlock value={claudeCodeCommand(mcpUrl, reveal.plaintext)} copyLabel="Copy: Claude Code" />
                </MoreRow>
                <MoreRow summary="Use it in Langdock" group="key-use">
                  <p className="leading-normal">MCP servers → Add server → HTTP, then this URL and header.</p>
                  <SnippetBlock value={langdockSnippet(mcpUrl, reveal.plaintext)} copyLabel="Copy: Langdock" />
                </MoreRow>
                <MoreRow summary="Use it in a coding agent on your machine" group="key-use">
                  <SnippetBlock
                    value={hexisMcpJsonSnippet(workspaceUrl, reveal.plaintext)}
                    copyLabel="Copy: JSON configuration (local server)"
                  />
                  <p className="leading-normal">Or, in Claude Code on macOS, Linux or WSL:</p>
                  <SnippetBlock
                    value={hexisMcpClaudeCommand(workspaceUrl, reveal.plaintext)}
                    copyLabel="Copy: Claude Code (local server)"
                  />
                </MoreRow>
              </div>
            )}
          </>
        )}
      </Dialog>
    </>
  );
}
