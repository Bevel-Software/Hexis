/**
 * The verdict: who holds which verb on a path, judged from the rules of one
 * tree of scopes (a space, or the node of a kind). Everything here is pure.
 * The rules come from the database rows (`access-rules-model.ts`); this file
 * only judges them.
 */
import type { IBotAddresses } from '../bots/index.js';
import type {
  AccessDecision,
  AccessDecisionSource,
  AccessTargetKind,
  DenialSource,
  GrantPrincipal,
  GrantSource,
  HolderChange,
  HolderChanges,
  ResolvedPrincipal,
} from './access-control.interface.js';
import {
  ADMIN_CANONICAL,
  AGENTS_CANONICAL,
  EVERYONE_CANONICAL,
  GROUP_TOKEN_PREFIX,
  ROLE_TOKEN_PREFIX,
  canonicalEmail,
  canonicalRoleName,
  isBuiltInPrincipal,
  requiredVerbsFor,
  sourceVerbsFor,
  splitPrincipalToken,
  type OwnEntries,
  type ParsedEntry,
  type RolesIndex,
  type Verb,
} from '../access-model/index.js';

/** The rules that stand on one folder: `dir` is its path in the tree, `''` for the top. */
export interface FolderRules {
  readonly dir: string;
  entries: Record<Verb, ParsedEntry[]>;
}

/**
 * The rules of one tree, with the principals of the deployment: what every
 * verdict is judged from.
 */
export interface AccessModel {
  roles: RolesIndex;
  /** The rules of each folder that has some, by its path; `''` is the top of the tree. */
  accessFilesByDir: Map<string, FolderRules>;
  /** The rules of each file that has some of its own, by its path. */
  ownByPath: Map<string, OwnEntries>;
  /**
   * Canonical emails that count as Admin whoever the Admin role names: the
   * deployment owner (`ADMIN_EMAIL`). Empty when none is configured.
   *
   * An owner IS an Admin, for every verb: resolution gives them the Admin
   * role's own keys (`principalKeysOf`), so they read, download, write and
   * own exactly where a member of the role does and are excluded exactly
   * where the role is, and they hold the floor at the top as the role does.
   * The owner is the person who can already change `ADMIN_EMAIL` itself, so
   * none of this concedes anything they could not already take.
   */
  deploymentOwners: ReadonlySet<string>;
  /**
   * Which addresses are bots'. A bot is part of `everyone` like any account
   * and holds the built-in `Agents` principal on top; it holds no role and is
   * no admin (see `modules/bots`).
   */
  bots: IBotAddresses;
  /**
   * True for the tree of a personal space: it has no Admin floor. An Admin
   * holds there only what its rules give, like anyone else.
   */
  noAdminFloor?: boolean;
}

/** Whether two grant or denial sources name the same scope. */
export function sameSource(a: DenialSource, b: DenialSource): boolean {
  return a.kind === 'direct' ? b.kind === 'direct' : b.kind === 'ancestor' && a.path === b.path;
}

export function roleKnown(roles: RolesIndex, canonicalRole: string): boolean {
  return roles.byCanonical.has(canonicalRole) || isBuiltInPrincipal(canonicalRole);
}

type GrantState = 'grant' | 'denied';

/**
 * Where a single scope's rules stand: `own` is the target file's own rules
 * (the most specific scope, only present for a file target); otherwise the
 * folder whose rules they are, by its path.
 */
export type ScopeSource = { kind: 'own' } | { kind: 'folder'; dir: string };

/**
 * The grant/deny state a single scope (one folder's rules or a file's own)
 * declares for `verb`, keyed by principal. Superset grants are already
 * folded in (grant-only, see `buildScope`), so `byRole`/`byEmail` hold the
 * effective verdict each named principal gets at this one scope.
 *
 * `byRole` and `byEmail` hold entries only: every key is a principal some
 * rule of the scope names, which is what makes them the source of "what can
 * be removed here" (`grantSources`). `everyone` is the one DERIVED verdict:
 * what an unnamed signed-in caller gets at this scope. It is the literal
 * `everyone` entry's state, promoted to a grant when the scope grants a
 * PUBLIC plugin principal (one whose plugin admits everyone, so everyone
 * holds it). Kept apart from `byRole` on purpose: a synthetic `everyone` key
 * there would read as a rule to revoke that does not exist.
 */
export interface AccessScope {
  byRole: Map<string, GrantState>;
  byEmail: Map<string, GrantState>;
  everyone: GrantState | undefined;
  source: ScopeSource;
  /**
   * The keys whose `'denied'` in `byRole` / `byEmail` is IMPLIED: a denial
   * of a verb the target presupposes (`deny write` when resolving `owner`),
   * with no `deny <target>` rule of their own here. The verdict is as real as
   * any, but it is not a rule of this scope: `denialSources`, which reports
   * the entries a person can lift, leaves it out.
   */
  implied: { byRole: Set<string>; byEmail: Set<string> };
}

/**
 * The per-scope verdicts for `verb` at `relativePath`, ordered closest
 * first: the file's own rules, then its folder's, then each parent up to the
 * top of the tree.
 *
 * Resolution honours closeness before tier: the first scope that yields any
 * verdict for a principal wins, and only ties within that scope fall back to
 * the email > role > everyone ordering (see `decidePermissionResolved`).
 */
