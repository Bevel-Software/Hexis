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
   * Where the content is kept. `hexis`: kept by Hexis. `mirror`: a git
   * repository on a host. `database`: no repository (a personal space).
   */
  source: 'hexis' | 'mirror' | 'database';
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

/** A folder at the root of a repository, for the New space dialog's picker. */
export interface RepositoryFolder {
  /** The folder's name. `''` is the whole repository. */
  folder: string;
  /** The name of the space that mirrors this folder already, or null. */
  space: string | null;
}

/** What a repository of the connected organisation holds, read on one branch. */
export interface RepositoryContents {
  defaultBranch: string;
  /** The branch the folders were read on: the one asked for when the repository has it, else its default. */
  branch: string;
  /** The branches a space can mirror. One only for a repository this deployment mirrors already. */
  branches: string[];
  /** The whole repository first (`folder: ''`), then each folder at its root. */
  folders: RepositoryFolder[];
}

/**
 * The branches of a repository of the connected organisation and the folders
 * at its root, on `branch` or else on its default branch. `fullName` is
 * `owner/name`. Never throws: a server without the route, a refusal and an
 * unreadable answer are all null, and the dialog asks for the folder and the
 * branch in text fields as it did before.
 */
export async function readRepositoryContents(fullName: string, branch?: string): Promise<RepositoryContents | null> {
  try {
    const [owner = '', name = ''] = fullName.split('/');
    const query = branch ? `?branch=${encodeURIComponent(branch)}` : '';
    const res = await authFetch(
      `/api/spaces/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${query}`,
    );
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<RepositoryContents> | null;
    if (!body || typeof body.branch !== 'string' || !Array.isArray(body.folders)) return null;
    const folders = body.folders
      .filter((f) => f && typeof f.folder === 'string')
      .map((f) => ({ folder: f.folder, space: typeof f.space === 'string' ? f.space : null }));
    const listed = Array.isArray(body.branches) ? body.branches.filter((b) => typeof b === 'string') : [];
    return {
      defaultBranch: typeof body.defaultBranch === 'string' ? body.defaultBranch : body.branch,
      branch: body.branch,
      // The branch that was read is always one that can be chosen.
      branches: listed.includes(body.branch) ? listed : [body.branch, ...listed],
      // The whole repository is always the first choice, whatever the answer left out.
      folders: folders[0]?.folder === '' ? folders : [{ folder: '', space: null }, ...folders.filter((f) => f.folder !== '')],
    };
  } catch {
    return null;
  }
}

export async function createSpace(request: CreateSpaceRequest): Promise<SpaceSummary> {
  const res = await authFetch('/api/spaces', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request) });
  return spaceOf((await handleApiResponse<{ space: SpaceSummary }>(res)).space);
}

/** The person's own space of an app, made when they have none. Kept in the database, and theirs alone. */
export async function ensurePersonalSpace(app: SpaceApp): Promise<SpaceSummary> {
  const res = await authFetch('/api/spaces/personal', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ app }) });
  return spaceOf((await handleApiResponse<{ space: SpaceSummary }>(res)).space);
}

/** One entry of a folder of a personal space. `path` is inside the space. */
export interface PersonalEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number | null;
  updatedAt: string;
}

/** One earlier version of a file of a personal space. */
export interface PersonalVersion {
  version: number;
  deleted: boolean;
  savedAt: string;
}

const filesUrl = (spaceId: string, route: string, path?: string): string =>
  `/api/spaces/${encodeURIComponent(spaceId)}/${route}${path === undefined ? '' : `?path=${encodeURIComponent(path)}`}`;

/** The files and folders directly in a folder of a personal space. `''` is its top. */
export async function listPersonalFiles(spaceId: string, folder: string): Promise<PersonalEntry[]> {
  return (await handleApiResponse<{ entries: PersonalEntry[] }>(await authFetch(filesUrl(spaceId, 'files', folder)))).entries;
}

export async function readPersonalFile(spaceId: string, path: string): Promise<{ content: string; version: number }> {
  return handleApiResponse(await authFetch(filesUrl(spaceId, 'file', path)));
}

/** Save a file. The text it held before is kept as a version. */
export async function savePersonalFile(spaceId: string, path: string, content: string): Promise<void> {
  const res = await authFetch(filesUrl(spaceId, 'file'), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ path, content }) });
  if (!res.ok) throw await refusalOf(res);
}

export async function makePersonalFolder(spaceId: string, path: string): Promise<void> {
  const res = await authFetch(filesUrl(spaceId, 'folder'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ path }) });
  if (!res.ok) throw await refusalOf(res);
}

/** Move or rename a file or a folder inside the space. */
export async function movePersonalEntry(spaceId: string, from: string, to: string): Promise<void> {
  const res = await authFetch(filesUrl(spaceId, 'move'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ from, to }) });
  if (!res.ok) throw await refusalOf(res);
}

/** Remove a file, or a folder with everything in it. */
export async function removePersonalEntry(spaceId: string, path: string): Promise<void> {
  const res = await authFetch(filesUrl(spaceId, 'file', path), { method: 'DELETE' });
  if (!res.ok) throw await refusalOf(res);
}

/** The earlier versions of a file, newest first. */
export async function listPersonalVersions(spaceId: string, path: string): Promise<PersonalVersion[]> {
  return (await handleApiResponse<{ versions: PersonalVersion[] }>(await authFetch(filesUrl(spaceId, 'versions', path)))).versions;
}

export async function readPersonalVersion(spaceId: string, path: string, version: number): Promise<string> {
  return (await handleApiResponse<{ content: string }>(await authFetch(filesUrl(spaceId, `versions/${version}`, path)))).content;
}

/** One file found by its name: the space it is in and its path there. */
export interface FoundFile {
  spaceId: string;
  space: string;
  app: SpaceApp;
  path: string;
  name: string;
}

/** The files the person may read, in any space of one app, whose name holds `text` (two characters at least). */
export async function findFilesInSpaces(text: string, app: SpaceApp): Promise<FoundFile[]> {
  const url = `/api/spaces/files?q=${encodeURIComponent(text)}&app=${encodeURIComponent(app)}`;
  return (await handleApiResponse<{ files: FoundFile[] }>(await authFetch(url))).files;
}

/** A file removed from a personal space that can still be brought back. */
export interface PersonalRemoved {
  id: string;
  path: string;
  name: string;
  removedAt: string;
}

/** The removed files of a personal space, last removed first. */
export async function listPersonalRemoved(spaceId: string): Promise<PersonalRemoved[]> {
  return (await handleApiResponse<{ removed: PersonalRemoved[] }>(await authFetch(filesUrl(spaceId, 'removed')))).removed;
}

/** Bring a removed file back where it was, with its versions. */
export async function restorePersonalRemoved(spaceId: string, id: string): Promise<void> {
  const res = await authFetch(filesUrl(spaceId, `removed/${encodeURIComponent(id)}/restore`), { method: 'POST' });
  if (!res.ok) throw await refusalOf(res);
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
