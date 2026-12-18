import { isPersonalPluginFolder } from '@bevel-software/platform-shared';
import { BranchNotFoundError } from '../../shared/domain-errors.js';
import { hashEmail } from '../../shared/email-identity.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import type { ISignal } from '../../contracts/state/index.js';
import type { IBotAddresses } from '../bots/index.js';
import { KIND_NODE_KIND, SPACE_KIND, type IAccessRules, type RuleNode } from '../access-index/index.js';
import {
  EVERYONE_CANONICAL,
  EVERYONE_DISPLAY,
  GROUP_TOKEN_PREFIX,
  KNOWN_VERBS,
  ROLE_TOKEN_PREFIX,
  canonicalEmail,
  sourceVerbsFor,
  type OwnEntries,
  type ParsedEntry,
  type Verb,
} from '../access-model/index.js';
import type { NodeChain } from '../nodes/index.js';
import type { IRolesGroupsSource } from '../roles-groups/index.js';
import { spaceHolding, type SpaceView } from '../spaces/index.js';
import type {
  AccessDecision,
  AccessTargetKind,
  DenialSource,
  DenialSources,
  EligibleHoldersOfPath,
  GrantPrincipal,
  GrantSource,
  GrantSources,
  HolderChange,
  HolderChanges,
  HolderList,
  IAccessControl,
  PathHolders,
  PathVerbs,
  ProspectiveHolders,
  ResolvedPrincipal,
} from './access-control.interface.js';
import {
  ADMIN_ROLE_KEY,
  NO_KEYS,
  decidePermissionResolved,
  eligibleHolderEmailsResolved,
  eligibleHoldersResolved,
  explainDecision,
  hasPermissionForKeys,
  hasPermissionResolved,
  holderChangesFor,
  ineligibleNamedEmailsResolved,
  isAdminEmail,
  principalKeysOfGroup,
  readersResolved,
  resolveDenialSourcesForVerb,
  resolveGrantSourcesForVerb,
  roleKnown,
  withMovedRules,
  type AccessModel,
  type MoveSide,
} from './access-resolver.js';
import { buildRulesModel, chainSide, type RulesModel } from './access-rules-model.js';
import { declarationsUnder, type AccessDeclaration } from './access-declarations.js';
import { rolesWithCapability, type Capability } from './capability-registry.js';

/** The address book of a deployment without bots: nobody is one. */
const NO_BOTS: IBotAddresses = {
  isBot: () => false,
  domain: () => '',
};

export interface AccessControlDeps {
  /** The rules, as the database holds them. */
  readonly rules: Pick<IAccessRules, 'snapshot'>;
  /** The deployment's roles and groups, as they stand now. */
  readonly principals: IRolesGroupsSource;
  /** Every live space, as this worker knows them. */
  readonly spaces: () => readonly SpaceView[];
  /** Addresses that count as Admin whoever the Admin role names: `ADMIN_EMAIL`. */
  readonly deploymentOwners?: readonly string[];
  /** The deployment's signal, so a change of the rules reaches every server-worker. */
  readonly signal?: ISignal;
  /** Which addresses are bots'. Without it every bot reads as a person. */
  readonly bots?: IBotAddresses;
}

/** Where a path of a repository is judged. */
interface Place {
  /** The space that holds the path; null for a path in no space. */
  readonly space: SpaceView | null;
  readonly model: AccessModel;
  /** The path inside the space; the repository path when in no space. */
  readonly path: string;
  /** A path of the space, as a path of the repository. */
  outward(spacePath: string): string;
}

function join(folder: string, rest: string): string {
  return folder === '' ? rest : rest === '' ? folder : `${folder}/${rest}`;
}

function closeness(source: DenialSource): number {
  return source.kind === 'direct' ? Number.MAX_SAFE_INTEGER : source.path.length;
}

/**
 * Answers who may do what, from the rules in the database. The rules are the
 * same on every branch: a workspace only says which repository a path is in.
 *
 * A path in no space has no rules. An admin reads and writes it. Anyone else
 * reads it only when it is a folder above a space they can read, and holds
 * nothing else there.
 */