export function resolveScopes(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): AccessScope[] {
  const target = verb;
  // Both lists come from the grammar's one dependency graph (`VERB_REQUIRES`):
  // the verbs whose grant confers the target, and the verbs the target
  // presupposes, whose denial strips it.
  const supersets = sourceVerbsFor(verb).filter((v) => v !== verb);
  const prerequisites = requiredVerbsFor(verb).filter((v) => v !== verb);

  // Build one scope's effective verdicts. The target verb contributes both
  // grants and denials. Superset verbs contribute grants only (a `deny write`
  // never strips `read`); prerequisite verbs contribute DENIALS only (a `deny
  // write` strips `owner`, a `deny read` strips all three), and a `read` grant
  // confers no `write`. Within the scope a grant always wins over a deny of
  // the same principal, so a grant of the target or of a superset overrides a
  // deny of the target or of a prerequisite (`owner` beats `deny write`,
  // `write` beats `deny read`).
  const buildScope = (
    entries: Record<Verb, ParsedEntry[]>,
    filterRoles: boolean,
    source: ScopeSource,
  ): AccessScope => {
    const byRole = new Map<string, GrantState>();
    const byEmail = new Map<string, GrantState>();
    const implied = { byRole: new Set<string>(), byEmail: new Set<string>() };
    const set = (entry: ParsedEntry, state: GrantState) => {
      const map = entry.kind === 'role' ? byRole : byEmail;
      const key = entry.kind === 'role' ? entry.role : entry.email;
      if (map.get(key) === 'grant') return; // a grant in this scope sticks
      map.set(key, state);
    };
    const skip = (entry: ParsedEntry) =>
      filterRoles && entry.kind === 'role' && !roleKnown(model.roles, entry.role);
    for (const entry of entries[target]) {
      if (skip(entry)) continue;
      set(entry, entry.deny ? 'denied' : 'grant');
    }
    for (const src of supersets) {
      for (const entry of entries[src]) {
        if (entry.deny) continue; // grant-only fold
        if (skip(entry)) continue;
        set(entry, 'grant');
      }
    }
    // Last, so a target or superset GRANT already in the map stands, and a
    // target's own `deny` rule is never re-labelled as implied.
    for (const src of prerequisites) {
      for (const entry of entries[src]) {
        if (!entry.deny) continue; // deny-only fold
        if (skip(entry)) continue;
        const map = entry.kind === 'role' ? byRole : byEmail;
        const key = entry.kind === 'role' ? entry.role : entry.email;
        if (map.has(key)) continue; // an own verdict (grant or deny) is already the answer
        map.set(key, 'denied');
        (entry.kind === 'role' ? implied.byRole : implied.byEmail).add(key);
      }
    }
    // The anonymous caller's verdict at this scope: what someone who holds
    // exactly the PUBLIC keys resolves to, by the same tiers a named caller
    // gets: a grant via any public key wins, else a denial via one denies,
    // else the built-in `everyone` entry decides. Derived HERE, where a
    // scope's verdicts are built, so every reader of it sees one truth; and
    // derived into its own field, never into `byRole`, so the entries a
    // person can remove stay exactly the rules that exist.
    let publicGrant = false;
    let publicDeny = false;
    for (const [key, state] of byRole) {
      if (!model.roles.publicKeys?.has(key)) continue;
      if (state === 'grant') publicGrant = true;
      else if (state === 'denied') publicDeny = true;
    }
    const everyone: GrantState | undefined = publicGrant
      ? 'grant'
      : publicDeny
        ? 'denied'
        : byRole.get(EVERYONE_CANONICAL);
    return { byRole, byEmail, everyone, source, implied };
  };

  const scopes: AccessScope[] = [];
  // The file's own rules are the most specific scope. They are not
  // pre-filtered (the folders' are, when the model is built), so entries
  // that name nothing known are dropped here.
  if (fileOwn) scopes.push(buildScope(fileOwn, true, { kind: 'own' }));
  const chain = dirChainFor(relativePath);
  for (let i = chain.length - 1; i >= 0; i--) {
    const folder = model.accessFilesByDir.get(chain[i]);
    if (folder) scopes.push(buildScope(folder.entries, false, { kind: 'folder', dir: folder.dir }));
  }
  return scopes;
}

/** The collapsed closest-wins view: per-principal verdicts with no single source. */
type CollapsedScope = Pick<AccessScope, 'byRole' | 'byEmail' | 'everyone'>;

/**
 * Flatten ordered scopes (closest to farthest) into a single closest-wins
 * per-principal view. Used by the display and eligibility helpers, which
 * only need "what is this principal's effective verdict?".
 */
function collapseScopes(scopes: AccessScope[]): CollapsedScope {
  const byRole = new Map<string, GrantState>();
  const byEmail = new Map<string, GrantState>();
  let everyone: GrantState | undefined;
  for (let i = scopes.length - 1; i >= 0; i--) {
    for (const [k, v] of scopes[i].byRole) byRole.set(k, v);
    for (const [k, v] of scopes[i].byEmail) byEmail.set(k, v);
    if (scopes[i].everyone !== undefined) everyone = scopes[i].everyone;
  }
  return { byRole, byEmail, everyone };
}

export function resolveAtPath(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): CollapsedScope {
  return collapseScopes(resolveScopes(model, verb, relativePath, fileOwn));
}

/**
 * Every principal key a caller holds: the tokens their email is a member of,
 * plus the PUBLIC keys every caller holds regardless (a plugin principal
 * whose plugin grants `everyone`), plus, for a deployment owner, the Admin
 * role's own keys, whether or not the Admin role names them: the owner IS an
 * Admin (see `AccessModel.deploymentOwners`), so every rule that binds the
 * role binds them, for every verb. Undefined when there is nothing at all.
 */
