const TOKEN_KEY = 'bevel_token';

/**
 * Window event dispatched when an API call fails at the transport level —
 * the fetch itself rejected (backend/container down, connection refused) or
 * the reverse proxy answered for a dead upstream (502/503/504). The
 * MaintenanceOverlay listens for this, confirms via /api/health, and takes
 * over the screen during a redeploy. Application-level errors (4xx, 500)
 * are NOT signalled — those mean the backend is up and responding. Neither is
 * an aborted request, which says nothing about the backend at all.
 */
export const API_UNREACHABLE_EVENT = 'bevel:api-unreachable';

const PROXY_DOWN_STATUSES = new Set([502, 503, 504]);

/**
 * Window event dispatched when the server refused a change because the
 * deployment is read-only (a 403 whose body carries `workspace_read_only`).
 * The read-only banner listens for it and asks the server what to say, so
 * the app learns of the state from the first refusal instead of asking on a
 * timer.
 */
export const WRITE_REFUSED_EVENT = 'bevel:write-refused';

/**
 * Window event dispatched when a change went through. While the read-only
 * banner is up it asks again on this: switching accounts off is how an admin
 * ends the state, and those requests succeed.
 */
export const WRITE_ACCEPTED_EVENT = 'bevel:write-accepted';

/**
 * The server's `READ_ONLY_CODE`, as `modules/write-access/write-access.ts`
 * in core-backend exports it. The two must stay the same string: this is
 * what the banner recognises a refusal by.
 */
const READ_ONLY_CODE = 'workspace_read_only';
const READING_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function methodOf(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const fromRequest = typeof input === 'object' && 'method' in input ? (input as Request).method : undefined;
  return (init?.method ?? fromRequest ?? 'GET').toUpperCase();
}

/** Tell the banner what a mutating request's answer says about the deployment. Never throws, never delays the caller. */
function signalWriteAccess(input: RequestInfo | URL, init: RequestInit | undefined, response: Response): void {
  if (READING_METHODS.has(methodOf(input, init))) return;
  if (response.ok) {
    window.dispatchEvent(new Event(WRITE_ACCEPTED_EVENT));
    return;
  }
  if (response.status !== 403) return;
  // A copy is read, so the caller still has the body to itself.
  void response
    .clone()
    .json()
    .then((body: { code?: unknown } | null) => {
      if (body?.code === READ_ONLY_CODE) window.dispatchEvent(new Event(WRITE_REFUSED_EVENT));
    })
    .catch(() => undefined);
}

function signalUnreachable(): void {
  window.dispatchEvent(new Event(API_UNREACHABLE_EVENT));
}

/**
 * Whether a rejection is a caller aborting its own request rather than a
 * transport failure.
 *
 * The signal is asked first because it is the only reliable witness:
 * `abort(reason)` rejects the fetch with THAT reason, which can be any value
 * and carries no marking of its own. Only the signal the fetch actually ran on
 * is asked — `init`'s wins where it has one, and a `Request` input's is used
 * only otherwise — so a stale signal on a Request that `init` overrode cannot
 * mask a real transport failure on the live one.
 *
 * The rejection is consulted as a fallback, for an abort whose signal never
 * reached us; there it is matched by `name` rather than `instanceof
 * DOMException`, which does not hold across realms.
 */
function wasAborted(input: RequestInfo | URL, init: RequestInit | undefined, err: unknown): boolean {
  const requestSignal =
    typeof input === 'object' && 'signal' in input ? (input as Request).signal : undefined;
  const signal = init?.signal ?? requestSignal;
  if (signal?.aborted) return true;
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

/** One `GET` in flight, and how many callers are waiting on it. */
interface SharedGet {
  response: Promise<Response>;
  callers: number;
}

const inFlightGets = new Map<string, SharedGet>();

/**
 * The key two concurrent requests share an answer by, or null when this one
 * must go out on its own: only a plain `GET` (a URL, no signal, because one
 * caller's abort must not cancel another's, and nothing in `init` beyond the
 * method and headers) with the same URL and the same headers.
 */
function sharedGetKey(input: RequestInfo | URL, init: RequestInit | undefined, headers: Headers): string | null {
  if (methodOf(input, init) !== 'GET') return null;
  if (typeof input !== 'string' && !(input instanceof URL)) return null;
  if (init && Object.keys(init).some((k) => k !== 'method' && k !== 'headers')) return null;
  const headerList = [...headers.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([String(input), headerList]);
}

/**
 * `fetch`, except that identical concurrent `GET`s share one request. Each
 * sharing caller gets its own clone of the response, so each can read the
 * body; a lone caller gets the response itself. Nothing is kept once the
 * answer arrives: a `GET` sent after it goes out again.
 */
function fetchSharingGets(input: RequestInfo | URL, init: RequestInit | undefined, headers: Headers): Promise<Response> {
  const key = sharedGetKey(input, init, headers);
  if (key === null) return fetch(input, { ...init, headers });
  let shared = inFlightGets.get(key);
  if (!shared) {
    const response = fetch(input, { ...init, headers });
    const entry: SharedGet = { response, callers: 0 };
    shared = entry;
    inFlightGets.set(key, entry);
    // Registered before any caller's await, so the entry is gone before a
    // caller resumes: the caller count is final when it is read below.
    const forget = () => {
      if (inFlightGets.get(key) === entry) inFlightGets.delete(key);
    };
    response.then(forget, forget);
  }
  const joined = shared;
  joined.callers += 1;
  return joined.response.then((r) => (joined.callers > 1 ? r.clone() : r));
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export interface AuthFetchOptions {
  /**
   * Recognise a response that carries one of the proxy-down statuses but is
   * in fact the BACKEND answering — an ordinary result of this endpoint, not
   * the proxy standing in for a dead upstream. `POST /api/sync` says 503 when
   * a branch could not be pulled, and marks every response it writes with a
   * header a proxy never sets; the caller checks for that marker here. A
   * status alone is never enough: a proxy 503 looks identical by status.
   * Network failures always signal, whatever this returns.
   */
  isApplicationResponse?: (response: Response) => boolean;
  /**
   * The session token to send instead of reading the stored one now: a caller
   * that checked whose token it is sends exactly that token, never one another
   * tab put in its place between the check and the request. `null` sends none.
   */
  token?: string | null;
}

/**
 * Fetch wrapper that injects the Authorization header from localStorage.
 * On 401 responses, clears the stored token — but only if it is still the one
 * this request carried: a password change stores a replacement while older
 * requests are in flight, and their 401s must not sign the changer out.
 */
export async function authFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  opts: AuthFetchOptions = {},
): Promise<Response> {
  const token = opts.token !== undefined ? opts.token : getToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetchSharingGets(input, init, headers);
  } catch (err) {
    // An abort is the caller's own doing, not the backend going away: the
    // binary viewers abort in flight on unmount and on every file switch.
    // Signalling here would probe /api/health on ordinary navigation and
    // could raise the maintenance overlay when a probe transiently fails.
    if (!wasAborted(input, init, err)) signalUnreachable();
    throw err;
  }

  if (PROXY_DOWN_STATUSES.has(response.status) && !opts.isApplicationResponse?.(response)) {
    signalUnreachable();
  }

  if (response.status === 401 && getToken() === token) {
    clearToken();
  }

  signalWriteAccess(input, init, response);

  return response;
}
