/**
 * Admin App roles service: MEMBERSHIP editing of the deployment's roles.
 *
 * Roles are APP-DEFINED capabilities (see `capability-registry.ts`): the
 * product decides which roles exist; users can never create, rename, or
 * delete one. What an admin edits is MEMBERSHIP: adding and removing
 * individual emails and assigning and unassigning groups, on capability
 * roles and on LEGACY people-set roles alike (roles from before the split
 * keep resolving and stay editable; `convertRoleToGroup` is their way out).
 *
 * A role is a node in the database (`modules/roles-groups`). Every edit here
 * is one change of that set: it is checked whole before it is saved (the
 * Admin role must keep at least one direct email member, so no edit can
 * leave the deployment with an admin that depends on a directory), it
 * applies at once on every repository and branch, and a version of each
 * changed role is kept.
 */

import type { AuthUser } from '@bevel-software/platform-shared';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { KIND_NODE_KIND, SPACE_KIND, distinctWords, type IAccessRules, type RuleNode, type RuleTarget } from '../access-index/index.js';
import type { IAccessControl } from './access-control.interface.js';
import {
  ADMIN_CANONICAL,
  EMAIL_REGEX,
  GROUP_REF_PREFIX,
  canonicalRoleName,
  canonicalEmail,
  groupNameProblem,
} from '../access-model/index.js';
import { activeGroups, type DraftRole, type IRolesGroups, type RolesGroupsDraft } from '../roles-groups/index.js';
import { assertAppRoles, capabilityRoleFor, capabilityRoles, isLegacyPeopleSetRole, type AppRole } from './capability-registry.js';

/** A mutation that cannot proceed (invariant violation, not found). */
export class RolesAdminError extends VersionControlDomainError {
  constructor(message: string, status = 422, payload?: Record<string, unknown>) {
    super(message, status, payload);
    this.name = 'RolesAdminError';
  }
}

/** One role as the App roles page renders it. */
export interface RoleRosterEntry {
  canonical: string;
  displayName: string;
  /** Individual member EMAILS (group assignments are split into `groups`). */
  members: string[];
  /**
   * The {@link members} that are bots (`modules/bots`). A bot holds no role,
   * so such a line grants it nothing; the page marks it "Bot", never a person.
   */
  bots: string[];
  /**
   * Emails that hold this role WHOEVER the role names: today the deployment
   * admins (`ADMIN_EMAIL`) on the Admin role, empty on every other role. They
   * are not editable from this surface: the resolver admits them ahead of the
   * role's members (`isAdminEmail`), so removing one here would change the
   * role and nothing else. Listing them is the point of this field: without
   * it an admin who removes their own deployment-owner address watches the
   * chip vanish while the privilege stays.
   *
   * Reported SEPARATELY from `members` rather than merged into it: the Admin
   * "at least one direct email" rule counts the role's own members, and a
   * fixed member the role does not name must not make the UI believe there is
   * one more direct member than there is. The two lists legitimately overlap
   * (a new deployment's Admin role names `ADMIN_EMAIL`); the page renders
   * such an email once, as fixed.
   */
  fixedMembers: string[];
  /**
   * The note the page prints beside {@link fixedMembers}, and the sentence
   * both Admin-membership refusals lead with. Sent with the roster so the
   * page keeps no copy of the wording. Null when the role has no fixed
   * members.
   */
  fixedMembersNote: string | null;
  /** Canonical names of groups this role is assigned to. */
  groups: string[];
  isAdmin: boolean;
  /**
   * Registry metadata when this is a CAPABILITY role (Admin today); null for
   * a legacy pre-split people-set role, which the UI flags with a
   * convert-to-group action.
   */
  capability: { description: string; groupAssignable: boolean } | null;
  /** How many access rules name this role. */
  ruleCount: number;
}

export class RolesAdminService {
  /**
   * `deploymentAdmins` canonicalised and de-duplicated, blanks dropped — the
   * composition root passes `[config.adminEmail]` unconditionally, so an
   * unset `ADMIN_EMAIL` arrives as `['']` and must not become a fixed member
   * spelled "". Canonicalised with the SAME function the resolver uses, so
   * membership comparisons here agree with `isAdminEmail`.
   */
  private readonly fixedAdminEmails: readonly string[];
  /**
   * The one explanation both Admin-role refusals carry, verbatim: the note the
   * page prints beside a fixed member, which it reads from the roster's
   * `fixedMembersNote`. One constant, so the refusal an API caller reads and
   * the note a UI reader sees cannot drift apart.
   */
  private static readonly FIXED_ADMIN_NOTE =
    'Owner; cannot be removed here';

