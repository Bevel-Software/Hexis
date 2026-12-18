import { createHash } from 'node:crypto';
import type { ISignal } from '../../contracts/state/index.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import { logger } from '../../shared/logging.js';
import {
  checkRolesGroups,
  emitGroupContent,
  emitRoleContent,
  normalizedGroup,
  normalizedRole,
  parseGroupContent,
  parseRoleContent,
  sameGroup,
  sameRole,
} from './principal-content.js';
import {
  GROUP_KIND,
  ROLE_KIND,
  type DraftGroup,
  type DraftRole,
  type Group,
  type IRolesGroups,
  type IRolesGroupsStore,
  type Role,
  type RolesGroupsActor,
  type RolesGroupsDraft,
  type RolesGroupsEditResult,
  type RolesGroupsSnapshot,
  type StoredPrincipal,
  type StoredRolesGroups,
  type StoredWrite,
} from './roles-groups.contract.js';

const log = logger('roles-groups');

/** A set of roles and groups that may not be saved. `problems` says why, one sentence each. */
export class RolesGroupsRefusedError extends VersionControlDomainError {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Not saved. ${problems.join(' ')}`, 422, { kind: 'roles-groups-invalid', problems });
    this.name = 'RolesGroupsRefusedError';
    this.problems = problems;
  }
}

/**
 * The snapshot of what the store holds. A node whose content does not read
 * (it can only have been changed by hand in the database) stays a known
 * role or group with nobody in it: an entry that denies it still denies, and
 * it grants nothing.
 */
function snapshotOf(stored: StoredRolesGroups): RolesGroupsSnapshot {
  const roles: Role[] = [];
  const groups: Group[] = [];
  const stamp = createHash('sha256').update(`${stored.groupsSource}\n`);
  for (const node of stored.principals) {
    // The content itself is part of the stamp, so equal stamps mean equal roles and groups whatever store they came from.
    stamp.update(`${node.kind}\0${node.id}\0${node.name}\0${node.synced}\0${node.content}\0`);
    if (node.kind === ROLE_KIND) {
      const parsed = parseRoleContent(node.content);
      if (!parsed.ok) log.error(`the role "${node.name}" cannot be read and has no members until it is restored: ${parsed.errors.join('; ')}`);
      roles.push({
        id: node.id,
        name: node.name,
        members: parsed.ok ? parsed.value.members : [],
        groups: parsed.ok ? parsed.value.groups : [],
      });
    } else {
      const parsed = parseGroupContent(node.content);
      if (!parsed.ok) log.error(`the group "${node.name}" cannot be read and has no members until it is restored: ${parsed.errors.join('; ')}`);
      groups.push({ id: node.id, name: node.name, members: parsed.ok ? parsed.value.members : [], synced: node.synced });
    }
  }
  return { roles, groups, groupsSource: stored.groupsSource, stamp: stamp.digest('hex') };
}

/**
 * The roles and groups of the deployment: one copy per server-worker, read
 * from the store at the first question and dropped on every worker when
 * something changes.
 */
export class RolesGroups implements IRolesGroups {
  private held: Promise<RolesGroupsSnapshot> | null = null;
  private readonly relay: InvalidationRelay<null>;
  private readonly listeners: Array<() => void> = [];

  constructor(
    private readonly store: IRolesGroupsStore,
    /** The deployment's signal. Absent (a suite, a single worker), a change stays in this object. */
    signal?: ISignal,
  ) {
    const drop = (): void => {
      this.held = null;
    };
    this.relay = new InvalidationRelay<null>(signal, { name: 'roles-groups-changed' }, drop, drop);
  }

  current(): Promise<RolesGroupsSnapshot> {
    if (this.held) return this.held;
    const loading = this.store.load().then(snapshotOf);
    this.held = loading;
    // A failed read is not kept: the next question reads again.
    loading.catch(() => {
      if (this.held === loading) this.held = null;
    });
    return loading;
  }

  onChanged(listener: () => void): void {
    this.listeners.push(listener);
  }

  async edit<T>(
    actor: RolesGroupsActor,
    change: (draft: RolesGroupsDraft) => T | Promise<T>,
  ): Promise<RolesGroupsEditResult<T>> {
    const { value, stored } = await this.store.change(async (before) => {
      const snapshot = snapshotOf(before);
      const draft: RolesGroupsDraft = {
        roles: snapshot.roles.map((role) => ({ id: role.id, name: role.name, members: [...role.members], groups: [...role.groups] })),
        groups: snapshot.groups.map((group) => ({ id: group.id, name: group.name, members: [...group.members], synced: group.synced })),
        groupsSource: snapshot.groupsSource,
      };
      const result = await change(draft);
      const writes = writesOf(before, snapshot, draft);
      const sourceChanged = draft.groupsSource !== before.groupsSource;
      return {
        change: { writes, ...(sourceChanged ? { groupsSource: draft.groupsSource } : {}) },
        value: { result, changed: writes.length > 0 || sourceChanged },
      };
    }, actor);
    const snapshot = snapshotOf(stored);
    if (value.changed) {
      this.held = Promise.resolve(snapshot);
      this.relay.announce(null);
      for (const listener of this.listeners) {
        try {
          listener();
        } catch (err) {
          log.warn('a listener of a roles and groups change failed:', { err });
        }
      }
    }
    return { value: value.result, changed: value.changed, snapshot };
  }
}

/** What to write to turn `before` into `draft`, after checking the draft whole. */
function writesOf(before: StoredRolesGroups, snapshot: RolesGroupsSnapshot, draft: RolesGroupsDraft): StoredWrite[] {
  const nodeOf = new Map<string, StoredPrincipal>();
  for (const node of before.principals) nodeOf.set(`${node.kind}\n${node.id}`, node);
  const wasRole = new Map(snapshot.roles.map((role) => [role.id, role]));
  const wasGroup = new Map(snapshot.groups.map((group) => [group.id, group]));

  draft.roles = draft.roles.map(normalizedRole);
  draft.groups = draft.groups.map(normalizedGroup);

  const writes: StoredWrite[] = [];
  const touchedRoles = new Set<DraftRole>();
  const touchedGroups = new Set<DraftGroup>();
  const keptRoles = new Set<string>();
  const keptGroups = new Set<string>();

  for (const role of draft.roles) {
    const was = role.id === undefined ? undefined : wasRole.get(role.id);
    if (role.id !== undefined && (!was || keptRoles.has(role.id))) throw new Error(`a draft names a role id it was not given: ${role.id}`);
    if (!was) {
      touchedRoles.add(role);
      writes.push({ op: 'create', kind: ROLE_KIND, name: role.name, content: emitRoleContent(role), synced: false });
      continue;
    }
    keptRoles.add(was.id);
    const node = nodeOf.get(`${ROLE_KIND}\n${was.id}`)!;
    if (sameRole(role, { ...was, members: [...was.members], groups: [...was.groups] })) continue;
    touchedRoles.add(role);
    writes.push({ op: 'update', nodeId: node.nodeId, name: role.name, content: emitRoleContent(role) });
  }
  for (const group of draft.groups) {
    const was = group.id === undefined ? undefined : wasGroup.get(group.id);
    if (group.id !== undefined && (!was || keptGroups.has(group.id))) throw new Error(`a draft names a group id it was not given: ${group.id}`);
    if (!was) {
      touchedGroups.add(group);
      writes.push({ op: 'create', kind: GROUP_KIND, name: group.name, content: emitGroupContent(group), synced: group.synced });
      continue;
    }
    keptGroups.add(was.id);
    // Whether a group is the directory's is decided when it is made.
    group.synced = was.synced;
    const node = nodeOf.get(`${GROUP_KIND}\n${was.id}`)!;
    if (sameGroup(group, { ...was, members: [...was.members] })) continue;
    touchedGroups.add(group);
    writes.push({ op: 'update', nodeId: node.nodeId, name: group.name, content: emitGroupContent(group) });
  }
  let rolesChanged = touchedRoles.size > 0;
  for (const role of snapshot.roles) {
    if (keptRoles.has(role.id)) continue;
    rolesChanged = true;
    writes.push({ op: 'remove', nodeId: nodeOf.get(`${ROLE_KIND}\n${role.id}`)!.nodeId });
  }
  for (const group of snapshot.groups) {
    if (keptGroups.has(group.id)) continue;
    writes.push({ op: 'remove', nodeId: nodeOf.get(`${GROUP_KIND}\n${group.id}`)!.nodeId });
  }

  const problems = checkRolesGroups(draft, { roles: touchedRoles, groups: touchedGroups, rolesChanged });
  if (problems.length > 0) throw new RolesGroupsRefusedError(problems);
  return writes;
}
