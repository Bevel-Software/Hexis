import { refAtCommit } from '../../shared/ref-at-commit.js';
import {
  PRIMARY_REPOSITORY_KEY,
  canonicalWorkspaceId,
  repositoryKeyOfWorkspaceId,
  workspaceIdForBranch,
} from '../../shared/workspace-id.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../../shared/logging.js';

const log = logger('access');

import { isAbsence, isSkippedEntry, type ITreeWalker, type WalkListener } from '../../shared/fs.contract.js';
import { isCommitSha, isGitTimeout, type IGitRunner } from '../../shared/git.contract.js';
import { catFileBatchBytes } from '../../shared/cat-file-batch.js';
import { hashEmail } from '../../shared/email-identity.js';
import { NodeGitRunner } from '../version-control/index.js';
import { readRevSha } from '../kb-fs/index.js';
import type { IBotAddresses } from '../bots/index.js';
import type { StoreReadFiles, WorkspaceService } from '../workspace/index.js';
import type {
  IAccessControl,
  AccessDecision,
  AccessDecisionSource,
  AccessTargetKind,
  DenialSource,
  DenialSources,
  GrantPrincipal,
  GrantSource,
  GrantSources,
  PathHolders,
  PathVerbs,
  HolderChange,
  HolderChanges,
  ProspectiveHolders,
  ResolvedPrincipal,
  EligibleHoldersAtRef,
  EligibleHoldersOfPath,
} from './access-control.interface.js';
import {
  DEFAULT_KB_LAYOUT,
  PLUGIN_MANIFEST_FILE,
  isPersonalPluginDir,
  pluginIdentityOf,
  platformRestoreDestination,
} from '@bevel-software/platform-shared';
import type { KbContext } from '../../shared/kb-context.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import type { ISignal } from '../../contracts/state/index.js';
import {
  AccessConfigError,
  AccessUnreadableError,
  synthesizePluginPrincipals,
  GROUPS_YAML,
  SYNCED_GROUPS_YAML,
  parseGroupsFile,
  ADMIN_CANONICAL,
  AGENTS_CANONICAL,
  EVERYONE_CANONICAL,
  EVERYONE_DISPLAY,
  isBuiltInPrincipal,
  KNOWN_VERBS,
  ROLE_TOKEN_PREFIX,
  FIXED_NAME_SOURCES,
  GROUP_TOKEN_PREFIX,
  splitPrincipalToken,
  accessMdSelfEntries,
  accessSourceOf,
  canonicalEmail,
  canonicalRoleName,
  hasAccessFrontmatterExtension,
  isAccessMdPath,
  mergeGroupsIntoRoles,
  parseAccessFile,
  parseOwnAccessEntries,
  parseRolesYaml,
  requiredVerbsFor,
  sourceVerbsFor,
  type GroupsIndex,
  type AccessFile,
  type OwnEntries,
  type ParsedEntry,
  type RolesIndex,
  type Verb,
} from '../access-model/index.js';
import {
  DIRECTORY_SYNC_BOT_EMAIL,
  DIRECTORY_SYNC_BOT_NAME,
} from './directory-sync-bot.js';
import { OwnEntriesMemo, type IOwnEntriesMemo, type WorkspaceOwnEntries } from './own-entries-memo.js';
import { TreeIndexer, type CommitPaths, type ITreeIndexer } from './tree-index.js';
import { visitTreeListing } from './commit-listing.js';
import { frontmatterHead, frontmatterHeadByStarts } from './frontmatter-head.js';
import { mapPooled } from '../../shared/map-pooled.js';
import { rolesWithCapability, type Capability } from './capability-registry.js';

/**
 * What one spec of a batched read came back as: a blob's text, nothing at
 * that path, or an object that is not a file (a directory, say). The last
 * two are told apart on purpose: for the model at a commit, a path that is
 * there but is not a file is not "absent", it is config the model cannot be
 * read from.
 */
type CatFileOutcome =
  | { kind: 'blob'; text: string }
  | { kind: 'missing' }
  | { kind: 'non-blob'; type: string };

/**
 * Read many objects from a git repo in ONE `git cat-file --batch` process.
 * `specs` are `<ref>:<path>` lines; the result array is index-aligned with
 * them. Output protocol per request: `<oid> <type> <size>\n<size bytes>\n`,
 * or `<spec> missing\n` (the spec may itself contain spaces, hence the
 * endsWith checks).
 */
async function catFileBatchOutcomes(
  runner: IGitRunner,
  repoDir: string,
  specs: string[],
): Promise<CatFileOutcome[]> {
  // One reader of the protocol (`catFileBatchBytes`); here each blob is text.
  const outcomes = await catFileBatchBytes(runner, repoDir, specs);
  return outcomes.map((o) => (o.kind === 'blob' ? { kind: 'blob', text: o.bytes.toString('utf-8') } : o));
}

/**
 * {@link catFileBatchOutcomes} for callers that want text or nothing: the
 * blob's text, or null when the spec is missing at the ref or resolves to a
 * non-blob — the own-entries reads, where a directory where a file was
 * named simply carries no entries.
 */
async function catFileBatch(
  runner: IGitRunner,
  repoDir: string,
  specs: string[],
): Promise<(string | null)[]> {
  const outcomes = await catFileBatchOutcomes(runner, repoDir, specs);
  return outcomes.map((o) => (o.kind === 'blob' ? o.text : null));
}


/** Whether two grant or denial sources name the same scope. */
function sameSource(a: DenialSource, b: DenialSource): boolean {
  return a.kind === 'direct' ? b.kind === 'direct' : b.kind === 'ancestor' && a.path === b.path;
}

/** How close a source is to its target: the target's own scope, then deeper folders before shallower ones. */
function closeness(s: DenialSource): number {
  return s.kind === 'direct' ? Number.MAX_SAFE_INTEGER : s.path.split('/').length;
}

/** The rules of one tree: what a branch model (or a model at a commit) holds, opaque to everything but this file. */
export interface AccessModel {
  roles: RolesIndex;
  accessFilesByDir: Map<string, AccessFile>;
  /**
   * Whether the active groups source loaded cleanly — see {@link GroupsHealth}.
   * A broken source degrades (groups contribute nothing) but is recorded here
   * so admin surfaces can banner it instead of silently resolving without
   * groups.
   */
  groupsHealth: GroupsHealth;
  /**
   * Canonical emails that count as Admin whatever `roles.yaml` says — the
   * deployment owner (`ADMIN_EMAIL`). Empty when none is configured.
   *
   * An owner IS an Admin, for every verb: resolution gives them the Admin
   * role's own keys (`principalKeysOf`), so they read, download, write and
   * own exactly where a member of the role does and are excluded exactly
   * where the role is, and they hold the two hardcoded `write` rescues and
   * the root floor as the role does. The owner is the person who can already
   * change `ADMIN_EMAIL` itself, so none of this concedes anything they could
   * not already take — while withholding it turns a `roles.yaml` that has
   * lost its last Admin into a knowledge base nobody can repair through the
   * app, and an owner the file does not name into someone the write floor
   * admits everywhere and the read gate admits nowhere.
   */
  deploymentOwners: ReadonlySet<string>;
  /**
   * Which addresses are bots'. A bot is part of `everyone` like any account
   * and holds the built-in `Agents` principal on top; it holds no role and is
   * no admin (see `modules/bots`).
   */
  bots: IBotAddresses;
}

/** The address book of a deployment without bots: nobody is one. */
const NO_BOTS: IBotAddresses = {
  isBot: () => false,
  domain: () => '',
};

function roleKnown(roles: RolesIndex, canonicalRole: string): boolean {
  return roles.byCanonical.has(canonicalRole) || isBuiltInPrincipal(canonicalRole);
}


/**
 * Health of the ACTIVE groups source as of the last load. `ok: false` means
 * the source EXISTS but could not be read or parsed — groups contribute
 * nothing, bare grant tokens fall through to roles, and group-backed denies
 * drop (the owner's explicit degrade-loudly decision, NOT fail-closed). The
 * marker is carried on the loaded model and surfaced by the groups admin
 * endpoints so the Groups & Members page can banner it.
 */
export type GroupsHealth = { ok: true } | { ok: false; file: string; reason: string };

/**
 * Load the ACTIVE group source through `read` (working tree or at-ref — the
 * caller supplies the reader, so both model loaders share one mode rule):
 * `synced-groups.yaml` existing → IdP mode (groups.yaml ignored entirely,
 * even when the synced file is empty or malformed — falling back would
 * resurrect retired manual groups); otherwise `groups.yaml` → manual mode.
 *
 * `read` returns null for a genuinely-absent file — ENOENT/ENOTDIR, the
 * reader's judgement through the fs probe — and THROWS for any other failure.
 * Every thrown error — notably one on `synced-groups.yaml` — is treated as a
 * BROKEN source: no groups, no fallback to the manual file (falling back
 * would resurrect retired groups), and an `ok: false` health marker.
 * Structural parse failures degrade the same way; this function never throws
 * (except to let an `AccessUnreadableError` through — see below).
 */
export async function loadActiveGroups(
  read: (filename: string) => Promise<string | null>,
): Promise<{ groups: GroupsIndex; sourceFile: string; warnings: string[]; health: GroupsHealth }> {
  const texts = new Map<string, RuleText>();
  // The synced source first: there (even unreadable), the manual one is retired and not read.
  for (const name of [SYNCED_GROUPS_YAML, GROUPS_YAML]) {
    let text: string | null;
    try {
      text = await read(name);
    } catch (err) {
      // An at-ref `read` throws this when git itself failed — the file's
      // existence is UNKNOWN, not absent and not broken. That must propagate:
      // swallowing it into a broken-groups marker builds a model with no groups
      // in it and caches that model for the commit, so every group-based grant
      // and denial at that commit is wrong on the strength of a flaky
      // subprocess. roles.yaml and access.md already fail the build closed on
      // the same error; groups cannot be the one input that does not.
      if (err instanceof AccessUnreadableError) throw err;
      texts.set(name, { unreadable: err instanceof Error ? err.message : String(err) });
      break;
    }
    if (text !== null) {
      texts.set(name, text);
      break;
    }
  }
  return groupsFromTexts(texts);
}

// ---------------------------------------------------------------------------
// Resolver — walks repo root → file dir, accumulating per-principal state.
// ---------------------------------------------------------------------------

type GrantState = 'grant' | 'denied';


/**
 * Where a single access scope's rules live. `'own'` is the node's own
 * frontmatter (the most-specific scope, only present for a file target);
 * otherwise it's the repo-relative `access.md` path that governs the scope
 * (e.g. `access.md`, `Knowledge/Sales/access.md`). `grantSources` reads this
 * to tell the dialog WHERE a principal's access comes from. */
export type ScopeSource = { kind: 'own' } | { kind: 'access-md'; path: string };

/**
 * The grant/deny state a single access scope (one `access.md` or a node's own
 * frontmatter) declares for `verb`, keyed by principal. Superset grants are
 * already folded in (grant-only — see `buildScope`), so `byRole`/`byEmail`
 * hold the *effective* verdict each named principal gets at this one scope.
 *
 * `byRole` and `byEmail` hold FILE-BACKED entries only — every key is a
 * token some line in the file spells, which is what makes them the source
 * of "what can be removed here" (`grantSources`). `everyone` is the one
 * DERIVED verdict: what an unnamed signed-in caller gets at this scope. It
 * is the literal `everyone` entry's state, promoted to a grant when the
 * scope grants a PUBLIC plugin principal (one whose plugin admits everyone,
 * so everyone holds it). Kept apart from `byRole` on purpose: a synthetic
 * `everyone` key there would read as a line to revoke that no file has.
 *
 * `source` identifies the file the scope's rules come from (see `ScopeSource`),
 * so a caller can map a per-scope verdict back to the editable file.
 */
interface AccessScope {
  byRole: Map<string, GrantState>;
  byEmail: Map<string, GrantState>;
  everyone: GrantState | undefined;
  source: ScopeSource;
  /**
   * The keys whose `'denied'` in `byRole` / `byEmail` is IMPLIED — a denial
   * of a verb the target presupposes (`deny write` when resolving `owner`),
   * with no `deny <target>` line of their own here. The verdict is as real as
   * any (the effective walk, the eligible lists and the collapsed view treat
   * it as denied), but it is not a LINE in this file: `denialSources`, which
   * reports the entries a person can lift, leaves it out.
   */
  implied: { byRole: Set<string>; byEmail: Set<string> };
}

/**
 * Resolve the per-scope verdicts for `verb` at `relativePath`, ordered
 * **closest-to-the-file first**: the node's own frontmatter, then its
 * directory's `access.md`, then each parent up to the repo root.
 *
 * Permission resolution honours closeness *before* tier: the first scope that
 * yields any verdict for a principal wins, and only ties *within* that scope
 * fall back to the email > role > everyone ordering (see
 * `hasPermissionResolved`). `collapseScopes` flattens this into the
 * closest-wins-per-principal view the display helpers use.
 */
/** How the access check reads the files of a workspace, at absolute paths under its repository folder. */
interface PlaceFiles {
  /** A file's text; throws as the disk does (`isAbsence` for a file that is not there). */
  readText(file: string): Promise<string>;
  /** As much of a file as its frontmatter takes (see {@link frontmatterHead}). */
  frontmatterHead(file: string): Promise<string>;
  /** What is at `file`, not following a link; null when nothing is. */
  lstatOrNull(file: string): Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean } | null>;
  /** What is at `file`, following a link; null when nothing is. */
  statOrNull(file: string): Promise<unknown>;
  walkKb(root: string, listeners: readonly WalkListener[]): Promise<unknown>;
}

/** Where the access check reads a workspace (`AccessControlService.place`). */
interface AccessPlace {
  /** The repository folder: the checkout's path, whether or not a checkout is there. */
  readonly repoDir: string;
  /** Where git runs: the checkout, or the shared repository for a branch with no checkout. */
  readonly gitDir: string;
  /** For a branch with no checkout, the commit it is read at, which stands in for `HEAD`. Null for a checkout. */
  readonly commit: string | null;
  readonly files: PlaceFiles;
  /**
   * For a branch with no checkout, whether it holds a save not in a commit
   * yet that changed its access rules: it is then answered from `files` (its
   * commit with its saves), never from a map of the commit alone.
   */
  readonly fromFiles: boolean;
  /** What a model read from `files` answers for: the commit, with the saves it holds. Null for a checkout. */
  readonly snapshot: string | null;
}

/** Re-exported where the access check's callers and tests have always found it. */
export { refAtCommit } from '../../shared/ref-at-commit.js';

/** A branch with no checkout's files, as the repository holds them at its commit. */
function storeFiles(files: StoreReadFiles): PlaceFiles {
  return {
    readText: (file) => files.readTextFile(file),
    // By its start, never the whole file: a transcript beside the pages may be
    // larger than git hands over in one read, and a read that failed must not
    // be what decides a file has no rules of its own (`readOwnEntries`).
    frontmatterHead: (file) => frontmatterHeadByStarts((n) => files.readHead(file, n)),
    lstatOrNull: (file) => files.lstatOrNull(file),
    statOrNull: (file) => files.statOrNull(file),
    walkKb: (root, listeners) => files.walkKb(root, listeners),
  };
}