  constructor(
    private readonly rolesGroups: IRolesGroups,
    private readonly accessControl: IAccessControl,
    /** The access rules, for how many name each role. */
    private readonly rules: Pick<IAccessRules, 'ruleCounts' | 'snapshot' | 'write'>,
    /**
     * This deployment's configured admins (`ADMIN_EMAIL`): the same list the
     * resolver treats as `deploymentOwners`. It is what the Admin role
     * reports as {@link RoleRosterEntry.fixedMembers}.
     */
    deploymentAdmins: readonly string[] = [],
    /**
     * The roles the app built on core defines (`ServerExtensions.appRoles`):
     * listed on the roster whether or not a role node exists for them yet,
     * and never counted as legacy.
     */
    private readonly appRoles: readonly AppRole[] = [],
  ) {
    // The app's roles enter core here: a name no role can have stops the start.
    assertAppRoles(appRoles);
    this.fixedAdminEmails = [
      ...new Set(deploymentAdmins.filter(Boolean).map((e) => canonicalEmail(e)).filter(Boolean)),
    ];
  }

  /**
   * Is `email` a deployment admin: an address the server configuration makes
   * an Admin, whoever the Admin role names? Drives both the fixed member rows
   * and the add/remove refusals on the Admin role, and keeps a switched-off
   * deployment admin among the admins people are told to ask.
   */
  isFixedAdmin(email: string): boolean {
    return this.fixedAdminEmails.includes(canonicalEmail(email));
  }

  // ---- Read -------------------------------------------------------------

  /** The roster: every role with its members and how many access rules name it. */
  async getRoster(): Promise<RoleRosterEntry[]> {
    const { roles } = await this.rolesGroups.current();
    const ruleCounts = new Map<string, number>();
    for (const counted of await this.rules.ruleCounts()) {
      if (counted.kind === 'role') ruleCounts.set(canonicalRoleName(counted.name), counted.rules);
    }
    // One entry per role, however it is known: a role with a node, or a role
    // the deployment defines that has no node yet (no members).
    const entryFor = (displayName: string, members: readonly string[], groups: readonly string[]): RoleRosterEntry => {
      const canonical = canonicalRoleName(displayName);
      const registryEntry = capabilityRoleFor(displayName, this.appRoles);
      const isAdmin = canonical === ADMIN_CANONICAL;
      return {
        canonical,
        displayName,
        members: [...members],
        bots: members.filter((m) => this.accessControl.isBot?.(m) ?? false),
        // Only Admin has fixed members: `deploymentOwners` is an Admin rescue
        // in the resolver, never a general grant, so no other role gains one.
        fixedMembers: isAdmin ? [...this.fixedAdminEmails] : [],
        fixedMembersNote:
          isAdmin && this.fixedAdminEmails.length > 0 ? RolesAdminService.FIXED_ADMIN_NOTE : null,
        groups: [...groups],
        isAdmin,
        capability: registryEntry
          ? { description: registryEntry.description, groupAssignable: registryEntry.groupAssignable }
          : null,
        ruleCount: ruleCounts.get(canonical) ?? 0,
      };
    };
    const out = roles.map((role) => entryFor(role.name, role.members, role.groups));
    // Every role the deployment defines is listed, held by anyone or not: the
    // ones with no node yet come after the others.
    for (const role of capabilityRoles(this.appRoles)) {
      if (!out.some((r) => r.canonical === role.canonical)) out.push(entryFor(role.displayName, [], []));
    }
    return out;
  }

  /**
   * The addresses the app treats as an Admin, each once: the resolver's own
   * membership answer ({@link IAccessControl.adminEmails}), so who this names
   * and who the admin gates admit cannot drift apart. Nothing else about
   * roles: this backs a read any signed-in person may make (who to ask for an
   * invite), unlike the roster.
   */
  getAdminEmails(): Promise<string[]> {
    return this.accessControl.adminEmails();
  }

  // ---- Mutations --------------------------------------------------------
  //
  // MEMBERSHIP ONLY. There is deliberately no createRole / renameRole /
  // deleteRole: roles are app-defined capabilities (see capability-registry),
  // so the admin surface cannot mint, rebrand, or retire one. Legacy roles
  // migrate out via convertRoleToGroup.

