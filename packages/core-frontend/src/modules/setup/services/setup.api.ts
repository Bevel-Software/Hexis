import type { BranchSyncOutcome } from '@bevel-software/platform-shared';
import { authFetch } from '../../../lib/api';

/** One configurable setting, as the server describes it. */
export interface SettingStatus {
  key: string;
  /**
   * The environment variable that still wins if it is set. Absent for a
   * setting no variable can override — the knowledge-base layout, which is
   * entered here and nowhere else.
   */
  envVar?: string;
  section: 'knowledge-base' | 'sign-in' | 'audit';
  source: 'env' | 'stored' | 'unset';
  /** Absent for secrets — the server never sends a stored secret back. */
  value?: string;
  configured: boolean;
  secret: boolean;
  /** The running server cannot pick this one up; it takes a restart. */
  restartToApply: boolean;
  /**
   * A blank on save puts the default back. For every other setting the
   * server leaves a blank alone, so emptying its field changes nothing.
   * Absent is read as false.
   */
  blankMeansDefault?: boolean;
}

/** One branch's part in a remote sync, as `POST /api/sync` reports it — the shared union, so this cannot drift from the server. */
export type SyncBranchOutcome = BranchSyncOutcome;

/** The message a failed branch carries, if its outcome has one. */
export function syncOutcomeError(r: SyncBranchOutcome): string | undefined {
  return r.outcome === 'conflict' || r.outcome === 'error' ? r.error : undefined;
}

/** What the most recent remote sync did — from the server's memory, so "none yet" after a restart. */
export interface LastSync {
  /** Epoch ms. */
  at: number;
  /** A credential kind (`bearer`, `github-signature`, …) or an admin's email. */
  by: string;
  status: 'synced' | 'partial';
  results: SyncBranchOutcome[];
}

/** The remote-sync facts shown beside the sync secret. Admins only. */
export interface SyncStatus {
  /** `<backend>/api/sync` — a hook appends `/<branch>`. */
  url: string;
  last: LastSync | null;
}

/**
 * Whether the single sign-on configuration in effect is known to work: proven
 * against the provider (or by a sign-in), configured but unproven, absent — or
 * configured with SECRETS_ENC_KEY unset (`unrecordable`), when no
 * verification can be kept.
 */
export type OidcVerification = 'verified' | 'unverified' | 'not-configured' | 'unrecordable';

/** Why the setup-time knowledge-base initialization failed — mirrors the backend's `GitFailureKind`. */
export type KbInitFailureKind =
  | 'credentials-rejected'
  | 'not-found'
  | 'unreachable'
  | 'write-refused'
  | 'push-refused-by-policy'
  | 'step-failed'
  | 'unknown';

/**
 * A failed initialization, as the server classifies it. `cause` is a sentence
 * telling the admin what to do; the raw error never leaves the server log.
 */
export interface KbInitFailure {
  kind: KbInitFailureKind;
  cause: string;
}

/**
 * A way a deployment can have the repository its knowledge base lives in:
 * one it keeps itself, one on GitHub reached through a GitHub App, or one on
 * any git host reached by its address and a token.
 */
export type GitMode = 'managed' | 'github-app' | 'token';

/** The ways this deployment offers, in the order they are shown, and the one it is on. */
export interface RepositoryStatus {
  /** The way IN EFFECT: the one the running deployment is on. Null on a deployment that has no repository yet. */
  mode: GitMode | null;
  /**
   * The way the settings say, which a restart puts in effect. Differs from
   * `mode` between a move and the restart it owes. Absent from a server
   * that does not tell the two apart.
   */
  chosen?: GitMode | null;
  /** The environment variable that chose for the deployment, when one did: the choice is then not the screen's to make. */
  pinned?: string;
  modes: GitMode[];
}

export interface SetupStatus {
  /** Reachable knowledge base AND a process that can serve it. */
  complete: boolean;
  /**
   * Admins only: the setup-completing save stored the settings, but the
   * knowledge base could not be initialized. Present while that failure stands.
   */
  kbInit?: KbInitFailure;
  /**
   * Answered, but the running process still holds the old branch model. Should
   * be rare — saving applies it — and means a restart, not another answer.
   */
  awaitingRestart?: boolean;
  isAdmin: boolean;
  /** Admins only — nobody else is told what is missing. */
  settings?: SettingStatus[];
  /** Admins only. Absent on a build without the sync module. */
  sync?: SyncStatus;
  /** Admins only. Absent from an older server. */
  oidcVerification?: OidcVerification;
  /** Admins only. Absent from a server that knows one way of having a repository. */
  repository?: RepositoryStatus;
}

