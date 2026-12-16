import type { WorkspaceInfo, FileTreeEntry, SkillValidationDiagnostic } from '@bevel-software/platform-shared';
import { authFetch } from '../../../lib/api';

/**
 * The skill-validation diagnostics a 422 refusal carried, read defensively:
 * only entries with the four fields every diagnostic must name are kept, so
 * a malformed body degrades to prose instead of crashing the caller or
 * silently losing the suggested fix.
 */
function readSkillDiagnostics(value: unknown): SkillValidationDiagnostic[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: SkillValidationDiagnostic[] = [];
  for (const entry of value) {
    if (
      typeof entry === 'object'
      && entry !== null
      && 'field' in entry
      && 'code' in entry
      && 'message' in entry
      && 'correction' in entry
      && typeof entry.field === 'string'
      && typeof entry.code === 'string'
      && typeof entry.message === 'string'
      && typeof entry.correction === 'string'
    ) {
      out.push(entry as unknown as SkillValidationDiagnostic);
    }
  }
  return out;
}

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
   * The structured skill errors a refused skill write carried (a 422 whose
   * body has `kind: 'skill-validation'`): field, rule code, safe actual and
   * maximum counts. The message alone summarizes; these name every
   * independently checkable error and its correction.
   */
  readonly skillValidation?: readonly SkillValidationDiagnostic[];
  constructor(
    status: number,
    message?: string,
    skillValidation?: readonly SkillValidationDiagnostic[],
  ) {
    super(message ?? `HTTP ${status}`);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.skillValidation = skillValidation;
  }
}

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
 */
export async function getOrCreateWorkspace(
  branch?: string,
): Promise<{ workspace: WorkspaceInfo; fileTree: FileTreeEntry }> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const res = await authFetch(`/api/workspace${qs}`);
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
  const data = await res.json();
  return data.content;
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
 *
 * A skill-validation refusal (422, `kind: 'skill-validation'`) also carries
 * its structured diagnostics, preserved on the error.
 */
async function toApiError(res: Response): Promise<WorkspaceApiError> {
  let msg = `HTTP ${res.status}`;
  let skillValidation: readonly SkillValidationDiagnostic[] | undefined;
  try {
    const body = await res.json();
    if (body?.error) msg = body.error;
    if (body?.kind === 'skill-validation') skillValidation = readSkillDiagnostics(body.skillValidation);
  } catch {
    // body wasn't JSON — fall through with the HTTP status message
  }
  return new WorkspaceApiError(res.status, msg, skillValidation);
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

export async function uploadFile(
  workspaceId: string,
  relativePath: string,
  file: File,
  options?: { defer?: boolean },
): Promise<void> {
  // `defer=true` opts into the batch path: the server commits but skips
  // the per-file push + fs-tree event. The caller is responsible for
  // following up with `flushBatch` once at the end of the burst.
  const qs = `path=${encodeURIComponent(relativePath)}${options?.defer ? '&defer=true' : ''}`;
  const res = await authFetch(`/api/workspace/${workspaceId}/upload?${qs}`, {
    method: 'POST',
    body: file,
  });
  if (!res.ok) throw await toApiError(res);
}

/**
 * End-of-batch checkpoint for folder-upload bursts. Pushes all locally
 * accumulated commits to origin in one round-trip and triggers a single
 * `fs-tree-changed` event server-side. Pair with N `uploadFile(...,
 * { defer: true })` (and any `createDirectory(..., { defer: true })`)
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

export async function deleteFile(workspaceId: string, relativePath: string): Promise<void> {
  const res = await authFetch(`/api/workspace/${workspaceId}/file?path=${encodeURIComponent(relativePath)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await toApiError(res);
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

/**
 * Ensure the caller's personal knowledge folder
 * (`<knowledge root>/personal/<email part>-<id>/`) exists — what the tree calls
 * before the first item added under "Personal". Idempotent; the server answers
 * once the folder's private `access.md` is COMMITTED, so the item may follow at
 * once. `path` is repo-relative.
 */
export async function ensurePersonalKnowledgeFolder(): Promise<{ path: string; created: boolean }> {
  const res = await authFetch('/api/knowledge/personal', { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? "Couldn't prepare your personal folder.");
  }
  return (await res.json()) as { path: string; created: boolean };
}
