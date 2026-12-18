/**
 * Removing a deleted account's address from roles, groups and access rules:
 * the optional half of account deletion ("Also remove them from roles,
 * groups and access rules").
 *
 * Erasure (`AccountErasureService`) cleans the account's own rows. The
 * address also sits in the members of roles and groups and in the access
 * rules that name the person. This service counts those places (for the
 * confirmation dialog) and removes them: the person's rules in one
 * transaction, recorded once without the address, then the roles and groups
 * in one change.
 *
 * Guards: the deployment owner (`ADMIN_EMAIL`) and the Admin role's last
 * direct email member are never removed this way.
 *
 * A group the directory sync wrote is never changed here: its members go
 * away when the identity provider stops sending the person, and until then
 * the group is reported as still naming them.
 */

import type { AuthUser } from '@bevel-software/platform-shared';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { logger } from '../../shared/logging.js';
import { printable } from '../../shared/printable.js';
import { FOLDER_KIND, KIND_NODE_KIND, SPACE_KIND, type IAccessRules, type RuleNode } from '../access-index/index.js';
import { ADMIN_CANONICAL, canonicalEmail, canonicalRoleName } from '../access-model/index.js';
import { nodeAddress } from '../nodes/index.js';
import { GROUP_KIND, ROLE_KIND, type IRolesGroups, type RolesGroupsSnapshot } from '../roles-groups/index.js';
import type { SpaceView } from '../spaces/index.js';
import type { IAccessControl } from './access-control.interface.js';

const log = logger('user-access-removal');

/** A removal this service refuses (guard) or cannot run. */
export class UserAccessRemovalError extends VersionControlDomainError {
  constructor(message: string, status = 422, payload?: Record<string, unknown>) {
    super(message, status, payload);
    this.name = 'UserAccessRemovalError';
  }
}

/** How many places name one address, by kind. */
export interface UserReferenceCounts {
  /** Roles listing the address as a direct member. */
  roles: number;
  /** Groups (manual and synced) listing the address. */
  groups: number;
  /** Rules on folders, spaces and kinds of node that name the address. */
  accessRules: number;
  /** Rules on single files that name the address. */
  fileGrants: number;
  total: number;
  /**
   * Every place that names the address, sorted: `<Space>/<path>` for a file
   * or folder, and the address of a role, group or kind (`Nodes/role/<id>`,
   * `Nodes/group/<id>`, `Nodes/<Kind>`).
   */
  files: string[];
}

/** The confirmation dialog's view: counts plus whether removal may run. */
export interface UserReferenceReport extends UserReferenceCounts {
  removable: boolean;
  /** Why removal is refused, in words the dialog shows; null when removable. */
  blockedReason: string | null;
  /** Of `files`, the ones the removal leaves: the groups the directory sync wrote. */
  unwritable: string[] | null;
}

/** The outcome of a removal. */
export interface UserAccessRemovalResult {
  /** The places the address was removed from. */
  removedFrom: string[];
  /** The places that still name the address afterwards; null when they could not be checked, never read as "none". */
  stillNamedIn: string[] | null;
  /** True when the rules went and the change to roles and groups failed. */
  principalsFailed?: boolean;
}

/** The addresses of the roles and groups that name `email`, and which of them the directory sync owns. */
function principalsNaming(
  snapshot: RolesGroupsSnapshot,
  email: string,
): { roles: string[]; groups: string[]; synced: string[] } {
  const roles = snapshot.roles.filter((r) => r.members.includes(email)).map((r) => nodeAddress(ROLE_KIND, r.id));
  const naming = snapshot.groups.filter((g) => g.members.includes(email));
  return {
    roles,
    groups: naming.map((g) => nodeAddress(GROUP_KIND, g.id)),
    synced: naming.filter((g) => g.synced).map((g) => nodeAddress(GROUP_KIND, g.id)),
  };
}

export class UserAccessRemovalService {
  constructor(
    private readonly rolesGroups: IRolesGroups,
    private readonly rules: Pick<IAccessRules, 'snapshot' | 'erasePerson'>,
    private readonly accessControl: Pick<IAccessControl, 'rulesChanged'>,
    private readonly spaces: () => readonly SpaceView[],
    /** The deployment owner(s) (`ADMIN_EMAIL`): never removed this way. */
    private readonly deploymentOwners: readonly string[] = [],
  ) {}

  private labelOf(node: RuleNode): string {
    if (node.kind === KIND_NODE_KIND) return `Nodes/${node.name}`;
    const spaceId = node.kind === SPACE_KIND ? node.id : node.spaceId;
    const space = this.spaces().find((s) => s.id === spaceId)?.name ?? node.name;
    return node.path ? `${space}/${node.path}` : space;
  }