/**
 * What the admin must decide before a save moves the deployment to another
 * repository: `keep` — it only moved, so the open change requests still mean
 * something — or `close` — it was replaced, so they are closed as "repository
 * replaced". Nothing is deleted either way.
 */
export type RepositoryChangeChoice = 'keep' | 'close';

/**
 * The server refused the save until the move to another repository is
 * confirmed (409). The one question every move is asked: another address,
 * another repository on GitHub, another way of having one.
 *
 * Not an error to show as one: nothing was saved, nothing was destroyed, and
 * the answer is a decision only the admin can make. `openChangeRequests` is
 * the count the choice is about, read at the moment of the refusal. `from`
 * and `to` are the way left and the way moved to: equal for a move within
 * one way, absent from a server that knows one way only.
 */
export class RepositoryChangeNeedsConfirmation extends Error {
  readonly openChangeRequests: number;
  readonly from?: GitMode;
  readonly to?: GitMode;

  constructor(openChangeRequests: number, from?: GitMode, to?: GitMode) {
    super('This moves the deployment to another repository.');
    this.name = 'RepositoryChangeNeedsConfirmation';
    this.openChangeRequests = openChangeRequests;
    this.from = from;
    this.to = to;
  }
}

/** What a save that changed the repository did about the open change requests. */
export interface RepositoryChangeResult {
  choice: RepositoryChangeChoice | null;
  /**
   * How many were closed as "repository replaced". `keep` answers 0. A close
   * that could not be done refuses the whole save, so this never reports on
   * requests that are still open.
   */
  closedChangeRequests: number;
}

export interface SaveResult {
  restartRequired: boolean;
  complete: boolean;
  awaitingRestart?: boolean;
  settings: SettingStatus[];
  oidcVerification?: OidcVerification;
  repository?: RepositoryStatus;
  /** Only on the save that changed the knowledge-base repository. */
  repositoryChange?: RepositoryChangeResult;
}

/** Field-keyed messages, so the form can mark the input that was wrong. */
export class SettingsProblems extends Error {
  // Declared and assigned rather than a parameter property: this package
  // compiles with `erasableSyntaxOnly`, which forbids the shorthand.
  readonly problems: Record<string, string>;

  constructor(problems: Record<string, string>) {
    super('Some settings need fixing.');
    this.name = 'SettingsProblems';
    this.problems = problems;
  }
}

/**
 * The save went through, but the knowledge-base initialization it triggered
 * did not. Distinct from a failed save: the values are stored, and retrying
 * needs none of them re-entered.
 */
export class KbInitFailed extends Error {
  readonly kbInit: KbInitFailure;

  constructor(kbInit: KbInitFailure) {
    super('Saved, but the knowledge base could not be initialized.');
    this.name = 'KbInitFailed';
    this.kbInit = kbInit;
  }
}

async function readError(res: Response): Promise<never> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`Request failed (${res.status})`);
  }
  const data = body as {
    error?: string;
    problems?: Record<string, string>;
    kbInit?: KbInitFailure;
    repositoryChange?: { openChangeRequests?: number; from?: GitMode; to?: GitMode };
  };
  if (data.problems) throw new SettingsProblems(data.problems);
  if (data.kbInit) throw new KbInitFailed(data.kbInit);
  // A save REFUSED until the repository change is confirmed. Checked before
  // the generic throw so the form gets the decision to put to the admin, not
  // a sentence in a red box that nothing can be done about.
  if (res.status === 409 && data.repositoryChange) {
    const { openChangeRequests, from, to } = data.repositoryChange;
    throw new RepositoryChangeNeedsConfirmation(openChangeRequests ?? 0, from, to);
  }
  throw new Error(data.error || `Request failed (${res.status})`);
}

/**
 * The header the sync endpoint stamps on every response it writes, so the
 * client can tell its 503 ("a branch could not be pulled") from a reverse
 * proxy's 503 ("the backend is down"). Mirrors `SYNC_RESPONSE_HEADER` in the
 * backend's `kb-sync.routes.ts`.
 */
const SYNC_RESPONSE_HEADER = 'x-hexis-sync';
const SYNC_RESPONSE_MARKER = 'result';