export function principalKeysOf(model: AccessModel, email: string): Set<string> | undefined {
  if (model.bots.isBot(email)) return botKeysOf(model, email);
  const own = model.roles.byEmail.get(email);
  const pub = model.roles.publicKeys;
  const asOwner = model.deploymentOwners.has(email) && !own?.has(ADMIN_ROLE_KEY);
  if (!pub?.size && !asOwner) return own;
  return new Set([
    ...(own ?? []),
    ...(pub ?? []),
    ...(asOwner ? principalKeysOfToken(model, ADMIN_ROLE_KEY) : []),
  ]);
}

/**
 * A bot's principal keys: the built-in `Agents` principal every bot holds, the
 * groups its address is a member of, the plugin principals whose own rules
 * name its address or one of those groups, and the public keys every caller
 * holds. Never a role's key, a role that folds one of its groups in
 * included, nor a plugin principal it would hold only through a role; never
 * the owner's Admin keys.
 */
function botKeysOf(model: AccessModel, email: string): Set<string> {
  const keys = new Set<string>([AGENTS_CANONICAL]);
  for (const key of model.roles.byEmail.get(email) ?? []) {
    const record = model.roles.byCanonical.get(key);
    if (record?.kind === 'group' || (record?.kind === 'plugin' && record.namedEmails?.has(email))) keys.add(key);
  }
  return addDerivedKeys(model, keys);
}

/** The explicit key of the Admin ROLE, never the bare token, which a same-named group may own. */
export const ADMIN_ROLE_KEY = `${ROLE_TOKEN_PREFIX}${ADMIN_CANONICAL}`;

/**
 * The verbs the Admin floor at the top of a tree confers: write, and the
 * read that write implies (`VERB_REQUIRES`). An admin who may change
 * everything under the top may see it; otherwise the read-before-write gate
 * refuses them the very change the floor grants. Download is not implied by
 * write and stays with the rules. A personal space has no floor at all.
 */
export function holdsAdminFloor(model: Pick<AccessModel, 'noAdminFloor'>, verb: Verb): boolean {
  return model.noAdminFloor !== true && (verb === 'write' || verb === 'read');
}

/**
 * Add to `keys` what holding them confers on top: every plugin principal
 * expanded from one of the keys, and the public keys every caller holds.
 */
export function addDerivedKeys(model: AccessModel, keys: Set<string>): Set<string> {
  for (const [key, principal] of model.roles.byCanonical) {
    if (principal.kind !== 'plugin' || !principal.sourceKeys) continue;
    for (const source of principal.sourceKeys) {
      if (keys.has(source)) {
        keys.add(key);
        break;
      }
    }
  }
  for (const key of model.roles.publicKeys ?? []) keys.add(key);
  return keys;
}

/**
 * Every principal key that being in `group` confers: the group's OWN key,
 * the roles assigned to the group (a `group:<Name>` member of the role), the
 * plugin principals whose roster admits the group directly or through one of
 * those roles, and the public keys every caller holds. This is the
 * group-shaped twin of `principalKeysOf`: a member's key set minus
 * everything they hold for reasons of their own. `null` when no group of
 * that name exists.
 *
 * Groups are keyed by `group/<name>`, and by their bare canonical name when
 * no role owns it (`mergeGroupsIntoRoles`); roles by the bare name and
 * `role/<name>`. `group` may be spelled either way.
 */
export function principalKeysOfGroup(model: AccessModel, group: string): Set<string> | null {
  const { name } = splitPrincipalToken(canonicalRoleName(group));
  const record = model.roles.byCanonical.get(`${GROUP_TOKEN_PREFIX}${name}`);
  if (!record || record.kind !== 'group') return null;
  const keys = new Set<string>();
  for (const [key, principal] of model.roles.byCanonical) {
    if (principal === record) keys.add(key);
    else if (principal.kind === 'role' && principal.groupRefs?.has(name)) keys.add(key);
  }
  // Plugin principals were expanded from role/group entries; a plugin that
  // admits the group, or a role the group is folded into, admits the group.
  return addDerivedKeys(model, keys);
}

/** The key set of a caller who holds nothing: `hasPermissionForKeys` then answers as `everyone`. */
// eslint-disable-next-line bevel/no-worker-local-state -- an empty set that nothing adds to: the same on every worker
export const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * The tier-2 half of `hasPermissionResolved` on its own: a verdict for a set
 * of principal KEYS with no person behind them. No direct-email tier; only
 * the Admin floor (write, and the read it implies), when the keys include
 * the Admin role. Closest scope first; within a scope a grant to any key
 * wins over a denial to another, exactly as for a person.
 */
export function hasPermissionForKeys(
  model: AccessModel,
  verb: Verb,
  keys: ReadonlySet<string>,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  const adminFloor = holdsAdminFloor(model, verb) && keys.has(ADMIN_ROLE_KEY);
  for (const scope of resolveScopes(model, verb, relativePath, fileOwn)) {
    if (adminFloor && isAdminFloorScope(scope, relativePath)) return true;
    let grant = false;
    let deny = false;
    for (const key of keys) {
      const state = scope.byRole.get(key);
      if (state === 'denied') deny = true;
      else if (state === 'grant') grant = true;
    }
    if (grant) return true;
    if (deny) return false;
    if (scope.everyone) return scope.everyone === 'grant';
  }
  return adminFloor;
}

