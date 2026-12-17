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
  /** The name a person was granted under; null when none was given, and for everything else. */
  readonly displayName: string | null;
  /** The person's account, once linked. */
  readonly userId: string | null;
  /** The node the principal stands for: a role's, a group's, a plugin's folder. */
  readonly nodeId: string | null;
}

/** A role, a group or one of a plugin's permission groups, and the node it stands for. */
export interface NodePrincipal {
  readonly kind: 'group' | 'role' | 'plugin';
  readonly name: string;
  readonly nodeId: string;
}

/**
 * The principals and who is in which group. Roles, groups and their members
 * are written from the role and group nodes in the save of each
 * (`modules/roles-groups`).
 */
export interface IPrincipalStore {
  /** The principal with this key, made on the first call. Calling again, or from two places at once, gives the same one. */
  ensure(key: PrincipalKey, tx?: DbExecutor): Promise<PrincipalRecord>;
  /**
   * The principal that stands for a node, under the name it has now. It is
   * found by its node first, so a node that was renamed keeps its principal
   * and only the name changes. A principal of this kind and name that
   * stands for no node, or for another, is taken over. `by` is who made the
   * change; a rename is recorded.
   */
  ensureForNode(principal: NodePrincipal, by: string | null, tx?: DbExecutor): Promise<PrincipalRecord>;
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
   * names. A person is here only for those two reasons, so an address
   * nothing uses is not kept.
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

/** One rule as a word: a verb, granted or denied. */
export interface RuleWord {
  readonly verb: AccessVerb;
  readonly deny: boolean;
}

/** Where a rule stands: a path of a space (`''` is the space's root), the node of a kind (`Nodes/<Kind>`), or a live node by its id. */
export type RuleTarget =
  | { readonly spaceId: string; readonly path: string }
  | { readonly kind: string }
  | { readonly nodeId: string };

/** Who a rule names. A plugin's permission group is named by the plugin's id and the verb. */
export type RulePrincipal =
  | { readonly kind: 'person'; readonly email: string; readonly displayName?: string }
  | { readonly kind: 'role' | 'group'; readonly name: string }
  | { readonly kind: 'plugin'; readonly plugin: string; readonly verb: 'read' | 'write' | 'owner' }
  | { readonly kind: 'everyone' | 'agents' };

/** The node a rule stands on. */
export interface RuleNode {
  readonly id: string;
  /** `space` for a space's root, `folder`, `node-kind` for the node of a kind, anything else is a file. */
  readonly kind: string;
  /** The space the node is in; null for a space's own node and for the node of a kind. */
  readonly spaceId: string | null;
  /** The path inside the space; null for a space's own node and for the node of a kind. */
  readonly path: string | null;
  readonly name: string;
}

/** Who a rule names, as the model reads it. */
export interface RuleHolder {
  readonly kind: PrincipalKind;
  /** A role's, group's or plugin group's name; null for a person and the two words. */
  readonly name: string | null;
  readonly email: string | null;
  readonly displayName: string | null;
}

export interface StoredRule extends RuleWord {
  readonly node: RuleNode;
  readonly principal: RuleHolder;
}

/** A plugin: its id, and the folder that is the plugin. */
export interface PluginFolder {
  readonly plugin: string;
  readonly nodeId: string;
  readonly spaceId: string;
  readonly path: string;
}

/** Every rule on a live node, and every plugin whose folder is live. */
export interface AccessRulesSnapshot {
  readonly rules: readonly StoredRule[];
  readonly plugins: readonly PluginFolder[];
}

/** Who changes a rule: the account, and the bot's address when it acted as one. Both null for the platform itself. */
export interface RuleChangeBy {
  readonly userId: string | null;
  readonly bot?: string | null;
}

/** One change of what one principal holds on one node. */
export interface RuleEdit {
  readonly target: RuleTarget;
  readonly principal: RulePrincipal;
  /** The principal's rules on the node afterwards, given the ones it has now. */
  readonly next: (now: readonly RuleWord[]) => readonly RuleWord[];
  /** What the change is, for the record: `grant`, `revoke`, `deny`, `import`, `create`. */
  readonly action: string;
  readonly verb?: AccessVerb;
}

/**
 * What an edit did. `no-node`: nothing is at the target on the main branch.
 * `no-principal`: the role, group or plugin it names does not exist.
 */
export type RuleEditOutcome =
  | { readonly ok: true; readonly nodeId: string; readonly before: readonly RuleWord[]; readonly after: readonly RuleWord[] }
  | { readonly ok: false; readonly reason: 'no-node' | 'no-principal' };

/** The writes of one change to the rules. They land together or not at all. */
export interface RuleWriter {
  /** The transaction the writes run in, for a caller that writes other rows with them. Null for a store with no database. */
  readonly tx: DbExecutor | null;
  /** Change one principal's rules on one node, and record it. A change that changes nothing records nothing. */
  edit(edit: RuleEdit): Promise<RuleEditOutcome>;
  /** The node of the folder at `path` of a space, made empty when nothing is there yet. */
  reserveFolder(spaceId: string, path: string): Promise<string>;
  /**
   * Say that the folder at `target` is the plugin `plugin`: its three
   * permission groups are made, or renamed when the folder was a plugin
   * under another id. False when another folder is that plugin already.
   */
  setPlugin(target: { readonly spaceId: string; readonly path: string }, plugin: string): Promise<boolean>;
  /** Take every rule off the node at `target`. Recorded once per principal. */
  clear(target: RuleTarget): Promise<void>;
}

/** One record of a change to the rules. */
export interface AccessChangeRecord {
  readonly id: string;
  readonly at: Date;
  readonly actorUserId: string | null;
  readonly actorBot: string | null;
  readonly nodeId: string | null;
  readonly nodeLabel: string | null;
  readonly principalId: string | null;
  readonly principalKind: string;
  readonly principalName: string | null;
  readonly principalEmail: string | null;
  readonly action: string;
  readonly verb: string | null;
  /** The node's rules for the principal before and after, as words: `read`, `deny write`. */
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/** A rule as the record of changes spells it. */
export function ruleWordText(word: RuleWord): string {
  return word.deny ? `deny ${word.verb}` : word.verb;
}

/**
 * A principal as an `access.md` and the access tools spell it: `role/<Name>`,
 * `group/<Name>`, `plugin/<id>/<verb>`, `Name <email>`, `everyone` or
 * `Agents`. Null for a principal that has no such word (an agent's own row).
 */
export function ruleHolderText(holder: RuleHolder): string | null {
  switch (holder.kind) {
    case 'person':
      // One line, whatever the name holds.
      return holder.email ? `${holder.displayName?.replace(/\s+/g, ' ').trim() || holder.email.split('@')[0]} <${holder.email}>` : null;
    case 'role':
    case 'group':
    case 'plugin':
      return holder.name ? `${holder.kind}/${holder.name}` : null;
    case 'everyone':
      return 'everyone';
    case 'agents':
      return 'Agents';
    default:
      return null;
  }
}

/**
 * The access rules: rows that say who may do what on which node, and the
 * record of every change to them. The one place rules are kept.
 */
export interface IAccessRules {
  snapshot(): Promise<AccessRulesSnapshot>;
  /**
   * Change rules in one transaction. Answers what `fn` returned and the
   * nodes whose rules changed. Inside `outer`, the writes join that
   * transaction and land when it does.
   */
  write<T>(by: RuleChangeBy, fn: (writer: RuleWriter) => Promise<T>, outer?: DbExecutor): Promise<{ value: T; nodeIds: string[] }>;
  /** The node at a target, or null when nothing live is there. */
  nodeAt(target: RuleTarget): Promise<RuleNode | null>;
  /** The live node with this id, or null. */
  nodeById(nodeId: string): Promise<RuleNode | null>;
  /**
   * Take a person out: their principal, the rules that name them and their
   * memberships. Recorded once, without the address. Answers the nodes
   * whose rules changed.
   */
  erasePerson(email: string, by: RuleChangeBy): Promise<string[]>;
  /** How many rules name each role or group, by kind and name as written. */
  ruleCounts(): Promise<Array<{ kind: 'role' | 'group'; name: string; rules: number }>>;
  /** The changes, newest first: of one node, or of every node. */
  changes(filter: { nodeId?: string; limit: number }): Promise<AccessChangeRecord[]>;
}
