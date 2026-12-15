import path from 'node:path';
import { isAbsence, type IFsProbe } from '../../../../shared/fs.contract.js';
import { logger } from '../../../../shared/logging.js';
import {
  EMAIL_REGEX,
  GROUP_REF_PREFIX,
  canonicalEmail,
  canonicalRoleName,
  groupMemberProblem,
  groupNameProblem,
  parseYamlSubset,
  roleNameProblem,
} from '../../../access-model/index.js';
import {
  emitRoleContent,
  parseRoleContent,
  type DraftGroup,
  type DraftRole,
  type GroupsSource,
  type IRolesGroups,
} from '../../../roles-groups/index.js';
import type { OnServerStart, ServerStartContext, StepResult } from '../on-server-start.js';

const log = logger('roles-groups-import');

/**
 * The files roles and groups were kept in before they moved to the database,
 * at the root of the first repository. This step is the one place that still
 * knows their names. They are read once, when a deployment is brought over,
 * and never again; they are left in the repository as they are.
 */
const ROLES_FILE = 'roles.yaml';
const MANUAL_GROUPS_FILE = 'groups.yaml';
const SYNCED_GROUPS_FILE = 'synced-groups.yaml';

const ADMIN = 'Admin';

/**
 * Give a deployment its roles and groups, once.
 *
 * Runs when the deployment has no role yet, and does nothing otherwise, so
 * it is safe to run on every start.
 *
 *   - A deployment from before roles and groups moved to the database has
 *     them in files on the default branch of its first repository: the roles
 *     file, and one of two groups files (the synced one, when it is there,
 *     means the directory owns the groups and the manual one is ignored).
 *     Every role and group in them becomes a node, and where groups come
 *     from is recorded. An entry that could not be saved today (a malformed
 *     email, a reserved name) is left out and named in the log.
 *   - A new deployment has no such file: it gets the Admin role, held by the
 *     configured admin (`ADMIN_EMAIL`).
 *
 * The Admin role must end up with at least one direct member. When the files
 * give it none, the configured admin is added. With no configured admin
 * either, nothing is saved and the step says so: an admin must be named
 * before the deployment can be administered.
 */
export class RolesGroupsImportStep implements OnServerStart {
  readonly name = 'roles-groups-import';

  constructor(
    private readonly disk: Pick<IFsProbe, 'readTextFile'>,
    private readonly rolesGroups: IRolesGroups,
    private readonly seedAdminEmails: readonly string[],
  ) {}

  async run(ctx: ServerStartContext): Promise<StepResult> {
    if ((await this.rolesGroups.current()).roles.length > 0) return { outcome: 'ok' };

    const repoDir = await (await ctx.defaultBranch()).repoDir();
    return this.give(async (name) => {
      try {
        return await this.disk.readTextFile(path.join(repoDir, name));
      } catch (err) {
        if (isAbsence(err)) return null;
        throw err;
      }
    });
  }

  /**
   * A deployment with no repository from before spaces (a new one): there is
   * no file to read, so it gets the Admin role, held by the configured admin.
   * Does nothing once the deployment has a role.
   */
  async forNewDeployment(): Promise<StepResult> {
    if ((await this.rolesGroups.current()).roles.length > 0) return { outcome: 'ok' };
    return this.give(async () => null);
  }

  /** Save the roles and groups `read` finds in the old files, with the Admin role held by somebody. */
  private async give(read: (name: string) => Promise<string | null>): Promise<StepResult> {
    const notes: string[] = [];
    const rolesText = await read(ROLES_FILE);
    const roles = rolesText === null ? [] : rolesOfFile(rolesText, notes);
    const syncedText = await read(SYNCED_GROUPS_FILE);
    const groupsText = syncedText ?? (await read(MANUAL_GROUPS_FILE));
    const groupsSource: GroupsSource = syncedText !== null ? 'directory' : 'manual';
    const groups = groupsText === null ? [] : groupsOfFile(groupsText, groupsSource === 'directory', notes);

    // The Admin role, with a direct member: from the file, or the configured admin.
    const seedAdmins = this.seedAdminEmails.map((email) => email.trim()).filter(Boolean);
    for (const email of seedAdmins) {
      if (!EMAIL_REGEX.test(canonicalEmail(email))) {
        throw new Error(`The configured admin ${JSON.stringify(email)} is not an email address. Fix ADMIN_EMAIL.`);
      }
    }
    let admin = roles.find((role) => canonicalRoleName(role.name) === canonicalRoleName(ADMIN));
    if (!admin) {
      admin = { name: ADMIN, members: [], groups: [] };
      roles.unshift(admin);
    }
    if (admin.members.length === 0) admin.members.push(...seedAdmins.map((email) => canonicalEmail(email)));
    if (admin.members.length === 0) {
      return {
        outcome: 'skipped',
        reason:
          'No role was saved: the Admin role has no member and ADMIN_EMAIL is unset. ' +
          'Set ADMIN_EMAIL and start again; until then nobody can administer this deployment.',
      };
    }

    const { changed } = await this.rolesGroups.edit({ id: null }, (draft) => {
      // Another server-worker brought the deployment over meanwhile.
      if (draft.roles.length > 0) return;
      draft.roles = roles;
      draft.groups = [...draft.groups, ...groups];
      draft.groupsSource = groupsSource;
    });
    if (changed) {
      log.info(
        rolesText === null
          ? `made the Admin role for a new deployment`
          : `brought ${roles.length} role(s) and ${groups.length} group(s) over from ${ROLES_FILE} and the groups file; the files are left as they are and are not read again`,
      );
    }
    for (const note of notes) log.warn(note);
    return notes.length > 0
      ? { outcome: 'partial', reason: `Some roles or groups were not brought over: ${notes.join(' ')}` }
      : { outcome: 'ok' };
  }
}