export class AccessControlService implements IAccessControl {
  private readonly deploymentOwners: ReadonlySet<string>;
  private readonly bots: IBotAddresses;
  private readonly changed: InvalidationRelay<null>;
  /** This worker's reading of the rules; null until asked, and after any change. */
  private model: Promise<RulesModel> | null = null;
  // eslint-disable-next-line bevel/no-worker-local-state -- callbacks into this worker's own services
  private readonly listeners = new Set<(nodeIds: readonly string[]) => void>();

  constructor(private readonly deps: AccessControlDeps) {
    this.deploymentOwners = new Set((deps.deploymentOwners ?? []).filter(Boolean).map((e) => canonicalEmail(e)));
    this.bots = deps.bots ?? NO_BOTS;
    const drop = (): void => {
      this.model = null;
    };
    this.changed = new InvalidationRelay<null>(deps.signal, { name: 'access-rules-changed' }, drop, drop);
  }

  rulesChanged(nodeIds: readonly string[]): void {
    this.model = null;
    this.changed.announce(null);
    for (const listener of this.listeners) listener(nodeIds);
  }

  onRulesChanged(listener: (nodeIds: readonly string[]) => void): void {
    this.listeners.add(listener);
  }

  nodesChanged(): void {
    this.model = null;
    this.changed.announce(null);
  }

  /** The rules as they stand, read again when they, the nodes or the roles and groups changed. */
  private async rules(): Promise<RulesModel> {
    const principals = await this.deps.principals.current();
    const held = this.model;
    if (held) {
      const model = await held;
      if (model.principals.stamp === principals.stamp) return model;
      if (this.model !== held) return this.rules();
    }
    const building = this.deps.rules
      .snapshot()
      .then((snapshot) => buildRulesModel(snapshot, principals, this.deploymentOwners, this.bots));
    this.model = building;
    // A read that failed is not kept: the next question reads again.
    building.catch(() => {
      if (this.model === building) this.model = null;
    });
    return building;
  }

  /** The tree of a personal space: the same rules, with no Admin floor. Kept per tree, so a batch makes it once. */
  private readonly floorless = new WeakMap<AccessModel, AccessModel>();
  private withoutFloor(model: AccessModel): AccessModel {
    let made = this.floorless.get(model);
    if (!made) {
      made = { ...model, noAdminFloor: true };
      this.floorless.set(model, made);
    }
    return made;
  }

  private placeOf(rules: RulesModel, repositoryKey: string, relativePath: string): Place {
    const space = spaceHolding(this.deps.spaces(), repositoryKey, relativePath);
    // A space kept in the database is its own home (`homeKeyOf`), and its
    // one branch is named after it (`~` and that key). One that is not there
    // is nobody's to read, an Admin's neither: the question fails as opening
    // its branch does, deleted or never made, and every caller's failure is
    // the closed answer.
    if (!space && repositoryKey.startsWith('~')) throw new BranchNotFoundError(`~${repositoryKey}`);
    if (!space) return { space: null, model: rules.base, path: relativePath, outward: (p) => p };
    const path =
      space.folder === '' ? relativePath : relativePath === space.folder ? '' : relativePath.slice(space.folder.length + 1);
    const model = rules.bySpace.get(space.id) ?? rules.base;
    return {
      space,
      model: space.kind === 'personal' ? this.withoutFloor(model) : model,
      path,
      outward: (p) => join(space.folder, p),
    };
  }

  private async place(workspaceId: string, relativePath: string): Promise<{ rules: RulesModel; at: Place }> {
    const rules = await this.rules();
    return { rules, at: this.placeOf(rules, repositoryKeyOfWorkspaceId(workspaceId), relativePath) };
  }

  private ownOf(at: Place): OwnEntries | null {
    return at.model.ownByPath.get(at.path) ?? null;
  }

