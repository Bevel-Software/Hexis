/**
 * The content of a role node and of a group node, as text.
 *
 *   name: Admin
 *   members:
 *     - ada@example.com
 *     - group:engineering
 *
 * `name` is the name people see and access entries use. `members` lists
 * emails. In a role, an entry `group:<name>` assigns the role to that group.
 * A group lists emails only: groups do not contain groups. A role or group
 * with nobody in it is written `members: []`.
 *
 * Everything here is pure. The rules that need the whole set (two roles of
 * one name, the Admin role) are in `checkRolesGroups`.
 */
import {
  ADMIN_CANONICAL,
  EMAIL_REGEX,
  GROUP_REF_PREFIX,
  canonicalEmail,
  canonicalRoleName,
  groupMemberProblem,
  groupNameProblem,
  parseYamlSubset,
  roleNameProblem,
} from '../access-model/index.js';
import type { DraftGroup, DraftRole, PrincipalKind, RolesGroupsDraft } from './roles-groups.contract.js';

export interface RoleContent {
  name: string;
  /** Canonical emails, each once, in the order written. */
  members: string[];
  /** Canonical group names, each once, in the order written. */
  groups: string[];
}

export interface GroupContent {
  name: string;
  members: string[];
}

type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function lines(name: string, entries: readonly string[]): string {
  const out = [`name: ${name}`];
  if (entries.length === 0) out.push('members: []');
  else {
    out.push('members:');
    for (const entry of entries) out.push(`  - ${entry}`);
  }
  return out.join('\n') + '\n';
}

/** A role's content. The same role always gives the same text. */
export function emitRoleContent(role: { readonly name: string; readonly members: readonly string[]; readonly groups: readonly string[] }): string {
  return lines(role.name.trim(), [...role.members, ...role.groups.map((group) => `${GROUP_REF_PREFIX}${group}`)]);
}

/** A group's content. The same group always gives the same text. */
export function emitGroupContent(group: { readonly name: string; readonly members: readonly string[] }): string {
  return lines(group.name.trim(), group.members);
}

/** The `name` and the raw `members` of a node's content, or what is wrong with its shape. */
function shapeOf(text: string, what: 'role' | 'group'): Parsed<{ name: string; members: string[] }> {
  const parsed = parseYamlSubset(text);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  const root = parsed.value;
  if (root == null || typeof root !== 'object' || Array.isArray(root)) {
    return { ok: false, errors: [`a ${what} is written as "name:" and "members:"`] };
  }
  const errors: string[] = [];
  for (const key of Object.keys(root)) {
    if (key !== 'name' && key !== 'members') errors.push(`"${key}" is not part of a ${what}; it has "name" and "members"`);
  }
  const { name, members } = root as Record<string, unknown>;
  if (typeof name !== 'string' || name.trim() === '') errors.push(`a ${what} needs a "name"`);
  if (members != null && !Array.isArray(members)) errors.push('"members" must be a list');
  const list: string[] = [];
  for (const member of Array.isArray(members) ? members : []) {
    if (typeof member !== 'string' || member.trim() === '') errors.push('a member must be an email address');
    else list.push(member.trim());
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name: (name as string).trim(), members: list } };
}

/** Read a role's content. Refuses anything that is not a well-formed role, saying what is wrong. */
export function parseRoleContent(text: string): Parsed<RoleContent> {
  const shape = shapeOf(text, 'role');
  if (!shape.ok) return shape;
  const errors: string[] = [];
  const members: string[] = [];
  const groups: string[] = [];
  for (const raw of shape.value.members) {
    if (raw.toLowerCase().startsWith(GROUP_REF_PREFIX)) {
      const group = canonicalRoleName(raw.slice(GROUP_REF_PREFIX.length));
      if (!group) errors.push(`"${raw}" names no group after "${GROUP_REF_PREFIX}"`);
      else if (!groups.includes(group)) groups.push(group);
      continue;
    }
    const email = canonicalEmail(raw);
    if (!EMAIL_REGEX.test(email)) errors.push(`"${raw}" is not an email address`);
    else if (!members.includes(email)) members.push(email);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name: shape.value.name, members, groups } };
}

/** Read a group's content. Refuses anything that is not a well-formed group, saying what is wrong. */
export function parseGroupContent(text: string): Parsed<GroupContent> {
  const shape = shapeOf(text, 'group');
  if (!shape.ok) return shape;
  const errors: string[] = [];
  const members: string[] = [];
  for (const raw of shape.value.members) {
    const problem = groupMemberProblem(raw);
    const email = canonicalEmail(raw);
    if (problem) errors.push(`"${raw}" ${problem}`);
    else if (!members.includes(email)) members.push(email);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name: shape.value.name, members } };
}