/**
 * Whether a scope sits at the Admin floor: the rules of the top of the tree
 * (a space's root), or the own rules of a file directly in the top (those
 * files are part of it, so their own rules cannot take Admin's write away
 * either). A folder directly in the top is not covered: its own rules are an
 * ordinary subfolder scope that may exclude Admin.
 */
function isAdminFloorScope(scope: AccessScope, relativePath: string): boolean {
  if (scope.source.kind === 'own') return !relativePath.includes('/');
  return scope.source.dir === '';
}

export function isAdminEmail(model: Pick<AccessModel, 'roles' | 'deploymentOwners' | 'bots'>, email: string): boolean {
  // A bot is never an admin, whatever the Admin role or the environment says.
  if (model.bots.isBot(email)) return false;
  if (model.deploymentOwners.has(email)) return true;
  const roles = model.roles.byEmail.get(email);
  // Check the explicit `role/admin` alias: it is the role's whatever the
  // bare key holds, and a group that happens to be named "Admin" is only
  // ever `group/admin`: its members never inherit the capability.
  return !!roles && roles.has(ADMIN_ROLE_KEY);
}

/**
 * Whether `userEmail` has `verb` on `relativePath`.
 *
 * Precedence is closeness first, tier second: scopes are walked from the
 * file's own rules outward to the top of the tree, and the first scope that
 * yields any verdict for the caller decides. Only within a single scope do
 * the tiers break the tie, most specific first: a direct email entry beats a
 * role entry, which beats the built-in `everyone`. When two of the caller's
 * keys conflict at the same scope, grant wins. A closer scope's `everyone`
 * grant therefore overrides a farther scope's email deny, and vice versa.
 * Default-deny: no verdict at any scope means no access.
 *
 * "Admin" means a member of the `Admin` role, directly or through a group,
 * OR the deployment owner (`ADMIN_EMAIL`).
 *
 * One floor for `write` and the `read` it implies (`holdsAdminFloor`),
 * applied during the walk: an admin always holds both at the top of the
 * tree. When the walk reaches the top's rules (or the own rules of a file
 * directly in the top), or runs out of scopes without a verdict, an admin is
 * granted, whatever the rules there say, so no rule at the top can lock the
 * deployment out of its own tree. A NEARER scope still decides first: a
 * subfolder that denies Admin (or denies `everyone` without naming Admin)
 * excludes admins there like anyone else. The floor is a verdict, not a
 * rule, so `grantSources` reports rules only.
 *
 * No special case for `download` (or `owner`): they fall through to scope
 * resolution; write implies read, not download.
 */
export function hasPermissionResolved(
  model: AccessModel,
  verb: Verb,
  userEmail: string,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  return decidePermissionResolved(model, verb, userEmail, relativePath, fileOwn).allowed;
}

/**
 * WHAT decided one caller's verdict: `hasPermissionResolved` with its
 * reasoning kept. `scope` is the scope whose entry settled it (null for
 * default-deny; the top scope, or null when there is none, for the Admin
 * floor); `via` is the tier that matched and `key` the principal key it
 * matched on (the caller's email, a role/group/plugin key, or `everyone`).
 * `hasPermissionResolved` IS this function's `allowed`, so an explanation
 * can never disagree with the gate.
 */
export interface PermissionDecision {
  allowed: boolean;
  scope: AccessScope | null;
  via: 'email' | 'principal' | 'everyone' | 'admin-floor' | 'default-deny';
  key?: string;
}

export function decidePermissionResolved(
  model: AccessModel,
  verb: Verb,
  userEmail: string,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): PermissionDecision {
  const email = canonicalEmail(userEmail);

  const adminFloor = holdsAdminFloor(model, verb) && isAdminEmail(model, email);
  // The deployment owner IS Admin: `principalKeysOf` gives them the role's
  // keys, so the Admin rules along the way bind them too: a subfolder
  // denying Admin excludes the owner exactly as it excludes the role's
  // members, and one granting Admin admits them.
  const userRoles = principalKeysOf(model, email);
  const scopes = resolveScopes(model, verb, relativePath, fileOwn);

  for (const scope of scopes) {
    if (adminFloor && isAdminFloorScope(scope, relativePath)) return { allowed: true, scope, via: 'admin-floor' };

    // Tier 1: a direct email entry is the most specific verdict at this scope.
    const direct = scope.byEmail.get(email);
    if (direct) return { allowed: direct === 'grant', scope, via: 'email', key: email };

    // Tier 2: the caller's keys. A grant via any one of them wins over a deny
    // via another at this same scope (a `deny Engineer` does not undo an
    // unrelated `Admin` grant).
    if (userRoles && userRoles.size) {
      let granted: string | undefined;
      let denied: string | undefined;
      for (const r of userRoles) {
        const s = scope.byRole.get(r);
        if (s === 'denied') denied ??= r;
        else if (s === 'grant') granted ??= r;
      }
      if (granted !== undefined) return { allowed: true, scope, via: 'principal', key: granted };
      if (denied !== undefined) return { allowed: false, scope, via: 'principal', key: denied };
    }

    // Tier 3: the built-in `everyone` (derived: a public plugin principal
    // granted here counts, see `AccessScope.everyone`). It binds a bot like
    // any account: a nearer `deny everyone` excludes it too.
    if (scope.everyone) {
      return { allowed: scope.everyone === 'grant', scope, via: 'everyone', key: EVERYONE_CANONICAL };
    }

    // No verdict at this scope: fall through to the next (farther) one.
  }

  // No verdict anywhere (and no rules at the top to stop at): the floor still holds.
  return adminFloor
    ? { allowed: true, scope: null, via: 'admin-floor' }
    : { allowed: false, scope: null, via: 'default-deny' };
}

