import { authFetch } from '../../../lib/api';

/**
 * Spaces: the browser half of the backend's `modules/spaces`.
 *
 * Every type below mirrors the backend contract (`spaces.service.ts`,
 * `spaces.routes.ts`). Keep them in step.
 *
 * A refusal comes back as `{ error, kind }` with the sentence already written
 * for people. It is thrown as a `SpaceRefusal` whose message is that
 * sentence, so a caller shows `err.message` as it is.
 *
 * This file reaches no other module: the whole app reads `branchLabel` from
 * this module's index, and the index must not pull the app in behind it.
 */

/** The server refused: `message` is its sentence, `kind` its reason as a word (`space-name-taken`, ...). */
export class SpaceRefusal extends Error {
  readonly status: number;
  readonly kind: string | null;
  constructor(status: number, message: string, kind: string | null) {
    super(message);
    this.name = 'SpaceRefusal';
    this.status = status;
    this.kind = kind;
  }
}

async function refusalOf(res: Response): Promise<SpaceRefusal> {
  let message = `The server answered ${res.status}.`;
  let kind: string | null = null;
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object') {
      const { error, kind: said } = body as { error?: unknown; kind?: unknown };
      if (typeof error === 'string' && error) message = error;
      if (typeof said === 'string') kind = said;
    }
  } catch {
    // No body to read: the status is all there is to say.
  }
  return new SpaceRefusal(res.status, message, kind);
}

async function handleApiResponse<T>(res: Response): Promise<T> {
  if (!res.ok) throw await refusalOf(res);
  return (await res.json()) as T;
}

/** The app a space belongs to. */
export type SpaceApp = 'knowledge' | 'skills';

/** `hexis`: edited in Hexis, the repository is a backup. `both`: edits in the repository come in too. */
export type SpaceSyncDirection = 'hexis' | 'both';

/** The git host change requests are mirrored to. */
export type SpaceCrMirror = 'github' | 'gitlab' | 'azure-devops';

/** What a mirror says about its repository. The token never comes back: only whether one is stored. */
export interface SpaceMirror {
  url: string;
  branch: string;
  hasToken: boolean;
  /**
   * The mirror has no token of its own: it was picked from the connected
   * GitHub organisation and uses that connection. Missing from a server that
   * does not say it yet, which reads as false.
   */
  usesConnection?: boolean;
  syncDirection: SpaceSyncDirection;
  crMirror: SpaceCrMirror | null;
  lastSyncAt: string | null;
  /** The commit the last sync ended on. Missing from a server that does not say it yet. */
  lastSyncCommit?: string | null;
  lastSyncError: string | null;
  /** Why the last sync failed, as the server recorded it. `credentials`: the repository refused the token. */
  lastSyncErrorKind?: 'credentials' | 'conflict' | 'branch-gone' | 'unreachable' | 'other' | null;
}

export interface SpaceSummary {
  id: string;
  app: SpaceApp;
  name: string;
  /** One line on what the space is for. `''` when nobody wrote one. */
  description: string;
  /** Whether the person asking is an owner of the space. */
  owned: boolean;
  kind: string;
  /**
   * Where the content is kept. `first`: a folder of the repository the
   * deployment was set up with. `hexis`: kept by Hexis. `mirror`: a git
   * repository on a host. `database`: no repository, not reachable yet.
   */
  source: 'first' | 'hexis' | 'mirror' | 'database';
  repositoryKey: string | null;
  /** The branch to read the space on. The file routes take it as their branch. Never shown to a person. */
  defaultBranch: string | null;
  /** The folder of that branch that is the space. `''` is everything on it. */
  folder: string;
  mirror: SpaceMirror | null;
}

export interface SpacesList {
  spaces: SpaceSummary[];
  /** Whether this person may make, change and remove spaces. */
  mayManage: boolean;
}

export interface CreateSpaceRequest {
  app: SpaceApp;
  name: string;
  /** Leave out for a space kept by Hexis. */
  mirror?: {
    url: string;
    token?: string;
    branch?: string;
    folder?: string;
    syncDirection?: SpaceSyncDirection;
    crMirror?: SpaceCrMirror | null;
  };
}

