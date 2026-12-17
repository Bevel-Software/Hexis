import type { ISignal } from '../../contracts/state/index.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import { logger } from '../../shared/logging.js';
import {
  resolveSpacePath,
  spaceHolding,
  spacePathOf,
  type DefaultBranches,
  type SpaceAddress,
  type SpaceView,
} from './space-paths.js';
import type { ISpaceStore, SpaceApp } from './spaces.contract.js';

const log = logger('spaces');

/**
 * The spaces of a deployment as every request needs them: read without
 * waiting, and the same on every server-worker.
 *
 * The tables are the truth. This keeps a copy per server-worker, read again
 * whenever any worker says a space or a repository changed ({@link changed})
 * and when word of a change may have been missed. Path resolution
 * (`space-paths.ts`) is answered from the copy.
 */
export interface ISpaceDirectory {
  /** Read the tables. Awaited once at boot, before anything asks. */
  load(): Promise<void>;
  /** Every live space, by name; of one app when asked. */
  spaces(app?: SpaceApp): readonly SpaceView[];
  byId(id: string): SpaceView | null;
  /** Where the space path `path` leads on `branch`. See `resolveSpacePath`. */
  resolve(branch: string, path: string): SpaceAddress;
  /** The space path of a repository path; null when no space holds it. See `spacePathOf`. */
  spacePathOf(repositoryKey: string, path: string): string | null;
  /** The space of a repository that holds a repository path, if one does. */
  spaceHolding(repositoryKey: string, path: string): SpaceView | null;
  /** Say that a space or a repository changed: this worker reads now, the others as soon as they hear. */
  changed(): Promise<void>;
  /** Be told after every read of the tables, on this worker. Answers how to stop. */
  onLoaded(listener: () => void): () => void;
}

export interface SpaceDirectoryOptions {
  spaces: Pick<ISpaceStore, 'list'>;
  /** Every repository's id and key, the first repository included. */
  repositories: { list(): Promise<ReadonlyArray<{ id: string; key: string }>> };
  /** Which branch is the default, per repository: the knowledge-base context. */
  defaults: DefaultBranches;
  /** The deployment's signal, so a change made through one server-worker reaches the others. Default: this process only. */
  signal?: ISignal;
}

export class SpaceDirectory implements ISpaceDirectory {
  private views: readonly SpaceView[] = [];
  // eslint-disable-next-line bevel/no-worker-local-state -- callbacks into this worker's own services
  private readonly listeners = new Set<() => void>();
  private readonly relay: InvalidationRelay<null>;
  /** The read in flight, so that two calls at once make one. */
  private loading: Promise<void> | null = null;

  constructor(private readonly opts: SpaceDirectoryOptions) {
    const reload = () => {
      void this.load().catch((err: unknown) => log.error('could not read the spaces again after a change:', { err }));
    };
    this.relay = new InvalidationRelay<null>(opts.signal, { name: 'spaces-changed' }, reload, reload);
  }

  load(): Promise<void> {
    this.loading ??= this.read().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async read(): Promise<void> {
    const [records, repositories] = await Promise.all([this.opts.spaces.list(), this.opts.repositories.list()]);
    const keyOf = new Map(repositories.map((repository) => [repository.id, repository.key]));
    const views: SpaceView[] = [];
    for (const record of records) {
      const repositoryKey = record.repositoryId === null ? null : (keyOf.get(record.repositoryId) ?? null);
      if (record.repositoryId !== null && repositoryKey === null) {
        // The store refuses to remove a repository a space still names, so this is a row read between two writes.
        log.warn(`the space "${record.name}" names a repository that is not there; it is left out until the next read`);
        continue;
      }
      views.push({
        id: record.id,
        app: record.app,
        name: record.name,
        kind: record.kind,
        ownerUserId: record.ownerUserId,
        repositoryKey,
        folder: record.folder,
        formerNames: record.formerNames,
      });
    }
    this.views = views;
    for (const listener of this.listeners) listener();
  }

  spaces(app?: SpaceApp): readonly SpaceView[] {
    return app ? this.views.filter((space) => space.app === app) : this.views;
  }

  byId(id: string): SpaceView | null {
    return this.views.find((space) => space.id === id) ?? null;
  }

  resolve(branch: string, path: string): SpaceAddress {
    return resolveSpacePath(this.views, this.opts.defaults, branch, path);
  }

  spacePathOf(repositoryKey: string, path: string): string | null {
    return spacePathOf(this.views, repositoryKey, path);
  }

  spaceHolding(repositoryKey: string, path: string): SpaceView | null {
    return spaceHolding(this.views, repositoryKey, path);
  }

  async changed(): Promise<void> {
    await this.load();
    this.relay.announce(null);
  }

  onLoaded(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}
