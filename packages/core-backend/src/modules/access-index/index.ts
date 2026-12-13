/**
 * The access index: who an access rule can name, who is in which group, and
 * which rules stand on which node. Written from the rules files; the access
 * engine's verdict stays the truth. Consumers depend on the interfaces; the
 * composition root builds the `Db*` stores.
 */
export type {
  AccessGrant,
  AccessGrantRecord,
  AccessVerb,
  IAccessGrantStore,
  IPrincipalStore,
  PrincipalKey,
  PrincipalKind,
  PrincipalRecord,
} from './access-index.contract.js';
export { DbPrincipalStore } from './principal.store.js';
export { DbAccessGrantStore } from './access-grant.store.js';
