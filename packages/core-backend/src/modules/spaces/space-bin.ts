import type { JobDeclaration } from '../../contracts/state/index.js';
import { logger } from '../../shared/logging.js';
import type { DbExecutor } from '../database/index.js';
import type { IRepositoryRegistry, IRepositoryStore, RepositoryRecord } from '../repositories/index.js';
import { isFirstRepository } from '../repositories/index.js';
import type { IRepositoryFolders } from './repository-folders.js';
import { SpaceRefusedError } from './space-names.js';
import type { ISpaceStore, SpaceRecord } from './spaces.contract.js';

const log = logger('spaces');

/** How long a removed space, and the repository Hexis kept for it, stay in the bin. */
export const SPACE_BIN_KEEPS_MS = 30 * 24 * 60 * 60_000;

/** How often the bin is emptied of what has been in it long enough. */
export const SPACE_BIN_EVERY_MS = 24 * 60 * 60_000;

/** The first look after a start: soon, so a deployment that restarts every day still empties its bin. */
const SPACE_BIN_FIRST_AFTER_MS = 10 * 60_000;

export interface SpaceBinDeps {
  spaces: Pick<ISpaceStore, 'list' | 'removedBefore' | 'purge'>;
  repositories: Pick<IRepositoryStore, 'byId' | 'remove'>;
  registry: Pick<IRepositoryRegistry, 'changed'>;
  /** Run `fn` in one database transaction. */
  transact: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  /** The repository's folders on this deployment's disk. */
  folders: IRepositoryFolders;
  /** The spaces are gone for good: what they kept outside the database and git goes too. Never throws. Absent: they kept nothing there. */
  filesGone?: (spaceIds: readonly string[]) => Promise<void>;
  /** The time now. Default: the clock. */
  now?: () => Date;
}

/**
 * What becomes of a removed space, and of a repository no space uses any more.
 *
 * A removed space keeps its row for a while (the bin). A mirror leaves at
 * once: its repository is on its host, so nothing here is the only copy. A
 * space kept by Hexis stays in the bin for 30 days, and is then deleted with
 * its repository.
 *
 * {@link discardRepository} is the one way a repository leaves this
 * deployment. Nothing is ever done on a git host.
 */
export class SpaceBin {
  constructor(private readonly deps: SpaceBinDeps) {}

  /**
   * Take a repository off this deployment: its row, the removed spaces that
   * still name it, and its folders on disk. The repository on a git host is
   * not touched. Refuses the first repository, and one a live space uses.
   * Answers whether a repository was there.
   *
   * The folders go inside the transaction that removes the rows. When they
   * cannot be removed the rows stay, so the same call can be made again.
   */
  async discardRepository(repositoryId: string): Promise<boolean> {
    const repository = await this.deps.repositories.byId(repositoryId);
    if (!repository) return false;
    if (isFirstRepository(repository)) {
      throw new SpaceRefusedError('The repository the deployment was set up with cannot be removed.', 400, 'repository-primary-reserved');
    }
    const named = (await this.deps.spaces.list({ includeDeleted: true })).filter((space) => space.repositoryId === repository.id);
    const live = named.find((space) => !space.deletedAt);
    if (live) {
      throw new SpaceRefusedError(`The space "${live.name}" still uses this repository.`, 409, 'repository-in-use');
    }
    await this.deps.transact(async (tx) => {
      for (const space of named) await this.deps.spaces.purge(space.id, tx);
      // Refuses when a space made meanwhile, or a waiting change, names the repository: nothing has gone then.
      await this.deps.repositories.remove(repository.id, tx);
      await this.deps.folders.remove(repository.key);
    });
    await this.deps.filesGone?.(named.map((space) => space.id));
    // Every server-worker forgets it: its address, its credential, its default branch.
    await this.deps.registry.changed();
    log.info(`the repository "${repository.key}" was taken off this deployment, with its folders on disk`);
    return true;
  }

  /**
   * A space was removed just now. A mirror leaves at once: the space, its
   * nodes, and its repository here when no other space uses it. A space kept
   * by Hexis stays in the bin until {@link empty} finds it old enough.
   */
  async spaceRemoved(space: SpaceRecord, repository: RepositoryRecord | null): Promise<void> {
    if (repository?.source !== 'external' || isFirstRepository(repository)) return;
    await this.deleteForGood(space, repository);
  }

  /** Delete for good every space that has been in the bin long enough. One that fails does not stop the others. */
  async empty(signal?: AbortSignal): Promise<void> {
    const now = this.deps.now?.() ?? new Date();
    const old = await this.deps.spaces.removedBefore(new Date(now.getTime() - SPACE_BIN_KEEPS_MS));
    for (const space of old) {
      if (signal?.aborted) return;
      try {
        const repository = space.repositoryId ? await this.deps.repositories.byId(space.repositoryId) : null;
        await this.deleteForGood(space, repository);
      } catch (err) {
        log.error(`the removed space "${space.name}" could not be deleted; tried again at the next look:`, { err });
      }
    }
  }

  /** The removed space, and its repository when it is not the first one and no live space uses it. */
  private async deleteForGood(space: SpaceRecord, repository: RepositoryRecord | null): Promise<void> {
    if (repository && !isFirstRepository(repository)) {
      const usedByLive = (await this.deps.spaces.list()).some((other) => other.repositoryId === repository.id);
      if (!usedByLive) {
        // Takes the space with it, and every other removed space of the repository.
        await this.discardRepository(repository.id);
        return;
      }
    }
    await this.deps.spaces.purge(space.id);
    await this.deps.filesGone?.([space.id]);
  }

  /** The jobs this declares: emptying the bin, once a day, by one server-worker at a time. */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'space-bin-empty',
        runs: 'once',
        everyMs: SPACE_BIN_EVERY_MS,
        firstAfterMs: SPACE_BIN_FIRST_AFTER_MS,
        run: (signal) => this.empty(signal),
      },
    ];
  }
}
