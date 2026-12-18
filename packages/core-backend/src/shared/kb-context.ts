import {
  UNCONFIGURED_BRANCH_MODEL,
  reservedRootDirNames,
  resolveBranchModel,
  resolveKbLayout,
  validateBranchModel,
  type BranchModel,
  type BranchModelValue,
  type KbLayout,
} from '@bevel-software/platform-shared';
import {
  PRIMARY_REPOSITORY_KEY,
  branchRefFor,
  databaseSpaceIdOf,
  isRepositoryKey,
  repositoryKeyOfBranch,
  workspaceIdForBranch,
} from './workspace-id.js';

/**
 * What ONE knowledge base is called, on disk and in git: the checkout folder
 * inside each workspace, the branch model (default + protected branches) and
 * the layout (the three renameable roots and the guide's file name).
 *
 * Every service that needs one of these is handed the knowledge base's
 * context at construction and reads it there — never a process-wide value.
 * The shared package's live bindings (`DEFAULT_BRANCH`, `PLUGINS_DIR`, …) are
 * the BROWSER'S copy of the same facts and are forbidden in this package by
 * an ESLint rule: a server hosting several knowledge bases in one process has
 * no single value to put there, and a service that read one would be reading
 * whichever knowledge base configured it last.
 *
 * PER INSTANCE, AND THE REPOSITORIES ARE LIVE. A repository is added or
 * removed while the server runs ({@link applyRepositories}), so read a
 * default branch inside a method body, never into a field at construction.
 * The layout and the first repository's default branch are fixed for the
 * life of the process.
 */
export class KbContext {
  private readonly layoutValue: Required<KbLayout>;
  /**
   * The git name of each repository's default branch, by repository key:
   * one rule for every repository. The first repository's is given at
   * construction, from its row; every other's is said by its row as the
   * list is read ({@link applyRepositories}).
   */
  private defaults: ReadonlyMap<string, string> = new Map();

  constructor(
    /** The checkout folder inside each workspace directory (`knowledge-base` by default). */
    readonly kbDirName: string,
    branchModel: BranchModelValue,
    layout: KbLayout,
  ) {
    if (branchModel.defaultBranch) this.defaults = new Map([[PRIMARY_REPOSITORY_KEY, branchModel.defaultBranch]]);
    this.layoutValue = resolveKbLayout(layout);
  }

  /**
   * The model a default branch makes: that branch, protected, and no other
   * (D43, D124). A deployment has no list of protected branches to set.
   */
  static modelOf(defaultBranch: string): BranchModel {
    return { defaultBranch, protectedBranches: defaultBranch };
  }

  static branchModelOrUnconfigured(model: BranchModel): BranchModelValue {
    return validateBranchModel(model) ? UNCONFIGURED_BRANCH_MODEL : resolveBranchModel(model);
  }

  /** The model of the repository the settings describe: its default branch, protected, and no other. Git names. */
  get branchModel(): BranchModelValue {
    const own = this.defaults.get(PRIMARY_REPOSITORY_KEY);
    return own ? resolveBranchModel(KbContext.modelOf(own)) : UNCONFIGURED_BRANCH_MODEL;
  }

  /**
   * The plain name people and agents mean by "the default branch": a path
   * read or written on it is read or written on the default branch of the
   * repository its space is in, whatever that one is called. The name of the
   * default branch of the repository a deployment had before spaces; with no
   * such repository, `main`.
   */
  get defaultBranchName(): string {
    return this.defaults.get(PRIMARY_REPOSITORY_KEY) ?? 'main';
  }

  /**
   * The branch the interface opens when it is told none: the default branch
   * of the repository the deployment had before spaces, or, with no such
   * repository, of the first one its spaces have. `''` while it has none.
   */
  get landingBranch(): string {
    return this.defaultBranches()[0] ?? '';
  }

  /** The protected branch of the repository the settings describe, as a branch reference; empty until configured. */
  get protectedBranches(): ReadonlySet<string> {
    return new Set(this.defaultBranches());
  }

  /**
   * Whether the access rules decide who writes to this branch: a repository
   * has exactly one such branch, its default (D43, D124), and whoever may not
   * write proposes a change request. The one branch of a space kept in the
   * database is such a branch too, with no change requests beside it.
   */
  isProtectedBranch(name: string | null | undefined): boolean {
    return this.isDefaultBranch(name);
  }

  /**
   * The default branch of the repository `ref` belongs to, as a branch
   * reference: the one people read, and the usual target of a change request
   * made from `ref`. `''` for a repository this context has not been told
   * about, as for a first repository that is not configured yet. The one
   * branch of a space kept in the database is its default.
   */
  defaultBranchOf(ref: string): string {
    if (databaseSpaceIdOf(ref) !== null) return ref;
    return this.defaultBranchOfRepository(repositoryKeyOfBranch(ref));
  }

  /** The default branch of the repository with this key, as a branch reference; `''` when unknown. */
  defaultBranchOfRepository(repositoryKey: string): string {
    const branch = this.defaults.get(repositoryKey);
    return branch ? branchRefFor(repositoryKey, branch) : '';
  }

  /** Whether `ref` is the default branch of its own repository. */
  isDefaultBranch(ref: string | null | undefined): boolean {
    return !!ref && ref === this.defaultBranchOf(ref);
  }

  /** The default branch of every repository, the first repository's first; unconfigured ones left out. */
  defaultBranches(): string[] {
    const others = [...this.defaults.keys()]
      .filter((key) => key !== PRIMARY_REPOSITORY_KEY)
      .sort()
      .map((key) => this.defaultBranchOfRepository(key));
    return [this.defaultBranchOfRepository(PRIMARY_REPOSITORY_KEY), ...others].filter((ref) => ref !== '');
  }

  /**
   * Say which repositories the deployment has beside its first, and the git
   * name of each one's default branch. Called by the repository registry
   * whenever the list is read; replaces what was said before.
   */
  applyRepositories(defaultBranchByKey: ReadonlyMap<string, string>): void {
    const next = new Map<string, string>();
    // What the settings said of the first repository stays: its row is written from them.
    const own = this.defaults.get(PRIMARY_REPOSITORY_KEY);
    if (own) next.set(PRIMARY_REPOSITORY_KEY, own);
    for (const [key, branch] of defaultBranchByKey) {
      if (key !== PRIMARY_REPOSITORY_KEY && isRepositoryKey(key) && branch) next.set(key, branch);
    }
    this.defaults = next;
  }

  /** The workspace id of the default branch's clone — the released catalog's home. */
  defaultWorkspaceId(): string {
    return workspaceIdForBranch(this.landingBranch);
  }

  /** The layout in effect: the three roots and the guide's file name, every name trimmed. */
  get layout(): Required<KbLayout> {
    return this.layoutValue;
  }

  /**
   * The top folders the platform owns in the repository `ref` is a branch
   * of. The layout names top folders of the repository a deployment had
   * before spaces, and of no other: the top of any other repository is a
   * space's own, and a folder there called `Plugins` is a person's.
   */
  reservedRootsOf(ref: string): ReadonlySet<string> {
    return repositoryKeyOfBranch(ref) === PRIMARY_REPOSITORY_KEY ? reservedRootDirNames(this.layoutValue) : new Set();
  }

  /** Whether a folder of that repository is the platform's and not content: its root, or one of {@link reservedRootsOf}. */
  isPlatformFolder(ref: string, repoRelativeDir: string): boolean {
    const norm = repoRelativeDir.replace(/^\.?\/+/, '').replace(/\/+$/, '');
    return norm === '' || this.reservedRootsOf(ref).has(norm);
  }
}