/**
 * Where a space's content is kept from now on. `hexis`: stop mirroring, the
 * space keeps its content and Hexis keeps it. `mirror`: connect a space kept
 * by Hexis to a git repository.
 */
export type SpaceSourceChange =
  | { kind: 'hexis' }
  | {
      kind: 'mirror';
      url: string;
      token?: string;
      branch?: string;
      syncDirection?: SpaceSyncDirection;
      crMirror?: SpaceCrMirror | null;
    };

export interface UpdateSpaceRequest {
  name?: string;
  description?: string;
  /** Show the space in the other app. */
  app?: SpaceApp;
  /** Replace the mirror's token. */
  token?: string;
  syncDirection?: SpaceSyncDirection;
  crMirror?: SpaceCrMirror | null;
  source?: SpaceSourceChange;
}

/** A repository of the connected GitHub organisation, for the New space dialog's list. */
export interface ConnectedRepository {
  /** `owner/name`. */
  fullName: string;
  url: string;
  /** How many spaces mirror it already. */
  spaces: number;
}

export interface ConnectedRepositories {
  /** False when no GitHub organisation is connected: the dialog then asks for an address and a token. */
  connected: boolean;
  repositories: ConnectedRepository[];
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * A space as the rest of the app reads it. A server from before the
 * description and the owner flag leaves them out: they read as `''` and
 * `false`, so no surface has to ask whether they are there.
 */
function spaceOf(raw: SpaceSummary): SpaceSummary {
  return {
    ...raw,
    description: typeof raw.description === 'string' ? raw.description : '',
    owned: raw.owned === true,
  };
}

/** The spaces this person may read, in both apps. */
export async function listSpaces(): Promise<SpacesList> {
  const list = await handleApiResponse<SpacesList>(await authFetch('/api/spaces'));
  return { ...list, spaces: (list.spaces ?? []).map(spaceOf) };
}

/**
 * The repositories of the connected GitHub organisation. Never throws: a
 * server without the route, a failed call and an unreadable answer are all
 * "no organisation is connected", and the dialog goes on without the list.
 */
export async function listConnectedRepositories(): Promise<ConnectedRepositories> {
  try {
    const res = await authFetch('/api/spaces/repositories');
    if (!res.ok) return { connected: false, repositories: [] };
    const body = (await res.json()) as Partial<ConnectedRepositories> | null;
    if (!body || body.connected !== true || !Array.isArray(body.repositories)) {
      return { connected: false, repositories: [] };
    }
    const repositories = body.repositories
      .filter((r) => r && typeof r.fullName === 'string' && typeof r.url === 'string')
      .map((r) => ({ fullName: r.fullName, url: r.url, spaces: typeof r.spaces === 'number' ? r.spaces : 0 }));
    return { connected: true, repositories };
  } catch {
    return { connected: false, repositories: [] };
  }
}

export async function createSpace(request: CreateSpaceRequest): Promise<SpaceSummary> {
  const res = await authFetch('/api/spaces', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request) });
  return spaceOf((await handleApiResponse<{ space: SpaceSummary }>(res)).space);
}

export async function updateSpace(id: string, request: UpdateSpaceRequest): Promise<SpaceSummary> {
  const res = await authFetch(`/api/spaces/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(request),
  });
  return spaceOf((await handleApiResponse<{ space: SpaceSummary }>(res)).space);
}

/**
 * Remove a space. One kept by Hexis goes to the bin for 30 days. A mirror is
 * disconnected: its repository stays as it is.
 */
export async function removeSpace(id: string): Promise<void> {
  const res = await authFetch(`/api/spaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
  // A removal answers with no body: only a refusal has one to read.
  if (!res.ok) throw await refusalOf(res);
}

/** Sync a mirror with its repository now. Answers the space as it is after the sync. */
export async function syncSpace(id: string): Promise<SpaceSummary> {
  const res = await authFetch(`/api/spaces/${encodeURIComponent(id)}/sync`, { method: 'POST' });
  return spaceOf((await handleApiResponse<{ space: SpaceSummary }>(res)).space);
}