  /**
   * The verdict on a path in no space. `admin` reads and writes. Anyone reads
   * a folder above a space whose top `asks` true.
   */
  private outside(
    rules: RulesModel,
    repositoryKey: string,
    relativePath: string,
    verb: Verb,
    admin: boolean,
    asks: (model: AccessModel) => boolean,
  ): boolean {
    if (admin && (verb === 'read' || verb === 'write')) return true;
    if (verb !== 'read') return false;
    for (const space of this.deps.spaces()) {
      if (space.repositoryKey !== repositoryKey) continue;
      const below = relativePath === '' || space.folder.startsWith(`${relativePath}/`);
      if (below && asks(rules.bySpace.get(space.id) ?? rules.base)) return true;
    }
    return false;
  }

  private allowed(rules: RulesModel, repositoryKey: string, userEmail: string, verb: Verb, relativePath: string): boolean {
    const at = this.placeOf(rules, repositoryKey, relativePath);
    if (at.space) return hasPermissionResolved(at.model, verb, userEmail, at.path, this.ownOf(at));
    const email = canonicalEmail(userEmail);
    return this.outside(rules, repositoryKey, relativePath, verb, isAdminEmail(rules.base, email), (model) =>
      hasPermissionResolved(model, 'read', userEmail, '', null),
    );
  }

  private allowedForKeys(rules: RulesModel, repositoryKey: string, keys: ReadonlySet<string>, relativePath: string): boolean {
    const at = this.placeOf(rules, repositoryKey, relativePath);
    if (at.space) return hasPermissionForKeys(at.model, 'read', keys, at.path, this.ownOf(at));
    return this.outside(rules, repositoryKey, relativePath, 'read', false, (model) =>
      hasPermissionForKeys(model, 'read', keys, '', null),
    );
  }

  private async one(workspaceId: string, userEmail: string, verb: Verb, relativePath: string): Promise<boolean> {
    return this.allowed(await this.rules(), repositoryKeyOfWorkspaceId(workspaceId), userEmail, verb, relativePath);
  }

  private async batch(workspaceId: string, userEmail: string, verb: Verb, relativePaths: string[]): Promise<Map<string, boolean>> {
    const rules = await this.rules();
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const result = new Map<string, boolean>();
    // A path with no rules of its own has the verdict of the folder it is
    // in: the scopes that decide it are the folder's. So a folder of many
    // files is judged once.
    const byFolder = new Map<AccessModel, Map<string, boolean>>();
    for (const p of relativePaths) {
      const at = this.placeOf(rules, repositoryKey, p);
      const ruled = at.path === '' || at.model.ownByPath.has(at.path) || at.model.accessFilesByDir.has(at.path);
      // A path not in its one form (`a//b`) is judged by itself, which reads it part by part.
      if (!at.space || ruled || at.path.includes('//')) {
        result.set(p, this.allowed(rules, repositoryKey, userEmail, verb, p));
        continue;
      }
      const folder = at.path.slice(0, Math.max(0, at.path.lastIndexOf('/')));
      let folders = byFolder.get(at.model);
      if (!folders) byFolder.set(at.model, (folders = new Map()));
      let verdict = folders.get(folder);
      if (verdict === undefined) {
        verdict = hasPermissionResolved(at.model, verb, userEmail, folder, null);
        folders.set(folder, verdict);
      }
      result.set(p, verdict);
    }
    return result;
  }