/** What "Update now" came back with. A 409 or 503 still carries per-branch results. */
export interface SyncNowResult {
  /** True for 200 — every branch current. */
  ok: boolean;
  status?: 'synced' | 'partial';
  results: SyncBranchOutcome[];
  /** Set when the server answered with an error body instead of results. */
  error?: string;
}

/**
 * Run a sync of every cloned branch with the admin's own session — the same
 * thing a hook does, from the page where the hook is being wired up, so an
 * admin can prove the deployment reaches the repository before trusting the
 * hook to.
 */
export async function syncNow(): Promise<SyncNowResult> {
  // The endpoint answers 503 when a branch could not be pulled — an ordinary
  // result here, not the backend being down. It marks every response it
  // writes with `X-Hexis-Sync: result`, which a reverse proxy answering for a
  // dead backend never sets, so only a 503 carrying that marker is exempted
  // from the maintenance-overlay signal. A proxy 503, a 502/504 or a network
  // failure still signals, as for every other call.
  const res = await authFetch(
    '/api/sync',
    { method: 'POST' },
    { isApplicationResponse: (r) => r.headers.get(SYNC_RESPONSE_HEADER) === SYNC_RESPONSE_MARKER },
  );
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`Couldn’t get the latest changes (${res.status})`);
  }
  const data = body as { status?: 'synced' | 'partial'; results?: SyncBranchOutcome[]; error?: string };
  if (!Array.isArray(data.results)) {
    return { ok: false, results: [], error: data.error || `Couldn’t get the latest changes (${res.status})` };
  }
  return { ok: res.status === 200, status: data.status, results: data.results };
}

export async function fetchSetupStatus(): Promise<SetupStatus> {
  const res = await authFetch('/api/setup/status');
  if (!res.ok) await readError(res);
  return (await res.json()) as SetupStatus;
}

/**
 * Store the settings. `confirmRepositoryChange` carries the admin's decision
 * about a change of the knowledge-base repository — without it the server
 * refuses such a save (409), which arrives as
 * {@link RepositoryChangeNeedsConfirmation} rather than as an error.
 * A `null` value removes a setting the server allows to be removed (the
 * single sign-on provider's address, application ID and secret).
 */
export async function saveSettings(
  settings: Record<string, string | null>,
  confirmRepositoryChange?: RepositoryChangeChoice,
  /**
   * How many open change requests the question showed when it was answered.
   * The server asks again when the count has changed since, so a request
   * opened while the question stood is not decided unasked.
   */
  seenOpenChangeRequests?: number,
): Promise<SaveResult> {
  const res = await authFetch('/api/setup/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      confirmRepositoryChange ? { settings, confirmRepositoryChange, seenOpenChangeRequests } : { settings },
    ),
  });
  if (!res.ok) await readError(res);
  return (await res.json()) as SaveResult;
}

export interface ConnectionTest {
  /** True only for a connection the host accepts for reading AND writing. */
  ok: boolean;
  /**
   * Which of the three answers this is: read and write; reads but may not
   * push (`error` names the permission to grant); or turned down before it
   * could read — bad credentials, no repository, unreachable host.
   */
  outcome?: 'connected' | 'read-only' | 'rejected';
  /** The field a failure is about, when the server says. */
  field?: string;
  /** The remote answered but has no branches yet — a supported starting point. */
  empty?: boolean;
  branches?: string[];
  /**
   * What the remote calls its own trunk, when it says. The screen pre-fills
   * the version fields from it — the names have to match the repository
   * exactly, and being one character off is a failure nobody can see.
   */
  defaultBranch?: string | null;
  /**
   * The repository's top-level folder names on that branch — empty for an
   * empty repository, null (or absent, from an older server) when they could
   * not be listed. The screen checks the three root folder fields against it.
   */
  rootFolders?: string[] | null;
  error?: string;
}

/**
 * Try the credentials against the real remote before saving anything. Values
 * are sent as typed so an admin tests what is on screen, not what is stored;
 * omitted fields fall back to what is already in effect.
 *
 * A 400 is an ANSWER, not a failure to ask: the server looked at these values
 * and refused them ("enter the access token for that repository", "the URL
 * must start with https://"). It comes back as the rejection it is, so no
 * caller can mistake it for "could not check" and carry on past it. Any other
 * failure throws — a 401/403 is about the session, not the repository, and
 * must not be shown as the host refusing these values.
 */
