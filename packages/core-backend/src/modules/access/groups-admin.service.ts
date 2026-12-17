/**
 * Admin Groups service: making and changing the deployment's manual groups,
 * the mode probe, and the switch to directory groups.
 *
 * A group is a node in the database (`modules/roles-groups`). Every edit here
 * is one change of that set, checked whole before it is saved, applied at
 * once on every repository and branch, with a version of each changed group
 * kept. The policy the roles/groups split defines:
 *
 *   - MODE GATE: every mutation refuses in directory mode. Groups are
 *     managed in the identity provider then; a second write surface would
 *     fragment org management, which is the thing the mode exists to prevent.
 *   - COLLISION GATE: create and rename refuse a name whose canonical form is
 *     a role's. A group sharing a role's name is reachable only as
 *     `group/<name>` and is far more likely a mistake than an intent. The
 *     directory can still produce collisions, which precedence then resolves:
 *     the bare name is the ROLE, `group/<name>` the group.
 *
 * A rule names a group by its principal, which stands for the group's node.
 * Renaming a group changes the name on that principal, so every rule keeps
 * naming it and nothing else is rewritten.
 */

import type { AuthUser } from '@bevel-software/platform-shared';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import type { IAccessRules } from '../access-index/index.js';
import type { IAccessControl } from './access-control.interface.js';
import { canonicalEmail, canonicalRoleName, groupMemberProblem, groupNameProblem } from '../access-model/index.js';
import {
  activeGroups,
  type DraftGroup,
  type IRolesGroups,
  type RolesGroupsDraft,
  type RolesGroupsSnapshot,
} from '../roles-groups/index.js';

/** A group mutation that cannot proceed. `payload.kind` distinguishes the
 *  mode refusal (`'idp-mode'`) for the UI. */
export class GroupsAdminError extends VersionControlDomainError {
  constructor(message: string, status = 422, payload?: Record<string, unknown>) {
    super(message, status, payload);
    this.name = 'GroupsAdminError';
  }
}

/** `manual`: admins manage groups here. `idp`: the directory sync does, and the page is read-only. */
export type GroupsMode = 'manual' | 'idp';

export interface GroupRosterEntry {
  canonical: string;
  displayName: string;
  members: string[];
  /** The members that are bots (`modules/bots`): listed beside the people, and marked "Bot". */
  bots: string[];
  /** How many access rules name this group. */
  ruleCount: number;
  /**
   * Canonical names of the roles assigned to this group, so the delete
   * confirm can warn that those roles will lose the members they get
   * through it (deleteGroup unassigns them in the same edit).
   */
  assignedToRoles: string[];
}

export interface GroupsRoster {
  mode: GroupsMode;
  groups: GroupRosterEntry[];
}

export class GroupsAdminService {
  constructor(
    private readonly rolesGroups: IRolesGroups,
    private readonly accessControl: IAccessControl,
    /** The access rules, for how many name each group. */
    private readonly rules: Pick<IAccessRules, 'ruleCounts'>,
  ) {}

  /** Whether groups are managed here or by the directory: the recorded deployment setting. */
  async getMode(): Promise<GroupsMode> {
    return modeOf(await this.rolesGroups.current());
  }

  // ---- Read ---------------------------------------------------------------

  /**
   * Mode + roster, from the same roles and groups the resolver reads, so the
   * page can never disagree with resolution. In directory mode the roster is
   * the directory's groups, read-only in the UI.
   */
  async getRoster(): Promise<GroupsRoster> {
    const snapshot = await this.rolesGroups.current();
    const ruleCounts = new Map<string, number>();
    for (const counted of await this.rules.ruleCounts()) {
      if (counted.kind === 'group') ruleCounts.set(canonicalRoleName(counted.name), counted.rules);
    }
    const mode = modeOf(snapshot);
    const groups: GroupRosterEntry[] = [];
    for (const group of activeGroups(snapshot)) {
      const canonical = canonicalRoleName(group.name);
      groups.push({
        canonical,
        displayName: group.name,
        // Directory members render sorted (no author order to honour);
        // manual members keep the order they were added in.
        members: mode === 'idp' ? [...group.members].sort() : [...group.members],
        bots: group.members.filter((e) => this.accessControl.isBot?.(e) ?? false),
        ruleCount: ruleCounts.get(canonical) ?? 0,
        assignedToRoles: snapshot.roles.filter((role) => role.groups.includes(canonical)).map((role) => canonicalRoleName(role.name)),
      });
    }
    return { mode, groups };
  }

