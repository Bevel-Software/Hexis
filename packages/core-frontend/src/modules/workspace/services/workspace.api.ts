import type { WorkspaceInfo, FileTreeEntry } from '@bevel-software/platform-shared';
import { authFetch } from '../../../lib/api';
import { spacePathOf } from '../../spaces';
import { canonicalizeWorkspaceId } from '../../version-control';
import { ToolCallError, callToolAsMe } from './tool-call';
import { UploadRefusedError, uploadInParts } from './upload-client';

/**
 * Thrown by the workspace HTTP surface so callers can discriminate between
 * 404 (file missing on the current branch — recoverable, render a not-found
 * state), 401/403 (auth lapsed — bounce to login), and 5xx/network failures
 * (transient — surface a "couldn't load" banner the user can retry). The
 * previous `new Error('HTTP 404')` collapsed all of these into the same
 * untyped string and forced FileRoute to assume "any error means missing."
 */
export class WorkspaceApiError extends Error {
  readonly status: number;
  /**
   * The refusal's `kind`, when the server named one: `access-file-not-edited`
   * (an `access.md` is written by Hexis and never by a person),
   * `ruled-move-in-draft` (content with access rules of its own is not moved
   * or renamed in a draft). The message is the server's own sentence.
   */
  readonly kind?: string;
  /** Set by `readFile` on a file that is there, and whose text is not had. */
  readonly notShown?: NotShown;
  constructor(status: number, message?: string, kind?: string, notShown?: NotShown) {
    super(message ?? `HTTP ${status}`);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.kind = kind;
    this.notShown = notShown;
  }
}

/** Why no text is had of a file the object storage keeps, and which state of the file that is about. */
export interface NotShown {
  reason: 'not-text' | 'too-large';
  /** Another one for other bytes at the path. */
  state: string;
}

/** The most text of a file in the object storage the page shows. 25 MB takes it seconds to lay out. */
const STORED_TEXT_MAX_BYTES = 25 * 1024 * 1024;
/**
 * The largest file in the object storage a viewer is given: each holds the
 * whole file in the tab. A viewer may stop earlier, and says so itself (a
 * workbook at 25 MB).
 */
const STORED_FILE_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Get-or-create the workspace for a branch. Workspaces are per-branch
 * (PLAN §3) — every user editing the same branch shares the same
 * backend workspace. Pass no argument to land on the platform default
 * (target-company-state); pass a specific branch name to retarget.
 *
 * The returned `workspace.id` is `encodeURIComponent(branch)` and can be
 * derived client-side without a round-trip — that's what every other
 * `/workspace/:id/...` route expects. Callers who already know the
 * branch can compute the id themselves, but going through this endpoint
 * forces the backend to bootstrap (clone) the workspace if it's the
 * first access, so it's the safer choice on initial load and on branch
 * switches.
 *
 * The answer carries the branch's whole file tree, which takes seconds on a
 * large knowledge base: a caller that goes on to one file uses
 * {@link openBranch}.
 */
export async function getOrCreateWorkspace(
  branch?: string,
): Promise<{ workspace: WorkspaceInfo; fileTree: FileTreeEntry }> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const res = await authFetch(`/api/workspace${qs}`);
  if (!res.ok) throw new WorkspaceApiError(res.status);
  return res.json();
}

/**
 * {@link getOrCreateWorkspace} without the file tree, for a caller that reads
 * or writes files it already has the paths of.
 */
export async function openBranch(branch: string): Promise<{ workspace: WorkspaceInfo }> {
  const res = await authFetch(`/api/workspace?branch=${encodeURIComponent(branch)}&tree=0`);
  if (!res.ok) throw new WorkspaceApiError(res.status);
  return res.json();
}

export async function listFiles(workspaceId: string): Promise<FileTreeEntry> {
  const res = await authFetch(`/api/workspace/${workspaceId}/files`);
  if (!res.ok) throw new WorkspaceApiError(res.status);
  return res.json();
}

/**
 * The URL that serves a workspace file's bytes, `GET /api/workspace/:id/file/raw`.
 *
 * One builder for every consumer (the document renderers' fetches, the file
 * tree's Download, and the `<img>` tags the markdown pipeline emits), so the
 * route's shape lives in one place. `workspaceId` is already the URL-encoded
 * branch (see `getOrCreateWorkspace`) and is used verbatim; the path is
 * encoded as one query value, so `#`, `?`, `%` and spaces in a file name
 * round-trip.
 *
 * - `download` asks for `Content-Disposition: attachment`, which the backend
 *   gates on the per-path `download:` verb.
 * - `version` is a cache key appended as `&v=`; `0` or undefined adds nothing,
 *   so the URL stays stable (and browser-cacheable) until the file is known to
 *   have changed. See `useImageRevision`.
 * - `ref` asks for the file AS IT WAS at that save (a commit sha) instead of
 *   the working tree, and `side: 'before'` for the version just before it —
 *   what Version history's preview pane and its "Download this version" read,
 *   and the only thing the save that deleted a file can show. The backend
 *   refuses a save outside the viewed branch's history and never falls back to
 *   today's bytes, so a `ref` that goes wrong is an error, not a stale answer.
 */
