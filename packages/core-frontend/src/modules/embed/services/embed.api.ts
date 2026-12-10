import { embedApiBase } from '../embed-config';

/**
 * The embed page's HTTP surface.
 *
 * Deliberately NOT `authFetch`: there is no session here, and there must not
 * be one. The embed page is framed by any host, so a cookie that travelled
 * into that frame would let a hostile page read and write as whoever happened
 * to be signed in. Every call below carries the embed token and nothing else,
 * and every route refuses a request without one.
 *
 * Every token route is addressed through {@link embedApiBase}: relative in
 * the app, and the deployment's origin when the embed runs inside a chat
 * host's sandbox — a different origin, which is why the server answers these
 * routes to any origin (they carry no cookie to protect).
 */

/**
 * What `GET /api/embed/load` answers a viewer who is not linked, or may not
 * read the page: the status for the prompt, and nothing about the page.
 */
export interface EmbedGatedView {
  linked: boolean;
  canRead: false;
  canWrite: false;
  /** The account-linking page, with no token: the view adds the one it holds. */
  linkUrl: string;
  /** The app's home, never the page's address. */
  appUrl: string;
  kbDirName: string;
  branch: string;
  content: '';
}

/** What the embed page renders, as `GET /api/embed/load` answers it. */
export type EmbedFileView = EmbedGatedView | EmbedPageView;

/** The page, for a viewer who may read it. */
export interface EmbedPageView {
  nodeName: string;
  repoRelative: string;
  /** Workspace-relative path (`<kbDir>/<repoRelative>`) — what the app's renderers take. */
  workspacePath: string;
  kbDirName: string;
  branch: string;
  /** The file's address in the app, absolute. */
  appUrl: string;
  /** The heading the view should open at, when the agent named one. */
  heading?: string;
  content: string;
  /** False for a file whose renderer fetches its own bytes (an image, a PDF). */
  contentIsText: boolean;
  linked: true;
  canRead: true;
  canWrite: boolean;
  linkUrl: string;
}

export interface EmbedLockResult {
  acquired: boolean;
  holderName?: string;
}

export interface EmbedProposalResult {
  branch: string;
  number?: number;
  url?: string;
}

/**
 * A refusal from an embed route, with its status — so the page can tell an
 * expired token (401, show the expired sentence) from a lock somebody else
 * holds (403/409, say who) from a real failure.
 */
export class EmbedApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'EmbedApiError';
    this.status = status;
  }
}

async function failure(res: Response): Promise<EmbedApiError> {
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: unknown } | null;
    if (typeof body?.error === 'string' && body.error) message = body.error;
  } catch {
    /* not JSON — the status is the whole of what we know */
  }
  return new EmbedApiError(res.status, message);
}

/**
 * The token-only routes are called WITHOUT the browser's cookies. The server
 * refuses a session on them anyway; omitting it here keeps a same-origin
 * session from riding along at all, so the boundary does not rest on the
 * server alone. (The account-link call below is the one that needs it.)
 */
const TOKEN_ONLY: RequestInit = { credentials: 'omit' };

async function post(path: string, body: Record<string, unknown>): Promise<Response> {
  const res = await fetch(`${embedApiBase()}${path}`, {
    ...TOKEN_ONLY,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await failure(res);
  return res;
}

export async function loadEmbed(token: string): Promise<EmbedFileView> {
  const res = await fetch(`${embedApiBase()}/api/embed/load?token=${encodeURIComponent(token)}`, TOKEN_ONLY);
  if (!res.ok) throw await failure(res);
  return (await res.json()) as EmbedFileView;
}

/**
 * The URL that serves a file's bytes under this token — what the app's
 * byte-reading renderers put in an `<img src>` or fetch themselves.
 *
 * `path` is omitted for the embedded file itself and given for one beside it
 * (a picture a markdown page shows): `/<repo-relative>` from the repository
 * root, or a path relative to the embedded file. The server re-checks the
 * viewer's read access on whatever it resolves to.
 */
export function embedRawUrl(
  token: string,
  path?: string,
  options: { version?: number } = {},
): string {
  let url = `${embedApiBase()}/api/embed/raw?token=${encodeURIComponent(token)}`;
  if (path) url += `&path=${encodeURIComponent(path)}`;
  // A cache key, so a replaced picture reaches an open view. Absent or 0 adds
  // nothing, keeping the URL stable and browser-cacheable.
  if (options.version) url += `&v=${options.version}`;
  return url;
}

export async function lockEmbed(token: string): Promise<EmbedLockResult> {
  const res = await post('/api/embed/lock', { token });
  return (await res.json()) as EmbedLockResult;
}

export async function heartbeatEmbed(token: string): Promise<void> {
  await post('/api/embed/heartbeat', { token });
}

export async function cancelEmbed(token: string): Promise<void> {
  await post('/api/embed/cancel', { token });
}

export async function saveEmbed(token: string, content: string): Promise<void> {
  await post('/api/embed/save', { token, content });
}

export async function proposeEmbed(token: string, content: string): Promise<EmbedProposalResult> {
  const res = await post('/api/embed/propose', { token, content });
  return (await res.json()) as EmbedProposalResult;
}

/** Link the token's outside account to the signed-in user (the link page). */
export async function linkEmbedAccount(token: string, bearer: string | null): Promise<void> {
  // Addressed like every other embed route, so a deployment served under a
  // path prefix keeps it; the session cookie rides along because this one
  // call acts AS the signed-in user (see the link page).
  const res = await fetch(`${embedApiBase()}/api/embed/link`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw await failure(res);
}
