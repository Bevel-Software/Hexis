import type { IPrincipalStore } from '../access-index/index.js';
import { canonicalRoleName } from '../access-model/index.js';
import type { DbExecutor } from '../database/index.js';
import { parseGroupContent, parseRoleContent } from './principal-content.js';
import { GROUP_KIND, ROLE_KIND, type PrincipalKind, type StoredPrincipal, type StoredRolesGroups } from './roles-groups.contract.js';

/**
 * The index of roles and groups in `principals` and `principal_members`,
 * written from the nodes in the transaction that saves them. The node is the
 * truth: everything here is worked out from the nodes alone, so the index
 * can be made again at any time. Nothing reads it to decide access.
 *
 * What the index holds:
 * - one principal per role, keyed by the role's name;
 * - one principal per group that counts under the groups source (the synced
 *   ones in directory mode, the others in manual mode), keyed by its name.
 *   The index keys a group by name alone, so a manual and a synced group of
 *   one name could not both be in it, and only one of them counts anyway;
 * - one principal per person who is in a role or a group;
 * - a membership row for each person in a role or group, and for each group
 *   a role is assigned to, when that group is in the index.
 */
export class PrincipalIndex {
  constructor(private readonly principals: IPrincipalStore) {}

  /**
   * Make the index of the role or group of this kind and name equal to its
   * node in `set`. With no such node (it was removed, renamed away, or is a
   * group that does not count) its principal and memberships are taken out.
   * Every write to the index of a role or group goes through here.
   */
  async makeEqual(kind: PrincipalKind, name: string, set: StoredRolesGroups, tx: DbExecutor): Promise<void> {
    const node = indexed(set).find((candidate) => candidate.kind === kind && candidate.name === name);
    if (!node) {
      const stale = await this.principals.find({ kind, name }, tx);
      if (stale) await this.principals.remove(stale.id, tx);
      return;
    }
    const self = await this.principals.ensure({ kind, name }, tx);
    const { members, groups } = membersOf(node);
    const memberIds = await this.principals.ensurePeople(members, tx);
    for (const ref of groups) {
      // A role can name a group that is not there (it was removed, or the
      // source changed). It gives the role to nobody, and has no row.
      const group = indexed(set).find((candidate) => candidate.kind === GROUP_KIND && canonicalRoleName(candidate.name) === ref);
      if (group) memberIds.push((await this.principals.ensure({ kind: GROUP_KIND, name: group.name }, tx)).id);
    }
    await this.principals.setMembers(self.id, memberIds, tx);
  }

  /**
   * After a change to some roles and groups. `names` are the kind and name
   * of everything written, removed or renamed (a rename names both the old
   * name and the new one).
   */
  async follow(names: ReadonlyArray<{ kind: PrincipalKind; name: string }>, set: StoredRolesGroups, tx: DbExecutor): Promise<void> {
    const todo = new Map(names.map((entry) => [`${entry.kind}\n${entry.name}`, entry]));
    // A group that came or went changes which roles it is a member of.
    if (names.some((entry) => entry.kind === GROUP_KIND)) {
      for (const node of set.principals) if (node.kind === ROLE_KIND) todo.set(`${ROLE_KIND}\n${node.name}`, { kind: ROLE_KIND, name: node.name });
    }
    // Groups before roles: a role's row names the principals of its groups.
    const ordered = [...todo.values()].sort((a, b) => Number(a.kind === ROLE_KIND) - Number(b.kind === ROLE_KIND));
    for (const entry of ordered) await this.makeEqual(entry.kind, entry.name, set, tx);
    await this.principals.dropUnusedPeople(tx);
  }

  /** Make the whole index equal to the nodes: every role and group in `set`, and every one the index still has. */
  async rebuild(set: StoredRolesGroups, tx: DbExecutor): Promise<void> {
    const names: Array<{ kind: PrincipalKind; name: string }> = set.principals.map((node) => ({ kind: node.kind, name: node.name }));
    for (const kind of [ROLE_KIND, GROUP_KIND] as const) {
      for (const row of await this.principals.ofKind(kind, tx)) if (row.name !== null) names.push({ kind, name: row.name });
    }
    await this.follow(names, set, tx);
  }
}

/** The nodes the index holds: every role, and the groups that count under the source. */
function indexed(set: StoredRolesGroups): StoredPrincipal[] {
  const synced = set.groupsSource === 'directory';
  return set.principals.filter((node) => node.kind === ROLE_KIND || node.synced === synced);
}

/** Who a node says is in it. A node that cannot be read has nobody in it, as the roles source reads it. */
function membersOf(node: StoredPrincipal): { members: readonly string[]; groups: readonly string[] } {
  if (node.kind === ROLE_KIND) {
    const parsed = parseRoleContent(node.content);
    return parsed.ok ? { members: parsed.value.members, groups: parsed.value.groups } : { members: [], groups: [] };
  }
  const parsed = parseGroupContent(node.content);
  return { members: parsed.ok ? parsed.value.members : [], groups: [] };
}