  /**
   * Add a member email to a role. Refuses (422) to add a DEPLOYMENT ADMIN to
   * the Admin role: that address is already a fixed member (the resolver
   * admits it whoever the role names), so the write would add a row that
   * means nothing, next to the fixed row the page already shows. Other roles
   * are unaffected: a deployment admin is an ordinary member of "Sales".
   *
   * `aroundWrite`, when given, is handed the edit itself to run. What it does
   * around that call brackets the whole write: the invite holds the address's
   * account-switch lock (a transaction-scoped advisory lock keyed on the
   * canonical email, see `AuthService.whileSwitchedOn`) across it, so a
   * switch-off cannot commit in between, whether or not the account exists
   * yet (see the members route). It may throw instead of calling `write`;
   * nothing is written then.
   */
  async addMember(
    actor: AuthUser,
    canonical: string,
    email: string,
    opts?: { aroundWrite?: (write: () => Promise<void>) => Promise<void> },
  ): Promise<RoleRosterEntry[]> {
    this.assertNotFixedAdmin(canonical, email);
    // A bot holds no role, Admin least of all: it is granted by its address
    // and through the groups it is in (`modules/bots`).
    if (this.accessControl.isBot?.(email) ?? false) {
      throw new RolesAdminError('A bot cannot hold a role. Grant it access by its address, or add it to a group.', 422, {
        kind: 'bot-cannot-hold-role',
      });
    }
    const member = canonicalEmail(email);
    // A `group:` value is a group assignment, not an email, and
    // `group:lee@x.io` has the shape of one.
    if (member.startsWith(GROUP_REF_PREFIX)) {
      throw new RolesAdminError(
        `${JSON.stringify(email)} starts with '${GROUP_REF_PREFIX}'. To assign this role to a group, use the role's Groups control.`,
      );
    }
    if (!EMAIL_REGEX.test(member)) throw new RolesAdminError(`${JSON.stringify(email)} is not an email address.`);
    const write = async (): Promise<void> => {
      await this.rolesGroups.edit(actor, (draft) => {
        const role = this.declaredRole(draft, canonical);
        if (!role.members.includes(member)) role.members.push(member);
      });
    };
    await (opts?.aroundWrite ? opts.aroundWrite(write) : write());
    return this.getRoster();
  }

  /**
   * The role in `draft`, made there (with nobody in it) when the deployment
   * defines the role, core's or the app's, and no node exists for it yet: the
   * first member or group a role gets is what makes its node. Any other name
   * is refused as unknown.
   */
  private declaredRole(draft: RolesGroupsDraft, canonical: string): DraftRole {
    const found = roleIn(draft, canonical);
    if (found) return found;
    const declared = capabilityRoleFor(canonical, this.appRoles);
    if (!declared) throw new RolesAdminError(`role not found: ${canonical}`, 404);
    const role: DraftRole = { name: declared.displayName, members: [], groups: [] };
    draft.roles.push(role);
    return role;
  }

  /**
   * Guard both Admin-membership edits for a deployment admin. Scoped to the
   * Admin role because that is the only role the server configuration fixes.
   */
  private assertNotFixedAdmin(canonical: string, email: string): void {
    if (canonical !== ADMIN_CANONICAL || !this.isFixedAdmin(email)) return;
    throw new RolesAdminError(
      `${RolesAdminService.FIXED_ADMIN_NOTE}. ${canonicalEmail(email)} is always an Admin, ` +
        'so its Admin membership cannot be added or removed from this page.',
      422,
      { kind: 'fixed-deployment-admin' },
    );
  }

  /**
   * Remove a member. Refuses to remove the Admin role's LAST DIRECT EMAIL
   * (422): whatever groups Admin is assigned to, at least one member that
   * does not depend on a directory must remain, or a broken directory
   * connection becomes an admin lockout. Removing the caller's OWN direct
   * Admin membership requires `confirm` (409 otherwise): no silent
   * self-lockout, since admin status applies at once.
   *
   * Also refuses (422) to remove a DEPLOYMENT ADMIN from Admin, the mirror of
   * {@link addMember}'s refusal: the page shows that address as a fixed
   * member with no remove control, and the resolver would keep it an Admin
   * anyway.
   */
  async removeMember(
    actor: AuthUser,
    canonical: string,
    email: string,
    confirm: boolean,
  ): Promise<RoleRosterEntry[]> {
    this.assertNotFixedAdmin(canonical, email);
    const target = canonicalEmail(email);
    await this.rolesGroups.edit(actor, (draft) => {
      const role = roleIn(draft, canonical);
      if (!role) throw new RolesAdminError(`role not found: ${canonical}`, 404);
      if (!role.members.includes(target)) return;
      if (canonical === ADMIN_CANONICAL) {
        if (role.members.length <= 1) {
          throw new RolesAdminError(
            'The Admin role must keep at least one direct email member. A group alone is not enough.',
            422,
          );
        }
        if (target === canonicalEmail(actor.email) && !confirm) {
          throw new RolesAdminError('You are about to remove your own admin access', 409, {
            kind: 'self-admin-removal',
          });
        }
      }
      role.members = role.members.filter((m) => m !== target);
    });
    return this.getRoster();
  }

