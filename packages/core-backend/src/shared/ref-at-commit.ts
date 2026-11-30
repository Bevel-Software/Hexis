/**
 * `ref` as the shared repository must be asked it for a branch with no
 * checkout that stands on `commit`. Every spelling that starts at `HEAD` (or
 * `@`) is anchored to the branch's commit: in the repository it would start
 * at the default branch's. The revision suffixes git reads after it (`~n`,
 * `^n`, `^{commit}`, `^{}` and the like) are kept on the commit; anything
 * else after it (a reflog `@{…}`, a `:path`, a range) does not resolve. What
 * only a checkout has (`ORIG_HEAD`, `MERGE_HEAD` and the other per-checkout
 * names, with or without a suffix, its own refs, its reflog) does not
 * resolve: null. Any other name is the repository's alike for every
 * checkout, and is asked as it is.
 */
export function refAtCommit(ref: string, commit: string): string | null {
  for (const head of ['HEAD', '@']) {
    if (!ref.startsWith(head)) continue;
    const rest = ref.slice(head.length);
    if (rest === '') return commit;
    // `~n`, `^n` and `^{…}` peels, chained, and nothing else: no reflog, no path, no range.
    if (/^(?:~\d*|\^\d*|\^\{[a-z]*\})+$/.test(rest)) return `${commit}${rest}`;
    // A suffix git would read on HEAD that is not a revision step: refused, never asked of the repository.
    if (/^[~^@:{.]/.test(rest)) return null;
    // Otherwise a name that merely begins with the letters (a branch `HEADquarters`): a name like any other.
  }
  if (
    /^[A-Z_]*HEAD(?![A-Za-z0-9/_-])/.test(ref) ||
    ref.startsWith('refs/worktree/') ||
    ref.startsWith('refs/bisect/') ||
    ref.includes('@{')
  ) {
    return null;
  }
  return ref;
}
