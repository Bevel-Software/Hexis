import type { Verb } from '@bevel-software/platform-shared';
import { authFetch } from '../../lib/api';
import { handleApiResponse } from '../git';

/** The two levels the Manage access dialog can ask for. Owner covers Can edit. */
export type RequestLevel = 'write' | 'owner';

/** The dialog's own words for a level — the same ones its row menu uses. */
export const LEVEL_WORDS: Record<RequestLevel, string> = {
  write: 'Can edit',
  owner: 'Owner',
};

/** The longest note a request can carry, in characters. Mirrors the server's cap. */
export const REQUEST_NOTE_MAX = 500;

/**
 * What the requester's own dialog shows in place of the control.
 *
 * `not-accepted` means their last request was declined. An approved request
 * reads as `none`: the access is theirs, and there is nothing left to say.
 */
export interface AccessRequestStatus {
  state: 'none' | 'pending' | 'not-accepted';
  level?: RequestLevel;
  id?: string;
}

/**
 * One pending request, as the people who answer it see it: who asks, and for
 * what. Approving it gives that person that level at once. The same row
 * serves a file or folder, a skill and a plugin.
 */
export interface AccessRequestRow {
  id: string;
  requesterName: string;
  requesterEmail: string;
  /** What is asked for. */
  level: Verb;
  createdAt: string;
  /** The requester's note, as plain text, when they wrote one. */
  note?: string;
}

/** Repo- or workspace-relative path plus what it is; both are sent verbatim. */
interface TargetQuery {
  path: string;
  kind: 'folder' | 'file';
}

const query = (t: TargetQuery) => `path=${encodeURIComponent(t.path)}&kind=${t.kind}`;

/** Where the caller's own request on this item stands. */
export async function fetchAccessRequestStatus(
  workspaceId: string,
  target: TargetQuery,
): Promise<AccessRequestStatus> {
  return handleApiResponse(
    await authFetch(`/api/workspace/${workspaceId}/access/request?${query(target)}`),
  );
}

/**
 * Ask for `level` on this item. Idempotent by (person, item): a second send
 * while a request is pending answers with that same request rather than
 * opening a rival, so a double click leaves exactly one.
 */
export async function sendAccessRequest(
  workspaceId: string,
  input: TargetQuery & { level: RequestLevel; note?: string },
): Promise<{ id: string; level: RequestLevel }> {
  return handleApiResponse(
    await authFetch(`/api/workspace/${workspaceId}/access/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

/**
 * The pending requests for an item whose access the caller may change.
 * Everyone else gets `[]` rather than a 403, so the dialog may ask
 * unconditionally — "may I answer these" stays a question only the server
 * answers.
 */
export async function listAccessRequests(
  workspaceId: string,
  target: TargetQuery,
): Promise<AccessRequestRow[]> {
  const data = await handleApiResponse<{ requests: AccessRequestRow[] }>(
    await authFetch(`/api/workspace/${workspaceId}/access/requests?${query(target)}`),
  );
  return data.requests;
}

/** Approve or decline one pending request. Either applies at once. */
export async function answerAccessRequest(
  workspaceId: string,
  requestId: string,
  target: TargetQuery,
  answer: 'approve' | 'decline',
): Promise<void> {
  await handleApiResponse(
    await authFetch(
      `/api/workspace/${workspaceId}/access/requests/${encodeURIComponent(requestId)}/${answer}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
      },
    ),
  );
}
