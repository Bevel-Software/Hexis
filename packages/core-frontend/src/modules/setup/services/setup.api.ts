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
  section: 'knowledge-base' | 'sign-in' | 'audit' | 'object-storage';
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

export interface SetupStatus {
  /** The deployment has started: its repositories are up, on every server-worker. */
  complete: boolean;
  /** Admins only: why the start failed. Present while that failure stands. */
  kbInit?: KbInitFailure;
  isAdmin: boolean;
  /** Admins only. */
  settings?: SettingStatus[];
  /** Admins only. Absent on a build without the sync module. */
  sync?: SyncStatus;
  /** Admins only. Absent from an older server. */
  oidcVerification?: OidcVerification;
}

export interface SaveResult {
  restartRequired: boolean;
  complete: boolean;
  settings: SettingStatus[];
  oidcVerification?: OidcVerification;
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

async function readError(res: Response): Promise<never> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`Request failed (${res.status})`);
  }
  const data = body as { error?: string; problems?: Record<string, string> };
  if (data.problems) throw new SettingsProblems(data.problems);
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
 * Store the settings. A `null` value removes a setting the server allows to
 * be removed (the single sign-on provider's address, application ID and
 * secret).
 */
export async function saveSettings(settings: Record<string, string | null>): Promise<SaveResult> {
  const res = await authFetch('/api/setup/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings }),
  });
  if (!res.ok) await readError(res);
  return (await res.json()) as SaveResult;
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
 * Try the single sign-on values against the provider before saving them. A
 * 400 is an ANSWER, not a failure to ask: the server looked at these values
 * and refused them, and it comes back as the rejection it is. Any other
 * failure throws.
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
