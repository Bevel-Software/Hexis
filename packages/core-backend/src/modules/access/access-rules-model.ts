/**
 * The access model of the deployment: the rules in the database, laid out
 * the way the verdict reads them (`access-resolver.ts`). One tree of scopes
 * per space, one per kind of node, and one index of principals for all.
 */
import { logger } from '../../shared/logging.js';
import type { IBotAddresses } from '../bots/index.js';
import {
  AGENTS_CANONICAL,
  EVERYONE_CANONICAL,
  EVERYONE_DISPLAY,
  GROUP_TOKEN_PREFIX,
  KNOWN_VERBS,
  PLUGIN_TOKEN_VERBS,
  ROLE_TOKEN_PREFIX,
  canonicalEmail,
  canonicalRoleName,
  mergeGroupsIntoRoles,
  pluginPrincipalKey,
  rolesIndexOf,
  synthesizePluginPrincipals,
  type GroupsIndex,
  type OwnEntries,
  type ParsedEntry,
  type PluginTokenVerb,
  type RolesIndex,
  type Verb,
} from '../access-model/index.js';
import {
  FOLDER_KIND,
  KIND_NODE_KIND,
  SPACE_KIND,
  type AccessRulesSnapshot,
  type PluginFolder,
  type RuleHolder,
  type RulePrincipal,
  type StoredRule,
} from '../access-index/index.js';
import type { NodeChain } from '../nodes/index.js';
import { activeGroups, type RolesGroupsSnapshot } from '../roles-groups/index.js';
import { roleKnown, type AccessModel, type FolderRules } from './access-resolver.js';

const log = logger('access');

/** Everything the verdict is judged from, as of one read of the rules and one state of the roles and groups. */
export interface RulesModel {
  /** The roles and groups this was built with. */
  readonly principals: RolesGroupsSnapshot;
  /** The principals with no rules: what questions about a person are answered from. */
  readonly base: AccessModel;
  /** The rules of each space that has some, by space id. A space with none reads from `base`. */
  readonly bySpace: ReadonlyMap<string, AccessModel>;
  /** The rules on the node of each kind that has some, at the top (`''`) of a tree of its own. */
  readonly byKind: ReadonlyMap<string, AccessModel>;
  /** The own rules of each node outside any space that has some, by node id. */
  readonly byNode: ReadonlyMap<string, OwnEntries>;
  /** Every plugin whose folder is live. */
  readonly plugins: readonly PluginFolder[];
  /** The name each person was granted under, by address. */
  readonly peopleNames: ReadonlyMap<string, string>;
}

/**
 * The principal index of the deployment's roles and groups: every role, with
 * the active groups merged in (`mergeGroupsIntoRoles`). A role or group whose
 * node could not be read has no members here and is still known, so a rule
 * that denies it still denies.
 */
export function principalIndexOf(principals: RolesGroupsSnapshot): RolesIndex {
  const index = rolesIndexOf(
    principals.roles.map((role) => ({ displayName: role.name, emails: role.members, groupRefs: role.groups })),
  );
  const groups: GroupsIndex = new Map();
  for (const group of activeGroups(principals)) {
    const canonical = canonicalRoleName(group.name);
    if (!groups.has(canonical)) groups.set(canonical, { displayName: group.name, emails: new Set(group.members) });
  }
  for (const warning of mergeGroupsIntoRoles(index, groups)) log.warn(warning);
  return index;
}

function emptyEntries(): Record<Verb, ParsedEntry[]> {
  const out = {} as Record<Verb, ParsedEntry[]>;
  for (const verb of KNOWN_VERBS) out[verb] = [];
  return out;
}

/** A plugin group's principal name is `<plugin>/<verb>`. */
function pluginKeyOf(name: string): string | null {
  const cut = name.lastIndexOf('/');
  if (cut <= 0) return null;
  const verb = name.slice(cut + 1);
  if (!(PLUGIN_TOKEN_VERBS as readonly string[]).includes(verb)) return null;
  return pluginPrincipalKey(name.slice(0, cut), verb as PluginTokenVerb);
}

/** One rule as the verdict reads it; null for a principal the verdict has no word for. */
function entryOf(holder: RuleHolder, deny: boolean): ParsedEntry | null {
  switch (holder.kind) {
    case 'person': {
      if (!holder.email) return null;
      const email = canonicalEmail(holder.email);
      return { kind: 'user', email, displayName: holder.displayName ?? email.split('@')[0]!, deny };
    }
    case 'role':
      return holder.name ? { kind: 'role', role: `${ROLE_TOKEN_PREFIX}${canonicalRoleName(holder.name)}`, displayRole: holder.name, deny } : null;
    case 'group':
      return holder.name ? { kind: 'role', role: `${GROUP_TOKEN_PREFIX}${canonicalRoleName(holder.name)}`, displayRole: holder.name, deny } : null;
    case 'plugin': {
      const key = holder.name ? pluginKeyOf(holder.name) : null;
      return key ? { kind: 'role', role: key, displayRole: key, deny } : null;
    }
    case 'everyone':
      return { kind: 'role', role: EVERYONE_CANONICAL, displayRole: EVERYONE_DISPLAY, deny };
    case 'agents':
      return { kind: 'role', role: AGENTS_CANONICAL, displayRole: 'Agents', deny };
    default:
      return null;
  }
}

/** The token the verdict knows a principal by, as the Share dialog names it. */
export function tokenOfPrincipal(principal: Exclude<RulePrincipal, { kind: 'person' }>): string {
  switch (principal.kind) {
    case 'role':
      return `${ROLE_TOKEN_PREFIX}${canonicalRoleName(principal.name)}`;
    case 'group':
      return `${GROUP_TOKEN_PREFIX}${canonicalRoleName(principal.name)}`;
    case 'plugin':
      return pluginPrincipalKey(principal.plugin, principal.verb);
    case 'everyone':
      return EVERYONE_CANONICAL;
    case 'agents':
      return AGENTS_CANONICAL;
  }
}

