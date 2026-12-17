import { gitUsernameForUrl, type RepositoryCrMirror, type RepositorySyncDirection } from '../repositories/index.js';
import { SpaceRefusedError } from './space-names.js';

/**
 * The repository a space is about to mirror, asked about once and in one
 * way: by a new mirror, and by a space kept by Hexis that is connected to a
 * repository later. Both must refuse the same addresses, tokens and
 * settings with the same words.
 */

/** What asking a git host about an address and a token answered: the part of the setup screen's check a space needs. */
export type SpaceConnectionCheck =
  | { outcome: 'connected'; branches: string[]; defaultBranch: string | null; empty: boolean }
  | { outcome: 'read-only'; error: string }
  | { outcome: 'rejected'; error: string };

/** What a person gives to mirror a repository. */
export interface MirrorRequest {
  readonly url: string;
  readonly token?: string;
  readonly syncDirection?: RepositorySyncDirection;
  readonly crMirror?: RepositoryCrMirror | null;
}

export interface MirrorTargetDeps {
  /** What is wrong with `url` as a repository address (https only, no internal host), or null. */
  addressProblem: (url: string) => string | null;
  /** Ask the host whether this address and token can read AND push. */
  checkConnection: (connection: { url: string; token: string; username: string }) => Promise<SpaceConnectionCheck>;
  /** Encrypt a token for the repository's row. Null: the deployment has no encryption key. */
  seal: ((token: string) => string) | null;
  /** A token from the deployment's own connection to the host, or null when it does not reach the repository. */
  connectedToken?: (url: string) => Promise<string | null>;
}

const refuse = (message: string, kind: string, status = 400): never => {
  throw new SpaceRefusedError(message, status, kind);
};

/** The address and the sync settings of a mirror, refused when they cannot be. */
export function mirrorSettingsOf(
  mirror: MirrorRequest,
  deps: Pick<MirrorTargetDeps, 'addressProblem'>,
): { url: string; syncDirection: RepositorySyncDirection; crMirror: RepositoryCrMirror | null } {
  const url = mirror.url.trim();
  const problem = deps.addressProblem(url);
  if (problem) refuse(problem, 'repository-address-invalid');
  const syncDirection = mirror.syncDirection ?? 'hexis';
  const crMirror = mirror.crMirror ?? null;
  refuseCrMirrorWithoutBothWays(syncDirection, crMirror);
  return { url, syncDirection, crMirror };
}

export function refuseCrMirrorWithoutBothWays(syncDirection: RepositorySyncDirection, crMirror: RepositoryCrMirror | null): void {
  if (crMirror && syncDirection !== 'both') {
    refuse('Change requests can be mirrored only when the repository syncs both ways.', 'cr-mirror-needs-both-ways');
  }
}

/** Encrypt a token for a repository's row, or refuse when the deployment cannot keep one. */
export function sealedToken(token: string, deps: Pick<MirrorTargetDeps, 'seal'>): string {
  if (!deps.seal) {
    return refuse(
      'This deployment cannot store an access token yet: its encryption key (SECRETS_ENC_KEY) is not set. Ask whoever runs the deployment to set it.',
      'repository-token-unstorable',
    );
  }
  return deps.seal(token);
}

/**
 * Ask the host about a repository Hexis is about to mirror. A token typed
 * for it is kept with the repository. With none, the deployment's own
 * connection to the host is used when it reaches the repository, and
 * nothing is stored: that credential renews itself. Refused when there is
 * no token, when the host rejects it, or when it may only read.
 */
export async function connectedMirror(
  url: string,
  typedToken: string | undefined,
  deps: MirrorTargetDeps,
): Promise<{ sealed: string | null; check: Extract<SpaceConnectionCheck, { outcome: 'connected' }> }> {
  const typed = typedToken ?? '';
  const connected = typed ? null : ((await deps.connectedToken?.(url)) ?? null);
  const token = typed || connected || '';
  if (!token) refuse('An access token is needed to mirror a repository: Hexis writes to it.', 'repository-token-missing');
  const sealed = typed ? sealedToken(typed, deps) : null;
  const check = await deps.checkConnection({ url, token, username: gitUsernameForUrl(url) });
  if (check.outcome === 'rejected') return refuse(check.error, 'repository-rejected');
  if (check.outcome === 'read-only') {
    return refuse(
      `${check.error} Hexis saves changes into the repository, so a repository it may only read cannot be mirrored.`,
      'repository-read-only',
    );
  }
  return { sealed, check };
}