/**
 * Map the scope that granted a principal to a `GrantSource`, given the
 * target:
 *   - file target:   its own rules are direct; any folder's are an ancestor's.
 *   - folder target: the folder's OWN rules are direct; any other folder's an ancestor's.
 */
function scopeToGrantSource(
  scope: AccessScope,
  kind: AccessTargetKind,
  relativePath: string,
): GrantSource {
  if (scope.source.kind === 'own') return { kind: 'direct' };
  if (kind === 'folder' && scope.source.dir === relativePath) return { kind: 'direct' };
  return { kind: 'ancestor', path: scope.source.dir };
}

/** Where a scope's rules stand, as the place a person changes them: a folder or the target file itself. */
function decisionSourceOf(
  scope: AccessScope,
  kind: AccessTargetKind,
  relativePath: string,
): AccessDecisionSource {
  if (scope.source.kind === 'own') return { kind: 'file', path: relativePath, inherited: false };
  const grant = scopeToGrantSource(scope, kind, relativePath);
  return { kind: 'folder', path: scope.source.dir, inherited: grant.kind === 'ancestor' };
}

/** A resolver decision in the terms `explainAccess` reports. */
export function explainDecision(
  model: AccessModel,
  decision: PermissionDecision,
  kind: AccessTargetKind,
  relativePath: string,
): AccessDecision {
  const source = decision.scope ? decisionSourceOf(decision.scope, kind, relativePath) : null;
  const base = { allowed: decision.allowed, source };
  switch (decision.via) {
    case 'default-deny':
      return { ...base, via: decision.via, principal: null };
    case 'admin-floor':
      return { ...base, via: decision.via, principal: 'Admin' };
    case 'email':
      return { ...base, via: 'person', principal: decision.key ?? null };
    case 'everyone':
      return { ...base, via: 'everyone', principal: EVERYONE_CANONICAL };
    case 'principal': {
      const key = decision.key ?? '';
      const record = model.roles.byCanonical.get(key);
      return { ...base, via: record?.kind ?? 'role', principal: record?.displayName ?? key };
    }
  }
}

/**
 * EVERY scope that names a principal for `verb` as a grant, ordered closest
 * first: the source-returning twin of `hasPermissionResolved`, returning the
 * whole list of removable entries rather than just the winner.
 *
 * Only the principal's OWN named entry yields a source: a `user` by their
 * email, a `role` by its token. A grant that reaches the user via a group or
 * role they belong to, the built-in `everyone`, or the Admin floor is NOT
 * their entry, so it never adds a source. The list is:
 *   - `[]` when the principal effectively holds no `verb` via a named entry:
 *     they are not named, OR their CLOSEST own verdict is a `deny` (cut off:
 *     any farther grant is dead);
 *   - otherwise each scope where the principal's own entry GRANTS the verb,
 *     closest first, up to (but not including) a closer own `deny`. `[0]` is
 *     the effective source.
 */
export function resolveGrantSourcesForVerb(
  model: AccessModel,
  verb: Verb,
  kind: AccessTargetKind,
  relativePath: string,
  principal: GrantPrincipal,
  fileOwn?: OwnEntries | null,
  tokenMatch?: 'exact' | 'name',
): GrantSource[] {
  const scopes = resolveScopes(model, verb, relativePath, fileOwn);
  const out: GrantSource[] = [];

  if (principal.kind === 'role') {
    const tokens = ownTokensOf(model, principal.role, tokenMatch);
    for (const scope of scopes) {
      const states = tokens.map((t) => scope.byRole.get(t));
      if (states.includes('grant')) {
        out.push(scopeToGrantSource(scope, kind, relativePath));
        continue;
      }
      if (states.includes('denied')) break; // a closer deny cuts off farther grants
    }
    return out;
  }

  const email = canonicalEmail(principal.email);
  for (const scope of scopes) {
    // The principal's OWN email entry at this scope is the only thing that
    // yields a removable source. A grant adds it; a deny cuts off everything
    // farther (a closer deny shadows farther grants).
    const direct = scope.byEmail.get(email);
    if (direct === 'denied') break;
    if (direct === 'grant') out.push(scopeToGrantSource(scope, kind, relativePath));
    // A group/everyone grant or deny at this scope is NOT this user's own
    // entry: it neither adds a source nor hides a farther own entry.
  }
  return out;
}

/**
 * WHICH tokens are THIS role-shaped principal's own entries. In one place
 * because the grant walk and the denial walk must agree on it.
 *
 *   - `role/X` is the role: its own entries are `role/X`, plus the bare `X`
 *     unless a GROUP owns the bare key (no role X exists, a group X does).
 *   - `group/X` is the group: `group/X`, plus the bare `X` unless a ROLE
 *     owns it.
 *   - A bare `X` is whoever owns the bare key, with that kind's explicit
 *     spelling; a bare token with no record (`everyone`, a plugin token) is
 *     just itself plus the `role/` spelling.
 *   - PINNED EXACT (`tokenMatch: 'exact'`): only the literal spelling.
 */