  /** What names `email`: the rules, and the roles and groups of `snapshot`. */
  private async count(snapshot: RolesGroupsSnapshot, email: string): Promise<UserReferenceCounts> {
    const principals = principalsNaming(snapshot, email);
    const counts: UserReferenceCounts = {
      roles: principals.roles.length,
      groups: principals.groups.length,
      accessRules: 0,
      fileGrants: 0,
      total: 0,
      files: [...principals.roles, ...principals.groups],
    };
    const places = new Set<string>();
    for (const rule of (await this.rules.snapshot()).rules) {
      if (rule.principal.kind !== 'person' || rule.principal.email === null) continue;
      if (canonicalEmail(rule.principal.email) !== email) continue;
      const onFile = rule.node.kind !== KIND_NODE_KIND && rule.node.kind !== SPACE_KIND && rule.node.kind !== FOLDER_KIND;
      if (onFile) counts.fileGrants += 1;
      else counts.accessRules += 1;
      places.add(this.labelOf(rule.node));
    }
    counts.files.push(...places);
    counts.total = counts.roles + counts.groups + counts.accessRules + counts.fileGrants;
    counts.files.sort();
    return counts;
  }

  /** Why `email` may not be removed from roles and access rules, or null when it may. */
  private blockedReason(snapshot: Pick<RolesGroupsSnapshot, 'roles'>, email: string): string | null {
    if (this.deploymentOwners.some((o) => canonicalEmail(o) === email)) {
      return 'The owner stays in roles and access rules.';
    }
    const admin = snapshot.roles.find((r) => canonicalRoleName(r.name) === ADMIN_CANONICAL);
    if (admin && admin.members.includes(email) && admin.members.length <= 1) {
      return 'This is the last Admin; the Admin role must keep at least one direct email member.';
    }
    return null;
  }

  /** Counts and the guards' verdict, for the delete confirmation. */
  async report(rawEmail: string): Promise<UserReferenceReport> {
    const email = canonicalEmail(rawEmail);
    const snapshot = await this.rolesGroups.current();
    const blockedReason = this.blockedReason(snapshot, email);
    const counts = await this.count(snapshot, email);
    // A group the directory wrote is nobody's to change here.
    return { ...counts, removable: blockedReason === null, blockedReason, unwritable: principalsNaming(snapshot, email).synced.sort() };
  }

  /** Throws a 409 when the guards refuse removing `email`. */
  async assertRemovable(rawEmail: string): Promise<void> {
    const reason = this.blockedReason(await this.rolesGroups.current(), canonicalEmail(rawEmail));
    if (reason) throw new UserAccessRemovalError(reason, 409, { kind: 'access-removal-blocked' });
  }

  /** The places that still name `email` right now. */
  async filesNaming(rawEmail: string): Promise<string[]> {
    const email = canonicalEmail(rawEmail);
    return (await this.count(await this.rolesGroups.current(), email)).files;
  }

  /**
   * Remove `email` from every rule, and then from every role and every
   * manual group. `erasedId` names the account in the log. Throws when a
   * guard refuses or the rules could not be changed, with nothing changed.
   * Once the rules are changed it never throws: a change to roles and groups
   * that failed leaves them in `stillNamedIn`.
   */
  async remove(actor: AuthUser, rawEmail: string, erasedId: string): Promise<UserAccessRemovalResult> {
    const email = canonicalEmail(rawEmail);
    await this.assertRemovable(email);
    const before = await this.count(await this.rolesGroups.current(), email);
    const nodeIds = await this.rules.erasePerson(email, { userId: actor.id });
    this.accessControl.rulesChanged(nodeIds);
    let removedFrom = before.files.filter((place) => !place.startsWith('Nodes/role/') && !place.startsWith('Nodes/group/'));
    let principalsFailed = false;
    try {
      removedFrom = [...removedFrom, ...(await this.removeFromRolesAndGroups(actor, email))];
    } catch (err) {
      principalsFailed = true;
      log.warn(`erased account ${printable(erasedId)}: their rules were removed, but removing them from roles and groups failed: ${printable(err instanceof Error ? err.message : String(err))}`);
    }
    let stillNamedIn: string[] | null = null;
    try {
      stillNamedIn = await this.filesNaming(email);
    } catch (err) {
      log.warn(`could not check what still names erased account ${printable(erasedId)}: ${printable(err instanceof Error ? err.message : String(err))}`);
    }
    return { removedFrom, stillNamedIn, ...(principalsFailed ? { principalsFailed } : {}) };
  }

  /**
   * Take `email` out of every role and every manual group, in one change.
   * The guard is asked again inside it, on the roles as they are then.
   * Answers the addresses of the roles and groups that changed.
   */
  private async removeFromRolesAndGroups(actor: AuthUser, email: string): Promise<string[]> {
    const { value } = await this.rolesGroups.edit(actor, (draft) => {
      const reason = this.blockedReason({ roles: draft.roles.map((r) => ({ ...r, id: r.id ?? '' })) }, email);
      if (reason) throw new UserAccessRemovalError(reason, 409, { kind: 'access-removal-blocked' });
      const changed: string[] = [];
      for (const role of draft.roles) {
        if (!role.members.includes(email)) continue;
        role.members = role.members.filter((m) => m !== email);
        if (role.id !== undefined) changed.push(nodeAddress(ROLE_KIND, role.id));
      }
      for (const group of draft.groups) {
        if (group.synced || !group.members.includes(email)) continue;
        group.members = group.members.filter((m) => m !== email);
        if (group.id !== undefined) changed.push(nodeAddress(GROUP_KIND, group.id));
      }
      return changed;
    });
    return value;
  }
}
