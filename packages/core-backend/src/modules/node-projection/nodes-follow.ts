import { logger } from '../../shared/logging.js';

const log = logger('node-projection');

/** Every repository, where a caller cannot say which one moved. */
const ALL = Symbol('every repository');
type Target = string | typeof ALL;

export interface NodesFollowDeps {
  /** Bring the nodes of one repository's spaces up to its default branch. */
  projectRepository: (repositoryKey: string) => Promise<unknown>;
  /** Bring the nodes of every space up to its repository. */
  projectAll: () => Promise<unknown>;
  /** Run before a read of every repository: what makes a repository that is new here readable. */
  beforeAll?: () => Promise<unknown>;
}

/**
 * Keeps the nodes behind the default branches as they move.
 *
 * A commit, a merge, a pull and a sync each say "this repository's default
 * branch moved", often several times within a second. One read runs at a
 * time. Whatever is reported during a read is read once more after it, each
 * repository once, so a burst of saves costs two reads and never leaves the
 * nodes behind the last commit.
 */
export class NodesFollow {
  // eslint-disable-next-line bevel/no-worker-local-state -- this worker's own reads still to make; each worker is told of the changes it made
  private readonly wanted = new Set<Target>();
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: NodesFollowDeps) {}

  /** The default branch of this repository moved. */
  repositoryMoved(repositoryKey: string): void {
    this.want(repositoryKey);
  }

  /** The spaces were read anew: any repository may be new, changed or gone. */
  spacesChanged(): void {
    this.want(ALL);
  }

  /** No further read; the one in flight is waited for. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.wanted.clear();
    await this.running;
  }

  /** Resolves once nothing is wanted and nothing runs. */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  private want(target: Target): void {
    if (this.stopped) return;
    this.wanted.add(target);
    this.start();
  }

  private start(): void {
    this.running ??= this.drain().finally(() => {
      this.running = null;
      // What was asked for after the read's last look and before this line has no reader yet.
      if (this.wanted.size > 0 && !this.stopped) this.start();
    });
  }

  private async drain(): Promise<void> {
    while (this.wanted.size > 0 && !this.stopped) {
      const all = this.wanted.has(ALL);
      const keys = [...this.wanted].filter((target): target is string => target !== ALL);
      this.wanted.clear();
      try {
        if (all) {
          await this.deps.beforeAll?.();
          if (!this.stopped) await this.deps.projectAll();
        } else {
          for (const key of keys) {
            if (this.stopped) return;
            // Each on its own: one repository that cannot be read keeps no other waiting.
            await this.deps.projectRepository(key).catch((err: unknown) => log.warn(`the nodes could not be brought up to the repository "${key}":`, { err }));
          }
        }
      } catch (err) {
        log.warn('the nodes could not be brought up to the repositories:', { err });
      }
    }
  }
}