export function rawFileUrl(
  workspaceId: string,
  relativePath: string,
  options: {
    download?: boolean;
    version?: number;
    ref?: string | null;
    side?: 'after' | 'before';
  } = {},
): string {
  let url = `/api/workspace/${workspaceId}/file/raw?path=${encodeURIComponent(relativePath)}`;
  if (options.download) url += '&download=1';
  if (options.version) url += `&v=${options.version}`;
  // Absence, not falsiness: `ref: ''` is a BUG at the call site, and omitting
  // it would quietly answer with today's working-tree bytes under a caller
  // that asked for a past version. Sent as it is, the backend's own 400 says
  // so.
  if (options.ref != null) {
    url += `&ref=${encodeURIComponent(options.ref)}`;
    // `side` only means anything next to a ref — the backend refuses it on its
    // own — so it is appended only here, and only when it is not the default.
    if (options.side === 'before') url += '&side=before';
  }
  return url;
}

/**
 * The text of a file. One the object storage keeps is read from its signed
 * link, never through Hexis. When it is not text, or too large to show, it is
 * refused with `notShown` and none of it is fetched.
 */
export async function readFile(workspaceId: string, relativePath: string): Promise<string> {
  // `_` cache-bust query parameter. The backend already sends
  // `Cache-Control: no-store` on this route, but intermediate CDNs /
  // service workers can ignore that header. A unique URL per request
  // guarantees we hit the origin every time — important for the live
  // refresh path where a teammate's save fires file-changed and we
  // refetch milliseconds later (a stale response defeats the whole
  // point of the SSE update).
  const bust = `_=${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await authFetch(`/api/workspace/${workspaceId}/file?path=${encodeURIComponent(relativePath)}&${bust}`);
  if (!res.ok) throw new WorkspaceApiError(res.status);
  const data = (await res.json()) as
    | { content: string }
    | { content: null; stored: { url: string; bytes: number; state: string; text: boolean } };
  if (data.content !== null) return data.content;
  const { url, bytes, state, text } = data.stored;
  if (bytes > (text ? STORED_TEXT_MAX_BYTES : STORED_FILE_MAX_BYTES)) {
    throw new WorkspaceApiError(413, 'This file is too large to show here. Download it to open it.', undefined, { reason: 'too-large', state });
  }
  if (!text) throw new WorkspaceApiError(415, "This file isn't text. Download it to open it.", undefined, { reason: 'not-text', state });
  // The link is the whole credential: the session is not sent to the storage.
  const file = await fetch(url, { credentials: 'omit' });
  // Never the storage's own status: a 403 or 404 here says nothing of the caller's access, nor that the file was deleted.
  if (!file.ok) throw new WorkspaceApiError(502, `The object storage did not give the file (HTTP ${file.status}).`);
  return file.text();
}

/**
 * An `allowed-tools` entry in a saved SKILL.md that looks like a platform tool
 * but names none the saver can see. Advisory: the save already happened.
 */
export interface SkillToolWarning {
  entry: string;
  message: string;
  /** The closest tool name, in the entry's own spelling, when one is near. */
  suggestion?: string;
}

export interface WriteFileResult {
  /** Present only for a skill file whose `allowed-tools` names unknown platform tools. */
  warnings?: SkillToolWarning[];
}

export async function writeFile(
  workspaceId: string,
  relativePath: string,
  content: string,
  options?: { ifAbsent?: boolean; ifMatch?: string },
): Promise<WriteFileResult> {
  const res = await authFetch(`/api/workspace/${workspaceId}/file?path=${encodeURIComponent(relativePath)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    // `ifAbsent` asks the backend for an exclusive create — a 409 instead of
    // a silent replace when the target already exists. `ifMatch` is the same
    // 409 for an UPDATE: the bytes the caller last read, so a save composed
    // from a stale snapshot is refused instead of erasing someone else's.
    body: JSON.stringify({
      content,
      ...(options?.ifAbsent ? { ifAbsent: true } : {}),
      ...(options?.ifMatch !== undefined ? { ifMatch: options.ifMatch } : {}),
    }),
  });
  if (!res.ok) throw await toApiError(res);
  // The write succeeded whatever the body says; an unreadable body only
  // means there is nothing to add to it.
  const body = (await res.json().catch(() => null)) as { warnings?: unknown } | null;
  return Array.isArray(body?.warnings) ? { warnings: body.warnings as SkillToolWarning[] } : {};
}

/**
 * Turn a non-OK response into a `WorkspaceApiError` that carries the
 * backend's `{ error }` body as its message. Without this the file-mutation
 * routes threw a bare `Error('HTTP 403')`, so the file-explorer's
 * "Couldn't add X" banner showed an opaque status code instead of the real
 * reason (e.g. "You don't have permission to write to …"). Shared by every
 * mutating route so the whole workspace API surfaces the backend message
 * uniformly.
 */
