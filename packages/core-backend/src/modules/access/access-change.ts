/**
 * The one policy for changing the access of a path, used by the Share
 * dialog's routes and by the agent's `set_access`: who may change it, which
 * principals may be named, and how a principal is written as a rule. The
 * rows are written by `AccessMutationService`, which records every change.
 */
import { pluginManifestName, type AuthUser } from '@bevel-software/platform-shared';
import type { RuleChangeBy } from '../access-index/index.js';
import {
  AccessDeniedError,
  EVERYONE_CANONICAL,
  GROUP_TOKEN_PREFIX,
  PLUGIN_TOKEN_PREFIX,
  ROLE_TOKEN_PREFIX,
  canonicalRoleName,
  isBuiltInPrincipal,
  parseAccessEntry,
  splitPrincipalToken,
  type PluginTokenVerb,
  type Principal,
  type Verb,
} from '../access-model/index.js';
import type { IAccessControl } from './access-control.interface.js';
import { AccessMutationError, mayChangeRules } from './access-mutation.service.js';

/** A principal as a change names it. A group and a plugin's permission group are their own kinds only here. */
export type ChangePrincipal = Principal | { kind: 'group'; group: string } | { kind: 'plugin'; plugin: string; verb: PluginTokenVerb };

/** A group as the caller named it, without a `group/` prefix it may carry (casing kept). */
function groupName(group: string): string {
  const raw = group.trim();
  return splitPrincipalToken(canonicalRoleName(raw)).prefix === 'group' ? raw.slice(GROUP_TOKEN_PREFIX.length).trim() : raw;
}

/**
 * The principal as a rule is written: a group as `group/<Name>` (never the
 * bare name, which is the role when one has it), a role as `role/<Name>`, a
 * plugin's permission group as `plugin/<Name>/<verb>`. The built-ins
 * `everyone` and `Agents` stay bare: they have no `role/` alias.
 */
export function storedPrincipal(p: ChangePrincipal): Principal {
  if (p.kind === 'group') return { kind: 'role', role: `${GROUP_TOKEN_PREFIX}${groupName(p.group)}` };
  if (p.kind === 'plugin') return { kind: 'role', role: `${PLUGIN_TOKEN_PREFIX}${p.plugin.trim()}/${p.verb}` };
  if (p.kind === 'role') {
    const canonical = canonicalRoleName(p.role);
    const bare = canonical.startsWith(ROLE_TOKEN_PREFIX) ? canonical.slice(ROLE_TOKEN_PREFIX.length) : canonical;
    if (isBuiltInPrincipal(bare)) {
      const raw = p.role.trim();
      return { kind: 'role', role: canonical.startsWith(ROLE_TOKEN_PREFIX) ? raw.slice(ROLE_TOKEN_PREFIX.length).trim() : raw };
    }
    if (canonical.startsWith(ROLE_TOKEN_PREFIX)) return p;
    return { kind: 'role', role: `${ROLE_TOKEN_PREFIX}${p.role.trim()}` };
  }
  return p;
}

/**
 * A principal written as in an `access.md`: `role/<Name>`, `group/<Name>`,
 * `Name <email>`, `plugin/<id>/<verb>`, `everyone` or `Agents`. A bare name is
 * the role. Throws the parser's sentence for anything else.
 */
export function principalFromEntry(text: string): ChangePrincipal {
  const parsed = parseAccessEntry(text);
  if (!parsed.ok) throw new AccessMutationError(`"${text}" names no principal: ${parsed.error}.`, 400, { kind: 'bad-principal' });
  const entry = parsed.entry;
  if (entry.deny) throw new AccessMutationError('Name the principal without "deny"; use the action "deny" instead.', 400, { kind: 'bad-principal' });
  if (entry.kind === 'user') return { kind: 'user', email: entry.email, displayName: entry.displayName };
  const raw = entry.displayRole.trim();
  if (entry.role.startsWith(GROUP_TOKEN_PREFIX)) return { kind: 'group', group: raw.slice(GROUP_TOKEN_PREFIX.length).trim() };
  if (entry.role.startsWith(PLUGIN_TOKEN_PREFIX)) {
    const rest = raw.slice(PLUGIN_TOKEN_PREFIX.length);
    const cut = rest.lastIndexOf('/');
    return { kind: 'plugin', plugin: rest.slice(0, cut).trim(), verb: rest.slice(cut + 1).trim().toLowerCase() as PluginTokenVerb };
  }
  return { kind: 'role', role: raw };
}

