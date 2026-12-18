import { canonicalEmail, canonicalRoleName, parseAccessEntry } from './access-grammar.js';

/**
 * Who a change to the rules names, as a caller spells it: a person by
 * address and display name, or the token of a role, group, plugin group or
 * built-in (`role/<Name>`, `group/<Name>`, `plugin/<id>/<verb>`, `everyone`).
 */
export type Principal =
  | { kind: 'user'; email: string; displayName: string }
  | { kind: 'role'; role: string };

/** A principal whose spelling cannot be accepted. */
export class PrincipalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrincipalError';
  }
}

// eslint-disable-next-line no-control-regex -- intentional control-char guard
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * The principal in its accepted spelling, or a {@link PrincipalError}. A
 * name must read back through the entry grammar as what it was written as,
 * so a rule shown as text always says who it names.
 */
export function validatePrincipal(p: Principal): Principal {
  if (p.kind === 'user') {
    const displayName = p.displayName.trim();
    const email = canonicalEmail(p.email);
    if (!displayName) throw new PrincipalError('person grant needs a display name');
    if (CONTROL_CHARS.test(displayName) || displayName.includes('<') || displayName.includes('>') || displayName.includes('#') || displayName.includes(':')) {
      throw new PrincipalError(`invalid display name: ${JSON.stringify(p.displayName)}`);
    }
    if (CONTROL_CHARS.test(email) || !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(email)) {
      throw new PrincipalError(`invalid email: ${JSON.stringify(p.email)}`);
    }
    const round = parseAccessEntry(`${displayName} <${email}>`);
    if (!round.ok || round.entry.kind !== 'user' || round.entry.deny) {
      throw new PrincipalError(`person grant does not round-trip: ${JSON.stringify(p)}`);
    }
    return { kind: 'user', email, displayName };
  }
  const role = p.role.trim();
  const canonical = canonicalRoleName(role);
  if (!canonical) throw new PrincipalError('role grant needs a name');
  if (CONTROL_CHARS.test(role) || role.includes('<') || role.includes('>') || role.includes(':') || role.includes('#')) {
    throw new PrincipalError(`invalid role name: ${JSON.stringify(p.role)}`);
  }
  // `deny` is never a grantee: it is the word a denial starts with.
  if (canonical === 'deny') {
    throw new PrincipalError(`'${role}' is a reserved name and cannot be granted as a role`);
  }
  const round = parseAccessEntry(role);
  if (!round.ok || round.entry.kind !== 'role' || round.entry.deny) {
    throw new PrincipalError(`role grant does not round-trip: ${JSON.stringify(p)}`);
  }
  return { kind: 'role', role };
}
