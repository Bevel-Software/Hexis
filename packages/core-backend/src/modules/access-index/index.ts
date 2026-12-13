/**
 * The access rules and who they name: the principals, who is in which
 * group, the rules that stand on each node, and the record of every change
 * to a rule. The rows are the truth. Roles, groups and their members are
 * written from the role and group nodes in the save of each
 * (`modules/roles-groups`). Consumers depend on the interfaces; the
 * composition root builds the `Db*` stores.
 */
export { ruleHolderText, ruleWordText } from './access-index.contract.js';
export type {
  AccessChangeRecord,
  AccessRulesSnapshot,
  AccessVerb,
  IAccessRules,
  IPrincipalStore,
  NodePrincipal,
  PluginFolder,
  PrincipalKey,
  PrincipalKind,
  PrincipalRecord,
  RuleChangeBy,
  RuleEdit,
  RuleEditOutcome,
  RuleHolder,
  RuleNode,
  RulePrincipal,
  RuleTarget,
  RuleWord,
  RuleWriter,
  StoredRule,
} from './access-index.contract.js';
export { DbPrincipalStore } from './principal.store.js';
export { DbAccessRules, FOLDER_KIND, KIND_NODE_KIND, PLUGIN_GROUP_VERBS, SPACE_KIND, distinctWords, sameWord } from './access-rules.store.js';
export {
  DbAccessRequestStore,
  type AccessRequestRecord,
  type AccessRequestStatus,
  type IAccessRequestStore,
  type NewAccessRequest,
} from './access-request.store.js';
// The rules without a database: what a suite builds the access service over.
export { MemoryAccessRules, type KnownRolesGroups } from './memory-access-rules.js';
