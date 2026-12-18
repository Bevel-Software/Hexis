import type { IPrincipalStore } from '../access-index/index.js';
import { canonicalRoleName } from '../access-model/index.js';
import type { DbExecutor } from '../database/index.js';
import { parseGroupContent, parseRoleContent } from './principal-content.js';
import { GROUP_KIND, ROLE_KIND, type PrincipalKind, type StoredPrincipal, type StoredRolesGroups } from './roles-groups.contract.js';

/**
 * The principals of roles and groups in `principals` and
 * `principal_members`, written from the nodes in the transaction that saves
 * them. The node is the truth about who is in a role or a group. The
 * principal is what an access rule names: it is tied to its node, so it
 * keeps its row, and the rules that name it, when the role or group is
 * renamed.
 *
 * What is held:
 * - one principal per role;
 * - one principal per group that counts under the groups source (the synced
 *   ones in directory mode, the others in manual mode). When the source
 *   changes, a group of the same name takes the principal over, so the
 *   rules that name the group keep naming it;
 * - one principal per person who is in a role or a group;
 * - a membership row for each person in a role or group, and for each group
 *   a role is assigned to, when that group counts.
 */
export class PrincipalIndex {
  constructor(private readonly principals: IPrincipalStore) {}

  /**
   * Make the principal of the role or group of this kind and name equal to
   * its node in `set`. With no such node (it was removed, or is a group that
   * does not count) its principal goes, with its memberships and the rules
   * that name it. A principal whose node is still there under another name
   * was renamed, and stays. Every write of a role's or group's principal
   * goes through here.
   */
  async makeEqual(kind: PrincipalKind, name: string, set: StoredRolesGroups, by: string | null, tx: DbExecutor): Promise<void> {
    const node = indexed(set).find((candidate) => candidate.kind === kind && candidate.name === name);
    if (!node) {
      const stale = await this.principals.find({ kind, name }, tx);
      const renamed = stale !== null && indexed(set).some((candidate) => candidate.kind === kind && candidate.nodeId === stale.nodeId);
      if (stale && !renamed) await this.principals.remove(stale.id, tx);
      return;
    }
    const self = await this.principals.ensureForNode({ kind, name, nodeId: node.nodeId }, by, tx);
    const { members, groups } = membersOf(node);
    const memberIds = await this.principals.ensurePeople(members, tx);
    for (const ref of groups) {
      // A role can name a group that is not there (it was removed, or the
      // source changed). It gives the role to nobody, and has no row.
      const group = indexed(set).find((candidate) => candidate.kind === GROUP_KIND && canonicalRoleName(candidate.name) === ref);
      if (group) memberIds.push((await this.principals.ensureForNode({ kind: GROUP_KIND, name: group.name, nodeId: group.nodeId }, by, tx)).id);
    }
    await this.principals.setMembers(self.id, memberIds, tx);
  }

  /**
   * After a change to some roles and groups. `names` are the kind and name
   * of everything written, removed or renamed (a rename names both the old
   * name and the new one). `by` is the account that made the change.
   */
  async follow(
    names: ReadonlyArray<{ kind: PrincipalKind; name: string }>,
    set: StoredRolesGroups,
    by: string | null,
    tx: DbExecutor,
  ): Promise<void> {
    const todo = new Map(names.map((entry) => [`${entry.kind}\n${entry.name}`, entry]));
    // A group that came or went changes which roles it is a member of.
    if (names.some((entry) => entry.kind === GROUP_KIND)) {
      for (const node of set.principals) if (node.kind === ROLE_KIND) todo.set(`${ROLE_KIND}\n${node.name}`, { kind: ROLE_KIND, name: node.name });
    }
    // Groups before roles: a role's row names the principals of its groups.
    const ordered = [...todo.values()].sort((a, b) => Number(a.kind === ROLE_KIND) - Number(b.kind === ROLE_KIND));
    for (const entry of ordered) await this.makeEqual(entry.kind, entry.name, set, by, tx);
    await this.principals.dropUnusedPeople(tx);
  }

  /** Make every principal equal to the nodes: every role and group in `set`, and every one that still has a row. */
  async rebuild(set: StoredRolesGroups, by: string | null, tx: DbExecutor): Promise<void> {
    const names: Array<{ kind: PrincipalKind; name: string }> = set.principals.map((node) => ({ kind: node.kind, name: node.name }));
    for (const kind of [ROLE_KIND, GROUP_KIND] as const) {
      for (const row of await this.principals.ofKind(kind, tx)) if (row.name !== null) names.push({ kind, name: row.name });
    }
    await this.follow(names, set, by, tx);
  }
}

/** The nodes that have a principal: every role, and the groups that count under the source. */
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