  /**
   * Assign a role to a group, Admin included (Admin always keeps at least
   * one direct email member, so a group can never be its only membership).
   *
   * The group must be one of the deployment's active groups: an assignment
   * to a group that does not exist grants the role to nobody, with only a
   * log line to say so. The check and the write are one edit, so a group
   * cannot be removed between them.
   */
  async assignGroup(actor: AuthUser, canonical: string, groupName: string): Promise<RoleRosterEntry[]> {
    const group = canonicalRoleName(groupName);
    await this.rolesGroups.edit(actor, (draft) => {
      if (!group || !activeGroups(draft).some((g) => canonicalRoleName(g.name) === group)) {
        throw new RolesAdminError(`No group named "${groupName.trim()}". Pick an existing group.`, 404, {
          kind: 'unknown-group',
          group: groupName.trim(),
        });
      }
      const role = this.declaredRole(draft, canonical);
      if (!role.groups.includes(group)) role.groups.push(group);
    });
    return this.getRoster();
  }

  async unassignGroup(actor: AuthUser, canonical: string, groupName: string): Promise<RoleRosterEntry[]> {
    const group = canonicalRoleName(groupName);
    if (!group) throw new RolesAdminError('group name must not be empty');
    await this.rolesGroups.edit(actor, (draft) => {
      const role = roleIn(draft, canonical);
      if (!role) throw new RolesAdminError(`role not found: ${canonical}`, 404);
      role.groups = role.groups.filter((g) => g !== group);
    });
    return this.getRoster();
  }

  /**
   * Convert a LEGACY people-set role into a manual group: the migration the
   * roles/groups split defines. "Product" was never a capability, it was a
   * team. The role goes and a group of the same name and members appears.
   * The rules that named the role are then written for the group, so the
   * same people keep the same access.
   *
   * Refusals: capability roles (they ARE roles, Admin included), roles
   * assigned to groups (unwind those first: a group containing a group is
   * nesting), directory mode (groups are managed in the identity provider),
   * and a name a group already has.
   */
  async convertRoleToGroup(actor: AuthUser, canonical: string): Promise<RoleRosterEntry[]> {
    if (!isLegacyPeopleSetRole(canonical, this.appRoles)) {
      throw new RolesAdminError(`'${canonical}' is a capability role — it cannot become a group`, 422);
    }
    // The rules that name the role go with it. They are read first and written for the group afterwards.
    const held = (await this.rules.snapshot()).rules.filter(
      (rule) => rule.principal.kind === 'role' && rule.principal.name !== null && canonicalRoleName(rule.principal.name) === canonical,
    );
    let groupName = '';
    await this.rolesGroups.edit(actor, (draft) => {
      if (draft.groupsSource === 'directory') {
        throw new RolesAdminError(
          'Groups are synced from your identity provider — recreate this team there instead.',
          409,
          { kind: 'idp-mode' },
        );
      }
      const role = roleIn(draft, canonical);
      if (!role) throw new RolesAdminError(`role not found: ${canonical}`, 404);
      if (role.groups.length > 0) {
        throw new RolesAdminError(
          'This role is assigned to groups — remove those assignments before converting it.',
          422,
        );
      }
      const problem = groupNameProblem(role.name);
      if (problem) throw new RolesAdminError(`'${role.name}' cannot be a group: the name ${problem}.`, 422);
      if (activeGroups(draft).some((g) => canonicalRoleName(g.name) === canonical)) {
        throw new RolesAdminError(`a group named '${role.name}' already exists`, 422);
      }
      draft.roles = draft.roles.filter((r) => r !== role);
      draft.groups.push({ name: role.name, members: [...role.members], synced: false });
      groupName = role.name;
    });
    if (held.length > 0) {
      const targetOf = (node: RuleNode): RuleTarget =>
        node.kind === KIND_NODE_KIND
          ? { kind: node.name }
          : node.kind === SPACE_KIND
            ? { spaceId: node.id, path: '' }
            : { spaceId: node.spaceId ?? '', path: node.path ?? '' };
      const { nodeIds } = await this.rules.write({ userId: actor.id }, async (writer) => {
        for (const rule of held) {
          await writer.edit({
            target: targetOf(rule.node),
            principal: { kind: 'group', name: groupName },
            next: (now) => distinctWords([...now, { verb: rule.verb, deny: rule.deny }]),
            action: 'convert',
            verb: rule.verb,
          });
        }
      });
      this.accessControl.rulesChanged(nodeIds);
    }
    return this.getRoster();
  }
}

function roleIn(draft: RolesGroupsDraft, canonical: string): DraftRole | undefined {
  return draft.roles.find((r) => canonicalRoleName(r.name) === canonical);
}
