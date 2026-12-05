import type { AuthUser } from '@bevel-software/platform-shared';

/**
 * Whom a write to a draft is made as: the account's address and name, and,
 * when the account is a bot, the person behind it (`AuthUser.madeBy`). ONE
 * spelling, so no writer names a bot and drops the person.
 */
export function draftAuthorOf(user: Pick<AuthUser, 'email' | 'name' | 'madeBy'>): {
  email: string;
  name: string;
  madeBy?: { name: string; email: string };
} {
  return { email: user.email, name: user.name, ...(user.madeBy ? { madeBy: user.madeBy } : {}) };
}
