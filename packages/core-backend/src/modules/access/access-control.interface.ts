/**
 * The access-control contract. The rules are rows in the database: each says
 * that one principal holds, or is denied, one verb on one node. They are the
 * same on every branch. A path is looked up by the workspace it was asked in
 * (which names the repository) and the path from that repository's root; a
 * draft's path is judged by the rules of the node at that path on the main
 * branch, and where there is none yet, by the folders above it.
 */

import type { NodeChain } from '../nodes/index.js';
import type { AccessDeclaration } from './access-declarations.js';

/**
 * One place a principal is named for a verb. `direct`: a rule on the target
 * itself. `ancestor`: a rule on a folder above it, at `path` (from the
 * repository's root; `''` is the top of the space).
 *
 * Only a principal a rule names has sources. A person who holds the verb
 * through a group, a role or `everyone` has none of their own.
 */
export type GrantSource =
  | { kind: 'direct' }
  | { kind: 'ancestor'; path: string };

/**
 * Every scope that grants a principal one verb, closest first: `[0]` is the
 * one that decides, the rest also grant it. Never empty.
 */
export type VerbSources = GrantSource[];

/** Whether the target is a folder or a file. */
export type AccessTargetKind = 'folder' | 'file';

/** A principal as the resolver names it: a person, or the token of a role, group, plugin group or built-in. */
export type GrantPrincipal =
  | { kind: 'user'; email: string }
  | { kind: 'role'; role: string };

/** One collective principal in a list of holders, with what it is. */
export type ResolvedPrincipal = { name: string; kind: 'role' | 'group' | 'plugin' };

/**
 * The holders of one verb at one path: the collectives with their kind, the
 * same names with the kind left out, and the people granted by address.
 */
export type HolderList = {
  principals?: ResolvedPrincipal[];
  roles: string[];
  users: { name: string; email: string }[];
};

/** Who can open and who can edit one path. */
export type PathHolders = { read: HolderList; write: HolderList };

/** One path's holders where it is now and where a move would put it. */
export type ProspectiveHolders = { before: PathHolders; after: PathHolders };

/** One principal that loses or gains one verb in a move. A person is named by their address when they have no display name. */
export type HolderChange = {
  kind: 'group' | 'role' | 'plugin' | 'person';
  name: string;
  email?: string;
  verb: 'read' | 'write';
};

/** Who loses and who gains opening or editing in a move. */
export type HolderChanges = { lose: HolderChange[]; gain: HolderChange[] };

/** One caller's own verdict per verb on one path. */
export type PathVerbs = { read: boolean; write: boolean; download: boolean; owner: boolean };

/** Per verb, where a principal's grant comes from. Only verbs the principal is named for appear. */
export type GrantSources = Partial<Record<'read' | 'write' | 'download' | 'owner', VerbSources>>;

/** One place a principal is denied a verb: the mirror of {@link GrantSource}. */
export type DenialSource = GrantSource;

/**
 * Per verb, every scope that denies a principal, closest first, up to a
 * closer grant of its own (which makes a farther denial dead). Kept apart
 * from {@link GrantSources} so no reader takes a denial for a grant.
 */
export type DenialSources = Partial<
  Record<'read' | 'write' | 'download' | 'owner', DenialSource[]>
>;

/**
 * Where one verdict was decided: the rules of a folder (`''` is the top of
 * the space) or a file's own rules. `inherited` is true when that place is a
 * folder above the target.
 */
export type AccessDecisionSource = {
  kind: 'folder' | 'file';
  path: string;
  inherited: boolean;
};

/**
 * One caller's verdict on one verb, with its reason. `source` is null when
 * no rule decided it. `via` names the tier that matched and `principal` the
 * name it matched on. `admin-floor` is Admin's write at the top of a space,
 * and the read that write implies, which no rule there can take away.
 */
export interface AccessDecision {
  allowed: boolean;
  source: AccessDecisionSource | null;
  via:
    | 'person'
    | 'group'
    | 'role'
    | 'plugin'
    | 'everyone'
    | 'admin-floor'
    | 'default-deny';
  principal: string | null;
}

/** One path's holders of a verb, with the addresses they expand to. */
export interface EligibleHoldersOfPath {
  roles: string[];
  users: { name: string; email: string }[];
  /** Members of the roles and groups, and the people granted by address, who hold the verb. */
  emails: Set<string>;
  /** Named people who do not hold the verb here: what to take away from a grant to `everyone`. */
  excludedEmails?: Set<string>;
}

export interface IAccessControl {
  /** Whether `email` is a bot's address. A bot holds no role and is no admin. */
  isBot(email: string): boolean;

