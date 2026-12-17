/**
 * Roles and groups as addressable nodes: `Nodes/role/<id>` and
 * `Nodes/group/<id>`, the first two entries of the registry of node kinds
 * (`nodes/node-addresses.ts`). This is how an agent reads and changes them
 * with the file tools it already has.
 *
 * Who may: an Admin, to read and to write. What a write may do is what the
 * Roles and Groups pages may do, held to the same rules:
 *
 *   - A role's members and the groups it is assigned to may change. A role
 *     is never created or renamed here: roles are set by the app. A group it
 *     is newly assigned to must exist, because an assignment to a group that
 *     does not exist grants the role to nobody and says nothing.
 *   - A group's members may change, a new group may be made, and a group may
 *     be deleted, while groups are managed in the app. When they come from
 *     the directory, a group is read-only. A group is not renamed here: a
 *     rename also rewrites the access rules that name the group, which the
 *     Groups page does.
 *
 * Every write is one checked change of the deployment's roles and groups
 * (`IRolesGroups.edit`): it applies at once, on every repository and branch.
 */
import { canonicalRoleName } from '../access-model/index.js';
import { NODE_ADDRESS_ROOT, NodeRefusedError, nodeAddress, type AddressableKind } from '../nodes/index.js';
import {
  GROUP_KIND,
  ROLE_KIND,
  activeGroups,
  emitGroupContent,
  emitRoleContent,
  idFromName,
  parseGroupContent,
  parseRoleContent,
  type IRolesGroups,
} from '../roles-groups/index.js';
import type { IAccessControl } from './access-control.interface.js';
import {
  assertGroupName,
  assertManualMode,
  assertRoleNameFree,
  manualGroup,
  type GroupsAdminService,
} from './groups-admin.service.js';

export interface PrincipalNodeKindsDeps {
  rolesGroups: IRolesGroups;
  accessControl: Pick<IAccessControl, 'canOnKind'>;
  /** Deleting a group is the Groups page's operation: it also takes the group off every role. */
  groups: Pick<GroupsAdminService, 'deleteGroup'>;
}

const refused = (message: string, kind: string, status = 422): NodeRefusedError => new NodeRefusedError(message, status, kind);

export function principalNodeKinds(deps: PrincipalNodeKindsDeps): AddressableKind[] {
  const { rolesGroups, accessControl } = deps;
  // The rules on the node of the kind (`Nodes/<Kind>`). With none, an Admin reads and writes.
  const may = (kind: string, verb: 'read' | 'write') => (caller: { user: { email: string } }): Promise<boolean> =>
    accessControl.canOnKind(caller.user.email, kind, verb);

  const roles: AddressableKind = {
    kind: ROLE_KIND,
    plural: 'Roles',
    mayRead: may(ROLE_KIND, 'read'),
    mayWrite: may(ROLE_KIND, 'write'),
    async list() {
      const snapshot = await rolesGroups.current();
      return snapshot.roles.map((role) => ({ id: role.id, size: Buffer.byteLength(emitRoleContent(role), 'utf-8') }));
    },
    async read(id) {
      const role = (await rolesGroups.current()).roles.find((r) => r.id === id);
      return role ? emitRoleContent({ ...role, members: [...role.members], groups: [...role.groups] }) : null;
    },
    async write(id, content, caller) {
      const parsed = parseRoleContent(content);
      if (!parsed.ok) throw refused(`The role was not saved. ${sentences(parsed.errors)}`, 'role-invalid');
      const next = parsed.value;
      await rolesGroups.edit(caller.user, (draft) => {
        const role = draft.roles.find((r) => r.id === id);
        if (!role) {
          throw refused(
            'The role was not saved: roles are set by the app and cannot be created. ' +
              `Add people to an existing role, or make a group for a team: write ${NODE_ADDRESS_ROOT}/${GROUP_KIND}/<name>.`,
            'role-cannot-be-created',
          );
        }
        if (canonicalRoleName(next.name) !== canonicalRoleName(role.name)) {
          throw refused(`The role was not saved: a role cannot be renamed. Keep "name: ${role.name}".`, 'role-cannot-be-renamed');
        }
        // Only an assignment this write adds is checked: one that is there
        // already, to a group since removed, must not block a change of members.
        const known = new Set(activeGroups(draft).map((g) => canonicalRoleName(g.name)));
        const unknown = next.groups.filter((g) => !role.groups.includes(g) && !known.has(g));
        if (unknown.length > 0) {
          throw refused(
            `The role was not saved: ${unknown.map((g) => `"group:${g}"`).join(', ')} ${unknown.length === 1 ? 'names' : 'name'} no group. ` +
              'Group names are matched without regard to case. Use an existing group, or make the group first.',
            'role-unknown-group',
          );
        }
        role.members = next.members;
        role.groups = next.groups;
      });
      return { created: false, id };
    },
  };

  const groups: AddressableKind = {
    kind: GROUP_KIND,
    plural: 'Groups',
    mayRead: may(GROUP_KIND, 'read'),
    mayWrite: may(GROUP_KIND, 'write'),
    async list() {
      return activeGroups(await rolesGroups.current()).map((group) => ({
        id: group.id,
        size: Buffer.byteLength(emitGroupContent({ ...group, members: [...group.members] }), 'utf-8'),
      }));
    },
    async read(id) {
      const group = activeGroups(await rolesGroups.current()).find((g) => g.id === id);
      return group ? emitGroupContent({ ...group, members: [...group.members] }) : null;
    },
    async write(id, content, caller) {
      const parsed = parseGroupContent(content);
      if (!parsed.ok) throw refused(`The group was not saved. ${sentences(parsed.errors)}`, 'group-invalid');
      const next = parsed.value;
      const { value: created, snapshot } = await rolesGroups.edit(caller.user, (draft) => {
        assertManualMode(draft);
        const group = draft.groups.find((g) => !g.synced && g.id === id);
        if (group) {
          if (canonicalRoleName(next.name) !== canonicalRoleName(group.name)) {
            throw refused(
              `The group was not saved: a group is renamed on the Groups page. Keep "name: ${group.name}".`,
              'group-cannot-be-renamed',
            );
          }
          group.members = next.members;
          return false;
        }
        assertGroupName(next.name);
        assertRoleNameFree(draft, next.name);
        if (manualGroup(draft, canonicalRoleName(next.name))) {
          throw refused(`The group was not saved: a group named "${next.name}" already exists.`, 'group-exists');
        }
        // A new group's address is made from its name, so the two must agree.
        const expected = idFromName(next.name, GROUP_KIND);
        if (id !== expected) {
          throw refused(
            `The group was not saved: a new group's address is made from its name. Write "${next.name}" to ${nodeAddress(GROUP_KIND, expected)}.`,
            'group-address-mismatch',
          );
        }
        draft.groups.push({ name: next.name, members: next.members, synced: false });
        return true;
      });
      if (!created) return { created: false, id };
      const made = snapshot.groups.find((g) => !g.synced && canonicalRoleName(g.name) === canonicalRoleName(next.name));
      return { created: true, id: made?.id ?? id };
    },
    async remove(id, caller) {
      const group = (await rolesGroups.current()).groups.find((g) => !g.synced && g.id === id);
      if (!group) throw refused(`There is no group at ${nodeAddress(GROUP_KIND, id)}.`, 'not_found', 404);
      await deps.groups.deleteGroup(caller.user, canonicalRoleName(group.name));
    },
  };

  return [roles, groups];
}

function sentences(problems: readonly string[]): string {
  return problems.map((p) => (/[.!?]$/.test(p) ? p : `${p}.`)).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}
