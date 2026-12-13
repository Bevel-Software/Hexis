/**
 * Roles and groups: who holds which role and who is in which group, for the
 * whole deployment. Each role and each group is a node in the database
 * (kinds `role` and `group`) with no space and no path. There is one set,
 * the same for every repository and every branch, and a change applies at
 * once.
 */

/** The node kinds of a role and of a group. */
export const ROLE_KIND = 'role';
export const GROUP_KIND = 'group';
export type PrincipalKind = typeof ROLE_KIND | typeof GROUP_KIND;

/**
 * Where the deployment's groups come from: `manual`, made and changed by
 * admins in the app, or `directory`, written by the directory sync and read
 * only in the app. Recorded as a deployment setting, never inferred.
 */
export type GroupsSource = 'manual' | 'directory';

/** One role. */
export interface Role {
  /** The id in the role's address (`Nodes/role/<id>`). */
  readonly id: string;
  /** The name people see and access entries use. */
  readonly name: string;
  /** Direct members, as canonical emails. */
  readonly members: readonly string[];
  /** The groups the role is assigned to, by canonical name. */
  readonly groups: readonly string[];
}

/** One group. */
export interface Group {
  /** The id in the group's address (`Nodes/group/<id>`). */
  readonly id: string;
  readonly name: string;
  /** Members, as canonical emails. */
  readonly members: readonly string[];
  /** Written by the directory sync. Only the sync changes such a group. */
  readonly synced: boolean;
}

/** The roles and groups as they stand. Never changed once made. */
export interface RolesGroupsSnapshot {
  readonly roles: readonly Role[];
  /** Every group, manual and synced. `activeGroups` says which ones count. */
  readonly groups: readonly Group[];
  readonly groupsSource: GroupsSource;
  /** Changes whenever a role, a group or the source does. Equal stamps mean equal content. */
  readonly stamp: string;
}

/**
 * The groups that count under the source of a snapshot or a draft: the
 * synced ones in directory mode, the others in manual mode.
 */
export function activeGroups<G extends { readonly synced: boolean }>(set: {
  readonly groups: readonly G[];
  readonly groupsSource: GroupsSource;
}): G[] {
  const synced = set.groupsSource === 'directory';
  return set.groups.filter((group) => group.synced === synced);
}

/** What the access model reads: the roles and groups as they stand now. */
export interface IRolesGroupsSource {
  current(): Promise<RolesGroupsSnapshot>;
}

/** A role in a draft: as `Role`, changeable, and with no id until it is saved. */
export interface DraftRole {
  id?: string;
  name: string;
  members: string[];
  groups: string[];
}

/** A group in a draft: as `Group`, changeable, and with no id until it is saved. */
export interface DraftGroup {
  id?: string;
  name: string;
  members: string[];
  synced: boolean;
}

/**
 * The working copy an edit changes. Push, splice and assign freely: when the
 * edit ends, the whole set is checked and what differs is saved. An entry
 * with no `id` is a new role or group; one that is gone from its list is
 * removed.
 */
export interface RolesGroupsDraft {
  roles: DraftRole[];
  groups: DraftGroup[];
  groupsSource: GroupsSource;
}

/** Who makes a change: the user whose id is kept with each version. Null for the platform itself. */
export interface RolesGroupsActor {
  readonly id: string | null;
}

/** What an edit did. */
export interface RolesGroupsEditResult<T> {
  /** What the edit's function returned. */
  readonly value: T;
  /** Whether anything was saved. */
  readonly changed: boolean;
  /** The roles and groups after the edit. */
  readonly snapshot: RolesGroupsSnapshot;
}

/** Reading and changing roles and groups. */
export interface IRolesGroups extends IRolesGroupsSource {
  /**
   * Change roles and groups in one step. `change` gets the current set as a
   * draft and changes it; it may throw to refuse, and then nothing is saved.
   * The result is checked whole (names, members, the Admin rule) before it
   * is saved, and a set that fails is refused with `RolesGroupsRefusedError`.
   * Edits run one at a time across the deployment.
   */
  edit<T>(actor: RolesGroupsActor, change: (draft: RolesGroupsDraft) => T | Promise<T>): Promise<RolesGroupsEditResult<T>>;
  /** Called after every saved change, on the server-worker that made it. */
  onChanged(listener: () => void): void;
}

/** One role or group as the store keeps it. */
export interface StoredPrincipal {
  /** The node's own key. */
  readonly nodeId: string;
  readonly kind: PrincipalKind;
  /** The id in the address. */
  readonly id: string;
  readonly name: string;
  readonly content: string;
  readonly synced: boolean;
  /** Goes up with every save. */
  readonly version: number;
}

export interface StoredRolesGroups {
  /** In the order they were made. The database orders those made in one save by name. */
  readonly principals: readonly StoredPrincipal[];
  readonly groupsSource: GroupsSource;
}

export type StoredWrite =
  /** A new role or group. The store gives it an id made from its name. */
  | { readonly op: 'create'; readonly kind: PrincipalKind; readonly name: string; readonly content: string; readonly synced: boolean }
  | { readonly op: 'update'; readonly nodeId: string; readonly name: string; readonly content: string }
  | { readonly op: 'remove'; readonly nodeId: string };

export interface StoredChange {
  readonly writes: readonly StoredWrite[];
  /** Left out, the source stays as it is. */
  readonly groupsSource?: GroupsSource;
}

/**
 * Where roles and groups are kept. `change` is one transaction: it reads the
 * set, asks `decide` what to write, and writes all of it or nothing. Two
 * changes never run at once, on any server-worker. Every write keeps a
 * version of the node.
 */
export interface IRolesGroupsStore {
  load(): Promise<StoredRolesGroups>;
  change<T>(
    decide: (stored: StoredRolesGroups) => Promise<{ change: StoredChange; value: T }>,
    actor: RolesGroupsActor,
  ): Promise<{ value: T; stored: StoredRolesGroups }>;
}
