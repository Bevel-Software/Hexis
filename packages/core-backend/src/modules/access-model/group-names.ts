import {
  EMAIL_REGEX,
  GROUP_REF_PREFIX,
  RESERVED_ROLE_NAMES,
  PLUGIN_TOKEN_PREFIX,
  ROLE_TOKEN_PREFIX,
  GROUP_TOKEN_PREFIX,
  canonicalEmail,
  canonicalRoleName,
} from './access-grammar.js';

/**
 * Groups: the "who you are" half of the roles and groups split.
 *
 * A group is a named set of people that access grants refer to ("GTM Team can
 * read the battlecards"). A group holds emails, never another group. The
 * rules here are the ones every surface that names a group or adds a member
 * applies: the Groups page, the directory sync, and an agent's write.
 */

/**
 * The name-safety rule for the display name of a group. Returns the reason
 * the name is unsafe, or null when it is fine.
 *
 * The character rules keep a name one unambiguous token in an access entry
 * and one line in a node's content:
 *   `:`        reads as a mapping key
 *   `#`        starts a comment
 *   `<` / `>`  collide with the `Name <email>` user reference
 *   leading -  reads as a list item
 *   \x00-\x1f  control characters and newlines break the line
 *   `role/…`   the explicit role token in access entries
 *   `group/…`  the explicit group token
 *   `plugin/…` the plugin-principal token
 */
export function unsafeNameReason(displayName: string): string | null {
  const trimmed = displayName.trim();
  if (!trimmed) return 'empty name';
  if (/[:#<>]/.test(trimmed)) return "contains ':', '#', '<', or '>'";
  // The C1 range and the two Unicode line separators (`Zl`, `Zp`) too: a name is one line.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f-\x9f\p{Zl}\p{Zp}]/u.test(trimmed)) return 'contains control characters';
  if (trimmed.startsWith('-')) return "starts with '-'";
  if (canonicalRoleName(trimmed).startsWith(ROLE_TOKEN_PREFIX)) {
    return `starts with the reserved '${ROLE_TOKEN_PREFIX}' prefix (the explicit role token in access entries)`;
  }
  if (canonicalRoleName(trimmed).startsWith(GROUP_TOKEN_PREFIX)) {
    return `starts with the reserved '${GROUP_TOKEN_PREFIX}' prefix (the explicit group token in access entries)`;
  }
  if (canonicalRoleName(trimmed).startsWith(PLUGIN_TOKEN_PREFIX)) {
    return `starts with the reserved '${PLUGIN_TOKEN_PREFIX}' prefix (the plugin-principal token in access entries)`;
  }
  return null;
}

/** What is wrong with `displayName` as the name of a group, or null when nothing is. */
export function groupNameProblem(displayName: string): string | null {
  const unsafe = unsafeNameReason(displayName);
  if (unsafe) return unsafe;
  const canonical = canonicalRoleName(displayName);
  if (RESERVED_ROLE_NAMES.has(canonical)) return `'${canonical}' is a reserved name`;
  return null;
}

/**
 * What is wrong with `raw` as a member of a group, or null when nothing is.
 * A member is a person's email. `group:lee@x.io` would pass the email shape,
 * but that prefix is how a role is assigned to a group, and groups do not
 * contain groups.
 */
export function groupMemberProblem(raw: string): string | null {
  const email = canonicalEmail(raw);
  if (email.startsWith(GROUP_REF_PREFIX)) {
    return `starts with '${GROUP_REF_PREFIX}'. A group member is a person's email; groups cannot contain other groups`;
  }
  if (!EMAIL_REGEX.test(email)) return 'is not an email address';
  return null;
}

/** One group: display name and canonicalised member emails. */
export interface GroupDefinition {
  displayName: string;
  emails: Set<string>;
}

/** Canonical group name → definition. */
export type GroupsIndex = Map<string, GroupDefinition>;
