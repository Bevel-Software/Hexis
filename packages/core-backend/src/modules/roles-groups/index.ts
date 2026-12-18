/**
 * Roles and groups: who holds which role and who is in which group, kept in
 * the database as nodes and the same for every repository and branch.
 * Consumers depend on `IRolesGroups` (or the narrower `IRolesGroupsSource`);
 * the composition root builds `RolesGroups` over the `DbRolesGroupsStore`.
 */
export {
  GROUP_KIND,
  ROLE_KIND,
  activeGroups,
  type DraftGroup,
  type DraftRole,
  type Group,
  type GroupsSource,
  type IRolesGroups,
  type IRolesGroupsSource,
  type IRolesGroupsStore,
  type PrincipalKind,
  type Role,
  type RolesGroupsActor,
  type RolesGroupsDraft,
  type RolesGroupsEditResult,
  type RolesGroupsSnapshot,
} from './roles-groups.contract.js';
export { RolesGroups, RolesGroupsRefusedError } from './roles-groups.service.js';
export { DbRolesGroupsStore, GROUPS_SOURCE_SETTING } from './db-roles-groups.store.js';
export { principalHistoryErasure } from './principal-history-erasure.js';
// The store without a database: what a suite builds `RolesGroups` over.
export { MemoryRolesGroupsStore, type KeptVersion } from './memory-roles-groups.store.js';
export { emitGroupContent, emitRoleContent, parseGroupContent, parseRoleContent } from './principal-content.js';
export { idFromName } from './principal-id.js';