interface Tree {
  readonly folders: Map<string, FolderRules>;
  readonly own: Map<string, OwnEntries>;
}

function treeOf(trees: Map<string, Tree>, key: string): Tree {
  let tree = trees.get(key);
  if (!tree) {
    tree = { folders: new Map(), own: new Map() };
    trees.set(key, tree);
  }
  return tree;
}

function place(
  rule: StoredRule,
  spaces: Map<string, Tree>,
  kinds: Map<string, Tree>,
  outside: Map<string, OwnEntries>,
): Record<Verb, ParsedEntry[]> {
  const node = rule.node;
  if (node.kind === KIND_NODE_KIND) return folderEntries(treeOf(kinds, node.name), '');
  if (node.kind === SPACE_KIND) return folderEntries(treeOf(spaces, node.id), '');
  if (node.spaceId === null || node.path === null) return ownEntries(outside, node.id);
  const tree = treeOf(spaces, node.spaceId);
  if (node.kind === FOLDER_KIND) return folderEntries(tree, node.path);
  return ownEntries(tree.own, node.path);
}

function ownEntries(held: Map<string, OwnEntries>, key: string): OwnEntries {
  let own = held.get(key);
  if (!own) {
    own = emptyEntries();
    held.set(key, own);
  }
  return own;
}

function folderEntries(tree: Tree, dir: string): Record<Verb, ParsedEntry[]> {
  let folder = tree.folders.get(dir);
  if (!folder) {
    folder = { dir, entries: emptyEntries() };
    tree.folders.set(dir, folder);
  }
  return folder.entries;
}

/**
 * Build the model. A rule that names a role, a group or a plugin that is not
 * there (a group of the source that is not active, a plugin whose folder is
 * gone) is left out, as a rule that names nothing: it neither grants nor
 * denies.
 */
export function buildRulesModel(
  snapshot: AccessRulesSnapshot,
  principals: RolesGroupsSnapshot,
  deploymentOwners: ReadonlySet<string>,
  bots: IBotAddresses,
): RulesModel {
  const roles = principalIndexOf(principals);
  const spaces = new Map<string, Tree>();
  const kinds = new Map<string, Tree>();
  const outside = new Map<string, OwnEntries>();
  const peopleNames = new Map<string, string>();

  for (const rule of snapshot.rules) {
    const entry = entryOf(rule.principal, rule.deny);
    if (!entry) continue;
    place(rule, spaces, kinds, outside)[rule.verb].push(entry);
    if (entry.kind === 'user' && rule.principal.displayName && !peopleNames.has(entry.email)) {
      peopleNames.set(entry.email, rule.principal.displayName);
    }
  }

  // Plugin principals, after the groups are merged (their rosters expand
  // through the finished index) and before the sweep below (a rule naming
  // one counts as known).
  synthesizePluginPrincipals(
    roles,
    snapshot.plugins.map((plugin) => ({
      slug: plugin.plugin,
      dir: plugin.path,
      spaceId: plugin.spaceId,
      entries: spaces.get(plugin.spaceId)?.folders.get(plugin.path)?.entries,
    })),
  );

  const known = (entry: ParsedEntry): boolean => entry.kind === 'user' || roleKnown(roles, entry.role);
  const sweep = (entries: Record<Verb, ParsedEntry[]>): void => {
    for (const verb of KNOWN_VERBS) entries[verb] = entries[verb].filter(known);
  };
  const modelOf = (tree: Tree): AccessModel => {
    for (const folder of tree.folders.values()) sweep(folder.entries);
    for (const own of tree.own.values()) sweep(own);
    return { roles, accessFilesByDir: tree.folders, ownByPath: tree.own, deploymentOwners, bots };
  };

  const bySpace = new Map<string, AccessModel>();
  for (const [id, tree] of spaces) bySpace.set(id, modelOf(tree));
  const byKind = new Map<string, AccessModel>();
  for (const [kind, tree] of kinds) byKind.set(kind, modelOf(tree));
  for (const own of outside.values()) sweep(own);

  return {
    principals,
    base: { roles, accessFilesByDir: new Map(), ownByPath: new Map(), deploymentOwners, bots },
    bySpace,
    byKind,
    byNode: outside,
    plugins: snapshot.plugins,
    peopleNames,
  };
}

/**
 * `chain` as a tree of its own, for the one verdict every path gets: the
 * rules of the kind at the top, then each node a folder in the one before,
 * the last one a file. The nodes start one folder down, because what stands
 * directly in the top is under the Admin floor, and a node's own rules may
 * keep an Admin out (a private run is its starter's alone).
 */
export function chainSide(rules: RulesModel, chain: NodeChain): { model: AccessModel; path: string; own: OwnEntries | null } {
  const top = rules.byKind.get(chain.kind)?.accessFilesByDir.get('');
  const folders = new Map<string, FolderRules>(top ? [['', top]] : []);
  let dir = 'nodes';
  for (const [i, id] of chain.nodeIds.slice(0, -1).entries()) {
    dir = `${dir}/${i}`;
    const entries = rules.byNode.get(id);
    if (entries) folders.set(dir, { dir, entries });
  }
  return {
    model: { ...rules.base, accessFilesByDir: folders },
    path: `${dir}/node`,
    own: rules.byNode.get(chain.nodeIds[chain.nodeIds.length - 1] ?? '') ?? null,
  };
}
