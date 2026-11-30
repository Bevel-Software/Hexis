/**
 * Names that only a checkout has, each at the top level of its own git
 * folder (git's per-worktree pseudo-refs): asked of the shared repository,
 * they would answer its own, or another checkout's.
 */
const CHECKOUT_ONLY_NAMES = new Set([
  'ORIG_HEAD',
  'FETCH_HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'BISECT_HEAD',
  'BISECT_EXPECTED_REV',
  'AUTO_MERGE',
  'MERGE_AUTOSTASH',
  'NOTES_MERGE_PARTIAL',
  'NOTES_MERGE_REF',
]);

/** Ref namespaces kept per checkout, and the spellings that reach another checkout's own refs. */
const CHECKOUT_ONLY_PREFIXES = ['refs/worktree/', 'refs/bisect/', 'refs/rewritten/', 'worktrees/', 'main-worktree/'];

/** `~n`, `^n` and `^{type}` steps, chained, and nothing else. */
const REVISION_STEPS = /^(?:~\d*|\^\d*|\^\{[a-z]*\})+$/;

/**
 * `ref` as the shared repository must be asked it for a branch with no
 * checkout that stands on `commit`, or null when only the branch's checkout
 * could answer it.
 *
 * - `HEAD` (or `@`), with any revision steps after it (`~n`, `^n`,
 *   `^{commit}`, `^{}`), is the branch's commit with the same steps: in the
 *   repository it would start at the default branch's.
 * - A range, a path or a reflog (`..`, `:`, `@{`), anywhere in it, is
 *   refused: each can name `HEAD` again, or read what only a checkout keeps.
 *   So is any other suffix on `HEAD` (`^@`, `^{/text}`).
 * - A name only a checkout has (`ORIG_HEAD`, `AUTO_MERGE` and git's other
 *   per-worktree names, `refs/worktree/`, `refs/bisect/`, `refs/rewritten/`,
 *   another checkout's `worktrees/<name>/…` and `main-worktree/…`), with or
 *   without steps after it, is refused.
 * - Any other name (a branch, a tag, `origin/main`, a commit, and a branch
 *   that merely starts with the letters: `HEAD.notes`, `HEADquarters`,
 *   `MYHEAD`) is the repository's alike for every checkout, and is asked as
 *   it is.
 */
export function refAtCommit(ref: string, commit: string): string | null {
  if (ref.includes('..') || ref.includes(':') || ref.includes('@{')) return null;
  for (const head of ['HEAD', '@']) {
    if (!ref.startsWith(head)) continue;
    const rest = ref.slice(head.length);
    if (rest === '') return commit;
    if (REVISION_STEPS.test(rest)) return `${commit}${rest}`;
    if (/^[~^]/.test(rest)) return null;
  }
  const name = ref.split(/[~^]/, 1)[0]!;
  if (CHECKOUT_ONLY_NAMES.has(name) || CHECKOUT_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix))) return null;
  return ref;
}