function ownTokensOf(
  model: AccessModel,
  role: string,
  tokenMatch?: 'exact' | 'name',
): string[] {
  const canonical = canonicalRoleName(role);
  if (tokenMatch === 'exact') return [canonical];
  const { prefix, name } = splitPrincipalToken(canonical);
  const bareOwner = model.roles.byCanonical.get(name)?.kind;
  if (prefix === 'role') return bareOwner === 'group' ? [canonical] : [name, canonical];
  if (prefix === 'group') return bareOwner === 'role' ? [canonical] : [name, canonical];
  if (bareOwner === 'group') return [name, `${GROUP_TOKEN_PREFIX}${name}`];
  if (bareOwner === 'plugin') return [name];
  return [name, `${ROLE_TOKEN_PREFIX}${name}`];
}

/**
 * The polarity twin of {@link resolveGrantSourcesForVerb}: every scope whose
 * own entry for this principal DENIES `verb`, closest first.
 *
 * Same walk, mirrored stopping rule. A grant in the principal's own entry at
 * a scope ENDS the list: under closest-wins a farther deny is dead. A grant
 * or deny reaching the principal through a group, a role or `everyone` is
 * not their own entry: it is neither a denial to report nor a reason to
 * stop.
 */
export function resolveDenialSourcesForVerb(
  model: AccessModel,
  verb: Verb,
  kind: AccessTargetKind,
  relativePath: string,
  principal: GrantPrincipal,
  fileOwn?: OwnEntries | null,
  tokenMatch?: 'exact' | 'name',
): GrantSource[] {
  const scopes = resolveScopes(model, verb, relativePath, fileOwn);
  const out: GrantSource[] = [];

  if (principal.kind === 'role') {
    const tokens = ownTokensOf(model, principal.role, tokenMatch);
    for (const scope of scopes) {
      const states = tokens.map((t) => scope.byRole.get(t));
      // A grant under EITHER spelling wins within the scope, so it ends the
      // walk whether or not the other spelling denies here.
      if (states.includes('grant')) break;
      // Only a `deny <verb>` rule is a source; a denial the scope implies
      // from a prerequisite verb's rule (`deny write` when asking about
      // owner) is real but is not this verb's entry.
      const written = tokens.some(
        (t) => scope.byRole.get(t) === 'denied' && !scope.implied.byRole.has(t),
      );
      if (written) out.push(scopeToGrantSource(scope, kind, relativePath));
    }
    return out;
  }

  const email = canonicalEmail(principal.email);
  for (const scope of scopes) {
    const own = scope.byEmail.get(email);
    if (own === 'grant') break;
    if (own === 'denied' && !scope.implied.byEmail.has(email)) {
      out.push(scopeToGrantSource(scope, kind, relativePath));
    }
  }
  return out;
}

/**
 * The model as it will be once `fromPath` has been moved to `toPath` inside
 * the tree: a moved file or folder keeps its node, so the rules that stand
 * on it, and on everything below it, are keyed at the paths they land at.
 * The rules it followed from its old parents are left behind and the new
 * parents' apply.
 *
 * PREVIEW ONLY. Nothing here decides whether an operation may run: the
 * gates resolve against the model as it IS.
 */
export function withMovedRules(model: AccessModel, fromPath: string, toPath: string): AccessModel {
  const moved = (p: string): string | null =>
    p === fromPath ? toPath : p.startsWith(`${fromPath}/`) ? `${toPath}${p.slice(fromPath.length)}` : null;
  const accessFilesByDir = new Map<string, FolderRules>();
  const ownByPath = new Map<string, OwnEntries>();
  let any = false;
  for (const [dir, rules] of model.accessFilesByDir) {
    const to = moved(dir);
    if (to === null) accessFilesByDir.set(dir, rules);
  }
  for (const [dir, rules] of model.accessFilesByDir) {
    const to = moved(dir);
    if (to === null) continue;
    any = true;
    // A folder that already has rules where the move lands keeps them: the
    // move would be refused for landing on something that exists.
    if (!accessFilesByDir.has(to)) accessFilesByDir.set(to, { dir: to, entries: rules.entries });
  }
  for (const [file, own] of model.ownByPath) {
    const to = moved(file);
    if (to === null) ownByPath.set(file, own);
  }
  for (const [file, own] of model.ownByPath) {
    const to = moved(file);
    if (to === null) continue;
    any = true;
    if (!ownByPath.has(to)) ownByPath.set(to, own);
  }
  return any ? { ...model, accessFilesByDir, ownByPath } : model;
}

/**
 * The chain of folders whose rules govern `relativePath`, from the top
 * down, e.g. `Knowledge/Sales/Foo.md` gives
 * `['', 'Knowledge', 'Knowledge/Sales', 'Knowledge/Sales/Foo.md']`.
 *
 * Every segment is included, INCLUDING the leaf. For a file leaf the leaf
 * entry never matches a folder key, so it is a harmless no-op. For a FOLDER
 * leaf, including it means the folder's own rules apply to the folder
 * itself.
 */
function dirChainFor(relativePath: string): string[] {
  const chain: string[] = [''];
  let acc = '';
  for (const p of relativePath.split('/')) {
    if (!p) continue;
    acc = acc ? `${acc}/${p}` : p;
    chain.push(acc);
  }
  return chain;
}

/**
 * Whether this path is readable by every signed-in user via the built-in
 * `everyone`. Used only for display: when this is true the UI can say
 * "everyone can see this". Any effective denial that carves someone out
 * keeps the node reported as restricted.
 */