/** The mapping under `key` at the top of an old roles or groups file, or null when the file is not one. */
function mappingOf(text: string, key: string, file: string, notes: string[]): Record<string, unknown> | null {
  const parsed = parseYamlSubset(text);
  const root = parsed.ok ? parsed.value : null;
  const mapping = root !== null && typeof root === 'object' && !Array.isArray(root) ? (root as Record<string, unknown>)[key] : undefined;
  if (mapping == null) {
    // An empty groups file is a deployment with no groups, and says nothing.
    if (!parsed.ok || key === 'roles') notes.push(`${file} could not be read${parsed.ok ? '' : ` (${parsed.error})`}, so nothing was taken from it.`);
    return null;
  }
  if (typeof mapping !== 'object' || Array.isArray(mapping)) {
    notes.push(`${file} could not be read ("${key}" is not a mapping), so nothing was taken from it.`);
    return null;
  }
  return mapping as Record<string, unknown>;
}

/** The roles an old roles file declares, each as it would be saved today. */
function rolesOfFile(text: string, notes: string[]): DraftRole[] {
  const mapping = mappingOf(text, 'roles', ROLES_FILE, notes);
  if (!mapping) return [];
  const roles: DraftRole[] = [];
  for (const [rawName, value] of Object.entries(mapping)) {
    const name = rawName.trim();
    const back = parseRoleContent(emitRoleContent({ name, members: [], groups: [] }));
    const problem = roleNameProblem(name) ?? (back.ok && back.value.name === name ? null : 'the name cannot be saved as written');
    if (problem) {
      notes.push(`Role ${JSON.stringify(rawName)} was left out: ${problem}.`);
      continue;
    }
    if (roles.some((role) => canonicalRoleName(role.name) === canonicalRoleName(name))) {
      notes.push(`Role "${name}" is declared twice; the first was kept.`);
      continue;
    }
    const role: DraftRole = { name, members: [], groups: [] };
    for (const raw of Array.isArray(value) ? value : []) {
      if (typeof raw !== 'string') continue;
      const entry = raw.trim();
      if (entry.toLowerCase().startsWith(GROUP_REF_PREFIX)) {
        const group = canonicalRoleName(entry.slice(GROUP_REF_PREFIX.length));
        if (group && !role.groups.includes(group)) role.groups.push(group);
        continue;
      }
      const email = canonicalEmail(entry);
      // The entry itself is not said: a log line carries no address.
      if (!EMAIL_REGEX.test(email)) notes.push(`Role "${name}": a member that is not an email address was left out.`);
      else if (!role.members.includes(email)) role.members.push(email);
    }
    roles.push(role);
  }
  return roles;
}

/** The groups an old groups file declares, each as it would be saved today. */
function groupsOfFile(text: string, synced: boolean, notes: string[]): DraftGroup[] {
  const file = synced ? SYNCED_GROUPS_FILE : MANUAL_GROUPS_FILE;
  const mapping = mappingOf(text, 'groups', file, notes);
  if (!mapping) return [];
  const groups: DraftGroup[] = [];
  for (const [rawName, value] of Object.entries(mapping)) {
    const name = rawName.trim();
    const problem = groupNameProblem(name);
    if (problem) {
      notes.push(`Group ${JSON.stringify(rawName)} was left out: the name ${problem}.`);
      continue;
    }
    if (groups.some((group) => canonicalRoleName(group.name) === canonicalRoleName(name))) {
      notes.push(`Group "${name}" is declared twice; the first was kept.`);
      continue;
    }
    const group: DraftGroup = { name, members: [], synced };
    for (const raw of Array.isArray(value) ? value : []) {
      if (typeof raw !== 'string') continue;
      const email = canonicalEmail(raw);
      if (groupMemberProblem(raw)) notes.push(`Group "${name}": a member that is not an email address was left out.`);
      else if (!group.members.includes(email)) group.members.push(email);
    }
    groups.push(group);
  }
  return groups;
}