  /** Display names of the ACTIVE groups (the directory's in directory mode, the manual ones otherwise). */
  async listActiveGroupNames(): Promise<string[]> {
    return activeGroups(await this.rolesGroups.current()).map((g) => g.name);
  }

  /** Manual group display names: what the warning before a switch to directory groups lists. */
  async listManualGroupNames(): Promise<string[]> {
    return (await this.rolesGroups.current()).groups.filter((g) => !g.synced).map((g) => g.name);
  }

  // ---- Mutations ----------------------------------------------------------

  async createGroup(actor: AuthUser, displayName: string): Promise<GroupsRoster> {
    await this.rolesGroups.edit(actor, (draft) => {
      // Mode gate FIRST: in directory mode every mutation must answer the
      // typed 409 (the UI's cue to point at the identity provider). A
      // name-collision 422 for a name like "Admin" would mislead about what
      // is actually refused.
      assertManualMode(draft);
      assertGroupName(displayName);
      assertRoleNameFree(draft, displayName);
      if (manualGroup(draft, canonicalRoleName(displayName))) {
        throw new GroupsAdminError(`a group named '${displayName.trim()}' already exists`);
      }
      draft.groups.push({ name: displayName.trim(), members: [], synced: false });
    });
    return this.getRoster();
  }

  /**
   * Delete a group AND unassign it from every role, in one edit: a delete
   * that left the assignments would silently shrink each assigned role's
   * membership behind a mere log warning. Grant references in `access.md`
   * are NOT touched: a grant to a group that is gone resolves to nothing by
   * design (and the roster's `referencedBy` fed the confirm dialog's warning).
   */
  async deleteGroup(actor: AuthUser, canonical: string): Promise<GroupsRoster> {
    await this.rolesGroups.edit(actor, (draft) => {
      assertManualMode(draft);
      const group = requireGroup(draft, canonical);
      draft.groups = draft.groups.filter((g) => g !== group);
      for (const role of draft.roles) role.groups = role.groups.filter((g) => g !== canonical);
    });
    return this.getRoster();
  }

  async addMember(actor: AuthUser, canonical: string, email: string): Promise<GroupsRoster> {
    const problem = groupMemberProblem(email);
    if (problem) throw new GroupsAdminError(`${JSON.stringify(email)} ${problem}.`);
    const member = canonicalEmail(email);
    await this.rolesGroups.edit(actor, (draft) => {
      assertManualMode(draft);
      const group = requireGroup(draft, canonical);
      if (!group.members.includes(member)) group.members.push(member);
    });
    return this.getRoster();
  }

  async removeMember(actor: AuthUser, canonical: string, email: string): Promise<GroupsRoster> {
    const member = canonicalEmail(email);
    await this.rolesGroups.edit(actor, (draft) => {
      assertManualMode(draft);
      const group = requireGroup(draft, canonical);
      group.members = group.members.filter((m) => m !== member);
    });
    return this.getRoster();
  }