function canEveryoneReadResolved(
  model: AccessModel,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  const { byEmail, everyone } = resolveAtPath(model, 'read', relativePath, fileOwn);
  // Baseline: an unnamed signed-in user reads only via `everyone`.
  if (everyone !== 'grant') return false;
  // Every named principal must also still read. A collapsed deny may have
  // been shadowed by a closer-scope `everyone` grant, so each candidate is
  // put to the closeness-first gate.
  for (const email of namedCandidateEmails(model, byEmail)) {
    if (!hasPermissionResolved(model, 'read', email, relativePath, fileOwn)) return false;
  }
  // Bots are part of everyone and no list names them: a rule that keeps the
  // built-in `Agents` principal out (`deny Agents`) carves every bot out, so
  // the path is restricted. Asked with the keys of a bot no rule names:
  // `Agents` and every plugin principal a roster naming `Agents` gives it.
  const unnamedBot = addDerivedKeys(model, new Set([AGENTS_CANONICAL]));
  return hasPermissionForKeys(model, 'read', unnamedBot, relativePath, fileOwn);
}

/**
 * The key set someone holding exactly the principal behind `token` carries:
 * the question "would a member of this principal be allowed?" put to
 * `hasPermissionForKeys`. A group gets its full member key set; a role or
 * plugin principal gets every key its record is registered under plus the
 * plugin principals expanded from those keys; a token with no record
 * (`everyone`) is just itself. Public keys are always included.
 */
export function principalKeysOfToken(model: AccessModel, token: string): Set<string> {
  const record = model.roles.byCanonical.get(token);
  if (record?.kind === 'group') return principalKeysOfGroup(model, token) ?? new Set([token]);
  const keys = new Set<string>([token]);
  if (!record) {
    for (const key of model.roles.publicKeys ?? []) keys.add(key);
    return keys;
  }
  for (const [key, principal] of model.roles.byCanonical) {
    if (principal === record) keys.add(key);
  }
  return addDerivedKeys(model, keys);
}

export function eligibleHoldersResolved(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): { principals: ResolvedPrincipal[]; roles: string[]; users: { name: string; email: string }[] } {
  const { byRole, byEmail, everyone } = resolveAtPath(model, verb, relativePath, fileOwn);

  // (kind, display name) gives one entry. The record a key hits carries its
  // kind. A token with no record (the built-in `everyone`) reads as a role.
  // When one display name is granted as BOTH (the role plus a same-named
  // group) BOTH entries survive: they are DIFFERENT principals.
  const byIdentity = new Map<string, ResolvedPrincipal>();
  const addPrincipal = (name: string, kind: ResolvedPrincipal['kind']) => {
    const key = `${kind}\0${name.toLowerCase()}`;
    if (!byIdentity.has(key)) byIdentity.set(key, { name, kind });
  };
  // Every row is re-checked against the resolver. The collapsed view keeps a
  // principal's closest OWN verdict, but a nearer scope can still decide for
  // them without naming them (a `deny everyone` in a subfolder cuts off a
  // `write: Admin` above it), and a list that named them anyway would tell
  // the dialog that someone is eligible whom the gate then refuses.
  const allowedFor = (keys: ReadonlySet<string>) =>
    hasPermissionForKeys(model, verb, keys, relativePath, fileOwn);
  for (const [canonical, state] of byRole) {
    if (state !== 'grant') continue;
    if (!allowedFor(principalKeysOfToken(model, canonical))) continue;
    const record = model.roles.byCanonical.get(canonical);
    addPrincipal(record ? record.displayName : canonical, record?.kind ?? 'role');
  }
  // The Admin floor (see `hasPermissionResolved`): Admin holds write, and the
  // read it implies, here whenever no nearer scope excludes it, whether or
  // not any rule names it.
  if (holdsAdminFloor(model, verb) && model.roles.byCanonical.has(ADMIN_ROLE_KEY)) {
    const adminRole = model.roles.byCanonical.get(ADMIN_ROLE_KEY)!;
    if (allowedFor(principalKeysOfToken(model, ADMIN_ROLE_KEY))) addPrincipal(adminRole.displayName, 'role');
  }
  // The derived everyone verdict: a public plugin principal granted here
  // means anyone signed in holds the verb, and a list that counts holders
  // must say so, as `everyone`, the same row a literal grant produces.
  if (everyone === 'grant' && allowedFor(NO_KEYS)) addPrincipal(EVERYONE_CANONICAL, 'role');

  const principals: ResolvedPrincipal[] = [...byIdentity.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0,
  );
  // The same names with their kind erased, for the consumers that only
  // render names. A name granted as both group and role appears once here.
  const roles = [...new Set(principals.map((p) => p.name))];

  const users: { name: string; email: string }[] = [];
  for (const [email, state] of byEmail) {
    if (state !== 'grant') continue;
    if (!hasPermissionResolved(model, verb, email, relativePath, fileOwn)) continue;
    users.push({ name: '', email });
  }
  users.sort((a, b) => a.email.localeCompare(b.email));

  return { principals, roles, users };
}

/**
 * Who may read `relativePath` as `eligibleReaders` reports it. `restricted`
 * is the verdict (whether `read: everyone` applies cleanly) and the lists
 * are the GRANTS that exist regardless: on a public node they name what
 * makes it public, so the share dialog can show that grant as a row.
 */
