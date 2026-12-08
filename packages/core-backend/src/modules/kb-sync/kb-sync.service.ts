import type { BranchSyncOutcome } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';

const log = logger('sync');
import { sanitizeError } from '../version-control/index.js';
import type {
  IKbSyncService,
  LastSync,
  SyncRequest,
  SyncResult,
  SyncStorePort,
  SyncVersionControlPort,
  SyncWorkspacePort,
} from './kb-sync.interface.js';

/**
 * Runs remote syncs one at a time and folds everything that arrives
 * mid-run into ONE follow-up.
 *
 * Why coalesce: a git host fires several hooks for one event — Azure DevOps
 * sends a push, a PR-updated and a PR-merged within a second of each other —
 * and each would otherwise queue behind the workspace mutex to pull the same
 * tree again. The follow-up pulls the union of every request that arrived
 * during the run (an "all" absorbs the rest).
 *
 * But each caller is answered for the branches IT asked about. The endpoint
 * promises to fail exactly when the caller's branch is not in sync; a hook
 * for branch A answered with branch B's conflict would fail the wrong
 * subscription — and a host that disables subscriptions after repeated
 * failures would disable the wrong one.
 *
 * Branches are pulled sequentially. N is small (only cloned branches count),
 * the per-clone mutex serialises them anyway, and one slow origin round-trip
 * at a time keeps the process calm during a burst.
 */
export class KbSyncService implements IKbSyncService {
  private inFlight: Promise<unknown> | null = null;
  /** Everyone who arrived mid-run, each with what they asked for. */
  private waiters: Array<{
    branches: string[] | 'all';
    by: string | undefined;
    resolve: (r: SyncResult) => void;
    reject: (e: unknown) => void;
  }> = [];
  private last: LastSync | null = null;

