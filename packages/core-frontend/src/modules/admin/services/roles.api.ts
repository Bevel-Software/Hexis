import { authFetch } from '../../../lib/api';

/**
 * Typed client for the admin App roles surface — MEMBERSHIP editing
 * only (roles are app-defined capabilities; there is no create/rename/delete).
 * Mirrors the backend shape in `roles-admin.service.ts`. Re-declared here
 * (rather than imported from `@bevel-software/platform-shared`) to match the
 * rest of the small admin feature, which keeps its types frontend-local.
 */
export interface RoleRosterEntry {
  canonical: string;
  displayName: string;
  /** Individual members — emails only; group assignments live in `groups`. */
  members: string[];
  /**
   * The {@link members} that are bots: a bot holds no role, so the line grants
   * it nothing. Marked "Bot", never shown as a person. Absent from older servers.
   */
  bots?: string[];
  /**
   * Emails the SERVER CONFIGURATION makes members, whatever the role itself
   * says — the deployment admins (`ADMIN_EMAIL`) on Admin, empty elsewhere.
   * The page renders these first, badged and with no remove control, and
   * refuses to add them as regular members. May overlap `members` (the role
   * can name the deployment admin too); render such an email once.
   *
   * Optional on the wire so a page served against an older backend degrades
   * to today's behaviour instead of crashing on `undefined.map`.
   */
  fixedMembers?: string[];
  /**
   * The server's note for {@link fixedMembers} ("Owner; cannot be removed
   * here"), also the sentence its refusal to add or remove one leads with.
   * The page prints it as sent rather than keeping its own copy. Null or
   * absent when the role has no fixed members.
   */
  fixedMembersNote?: string | null;
  /** Canonical names of groups assigned to this role. */
  groups: string[];
  isAdmin: boolean;
  /**
   * What the role DOES. `null` marks a legacy people-set role (no capability
   * behind it) — those get the "Convert to group" action instead of group
   * assignment being meaningful.
   */
  capability: { description: string; groupAssignable: boolean } | null;
  /** How many access rules name this role. */
  ruleCount: number;
}

/**
 * Error carrying the backend's HTTP status and optional `kind` discriminator so
 * callers can branch on 409 `self-admin-removal` (confirm flow) vs lock
 * contention, surface 422 invariants verbatim, etc.
 */
export class RolesApiError extends Error {
  status: number;
  kind?: string;
  constructor(message: string, status: number, kind?: string) {
    super(message);
    this.name = 'RolesApiError';
    this.status = status;
    this.kind = kind;
  }
}

async function parseRoster(res: Response): Promise<RoleRosterEntry[]> {
  const body = (await res.json().catch(() => ({}))) as {
    roles?: RoleRosterEntry[];
    error?: string;
    kind?: string;
  };
  if (!res.ok) {
    throw new RolesApiError(
      body.error || `Request failed (${res.status})`,
      res.status,
      body.kind,
    );
  }
  return body.roles ?? [];
}

export async function fetchRoles(): Promise<RoleRosterEntry[]> {
  const res = await authFetch('/api/access/roles');
  return parseRoster(res);
}

// NOTE: createRole / renameRole / deleteRole are GONE, matching the backend —
// roles are app-defined capabilities, not user-editable objects (their routes
// now 404). Membership (members + group assignments) is what this client edits;
// legacy people-set roles migrate out via convertRoleToGroup.

/**
 * `ifActive`: refuse (409, kind `deactivated`) when the address's account is
 * switched off at the time of the write — an invite leaves such an account
 * unchanged, its role included.
 */
export async function addMember(
  canonical: string,
  email: string,
  options: { ifActive?: boolean } = {},
): Promise<RoleRosterEntry[]> {
  const res = await authFetch(
    `/api/access/roles/${encodeURIComponent(canonical)}/members`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.ifActive ? { email, ifActive: true } : { email }),
    },
  );
  return parseRoster(res);
}

export async function removeMember(
  canonical: string,
  email: string,
  confirm?: boolean,
): Promise<RoleRosterEntry[]> {
  const qs = confirm ? '?confirm=true' : '';
  const res = await authFetch(
    `/api/access/roles/${encodeURIComponent(canonical)}/members/${encodeURIComponent(email)}${qs}`,
    { method: 'DELETE' },
  );
  return parseRoster(res);
}

/** Assign a GROUP to a role — everyone in the group gets the capability. */
export async function assignGroup(
  canonical: string,
  group: string,
): Promise<RoleRosterEntry[]> {
  const res = await authFetch(
    `/api/access/roles/${encodeURIComponent(canonical)}/groups`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group }),
    },
  );
  return parseRoster(res);
}

export async function unassignGroup(
  canonical: string,
  group: string,
): Promise<RoleRosterEntry[]> {
  const res = await authFetch(
    `/api/access/roles/${encodeURIComponent(canonical)}/groups/${encodeURIComponent(group)}`,
    { method: 'DELETE' },
  );
  return parseRoster(res);
}

/**
 * Convert a legacy people-set role into a manual group. Grants keep working —
 * the name is unchanged; it is a group from then on.
 */
export async function convertRoleToGroup(canonical: string): Promise<RoleRosterEntry[]> {
  const res = await authFetch(
    `/api/access/roles/${encodeURIComponent(canonical)}/convert-to-group`,
    { method: 'POST' },
  );
  return parseRoster(res);
}
