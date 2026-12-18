/**
 * The id of a role or a group, made from its name: lowercase, with a hyphen
 * for every run of anything that is not a letter or a digit. A name with no
 * letter or digit gets `fallback`. The id is the last part of the node's
 * address, so it never holds a slash.
 */
export function idFromName(name: string, fallback: string): string {
  const id = name
    .normalize('NFC')
    .trim()
    .toLowerCase()
    // A combining mark belongs to its letter: a vowel sign in Hindi, say.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // Marks alone name nothing: an id has a letter or a digit.
  return /[\p{L}\p{N}]/u.test(id) ? id : fallback;
}

/** `base`, or `base-2`, `base-3`… : the first that `taken` does not hold. */
export async function firstFreeId(base: string, taken: (id: string) => Promise<boolean> | boolean): Promise<string> {
  if (!(await taken(base))) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!(await taken(candidate))) return candidate;
  }
}
