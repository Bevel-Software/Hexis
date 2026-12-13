import fs from 'node:fs/promises';
import {
  MemoryRolesGroupsStore,
  RolesGroups,
  type GroupsSource,
  type IRolesGroups,
  type RolesGroupsActor,
  type RolesGroupsDraft,
  type RolesGroupsEditResult,
  type RolesGroupsSnapshot,
} from '../modules/roles-groups/index.js';
import { RolesGroupsImportStep } from '../modules/workspace/startup/steps/roles-groups-import.step.js';
import type { ISignal } from '../contracts/state/index.js';

/**
 * Roles and groups for a suite, with no database: the real `RolesGroups`
 * over the in-memory store.
 *
 * `roles` maps a role's name to its members; a member `group:<name>` assigns
 * the role to that group. `groups` maps a group's name to its members.
 * `syncedGroups` are groups the directory sync wrote; naming any puts the
 * deployment in directory mode unless `groupsSource` says otherwise.
 *
 *   await rolesGroupsOf({ roles: { Admin: ['ada@x.io'], Sales: ['group:gtm'] }, groups: { GTM: ['bo@x.io'] } })
 */
export interface RolesGroupsSeed {
  roles?: Record<string, readonly string[]>;
  groups?: Record<string, readonly string[]>;
  syncedGroups?: Record<string, readonly string[]>;
  groupsSource?: GroupsSource;
}

export interface SeededRolesGroups {
  rolesGroups: RolesGroups;
  /** The store behind it, for a suite that reads the kept versions. */
  store: MemoryRolesGroupsStore;
}

const GROUP_PREFIX = 'group:';

export async function seededRolesGroups(seed: RolesGroupsSeed = {}, signal?: ISignal): Promise<SeededRolesGroups> {
  const store = new MemoryRolesGroupsStore();
  const rolesGroups = new RolesGroups(store, signal);
  await rolesGroups.edit({ id: null }, (draft) => {
    for (const [name, entries] of Object.entries(seed.roles ?? {})) {
      draft.roles.push({
        name,
        members: entries.filter((e) => !e.startsWith(GROUP_PREFIX)),
        groups: entries.filter((e) => e.startsWith(GROUP_PREFIX)).map((e) => e.slice(GROUP_PREFIX.length).trim().toLowerCase()),
      });
    }
    for (const [name, members] of Object.entries(seed.groups ?? {})) draft.groups.push({ name, members: [...members], synced: false });
    for (const [name, members] of Object.entries(seed.syncedGroups ?? {})) draft.groups.push({ name, members: [...members], synced: true });
    draft.groupsSource = seed.groupsSource ?? (seed.syncedGroups ? 'directory' : 'manual');
  });
  return { rolesGroups, store };
}

/** {@link seededRolesGroups}, for a suite that only needs the roles and groups themselves. */
export async function rolesGroupsOf(seed: RolesGroupsSeed = {}, signal?: ISignal): Promise<RolesGroups> {
  return (await seededRolesGroups(seed, signal)).rolesGroups;
}

/**
 * The roles and groups of a fixture repository that still keeps them in the
 * files an older release read: brought over by the real start-up step
 * (`RolesGroupsImportStep`), the first time they are asked for, as a
 * deployment upgraded from that release would have them. For the suites
 * whose subject is something else and whose fixture is such a repository.
 *
 * The files are read once. A suite that changes roles or groups afterwards
 * changes them the way the product does, with `edit`.
 */
export function rolesFromFixture(repoDir: string | (() => string | Promise<string>), signal?: ISignal): IRolesGroups {
  const rolesGroups = new RolesGroups(new MemoryRolesGroupsStore(), signal);
  let brought: Promise<void> | null = null;
  const bring = (): Promise<void> =>
    (brought ??= (async () => {
      const dir = typeof repoDir === 'function' ? await repoDir() : repoDir;
      const branch = { name: 'main', isProtected: true, repoDir: async () => dir, write() {}, move() {}, remove() {}, note() {} };
      await new RolesGroupsImportStep({ readTextFile: (p) => fs.readFile(p, 'utf-8') }, rolesGroups, []).run({
        templateDir: '',
        defaultBranch: async () => branch,
        protectedBranches: async () => [branch],
        allBranches: async () => [branch],
      });
    })());
  return {
    current: async (): Promise<RolesGroupsSnapshot> => {
      await bring();
      return rolesGroups.current();
    },
    edit: async <T>(actor: RolesGroupsActor, change: (draft: RolesGroupsDraft) => T | Promise<T>): Promise<RolesGroupsEditResult<T>> => {
      await bring();
      return rolesGroups.edit(actor, change);
    },
    onChanged: (listener) => rolesGroups.onChanged(listener),
  };
}