/** The content without the person, or the same text when it does not list them. Null for a text that names them and cannot be read. */
export function withoutMember(kind: PrincipalKind, text: string | null, email: string): string | null {
  const person = canonicalEmail(email);
  if (text === null || !text.toLowerCase().includes(person)) return text;
  if (kind === 'role') {
    const role = parseRoleContent(text);
    if (!role.ok) return null;
    return role.value.members.includes(person)
      ? emitRoleContent({ ...role.value, members: role.value.members.filter((member) => member !== person) })
      : text;
  }
  const group = parseGroupContent(text);
  if (!group.ok) return null;
  return group.value.members.includes(person)
    ? emitGroupContent({ ...group.value, members: group.value.members.filter((member) => member !== person) })
    : text;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** What is wrong with one role of a draft, as sentences. Empty when nothing is. */
function roleProblems(role: DraftRole): string[] {
  const problems: string[] = [];
  const nameProblem = roleNameProblem(role.name);
  if (nameProblem) return [`Role "${role.name}": ${nameProblem}.`];
  for (const member of role.members) {
    if (member.toLowerCase().startsWith(GROUP_REF_PREFIX) || !EMAIL_REGEX.test(canonicalEmail(member))) {
      problems.push(`Role "${role.name}": "${member}" is not an email address.`);
    }
  }
  for (const group of role.groups) {
    if (!canonicalRoleName(group)) problems.push(`Role "${role.name}": a group it is assigned to has no name.`);
  }
  if (problems.length > 0) return problems;
  // The content must read back as the role it was written from: a name the
  // text cannot hold (a "#", a line break) would save one role and load another.
  const back = parseRoleContent(emitRoleContent(role));
  if (!back.ok || back.value.name !== role.name.trim()) {
    problems.push(`Role "${role.name}": the name cannot be saved as written. Leave out "#" and line breaks.`);
  }
  return problems;
}

function groupProblems(group: DraftGroup): string[] {
  const nameProblem = groupNameProblem(group.name);
  if (nameProblem) return [`Group ${JSON.stringify(group.name)}: the name ${nameProblem}.`];
  const problems: string[] = [];
  for (const member of group.members) {
    const problem = groupMemberProblem(member);
    if (problem) problems.push(`Group "${group.name}": "${member}" ${problem}.`);
  }
  if (problems.length > 0) return problems;
  const back = parseGroupContent(emitGroupContent(group));
  if (!back.ok || back.value.name !== group.name.trim()) {
    problems.push(`Group "${group.name}": the name cannot be saved as written.`);
  }
  return problems;
}

/** A role's members and groups as they are saved: canonical, each once. */
export function normalizedRole(role: DraftRole): DraftRole {
  const members: string[] = [];
  for (const raw of role.members) {
    const email = canonicalEmail(raw);
    if (!members.includes(email)) members.push(email);
  }
  const groups: string[] = [];
  for (const raw of role.groups) {
    const group = canonicalRoleName(raw);
    if (!groups.includes(group)) groups.push(group);
  }
  return { ...role, name: role.name.trim(), members, groups };
}

/** A group's members as they are saved: canonical, each once. */
export function normalizedGroup(group: DraftGroup): DraftGroup {
  const members: string[] = [];
  for (const raw of group.members) {
    const email = canonicalEmail(raw);
    if (!members.includes(email)) members.push(email);
  }
  return { ...group, name: group.name.trim(), members };
}

/**
 * What is wrong with a set of roles and groups, as sentences a person can act
 * on. Empty when it may be saved.
 *
 * `touched` says which entries the edit changed or added. Only those are
 * checked one by one, so a row that was broken by hand in the database does
 * not refuse an unrelated edit. Two rules are about the set:
 *
 *   - no two roles share a name, and no two groups of one source do;
 *   - when the edit changed any role, the Admin role must be there and keep
 *     at least one direct email member. A group alone is not enough: an
 *     admin must not depend on a directory that can be unreachable.
 */
export function checkRolesGroups(
  draft: RolesGroupsDraft,
  touched: { roles: ReadonlySet<DraftRole>; groups: ReadonlySet<DraftGroup>; rolesChanged: boolean },
): string[] {
  const problems: string[] = [];
  const roleNames = new Map<string, DraftRole>();
  for (const role of draft.roles) {
    if (touched.roles.has(role)) problems.push(...roleProblems(role));
    const canonical = canonicalRoleName(role.name);
    const other = roleNames.get(canonical);
    if (other && (touched.roles.has(role) || touched.roles.has(other))) {
      problems.push(`There is already a role named "${other.name}".`);
    }
    if (!other) roleNames.set(canonical, role);
  }
  if (touched.rolesChanged) {
    const admin = roleNames.get(ADMIN_CANONICAL);
    if (!admin) problems.push('The Admin role cannot be removed.');
    else if (admin.members.length === 0) {
      problems.push('The Admin role must keep at least one direct email member. A group alone is not enough.');
    }
  }
  const groupNames = new Map<string, DraftGroup>();
  for (const group of draft.groups) {
    if (touched.groups.has(group)) problems.push(...groupProblems(group));
    const key = `${group.synced ? 'synced' : 'manual'}\n${canonicalRoleName(group.name)}`;
    const other = groupNames.get(key);
    if (other && (touched.groups.has(group) || touched.groups.has(other))) {
      problems.push(`There is already a group named "${other.name}".`);
    }
    if (!other) groupNames.set(key, group);
  }
  return problems;
}

/** Whether two roles would be saved as the same content. */
export function sameRole(a: DraftRole, b: DraftRole): boolean {
  return a.name.trim() === b.name.trim() && sameList(a.members, b.members) && sameList(a.groups, b.groups);
}

/** Whether two groups would be saved as the same content. */
export function sameGroup(a: DraftGroup, b: DraftGroup): boolean {
  return a.name.trim() === b.name.trim() && a.synced === b.synced && sameList(a.members, b.members);
}
