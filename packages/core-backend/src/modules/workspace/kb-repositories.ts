import { BranchNotFoundError } from '../../shared/domain-errors.js';
import { PRIMARY_REPOSITORY_KEY, repositoryKeyOfBranch } from '../../shared/workspace-id.js';
import type { IKbRepository } from './kb-repository.contract.js';

/**
 * The repositories of ONE deployment, each as the {@link IKbRepository} its
 * branches are worktrees of.
 *
 * A deployment starts with one repository and can be given more (a space
 * that mirrors a git repository of its own, or one Hexis keeps for it). What
 * the application calls a branch says which repository it is in
 * (`shared/workspace-id.ts`), so whatever acts on a branch asks here for the
 * repository of THAT branch and never holds "the" repository.
 */
export interface IKbRepositories {
  /** The deployment's first repository: the one it had before it could hold several. */
  readonly primary: IKbRepository;
  /**
   * The repository the branch reference `ref` is in. A reference to a
   * repository the deployment does not have names a branch that does not
   * exist: {@link BranchNotFoundError}.
   */
  ofBranch(ref: string): IKbRepository;
  /** The repository with this key, or null when the deployment has none. */
  ofKey(repositoryKey: string): IKbRepository | null;
  /** Every repository the deployment has, the first one first, the others by key. */
  all(): IKbRepository[];
}

export interface KbRepositoriesOptions {
  /** The keys of the repositories the deployment has beside its first, read at every use. */
  otherKeys: () => readonly string[];
  /** Whether the deployment has the repository it was set up with before spaces. Absent: it has. */
  hasPrimary?: () => boolean;
  /** Build the repository with this key. Called once per key, on first use. */
  make: (repositoryKey: string) => IKbRepository;
}

/** {@link IKbRepositories} over a list of keys that can change while the server runs. */
export class KbRepositories implements IKbRepositories {
  // eslint-disable-next-line bevel/no-worker-local-state -- the objects this worker built, one per repository; which repositories exist is read from `otherKeys` at every use
  private readonly made = new Map<string, IKbRepository>();

  constructor(
    readonly primary: IKbRepository,
    private readonly opts: KbRepositoriesOptions,
  ) {}

  ofKey(repositoryKey: string): IKbRepository | null {
    if (repositoryKey === PRIMARY_REPOSITORY_KEY) return this.hasPrimary() ? this.primary : null;
    const known = this.opts.otherKeys().includes(repositoryKey);
    const existing = this.made.get(repositoryKey);
    if (!known) {
      // A repository that was removed: what this process remembered about it goes with it.
      if (existing) {
        existing.forget();
        this.made.delete(repositoryKey);
      }
      return null;
    }
    if (existing) return existing;
    const repository = this.opts.make(repositoryKey);
    this.made.set(repositoryKey, repository);
    return repository;
  }

  ofBranch(ref: string): IKbRepository {
    const repository = this.ofKey(repositoryKeyOfBranch(ref));
    if (!repository) throw new BranchNotFoundError(ref);
    return repository;
  }

  all(): IKbRepository[] {
    const keys = [...this.opts.otherKeys()];
    // A repository that is gone is forgotten here too, so one made again under its key is built anew.
    for (const [key, repository] of this.made) {
      if (!keys.includes(key)) {
        repository.forget();
        this.made.delete(key);
      }
    }
    const others = keys.sort().map((key) => this.ofKey(key));
    return [...(this.hasPrimary() ? [this.primary] : []), ...others.filter((repository): repository is IKbRepository => repository !== null)];
  }

  /** A deployment from before spaces has a repository no space made; a new one has none (absent: it has). */
  private hasPrimary(): boolean {
    return this.opts.hasPrimary?.() ?? true;
  }
}

/** The one repository of a deployment that has no other: what a suite hands a service that asks for all of them. */
export function onlyRepository(primary: IKbRepository): IKbRepositories {
  return new KbRepositories(primary, {
    otherKeys: () => [],
    make: (key) => {
      throw new Error(`no repository "${key}"`);
    },
  });
}
