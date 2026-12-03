import type { BranchSyncOutcome } from '@bevel-software/platform-shared';
import type { IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import type { DraftMirror } from './draft-mirror.js';

const log = logger('sync');

export interface StoreBranchSyncOptions {
  runner: IGitRunner;
  /** The shared repository (`KbRepository.dir`). */
  repoDir: string;
  /** Fetch every branch of the remote into the shared repository now, whatever its last fetch; false when the remote was not reached. */
  fetch(): Promise<boolean>;
  /** The draft mirror, when it is on: the drafts ahead here are brought together with the remote. */
  mirror: Pick<DraftMirror, 'meetRemote'> | null;
  /** A branch with no checkout now reads at another commit: its open pages are told. */
  moved?(branch: string): void;
}

/** How many branches one sync tells of: past it, a page refreshes when it is next opened. */
const ANNOUNCE_CAP = 200;

/**
 * The remote sync (`POST /api/sync`, a git host's webhook) for the branches
 * held in the shared repository with NO checkout. A checkout is pulled, each
 * on its own; these have nothing to pull into. What a sync does for them:
 *
 * - One fetch of every branch, now, so a draft someone pushed to on the
 *   remote reads at their commit without waiting for the next poll.
 * - With the mirror on, the drafts that are AHEAD here (commits not pushed
 *   yet) are left out of that fetch, so they are brought together with the
 *   remote one by one (`DraftMirror.meetRemote`): pushed, or merged with what
 *   was pushed there and then pushed. Two sides that conflict are answered as
 *   a conflict, with the files; the draft keeps what it holds here.
 *
 * This is what keeps a deployment whose repository other people push to
 * whole: its webhook says "the remote moved", and every branch here is
 * brought up to it then, not when it next happens to be read.
 */
export class StoreBranchSync {
  constructor(private readonly opts: StoreBranchSyncOptions) {}

  /**
   * Sync the branches named, or every one. Answers for each NAMED branch the
   * repository holds (a branch it does not hold gets no answer: it is not
   * here); for `'all'`, only for the drafts that could not be brought
   * together with the remote. Never throws.
   */
  async sync(branches: readonly string[] | 'all'): Promise<BranchSyncOutcome[]> {
    const named = branches === 'all' ? [] : [...new Set(branches)];
    try {
      const before = await this.tips();
      if (!(await this.opts.fetch())) {
        return named
          .filter((branch) => before.has(branch))
          .map((branch) => ({ branch, outcome: 'error', error: 'the remote could not be reached; the branch is as it was' }));
      }
      const met = this.opts.mirror ? await this.opts.mirror.meetRemote(branches === 'all' ? null : named) : null;
      const after = await this.tips();

      let told = 0;
      for (const [branch, tip] of after) {
        if (before.get(branch) === tip || told >= ANNOUNCE_CAP) continue;
        told += 1;
        try {
          this.opts.moved?.(branch);
        } catch (err) {
          log.warn(`"${branch}" moved, but its open pages could not be told:`, { err });
        }
      }

      const conflict = (branch: string): BranchSyncOutcome => {
        const paths = [...(met?.conflicts.get(branch) ?? [])];
        return {
          branch,
          outcome: 'conflict',
          conflictedPaths: paths,
          error:
            paths.length > 0
              ? `"${branch}" holds changes here that conflict with what was pushed to it on the remote, in ${paths.join(', ')}. It is not pushed until they are settled.`
              : `"${branch}" could not be pushed to the remote, which refused it. It is not pushed until that is settled.`,
        };
      };
      if (branches === 'all') return (met?.stuck ?? []).map(conflict);
      const outcomes: BranchSyncOutcome[] = [];
      for (const branch of named) {
        const from = before.get(branch) ?? null;
        const to = after.get(branch) ?? null;
        if (met?.stuck.includes(branch)) outcomes.push(conflict(branch));
        else if (to === null && from !== null) outcomes.push({ branch, outcome: 'remote-gone' });
        else if (to === null) continue;
        else if (to === from) outcomes.push({ branch, outcome: 'up-to-date', to });
        else outcomes.push({ branch, outcome: 'updated', from, to });
      }
      return outcomes;
    } catch (err) {
      const error = err instanceof Error ? err.message.split('\n')[0]! : String(err);
      // Nothing is answered: the branches stay "not here" for the caller, as
      // on a deployment with no shared repository. A webhook's host turns a
      // subscription off after repeated failures, and this is not one of its branch's.
      log.warn('the branches with no checkout could not be synced:', { detail: error });
      return [];
    }
  }

  /** Every branch the repository holds of the remote, and the commit it reads at. */
  private async tips(): Promise<Map<string, string>> {
    const prefix = 'refs/remotes/origin/';
    const { stdout } = await this.opts.runner.run(this.opts.repoDir, ['for-each-ref', '--format=%(objectname) %(refname)', prefix]);
    const tips = new Map<string, string>();
    for (const line of stdout.split('\n')) {
      const space = line.indexOf(' ');
      if (space <= 0) continue;
      const name = line.slice(space + 1).trim();
      if (name.startsWith(prefix) && name !== `${prefix}HEAD`) tips.set(name.slice(prefix.length), line.slice(0, space));
    }
    return tips;
  }
}