  constructor(
    private readonly versionControl: SyncVersionControlPort,
    private readonly workspaces: SyncWorkspacePort,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The branches with no checkout; none until told (a deployment that holds no branch that way is never told). */
  private store: SyncStorePort | null = null;

  /** A sync also brings the branches held with no checkout up to the remote (`StoreBranchSync`). */
  syncBranchesWithoutCheckoutWith(store: SyncStorePort): void {
    this.store = store;
  }

  lastSync(): LastSync | null {
    return this.last;
  }

  sync(request: SyncRequest): Promise<SyncResult> {
    if (!this.inFlight) return this.start(request);
    return new Promise<SyncResult>((resolve, reject) => {
      // Copied on entry: the caller keeps its array, and a caller that reuses
      // or edits it before the follow-up runs must not change what is pulled
      // or what it is answered for.
      const branches = request.branches === 'all' ? 'all' : [...request.branches];
      this.waiters.push({ branches, by: request.by, resolve, reject });
    });
  }

  private start(request: SyncRequest): Promise<SyncResult> {
    const run = this.run(request);
    this.inFlight = run.catch(() => undefined).finally(() => {
      this.inFlight = null;
      this.drain();
    });
    return run;
  }

  /**
   * Run ONE follow-up for everyone who arrived during the last run: the union
   * of their branches, then each waiter answered from its own share of the
   * result — never from another caller's branches.
   */
  private drain(): void {
    if (this.waiters.length === 0) return;
    const waiters = this.waiters;
    this.waiters = [];

    const union = new Set<string>();
    let all = false;
    const by = new Set<string>();
    for (const w of waiters) {
      if (w.branches === 'all') all = true;
      else for (const b of w.branches) union.add(b);
      if (w.by) by.add(w.by);
    }
    const request: SyncRequest = {
      branches: all ? 'all' : [...union],
      by: by.size > 0 ? [...by].join(', ') : undefined,
    };
    this.start(request).then(
      (result) => {
        for (const w of waiters) w.resolve(KbSyncService.subsetFor(result, w.branches));
      },
      (err) => {
        for (const w of waiters) w.reject(err);
      },
    );
  }

  /** The part of a union run that answers one caller: its branches, and its status over them. */
  private static subsetFor(result: SyncResult, branches: string[] | 'all'): SyncResult {
    if (branches === 'all') return result;
    const wanted = new Set(branches);
    const results = result.results.filter((r) => wanted.has(r.branch));
    return {
      status: KbSyncService.statusOf(results),
      results,
      changeRequests: result.changeRequests,
    };
  }

  private static statusOf(results: BranchSyncOutcome[]): SyncResult['status'] {
    const clean = results.every(
      (r) =>
        r.outcome === 'updated' ||
        r.outcome === 'up-to-date' ||
        r.outcome === 'not-cloned' ||
        r.outcome === 'remote-gone',
    );
    return clean ? 'synced' : 'partial';
  }

  private async run(request: SyncRequest): Promise<SyncResult> {
    const known = await this.workspaces.listClonedWorkspaces();
    const byBranch = new Map(known.map((w) => [w.branch, w.id]));

    const targets: Array<{ branch: string; id: string | null }> =
      request.branches === 'all'
        ? known.map((w) => ({ branch: w.branch, id: w.id }))
        : request.branches.map((branch) => ({ branch, id: byBranch.get(branch) ?? null }));

    const unreadable = new Map(known.filter((w) => w.unreadable).map((w) => [w.branch, w.unreadable!]));

    const results: BranchSyncOutcome[] = [];
    for (const { branch, id } of targets) {
      if (id === null) {
        results.push({ branch, outcome: 'not-cloned' });
        continue;
      }
      const cannotRead = unreadable.get(branch);
      if (cannotRead) {
        results.push({ branch, outcome: 'error', error: cannotRead });
        continue;
      }
      let outcome: BranchSyncOutcome;
      try {
        outcome = await this.versionControl.syncWorkspaceFromRemote(id);
      } catch (err) {
        // The version-control sync step promises outcomes, not throws — but one broken
        // clone must never take the other branches, the sweep, or every
        // coalesced caller down with it, so the promise is enforced here too.
        const message = sanitizeError(err);
        log.error(`unexpected failure syncing "${branch}": ${message}`);
        outcome = { branch, outcome: 'error', error: message };
      }
      results.push(outcome);
      if (outcome.outcome === 'remote-gone') {
        // The host deleted the branch. Left in place, the stale clone would
        // fail its fetch on every following full sync — and a webhook host
        // disables a subscription that keeps failing. The version-control service retires it
        // under the branch-lifecycle lock, after asking origin again, so a
        // branch recreated since the pull keeps its clone. Best-effort.
        try {
          const removed = await this.versionControl.retireRemoteGoneClone(id);
          if (removed) log.info(`removed the clone of "${branch}" — deleted on the host`);
          else log.info(`kept the clone of "${branch}" — it is back on the host, or already gone`);
        } catch (err) {
          log.warn(`could not remove the clone of "${branch}":`, { detail: sanitizeError(err) });
        }
      }
    }

    // The branches with no checkout: one fetch brings them all to the
    // remote's commits, and a draft that holds commits not pushed yet is
    // brought together with what was pushed there. Asked for the branches
    // that have no clone here (a clone was pulled above), or for all.
    const notCloned = results.filter((r) => r.outcome === 'not-cloned').map((r) => r.branch);
    if (this.store && (request.branches === 'all' || notCloned.length > 0)) {
      const answered = await this.store.sync(request.branches === 'all' ? 'all' : notCloned).catch((err: unknown) => {
        // A failure, never "not here": each branch asked about by name answers an error, and the sync is partial.
        // A sync of every branch names none of them, so there this failure is in the log only.
        const error = sanitizeError(err);
        log.warn('the branches with no checkout could not be synced:', { detail: error });
        return notCloned.map((branch): BranchSyncOutcome => ({ branch, outcome: 'error', error }));
      });
      for (const outcome of answered) {
        const at = results.findIndex((r) => r.branch === outcome.branch);
        // A clone's own answer stands: it was pulled, and says how that went.
        if (at < 0) results.push(outcome);
        else if (results[at]!.outcome === 'not-cloned') results[at] = outcome;
      }
    }

    // The host may have deleted a branch (an ADO PR completed with "delete
    // source branch"); the existing sweep closes the Hexis request that
    // pointed at it. Best-effort — it fails safe by closing nothing.
    let closedDeletedBranch = 0;
    try {
      closedDeletedBranch = await this.versionControl.closeChangeRequestsWithDeletedBranches();
    } catch (err) {
      log.warn('deleted-branch sweep failed:', { err });
    }
    // Then the tidy-up boot runs too: empty open requests closed, leftover
    // branches of merged requests removed. Detached: it can take a while on a
    // large repository, and the sync (often a webhook with a short timeout)
    // must not wait on it. It never throws; the catch is for a mock or a
    // future change that does.
    void this.versionControl.tidyAfterSweep().catch((err: unknown) => log.warn('post-sync tidy-up failed:', { err }));

    const result: SyncResult = {
      status: KbSyncService.statusOf(results),
      results,
      changeRequests: { closedDeletedBranch },
    };
    this.last = {
      at: this.now(),
      by: request.by ?? 'unknown',
      status: result.status,
      results: [...results],
    };
    return result;
  }
}