  canWrite(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean>;

  /**
   * Whether `userEmail` may read `relativePath`. Default deny: a path no rule
   * grants is not readable. A grant of `write`, `download` or `owner` confers
   * `read`.
   */
  canRead(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean>;

  canReadBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>>;

  /**
   * What being in `group` confers on each path: the group's own key, every
   * role that lists it, every plugin group it is part of, and what everyone
   * holds. Null when no such group exists.
   */
  canReadAsGroupBatch(workspaceId: string, group: string, relativePaths: string[]): Promise<Map<string, boolean> | null>;

  /** What a signed-in person in no group and no role reads on each path. */
  canReadAsEveryoneBatch(workspaceId: string, relativePaths: string[]): Promise<Map<string, boolean>>;

  /** The names of the active groups `userEmail` is a direct member of. */
  groupsOfUser(userEmail: string): Promise<string[]>;

  /** Which of `groups` `userEmail` may see: all for an admin, their own for anyone else. */
  visibleGroups(userEmail: string, groups: readonly string[]): Promise<string[]>;

  canWriteBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>>;

  /** `download` is its own verb: `write` does not confer it, `owner` does. */
  canDownload(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean>;

  canDownloadBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>>;

  /** Whether `userEmail` is an owner of the path. `write` and `download` do not confer it. */
  canOwner(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean>;

  canOwnerBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>>;

  /**
   * Whether `userEmail` holds `verb` on the nodes of a kind (`Nodes/<Kind>`):
   * the rules that stand on the node of the kind. Admin holds write and read
   * there whatever the rules say.
   */
  canOnKind(userEmail: string, kind: string, verb: 'read' | 'write' | 'download' | 'owner'): Promise<boolean>;

  /**
   * Whether `userEmail` holds `verb` on each node outside any space, in the
   * order asked: its own rules first, then those of the nodes it follows,
   * then those of the kind. The nearest one that says anything of the person
   * decides. Admin holds write and read through the kind, unless a nearer
   * rule keeps them out.
   */
  canOnNodes(userEmail: string, verb: 'read' | 'write' | 'download' | 'owner', chains: readonly NodeChain[]): Promise<boolean[]>;

  /** Who holds `verb` on a node outside any space, judged as `canOnNodes` judges it. */
  holdersOnNode(verb: 'read' | 'write' | 'download' | 'owner', chain: NodeChain): Promise<HolderList>;

  /**
   * Whether `userEmail` may read a node, named by the node and not by a
   * path of a workspace: a space's own node, a folder, a file, or the node
   * of a kind. False for a node in no live space.
   */
  canReadNode(
    userEmail: string,
    node: { id: string; kind: string; spaceId: string | null; path: string | null; name: string },
  ): Promise<boolean>;

  /**
   * Whether the rules of a space let `userEmail` read anything in it: its
   * top, or a folder or file that has rules of its own. Asked before the
   * files of many spaces are looked at. An Admin's own access counts in any
   * space but a personal one, as for every other read.
   */
  readsWithin(userEmail: string, spaceId: string): Promise<boolean>;

  eligibleOwners(workspaceId: string, relativePath: string): Promise<HolderList>;

  /** The holders of `write`: who can approve a change to the path. Owners are included. */
  eligibleWriters(workspaceId: string, relativePath: string): Promise<HolderList>;

  /**
   * Who can see the path. `restricted` is false only when everyone signed in
   * can read it. `publicVia` names the plugin groups everyone holds that are
   * granted read here.
   */
  eligibleReaders(workspaceId: string, relativePath: string): Promise<HolderList & { restricted: boolean; publicVia?: string[] }>;

  eligibleDownloaders(workspaceId: string, relativePath: string): Promise<HolderList>;

  /**
   * Who can open and edit one file or folder where it is, and where a move
   * would put it. The rules on the moved nodes go with them; the rules of
   * the old folders above stay behind and the new folders' apply. Writes
   * nothing.
   */
  prospectiveHolders(workspaceId: string, fromPath: string, toPath: string): Promise<ProspectiveHolders>;

  /** Who loses and who gains `read` or `write` if a move puts `fromPath` at `toPath`. Writes nothing. */
  prospectiveHolderChanges(workspaceId: string, fromPath: string, toPath: string): Promise<HolderChanges>;

  /**
   * The caller's own verbs at `toPath` once `fromPath` has been moved there,
   * or copied there (`sourceRemains`). A move keeps the rules on the moved
   * nodes. A copy makes new nodes with no rules, so it is judged by the
   * folders it lands under. Preview only: it never decides whether an
   * operation may run.
   */
  previewAccessAfterRelocation(
    workspaceId: string,
    userEmail: string,
    fromPath: string,
    toPath: string,
    opts?: { sourceRemains?: boolean },
  ): Promise<PathVerbs>;

  /**
   * The addresses that could approve a change to the path: members of the
   * roles and groups granted write, and people granted it by address, less
   * anyone denied. A grant to `everyone` cannot be listed.
   */
  eligibleWriterEmails(workspaceId: string, relativePath: string): Promise<Map<string, { name: string; email: string }>>;

  eligibleOwnerEmails(workspaceId: string, relativePath: string): Promise<Map<string, { name: string; email: string }>>;

  /** The holders of `write` per path, with the addresses they expand to. */
  eligibleWritersForPaths(workspaceId: string, relativePaths: string[]): Promise<Map<string, EligibleHoldersOfPath>>;

  /** The holders of `owner` per path. The Admin floor confers write and read, never owner. */
  eligibleOwnersForPaths(workspaceId: string, relativePaths: string[]): Promise<Map<string, EligibleHoldersOfPath>>;

  /**
   * Where a principal's access on a target comes from, per verb.
   * `tokenMatch: 'exact'` counts only the token exactly as given; otherwise
   * a name also matches its `role/` or `group/` spelling.
   */
  grantSources(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
    principal: GrantPrincipal,
    opts?: { tokenMatch?: 'exact' | 'name' },
  ): Promise<GrantSources>;

  /** Where a principal is denied, per verb. Optional so test doubles stay small; the service has it. */
  denialSources?(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
    principal: GrantPrincipal,
    opts?: { tokenMatch?: 'exact' | 'name' },
  ): Promise<DenialSources>;

  /** Every principal denied some verb by a rule on the target itself. */
  locallyDeniedPrincipals?(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
  ): Promise<{ principals: ResolvedPrincipal[]; users: { name: string; email: string }[] }>;

  /** The caller's verdict on each verb and what decided it, by the same walk the gates run. */
  explainAccess?(
    workspaceId: string,
    userEmail: string,
    kind: AccessTargetKind,
    relativePath: string,
  ): Promise<Record<'read' | 'write' | 'download' | 'owner', AccessDecision>>;

  /**
   * What the rules on a folder itself say, leaving out the folders above.
   * `isPrivate`: read is denied to everyone and every grant that confers
   * read names a person. `ownerEmails`: the people granted `owner` by
   * address. `readerEmails`: the people a grant that confers read names.
   */
  ownFolderRules(workspaceId: string, folder: string): Promise<{ isPrivate: boolean; ownerEmails: string[]; readerEmails: string[] }>;

  /** The rules that stand on the folders and files below `folder`, by path. They report; they judge nothing. */
  rulesUnder(workspaceId: string, folder: string): Promise<AccessDeclaration[]>;

  /**
   * Say that the rules of these nodes changed. Every writer of a rule calls
   * it once its rows are saved. Every server-worker reads the rules again
   * before its next answer, and whoever listens ({@link onRulesChanged}) is
   * told.
   */
  rulesChanged(nodeIds: readonly string[]): void;

  /** Be told, on the worker where a writer reported it, which nodes' rules changed. */
  onRulesChanged(listener: (nodeIds: readonly string[]) => void): void;

  /**
   * Say that nodes on the main branch moved, went or arrived, so paths may
   * lead to other rules now. The node projection calls it, and so does a
   * change to a space's files that removes, moves or brings back a file or
   * folder, as soon as it is saved.
   */
  nodesChanged(): void;

  /**
   * The principals a rule can name, for the Share dialog: the roles (with
   * `everyone`), the active groups, the plugins of this workspace's
   * repository with their folders, and the people the roles, groups and
   * rules name.
   */
  /** The roles, groups and named people of the deployment: the same in every repository. */
  principals(): Promise<{ roles: string[]; groups: string[]; people: { name: string; email: string }[] }>;
  kbPrincipals(workspaceId: string): Promise<{
    roles: string[];
    groups: string[];
    plugins: { name: string; folder: string }[];
    people: { name: string; email: string }[];
  }>;

  /** The address with this hash among the people the roles, groups and rules name, or null. */
  findEmailByHash(workspaceId: string, hash: string): Promise<{ email: string; displayName: string } | null>;

  /**
   * Whether `userEmail` is an admin of the deployment: a member of the Admin
   * role, directly or through a group, or a deployment owner. A bot is never
   * one.
   */
  isAdmin(userEmail: string): Promise<boolean>;

  /** Every address {@link isAdmin} answers true for, each once. */
  adminEmails(): Promise<string[]>;
}