  /**
   * Rename a group. When the canonical name changes, every grant reference
   * is rewritten in ONE commit first, and the group is renamed after it (see
   * the module note for what a failure between the two leaves).
   */
  async renameGroup(actor: AuthUser, canonical: string, newDisplayName: string): Promise<GroupsRoster> {
    const newCanonical = canonicalRoleName(newDisplayName);
    // Every refusal the rename can meet is checked before a file is touched.
    const check = (set: RolesGroupsDraft | RolesGroupsSnapshot): void => {
      assertManualMode(set);
      requireGroup(set, canonical);
      assertGroupName(newDisplayName);
      if (newCanonical === canonical) return;
      assertRoleNameFree(set, newDisplayName);
      if (manualGroup(set, newCanonical)) throw new GroupsAdminError(`a group named '${newDisplayName.trim()}' already exists`);
    };
    check(await this.rolesGroups.current());
    await this.rolesGroups.edit(actor, (draft) => {
      check(draft);
      requireGroup(draft, canonical).name = newDisplayName.trim();
      if (newCanonical === canonical) return;
      // A role names the groups it is assigned to by canonical name.
      for (const role of draft.roles) {
        if (!role.groups.includes(canonical)) continue;
        role.groups = [...new Set(role.groups.map((g) => (g === canonical ? newCanonical : g)))];
      }
    });
    return this.getRoster();
  }

  /**
   * Switch the deployment to directory groups and remove its manual groups.
   * Called by the directory connect flow AFTER the admin confirmed the
   * warning ("groups you don't recreate in the directory will be lost").
   * One edit. The removed groups keep their versions, so a mistake is undone
   * by restoring them. Answers whether there were manual groups to remove.
   */
  async switchToDirectoryGroups(actor: AuthUser): Promise<boolean> {
    const { value } = await this.rolesGroups.edit(actor, (draft) => {
      const manual = draft.groups.filter((g) => !g.synced);
      draft.groups = draft.groups.filter((g) => g.synced);
      draft.groupsSource = 'directory';
      return manual.length > 0;
    });
    return value;
  }

}

/** The roles and groups a group rule is asked of: a snapshot or a draft. */
export type GroupSet = Pick<RolesGroupsDraft, 'groupsSource'> & {
  readonly roles: readonly { readonly name: string }[];
  readonly groups: readonly { readonly name: string; readonly synced: boolean }[];
};

function modeOf(set: Pick<RolesGroupsSnapshot, 'groupsSource'>): GroupsMode {
  return set.groupsSource === 'directory' ? 'idp' : 'manual';
}

/** Refuse, with the typed 409, a change to groups while the directory owns them. */
export function assertManualMode(set: Pick<RolesGroupsDraft, 'groupsSource'>): void {
  if (set.groupsSource === 'directory') {
    throw new GroupsAdminError('Groups are synced from your identity provider — manage membership there.', 409, {
      kind: 'idp-mode',
    });
  }
}

/** Refuse a name no group may have. */
export function assertGroupName(displayName: string): void {
  const problem = groupNameProblem(displayName);
  if (problem) throw new GroupsAdminError(`group name ${problem}: ${JSON.stringify(displayName)}`);
}

/** The manual group of this canonical name, if there is one. */
export function manualGroup<S extends GroupSet>(set: S, canonical: string): S['groups'][number] | undefined {
  return set.groups.find((g) => !g.synced && canonicalRoleName(g.name) === canonical);
}

function requireGroup(set: RolesGroupsDraft, canonical: string): DraftGroup;
function requireGroup(set: GroupSet, canonical: string): GroupSet['groups'][number];
function requireGroup(set: GroupSet, canonical: string): GroupSet['groups'][number] {
  const group = manualGroup(set, canonical);
  if (!group) throw new GroupsAdminError(`group not found: ${canonical}`, 404);
  return group;
}

/**
 * Refuse a group name that IS a role's. Bare-name precedence (role first)
 * keeps the role safe either way, so this is deliberate FRICTION, not a
 * correctness need: a group named after a role is reachable only as
 * `group/<name>`, which is far more likely a surprise than an intent.
 * Collisions from the directory still happen and precedence resolves them.
 */
export function assertRoleNameFree(set: GroupSet, displayName: string): void {
  const canonical = canonicalRoleName(displayName);
  if (set.roles.some((r) => canonicalRoleName(r.name) === canonical)) {
    throw new GroupsAdminError(
      `'${displayName.trim()}' is a role name — name the group something else (in access rules the bare name '${displayName.trim()}' means the role).`,
      422,
    );
  }
}