export async function testConnection(fields: Record<string, string>): Promise<ConnectionTest> {
  const res = await authFetch('/api/setup/test-connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  if (res.status === 400) {
    let data: { error?: string; field?: string } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      // No body worth reading — the status alone still says "refused".
    }
    return {
      ok: false,
      outcome: 'rejected',
      field: data.field,
      error: data.error || `The connection check was refused (${res.status}).`,
    };
  }
  if (!res.ok) await readError(res);
  return (await res.json()) as ConnectionTest;
}

export interface OidcTest {
  /** True for credentials the provider accepted, or an issuer checked on its own. */
  ok: boolean;
  /**
   * `verified`: the provider accepted the application ID and secret.
   * `issuer-verified`: the address is a sign-in provider; no credentials to try yet.
   * `unverified`: the provider is fine, but its answer said nothing definite
   * about the credentials — saving is allowed and shows as Unverified.
   * `rejected`: the address or the credentials were turned down (`field` says which).
   */
  outcome?: 'verified' | 'issuer-verified' | 'unverified' | 'rejected';
  field?: string;
  error?: string;
  /** The configuration in effect, after this test. */
  oidcVerification?: OidcVerification;
}

/**
 * Try the single sign-on values against the provider before saving them. As
 * with {@link testConnection}, a 400 is the server refusing these values and
 * comes back as a rejection; any other failure throws.
 */
export async function testOidc(fields: Record<string, string>): Promise<OidcTest> {
  const res = await authFetch('/api/setup/test-oidc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  if (res.status === 400) {
    let data: { error?: string; field?: string } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      // The status alone still says "refused".
    }
    return {
      ok: false,
      outcome: 'rejected',
      field: data.field,
      error: data.error || `The sign-in check was refused (${res.status}).`,
    };
  }
  if (!res.ok) await readError(res);
  return (await res.json()) as OidcTest;
}

/** Where a deployment's connection to GitHub through a GitHub App stands. */
export interface GitHubAppStatus {
  /** Who supplied the app. Null: there is none yet, and this deployment can register its own. */
  registeredBy: 'environment' | 'setup' | null;
  app: { slug: string; url: string } | null;
  /** The installation, and the account it is on, once the app is installed. */
  installation: { id: string; account: string } | null;
  /** `owner/name`, once one is chosen. */
  repository: string | null;
}

/** A repository the installation reaches. */
export interface GitHubRepository {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  writable: boolean;
}

export async function fetchGitHubApp(): Promise<GitHubAppStatus> {
  const res = await authFetch('/api/setup/github-app');
  if (!res.ok) await readError(res);
  return (await res.json()) as GitHubAppStatus;
}

/** The manifest of this deployment's own app, and the address on GitHub the browser posts it to. */
export async function startGitHubAppRegistration(
  organization: string,
): Promise<{ action: string; manifest: Record<string, unknown> }> {
  const res = await authFetch('/api/setup/github-app/manifest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(organization ? { organization } : {}),
  });
  if (!res.ok) await readError(res);
  return (await res.json()) as { action: string; manifest: Record<string, unknown> };
}

export async function fetchGitHubRepositories(): Promise<{ repositories: GitHubRepository[]; more: boolean }> {
  const res = await authFetch('/api/setup/github-app/repositories');
  if (!res.ok) await readError(res);
  return (await res.json()) as { repositories: GitHubRepository[]; more: boolean };
}

/**
 * Where on GitHub the app is installed, for the browser to be sent to. Asked
 * for, never linked to: asking is what starts the round trip, and a link
 * would let anyone start one in an admin's browser.
 */
export async function startGitHubAppInstallation(): Promise<string> {
  const res = await authFetch('/api/setup/github-app/install', { method: 'POST' });
  if (!res.ok) await readError(res);
  return ((await res.json()) as { url: string }).url;
}

/**
 * Where to sign in on GitHub so the deployment can read again which
 * repositories may be connected. Nothing is installed: GitHub sends the
 * browser straight back. It is how a repository added to the installation
 * on GitHub gets into the list, since GitHub sends nobody back from the
 * page it is added on.
 */
export async function startGitHubAppRefresh(): Promise<string> {
  const res = await authFetch('/api/setup/github-app/refresh', { method: 'POST' });
  if (!res.ok) await readError(res);
  return ((await res.json()) as { url: string }).url;
}
