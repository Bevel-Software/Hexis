import type { DbExecutor } from '../database/index.js';

/** What an access rule can name. */
export type PrincipalKind = 'person' | 'group' | 'role' | 'agent' | 'plugin' | 'everyone' | 'agents';

/**
 * How a principal is named: a person by their address, the two words
 * `everyone` and `agents` by themselves, everything else by its name.
 */
export type PrincipalKey =
  | { readonly kind: 'person'; readonly email: string }
  | { readonly kind: 'group' | 'role' | 'agent' | 'plugin'; readonly name: string }
  | { readonly kind: 'everyone' | 'agents' };

/** One principal as the `principals` table holds it. */
export interface PrincipalRecord {
  readonly id: string;
  readonly kind: PrincipalKind;
  /** The role, group, agent or plugin name, or the word itself; null for a person. */
  readonly name: string | null;
  /** A person's address, lowercased; null for everything else. */
  readonly email: string | null;
  /** The person's account, once linked. */
  readonly userId: string | null;
}

/**
 * The principals of the access index and who is in which group. An index
 * written from the rules files: it answers listing questions, and the access
 * engine's verdict stays the truth.
 */
export interface IPrincipalStore {
  /** The principal with this key, made on the first call. Calling again, or from two places at once, gives the same one. */
  ensure(key: PrincipalKey, tx?: DbExecutor): Promise<PrincipalRecord>;
  byId(id: string): Promise<PrincipalRecord | null>;
  /** The principal with this key, or null. Makes nothing. */
  find(key: PrincipalKey, tx?: DbExecutor): Promise<PrincipalRecord | null>;
  /** The people with these addresses, each made if it was not there. Answers their ids, in no order. */
  ensurePeople(emails: readonly string[], tx?: DbExecutor): Promise<string[]>;
  /** Every principal of one kind. */
  ofKind(kind: PrincipalKind, tx?: DbExecutor): Promise<PrincipalRecord[]>;
  /** Take a principal out, with its memberships on both sides and the rules that name it. */
  remove(principalId: string, tx?: DbExecutor): Promise<void>;
  /**
   * Take out every person who is in no role or group and whom no rule
   * names. A person is in the index only for those two reasons, so an
   * address nothing uses is not kept.
   */
  dropUnusedPeople(tx?: DbExecutor): Promise<void>;
  /** Say which account a principal is, or with null that it is none. */
  linkUser(principalId: string, userId: string | null, tx?: DbExecutor): Promise<void>;
  /** Make `memberIds` the members of a group, in place of the ones it had. */
  setMembers(groupId: string, memberIds: readonly string[], tx?: DbExecutor): Promise<void>;
  /** The direct members of a group. */
  membersOf(groupId: string): Promise<PrincipalRecord[]>;
  /** The groups a principal is in: directly, or with `transitive` also through other groups. */
  groupsOf(principalId: string, options?: { transitive?: boolean }): Promise<PrincipalRecord[]>;
}

export type AccessVerb = 'read' | 'write' | 'download' | 'owner';

/** One rule of a rules file: a principal may, or with `deny` may not, do `verb` on a node. */
export interface AccessGrant {
  /** The folder or file the rule is on. */
  readonly nodeId: string;
  readonly principalId: string;
  readonly verb: AccessVerb;
  readonly deny?: boolean;
}

export interface AccessGrantRecord {
  readonly id: string;
  readonly nodeId: string;
  readonly principalId: string;
  readonly verb: AccessVerb;
  readonly deny: boolean;
  /** The rules file the row was written from. */
  readonly sourceNodeId: string | null;
}

/** The rules of the access index, one row per (node, principal, verb). */
export interface IAccessGrantStore {
  /**
   * Make `grants` the rows written from one rules file, in place of the ones
   * it had, together or not at all. A grant another rules file already
   * states stays that file's.
   */
  replaceForSource(sourceNodeId: string, grants: readonly AccessGrant[], tx?: DbExecutor): Promise<void>;
  /** The rules on any of these nodes. */
  forNodes(nodeIds: readonly string[]): Promise<AccessGrantRecord[]>;
  /** The rules that name this principal. */
  forPrincipal(principalId: string): Promise<AccessGrantRecord[]>;
}