/** The plugins `email` may discover: those whose folder they may read. A hidden plugin answers like one that does not exist. */
export async function discoverablePlugins(
  accessControl: Pick<IAccessControl, 'canReadBatch'>,
  workspaceId: string,
  email: string,
  plugins: ReadonlyArray<{ name: string; folder: string }>,
): Promise<Array<{ name: string; folder: string }>> {
  if (plugins.length === 0) return [];
  const verdicts = await accessControl.canReadBatch(workspaceId, email, plugins.map((p) => p.folder));
  return plugins.filter((p) => verdicts.get(p.folder) === true);
}

/**
 * Refuse a grant that names a principal the caller may not name: a role that
 * does not exist, `everyone` for anything but read, a group the caller cannot
 * see, a plugin the caller cannot discover. A hidden group or plugin is
 * refused with the same words as one that does not exist.
 */
export async function assertGrantable(
  accessControl: Pick<IAccessControl, 'kbPrincipals' | 'visibleGroups' | 'canReadBatch'>,
  workspaceId: string,
  email: string,
  principal: ChangePrincipal,
  verb: Verb,
): Promise<void> {
  if (principal.kind === 'role') {
    const { roles } = await accessControl.kbPrincipals(workspaceId);
    const canonical = canonicalRoleName(principal.role);
    const bare = canonical.startsWith(ROLE_TOKEN_PREFIX) ? canonical.slice(ROLE_TOKEN_PREFIX.length) : canonical;
    if (!roles.some((g) => canonicalRoleName(g) === bare)) {
      throw new AccessMutationError(`No role named "${principal.role}". Pick an existing role.`, 404, { kind: 'unknown-role', role: principal.role });
    }
    // Public read only: write, owner or download for everyone stays out of reach of a casual change.
    if (bare === EVERYONE_CANONICAL && verb !== 'read') {
      throw new AccessMutationError('"Everyone" can only be granted read access (public). Grant other access levels to specific people or roles.');
    }
  } else if (principal.kind === 'group') {
    const groups = await accessControl.visibleGroups(email, (await accessControl.kbPrincipals(workspaceId)).groups);
    const canonical = canonicalRoleName(groupName(principal.group));
    if (!groups.some((g) => canonicalRoleName(g) === canonical)) {
      throw new AccessMutationError(`No group named "${principal.group}". Pick an existing group.`, 404, { kind: 'unknown-group', group: principal.group });
    }
  } else if (principal.kind === 'plugin') {
    const { plugins } = await accessControl.kbPrincipals(workspaceId);
    const slug = pluginManifestName(principal.plugin);
    const visible = await discoverablePlugins(accessControl, workspaceId, email, plugins);
    if (!visible.some((p) => pluginManifestName(p.name) === slug)) {
      throw new AccessMutationError(`No plugin named "${principal.plugin}". Pick an existing plugin.`, 404, { kind: 'unknown-plugin', plugin: principal.plugin });
    }
  }
}

/**
 * Refuse a change of the rules of a target the caller may not change
 * (`mayChangeRules`). Someone who may not read the target is told only that,
 * Admin or not: naming who may write it would say that it is there.
 */
export async function assertMayChangeRules(accessControl: IAccessControl, workspaceId: string, email: string, repoRelTarget: string): Promise<void> {
  if (await mayChangeRules(accessControl, workspaceId, email, repoRelTarget)) return;
  if (!(await accessControl.canRead(workspaceId, email, repoRelTarget))) {
    throw new AccessDeniedError({ path: repoRelTarget, eligibleRoles: [], eligibleUsers: [], unreadable: repoRelTarget });
  }
  const eligible = await accessControl.eligibleWriters(workspaceId, repoRelTarget);
  throw new AccessDeniedError({ path: repoRelTarget, eligibleRoles: eligible.roles, eligibleUsers: eligible.users });
}

/** Who makes a change, for the record. */
export function changeBy(accessControl: Pick<IAccessControl, 'isBot'>, user: AuthUser): RuleChangeBy {
  return { userId: user.id, bot: accessControl.isBot(user.email) ? user.email : null };
}
