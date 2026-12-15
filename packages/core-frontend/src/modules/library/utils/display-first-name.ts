/**
 * A person's first name, capitalized for display: `juan viera` → `Juan`.
 *
 * Sign-in records are not a style guide — an account created from a lowercase
 * email or a hastily typed name should still be greeted the way a person
 * writes their own name. The capital belongs HERE rather than at the call
 * site, so every greeting spells the same person the same way.
 *
 * Empty when there is no name to work with; the welcome page then says "there".
 */
export function displayFirstName(displayName: string | null | undefined): string {
  const first = (displayName ?? '').trim().split(/\s+/)[0] ?? '';
  if (!first) return '';
  return `${first.charAt(0).toUpperCase()}${first.slice(1)}`;
}