  canWrite(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean> {
    return this.one(workspaceId, userEmail, 'write', relativePath);
  }

  canRead(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean> {
    return this.one(workspaceId, userEmail, 'read', relativePath);
  }

  canDownload(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean> {
    return this.one(workspaceId, userEmail, 'download', relativePath);
  }

  canOwner(workspaceId: string, userEmail: string, relativePath: string): Promise<boolean> {
    return this.one(workspaceId, userEmail, 'owner', relativePath);
  }

  canReadBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>> {
    return this.batch(workspaceId, userEmail, 'read', relativePaths);
  }

  canWriteBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>> {
    return this.batch(workspaceId, userEmail, 'write', relativePaths);
  }

  canDownloadBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>> {
    return this.batch(workspaceId, userEmail, 'download', relativePaths);
  }

  canOwnerBatch(workspaceId: string, userEmail: string, relativePaths: string[]): Promise<Map<string, boolean>> {
    return this.batch(workspaceId, userEmail, 'owner', relativePaths);
  }

  async canReadAsGroupBatch(workspaceId: string, group: string, relativePaths: string[]): Promise<Map<string, boolean> | null> {
    const rules = await this.rules();
    const keys = principalKeysOfGroup(rules.base, group);
    if (keys === null) return null;
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const result = new Map<string, boolean>();
    for (const p of relativePaths) result.set(p, this.allowedForKeys(rules, repositoryKey, keys, p));
    return result;
  }

  async canReadAsEveryoneBatch(workspaceId: string, relativePaths: string[]): Promise<Map<string, boolean>> {
    const rules = await this.rules();
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const result = new Map<string, boolean>();
    // No keys at all: the walk falls through to what each scope says of everyone.
    for (const p of relativePaths) result.set(p, this.allowedForKeys(rules, repositoryKey, NO_KEYS, p));
    return result;
  }

  async readsWithin(userEmail: string, spaceId: string): Promise<boolean> {
    const rules = await this.rules();
    const space = this.deps.spaces().find((candidate) => candidate.id === spaceId);
    if (!space) return false;
    const held = rules.bySpace.get(space.id) ?? rules.base;
    const model = space.kind === 'personal' ? this.withoutFloor(held) : held;
    for (const path of new Set(['', ...model.accessFilesByDir.keys(), ...model.ownByPath.keys()])) {
      if (hasPermissionResolved(model, 'read', userEmail, path, model.ownByPath.get(path) ?? null)) return true;
    }
    return false;
  }

  async canReadNode(userEmail: string, node: Pick<RuleNode, 'id' | 'kind' | 'spaceId' | 'path' | 'name'>): Promise<boolean> {
    if (node.kind === KIND_NODE_KIND) return this.canOnKind(userEmail, node.name, 'read');
    const rules = await this.rules();
    const spaceId = node.kind === SPACE_KIND ? node.id : node.spaceId;
    const space = this.deps.spaces().find((candidate) => candidate.id === spaceId);
    if (!space) return false;
    const held = rules.bySpace.get(space.id) ?? rules.base;
    const model = space.kind === 'personal' ? this.withoutFloor(held) : held;
    const path = node.path ?? '';
    return hasPermissionResolved(model, 'read', userEmail, path, model.ownByPath.get(path) ?? null);
  }

  async canOnKind(userEmail: string, kind: string, verb: Verb): Promise<boolean> {
    const rules = await this.rules();
    // The node of a kind is the top of a tree of its own, so the Admin floor holds there.
    return hasPermissionResolved(rules.byKind.get(kind) ?? rules.base, verb, userEmail, '', null);
  }

  async canOnNodes(userEmail: string, verb: Verb, chains: readonly NodeChain[]): Promise<boolean[]> {
    const rules = await this.rules();
    return chains.map((chain) => {
      const { model, path, own } = chainSide(rules, chain);
      return hasPermissionResolved(model, verb, userEmail, path, own);
    });
  }

  async holdersOnNode(verb: Verb, chain: NodeChain): Promise<Required<HolderList>> {
    const { model, path, own } = chainSide(await this.rules(), chain);
    return eligibleHoldersResolved(model, verb, path, own);
  }

  async groupsOfUser(userEmail: string): Promise<string[]> {
    const { base } = await this.rules();
    const email = canonicalEmail(userEmail);
    const names: string[] = [];
    // Each group once, through its `group/` key.
    for (const [key, principal] of base.roles.byCanonical) {
      if (!key.startsWith(GROUP_TOKEN_PREFIX)) continue;
      if (principal.kind === 'group' && principal.emails.has(email)) names.push(principal.displayName);
    }
    return names;
  }

  async visibleGroups(userEmail: string, groups: readonly string[]): Promise<string[]> {
    if (groups.length === 0) return [];
    if (await this.isAdmin(userEmail)) return [...groups];
    const mine = new Set(await this.groupsOfUser(userEmail));
    return groups.filter((g) => mine.has(g));
  }

  private async holders(workspaceId: string, verb: Verb, relativePath: string): Promise<Required<HolderList>> {
    const { at } = await this.place(workspaceId, relativePath);
    if (!at.space) return { principals: [], roles: [], users: [] };
    return eligibleHoldersResolved(at.model, verb, at.path, this.ownOf(at));
  }

  eligibleOwners(workspaceId: string, relativePath: string): Promise<Required<HolderList>> {
    return this.holders(workspaceId, 'owner', relativePath);
  }

  eligibleWriters(workspaceId: string, relativePath: string): Promise<Required<HolderList>> {
    return this.holders(workspaceId, 'write', relativePath);
  }

  eligibleDownloaders(workspaceId: string, relativePath: string): Promise<Required<HolderList>> {
    return this.holders(workspaceId, 'download', relativePath);
  }

  async eligibleReaders(
    workspaceId: string,
    relativePath: string,
  ): Promise<Required<HolderList> & { restricted: boolean; publicVia: string[] }> {
    const { at } = await this.place(workspaceId, relativePath);
    if (!at.space) return { restricted: true, principals: [], roles: [], users: [], publicVia: [] };
    return readersResolved(at.model, at.path, this.ownOf(at));
  }

  /**
   * The two sides of a move. Inside one space the moved nodes keep their
   * rules. Across spaces the nodes are new where they land, so nothing goes
   * with them.
   */
  private async moveSides(workspaceId: string, fromPath: string, toPath: string): Promise<{ here: MoveSide; there: MoveSide }> {
    const rules = await this.rules();
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const from = this.placeOf(rules, repositoryKey, fromPath);
    const to = this.placeOf(rules, repositoryKey, toPath);
    const here: MoveSide = { model: from.model, path: from.path, own: this.ownOf(from) };
    if (from.space && to.space && from.space.id === to.space.id) {
      const after = withMovedRules(from.model, from.path, to.path);
      return { here, there: { model: after, path: to.path, own: after.ownByPath.get(to.path) ?? null } };
    }
    return { here, there: { model: to.model, path: to.path, own: null } };
  }

  async prospectiveHolders(workspaceId: string, fromPath: string, toPath: string): Promise<ProspectiveHolders> {
    const { here, there } = await this.moveSides(workspaceId, fromPath, toPath);
    const holdersAt = (side: MoveSide): PathHolders => ({
      read: eligibleHoldersResolved(side.model, 'read', side.path, side.own),
      write: eligibleHoldersResolved(side.model, 'write', side.path, side.own),
    });
    return { before: holdersAt(here), after: holdersAt(there) };
  }

  async prospectiveHolderChanges(workspaceId: string, fromPath: string, toPath: string): Promise<HolderChanges> {
    const { here, there } = await this.moveSides(workspaceId, fromPath, toPath);
    const lose: HolderChange[] = [];
    const gain: HolderChange[] = [];
    for (const verb of ['read', 'write'] as const) {
      const changes = holderChangesFor(verb, here, there);
      lose.push(...changes.lose);
      gain.push(...changes.gain);
    }
    return { lose, gain };
  }

  async previewAccessAfterRelocation(
    workspaceId: string,
    userEmail: string,
    fromPath: string,
    toPath: string,
    opts?: { sourceRemains?: boolean },
  ): Promise<PathVerbs> {
    const rules = await this.rules();
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const to = this.placeOf(rules, repositoryKey, toPath);
    if (!to.space) {
      const verdict = (verb: Verb): boolean => this.allowed(rules, repositoryKey, userEmail, verb, toPath);
      return { read: verdict('read'), write: verdict('write'), download: verdict('download'), owner: verdict('owner') };
    }
    // A copy makes new nodes, which have no rules of their own.
    const there =
      opts?.sourceRemains === true
        ? { model: to.model, path: to.path, own: null }
        : (await this.moveSides(workspaceId, fromPath, toPath)).there;
    const verdict = (verb: Verb): boolean => hasPermissionResolved(there.model, verb, userEmail, there.path, there.own);
    return { read: verdict('read'), write: verdict('write'), download: verdict('download'), owner: verdict('owner') };
  }

  private async holderEmails(workspaceId: string, verb: Verb, relativePath: string): Promise<Map<string, { name: string; email: string }>> {
    const { at } = await this.place(workspaceId, relativePath);
    if (!at.space) return new Map();
    return eligibleHolderEmailsResolved(at.model, verb, at.path, this.ownOf(at));
  }

  eligibleWriterEmails(workspaceId: string, relativePath: string): Promise<Map<string, { name: string; email: string }>> {
    return this.holderEmails(workspaceId, 'write', relativePath);
  }

  eligibleOwnerEmails(workspaceId: string, relativePath: string): Promise<Map<string, { name: string; email: string }>> {
    return this.holderEmails(workspaceId, 'owner', relativePath);
  }

  /** The Admins, as the holders of a path in no space: the Admin role, and everyone who is an admin. */
  private adminHolders(rules: RulesModel): Required<EligibleHoldersOfPath> {
    const { base } = rules;
    const candidates = new Set<string>(base.deploymentOwners);
    for (const email of base.roles.byEmail.keys()) candidates.add(email);
    const role = base.roles.byCanonical.get(ADMIN_ROLE_KEY);
    return {
      roles: role ? [role.displayName] : [],
      users: [],
      emails: new Set([...candidates].filter((email) => isAdminEmail(base, email))),
      excludedEmails: new Set(),
    };
  }

  private async holdersForPaths(
    workspaceId: string,
    relativePaths: string[],
    verb: 'write' | 'owner',
  ): Promise<Map<string, EligibleHoldersOfPath>> {
    const rules = await this.rules();
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const result = new Map<string, EligibleHoldersOfPath>();
    for (const p of relativePaths) {
      const at = this.placeOf(rules, repositoryKey, p);
      if (!at.space) {
        // A path in no space is the Admins' to write, so a change to it is theirs to approve.
        result.set(p, this.adminHolders(rules));
        continue;
      }
      const own = this.ownOf(at);
      const display = eligibleHoldersResolved(at.model, verb, at.path, own);
      const emails = new Set(eligibleHolderEmailsResolved(at.model, verb, at.path, own).keys());
      const excludedEmails = ineligibleNamedEmailsResolved(at.model, verb, at.path, own);
      result.set(p, { roles: display.roles, users: display.users, emails, excludedEmails });
    }
    return result;
  }

  eligibleWritersForPaths(workspaceId: string, relativePaths: string[]): Promise<Map<string, EligibleHoldersOfPath>> {
    return this.holdersForPaths(workspaceId, relativePaths, 'write');
  }

  eligibleOwnersForPaths(workspaceId: string, relativePaths: string[]): Promise<Map<string, EligibleHoldersOfPath>> {
    return this.holdersForPaths(workspaceId, relativePaths, 'owner');
  }

  /** A file's own rules count for a file target only. */
  private ownFor(at: Place, kind: AccessTargetKind): OwnEntries | null {
    return kind === 'file' ? this.ownOf(at) : null;
  }

  async grantSources(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
    principal: GrantPrincipal,
    opts?: { tokenMatch?: 'exact' | 'name' },
  ): Promise<GrantSources> {
    const { at } = await this.place(workspaceId, relativePath);
    const out: GrantSources = {};
    if (!at.space) return out;
    const outward = (source: GrantSource): GrantSource =>
      source.kind === 'ancestor' ? { kind: 'ancestor', path: at.outward(source.path) } : source;
    for (const verb of KNOWN_VERBS) {
      const sources = resolveGrantSourcesForVerb(at.model, verb, kind, at.path, principal, this.ownFor(at, kind), opts?.tokenMatch);
      if (sources.length > 0) out[verb] = sources.map(outward);
    }
    return out;
  }

  async denialSources(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
    principal: GrantPrincipal,
    opts?: { tokenMatch?: 'exact' | 'name' },
  ): Promise<DenialSources> {
    const { at } = await this.place(workspaceId, relativePath);
    const out: DenialSources = {};
    if (!at.space) return out;
    for (const verb of KNOWN_VERBS) {
      const sources = resolveDenialSourcesForVerb(at.model, verb, kind, at.path, principal, this.ownFor(at, kind), opts?.tokenMatch);
      sources.sort((a, b) => closeness(b) - closeness(a));
      if (sources.length > 0) {
        out[verb] = sources.map((s) => (s.kind === 'ancestor' ? { kind: 'ancestor', path: at.outward(s.path) } : s));
      }
    }
    return out;
  }

  async locallyDeniedPrincipals(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
  ): Promise<{ principals: ResolvedPrincipal[]; users: { name: string; email: string }[] }> {
    const { at } = await this.place(workspaceId, relativePath);
    // Only the rules on the target itself.
    const own = kind === 'folder' ? (at.model.accessFilesByDir.get(at.path)?.entries ?? null) : this.ownOf(at);
    if (!at.space || !own) return { principals: [], users: [] };

    const byIdentity = new Map<string, ResolvedPrincipal>();
    const byEmail = new Map<string, { name: string; email: string }>();
    for (const verb of KNOWN_VERBS) {
      for (const entry of own[verb] ?? []) {
        // Grants are in the lists of holders. Only denials are missing there.
        if (!entry.deny) continue;
        if (entry.kind === 'user') {
          if (!byEmail.has(entry.email)) byEmail.set(entry.email, { name: entry.displayName, email: entry.email });
          continue;
        }
        if (!roleKnown(at.model.roles, entry.role)) continue;
        // A known token with no record is a built-in, which shows as a role.
        const record = at.model.roles.byCanonical.get(entry.role);
        const name = record ? record.displayName : entry.displayRole || entry.role;
        const kindOf = record?.kind ?? 'role';
        const key = `${kindOf}\0${name.toLowerCase()}`;
        if (!byIdentity.has(key)) byIdentity.set(key, { name, kind: kindOf });
      }
    }
    const principals = [...byIdentity.values()].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0,
    );
    const users = [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
    return { principals, users };
  }

  async explainAccess(
    workspaceId: string,
    userEmail: string,
    kind: AccessTargetKind,
    relativePath: string,
  ): Promise<Record<Verb, AccessDecision>> {
    const { rules, at } = await this.place(workspaceId, relativePath);
    const out = {} as Record<Verb, AccessDecision>;
    if (!at.space) {
      const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
      const admin = isAdminEmail(rules.base, canonicalEmail(userEmail));
      for (const verb of KNOWN_VERBS) {
        const allowed = this.allowed(rules, repositoryKey, userEmail, verb, relativePath);
        out[verb] = {
          allowed,
          source: null,
          via: allowed && admin ? 'admin-floor' : 'default-deny',
          principal: allowed && admin ? 'Admin' : null,
        };
      }
      return out;
    }
    // The same reading the gates make, whatever the kind: a folder has no rules of a file.
    const own = this.ownOf(at);
    for (const verb of KNOWN_VERBS) {
      const decision = explainDecision(at.model, decidePermissionResolved(at.model, verb, userEmail, at.path, own), kind, at.path);
      out[verb] = decision.source ? { ...decision, source: { ...decision.source, path: at.outward(decision.source.path) } } : decision;
    }
    return out;
  }

  async ownFolderRules(workspaceId: string, folder: string): Promise<{ isPrivate: boolean; ownerEmails: string[]; readerEmails: string[] }> {
    const { at } = await this.place(workspaceId, folder);
    const entries = at.space ? at.model.accessFilesByDir.get(at.path)?.entries : undefined;
    if (!entries) return { isPrivate: false, ownerEmails: [], readerEmails: [] };
    const conferring = sourceVerbsFor('read').flatMap((verb) => entries[verb]);
    const deniesEveryone = entries.read.some((e) => e.kind === 'role' && e.deny && e.role === EVERYONE_CANONICAL);
    const emailsOf = (list: readonly ParsedEntry[]): string[] => [
      ...new Set(list.flatMap((e) => (e.kind === 'user' && !e.deny ? [e.email] : []))),
    ];
    return {
      isPrivate: deniesEveryone && conferring.every((e) => e.deny || e.kind === 'user'),
      ownerEmails: emailsOf(entries.owner),
      readerEmails: emailsOf(conferring),
    };
  }

  async rulesUnder(workspaceId: string, folder: string): Promise<AccessDeclaration[]> {
    const { at } = await this.place(workspaceId, folder);
    if (!at.space) return [];
    return declarationsUnder(at.model, at.path).map((d) => ({ ...d, governs: at.outward(d.governs) }));
  }

  /** The roles, groups and named people of the deployment: the same in every repository. */
  async principals(): Promise<{ roles: string[]; groups: string[]; people: { name: string; email: string }[] }> {
    const rules = await this.rules();
    // Each role once through its `role/` key, each group through its `group/` key.
    const roles = [EVERYONE_DISPLAY];
    const groups: string[] = [];
    for (const [key, principal] of rules.base.roles.byCanonical) {
      if (key.startsWith(ROLE_TOKEN_PREFIX)) roles.push(principal.displayName);
      else if (key.startsWith(GROUP_TOKEN_PREFIX) && principal.kind === 'group') groups.push(principal.displayName);
    }
    const people = [...this.namedPeople(rules)].map(([email, name]) => ({ name: name || email.split('@')[0]!, email }));
    return { roles, groups, people };
  }

  async kbPrincipals(workspaceId: string): Promise<{
    roles: string[];
    groups: string[];
    plugins: { name: string; folder: string }[];
    people: { name: string; email: string }[];
  }> {
    const rules = await this.rules();
    const repositoryKey = repositoryKeyOfWorkspaceId(workspaceId);
    const { roles, groups, people } = await this.principals();
    // The plugins of this repository. A personal plugin is nobody's to grant to.
    const spaces = new Map(this.deps.spaces().map((space) => [space.id, space] as const));
    const plugins = new Map<string, string>();
    for (const plugin of rules.plugins) {
      const space = spaces.get(plugin.spaceId);
      if (!space || space.repositoryKey !== repositoryKey) continue;
      if (plugin.path.split('/').some(isPersonalPluginFolder)) continue;
      if (!plugins.has(plugin.plugin)) plugins.set(plugin.plugin, join(space.folder, plugin.path));
    }
    return {
      roles,
      groups,
      plugins: [...plugins].map(([name, folder]) => ({ name, folder })).sort((a, b) => a.name.localeCompare(b.name)),
      people,
    };
  }

  /** Everyone a role, a group or a rule names, with the name they were granted under when there is one. */
  private namedPeople(rules: RulesModel): Map<string, string> {
    const byEmail = new Map<string, string>();
    for (const email of rules.base.roles.byEmail.keys()) byEmail.set(email, '');
    for (const [email, name] of rules.peopleNames) byEmail.set(email, name);
    return byEmail;
  }

  async findEmailByHash(_workspaceId: string, hash: string): Promise<{ email: string; displayName: string } | null> {
    const rules = await this.rules();
    for (const [email, name] of this.namedPeople(rules)) {
      if (hashEmail(email) === hash) return { email, displayName: name || email.split('@')[0]! };
    }
    return null;
  }

  isBot(email: string): boolean {
    return this.bots.isBot(canonicalEmail(email));
  }

  async isAdmin(userEmail: string): Promise<boolean> {
    return isAdminEmail((await this.rules()).base, canonicalEmail(userEmail));
  }

  async holdsCapability(userEmail: string, capability: Capability): Promise<boolean> {
    const { base } = await this.rules();
    const email = canonicalEmail(userEmail);
    // A bot holds no app role, as it is never an admin.
    if (base.bots.isBot(email)) return false;
    // The deployment owner holds every capability, as it holds Admin.
    if (base.deploymentOwners.has(email)) return true;
    const held = base.roles.byEmail.get(email);
    if (!held) return false;
    // The explicit `role/<name>` key: a group of the same name confers nothing.
    return rolesWithCapability(capability).some((role) => held.has(`${ROLE_TOKEN_PREFIX}${role}`));
  }

  async adminEmails(): Promise<string[]> {
    const { base } = await this.rules();
    const candidates = new Set<string>(base.deploymentOwners);
    for (const email of base.roles.byEmail.keys()) candidates.add(email);
    return [...candidates].filter((email) => isAdminEmail(base, email));
  }
}