/** A manifest's parsed object, or null for absent, unparsable or not-an-object text. */
function parseManifestText(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function resolveScopes(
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
  // write` strips `owner`, a `deny read` strips all three — nobody owns what
  // they may not edit, or edits what they may not open), and a `read` grant
  // confers no `write`. Within the scope a grant always wins over a deny of
  // the same principal, so a same-file grant of the target or of a superset
  // overrides a deny of the target or of a prerequisite (`owner:` beats `deny
  // write`, `write:` beats `deny read`).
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
    // target's own `deny` line is never re-labelled as implied.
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
    // The anonymous caller's verdict at this scope — what someone who holds
    // exactly the PUBLIC keys (a plugin principal whose plugin admits
    // everyone, so everyone holds it) resolves to, by the same tiers a named
    // caller gets: a grant via any public key wins, else a denial via one
    // denies, else the built-in `everyone` entry decides. Derived HERE, where
    // a scope's verdicts are built, so every reader of it — the permission
    // check, the eligible lists, the `restricted` flag, the compiler's
    // everyone audience — sees one truth; and derived into its own field,
    // never into `byRole`, so the entries a person can remove stay exactly
    // the lines the files hold.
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
  // The node's own frontmatter is the most specific scope. Role refs there are
  // not pre-filtered (the dir chain is, in loadModel), so drop unknown roles.
  if (fileOwn) scopes.push(buildScope(fileOwn, true, { kind: 'own' }));
  const chain = dirChainFor(relativePath);
  for (let i = chain.length - 1; i >= 0; i--) {
    const file = model.accessFilesByDir.get(chain[i]);
    if (file) scopes.push(buildScope(file.entries, false, { kind: 'access-md', path: file.path }));
  }
  return scopes;
}

/** The collapsed closest-wins view: per-principal verdicts with no single
 * source (it's a flattening across scopes). */
type CollapsedScope = Pick<AccessScope, 'byRole' | 'byEmail' | 'everyone'>;

/**
 * Flatten ordered scopes (closest→farthest) into a single closest-wins
 * per-principal view. Used by the display / eligibility helpers, which only
 * need "what's this principal's effective verdict?" — not the scope-by-scope
 * precedence the permission decision applies.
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

function resolveAtPath(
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
 * whose plugin grants `everyone`), plus — for a deployment owner — the Admin
 * role's own keys, whether or not `roles.yaml` names them: the owner IS an
 * Admin (see `AccessModel.deploymentOwners`), so every rule that binds the
 * role binds them, for every verb. Undefined when there is nothing at all,
 * matching the plain `byEmail.get` the tier-2 check used to read.
 */
function principalKeysOf(model: AccessModel, email: string): Set<string> | undefined {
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

/** The explicit key of the Admin ROLE — never the bare token, which a same-named group may own. */
const ADMIN_ROLE_KEY = `${ROLE_TOKEN_PREFIX}${ADMIN_CANONICAL}`;

/**
 * The verbs the Admin floor at the repository root confers: write, and the
 * read that write implies (`VERB_REQUIRES`). An admin who may change
 * everything under the root may see it; otherwise the read-before-write gate
 * refuses them the very change the floor grants. Download is not implied by
 * write and stays with the access tree.
 */
function holdsAdminFloor(verb: Verb): boolean {
  return verb === 'write' || verb === 'read';
}

/**
 * Add to `keys` what holding them confers on top: every plugin principal
 * expanded from one of the keys, and the public keys every caller holds.
 */
function addDerivedKeys(model: AccessModel, keys: Set<string>): Set<string> {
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
 * Every principal key that being in `group` confers — the group's OWN key,
 * the roles that list the group (`group:<Name>` in roles.yaml), the plugin
 * principals whose roster admits the group directly or through one of those
 * roles, and the public keys every caller holds. This is the group-shaped
 * twin of `principalKeysOf`: a member's key set minus everything they hold
 * for reasons of their own. `null` when no group of that name exists.
 *
 * Groups are keyed by `group/<name>`, and by their bare canonical name
 * when no role owns it (`mergeGroupsIntoRoles`); roles by the bare name and
 * `role/<name>`. `group` may be spelled either way: a bare name whose record
 * is a ROLE still finds the group through its `group/` alias, because this
 * question is always asked of the group.
 */
function principalKeysOfGroup(model: AccessModel, group: string): Set<string> | null {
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
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * The tier-2 half of `hasPermissionResolved` on its own: a verdict for a set
 * of principal KEYS with no person behind them — no direct-email tier, no
 * admin rescue, no machine-owned rule — only the Admin floor (write, and the
 * read it implies), when the keys include the Admin role. Closest scope
 * first; within a scope a grant to any key wins over a denial to another,
 * exactly as for a person.
 */
function hasPermissionForKeys(
  model: AccessModel,
  verb: Verb,
  keys: ReadonlySet<string>,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  const adminFloor = holdsAdminFloor(verb) && keys.has(ADMIN_ROLE_KEY);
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
 * Whether a scope sits at the Admin write floor: the repository root's own
 * `access.md`, or the own frontmatter of a file directly in the root (those
 * files are part of the root, so their own rules cannot take Admin's write
 * away either). A folder directly in the root is not covered — its own
 * `access.md` is an ordinary subfolder scope that may exclude Admin.
 */
function isAdminFloorScope(scope: AccessScope, relativePath: string): boolean {
  if (scope.source.kind === 'own') return !relativePath.includes('/');
  return scope.source.path === 'access.md';
}

function isAdminEmail(model: AccessModel, email: string): boolean {
  // A bot is never an admin, whatever roles.yaml or the environment says.
  if (model.bots.isBot(email)) return false;
  if (model.deploymentOwners.has(email)) return true;
  const roles = model.roles.byEmail.get(email);
  // Check the explicit `role/admin` alias: it is the role's whatever the
  // bare key holds, and a group that happens to be named "Admin" is only
  // ever `group/admin` — its members never inherit the capability.
  return !!roles && roles.has(ADMIN_ROLE_KEY);
}

/**
 * Resolve whether `userEmail` has `verb` on `relativePath`.
 *
 * Precedence is **closeness first, tier second**: scopes are walked from the
 * node's own frontmatter outward to the repo root, and the first scope that
 * yields any verdict for the caller decides. Only *within* a single scope do
 * the tiers break the tie, most-specific first: a direct email entry beats a
 * role entry, which beats the built-in `everyone` role. When two of the
 * caller's roles conflict at the same scope, grant wins (a deny on one role
 * does not undo a grant via another). A closer scope's `everyone` grant
 * therefore overrides a farther scope's email deny, and vice versa.
 * Default-deny: no verdict at any scope → no access.
 *
 * Two hardcoded overrides for `write`, applied before scope resolution:
 *   - `roles.yaml` is Admin-only, regardless of any access.md content.
 *     Hard rule — the file that decides who's an admin can't be edited by
 *     a non-admin without creating a privilege-escalation loop.
 *   - Any `access.md` file is always writable by admins, even if the file
 *     itself excludes them or fails to parse cleanly. These are the rescue
 *     mechanism for the rest of the tree — without this, a typo in
 *     `access.md` could permanently lock admins out of fixing it.
 *
 * "Admin" for BOTH rescues means the `Admin` role in `roles.yaml` OR the
 * deployment owner (`ADMIN_EMAIL`). Without the second, the first rule turns
 * into the lockout it exists to prevent: a `roles.yaml` that has lost its last
 * Admin — a bad merge, a renamed address, a restored backup — can then be
 * repaired only by committing to the KB repo by hand, because the one file
 * that decides who may fix it is the one file nobody may write. The deployment
 * owner is whoever can already set `ADMIN_EMAIL`, so this concedes no
 * authority they did not have; it only gives it a door.
 *
 * One floor for `write` and the `read` it implies (`holdsAdminFloor`), applied
 * during the walk: an admin (same definition) always holds both at the
 * repository root. When the walk reaches the root `access.md` (or the own
 * frontmatter of a file directly in the root) — or runs out of scopes without
 * a verdict — an admin is granted, whatever the root file says, so no root
 * rule can lock the deployment out of its own tree, and nobody who may change
 * everything under the root is refused the sight of it. A NEARER scope still
 * decides first: a subfolder that denies Admin (or denies `everyone` without
 * naming Admin) excludes admins there like anyone else. The root file's own
 * entries are not rewritten — the floor is a verdict, not a grant line — so
 * `grantSources` stays file-backed.
 *
 * No special-case for `download` (or `owner`) — they fall through to scope
 * resolution; write implies read, not download.
 */
function hasPermissionResolved(
  model: AccessModel,
  verb: Verb,
  userEmail: string,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  return decidePermissionResolved(model, verb, userEmail, relativePath, fileOwn).allowed;
}

/**
 * WHAT decided one caller's verdict: `hasPermissionResolved` with its reasoning
 * kept. `scope` is the scope whose entry settled it (null for the hardcoded
 * admin rescues and for default-deny; the root scope, or null when there is
 * none, for the Admin write floor); `via` is the tier that matched and `key`
 * the principal key it matched on (the caller's email, a role/group/plugin
 * key, or `everyone`). `hasPermissionResolved` IS this function's `allowed`,
 * so an explanation can never disagree with the gate.
 */
interface PermissionDecision {
  allowed: boolean;
  scope: AccessScope | null;
  via: 'email' | 'principal' | 'everyone' | 'admin-rescue' | 'admin-floor' | 'default-deny';
  key?: string;
}

function decidePermissionResolved(
  model: AccessModel,
  verb: Verb,
  userEmail: string,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): PermissionDecision {
  const email = canonicalEmail(userEmail);

  if (verb === 'write') {
    if (relativePath === 'roles.yaml') {
      return { allowed: isAdminEmail(model, email), scope: null, via: 'admin-rescue' };
    }
    if (isAccessMdPath(relativePath) && isAdminEmail(model, email)) {
      return { allowed: true, scope: null, via: 'admin-rescue' };
    }
  }

  const adminFloor = holdsAdminFloor(verb) && isAdminEmail(model, email);
  // The deployment owner IS Admin: `principalKeysOf` gives them the role's
  // keys, so the Admin rules along the way bind them too — a subfolder
  // denying Admin excludes the owner exactly as it excludes the role's
  // members, and one granting Admin admits them.
  const userRoles = principalKeysOf(model, email);
  const scopes = resolveScopes(model, verb, relativePath, fileOwn);

  for (const scope of scopes) {
    if (adminFloor && isAdminFloorScope(scope, relativePath)) return { allowed: true, scope, via: 'admin-floor' };

    // Tier 1 — direct email entry is the most specific verdict at this scope.
    const direct = scope.byEmail.get(email);
    if (direct) return { allowed: direct === 'grant', scope, via: 'email', key: email };

    // Tier 2 — the caller's roles. A grant via any one of them wins over a deny
    // via another at this same scope (a `deny Engineer` doesn't undo an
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

    // Tier 3 — the built-in `everyone` role (derived: a public plugin
    // principal granted here counts, see `AccessScope.everyone`). It binds a
    // bot like any account: a nearer `deny everyone` excludes it too.
    if (scope.everyone) {
      return { allowed: scope.everyone === 'grant', scope, via: 'everyone', key: EVERYONE_CANONICAL };
    }

    // No verdict at this scope — fall through to the next (farther) one.
  }

  // No verdict anywhere (and no root access.md to stop at): the floor still holds.
  return adminFloor
    ? { allowed: true, scope: null, via: 'admin-floor' }
    : { allowed: false, scope: null, via: 'default-deny' };
}

/**
 * The `access.md` that a FOLDER target's own grants live in — its direct scope.
 * Root (`''`) → `access.md`; otherwise `<dir>/access.md`. (Mirrors
 * `accessMdPathForFolder` in the mutation service; duplicated here to keep the
 * resolver free of a write-side import.)
 */
function ownAccessMdForFolder(repoRelDir: string): string {
  return repoRelDir ? `${repoRelDir}/access.md` : 'access.md';
}

/**
 * Map the scope that granted a principal to a `GrantSource`, given the target.
 * The scope's own source (`own` frontmatter vs an `access.md` path) plus the
 * target kind decides direct-vs-ancestor:
 *   - file target:   own-frontmatter scope → direct; any `access.md` → ancestor.
 *   - folder target: the folder's OWN `access.md` → direct; any other → ancestor.
 */
function scopeToGrantSource(
  scope: AccessScope,
  kind: AccessTargetKind,
  relativePath: string,
): GrantSource {
  if (scope.source.kind === 'own') return { kind: 'direct' };
  const path = scope.source.path;
  const ownPath = kind === 'folder' ? ownAccessMdForFolder(relativePath) : null;
  if (ownPath !== null && path === ownPath) return { kind: 'direct' };
  return { kind: 'ancestor', path };
}

/**
 * Where a scope's rules live, as the place a person edits: a folder (the
 * directory of its `access.md`) or the target's own frontmatter.
 */
function decisionSourceOf(
  scope: AccessScope,
  kind: AccessTargetKind,
  relativePath: string,
): AccessDecisionSource {
  if (scope.source.kind === 'own') return { kind: 'frontmatter', path: relativePath, inherited: false };
  const folder = path.posix.dirname(scope.source.path);
  const dir = folder === '.' ? '' : folder;
  const grant = scopeToGrantSource(scope, kind, relativePath);
  return { kind: 'folder', path: dir, inherited: grant.kind === 'ancestor' };
}

/** A resolver decision in the terms `explainAccess` reports. */
function explainDecision(
  model: AccessModel,
  decision: PermissionDecision,
  kind: AccessTargetKind,
  relativePath: string,
): AccessDecision {
  const source = decision.scope ? decisionSourceOf(decision.scope, kind, relativePath) : null;
  const base = { allowed: decision.allowed, source };
  switch (decision.via) {
    case 'admin-rescue':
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
 * Resolve EVERY file scope that names a principal for `verb`, ordered
 * closest-first — the source-returning twin of `hasPermissionResolved`, but
 * returning the WHOLE list of removable entries rather than just the winner.
 *
 * Only the principal's OWN named entry yields a source — a `user` by their email,
 * a `role` by its role token. A grant that reaches the user via a group/role they
 * belong to, the built-in `everyone`, or admin-rescue is NOT their entry, so it
 * never adds a source (the group/role shows as its own row instead). The list is:
 *   - `[]` (verb omitted by the caller) when the principal effectively holds no
 *     `verb` via a named entry: they're not named, OR their CLOSEST own-email
 *     verdict is a `deny` (cut off — any farther grant is dead), OR they only
 *     resolve via a group/everyone/rescue.
 *   - otherwise `[closest, …farther]` — each scope where the principal's own
 *     entry GRANTS the verb, closest-first, up to (but not including) a closer
 *     own-email `deny`. `[0]` is the effective source.
 *
 * Why all of them, not just `[0]`: the dialog must tell "granted here" apart from
 * "granted here AND also inherited from a parent" (both collapse to `direct`
 * under closest-wins), and the revoke flow needs the inherited remainder that
 * survives removing the direct entry. A group/everyone grant at some scope does
 * not add a source AND does not hide a farther own-entry the principal is named
 * in (removing it is still meaningful if the group/role grant is later removed).
 */
function resolveGrantSourcesForVerb(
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
    // A named principal can be spelled two ways in a file: the bare token and
    //     its explicit `role/<name>` or `group/<name>` token. Which spellings
    //     are THIS principal's entries is `ownTokensOf`'s one rule — the bare
    //     token counts only when the bare key is this principal's (the role
    //     when one exists, else the group), and a pinned `'exact'` counts the
    //     literal spelling alone.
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
    // The principal's OWN email entry at this scope is the only thing that yields
    // a removable source. A grant adds it; a deny cuts off everything farther
    // (closeness-first: a closer deny shadows farther grants).
    const direct = scope.byEmail.get(email);
    if (direct === 'denied') break;
    if (direct === 'grant') out.push(scopeToGrantSource(scope, kind, relativePath));
    // A group/everyone grant or deny at this scope is NOT this user's own entry:
    // it neither adds a source nor hides a farther own-entry, so we keep walking.
  }
  return out;
}

/**
 * WHICH token spellings in a file are THIS role-shaped principal's own entries
 * — in one place because the grant walk, the denial walk and the revoke splice
 * must all agree on it (a disagreement attributes a bare token to the wrong
 * principal, which is how a "restrict" silently strips a same-named role's
 * grant).
 *
 *   - `role/X` is the role: its own entries are `role/X`, plus the bare `X`
 *     unless a GROUP owns the bare key (no role X exists, a group X does).
 *   - `group/X` is the group: `group/X`, plus the bare `X` unless a ROLE
 *     owns it — under role-first precedence a same-named role always does.
 *   - A bare `X` is whoever owns the bare key, with that kind's explicit
 *     spelling; a bare token with no record (`everyone`, a plugin token, a
 *     vanished principal) is just itself plus the `role/` spelling a legacy
 *     role grant may carry.
 *   - PINNED EXACT (`tokenMatch: 'exact'`): only the literal spelling. The
 *     caller pinned the same identity into the splice it is checking.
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
 * The polarity twin of {@link resolveGrantSourcesForVerb}: every file scope
 * whose own entry for this principal DENIES `verb`, closest-first.
 *
 * Same walk, mirrored stopping rule. A grant in the principal's own entry at a
 * scope ENDS the list — under closest-wins a farther deny is dead, and reporting
 * it would have the dialog say "restricted" about a verb the principal holds.
 * A grant or deny reaching the principal through a group/role/`everyone` is not
 * their own entry: it is neither a denial to report nor a reason to stop, so the
 * walk carries on past it, exactly as the grant twin does.
 *
 * Returns `[]` when the principal is not denied `verb` by any file entry.
 */
function resolveDenialSourcesForVerb(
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
      // A grant under EITHER spelling wins within the scope (`buildScope` lets a
      // grant stick over a deny of the same principal), so it ends the walk
      // whether or not the other spelling denies here.
      if (states.includes('grant')) break;
      // Only a `deny <verb>` LINE is a source; a denial the scope implies from
      // a prerequisite verb's line (`deny write` when asking about owner) is
      // real but is not this verb's entry — the prerequisite's own report is
      // where it can be lifted.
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
 * The model as it will be once `fromPath` has been moved or copied to
 * `toPath`: every `access.md` the operation carries, keyed at the directory
 * it lands in, since the rules a folder carries travel with its bytes.
 *
 * What travels is BYTES, and the name they land under decides what they
 * govern — `landing` is the caller's answer to that (see
 * `relocationSubject`), already parsed as the destination path:
 *
 * - a FOLDER takes every `access.md` at or under it, each re-keyed to the
 *   directory it lands in, and `landing` plays no part;
 * - a FILE governs a directory exactly when it lands as that directory's
 *   `access.md`, whatever it was called before — a copy `copy_file` allows,
 *   and one that governs the destination folder the moment it lands. Its key
 *   is a PARENT directory, never a path under `fromPath`, which is why the
 *   prefix walk above cannot see it.
 *
 * The emptied side is the mirror: an `access.md` that MOVES stops governing
 * the directory it left, whether or not it governs anything where it lands.
 *
 * PREVIEW ONLY. Nothing here reads disk and nothing here decides whether an
 * operation may run — the gates resolve against the model as it IS. This
 * answers the other question, the one a dry run asks: what will be true
 * afterwards. Judging the destination as it stands today is what made a
 * rename warn about losing the owner access the folder's own `access.md` was
 * about to hand straight back.
 *
 * `sourceRemains` is the difference between a copy and a move: a copy leaves
 * the rules where they were, a move takes them away. It changes the answer
 * only when the destination resolves through a directory the source
 * occupied; nothing else consults those keys.
 */
function withRelocatedAccessFiles(
  model: AccessModel,
  fromPath: string,
  toPath: string,
  opts: { sourceRemains: boolean; sourceIsFolder: boolean; landing?: AccessFile | null },
): AccessModel {
  /** Directories the operation takes an `access.md` AWAY from. */
  const emptied: string[] = [];
  /** Directories it leaves one IN, with the file as it will be read there. */
  const landing: { toDir: string; file: AccessFile }[] = [];
  if (opts.sourceIsFolder) {
    for (const [dir, file] of model.accessFilesByDir) {
      if (dir !== fromPath && !dir.startsWith(`${fromPath}/`)) continue;
      emptied.push(dir);
      landing.push({ toDir: `${toPath}${dir.slice(fromPath.length)}`, file });
    }
  } else {
    const fromDir = parentDirOf(fromPath);
    if (isAccessMdPath(fromPath) && model.accessFilesByDir.has(fromDir)) emptied.push(fromDir);
    if (opts.landing) landing.push({ toDir: parentDirOf(toPath), file: opts.landing });
  }
  if (emptied.length === 0 && landing.length === 0) return model;
  const accessFilesByDir = new Map(model.accessFilesByDir);
  if (!opts.sourceRemains) for (const dir of emptied) accessFilesByDir.delete(dir);
  for (const { toDir, file } of landing) {
    // A directory that already has an `access.md` keeps it. The operation
    // would be refused for landing on something that exists long before the
    // two files could meet, so the model must not invent a merge either.
    if (accessFilesByDir.has(toDir)) continue;
    accessFilesByDir.set(toDir, {
      ...file,
      dir: toDir,
      path: toDir ? `${toDir}/access.md` : 'access.md',
    });
  }
  return { ...model, accessFilesByDir };
}

/** The directory a repo-relative file path sits in; `''` for the repo root. */
function parentDirOf(relativePath: string): string {
  const cut = relativePath.lastIndexOf('/');
  return cut === -1 ? '' : relativePath.slice(0, cut);
}

/**
 * One file's own-entries, parsed as the path `asName` would be read.
 *
 * The same frontmatter means two different things by name: in an `access.md`
 * it is the FOLDER's rules (and the file governs itself only through the
 * body format — see {@link accessMdSelfEntries}), and anywhere else it is the
 * file's own. Which is why a preview must read the bytes as the name they
 * LAND under, not the one they are leaving.
 */
function ownEntriesFromText(text: string, asName: string): OwnEntries | null {
  return isAccessMdPath(asName) ? accessMdSelfEntries(text) : parseOwnAccessEntries(text);
}

/**
 * Build the repo-root → path chain of directory scopes that govern
 * `relativePath`, e.g. `Knowledge/Sales/Foo.md` →
 * `['', 'Knowledge', 'Knowledge/Sales', 'Knowledge/Sales/Foo.md']`.
 *
 * Every segment is included, INCLUDING the leaf. For a file leaf the leaf
 * entry simply never matches a directory key in `accessFilesByDir` (those are
 * keyed by the access.md's parent dir), so it's a harmless no-op. For a
 * DIRECTORY leaf (e.g. resolving `canRead('Knowledge/Secret')` for a folder),
 * including it means `Knowledge/Secret/access.md`'s own rules apply to the
 * folder itself — without this, a folder's own read grant would not apply to
 * the directory node that names it.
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
 * `everyone` role. Used only for display semantics: when this is true
 * the UI can say "everyone can see this" instead of listing a meaningless
 * role set. Any effective denial that carves someone out keeps the node
 * reported as restricted.
 */
function canEveryoneReadResolved(
  model: AccessModel,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  const { byEmail, everyone } = resolveAtPath(model, 'read', relativePath, fileOwn);
  // Baseline: an unnamed signed-in user (no email/role entries) reads only via
  // `everyone`. As a single principal, its collapsed verdict is its closest —
  // exactly what that user resolves to.
  if (everyone !== 'grant') return false;
  // Every *named* principal must also still read. A collapsed deny may have
  // been shadowed by a closer-scope `everyone` grant, so re-resolve each
  // candidate through the closeness-first gate rather than trusting the
  // collapsed deny state. The candidates are the same set the eligible-email
  // lists enumerate — roles.yaml members, inline-named users, and the
  // deployment owner, whom a `deny Admin` carves out like any member of the
  // role whether or not roles.yaml names them.
  for (const email of namedCandidateEmails(model, byEmail)) {
    if (!hasPermissionResolved(model, 'read', email, relativePath, fileOwn)) return false;
  }
  // Bots are part of everyone and no list names them: a rule that keeps the
  // built-in `Agents` principal out (`deny Agents`) carves every bot out, so
  // the path is restricted, as it is when a role is denied. Asked with the
  // keys of a bot no rule names, as `botKeysOf` builds them: `Agents` and
  // every plugin principal a roster naming `Agents` gives it, so a deny of
  // such a plugin carves every bot out too.
  const unnamedBot = addDerivedKeys(model, new Set([AGENTS_CANONICAL]));
  return hasPermissionForKeys(model, 'read', unnamedBot, relativePath, fileOwn);
}

/**
 * Resolve whether `userEmail` may READ `relativePath`.
 *
 * Read is default-deny: a path is readable only when resolution grants the
 * caller `read` directly, via one of their roles, via the built-in `everyone`
 * role, or via `write:`/`owner:` (both imply read).
 *
 * No admin rescue on root files (that is write's), but the Admin floor
 * holds: an admin — a member of the role or the deployment owner — reads
 * wherever no nearer scope excludes Admin, whether or not the root names it,
 * because the floor gives them write there and write implies read. A
 * subfolder that denies Admin, or everyone, takes the read away as it does
 * for any principal.
 */
function canReadResolved(
  model: AccessModel,
  userEmail: string,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): boolean {
  return hasPermissionResolved(model, 'read', userEmail, relativePath, fileOwn);
}

/**
 * The key set someone holding exactly the principal behind `token` carries —
 * the question "would a member of this principal be allowed?" put to
 * `hasPermissionForKeys`. A group gets its full member key set
 * (`principalKeysOfGroup`); a role or plugin principal gets every key its
 * record is registered under (the bare name and the `role/` alias share one
 * record) plus the plugin principals expanded from those keys; a token with no
 * record (`everyone`, a vanished principal) is just itself. Public keys are
 * always included — every caller holds them.
 */
function principalKeysOfToken(model: AccessModel, token: string): Set<string> {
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

function eligibleHoldersResolved(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): { principals: ResolvedPrincipal[]; roles: string[]; users: { name: string; email: string }[] } {
  const { byRole, byEmail, everyone } = resolveAtPath(model, verb, relativePath, fileOwn);

  // (kind, display name) → one entry. The `byRole` keys are the merged
  // index's canonical tokens exactly as granted (bare, or the
  // `role/` or `group/` alias); the `byCanonical` record a key hits carries
  // its kind — a `role/` alias always hits the role record, a `group/` alias
  // the group record, a bare key the role when one exists, else the group. A
  // token with no record (the built-in `everyone`, or a grant naming a
  // since-vanished principal) degrades to 'role', the pre-groups display.
  // When one display name is granted as BOTH (the role plus a same-named
  // group via `group/`) BOTH entries survive — they are DIFFERENT
  // principals, and collapsing them to one would hide one of the grants from
  // every consumer of the eligible list.
  const byIdentity = new Map<string, ResolvedPrincipal>();
  const addPrincipal = (name: string, kind: ResolvedPrincipal['kind']) => {
    const key = `${kind}\0${name.toLowerCase()}`;
    if (!byIdentity.has(key)) byIdentity.set(key, { name, kind });
  };
  // Every row is re-checked against the resolver. The collapsed view keeps a
  // principal's closest OWN verdict, but a nearer scope can still decide for
  // them without naming them — a `deny everyone` in a subfolder cuts off a
  // root `write: Admin` — and a list that named them anyway would tell the
  // dialog and the denial message that someone is eligible whom the gate then
  // refuses.
  const allowedFor = (keys: ReadonlySet<string>) =>
    hasPermissionForKeys(model, verb, keys, relativePath, fileOwn);
  for (const [canonical, state] of byRole) {
    if (state !== 'grant') continue;
    if (!allowedFor(principalKeysOfToken(model, canonical))) continue;
    const record = model.roles.byCanonical.get(canonical);
    addPrincipal(record ? record.displayName : canonical, record?.kind ?? 'role');
  }
  // The Admin floor (see `hasPermissionResolved`): Admin holds write, and the
  // read it implies, here whenever no nearer scope excludes it, whether or not
  // any file names it.
  if (holdsAdminFloor(verb) && model.roles.byCanonical.has(ADMIN_ROLE_KEY)) {
    const adminRole = model.roles.byCanonical.get(ADMIN_ROLE_KEY)!;
    if (allowedFor(principalKeysOfToken(model, ADMIN_ROLE_KEY))) addPrincipal(adminRole.displayName, 'role');
  }
  // The derived everyone verdict: a public plugin principal granted here
  // means anyone signed in holds the verb, and a list that counts holders (an
  // approval gate, a "restricted to" banner) must say so — as `everyone`, the
  // same row a literal grant produces.
  if (everyone === 'grant' && allowedFor(NO_KEYS)) addPrincipal(EVERYONE_CANONICAL, 'role');

  // Mirror the admin overrides applied in `hasPermissionResolved`: write on
  // `roles.yaml` and on any `access.md` is granted to Admin even if the
  // file content doesn't list it. Without surfacing that here, the
  // "restricted to …" banner under-reports who can actually fix a bad
  // access.md (it'd say "restricted to no one" when Admin is the answer).
  if (
    verb === 'write' &&
    (relativePath === 'roles.yaml' || isAccessMdPath(relativePath))
  ) {
    // Look the Admin ROLE up via its explicit alias, the key that is always
    // the role's. The override is the ROLE's capability, so the row's kind is
    // 'role' regardless.
    const adminRole = model.roles.byCanonical.get(ADMIN_ROLE_KEY);
    addPrincipal(adminRole ? adminRole.displayName : ADMIN_CANONICAL, 'role');
  }

  const principals: ResolvedPrincipal[] = [...byIdentity.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0,
  );
  // Legacy name-only list, kind erased — kept for the many consumers that
  // only ever render names (banners, contact lines, PR-routing messages).
  // De-duplicated: a name granted as both group and role appears once here.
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

type Holders = ReturnType<typeof eligibleHoldersResolved>;

/**
 * One file's holders of `verb` under every copy of its own entries, against
 * the same rules (`ownCopiesOf`); `lists[i]` is the list `copies[i]` gives.
 * Each candidate is put to every copy's resolver, as `holderChangesFor` puts
 * its candidates to a move's two sides: the candidates here are the rows any
 * copy's list names, and each is kept that every copy's resolver allows. A
 * person is put to `hasPermissionResolved` under each copy. A principal is
 * allowed under a copy whose own list names it (so a row the list adds of
 * its own, as Admin's on an `access.md`, stays) or whose
 * `hasPermissionForKeys` allows its keys. Intersecting the lists instead
 * would drop a holder the copies write differently: a role or group in one,
 * a member of it by name in the other. One copy's list is returned as it is.
 */
function holdersUnderEveryCopy<H extends Holders>(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  copies: readonly (OwnEntries | null)[],
  lists: readonly H[],
): H {
  if (lists.length === 1) return lists[0]!;
  const identity = (p: ResolvedPrincipal) => `${p.kind}\0${p.name.toLowerCase()}`;
  const candidates = new Map<string, ResolvedPrincipal>();
  for (const p of lists.flatMap((list) => list.principals)) {
    if (!candidates.has(identity(p))) candidates.set(identity(p), p);
  }
  const principals = [...candidates.values()]
    .filter((p) =>
      copies.every(
        (own, i) =>
          lists[i]!.principals.some((q) => identity(q) === identity(p)) ||
          hasPermissionForKeys(model, verb, keysOfHolder(model, p), relativePath, own),
      ),
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  const users = [...new Set(lists.flatMap((list) => list.users.map((u) => u.email)))]
    .filter((email) => copies.every((own) => hasPermissionResolved(model, verb, email, relativePath, own)))
    .sort((a, b) => a.localeCompare(b))
    .map((email) => ({ name: '', email }));
  return { ...lists[0]!, principals, roles: [...new Set(principals.map((p) => p.name))], users };
}

/**
 * Who may read `relativePath` as `eligibleReaders` reports it. `restricted` is
 * the verdict — whether `read: everyone` applies cleanly — and the lists are
 * the GRANTS that exist regardless: on a public node they name what makes it
 * public (`everyone`, and a public plugin principal whose grant is the one to
 * remove), so the share dialog can show that grant as a row. Consumers that
 * only want to know whether the node is public read the flag; the lists may be
 * empty for a default-denied path with no grants.
 */
function readersResolved(model: AccessModel, relativePath: string, own: OwnEntries | null) {
  const { principals, roles, users } = eligibleHoldersResolved(model, 'read', relativePath, own);
  // WHY it is public, when it is: the public plugin principals granted read
  // here — the one thing the dialog cannot tell from the lists alone (a
  // plugin principal in them may or may not be public), so the resolver,
  // which knows, says it. A literal `everyone` line shows up as a source
  // of the `everyone` row instead; together the two answer "what remains
  // public after this grant is removed".
  const collapsed = resolveAtPath(model, 'read', relativePath, own);
  const publicVia = [...collapsed.byRole]
    .filter(([key, state]) => state === 'grant' && model.roles.publicKeys?.has(key))
    .map(([key]) => key)
    .sort();
  return { restricted: !canEveryoneReadResolved(model, relativePath, own), principals, roles, users, publicVia };
}

/**
 * `eligibleHolderEmailsResolved` under every copy of one file's own entries,
 * by the rule of `holdersUnderEveryCopy`: every email any copy's map holds,
 * kept where every copy allows it. A map holds only people the rules name,
 * its own copy among them, so an email one copy alone names inline is in no
 * other copy's map, even where that copy allows it. One copy's map is
 * returned as it is.
 */
function holderEmailsUnderEveryCopy(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  copies: readonly (OwnEntries | null)[],
  maps: readonly Map<string, { name: string; email: string }>[],
): Map<string, { name: string; email: string }> {
  if (maps.length === 1) return maps[0]!;
  const emails = new Set(maps.flatMap((map) => [...map.keys()]));
  return new Map(
    [...emails]
      .filter((email) => copies.every((own) => hasPermissionResolved(model, verb, email, relativePath, own)))
      .map((email) => [email, { name: '', email }]),
  );
}

/** One side of a move: the access model, the path, and the rules the file carries there. */
type MoveSide = { model: AccessModel; path: string; own: OwnEntries | null };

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
function holderChangesFor(verb: 'read' | 'write', here: MoveSide, there: MoveSide): HolderChanges {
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
 * Every individual the model names: `roles.yaml` members, emails named inline
 * at this path's scope, and the deployment owner (bound by every rule that
 * names Admin even when `roles.yaml` does not list them).
 */
function namedCandidateEmails(model: AccessModel, byEmail: CollapsedScope['byEmail']): Set<string> {
  const candidates = new Set<string>(model.deploymentOwners);
  for (const email of model.roles.byEmail.keys()) candidates.add(email);
  for (const email of byEmail.keys()) candidates.add(email);
  return candidates;
}

/**
 * Expand the eligible-writer set to the underlying emails.
 *
 * Algorithm: for every email in roles.yaml, ask `canWriteResolved` whether
 * that email can write this path. That walks both the role-level and
 * email-level state with the correct precedence (user-level entries trump
 * role-level), so we don't have to reimplement the resolution logic — we
 * just enumerate candidates and let the resolver answer each one.
 *
 * Direct user grants (emails named inline with no `roles.yaml` entry) are
 * picked up from `byEmail` separately.
 */
function eligibleHolderEmailsResolved(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): Map<string, { name: string; email: string }> {
  const { byEmail } = resolveAtPath(model, verb, relativePath, fileOwn);
  const out = new Map<string, { name: string; email: string }>();

  // Candidate emails: all emails in roles.yaml, plus everyone named directly
  // in an access.md entry at this path's scope (whether granted or denied —
  // `hasPermissionResolved` filters denials out below). The built-in
  // `everyone` role can grant arbitrary signed-in users, but this finite
  // expansion can only return emails the access tree explicitly names. The
  // deployment owner is a candidate too: the Admin write floor admits them
  // whether or not `roles.yaml` lists them.
  const candidates = namedCandidateEmails(model, byEmail);

  for (const email of candidates) {
    if (hasPermissionResolved(model, verb, email, relativePath, fileOwn)) {
      out.set(email, { name: '', email });
    }
  }
  return out;
}

/**
 * The set of explicitly-named individuals (roles.yaml members + emails named
 * inline at this path's scope) who do NOT hold `verb` here. This is the
 * general exclusion set used by the merge gate to subtract from a blanket
 * `everyone` grant: it catches denials at *any* tier — a `deny email`, a
 * `deny role` covering one of the user's roles, or a `deny everyone` carve-out
 * — not just direct user denials, because each candidate is run through full
 * scope resolution. (The complement of `eligibleHolderEmailsResolved` over the
 * same candidate set.)
 */
function ineligibleNamedEmailsResolved(
  model: AccessModel,
  verb: Verb,
  relativePath: string,
  fileOwn?: OwnEntries | null,
): Set<string> {
  const { byEmail } = resolveAtPath(model, verb, relativePath, fileOwn);
  const candidates = namedCandidateEmails(model, byEmail);

  const out = new Set<string>();
  for (const email of candidates) {
    if (!hasPermissionResolved(model, verb, email, relativePath, fileOwn)) out.add(email);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * An access model read at a git ref. `resolvedRef` is the COMMIT the model
 * was built from (not the ref name that led there), so the per-file
 * own-entries reads that follow a gate resolve against exactly that tree.
 */
/**
 * A model built at a commit, with the commit it was built at and, when the
 * tree is not too large to hold, every path the commit carries: what the
 * own-entries reads need to tell a path that is absent at the commit (a
 * fact, remembered) from a blob the batch could not read (never remembered).
 */
type AtRefModel = {
  model: AccessModel;
  resolvedRef: string;
  tree: CommitPaths | null;
  /** What the model was derived from, as content (see `modelsBySources`). */
  sourcesKey: string;
};
/**
 * One build's outcome: a model, no roles.yaml at the commit, or one that
 * doesn't parse. A git read failure is none of these: it throws
 * AccessUnreadableError out of the build instead.
 */
type AtRefBuild = AtRefModel | 'no-roles' | 'malformed';

/** How many files a batch reads for their own entries at once. */
const OWN_READS_AT_ONCE = 16;

/** A rule file's text, or why one that is there could not be read (a groups source or a manifest: either degrades). */
type RuleText = string | { readonly unreadable: string };

/**
 * One branch's rules as they stand: the rule files' texts by repo-relative
 * path (`roles.yaml`, the groups sources, every `access.md`, every plugin
 * manifest) and the model derived from them. Never changed once made: an
 * update makes a new one, so a request that took it answers wholly from it.
 */
interface BranchRules {
  readonly texts: ReadonlyMap<string, RuleText>;
  readonly model: AccessModel;
}

/** A change reported to a branch's model (`filesChanged`, `headMoved`, `invalidate`). */
type BranchChange =
  | { readonly kind: 'paths'; readonly paths: readonly string[] }
  | { readonly kind: 'head'; readonly from: string; readonly to: string }
  | { readonly kind: 'unknown' };

/** A change as one server-worker passes it to the others. */
interface BranchReport {
  readonly workspaceId: string;
  readonly change: BranchChange;
}

/** Told to the others in place of a {@link BranchReport}: drop every branch's model. */
interface EveryBranch {
  readonly everyBranch: true;
}

/** A branch's model and the changes reported to it that no question has applied yet. */
interface BranchHolder {
  /** The latest state, or the build or update that makes it. */
  state: Promise<BranchRules>;
  /** Reported and not applied yet: the next question applies them, in order. */
  readonly pending: BranchChange[];
  /** For a branch read with no checkout: the commit (with its saves) the state was last brought to. */
  snapshot: string | null;
  /** Whether that snapshot held a save that changed access rules. */
  accessSaved: boolean;
  /** For a branch of another repository: the home sources its state was derived with. */
  homeStamp: string | null;
}

/**
 * The first repository's `roles.yaml` and groups files as its default branch
 * holds them, by name, and a stamp that changes when any of them does.
 */
interface HomeSources {
  readonly texts: ReadonlyMap<string, RuleText>;
  readonly stamp: string;
}

/** `texts` with its roles and groups sources replaced by `home`'s. */
function withHomeSources(texts: ReadonlyMap<string, RuleText>, home: HomeSources): Map<string, RuleText> {
  const out = new Map(texts);
  for (const name of FIXED_NAME_SOURCES) out.delete(name);
  for (const [name, text] of home.texts) out.set(name, text);
  return out;
}

/**
 * The one key a branch's model and memo are held under. A workspace id
 * reaches the service in two spellings, a route's `:id` decoded by Express
 * (`alice/x`) and `workspaceIdForBranch` (`alice%2Fx`); keyed apart they
 * would be two models of one branch, and a write reported under one
 * spelling would not reach a question asked under the other.
 */
const branchKey = canonicalWorkspaceId;

/**
 * The branch whose present state `ref` may name, asked of `workspaceId`:
 * its own `HEAD` (`head`), or the branch of a plain `origin/<branch>`
 * (`remote`, which names it only when the ref resolves: `rulesAtRef`).
 * Null for any other ref (a commit, a relative or peeled ref), which is
 * answered at its commit.
 */
function presentBranchOf(workspaceId: string, ref: string): { kind: 'head' | 'remote'; workspaceId: string } | null {
  if (ref === 'HEAD' || ref === '@') return { kind: 'head', workspaceId };
  const remote = /^(?:refs\/remotes\/)?origin\/(.+)$/.exec(ref);
  const branch = remote?.[1];
  if (!branch || branch === 'HEAD' || /[~^:@{}\\\s]|\.\.|\/\/|^\/|\/$/.test(branch)) return null;
  return { kind: 'remote', workspaceId: workspaceIdForBranch(branch) };
}

/** The commit a store snapshot (`<commit>` or `<commit>+<saves>`) stands on. */
function commitOfSnapshot(snapshot: string): string {
  const cut = snapshot.indexOf('+');
  return cut === -1 ? snapshot : snapshot.slice(0, cut);
}

/**
 * The active groups source from the rule files' texts (see `loadActiveGroups`):
 * `synced-groups.yaml` there (even unreadable) means IdP mode and
 * `groups.yaml` is not read; a source that is there but could not be read
 * or does not parse is broken, and groups contribute nothing.
 */
function groupsFromTexts(texts: ReadonlyMap<string, RuleText>): {
  groups: GroupsIndex;
  sourceFile: string;
  warnings: string[];
  health: GroupsHealth;
} {
  const synced = texts.get(SYNCED_GROUPS_YAML);
  const sourceFile = synced !== undefined ? SYNCED_GROUPS_YAML : GROUPS_YAML;
  const text = synced !== undefined ? synced : texts.get(GROUPS_YAML);
  const broken = (reason: string) => ({
    groups: new Map() as GroupsIndex,
    sourceFile,
    warnings: [],
    health: { ok: false as const, file: sourceFile, reason },
  });
  if (text === undefined) return { groups: new Map(), sourceFile, warnings: [], health: { ok: true } };
  if (typeof text !== 'string') return broken(text.unreadable);
  const parsed = parseGroupsFile(text, sourceFile);
  if (!parsed.ok) return broken(parsed.errors.join('; '));
  return { groups: parsed.groups, sourceFile, warnings: parsed.warnings, health: { ok: true } };
}

export class AccessControlService implements IAccessControl {
  /**
   * At-ref models keyed by workspace + the COMMIT the ref resolved to. The
   * tree at a commit is immutable, so an entry can never go stale: a push
   * that moves `origin/<base>` resolves to a new commit and simply misses.
   * No TTL, and `invalidate()` leaves it alone, for the same reason.
   *
   * This is what makes the change-request gates affordable. One detail read
   * plus one approval click runs six at-ref gates, and before this cache
   * every one of them rebuilt the model from git. A build is at most two git
   * calls (`buildModelAtCommit`: one `ls-tree`, one `cat-file --batch` for
   * every file the model reads; only the `ls-tree` when a model for the same
   * files is already held), and each call forks the server process, which
   * costs tens of milliseconds on a server holding a large heap.
   *
   * Bounded FIFO. The bound is sized for a listing that resolves access at
   * every open change request's two refs: one commit per open request plus
   * the targets, and a knowledge base with a hundred open requests was
   * evicting in a cycle under the old bound of 64, rebuilding every model on
   * every listing — thousands of forks, minutes of the main thread, and
   * every other request waiting behind them. A commit's tree never changes,
   * so a model is good for as long as it is held; the bound only caps memory.
   *
   * A commit with no roles.yaml is remembered too (`atRefNoRoles`): the batch
   * read answers "missing" for it from git itself, which is as final as the
   * commit. What is never cached is a build that saw a git read FAIL: it
   * throws AccessUnreadableError and the gate fails closed for that call, and
   * pinning that to a commit would turn one hiccup into a wrong verdict until
   * the branch moved. Concurrent misses on the same commit share one build
   * via `atRefInFlight`.
   */
  private readonly atRefCache = new Map<string, AtRefModel>();
  /**
   * The models the cached commits hold, by what each was derived from: the
   * files a build reads (roles.yaml, the groups sources, every access.md and
   * plugin manifest), as path and object id. Most commits change none of
   * them, so the commits a branch moves through hold ONE model between them,
   * and a commit whose key is already here is not read or parsed again: its
   * listing is all a build costs. `holders` counts the cached commits using
   * a model; it is dropped with the last of them.
   */
  private readonly modelsBySources = new Map<string, { model: AccessModel; holders: number }>();
  private readonly atRefNoRoles = new Set<string>();
  private readonly atRefInFlight = new Map<string, Promise<AtRefBuild>>();
  private static readonly AT_REF_CACHE_MAX = 512;

  /**
   * A path's own access entries AT A COMMIT, keyed by commit + path. A blob
   * at a commit never changes, so neither does what it declares for itself:
   * no TTL, no invalidation, and no workspace in the key (every clone holds
   * the same objects). This is the read every at-ref gate makes after the
   * model: one `cat-file --batch` per call for the paths asked, which a
   * change-request listing made once per ref per listing for the same paths
   * at the same commits. Bounded FIFO; the bound only caps memory.
   */
  private readonly ownEntriesAtCommit = new Map<string, OwnEntries | null>();
  private static readonly OWN_ENTRIES_AT_COMMIT_MAX = 16_384;
  /** Paths a cached model keeps of its commit's tree, at most; a larger tree is not kept. */
  private static readonly TREE_INDEX_MAX_PATHS = 20_000;
  /** Paths held across every cached model's tree, at most; past it the oldest models let their tree go. */
  private static readonly TREE_INDEX_BUDGET = 500_000;
  private readonly treeIndexMaxPaths: number;
  private readonly treeIndexBudget: number;
  /** The service's clock, for the model cache's TTL. */
  private readonly now: () => number;

  /**
   * Canonicalised deployment-owner emails (see `AccessModel.deploymentOwners`).
   * Held on the service rather than read per-model because it comes from the
   * environment, not from the knowledge base.
   */
  private readonly deploymentOwners: ReadonlySet<string>;

  /**
   * Three collaborators below have defaults this constructor builds itself
   * (`gitRunner`, `treeIndexer`, `ownEntriesMemo`): an exception
   * to constructor injection, kept because many suites construct this service
   * without them. The composition root passes every one, so in this
   * repository only those suites run the defaults.
   */
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly kbDirName: string,
    private readonly disk: ITreeWalker,
    /**
     * Emails that count as Admin for the two hardcoded `write` rescues,
     * whatever `roles.yaml` says — in practice `ADMIN_EMAIL`. Optional so the
     * many test fixtures that construct this service directly keep their
     * current behaviour (no owner, roles.yaml is the only authority).
     */
    deploymentOwners: readonly string[] = [],
    /**
     * How git is run — see `shared/git.contract.ts`. The composition root
     * passes the one runner; the default is the same runner on its default
     * deadline, kept for the same reason as `deploymentOwners` above: a great
     * many fixtures construct this service directly.
     */
    private readonly gitRunner: IGitRunner = new NodeGitRunner(),
    /**
     * The knowledge base's layout — which folder is the plugins root, what the
     * platform files are called. Read per use, never captured: the roots are
     * renameable from the setup screen. Defaulted for the same reason as
     * `deploymentOwners`: the fixtures that construct this service directly
     * run on the default layout.
     */
    private readonly kb: Pick<KbContext, 'layout'> & Partial<Pick<KbContext, 'defaultBranch'>> = {
      layout: DEFAULT_KB_LAYOUT,
    },
    /**
     * How much of the commits' trees the at-ref models may hold (see
     * `TREE_INDEX_MAX_PATHS`, `TREE_INDEX_BUDGET`). The defaults are the
     * deployment's; a suite lowers them to reach the bounds with a small
     * repository. `now` is the clock the model cache's TTL reads, `Date.now`
     * unless a suite moves time itself.
     */
    limits: {
      treeIndexMaxPaths?: number;
      treeIndexBudget?: number;
      now?: () => number;
    } = {},
    /**
     * Builds the cached at-ref models' trees and counts what they hold
     * together, through its contract (`ITreeIndexer`). The composition root
     * passes the one `TreeIndexer`; defaulted for the same reason as
     * `gitRunner`.
     */
    private readonly treeIndexer: ITreeIndexer = new TreeIndexer(),
    /**
     * Per-workspace memo of what files declare for themselves (keyed by
     * repo-relative path), for the BATCH checks: the explorer tree resolves
     * every KB file on each load, which would otherwise cost one
     * `fs.readFile` per node per tree build. A reported path is forgotten
     * when it is reported (`filesChanged`, a moved head's paths) and the
     * whole workspace by `invalidate()`, so those are the PRIMARY freshness
     * mechanism; its age limit is only a backstop. Single-file gates
     * (`canRead` / `canWrite`, through `rulesOf` and `ownCopiesOf`) keep
     * out of it: a file's own entries are read disk-fresh, on purpose for the
     * write gate.
     *
     * The memo keeps entries only for paths in the access-frontmatter
     * extension set; a batch reads any other path as before, without keeping
     * it. Held through its contract (`IOwnEntriesMemo`); bounded in age,
     * workspaces and entries: see `OwnEntriesMemo`. The composition root
     * passes the one `OwnEntriesMemo`, on the deployment's limits and
     * the service's clock; the default reads `limits.now`, for the same
     * reason as `gitRunner`.
     */
    private readonly ownEntriesMemo: IOwnEntriesMemo = new OwnEntriesMemo(limits.now),
    /**
     * The deployment's signal (`contracts/state`). Every server-worker keeps
     * its own model of each branch, and a change reported to one of them
     * ({@link filesChanged}, {@link headMoved}, {@link invalidate}) is passed
     * to the others, which apply it to theirs. Absent (a fixture, a single
     * worker), a report stays in this object.
     */
    signal?: ISignal,
    /**
     * Which addresses are bots' (`modules/bots`), read on every decision.
     * Defaulted for the same reason as `deploymentOwners`: the fixtures that
     * construct this service directly run without bots. Without it every bot
     * reads as a person, so the composition root must pass the real book;
     * `core/__tests__/bot-check-wired.test.ts` checks that it does.
     */
    private readonly bots: IBotAddresses = NO_BOTS,
  ) {
    this.deploymentOwners = new Set(
      deploymentOwners.filter(Boolean).map((e) => canonicalEmail(e)),
    );
    this.treeIndexMaxPaths = limits.treeIndexMaxPaths ?? AccessControlService.TREE_INDEX_MAX_PATHS;
    this.treeIndexBudget = limits.treeIndexBudget ?? AccessControlService.TREE_INDEX_BUDGET;
    this.now = limits.now ?? Date.now;
    // No model this worker holds can be trusted: each is built again when
    // next asked.
    const dropEvery = (): void => {
      this.branches.clear();
      this.ownEntriesMemo.clear();
    };
    this.branchChanged = new InvalidationRelay<BranchReport | EveryBranch>(
      signal,
      { name: 'access-branch-changed' },
      // A model dropped on another worker is dropped here by the same call a
      // listener on this worker uses.
      (report) => {
        if ('everyBranch' in report) dropEvery();
        else if (report.change.kind === 'unknown') this.invalidateLocal(report.workspaceId);
        else this.receive(report);
      },
      // Reports from the other workers may have been missed.
      dropEvery,
    );
    this.invalidateAll = () => {
      dropEvery();
      this.branchChanged.announce({ everyBranch: true });
    };
  }

  /** Passes every change reported to this server-worker to the others. */
  private readonly branchChanged: InvalidationRelay<BranchReport | EveryBranch>;

  /**
   * Drop every branch's model, on every server-worker: checkouts changed and
   * nobody can name which (the startup phase ran over a server that answers).
   */
  readonly invalidateAll: () => void;

  /**
   * One model for each branch asked about, by workspace, in the order they
   * were last asked (the least recently asked is dropped first past
   * `MAX_BRANCHES`). A model is built in full once, at the first question,
   * and from then on follows the changes reported to it: it holds what it
   * was derived from (the rule files' texts), never anything per commit, so
   * its size follows the rule files and not the commits the branch receives.
   */
  // eslint-disable-next-line bevel/no-worker-local-state -- each worker's own copy of each branch's rules, kept for speed; every change reaches every worker through `branchChanged`, and a missed one drops them all.
  private readonly branches = new Map<string, BranchHolder>();
  /** At most this many branch models are held; each is a few hundred rule files at most. */
  private static readonly MAX_BRANCHES = 256;

  /**
   * Drop a branch's model: its files changed and nobody can name which. The
   * next question builds it in full. Every server-worker is told.
   */
  invalidate(workspaceId: string): void {
    this.invalidateLocal(workspaceId);
    this.branchChanged.announce({ workspaceId, change: { kind: 'unknown' } });
  }

  /**
   * {@link invalidate} for THIS server-worker's model only, for a listener
   * that already runs on every worker.
   */
  invalidateLocal(workspaceId: string): void {
    this.receive({ workspaceId, change: { kind: 'unknown' } });
  }

  filesChanged(workspaceId: string, repoRelativePaths: readonly string[]): void {
    if (repoRelativePaths.length === 0) return;
    const report: BranchReport = { workspaceId, change: { kind: 'paths', paths: [...repoRelativePaths] } };
    this.receive(report);
    this.branchChanged.announce(report);
  }

  /**
   * {@link filesChanged} for THIS server-worker's model only, for a listener
   * that already runs on every worker (a commit announcement, a file event).
   */
  filesChangedLocal(workspaceId: string, repoRelativePaths: readonly string[]): void {
    if (repoRelativePaths.length > 0) this.receive({ workspaceId, change: { kind: 'paths', paths: [...repoRelativePaths] } });
  }

  headMoved(workspaceId: string, from: string | null, to: string): void {
    if (from === to) return;
    const report: BranchReport = {
      workspaceId,
      change: from === null ? { kind: 'unknown' } : { kind: 'head', from, to },
    };
    this.receive(report);
    this.branchChanged.announce(report);
  }

  /**
   * Take a report in. Synchronous on purpose: from the moment it returns,
   * the next question about the branch applies it before it answers, so a
   * write that reported its bytes answers after its change is in force. The
   * own-entries memo forgets the named paths at once, so a batch that read
   * them before stores nothing it read.
   */
  private receive(report: BranchReport): void {
    const { change } = report;
    const workspaceId = branchKey(report.workspaceId);
    if (change.kind === 'unknown') {
      this.branches.delete(workspaceId);
      this.ownEntriesMemo.drop(workspaceId);
      return;
    }
    if (change.kind === 'paths') this.ownEntriesMemo.forget(workspaceId, change.paths);
    this.branches.get(workspaceId)?.pending.push(change);
  }

  /**
   * The branch's rules as they stand now, with every reported change
   * applied. A request takes them once and answers wholly from what it took:
   * an update that lands meanwhile makes a new state and leaves this one as
   * it was. A build or an update that fails drops the holder, so the next
   * question builds in full; a partial model is never kept.
   */
  private async rulesNow(asked: string, place: AccessPlace): Promise<BranchRules> {
    return this.rulesWith(asked, place, await this.homeSources(asked));
  }

  /**
   * Who holds which role and who is in which group is one answer for the
   * whole deployment: `roles.yaml` and the groups files of the first
   * repository's default branch. A branch of any other repository takes
   * those texts from there and only its `access.md` files and plugin
   * manifests from its own files. Null for a branch of the first repository,
   * which reads its own. Throws when the first repository's rules cannot be
   * read: the other repository is then refused, not opened.
   */
  private async homeSources(asked: string): Promise<HomeSources | null> {
    if (repositoryKeyOfWorkspaceId(branchKey(asked)) === PRIMARY_REPOSITORY_KEY) return null;
    // Fixtures that build this service with a layout alone run on `main`.
    const home = workspaceIdForBranch(this.kb.defaultBranch ?? 'main');
    const rules = await this.rulesWith(home, await this.place(home), null);
    let sources = this.homeSourcesOf.get(rules);
    if (!sources) {
      const texts = new Map<string, RuleText>();
      const stamp = createHash('sha256');
      for (const name of FIXED_NAME_SOURCES) {
        const text = rules.texts.get(name);
        if (text === undefined) continue;
        texts.set(name, text);
        stamp.update(`${name}\0${typeof text === 'string' ? text : '\0unreadable'}\0`);
      }
      sources = { texts, stamp: stamp.digest('hex') };
      this.homeSourcesOf.set(rules, sources);
    }
    return sources;
  }

  /** The home sources each state of the first repository's rules gives, made once per state. */
  // eslint-disable-next-line bevel/no-worker-local-state -- derived from this worker's own copy of the rules (`branches`), and dropped with it
  private readonly homeSourcesOf = new WeakMap<BranchRules, HomeSources>();

  private rulesWith(asked: string, place: AccessPlace, home: HomeSources | null): Promise<BranchRules> {
    const workspaceId = branchKey(asked);
    let holder = this.branches.get(workspaceId);
    if (holder) {
      // Most recently asked last: the first entry is the one to drop.
      this.branches.delete(workspaceId);
      this.branches.set(workspaceId, holder);
    } else {
      holder = {
        state: this.buildRules(place, home),
        pending: [],
        snapshot: place.snapshot,
        accessSaved: place.fromFiles,
        homeStamp: home?.stamp ?? null,
      };
      this.branches.set(workspaceId, holder);
      while (this.branches.size > AccessControlService.MAX_BRANCHES) {
        const oldest = this.branches.keys().next().value;
        if (oldest === undefined) break;
        this.branches.delete(oldest);
      }
      this.dropOnFailure(workspaceId, holder);
    }
    // A branch read with no checkout stands on a commit, with its saves, that
    // the workspace service names with each read. When the commit moved, the
    // paths between the two are applied like any other move of the head. When
    // saves that change access rules came or went (the store says which
    // snapshots hold one, not which files), the model is built again. So it
    // is when the branch gained or lost its checkout since the last question
    // (`to` or `from` null): what happened to it in between was reported to
    // nobody.
    if (place.snapshot !== holder.snapshot) {
      const from = holder.snapshot === null ? null : commitOfSnapshot(holder.snapshot);
      const to = place.commit;
      const accessSaves = holder.accessSaved || place.fromFiles;
      holder.snapshot = place.snapshot;
      holder.accessSaved = place.fromFiles;
      if (to === null || from === null || accessSaves) holder.pending.push({ kind: 'unknown' });
      else if (from !== to) holder.pending.push({ kind: 'head', from, to });
    }
    if (holder.pending.length > 0) {
      const changes = holder.pending.splice(0);
      holder.state = holder.state.then((rules) => this.applyChanges(workspaceId, rules, place, changes, home));
      this.dropOnFailure(workspaceId, holder);
    }
    // The first repository's roles or groups changed since this branch's
    // model was made: the same rule files, derived again with the new texts.
    if (home !== null && holder.homeStamp !== home.stamp) {
      holder.homeStamp = home.stamp;
      holder.state = holder.state.then((rules) => {
        const texts = withHomeSources(rules.texts, home);
        return { texts, model: this.deriveModel(texts) };
      });
      this.dropOnFailure(workspaceId, holder);
    }
    return holder.state;
  }

  /** When `holder`'s current state fails, drop it, unless something newer has replaced it. */
  private dropOnFailure(workspaceId: string, holder: BranchHolder): void {
    const state = holder.state;
    state.catch((err: unknown) => {
      if (this.branches.get(workspaceId) !== holder || holder.state !== state) return;
      this.branches.delete(workspaceId);
      log.warn(`the access model of ${workspaceId} could not be brought up to date; it is built again at the next question`, {
        err: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * Apply `changes` to `rules`: the rule files among the changed paths are
   * read again, alone, and only when one of them changed is the model
   * derived again, from the texts already held. Any other path costs
   * nothing here (the memo forgot it when it was reported). A head move asks
   * git for the paths between the two commits first; one git cannot answer
   * (an unknown commit) builds the branch in full.
   */
  private async applyChanges(
    workspaceId: string,
    rules: BranchRules,
    place: AccessPlace,
    changes: readonly BranchChange[],
    home: HomeSources | null,
  ): Promise<BranchRules> {
    const paths = new Set<string>();
    for (const change of changes) {
      if (change.kind === 'unknown') return this.buildRules(place, home);
      if (change.kind === 'paths') {
        for (const p of change.paths) paths.add(p);
        continue;
      }
      const moved = await this.pathsBetween(place.gitDir, change.from, change.to);
      if (moved === null) return this.buildRules(place, home);
      this.ownEntriesMemo.forget(workspaceId, moved);
      for (const p of moved) paths.add(p);
    }
    const texts = new Map(rules.texts);
    let changed = false;
    for (const reported of paths) {
      const p = reported.replace(/^\/+|\/+$/g, '');
      // A reported folder (deleted, moved away) takes the rule files held below it along.
      for (const held of rules.texts.keys()) {
        if (held.startsWith(`${p}/`) && (await this.readRuleInto(texts, place, held))) changed = true;
      }
      const source = this.ruleSourceOf(p);
      // A roles or groups file in another repository is not a rule file there.
      if (source === null || (home !== null && source === 'fixed-name')) continue;
      if (await this.readRuleInto(texts, place, p)) changed = true;
    }
    if (!changed) return rules;
    return { texts, model: this.deriveModel(texts) };
  }

  /**
   * Read the rule file at `relativePath` into `texts` as it is now, or take
   * it out when nothing (or nothing a fresh build would read: a link, a
   * folder) is there. Whether that changed what `texts` held.
   */
  private async readRuleInto(texts: Map<string, RuleText>, place: AccessPlace, relativePath: string): Promise<boolean> {
    const before = texts.get(relativePath);
    const now = await this.readRuleSource(place, relativePath);
    if (now === undefined) texts.delete(relativePath);
    else texts.set(relativePath, now);
    return before !== now;
  }

  /**
   * One rule file's text as a full build reads it: `undefined` when the walk
   * would not see it (absent, a link, a folder, below a skipped folder), and
   * why for a manifest that could not be read (it degrades, as in a full
   * build). Any other failure to read is thrown: the update cannot be
   * completed.
   */
  private async readRuleSource(place: AccessPlace, relativePath: string): Promise<RuleText | undefined> {
    const kind = this.ruleSourceOf(relativePath);
    if (kind === null) return undefined;
    const file = path.join(place.repoDir, relativePath);
    const stat = await place.files.lstatOrNull(file);
    if (stat === null || stat.isSymbolicLink() || stat.isDirectory()) return undefined;
    try {
      return await place.files.readText(file);
    } catch (err) {
      if (isAbsence(err)) return undefined;
      if (kind === 'manifest') return { unreadable: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  }

  /** Which rule file `relativePath` is, as a full build would read it; null for any other file. */
  private ruleSourceOf(relativePath: string): 'rules' | 'fixed-name' | 'manifest' | null {
    if (relativePath.split('/').some((segment) => segment === '' || isSkippedEntry(segment))) return null;
    return accessSourceOf(relativePath, this.kb.layout.pluginsDir);
  }

  /**
   * The repo-relative paths that differ between two commits, or null when git
   * cannot say (an unknown commit). Run outside the workspace's git turn on
   * purpose: it reads two commits by id, which no later operation changes,
   * and touches neither the index nor the working tree.
   */
  private async pathsBetween(gitDir: string, from: string, to: string): Promise<string[] | null> {
    try {
      const { stdout } = await this.gitRunner.run(gitDir, ['diff', '--name-only', '--no-renames', '-z', from, to]);
      return stdout.split('\0').filter(Boolean);
    } catch {
      return null;
    }
  }

  /**
   * What a batch check resolves against: the branch's rules as they stand
   * now (`rulesNow`, taken once), and what each of `relativePaths` declares
   * for itself, index-aligned with them, read from the branch's files: a
   * checkout's through `ownEntriesMemo`, opened after the rules were taken
   * and before any read, so a path reported changed meanwhile is not stored
   * from what was read before its change.
   */
  private async batchRules(
    workspaceId: string,
    relativePaths: readonly string[],
    /**
     * Asked of the model before anything is read for the paths: a check that
     * the model already settles (a group it does not know) answers false, and
     * `owns` is then empty.
     */
    needsPaths: (model: AccessModel) => boolean = () => true,
    /** Read the files' own entries fresh, past the memo (a single-file gate's reading: `rulesOf`). */
    fresh = false,
  ): Promise<{ model: AccessModel; owns: (OwnEntries | null)[]; place: AccessPlace }> {
    const place = await this.place(workspaceId);
    for (let attempt = 1; ; attempt++) {
      const rules = await this.rulesNow(workspaceId, place);
      const { model } = rules;
      if (!needsPaths(model)) return { model, owns: [], place };
      // A branch read with no checkout is read at its commit each time: the
      // memo is a checkout's. A second reading (below) keeps nothing either:
      // the change it follows may have dropped the memo it would write to.
      const memo = fresh || attempt > 1 || place.commit !== null ? null : this.ownEntriesMemo.open(branchKey(workspaceId));
      // A few files at a time: a batch may name thousands of paths.
      const owns = await mapPooled(relativePaths, OWN_READS_AT_ONCE, (p) => this.cachedOwnEntries(memo, place, p));
      // The files were read after the rules were taken. A change that moved
      // a restriction between a rule file and a file's own entries meanwhile
      // would be answered from the rules of before it and the file of after
      // it, which holds the restriction in neither. So the rules are asked
      // for again: when a rule file changed while the files were read, both
      // are taken again, and the answer is of one state. Rule files change
      // rarely; one that keeps changing refuses the request.
      if ((await this.rulesNow(workspaceId, place)) === rules) return { model, owns, place };
      if (attempt === AccessControlService.CONSISTENT_READ_ATTEMPTS) {
        throw new Error(`the access rules of ${workspaceId} kept changing while they were read`);
      }
    }
  }
  private static readonly CONSISTENT_READ_ATTEMPTS = 5;

  /**
   * The model and `relativePath`'s own entries for a single-file gate, read
   * as a batch reads them (`batchRules`), the entries fresh, past the memo,
   * as the write gate has always read them. `needsOwn` false (a folder
   * target, whose own rules are in the model) reads no entries, and `own`
   * is null.
   */
  private async rulesOf(
    workspaceId: string,
    relativePath: string,
    needsOwn = true,
  ): Promise<{ model: AccessModel; own: OwnEntries | null; place: AccessPlace }> {
    const { model, owns, place } = await this.batchRules(workspaceId, [relativePath], () => needsOwn, true);
    return { model, own: owns[0] ?? null, place };
  }

  /**
   * The rules and the copies of `relativePath`'s own entries a single-file
   * answer is judged under. There is one copy, the file's as it is now; the
   * list shape is what the holder lists and explanations take.
   */
  private async ownCopiesOf(
    workspaceId: string,
    relativePath: string,
  ): Promise<{ model: AccessModel; copies: [OwnEntries | null, ...(OwnEntries | null)[]] }> {
    const { model, own } = await this.rulesOf(workspaceId, relativePath);
    return { model, copies: [own] };
  }

  /** Whether a single-file gate allows what `allows` asks, under every copy `ownCopiesOf` reads. */
  private async gateAllows(
    workspaceId: string,
    relativePath: string,
    allows: (model: AccessModel, own: OwnEntries | null) => boolean,
  ): Promise<boolean> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    return copies.every((own) => allows(model, own));
  }

  private async cachedOwnEntries(
    /** Null reads fresh and keeps nothing (`batchRules`' `fresh`). */
    memo: WorkspaceOwnEntries | null,
    place: AccessPlace,
    relativePath: string,
  ): Promise<OwnEntries | null> {
    // A path outside the access-frontmatter extension set is read on every
    // batch and not kept. What it declares is still read and enforced, exactly
    // as before; only the memo leaves it out, because the file tree asks about
    // every file, screenshots and transcripts included, and the memo would
    // hold one entry for each.
    if (memo === null || !hasAccessFrontmatterExtension(relativePath)) return this.readOwnEntries(place, relativePath);
    const hit = memo.get(relativePath);
    if (hit !== undefined) return hit;
    const own = await this.readOwnEntries(place, relativePath);
    memo.set(relativePath, own);
    return own;
  }

  /**
   * Validate a candidate `roles.yaml` against the resolver's OWN parser without
   * writing it. See `IAccessControl.validateRolesYaml` — this is the gate that
   * makes a malformed-`roles.yaml` admin lockout structurally impossible: the
   * roles-admin service runs it on every candidate before committing, and
   * because it IS `parseRolesYaml`, any text that passes here is loadable by
   * `loadModel`.
   */
  validateRolesYaml(text: string): { ok: true } | { ok: false; errors: string[] } {
    const parsed = parseRolesYaml(text);
    return parsed.ok ? { ok: true } : { ok: false, errors: parsed.errors };
  }

  async canWrite(
    workspaceId: string,
    userEmail: string,
    relativePath: string,
  ): Promise<boolean> {
    const machineOwned = this.machineOwnedWriteRule(userEmail, relativePath);
    if (machineOwned !== null) return machineOwned;
    return this.gateAllows(workspaceId, relativePath, (model, own) =>
      hasPermissionResolved(model, 'write', userEmail, relativePath, own),
    );
  }

  async canRead(
    workspaceId: string,
    userEmail: string,
    relativePath: string,
  ): Promise<boolean> {
    return this.gateAllows(workspaceId, relativePath, (model, own) => canReadResolved(model, userEmail, relativePath, own));
  }

  async canReadBatch(
    workspaceId: string,
    userEmail: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean>> {
    // The model and each path's own entries, from one reading of where the
    // checkout stands (see `batchRules`).
    const { model, owns } = await this.batchRules(workspaceId, relativePaths);
    const result = new Map<string, boolean>();
    relativePaths.forEach((p, i) => {
      result.set(p, canReadResolved(model, userEmail, p, owns[i]));
    });
    return result;
  }

  async canReadAsGroupBatch(
    workspaceId: string,
    group: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean> | null> {
    // The same per-path own-entries `canReadBatch` folds in: a file's own
    // frontmatter rules are part of the walk for a group as for a person.
    // An unknown group is settled by the model alone: nothing is read for the paths.
    const found: { keys: Set<string> | null } = { keys: null };
    const { model, owns } = await this.batchRules(workspaceId, relativePaths, (m) => {
      found.keys = principalKeysOfGroup(m, group);
      return found.keys !== null;
    });
    const keys = found.keys;
    if (keys === null) return null;
    const result = new Map<string, boolean>();
    relativePaths.forEach((p, i) => {
      result.set(p, hasPermissionForKeys(model, 'read', keys, p, owns[i]));
    });
    return result;
  }

  async canReadAsEveryoneBatch(workspaceId: string, relativePaths: string[]): Promise<Map<string, boolean>> {
    const { model, owns } = await this.batchRules(workspaceId, relativePaths);
    const result = new Map<string, boolean>();
    relativePaths.forEach((p, i) => {
      // No keys at all: the walk then falls through to each scope's derived
      // `everyone` verdict — the built-in entry, or a public plugin's grant
      // or denial, whichever the scope builder settled on — which is exactly
      // what a caller holding nothing of their own resolves to.
      result.set(p, hasPermissionForKeys(model, 'read', NO_KEYS, p, owns[i]));
    });
    return result;
  }

  async groupsOfUser(workspaceId: string, userEmail: string): Promise<string[]> {
    const model = await this.loadModel(workspaceId);
    const email = canonicalEmail(userEmail);
    const names: string[] = [];
    // Each group once, through its `group/` alias (the bare key, when the
    // group owns it, is the same record).
    for (const [key, principal] of model.roles.byCanonical) {
      if (!key.startsWith(GROUP_TOKEN_PREFIX)) continue;
      if (principal.kind === 'group' && principal.emails.has(email)) names.push(principal.displayName);
    }
    return names;
  }

  async visibleGroups(workspaceId: string, userEmail: string, groups: readonly string[]): Promise<string[]> {
    if (groups.length === 0) return [];
    if (await this.holdsAdminRootWrite(workspaceId, userEmail)) return [...groups];
    const mine = new Set(await this.groupsOfUser(workspaceId, userEmail));
    return groups.filter((g) => mine.has(g));
  }

  async canWriteBatch(
    workspaceId: string,
    userEmail: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean>> {
    // Same shape as `canReadBatch`.
    const { model, owns } = await this.batchRules(workspaceId, relativePaths);
    const result = new Map<string, boolean>();
    relativePaths.forEach((p, i) => {
      const machineOwned = this.machineOwnedWriteRule(userEmail, p);
      result.set(p, machineOwned ?? hasPermissionResolved(model, 'write', userEmail, p, owns[i]));
    });
    return result;
  }

  async canDownload(
    workspaceId: string,
    userEmail: string,
    relativePath: string,
  ): Promise<boolean> {
    return this.gateAllows(workspaceId, relativePath, (model, own) =>
      hasPermissionResolved(model, 'download', userEmail, relativePath, own),
    );
  }

  async canDownloadBatch(
    workspaceId: string,
    userEmail: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean>> {
    // Same shape as `canWriteBatch`.
    const { model, owns } = await this.batchRules(workspaceId, relativePaths);
    const result = new Map<string, boolean>();
    relativePaths.forEach((p, i) => {
      result.set(p, hasPermissionResolved(model, 'download', userEmail, p, owns[i]));
    });
    return result;
  }

  async canOwnerBatch(
    workspaceId: string,
    userEmail: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean>> {
    // Same shape as `canWriteBatch`.
    const { model, owns } = await this.batchRules(workspaceId, relativePaths);
    const result = new Map<string, boolean>();
    relativePaths.forEach((p, i) => {
      result.set(p, hasPermissionResolved(model, 'owner', userEmail, p, owns[i]));
    });
    return result;
  }

  async canOwner(
    workspaceId: string,
    userEmail: string,
    relativePath: string,
  ): Promise<boolean> {
    return this.gateAllows(workspaceId, relativePath, (model, own) =>
      hasPermissionResolved(model, 'owner', userEmail, relativePath, own),
    );
  }

  async eligibleOwners(
    workspaceId: string,
    relativePath: string,
  ): Promise<{
    principals: ResolvedPrincipal[];
    roles: string[];
    users: { name: string; email: string }[];
  }> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const lists = copies.map((own) => eligibleHoldersResolved(model, 'owner', relativePath, own));
    return holdersUnderEveryCopy(model, 'owner', relativePath, copies, lists);
  }

  async eligibleWriters(
    workspaceId: string,
    relativePath: string,
  ): Promise<{
    principals: ResolvedPrincipal[];
    roles: string[];
    users: { name: string; email: string }[];
  }> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const lists = copies.map((own) => eligibleHoldersResolved(model, 'write', relativePath, own));
    return holdersUnderEveryCopy(model, 'write', relativePath, copies, lists);
  }

  async eligibleReaders(
    workspaceId: string,
    relativePath: string,
  ): Promise<{
    restricted: boolean;
    principals: ResolvedPrincipal[];
    roles: string[];
    users: { name: string; email: string }[];
    publicVia: string[];
  }> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const lists = copies.map((own) => readersResolved(model, relativePath, own));
    // Restricted where any copy is; public through what every copy says.
    return {
      ...holdersUnderEveryCopy(model, 'read', relativePath, copies, lists),
      restricted: lists.some((r) => r.restricted),
      publicVia: lists[0]!.publicVia.filter((key) => lists.every((r) => r.publicVia.includes(key))),
    };
  }

  async eligibleDownloaders(
    workspaceId: string,
    relativePath: string,
  ): Promise<{
    principals: ResolvedPrincipal[];
    roles: string[];
    users: { name: string; email: string }[];
  }> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const lists = copies.map((own) => eligibleHoldersResolved(model, 'download', relativePath, own));
    return holdersUnderEveryCopy(model, 'download', relativePath, copies, lists);
  }

  /**
   * The read and write holders of one file or folder at its current path and
   * at a path it has not moved to yet (see the interface).
   *
   * A move changes nothing about what the thing itself carries — a file's
   * frontmatter and a folder's `access.md` files travel with the bytes — and
   * everything about the folder chain above it. So the hypothetical side is
   * the ordinary resolution at the destination path, over what travels:
   *
   * - a FILE's own-entries, read from the SOURCE (nothing sits at the
   *   destination to read) and parsed as the name they LAND under, layered
   *   over the destination's ancestors — the two sides can differ, because
   *   the same frontmatter is a folder's rules in an `access.md` and the
   *   file's own anywhere else;
   * - a FOLDER's `access.md` files, keyed at the directories they land in,
   *   and a file landing as a directory's `access.md` at the directory it
   *   lands in (`withRelocatedAccessFiles`). A folder has no frontmatter of
   *   its own, so it passes none.
   *
   * One model load and one file read serve all four lookups.
   */
  async prospectiveHolders(
    workspaceId: string,
    fromPath: string,
    toPath: string,
  ): Promise<ProspectiveHolders> {
    const place = await this.place(workspaceId);
    // The thing moved is read from the branch's files (`relocationSubject`),
    // parsed under the name it lands under, against the branch's rules now.
    const { model } = await this.rulesNow(workspaceId, place);
    const { isFolder, ownHere, ownThere, landing } =
      await this.relocationSubject(place, fromPath, toPath);
    const after = withRelocatedAccessFiles(model, fromPath, toPath, {
      sourceRemains: false,
      sourceIsFolder: isFolder,
      landing,
    });
    const holdersAt = (m: AccessModel, relativePath: string, own: OwnEntries | null): PathHolders => ({
      read: eligibleHoldersResolved(m, 'read', relativePath, own),
      write: eligibleHoldersResolved(m, 'write', relativePath, own),
    });
    return {
      before: holdersAt(model, fromPath, ownHere),
      after: holdersAt(after, toPath, ownThere),
    };
  }

  /** Who loses and who gains `read` or `write` in a move (see the interface). */
  async prospectiveHolderChanges(
    workspaceId: string,
    fromPath: string,
    toPath: string,
  ): Promise<HolderChanges> {
    const place = await this.place(workspaceId);
    // The branch's rules now, and the thing moved as its files hold it (see `prospectiveHolders`).
    const { model } = await this.rulesNow(workspaceId, place);
    const { isFolder, ownHere, ownThere, landing } =
      await this.relocationSubject(place, fromPath, toPath);
    const here: MoveSide = { model, path: fromPath, own: ownHere };
    const there: MoveSide = {
      model: withRelocatedAccessFiles(model, fromPath, toPath, { sourceRemains: false, sourceIsFolder: isFolder, landing }),
      path: toPath,
      own: ownThere,
    };
    const lose: HolderChange[] = [];
    const gain: HolderChange[] = [];
    for (const verb of ['read', 'write'] as const) {
      const changes = holderChangesFor(verb, here, there);
      lose.push(...changes.lose);
      gain.push(...changes.gain);
    }
    return { lose, gain };
  }

  /**
   * The caller's own verbs at `toPath` as they will be once `fromPath` has
   * been moved or copied there (see the interface).
   *
   * Identical to asking `canRead`/`canWrite`/`canDownload`/`canOwner` at
   * `toPath` whenever nothing travels — an ordinary file with no rules of its
   * own, or a folder with no `access.md` of its own — so the cases this was
   * not written for answer exactly as they always did.
   *
   * What travels is what `prospectiveHolders` says travels, and for the same
   * reason: the preview and the dialog's holder lists must not disagree about
   * one move. A file's own-entries come from the SOURCE, where the bytes
   * carrying them still are — asking the destination, which does not exist
   * yet, always answered null and so dropped the frontmatter a rename hands
   * straight back (requirement 6: what the caller has afterwards equals what
   * the preview said) — and they are parsed as the name they LAND under,
   * because that is the parse the gates will use a moment later.
   */
  async previewAccessAfterRelocation(
    workspaceId: string,
    userEmail: string,
    fromPath: string,
    toPath: string,
    opts?: { sourceRemains?: boolean; sourceContent?: string },
  ): Promise<PathVerbs> {
    const place = await this.place(workspaceId);
    const { isFolder, ownThere: own, landing } =
      await this.relocationSubject(place, fromPath, toPath, opts?.sourceContent);
    // The branch's rules now (see `prospectiveHolders`).
    const model = withRelocatedAccessFiles(
      (await this.rulesNow(workspaceId, place)).model,
      fromPath,
      toPath,
      { sourceRemains: opts?.sourceRemains === true, sourceIsFolder: isFolder, landing },
    );
    const machineOwned = this.machineOwnedWriteRule(userEmail, toPath);
    return {
      read: canReadResolved(model, userEmail, toPath, own),
      write: machineOwned ?? hasPermissionResolved(model, 'write', userEmail, toPath, own),
      download: hasPermissionResolved(model, 'download', userEmail, toPath, own),
      owner: hasPermissionResolved(model, 'owner', userEmail, toPath, own),
    };
  }

  async eligibleWriterEmails(
    workspaceId: string,
    relativePath: string,
  ): Promise<Map<string, { name: string; email: string }>> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const maps = copies.map((own) => eligibleHolderEmailsResolved(model, 'write', relativePath, own));
    return holderEmailsUnderEveryCopy(model, 'write', relativePath, copies, maps);
  }

  async eligibleOwnerEmails(
    workspaceId: string,
    relativePath: string,
  ): Promise<Map<string, { name: string; email: string }>> {
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const maps = copies.map((own) => eligibleHolderEmailsResolved(model, 'owner', relativePath, own));
    return holderEmailsUnderEveryCopy(model, 'owner', relativePath, copies, maps);
  }

  async grantSources(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
    principal: GrantPrincipal,
    opts?: { tokenMatch?: 'exact' | 'name' },
  ): Promise<GrantSources> {
    // A file target consults its own frontmatter as the most-specific scope; a
    // folder target's most-specific scope is its own access.md (in the dir
    // chain), so it passes no fileOwn. A file's grant is reported only where
    // every copy of its own entries grants it (`ownCopiesOf`), as its gates
    // allow only what every copy allows.
    const { model, copies } = await this.copiesFor(workspaceId, kind, relativePath);
    const out: GrantSources = {};
    for (const verb of KNOWN_VERBS) {
      const [first, ...rest] = copies.map((own) =>
        resolveGrantSourcesForVerb(model, verb, kind, relativePath, principal, own, opts?.tokenMatch),
      );
      const sources = rest.reduce((kept, next) => kept.filter((s) => next.some((n) => sameSource(s, n))), first!);
      if (sources.length > 0) out[verb] = sources;
    }
    return out;
  }

  /**
   * The rules and the copies of a target's own entries an annotation is read
   * under: every copy `ownCopiesOf` reads for a file, none for a folder (its
   * own rules are its `access.md`, in the model).
   */
  private async copiesFor(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
  ): Promise<{ model: AccessModel; copies: (OwnEntries | null)[] }> {
    if (kind === 'file') return this.ownCopiesOf(workspaceId, relativePath);
    const { model } = await this.rulesOf(workspaceId, relativePath, false);
    return { model, copies: [null] };
  }

  async denialSources(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
    principal: GrantPrincipal,
    opts?: { tokenMatch?: 'exact' | 'name' },
  ): Promise<DenialSources> {
    // Same own-scope rule as `grantSources`: a file target consults its own
    // frontmatter, a folder target's own access.md is already in the dir chain.
    // A file's denial is reported where any copy of its own entries writes it,
    // as its gates refuse what any copy refuses.
    const { model, copies } = await this.copiesFor(workspaceId, kind, relativePath);
    const out: DenialSources = {};
    for (const verb of KNOWN_VERBS) {
      const sources: DenialSource[] = [];
      for (const own of copies) {
        for (const s of resolveDenialSourcesForVerb(model, verb, kind, relativePath, principal, own, opts?.tokenMatch)) {
          if (!sources.some((kept) => sameSource(kept, s))) sources.push(s);
        }
      }
      // Closest first, as each copy lists them: the target's own denial, then its folders from the nearest up.
      sources.sort((a, b) => closeness(b) - closeness(a));
      if (sources.length > 0) out[verb] = sources;
    }
    return out;
  }

  async locallyDeniedPrincipals(
    workspaceId: string,
    kind: AccessTargetKind,
    relativePath: string,
  ): Promise<{ principals: ResolvedPrincipal[]; users: { name: string; email: string }[] }> {
    // The target's OWN entries, and only those — the one scope whose rules a
    // restriction made here is written into. A folder's are its `access.md` in
    // the dir model; a file node's are its own frontmatter, in every copy
    // `ownCopiesOf` reads, as its gates refuse what any copy denies.
    const { model, copies } = await this.copiesFor(workspaceId, kind, relativePath);
    const owns: OwnEntries[] = (
      kind === 'folder' ? [model.accessFilesByDir.get(relativePath)?.entries ?? null] : copies
    ).filter((o): o is OwnEntries => o !== null);
    if (owns.length === 0) return { principals: [], users: [] };

    const byIdentity = new Map<string, ResolvedPrincipal>();
    const byEmail = new Map<string, { name: string; email: string }>();
    for (const own of owns) for (const verb of KNOWN_VERBS) {
      for (const entry of own[verb] ?? []) {
        // Grants are already reported by the eligible lists; only the denials
        // are invisible there, and only they are this method's business.
        if (!entry.deny) continue;
        if (entry.kind === 'user') {
          if (!byEmail.has(entry.email)) {
            byEmail.set(entry.email, { name: entry.displayName, email: entry.email });
          }
          continue;
        }
        // A token naming a role nobody knows is not a rule: `loadModel` drops
        // such entries from every `access.md`, and `resolveScopes` filters them
        // out of a file's own frontmatter (the one scope it does not pre-filter)
        // — so the resolver denies nothing, `denialSources` reports nothing, and
        // a row here would claim a restriction the server does not enforce. Skip
        // it on the same rule, so this list and the denial sources agree.
        if (!roleKnown(model.roles, entry.role)) continue;
        // Resolve the token's kind and display name through the SAME merged
        // index the eligible lists use, so a denied group keys as `g:` and a
        // denied role as `r:` — matching the row keys the view is built on. A
        // KNOWN token with no record is a built-in (`everyone`, `admin` before
        // roles.yaml names it), which displays as the role it is.
        const record = model.roles.byCanonical.get(entry.role);
        const name = record ? record.displayName : (entry.displayRole || entry.role);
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
    // The same reading `canRead`/`canWrite`/… make, whatever the kind: a
    // directory simply has no own entries. As at the gates, a file the commit
    // holds is asked as the checkout has it too (`ownCopiesOf`), and the first
    // copy that refuses is the one explained.
    const { model, copies } = await this.ownCopiesOf(workspaceId, relativePath);
    const decide = (verb: Verb): PermissionDecision => {
      const decisions = copies.map((own) => decidePermissionResolved(model, verb, userEmail, relativePath, own));
      return decisions.find((d) => !d.allowed) ?? decisions[0];
    };
    const out = {} as Record<Verb, AccessDecision>;
    for (const verb of KNOWN_VERBS) {
      const machineOwned = verb === 'write' ? this.machineOwnedWriteRule(userEmail, relativePath) : null;
      out[verb] =
        machineOwned !== null
          ? { allowed: machineOwned, source: null, via: 'machine-owned', principal: null }
          : explainDecision(model, decide(verb), kind, relativePath);
    }
    return out;
  }

  async kbPrincipals(workspaceId: string): Promise<{
    roles: string[];
    groups: string[];
    plugins: { name: string; folder: string }[];
    people: { name: string; email: string }[];
  }> {
    let model: AccessModel;
    try {
      model = await this.loadModel(workspaceId);
    } catch {
      return { roles: [], groups: [], plugins: [], people: [] };
    }
    // Roles = the built-in `everyone` role plus every declared role's display
    // name — ROLE principals only, never groups. Each role is enumerated via
    // its `role/<canonical>` alias key, which exists exactly once per role;
    // each group likewise via its `group/<canonical>` alias (a group that
    // owns its bare key is registered under both, as one record). `everyone`
    // is surfaced so the share UI can grant public read; the grant route
    // gates it to the `read` verb only (write/owner/download everyone stay a
    // direct-access.md edit).
    const roles = [EVERYONE_DISPLAY];
    const groups: string[] = [];
    // Plugins = the identities behind the synthesised `plugin/<name>/<verb>`
    // principals, once each (three keys share a folder). Personal shelves are
    // plugins to the resolver but not to a person picking a grantee — told
    // apart by their FOLDER (the one structural rule), never by their name.
    const plugins = new Map<string, string>();
    for (const [key, principal] of model.roles.byCanonical) {
      if (key.startsWith(ROLE_TOKEN_PREFIX)) roles.push(principal.displayName);
      else if (key.startsWith(GROUP_TOKEN_PREFIX) && principal.kind === 'group') groups.push(principal.displayName);
      else if (
        principal.kind === 'plugin' &&
        principal.pluginName &&
        principal.pluginDir &&
        !isPersonalPluginDir(principal.pluginDir, this.kb.layout)
      ) {
        plugins.set(principal.pluginName, principal.pluginDir);
      }
    }
    // People = roles.yaml member emails (name-less) ∪ access.md `Name <email>`
    // grants (named). The login-only users table is unioned in by the caller.
    const byEmail = new Map<string, string>(); // email -> display name ('' if unknown)
    for (const email of model.roles.byEmail.keys()) {
      if (!byEmail.has(email)) byEmail.set(email, '');
    }
    for (const file of model.accessFilesByDir.values()) {
      for (const verb of KNOWN_VERBS) {
        for (const entry of file.entries[verb]) {
          if (entry.kind === 'user' && entry.displayName && !byEmail.get(entry.email)) {
            byEmail.set(entry.email, entry.displayName);
          }
        }
      }
    }
    const people = [...byEmail.entries()].map(([email, name]) => ({
      name: name || email.split('@')[0],
      email,
    }));
    return {
      roles,
      groups,
      plugins: [...plugins.entries()]
        .map(([name, folder]) => ({ name, folder }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      people,
    };
  }

  async findEmailByHash(
    workspaceId: string,
    hash: string,
  ): Promise<{ email: string; displayName: string } | null> {
    let model: AccessModel;
    try {
      model = await this.loadModel(workspaceId);
    } catch {
      return null;
    }

    // Build a name index from access.md user grants — those carry an
    // explicit `Name <email>` so we can show "Felix Kissel" instead of
    // "felix.kissel". roles.yaml only has emails, no names. Scan every
    // verb's entries so a user named only under `download:` still
    // contributes their display name.
    const namesByEmail = new Map<string, string>();
    for (const file of model.accessFilesByDir.values()) {
      for (const verb of KNOWN_VERBS) {
        for (const entry of file.entries[verb]) {
          if (entry.kind === 'user' && entry.displayName && !namesByEmail.has(entry.email)) {
            namesByEmail.set(entry.email, entry.displayName);
          }
        }
      }
    }

    const candidates = new Set<string>([
      ...model.roles.byEmail.keys(),
      ...namesByEmail.keys(),
    ]);
    for (const email of candidates) {
      if (hashEmail(email) === hash) {
        const displayName = namesByEmail.get(email) ?? email.split('@')[0];
        return { email, displayName };
      }
    }
    return null;
  }

  /**
   * `synced-groups.yaml` is MACHINE-OWNED: regenerated wholesale from the
   * directory mirror and committed by the directory-sync bot. The bot is its
   * ONLY writer — role/grant resolution never applies to it. That cuts both
   * ways: the bot needs no role to write it (it isn't in roles.yaml, and on a
   * protected branch nothing else would make it eligible), and no HUMAN can
   * hand-edit it through the app (an edit would be silently overwritten by
   * the next provisioning push anyway).
   */
  private machineOwnedWriteRule(userEmail: string, relativePath: string): boolean | null {
    if (relativePath !== SYNCED_GROUPS_YAML) return null;
    return canonicalEmail(userEmail) === DIRECTORY_SYNC_BOT_EMAIL;
  }

  async canWriteAtRef(
    workspaceId: string,
    ref: string,
    userEmail: string,
    relativePath: string,
  ): Promise<boolean | null> {
    const machineOwned = this.machineOwnedWriteRule(userEmail, relativePath);
    if (machineOwned !== null) return machineOwned;
    const at = await this.rulesAtRef(workspaceId, ref, [relativePath]);
    if (!at) return null;
    return hasPermissionResolved(at.model, 'write', userEmail, relativePath, at.owns.get(relativePath) ?? null);
  }

  async canReadAtRef(
    workspaceId: string,
    ref: string,
    userEmail: string,
    relativePath: string,
  ): Promise<boolean | null> {
    const at = await this.rulesAtRef(workspaceId, ref, [relativePath]);
    if (!at) return null;
    return canReadResolved(at.model, userEmail, relativePath, at.owns.get(relativePath) ?? null);
  }

  async canWriteBatchAtRef(
    workspaceId: string,
    ref: string,
    userEmail: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean> | null> {
    // Machine-owned paths resolve without the model (see machineOwnedWriteRule)
    // — matching canWriteAtRef, including on a repo with no rules at the ref.
    const machineAnswers = new Map<string, boolean>();
    for (const p of relativePaths) {
      const machineOwned = this.machineOwnedWriteRule(userEmail, p);
      if (machineOwned !== null) machineAnswers.set(p, machineOwned);
    }
    if (machineAnswers.size === relativePaths.length) return machineAnswers;
    const at = await this.rulesAtRef(workspaceId, ref, relativePaths);
    if (!at) return null;
    const result = new Map<string, boolean>();
    for (const p of relativePaths) {
      const machineOwned = machineAnswers.get(p);
      result.set(p, machineOwned ?? hasPermissionResolved(at.model, 'write', userEmail, p, at.owns.get(p) ?? null));
    }
    return result;
  }

  async canReadBatchAtRef(
    workspaceId: string,
    ref: string,
    userEmail: string,
    relativePaths: string[],
  ): Promise<Map<string, boolean> | null> {
    // No shortcut for an empty path set: the null-semantics are the contract,
    // so an unresolvable ref must answer null however many paths were asked
    // about. Returning an empty map early would tell a caller the ref resolved.
    const at = await this.rulesAtRef(workspaceId, ref, relativePaths);
    if (!at) return null;
    const result = new Map<string, boolean>();
    for (const p of relativePaths) {
      result.set(p, canReadResolved(at.model, userEmail, p, at.owns.get(p) ?? null));
    }
    return result;
  }

  async eligibleWritersAtRef(
    workspaceId: string,
    ref: string,
    relativePath: string,
  ): Promise<{ roles: string[]; users: { name: string; email: string }[] } | null> {
    if (relativePath === SYNCED_GROUPS_YAML) {
      // Machine-owned — see machineOwnedWriteRule.
      return {
        roles: [],
        users: [{ name: DIRECTORY_SYNC_BOT_NAME, email: DIRECTORY_SYNC_BOT_EMAIL }],
      };
    }
    const at = await this.rulesAtRef(workspaceId, ref, [relativePath]);
    if (!at) return null;
    return eligibleHoldersResolved(at.model, 'write', relativePath, at.owns.get(relativePath) ?? null);
  }

  isBot(email: string): boolean {
    return this.bots.isBot(canonicalEmail(email));
  }

  async holdsAdminRootWrite(workspaceId: string, userEmail: string): Promise<boolean> {
    const model = await this.loadModel(workspaceId);
    return isAdminEmail(model, canonicalEmail(userEmail));
  }

  async holdsCapability(workspaceId: string, userEmail: string, capability: Capability): Promise<boolean> {
    const model = await this.loadModel(workspaceId);
    const email = canonicalEmail(userEmail);
    // A bot holds no app role, as it is never an admin.
    if (model.bots.isBot(email)) return false;
    // The deployment owner holds every capability, as it holds Admin.
    if (model.deploymentOwners.has(email)) return true;
    const held = model.roles.byEmail.get(email);
    if (!held) return false;
    // The explicit `role/<name>` key: a group of the same name confers nothing.
    return rolesWithCapability(capability).some((role) => held.has(`${ROLE_TOKEN_PREFIX}${role}`));
  }

  async adminEmails(workspaceId: string): Promise<string[]> {
    let model: AccessModel;
    try {
      model = await this.loadModel(workspaceId);
    } catch (err) {
      // As canRestorePlatformFile: with no model to ask, the deployment owners
      // are the only admins left. A `roles.yaml` that does not parse is that
      // by design; anything else (a clone being read, the disk) is said, so a
      // list that names fewer admins than there are is diagnosable.
      if (!(err instanceof AccessConfigError)) {
        log.warn('the access model could not be loaded; the admins list names the deployment owners only:', { err });
      }
      return [...this.deploymentOwners];
    }
    const candidates = new Set<string>(model.deploymentOwners);
    for (const email of model.roles.byEmail.keys()) candidates.add(email);
    return [...candidates].filter((email) => isAdminEmail(model, email));
  }

  async canRestorePlatformFile(
    workspaceId: string,
    userEmail: string,
    destinationRelativePath: string,
  ): Promise<boolean> {
    const target = platformRestoreDestination(destinationRelativePath, this.kb.layout);
    if (target === null) return false;
    const email = canonicalEmail(userEmail);

    let admin: boolean;
    try {
      admin = isAdminEmail(await this.loadModel(workspaceId), email);
    } catch {
      // The repository this rescue exists for is exactly the one whose
      // `roles.yaml` may be the file that went missing, and `loadModel`
      // throws when it cannot be read. With no model to ask, the deployment
      // owner is the only admin left — and they are the person who sets
      // `ADMIN_EMAIL`, so admitting them concedes nothing they did not have.
      admin = this.deploymentOwners.has(email);
    }
    if (!admin) return false;

    // A restore puts back what is MISSING, so the place it lands must be
    // empty. An `access.md` goes back only into a folder that has none —
    // into a folder that already has one it would not be a restore but a rule
    // change wearing a move's clothes, and the destination's own rules would
    // be the thing it bypassed the write gate to overwrite. The same holds at
    // the root: a move is a rename on disk, so landing `.bevelignore` on a
    // root that already has one would silently replace it, and the repository
    // was never missing that file to begin with.
    const destination =
      target.kind === 'root' ? target.name : path.join(target.dir, 'access.md');
    const place = await this.place(workspaceId);
    try {
      return (await place.files.statOrNull(path.join(place.repoDir, destination))) === null;
    } catch {
      // Anything other than genuine absence is not an answer: fail closed.
      return false;
    }
  }

  eligibleWritersForPathsAtRef(workspaceId: string, ref: string, relativePaths: string[]): Promise<EligibleHoldersAtRef> {
    return this.eligibleHoldersForPathsAtRef(workspaceId, ref, relativePaths, 'write');
  }

  eligibleOwnersForPathsAtRef(workspaceId: string, ref: string, relativePaths: string[]): Promise<EligibleHoldersAtRef> {
    return this.eligibleHoldersForPathsAtRef(workspaceId, ref, relativePaths, 'owner');
  }

  /**
   * The holders of `verb` per path at `ref`, in one model load and one
   * batched own-entries read: the one mechanism behind both the writers and
   * the owners of a request's paths, so the two cannot resolve differently.
   */
  private async eligibleHoldersForPathsAtRef(
    workspaceId: string,
    ref: string,
    relativePaths: string[],
    verb: 'write' | 'owner',
  ): Promise<EligibleHoldersAtRef> {
    const result = new Map<string, EligibleHoldersOfPath>();
    // Machine-owned paths resolve their WRITERS without the model — same
    // answer eligibleWritersAtRef gives (including at a ref with no usable
    // roles.yaml), so batched consumers (CR owner-routing, approval state)
    // agree with the single-path surface. The rule is a write rule only (see
    // machineOwnedWriteRule): their owners resolve through the model, as
    // canOwner and eligibleOwners resolve them.
    for (const p of relativePaths) {
      if (verb === 'write' && p === SYNCED_GROUPS_YAML) {
        result.set(p, {
          roles: [],
          users: [{ name: DIRECTORY_SYNC_BOT_NAME, email: DIRECTORY_SYNC_BOT_EMAIL }],
          emails: new Set([DIRECTORY_SYNC_BOT_EMAIL]),
        });
      }
    }
    // Only short-circuit when there IS a machine-owned path covering the
    // whole request: an EMPTY request must still answer null for an
    // unresolvable ref, as documented.
    if (relativePaths.length > 0 && result.size === relativePaths.length) return result;
    const at = await this.rulesAtRef(workspaceId, ref, relativePaths);
    if (!at) return null;
    for (const p of relativePaths) {
      if (result.has(p)) continue;
      const own = at.owns.get(p) ?? null;
      const display = eligibleHoldersResolved(at.model, verb, p, own);
      const emails = new Set(eligibleHolderEmailsResolved(at.model, verb, p, own).keys());
      const excludedEmails = ineligibleNamedEmailsResolved(at.model, verb, p, own);
      result.set(p, { roles: display.roles, users: display.users, emails, excludedEmails });
    }
    return result;
  }

  /**
   * What every gate at a ref resolves against: the rules and `relativePaths`'
   * own entries. A ref that names a branch as it is now is answered from that
   * branch's one model, as its reads are: `HEAD` of this workspace (the
   * write gate), and `origin/<branch>` (the approval gates of a change
   * request, asked at its target) when that ref resolves in this clone, read
   * from its ref files with no git process. So a grant or a revoke applies to
   * every gate from the moment its save has answered, and a write is judged
   * before its own bytes land, on the rules as they were. The model is the
   * branch as this platform holds it: a push made straight to the remote is
   * in it once the sync after the remote's webhook moves the branch's head
   * (`headMoved`). An `origin/<branch>` that does not resolve here, and any
   * other ref (a commit, a history or compare view), is answered at its
   * commit, as always, after a fetch. A caller that means what is PUBLISHED,
   * and not the branch as it is now, asks at that commit by its id: the push
   * gate does (`GitService.assertUnpushedCommitsMayLand`). Null where the ref has no usable rules:
   * no roles file, one that does not parse, or a ref that does not resolve.
   */
  private async rulesAtRef(
    workspaceId: string,
    ref: string,
    relativePaths: readonly string[],
  ): Promise<{ model: AccessModel; owns: ReadonlyMap<string, OwnEntries | null> } | null> {
    const present = await this.presentBranchAt(workspaceId, ref);
    if (present !== null) {
      try {
        const { model, owns } = await this.batchRules(present, relativePaths, () => true, true);
        return { model, owns: new Map(relativePaths.map((p, i) => [p, owns[i] ?? null])) };
      } catch (err) {
        if (err instanceof AccessConfigError) return null;
        throw err;
      }
    }
    const loaded = await this.loadModelAtRef(workspaceId, ref);
    if (!loaded) return null;
    const repoDir = (await this.place(workspaceId)).gitDir;
    // One `git cat-file --batch` for the whole path set: a per-path `git
    // show` spawn made CR owner-routing take minutes on large change sets.
    const owns = await this.readOwnEntriesAtRefBatch(repoDir, loaded.resolvedRef, [...relativePaths], loaded.tree);
    return { model: loaded.model, owns };
  }

  /**
   * The workspace whose one model answers `ref` (`presentBranchOf`), or
   * null when `ref` is answered at its commit. An `origin/<branch>` names
   * its branch only when it resolves in `workspaceId`'s clone, so a branch
   * that is not there still answers null, as a ref that does not resolve
   * always has.
   */
  private async presentBranchAt(workspaceId: string, ref: string): Promise<string | null> {
    const present = presentBranchOf(workspaceId, ref);
    if (present === null || present.kind === 'head') return present?.workspaceId ?? null;
    const { gitDir } = await this.place(workspaceId);
    return (await this.revParseCommit(gitDir, ref)) === null ? null : present.workspaceId;
  }

  // -------------------------------------------------------------------------
  // Model loading
  // -------------------------------------------------------------------------

  private async loadModel(workspaceId: string): Promise<AccessModel> {
    return (await this.rulesNow(workspaceId, await this.place(workspaceId))).model;
  }

  /**
   * Build a branch's rules in full: `roles.yaml` and the groups sources by
   * name, then one walk of the branch's files for every `access.md` at any
   * depth (the access tree is structure-agnostic, the root's included) and
   * every plugin manifest, keeping each one's text. The walk skips VCS
   * metadata and `node_modules`; nothing else. Done once per branch per
   * server-worker, and again only after a change nobody could name or an
   * update that failed (`rulesNow`).
   *
   * Throws as the model has always thrown: `AccessConfigError` for a missing
   * or malformed `roles.yaml`, and whatever a failed read throws.
   */
  private async buildRules(place: AccessPlace, home: HomeSources | null): Promise<BranchRules> {
    const { repoDir, files } = place;
    const pluginsDir = this.kb.layout.pluginsDir;
    const texts = new Map<string, RuleText>(home?.texts);
    if (home === null) {
      try {
        texts.set('roles.yaml', await files.readText(path.join(repoDir, 'roles.yaml')));
      } catch {
        throw new AccessConfigError([`roles.yaml not found in ${this.kbDirName}/`]);
      }
      // Groups are read forgivingly (`deriveModel`): a groups source that is
      // there but cannot be read is kept as a failure, which degrades to
      // "groups contribute nothing" exactly as a malformed one does.
      for (const name of [SYNCED_GROUPS_YAML, GROUPS_YAML]) {
        try {
          texts.set(name, await files.readText(path.join(repoDir, name)));
        } catch (err) {
          if (!isAbsence(err)) texts.set(name, { unreadable: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    await files.walkKb(repoDir, [
      {
        async onFile(dir, name) {
          const rel = dir ? `${dir}/${name}` : name;
          const source = accessSourceOf(rel, pluginsDir);
          if (source === 'manifest') {
            texts.set(rel, await files.readText(path.join(repoDir, rel)).catch((err: unknown) => ({ unreadable: String(err) })));
          }
          else if (source === 'rules') texts.set(rel, await files.readText(path.join(repoDir, rel)));
        },
      },
    ]);
    return { texts, model: this.deriveModel(texts) };
  }

  /**
   * The model the rule files' `texts` make, by repo-relative path, with no
   * read of any file: how a full build ends, and how an update to a rule
   * file derives the rules again from what is held (`applyChanges`).
   *
   * Groups are merged into the roles index, plugin principals are made from
   * each plugin folder's `access.md` (a plugin being a folder with a
   * manifest), and entries naming a role nobody declares are dropped with a
   * warning. A malformed `access.md` is left out with a log line: a typo in
   * one nested file must not 500 the editor, and admins can still write
   * `access.md` / `roles.yaml` because `hasPermissionResolved` admin-rescues
   * those paths. Files are taken in path order, so a model derived again
   * equals one built fresh over the same files.
   */
  private deriveModel(texts: ReadonlyMap<string, RuleText>): AccessModel {
    const rolesYaml = texts.get('roles.yaml');
    if (typeof rolesYaml !== 'string') {
      throw new AccessConfigError([`roles.yaml not found in ${this.kbDirName}/`]);
    }
    const rolesParsed = parseRolesYaml(rolesYaml);
    if (!rolesParsed.ok) throw new AccessConfigError(rolesParsed.errors);

    const activeGroups = groupsFromTexts(texts);
    if (!activeGroups.health.ok) {
      log.error(
        `groups source ${activeGroups.health.file} is broken (${activeGroups.health.reason}) — groups contribute nothing until it is fixed`,
      );
    }
    for (const w of activeGroups.warnings) log.warn(w);
    for (const w of mergeGroupsIntoRoles(rolesParsed.index, activeGroups.groups, activeGroups.sourceFile)) log.warn(w);

    const accessFiles = new Map<string, AccessFile>();
    const pluginDirs = new Map<string, string>();
    const pluginsDir = this.kb.layout.pluginsDir;
    for (const rel of [...texts.keys()].sort()) {
      const held = texts.get(rel);
      const text = typeof held === 'string' ? held : null;
      const source = accessSourceOf(rel, pluginsDir);
      if (source === 'manifest') {
        const dir = path.posix.dirname(rel);
        pluginDirs.set(dir, pluginIdentityOf(parseManifestText(text), path.posix.basename(dir)));
        continue;
      }
      if (source !== 'rules' || text === null) continue;
      const parsed = parseAccessFile(text, rel);
      if (!parsed.ok) {
        for (const e of parsed.errors) log.warn(`${e} — file ignored`);
        continue;
      }
      for (const w of parsed.warnings) log.warn(w);
      if (accessFiles.has(parsed.file.dir)) {
        log.warn(`${rel}: duplicate access.md for directory '${parsed.file.dir}' — keeping the first one seen`);
        continue;
      }
      accessFiles.set(parsed.file.dir, parsed.file);
    }

    // Plugin principals (`plugin/<Name>/<verb>`), after groups merged (so their
    // rosters expand through the finished index) and before the unknown-role
    // sweep below (so a grant naming one counts as known).
    synthesizePluginPrincipals(rolesParsed.index, accessFiles, pluginDirs);

    // `everyone` is a built-in role, valid without a roles.yaml entry. Unknown
    // refs are dropped (with a warning) so the rest of the file still applies.
    for (const [, file] of accessFiles) {
      for (const verb of KNOWN_VERBS) {
        file.entries[verb] = file.entries[verb].filter((entry) => {
          if (entry.kind === 'role' && !roleKnown(rolesParsed.index, entry.role)) {
            log.warn(`${file.path}: '${verb}' references unknown role '${entry.displayRole}' — entry ignored`);
            return false;
          }
          return true;
        });
      }
    }

    return {
      roles: rolesParsed.index,
      accessFilesByDir: accessFiles,
      groupsHealth: activeGroups.health,
      deploymentOwners: this.deploymentOwners,
      bots: this.bots,
    };
  }

  private readsFromStore = false;

  /**
   * From here on, a branch with no checkout is checked where the workspace
   * service reads it (`WorkspaceService.readCheckoutlessFromStore`, which
   * must be on too): at its commit, in the repository, with no checkout made
   * for it. Off, every check reads the checkout, made if it is missing.
   */
  readCheckoutlessFromStore(): void {
    this.readsFromStore = true;
  }

  /**
   * Where `workspaceId` is read (`WorkspaceService.readPlaceOf`): its
   * checkout, or, for a branch with no checkout, the repository at the
   * branch's commit. Every read of the workspace goes through it, the git
   * ones in `gitDir`: for a branch with no checkout that is the repository,
   * whose `HEAD` is the default branch's, so its commit (`commit`) stands in
   * for `HEAD` wherever this service would read it.
   */
  private async place(workspaceId: string): Promise<AccessPlace> {
    if (!this.readsFromStore) {
      const repoDir = path.join(await this.workspaceService.getWorkspacePath(workspaceId), this.kbDirName);
      return { repoDir, gitDir: repoDir, commit: null, files: this.checkoutFiles, fromFiles: false, snapshot: null };
    }
    const at = await this.workspaceService.readPlaceOf(workspaceId);
    if (!at.store) return { repoDir: at.repoDir, gitDir: at.gitDir, commit: null, files: this.checkoutFiles, fromFiles: false, snapshot: null };
    return {
      repoDir: at.repoDir,
      gitDir: at.gitDir,
      commit: at.store.commit,
      files: storeFiles(at.store.files),
      fromFiles: at.store.accessSaved,
      snapshot: at.store.savesKey ? `${at.store.commit}+${at.store.savesKey}` : at.store.commit,
    };
  }

  /** The checkout's files, read from the disk as they always were. */
  private readonly checkoutFiles: PlaceFiles = {
    readText: (file) => fs.readFile(file, 'utf-8'),
    frontmatterHead: (file) => frontmatterHead(file),
    lstatOrNull: (file) =>
      fs.lstat(file).catch((err: unknown) => {
        if (isAbsence(err)) return null;
        throw err;
      }),
    statOrNull: (file) =>
      fs.stat(file).catch((err: unknown) => {
        if (isAbsence(err)) return null;
        throw err;
      }),
    walkKb: (root, listeners) => this.disk.walkKb(root, listeners),
  };

  /**
   * Read the access verbs a file declares FOR ITSELF from the working tree.
   * Returns null when the file has no per-file access config (the common
   * case). `roles.yaml` is never a node; an `access.md` governs itself only
   * in the new (body-governed) format, where its frontmatter is self-access —
   * see {@link accessMdSelfEntries}. A legacy `access.md` still yields null:
   * its frontmatter IS the folder rules the dir chain already applies.
   *
   * Any other file declares them in its frontmatter alone, so only as much of
   * it is read as the frontmatter takes (see {@link frontmatterHead}): a batch
   * over a tree of megabyte transcripts reads a line of each, not the tree.
   */
  private async readOwnEntries(
    { repoDir, files, commit }: AccessPlace,
    relativePath: string,
  ): Promise<OwnEntries | null> {
    if (relativePath === 'roles.yaml') return null;
    const file = path.join(repoDir, relativePath);
    let text: string;
    try {
      text = isAccessMdPath(relativePath) ? await files.readText(file) : await files.frontmatterHead(file);
    } catch (err) {
      // A branch read from the repository: only "there is no such file to
      // read" (nothing there, a folder, a link that leads nowhere or round)
      // says the path has no rules of its own. Any other failure is git's,
      // and a deny must not be dropped because git could not be asked: the
      // check fails closed, the way every other git read of the rules does
      // (`AccessUnreadableError`, a 503).
      const code = (err as { code?: unknown } | null)?.code;
      if (commit !== null && !isAbsence(err) && code !== 'EISDIR' && code !== 'ELOOP') {
        throw new AccessUnreadableError(commit, relativePath);
      }
      return null;
    }
    return ownEntriesFromText(text, relativePath);
  }

  /**
   * What a move or a copy of `fromPath` to `toPath` CARRIES — the one disk
   * read both preview surfaces need:
   *
   * - `isFolder`: the source is a folder, so the `access.md` files under it
   *   travel, keyed at the directories they land in;
   * - `ownHere` / `ownThere`: a file's own-entries as the SOURCE's name reads
   *   them and as the DESTINATION's name will. They differ because the same
   *   frontmatter means two things by name (see `ownEntriesFromText`), so
   *   `Sales/access.md` copied to `Legal/rules-copy.md` arrives as an
   *   ordinary file whose frontmatter is its own — reading it as the source's
   *   name had the preview contradict the copy it was previewing;
   * - `landing`: the folder rules the bytes WILL be, when they land under the
   *   name `access.md`. Parsed as the destination path, so the directory it
   *   governs is already the right one. An `access.md` that will not parse
   *   travels as nothing, as the loader treats it.
   *
   * `lstat`, not `stat`: a SYMLINK is none of this. `move_file` refuses a
   * symlink source outright, so a link to a directory must not be previewed
   * as a folder taking access files along, and nothing is read THROUGH the
   * link either — the link's target is not what would move.
   *
   * Only absence is an answer (see `isAbsence`): a probe that failed on
   * permissions or I/O does not say "this is a file", and reading a folder as
   * one would resolve it through frontmatter it does not have.
   *
   * `sourceContent` is the text of a source that is NO repository path — a
   * file staged in the workspace's `tmp/` folder, which `copy_file` lands in
   * the repository. Nothing is probed on disk for it: it is one file by the
   * ref's own rule, and its text is read exactly as a repository file's is,
   * so the copy previews the rules it carries in.
   */
  private async relocationSubject(
    { repoDir, files }: AccessPlace,
    fromPath: string,
    toPath: string,
    sourceContent?: string,
  ): Promise<{
    isFolder: boolean;
    ownHere: OwnEntries | null;
    ownThere: OwnEntries | null;
    landing: AccessFile | null;
  }> {
    const nothing = { isFolder: false, ownHere: null, ownThere: null, landing: null };
    if (sourceContent === undefined) {
      const fromStat = await files.lstatOrNull(path.join(repoDir, fromPath));
      if (fromStat?.isSymbolicLink() === true) return nothing;
      if (fromStat?.isDirectory() === true) return { ...nothing, isFolder: true };
    }
    // `roles.yaml` carries no own-entries wherever it sits, exactly as
    // `readOwnEntries` has it; a read that fails for any reason is no rules,
    // which is what the gates would say about the same file.
    if (fromPath === 'roles.yaml' || toPath === 'roles.yaml') return nothing;
    let text: string;
    try {
      text = sourceContent ?? (await files.readText(path.join(repoDir, fromPath)));
    } catch {
      return nothing;
    }
    const parsed = isAccessMdPath(toPath) ? parseAccessFile(text, toPath) : null;
    return {
      isFolder: false,
      ownHere: ownEntriesFromText(text, fromPath),
      ownThere: ownEntriesFromText(text, toPath),
      landing: parsed?.ok === true ? parsed.file : null,
    };
  }

  /**
   * What each path declares for itself at `ref`: ONE `git cat-file --batch` process reads
   * every path's blob at `ref`, instead of one `git show` SPAWN per path —
   * the difference between minutes and sub-second when a change request
   * touches hundreds of files. Paths missing at the ref, non-blob paths, and
   * `access.md`/`roles.yaml` (which carry no own-entries) resolve to null,
   * mirroring the single-path helper.
   */
  private async readOwnEntriesAtRefBatch(
    repoDir: string,
    ref: string,
    relativePaths: string[],
    tree: CommitPaths | null = null,
  ): Promise<Map<string, OwnEntries | null>> {
    const result = new Map<string, OwnEntries | null>();
    const wanted: string[] = [];
    const memo = isCommitSha(ref) ? this.ownEntriesAtCommit : null;
    for (const p of relativePaths) {
      if (p === 'roles.yaml') {
        result.set(p, null);
        continue;
      }
      const key = `${ref}\0${p}`;
      if (memo?.has(key)) {
        result.set(p, memo.get(key) ?? null);
        continue;
      }
      // A path the commit's tree does not carry has no own entries, as a
      // fact about the commit: remembered, and not read. (A change request
      // that adds a file asks about it at the base, where it does not exist
      // yet; one that deletes a file asks at the head.)
      if (tree && !tree.has(p)) {
        result.set(p, null);
        if (memo) this.rememberOwnEntriesAtCommit(key, null);
        continue;
      }
      if (!wanted.includes(p)) wanted.push(p);
    }
    if (wanted.length === 0) return result;
    const texts = await catFileBatch(this.gitRunner, repoDir, wanted.map((p) => `${ref}:${p}`));
    wanted.forEach((p, i) => {
      const text = texts[i];
      if (text === null) {
        // Absent at the commit (when no tree was there to say so first), or
        // a blob git could not read: the batch says "missing" for both, and
        // only the first is a fact about the commit. Answered as no own
        // entries, as before, but never remembered.
        result.set(p, null);
        return;
      }
      const own = isAccessMdPath(p) ? accessMdSelfEntries(text) : parseOwnAccessEntries(text);
      result.set(p, own);
      // What a blob declares for itself — including nothing — is a fact about the commit.
      if (memo) this.rememberOwnEntriesAtCommit(`${ref}\0${p}`, own);
    });
    return result;
  }

  private rememberOwnEntriesAtCommit(key: string, value: OwnEntries | null): void {
    this.ownEntriesAtCommit.set(key, value);
    if (this.ownEntriesAtCommit.size > AccessControlService.OWN_ENTRIES_AT_COMMIT_MAX) {
      const oldest = this.ownEntriesAtCommit.keys().next().value;
      if (oldest !== undefined) this.ownEntriesAtCommit.delete(oldest);
    }
  }

  /**
   * Resolve a candidate ref to one git accepts. Falls back to `origin/<ref>`
   * for short branch names, matching the heuristic in
   * `WorkspaceService.readFileAtRef`.
   */
  private refCandidates(ref: string): string[] {
    if (ref.startsWith('origin/') || ref.startsWith('refs/')) return [ref];
    return [ref, `origin/${ref}`];
  }

  /**
   * `git show <ref>:<path>`, telling "not there" apart from "git failed".
   * Absence is what git reports as `path '<p>' does not exist in '<ref>'`
   * (or `exists on disk, but not in`), plus an unresolvable ref; anything
   * else (an IO error, a corrupt object, a dying subprocess) is `error`.
   * `LC_ALL=C` pins the messages this classifies to English.
   */
  private async showAtRefOutcome(
    repoDir: string,
    ref: string,
    relativePath: string,
  ): Promise<{ kind: 'text'; text: string } | { kind: 'absent' } | { kind: 'error' }> {
    try {
      const { stdout } = await this.gitRunner.run(repoDir, ['show', `${ref}:${relativePath}`]);
      return { kind: 'text', text: stdout };
    } catch (err) {
      const stderr =
        (err as { stderr?: string }).stderr ?? (err instanceof Error ? err.message : String(err));
      return /does not exist in|exists on disk, but not in|invalid object name|unknown revision|bad revision/.test(
        stderr,
      )
        ? { kind: 'absent' }
        : { kind: 'error' };
    }
  }

  /**
   * List every `access.md` path that exists at any depth as of `ref`.
   * The access tree is structure-agnostic: any `access.md` participates
   * regardless of where it sits. Uses `git ls-tree -r -z`: `-z` puts a NUL
   * after each record and prints paths as they are, where the default output
   * C-quotes a path with a non-ASCII or special character, which would then
   * name nothing when read back. Each record carries the file's object id,
   * which is what `sourcesKey` is made of. `'error'` when git failed or
   * printed a listing that cannot be read whole: a model built without its
   * access files is not the model, and the caller must not cache it as one.
   */
  private async listAccessFilesAtRef(
    repoDir: string,
    ref: string,
  ): Promise<
    | { accessFiles: string[]; pluginDirs: string[]; named: Set<string>; all: string[]; sourcesKey: string }
    | 'error'
  > {
    try {
      // Bytes, decoded one path at a time (`visitTreeListing`): every path
      // below is a string of its own. Cut from one decoded listing, each
      // would be a view onto it, and a cached model keeping any of them
      // would keep the commit's whole listing alive.
      const args = ['ls-tree', '-r', '-t', '-z', ref];
      // Outside the workspace's git turn, on purpose, in both modes: `ref` is
      // the commit id `buildModelAtCommit` was given, and this reads its
      // objects, which no write to the checkout changes.
      const { stdout } = await this.gitRunner.run(repoDir, args, { encoding: 'buffer' });
      const out: string[] = [];
      const pluginDirs: string[] = [];
      const all: string[] = [];
      // The fixed-name sources the tree carries (roles.yaml, the groups
      // files): a read of one of these that comes back empty is "absent"
      // only when the tree does not name it.
      const named = new Set<string>();
      const { pluginsDir } = this.kb.layout;
      // What the model is derived from, as content: every file the build
      // reads, by path and object id, in the order git lists them, and the
      // plugins root that decides which manifests count. Two commits with
      // the same key hold the same rules (see `modelsBySources`).
      const sources = createHash('sha256').update(`${pluginsDir}\0commit\0`);
      // A fixed-name source that is a FOLDER at this commit: the build
      // refuses it (roles) or the model is none (a groups source), so it is
      // part of what the model is derived from. Without it in the key, a
      // commit that turned `groups.yaml` into a folder would have the key of
      // one with no groups file and take that commit's model unrefused.
      // The listing carries each folder's own record (`-t`), so a folder is
      // seen by its name even when it is an empty folder object with no
      // file beneath it.
      visitTreeListing(stdout, (p, file) => {
        const source = accessSourceOf(p, pluginsDir);
        if (file.folder) {
          if (source === 'fixed-name') sources.update(`${p}/\0folder\n`);
          return;
        }
        // One past the cap is enough to know the tree is not kept.
        if (all.length <= this.treeIndexMaxPaths) all.push(p);
        if (source === null) return;
        if (source === 'fixed-name') named.add(p);
        else if (source === 'rules') out.push(p);
        else pluginDirs.push(p.slice(0, -(PLUGIN_MANIFEST_FILE.length + 1)));
        sources.update(`${p}\0${file.objectId()}\n`);
      });
      return { accessFiles: out, pluginDirs, named, all, sourcesKey: sources.digest('hex') };
    } catch {
      return 'error';
    }
  }

  /**
   * Build the access model from the access tree as it exists on a specific
   * commit: the gates at a ref that does not name a branch as it is now
   * (`rulesAtRef`): a commit, a history or compare view, an
   * `origin/<branch>` this clone does not hold yet. The ref is the
   * authoritative source, so a malicious user can't grant themselves
   * approval rights by editing access.md in their working tree (or even on
   * an unmerged branch).
   *
   * Returns null when the ref doesn't carry usable access config (no
   * `roles.yaml`, or roles.yaml is malformed). Callers treat null as
   * "can't determine eligibility, deny." That includes the bootstrap case
   * where access.md hasn't been merged to the target branch yet — admins
   * must commit the initial config directly to the protected branch before
   * the gate becomes useful. NEVER fall back to the working tree here: a
   * working-tree fallback lets anyone with edit access to access.md grant
   * themselves approval rights.
   *
   * Cached per commit (see `atRefCache`): the ref is resolved to the commit
   * it points at first, and that commit is both the cache key and the ref
   * every read is pinned to. `resolvedRef` in the result is therefore a
   * commit SHA, so the own-entries read callers do afterwards can never
   * straddle a push that lands between the two.
   */
  private async loadModelAtRef(workspaceId: string, ref: string): Promise<AtRefModel | null> {
    const place = await this.place(workspaceId);
    const repoDir = place.gitDir;
    // A branch of another repository: roles and groups as the first
    // repository's default branch holds them now, whatever commit is asked.
    const home = await this.homeSources(workspaceId);

    // Refresh remote-tracking refs so a PR branch we've never personally
    // checked out is resolvable. Best-effort — a fetch failure shouldn't
    // block the lookup if the ref already exists locally.
    await this.workspaceService.ensureRemotesFetched(workspaceId).catch(() => undefined);

    // Same candidate order as before the cache existed: the first candidate
    // that carries a roles.yaml wins, so a local branch without one still
    // defers to `origin/<branch>`.
    for (const candidate of this.refCandidates(ref)) {
      // A branch with no checkout: git runs in the repository, whose `HEAD`
      // is the default branch's, so the branch's own commit stands for it.
      const asked = place.commit === null ? candidate : refAtCommit(candidate, place.commit);
      const commit = asked !== null && asked === place.commit ? asked : await this.revParseCommit(repoDir, asked);
      if (!commit) continue;
      const key = home === null ? `${workspaceId}\0${commit}` : `${workspaceId}\0${commit}\0${home.stamp}`;
      const hit = this.atRefCache.get(key);
      if (hit) return hit;
      // A commit known to carry no roles.yaml: the next candidate, without a
      // build (see `atRefNoRoles`).
      if (this.atRefNoRoles.has(key)) continue;
      // Registered BEFORE the first await on the build path, so concurrent
      // misses on one commit share a single build instead of all racing past
      // an empty in-flight check together.
      let pending = this.atRefInFlight.get(key);
      if (!pending) {
        pending = this.buildModelAtCommit(repoDir, commit, candidate, home)
          .then((built) => {
            if (typeof built !== 'string') this.rememberAtRef(key, built);
            else if (built === 'no-roles') this.rememberNoRolesAtRef(key);
            return built;
          })
          .finally(() => {
            if (this.atRefInFlight.get(key) === pending) this.atRefInFlight.delete(key);
          });
        this.atRefInFlight.set(key, pending);
      }
      const built = await pending;
      if (built === 'no-roles') continue;
      if (built === 'malformed') return null;
      return built;
    }
    return null;
  }

  /** The commit `ref` points at in this clone, or null when it doesn't resolve. */
  private async revParseCommit(repoDir: string, ref: string | null): Promise<string | null> {
    if (!ref || ref.startsWith('-')) return null;
    // The ref files first (`readRevSha`): the names git would try, in git's
    // order, read without a process. "Missing" from the files is what
    // rev-parse answers nothing for; "unreadable" — a spelling the reader
    // does not resolve, a tag it cannot peel, a file it could not read — is
    // git's to decide, as the authority.
    const fromFiles = await readRevSha(repoDir, ref);
    if (fromFiles === 'missing') return null;
    if (fromFiles !== 'unreadable') return fromFiles.sha;
    try {
      const { stdout } = await this.gitRunner.run(repoDir, [
        'rev-parse',
        '--verify',
        '--quiet',
        `${ref}^{commit}`,
      ]);
      const sha = stdout.trim();
      return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
    } catch (err) {
      // Null means "does not resolve". A deadline says nothing about the ref,
      // and as a null it would turn a stalled git into a gate that quietly
      // reads no roles at that ref; it surfaces instead, as a read failure.
      if (isGitTimeout(err)) throw err;
      return null;
    }
  }

  private rememberAtRef(key: string, value: AtRefModel): void {
    // One model per `sourcesKey`: a commit built while another with the same
    // sources was building takes the model already held, so the two never
    // keep a copy each.
    const shared = this.modelsBySources.get(value.sourcesKey);
    if (shared) {
      value.model = shared.model;
      shared.holders++;
    } else {
      this.modelsBySources.set(value.sourcesKey, { model: value.model, holders: 1 });
    }
    this.atRefCache.set(key, value);
    if (value.tree) this.treeIndexer.hold(value.tree);
    if (this.atRefCache.size > AccessControlService.AT_REF_CACHE_MAX) {
      const oldest = this.atRefCache.keys().next().value;
      if (oldest !== undefined) {
        const evicted = this.atRefCache.get(oldest);
        if (evicted?.tree) this.treeIndexer.release(evicted.tree);
        if (evicted) this.releaseModel(evicted.sourcesKey);
        this.atRefCache.delete(oldest);
      }
    }
    // The trees are a budget of their own, across every held model: past
    // it, the oldest models keep their model and let their tree go — the
    // gate still answers, absence is just no longer remembered for them.
    // A tree shares its base with the trees around it, so what counts is the
    // paths held across them all, each shared base once (`TreeIndexer`).
    for (const held of this.atRefCache.values()) {
      if (this.treeIndexer.heldPaths <= this.treeIndexBudget) break;
      if (!held.tree) continue;
      this.treeIndexer.release(held.tree);
      held.tree = null;
    }
  }

  /** A cached commit that held the model for `sourcesKey` was dropped. */
  private releaseModel(sourcesKey: string): void {
    const shared = this.modelsBySources.get(sourcesKey);
    if (!shared) return;
    if (shared.holders <= 1) this.modelsBySources.delete(sourcesKey);
    else shared.holders--;
  }

  private rememberNoRolesAtRef(key: string): void {
    this.atRefNoRoles.add(key);
    if (this.atRefNoRoles.size > AccessControlService.AT_REF_CACHE_MAX) {
      const oldest = this.atRefNoRoles.values().next().value;
      if (oldest !== undefined) this.atRefNoRoles.delete(oldest);
    }
  }

  /**
   * The uncached build behind `loadModelAtRef`: the whole access tree read
   * at `commit`. `label` is the candidate ref the commit came from, kept for
   * log lines only; every git read here is pinned to the commit. `'no-roles'`
   * means the commit carries no roles.yaml (the caller tries its next
   * candidate); `'malformed'` means it does but it doesn't parse (the caller
   * answers null, as it always has).
   *
   * At most TWO git calls, whatever the tree holds: one `ls-tree` to learn
   * which files the model is made of, then one `cat-file --batch` that reads
   * all of them — roles.yaml, the groups sources, every access.md and every
   * plugin manifest. When a model for the same files is already held (the
   * listing's `sourcesKey` in `modelsBySources`), the build ends after the
   * `ls-tree` and takes that model. It used to be one `git show` per file, and each git call forks
   * the server process, which on a server holding a large heap costs tens of
   * milliseconds of the main thread per call: a knowledge base with a few
   * dozen access files paid a second or more per commit, times every ref a
   * listing resolves.
   */
  private async buildModelAtCommit(
    repoDir: string,
    commit: string,
    label: string,
    home: HomeSources | null,
  ): Promise<AtRefBuild> {
    // Every read below tells "absent" apart from "git failed". A failure
    // refuses the whole build: a model missing one access.md could grant what
    // that file denies, so no verdict is answered from it, nothing is cached,
    // and the caller fails closed (AccessUnreadableError, a 503) until a
    // retry reads the tree in full.
    const tag = `${label}@${commit.slice(0, 7)}`;

    const listed = await this.listAccessFilesAtRef(repoDir, commit);
    if (listed === 'error') {
      logger(`access@${tag}`).warn('listing access.md files failed; refusing to decide from a partial tree');
      throw new AccessUnreadableError(label, 'access.md (ls-tree)');
    }
    const treeOf = () =>
      listed.all.length <= this.treeIndexMaxPaths ? this.treeIndexer.index(listed.all) : null;
    // The same sources as a commit already cached: the same rules, so the
    // model that commit holds is this one's too, and nothing more is read.
    // With home sources, the roles and groups are theirs: part of what the
    // model is derived from, and never read from this repository, which may
    // carry files of those names that mean nothing here.
    const sourcesKey = home === null ? listed.sourcesKey : `${listed.sourcesKey}\0${home.stamp}`;
    const named = home === null ? listed.named : new Set(home.texts.keys());
    const shared = this.modelsBySources.get(sourcesKey);
    if (shared) return { model: shared.model, resolvedRef: commit, tree: treeOf(), sourcesKey };
    const wanted = [
      ...(home === null ? FIXED_NAME_SOURCES : []),
      ...listed.accessFiles,
      ...listed.pluginDirs.map((dir) => `${dir}/${PLUGIN_MANIFEST_FILE}`),
    ];
    let outcomes: CatFileOutcome[];
    try {
      outcomes = await catFileBatchOutcomes(this.gitRunner, repoDir, wanted.map((p) => `${commit}:${p}`));
    } catch (err) {
      // The operational signal: one line per failed build, naming the commit,
      // so a run of these is visible in the logs.
      logger(`access@${tag}`).warn(
        `git read of the access tree failed; refusing to decide from a partial tree: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new AccessUnreadableError(label, 'access tree (cat-file)');
    }
    const fetched = new Map<string, CatFileOutcome>();
    wanted.forEach((p, i) => fetched.set(p, outcomes[i] ?? { kind: 'missing' }));
    const refuse = (relativePath: string, why: string): never => {
      logger(`access@${tag}`).warn(`${relativePath} ${why}; refusing to decide from a partial tree`);
      throw new AccessUnreadableError(label, relativePath);
    };
    if (home !== null) {
      for (const name of FIXED_NAME_SOURCES) {
        const text = home.texts.get(name);
        // A source the first repository could not read stays "in the tree
        // but unreadable": the build refuses below, as it does for its own.
        fetched.set(name, typeof text === 'string' ? { kind: 'blob', text } : { kind: 'missing' });
      }
    }
    // What the build reads. "Missing" from the batch is "absent" only for a
    // groups source the tree does not name. A path the tree names — an
    // access.md, a plugin manifest, or a groups file the listing carried —
    // that comes back missing has a blob git could not read (a lost object),
    // and one that is not a file is a tree the model cannot be read from:
    // either way the build fails closed rather than drop what that file
    // would deny. A path the build did not prefetch (none today) is read on
    // its own, told apart from a git failure as before.
    const inTree = (relativePath: string) =>
      named.has(relativePath) || !(relativePath === SYNCED_GROUPS_YAML || relativePath === GROUPS_YAML);
    const read = async (relativePath: string): Promise<string | null> => {
      const got = fetched.get(relativePath);
      if (got === undefined) {
        const outcome = await this.showAtRefOutcome(repoDir, commit, relativePath);
        if (outcome.kind === 'error') refuse(relativePath, 'could not be read');
        return outcome.kind === 'text' ? outcome.text : null;
      }
      if (got.kind === 'blob') return got.text;
      if (got.kind === 'non-blob') return refuse(relativePath, `is a ${got.type}, not a file`);
      if (!inTree(relativePath)) return null;
      return refuse(relativePath, 'is in the tree but its blob could not be read');
    };

    // roles.yaml decides the build's outcome, so its states are read
    // directly. Absent from the tree is "no roles here" (the caller tries
    // its next candidate ref). In the tree but unreadable refuses the build:
    // answering "no roles" for it would be remembered for the commit and
    // would send a short ref through to origin, which may grant. A directory
    // of that name is as malformed as a file that does not parse (the caller
    // answers null, and never falls through to a ref that might grant what
    // this one does not).
    const roles = fetched.get('roles.yaml') ?? { kind: 'missing' as const };
    if (roles.kind === 'missing') {
      if (named.has('roles.yaml')) refuse('roles.yaml', 'is in the tree but its blob could not be read');
      return 'no-roles';
    }
    if (roles.kind === 'non-blob') return 'malformed';
    const rolesParsed = parseRolesYaml(roles.text);
    if (!rolesParsed.ok) return 'malformed';

    // Same group loading as the working-tree model, read AT THE COMMIT — the
    // whole point of file-materialized groups is that the merge/push gates
    // can evaluate them at the commit they gate. `read` throws
    // `AccessUnreadableError` on a git failure and `loadActiveGroups` lets
    // that through, so a flaky subprocess fails this build closed exactly as
    // it does for roles.yaml and access.md; the broken-groups marker below
    // fires only on a file that was read and would not parse.
    const activeGroups = await loadActiveGroups(read);
    if (!activeGroups.health.ok) {
      logger(`access@${tag}`).error(
        `groups source ${activeGroups.health.file} is broken (${activeGroups.health.reason}) — groups contribute nothing until it is fixed`,
      );
    }
    for (const w of activeGroups.warnings) logger(`access@${tag}`).warn(w);
    const mergeWarnings = mergeGroupsIntoRoles(
      rolesParsed.index,
      activeGroups.groups,
      activeGroups.sourceFile,
    );
    for (const w of mergeWarnings) logger(`access@${tag}`).warn(w);

    const accessFiles = new Map<string, AccessFile>();
    for (const p of listed.accessFiles) {
      const text = await read(p);
      if (text === null) continue;
      const parsed = parseAccessFile(text, p);
      if (!parsed.ok) continue;
      // Last-writer-wins on dir collisions; the at-ref path should never
      // collide in a healthy tree because the working-tree validator forbids
      // duplicates, but be defensive.
      accessFiles.set(parsed.file.dir, parsed.file);
    }

    // Mirror `loadModel`: plugin principals from the plugins the ref carries,
    // each under the identity its manifest AT THAT REF declares, so a PR-time
    // verdict on a skill granted to `plugin/<name>/write` counts the plugin's
    // writers exactly as the working tree would.
    const pluginIdentities = new Map<string, string>();
    for (const dir of listed.pluginDirs) {
      const manifest = parseManifestText(await read(`${dir}/${PLUGIN_MANIFEST_FILE}`));
      pluginIdentities.set(dir, pluginIdentityOf(manifest, path.posix.basename(dir)));
    }
    synthesizePluginPrincipals(rolesParsed.index, accessFiles, pluginIdentities);

    // Mirror `loadModel`: drop entries whose role ref is unknown to roles.yaml,
    // while preserving the built-in `everyone` role.
    for (const [, file] of accessFiles) {
      for (const verb of KNOWN_VERBS) {
        file.entries[verb] = file.entries[verb].filter(
          (entry) => entry.kind !== 'role' || roleKnown(rolesParsed.index, entry.role),
        );
      }
    }

    return {
      model: {
        roles: rolesParsed.index,
        accessFilesByDir: accessFiles,
        groupsHealth: activeGroups.health,
        // Same owners as the working-tree model. The at-ref model backs the
        // PUSH gate, so omitting them here would let the deployment owner save
        // a roles.yaml repair locally and then be refused when it tries to
        // land — the lockout moved one step later, not removed.
        deploymentOwners: this.deploymentOwners,
        bots: this.bots,
      },
      resolvedRef: commit,
      // The listing already named every path; held so an own-entries read
      // can tell absence from a lost blob, unless the tree is too large to
      // hold for every cached commit (then absence is simply not remembered).
      tree: treeOf(),
      sourcesKey,
    };
  }
}
