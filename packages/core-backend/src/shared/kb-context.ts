import {
  UNCONFIGURED_BRANCH_MODEL,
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
  isRepositoryKey,
  partsOfBranchRef,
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
 * LIVE, PER INSTANCE. The values are read through getters, not captured, for
 * the same reason the live bindings were: a fresh deployment has no branch
 * model until its setup screen is answered, and the save that completes setup
 * applies one to the running graph — through {@link applyBranchModel} and
 * {@link applyLayout} — so the knowledge-base startup phase that runs in that
 * same request already sees it. Read `defaultBranch` inside a method body;
 * a value copied into a field at construction would be the empty string on
 * exactly those deployments.
 */
export class KbContext {
  private layoutValue: Required<KbLayout>;
  private readonly layoutListeners = new Set<() => void>();
  private readonly branchModelListeners = new Set<() => void>();
  /**
   * The git name of each repository's default branch, by repository key:
   * one rule for every repository. The first repository's is said by the
   * settings ({@link applyBranchModel}), every other's by its row
   * ({@link applyRepositories}).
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
   * The model as a deployment's settings describe it, or the unconfigured one
   * when they describe none yet. UNCONFIGURED IS ALLOWED, and that is the
   * point: a fresh deployment has no branch model, and refusing to build
   * services would take away the setup screen where one gets entered. What
   * reads the model before then is the setup path itself, which does not need
   * it; the setup gate keeps the rest of the app shut until it is set.
   */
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
   * The default branch of the repository the settings describe, as a branch
   * reference: the branch users land on and the default propose target; `''`
   * until configured. The settings themselves hold git names.
   */
  get defaultBranch(): string {
    return this.defaultBranchOfRepository(PRIMARY_REPOSITORY_KEY);
  }

  /** The protected branch of the repository the settings describe, as a branch reference; empty until configured. */
  get protectedBranches(): ReadonlySet<string> {
    return new Set(this.defaultBranch ? [this.defaultBranch] : []);
  }

  /**
   * Whether writes to this branch go through a change request: a repository
   * has exactly one such branch, its default (D43, D124).
   */
  isProtectedBranch(name: string | null | undefined): boolean {
    if (!name) return false;
    const { repositoryKey, branch } = partsOfBranchRef(name);
    return this.defaults.get(repositoryKey) === branch;
  }

  /**
   * The default branch of the repository `ref` belongs to, as a branch
   * reference: the one people read, and the usual target of a change request
   * made from `ref`. `''` for a repository this context has not been told
   * about, as for a first repository that is not configured yet.
   */
  defaultBranchOf(ref: string): string {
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
    return [this.defaultBranch, ...others].filter((ref) => ref !== '');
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

  isBranchModelConfigured(): boolean {
    return this.defaults.has(PRIMARY_REPOSITORY_KEY);
  }

  /** The workspace id of the default branch's clone — the released catalog's home. */
  defaultWorkspaceId(): string {
    return workspaceIdForBranch(this.defaultBranch);
  }

  /** The layout in effect: the three roots and the guide's file name, every name trimmed. */
  get layout(): Required<KbLayout> {
    return this.layoutValue;
  }

  /**
   * Apply a branch model to the running graph — the setup-completing save.
   * Validated like every model, so a bad pair is refused rather than applied
   * half-way. Listeners run after the value is in place.
   */
  applyBranchModel(model: BranchModel): void {
    const { defaultBranch } = resolveBranchModel(model);
    this.defaults = new Map([...this.defaults, [PRIMARY_REPOSITORY_KEY, defaultBranch]]);
    for (const listener of this.branchModelListeners) listener();
  }

  /**
   * Apply a layout to the running graph — the setup-completing save, so the
   * knowledge-base phase that runs in the same request scaffolds the names the
   * admin just chose. Throws on an invalid one. Listeners run after the value
   * is in place, and only when the layout was accepted.
   */
  applyLayout(layout: KbLayout): void {
    this.layoutValue = resolveKbLayout(layout);
    for (const listener of this.layoutListeners) listener();
  }

  /**
   * Be told when {@link applyLayout} runs — for the few things that cannot
   * read the layout at the moment they are used: a value BUILT ONCE and handed
   * to something that keeps it, such as the tool catalog's descriptions, which
   * are validated into frozen defs at registration and then served from a map.
   */
  onLayoutApplied(listener: () => void): void {
    this.layoutListeners.add(listener);
  }

  /** Be told when {@link applyBranchModel} runs. */
  onBranchModelApplied(listener: () => void): void {
    this.branchModelListeners.add(listener);
  }
}
