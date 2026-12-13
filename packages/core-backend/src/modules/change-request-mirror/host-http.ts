import { redactSecret } from '../../shared/redact-secret.js';
import { assertSafeFetchUrl } from '../../shared/ssrf.js';

/**
 * Why a call to a git host failed. `credentials`: the host refused the token.
 * `not-found`: the repository or the pull request is not there, or the token
 * may not see it. `refused`: the host understood and said no. `unreachable`:
 * no answer came.
 */
export type HostFailureKind = 'unreachable' | 'credentials' | 'not-found' | 'refused' | 'unexpected';

/** A call to a git host that did not give what was asked. The message never carries a credential. */
export class PullRequestHostError extends Error {
  constructor(
    readonly kind: HostFailureKind,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'PullRequestHostError';
  }
}

/** What a host answered: any status, with its body read as JSON when it is JSON. */
export interface HostAnswer {
  readonly status: number;
  readonly ok: boolean;
  readonly body: unknown;
}

export interface HostHttpOptions {
  fetch: typeof fetch;
  /** The host as a person calls it, for messages: "GitHub". */
  hostName: string;
  /** Scrubbed from every message. */
  token: string;
  /** Sent with every request: the credential and what the host wants beside it. */
  headers: Record<string, string>;
  /** Statuses that mean "sign in" on this host, beside 401 and 403. */
  signInStatuses?: readonly number[];
  /** How long one request may take. */
  timeoutMs?: number;
}

/** Generous for an API that answers in a fraction of a second, short for an exchange that waits on it. */
const REQUEST_TIMEOUT_MS = 10_000;
/** A host's own words are quoted up to here. */
const SAID_MAX = 300;

/**
 * The one way this module calls a git host. It refuses an address inside a
 * private network or not on https, follows no redirect (the token would go
 * where the redirect points), bounds the wait, and scrubs the token from
 * whatever it reports.
 */
export class HostHttp {
  constructor(private readonly opts: HostHttpOptions) {}

  /** Send one request. Any answer of the host is returned; only no answer throws. */
  async send(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: unknown): Promise<HostAnswer> {
    try {
      assertSafeFetchUrl(url, { requireHttps: true, label: 'The repository address' });
    } catch (err) {
      throw new PullRequestHostError('refused', `${err instanceof Error ? err.message : 'The repository address is not allowed'}.`);
    }
    let res: Response;
    try {
      res = await this.opts.fetch(url, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
        headers: {
          ...this.opts.headers,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (err) {
      throw new PullRequestHostError(
        'unreachable',
        `${this.opts.hostName} could not be reached: ${this.scrub(err instanceof Error ? err.message : String(err))}`,
      );
    }
    const text = await res.text().catch(() => '');
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: a sign-in page, a proxy's error. The status says enough.
    }
    // A sign-in page can come with a 2xx status, and is no answer to what was asked.
    return { status: res.status, ok: res.ok && !(this.opts.signInStatuses ?? []).includes(res.status), body: parsed };
  }

  /** The failure an answer stands for. `said` is the host's own sentence, when it gave one. */
  failure(answer: HostAnswer, said: string | null): PullRequestHostError {
    const { status } = answer;
    const detail = said ? `: ${this.scrub(said).slice(0, SAID_MAX)}` : '';
    const signIn = status === 401 || status === 403 || (this.opts.signInStatuses ?? []).includes(status);
    if (signIn) {
      return new PullRequestHostError(
        'credentials',
        `${this.opts.hostName} refused the repository's access token (${status})${detail}. It may have expired, or it may not be allowed to manage pull requests.`,
        status,
      );
    }
    if (status === 404) {
      return new PullRequestHostError(
        'not-found',
        `${this.opts.hostName} answered 404${detail}. The repository or the pull request is not there, or the token may not see it.`,
        status,
      );
    }
    if (status >= 300 && status < 400) {
      return new PullRequestHostError(
        'unexpected',
        `${this.opts.hostName} answered with a redirect (${status}), which is not followed. Check the repository's address.`,
        status,
      );
    }
    const kind: HostFailureKind = status >= 400 && status < 500 ? 'refused' : 'unexpected';
    return new PullRequestHostError(kind, `${this.opts.hostName} answered ${status}${detail}`, status);
  }

  private scrub(text: string): string {
    return redactSecret(text, [this.opts.token]);
  }
}

/** `value` as a record, or an empty one: a host's body is read field by field, never trusted whole. */
export function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A repository address as a URL, or the failure for one that is not. */
export function repositoryUrlOf(url: string, hostName: string): URL {
  try {
    return new URL(url.trim());
  } catch {
    throw new PullRequestHostError('refused', `The repository's address is not a ${hostName} repository address.`);
  }
}
