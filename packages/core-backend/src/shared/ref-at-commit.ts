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

/** Ref namespaces kept per checkout. */
const CHECKOUT_ONLY_PREFIXES = ['refs/worktree/', 'refs/bisect/', 'refs/rewritten/'];

/** Whether `name` is one a checkout keeps for itself: `HEAD`, a per-worktree name, or one of its namespaces. */
function isCheckoutOwn(name: string): boolean {
  return name === 'HEAD' || CHECKOUT_ONLY_NAMES.has(name) || CHECKOUT_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * Whether `name` is a checkout's own ref, read directly or through git's
 * spellings for another checkout's (`worktrees/<id>/<ref>`,
 * `main-worktree/<ref>`). Those spellings reach another checkout only for
 * such a ref: git reads `worktrees/x/notes` as an ordinary branch of that
 * name, which the shared repository answers alike for every checkout.
 */
function isCheckoutOnly(name: string): boolean {
  const other = /^(?:worktrees\/[^/]+|main-worktree)\/(.+)$/.exec(name);
  return isCheckoutOwn(other ? other[1]! : name);
}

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
 *   and those of another checkout through `worktrees/<id>/…` and
 *   `main-worktree/…`), with or without steps after it, is refused. A branch
 *   merely named `worktrees/<x>` is a name like any other.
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
  if (isCheckoutOnly(name)) return null;
  return ref;
}
