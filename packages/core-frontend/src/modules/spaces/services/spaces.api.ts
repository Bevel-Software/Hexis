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
  syncDirection: SpaceSyncDirection;
  crMirror: SpaceCrMirror | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
}

export interface SpaceSummary {
  id: string;
  app: SpaceApp;
  name: string;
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

export interface UpdateSpaceRequest {
  name?: string;
  /** Replace the mirror's token. */
  token?: string;
  syncDirection?: SpaceSyncDirection;
  crMirror?: SpaceCrMirror | null;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** The spaces this person may read, in both apps. */
export async function listSpaces(): Promise<SpacesList> {
  return handleApiResponse<SpacesList>(await authFetch('/api/spaces'));
}

export async function createSpace(request: CreateSpaceRequest): Promise<SpaceSummary> {
  const res = await authFetch('/api/spaces', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request) });
  return (await handleApiResponse<{ space: SpaceSummary }>(res)).space;
}

export async function updateSpace(id: string, request: UpdateSpaceRequest): Promise<SpaceSummary> {
  const res = await authFetch(`/api/spaces/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(request),
  });
  return (await handleApiResponse<{ space: SpaceSummary }>(res)).space;
}

/** Remove a space. Its files stay where they are. */
export async function removeSpace(id: string): Promise<void> {
  const res = await authFetch(`/api/spaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
  // A removal answers with no body: only a refusal has one to read.
  if (!res.ok) throw await refusalOf(res);
}

/** Sync a mirror with its repository now. Answers the space as it is after the sync. */
export async function syncSpace(id: string): Promise<SpaceSummary> {
  const res = await authFetch(`/api/spaces/${encodeURIComponent(id)}/sync`, { method: 'POST' });
  return (await handleApiResponse<{ space: SpaceSummary }>(res)).space;
}