export function readersResolved(model: AccessModel, relativePath: string, own: OwnEntries | null) {
  const { principals, roles, users } = eligibleHoldersResolved(model, 'read', relativePath, own);
  // WHY it is public, when it is: the public plugin principals granted read
  // here, the one thing the dialog cannot tell from the lists alone.
  const collapsed = resolveAtPath(model, 'read', relativePath, own);
  const publicVia = [...collapsed.byRole]
    .filter(([key, state]) => state === 'grant' && model.roles.publicKeys?.has(key))
    .map(([key]) => key)
    .sort();
  return { restricted: !canEveryoneReadResolved(model, relativePath, own), principals, roles, users, publicVia };
}

/** One side of a move: the access model, the path, and the rules the file carries there. */
export type MoveSide = { model: AccessModel; path: string; own: OwnEntries | null };

/** The key set behind one entry of an eligible-holders list, read back from its name and kind. */
function keysOfHolder(model: AccessModel, holder: ResolvedPrincipal): ReadonlySet<string> {
  for (const [canonical, record] of model.roles.byCanonical) {
    if (record.kind === holder.kind && record.displayName === holder.name) return principalKeysOfToken(model, canonical);
  }
  return principalKeysOfToken(model, canonicalRoleName(holder.name));
}

/**
 * Who loses and who gains `verb` between the two sides of a move. The
 * candidates are every principal and person a rule on either side names for
 * the verb, as a grant or as a denial, and every holder either side lists;
 * each is put to both sides' resolvers as the gates would put it. The holder
 * lists alone are not enough: they name grants, so they miss a group still
 * covered by `everyone`, and they cannot show someone whose only access was
 * `everyone` and whom a rule on the far side denies by name.
 */
export function holderChangesFor(verb: 'read' | 'write', here: MoveSide, there: MoveSide): HolderChanges {
  const collectives = new Map<string, { holder: ResolvedPrincipal; keys: ReadonlySet<string> }>();
  const people = new Set<string>();
  const addCollective = (holder: ResolvedPrincipal, keys: ReadonlySet<string>) => {
    const id = `${holder.kind}\0${holder.name.toLowerCase()}`;
    if (!collectives.has(id)) collectives.set(id, { holder, keys });
  };
  for (const side of [here, there]) {
    const held = eligibleHoldersResolved(side.model, verb, side.path, side.own);
    for (const holder of held.principals) addCollective(holder, keysOfHolder(side.model, holder));
    for (const user of held.users) people.add(user.email);
    const { byRole, byEmail } = resolveAtPath(side.model, verb, side.path, side.own);
    for (const token of byRole.keys()) {
      const record = side.model.roles.byCanonical.get(token);
      addCollective(
        { name: record ? record.displayName : token, kind: record?.kind ?? 'role' },
        principalKeysOfToken(side.model, token),
      );
    }
    for (const email of byEmail.keys()) people.add(email);
  }
  const lose: HolderChange[] = [];
  const gain: HolderChange[] = [];
  const record = (had: boolean, has: boolean, change: HolderChange) => {
    if (had && !has) lose.push(change);
    if (!had && has) gain.push(change);
  };
  for (const { holder, keys } of collectives.values()) {
    record(
      hasPermissionForKeys(here.model, verb, keys, here.path, here.own),
      hasPermissionForKeys(there.model, verb, keys, there.path, there.own),
      { kind: holder.kind, name: holder.name, verb },
    );
  }
  for (const email of [...people].sort()) {
    record(
      hasPermissionResolved(here.model, verb, email, here.path, here.own),
      hasPermissionResolved(there.model, verb, email, there.path, there.own),
      { kind: 'person', name: email, email, verb },
    );
  }
  return { lose, gain };
}

/**
 * Every individual the model names: the members of roles and groups, emails
 * named at this path's scopes, and the deployment owner (bound by every rule
 * that names Admin even when the Admin role does not list them).
 */
function namedCandidateEmails(model: AccessModel, byEmail: CollapsedScope['byEmail']): Set<string> {
  const candidates = new Set<string>(model.deploymentOwners);
  for (const email of model.roles.byEmail.keys()) candidates.add(email);
  for (const email of byEmail.keys()) candidates.add(email);
  return candidates;
}

/**
 * The eligible holders of `verb` expanded to the underlying emails: every
 * email a role or group names, and everyone a rule at this path's scopes
 * names directly, each put to the resolver. The built-in `everyone` can
 * grant arbitrary signed-in users, but this finite expansion can only return
 * emails the rules and the roles name. The deployment owner is a candidate
 * too: the Admin floor admits them whether or not the Admin role lists them.
 */
export function eligibleHolderEmailsResolved(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): Map<string, { name: string; email: string }> {
  const { byEmail } = resolveAtPath(model, verb, relativePath, fileOwn);
  const out = new Map<string, { name: string; email: string }>();
  for (const email of namedCandidateEmails(model, byEmail)) {
    if (hasPermissionResolved(model, verb, email, relativePath, fileOwn)) {
      out.set(email, { name: '', email });
    }
  }
  return out;
}

/**
 * The explicitly named individuals who do NOT hold `verb` here: the
 * complement of `eligibleHolderEmailsResolved` over the same candidates.
 * Used by the merge gate to subtract from a blanket `everyone` grant: it
 * catches denials at any tier, because each candidate is run through full
 * scope resolution.
 */
export function ineligibleNamedEmailsResolved(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): Set<string> {
  const { byEmail } = resolveAtPath(model, verb, relativePath, fileOwn);
  const out = new Set<string>();
  for (const email of namedCandidateEmails(model, byEmail)) {
    if (!hasPermissionResolved(model, verb, email, relativePath, fileOwn)) out.add(email);
  }
  return out;
}
