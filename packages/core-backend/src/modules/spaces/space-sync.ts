import type { BranchSyncOutcome } from '@bevel-software/platform-shared';
import type { JobDeclaration } from '../../contracts/state/index.js';
import { logger } from '../../shared/logging.js';
import { branchRefFor } from '../../shared/workspace-id.js';
import type { IRepositoryStore, RepositoryRecord, RepositorySyncErrorKind } from '../repositories/index.js';
import { classifyGitFailure } from '../../shared/git-failure.js';
import { SpaceRefusedError } from './space-names.js';
import type { SpaceSummary, SpacesService } from './spaces.service.js';

const log = logger('space-sync');

/** How often a repository edited on both sides is looked at for commits made on its host. */
export const SPACE_SYNC_EVERY_MS = 5 * 60_000;

export interface SpaceSyncDeps {
  repositories: Pick<IRepositoryStore, 'list' | 'byKey' | 'recordSync'>;
  spaces: Pick<SpacesService, 'get' | 'list'>;
  /** Bring one branch (by reference) up to its remote, as "Sync" has always done for a branch. */
  syncBranch: (branchRef: string) => Promise<BranchSyncOutcome | undefined>;
  /** Bring the nodes of the repository's spaces up to its default branch. */
  project: (repositoryKey: string) => Promise<unknown>;
  /** Bring the pull requests that mirror the repository's change requests along, after each exchange. Absent: none are mirrored. */
  mirrorChangeRequests?: (repository: RepositoryRecord) => Promise<void>;
}

/**
 * The exchange between a repository and its host, per repository: "Sync now"
 * on a space, and the check every five minutes of the repositories that are
 * edited on both sides. Each run records how it went on the repository's row,
 * which is what a space shows as its sync line.
 */
export class SpaceSync {
  constructor(private readonly deps: SpaceSyncDeps) {}

  /** "Sync now": the space's repository, now. Answers the space with the new sync line. */
  async syncSpace(spaceId: string): Promise<SpaceSummary> {
    const space = await this.deps.spaces.get(spaceId);
    if (!space) throw new SpaceRefusedError('There is no such space.', 404, 'space-not-found');
    if (space.repositoryKey === null) {
      throw new SpaceRefusedError('This space is kept in the database only: there is nothing to sync.', 409, 'space-has-no-repository');
    }
    await this.syncRepository(space.repositoryKey);
    return (await this.deps.spaces.get(spaceId))!;
  }

  /** Bring the repository's default branch up to its host, record how it went, and bring its nodes along. */
  async syncRepository(repositoryKey: string): Promise<void> {
    const repository = await this.deps.repositories.byKey(repositoryKey);
    if (!repository) return;
    await this.exchange(repository);
  }

  private async exchange(repository: RepositoryRecord): Promise<void> {
    let outcome: BranchSyncOutcome | undefined;
    let failure: string | null = null;
    try {
      outcome = await this.deps.syncBranch(branchRefFor(repository.key, repository.defaultBranch));
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    if (outcome?.outcome === 'updated' || outcome?.outcome === 'up-to-date') {
      await this.deps.repositories.recordSync(repository.id, { commit: outcome.to, error: null });
    } else {
      const said = failure ?? (outcome?.outcome === 'error' ? outcome.error : null);
      // What git said, and which files conflict, are for the log: everyone who
      // may open the space reads the recorded sentence.
      if (said !== null) log.warn(`the repository "${repository.key}" could not be brought up to its host: ${said}`);
      if (outcome?.outcome === 'conflict') log.warn(`the repository "${repository.key}" conflicts with its host in: ${outcome.conflictedPaths.join(', ') || 'no file named'}: ${outcome.error}`);
      await this.deps.repositories.recordSync(repository.id, {
        error: said !== null ? sentenceOfFailure(said) : problemOf(outcome, repository.defaultBranch),
        errorKind: said !== null ? kindOfFailure(said) : kindOf(outcome),
      });
    }
    // Whatever the exchange came to: the nodes follow what the branch holds now.
    await this.deps.project(repository.key).catch((err: unknown) => {
      log.warn(`the nodes of the repository "${repository.key}" could not be brought up to date:`, { err });
    });
    // After the branch is up to its host: a pull request merged there is read with its merge already here.
    await this.deps.mirrorChangeRequests?.(repository).catch((err: unknown) => {
      log.warn(`the pull requests of the repository "${repository.key}" could not be brought up to date:`, { err });
    });
  }

  /**
   * The check every five minutes: each repository edited on both sides that
   * a space shows. One no space uses any more is left alone. One that fails
   * does not stop the others.
   */
  async checkAll(signal?: AbortSignal): Promise<void> {
    const shown = new Set((await this.deps.spaces.list()).map((space) => space.repositoryKey));
    for (const repository of await this.deps.repositories.list()) {
      if (signal?.aborted) return;
      if (repository.source !== 'external' || repository.syncDirection !== 'both' || !shown.has(repository.key)) continue;
      await this.exchange(repository).catch((err: unknown) => {
        log.warn(`the check of the repository "${repository.key}" failed:`, { err });
      });
    }
  }

  /** The jobs this declares: the check, by one server-worker at a time. */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'space-repositories-check',
        runs: 'once',
        everyMs: SPACE_SYNC_EVERY_MS,
        firstAfterMs: SPACE_SYNC_EVERY_MS,
        run: (signal) => this.checkAll(signal),
      },
    ];
  }
}

/** Why git failed, by the one classifier of what a git host says. */
function kindOfFailure(text: string): RepositorySyncErrorKind {
  const { kind } = classifyGitFailure(text);
  if (kind === 'credentials-rejected' || kind === 'write-refused') return 'credentials';
  if (kind === 'unreachable') return 'unreachable';
  return 'other';
}

/** The failure as a fixed sentence: what git said can name this server's folders. */
function sentenceOfFailure(text: string): string {
  const { kind, cause } = classifyGitFailure(text);
  return kind === 'unknown' || kind === 'step-failed'
    ? 'The repository could not be brought up to date. The server log has the full error.'
    : cause;
}

function kindOf(outcome: BranchSyncOutcome | undefined): RepositorySyncErrorKind {
  switch (outcome?.outcome) {
    case 'conflict':
      return outcome.conflictedPaths.length > 0 ? 'conflict' : 'other';
    case 'remote-gone':
      return 'branch-gone';
    default:
      return 'other';
  }
}

function problemOf(outcome: BranchSyncOutcome | undefined, branch: string): string {
  switch (outcome?.outcome) {
    case 'conflict':
      // With no file named, the host refused what was pushed.
      return outcome.conflictedPaths.length > 0
        ? 'Changes made here and in the repository touch the same files.'
        : 'The repository refused the changes made here. A branch protection rule or a hook may be the reason. The server log has what it said.';
    case 'remote-gone':
      return `The branch "${branch}" is no longer in the repository.`;
    default:
      return `The branch "${branch}" is not open on this server yet. It is opened at the next start or the next read.`;
  }
}