async function toApiError(res: Response): Promise<WorkspaceApiError> {
  let msg = `HTTP ${res.status}`;
  let kind: string | undefined;
  try {
    const body = await res.json();
    if (body?.error) msg = body.error;
    if (typeof body?.kind === 'string') kind = body.kind;
  } catch {
    // body wasn't JSON — fall through with the HTTP status message
  }
  return new WorkspaceApiError(res.status, msg, kind);
}

export async function createDirectory(
  workspaceId: string,
  relativePath: string,
  options?: { defer?: boolean },
): Promise<void> {
  const res = await authFetch(`/api/workspace/${workspaceId}/directory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: relativePath, defer: options?.defer }),
  });
  if (!res.ok) throw await toApiError(res);
}

/**
 * Upload `file` to `relativePath` on the workspace's branch, over what is
 * there, in the three steps every client takes (`uploadInParts`): its parts
 * go to the object storage itself, or to Hexis, and never through one
 * request. A refusal is thrown as a `WorkspaceApiError` carrying the
 * server's own sentence.
 */
export async function uploadFile(
  workspaceId: string,
  relativePath: string,
  file: File,
  options?: { onProgress?: (sent: number, total: number) => void },
): Promise<void> {
  // The id is the branch, URI-encoded.
  const branch = canonicalizeWorkspaceId(workspaceId);
  try {
    await uploadInParts(
      {
        branch,
        // The tools name a file by its space, as people do; a path in no space is the repository's own.
        path: spacePathOf(branch, relativePath) ?? relativePath,
        mode: 'overwrite',
        // A `.zip` stays a file, as the app has always kept one: Unzip here lands its entries.
        unzip: false,
        file,
        onProgress: options?.onProgress,
      },
      callToolAsMe,
      authFetch,
    );
  } catch (err) {
    // A tool's refusal is the caller's to fix (400); an answer the server itself refused keeps its status.
    if (err instanceof UploadRefusedError) throw new WorkspaceApiError(400, err.message, err.code);
    if (err instanceof ToolCallError) throw new WorkspaceApiError(err.status ?? 400, err.message);
    throw err;
  }
}

/**
 * End-of-batch checkpoint for folder-upload bursts. Pushes all locally
 * accumulated commits to origin in one round-trip and triggers a single
 * `fs-tree-changed` event server-side. Pair with N uploads (and any `createDirectory(..., { defer: true })`)
 * calls. The HTTP response carries the same `PushNeedsAgentResolutionError`
 * payload as a failed single-file save when the push hits a
 * non-fast-forward / conflict path, so callers can surface the
 * agent-handoff prompt the same way.
 */
export async function flushBatch(
  workspaceId: string,
  targetPath?: string,
): Promise<void> {
  const res = await authFetch(`/api/workspace/${workspaceId}/flush`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetPath: targetPath ?? '.' }),
  });
  if (!res.ok) throw await toApiError(res);
}

export async function moveEntry(workspaceId: string, oldPath: string, newPath: string): Promise<void> {
  const res = await authFetch(`/api/workspace/${workspaceId}/file`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPath, newPath }),
  });
  if (!res.ok) throw await toApiError(res);
}

/**
 * `permanently`: a file kept in the object storage also goes from there for
 * good, with every earlier version. Any other file is deleted as always.
 */
export async function deleteFile(workspaceId: string, relativePath: string, options: { permanently?: boolean } = {}): Promise<void> {
  const res = await authFetch(
    `/api/workspace/${workspaceId}/file?path=${encodeURIComponent(relativePath)}${options.permanently ? '&permanently=true' : ''}`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw await toApiError(res);
}

/** Whether the file is kept in the object storage, so it can be deleted permanently. */
export async function isInObjectStorage(workspaceId: string, relativePath: string): Promise<boolean> {
  const res = await authFetch(`/api/workspace/${workspaceId}/file/in-object-storage?path=${encodeURIComponent(relativePath)}`);
  if (!res.ok) throw await toApiError(res);
  return ((await res.json()) as { inObjectStorage?: boolean }).inObjectStorage === true;
}

/** What every download link of a file starts with: where an HTML page's images may load from. */
export async function fetchPageImageSources(): Promise<unknown[]> {
  const res = await authFetch('/api/page-image-sources');
  if (!res.ok) throw await toApiError(res);
  const { sources } = (await res.json()) as { sources?: unknown };
  return Array.isArray(sources) ? sources : [];
}

export interface UnzipResult {
  destination: string;
  extracted: string[];
  skipped: { path: string; reason: string }[];
}

export async function unzipFile(
  workspaceId: string,
  zipPath: string,
  destination?: string,
): Promise<UnzipResult> {
  const res = await authFetch(`/api/workspace/${workspaceId}/unzip`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: zipPath, destination }),
  });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  const res = await authFetch(`/api/workspace/${workspaceId}`, { method: 'DELETE' });
  if (!res.ok) throw await toApiError(res);
}

