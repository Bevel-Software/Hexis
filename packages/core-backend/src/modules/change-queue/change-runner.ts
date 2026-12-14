import fs from 'node:fs/promises';
import path from 'node:path';
import type { JobDeclaration } from '../../contracts/state/index.js';
import { logger } from '../../shared/logging.js';
import type { ChangeQueueEntry, ChangeQueueItem, IChangeQueue } from './change-queue.contract.js';

const log = logger('change-runner');

/** How often the queue is looked at when nobody woke the runner: what a crash or another server-worker left. */
export const CHANGE_RUNNER_EVERY_MS = 60_000;

/**
 * A claim older than this is a stopped process's. An entry is applied in
 * well under a second; a push that keeps being refused gives up long before.
 * It is also how long git waits behind an entry a restart caught mid-apply
 * (the nodes are right all along), so it is kept short. A live runner that
 * is slower than this loses its claim and commits nothing (`holds`).
 */
const STALE_CLAIM_MS = 2 * 60_000;

/** The entry this runner took is no longer its own. */
class ClaimLost extends Error {}

/** An entry is tried this many times in a row before it is left `failed`, holding its place. */
const ATTEMPTS = 3;

export interface ChangeRunnerDeps {
  queue: IChangeQueue;
  /** The folder the branch of this workspace is checked out in, made when it is not there. */
  checkoutDir: (entry: ChangeQueueEntry) => Promise<string>;
  /**
   * Commit the paths the entry changed, as its author, and push. Answers the
   * commit, or null when the working tree held nothing new.
   */
  commit: (entry: ChangeQueueEntry, paths: string[]) => Promise<string | null>;
  /**
   * The bytes an entry's file names by blob id: a file that is not text has
   * them in the repository's objects, not in the entry (D29).
   */
  bytes: (entry: ChangeQueueEntry, blobId: string) => Promise<Buffer>;
  /**
   * Whether this runner applies the workspace's entries. A draft's are its
   * saves, which the bundler commits together where they wait: the runner
   * leaves them alone. Absent: every workspace is the runner's.
   */
  handles?: (workspaceId: string) => boolean;
  /** Told after an entry's commit: what follows the branch (the nodes' commit pointer) moves with it. */
  committed?: (entry: ChangeQueueEntry, commit: string) => Promise<void>;
}

/**
 * Brings git in step with the nodes (build note 22).
 *
 * A change made in Hexis is already in the nodes when its queue entry
 * exists. This takes each workspace's entries in the order they were queued,
 * puts each one's files into the branch's working tree, commits them as the
 * entry's author and pushes. One entry of a workspace at a time, on whichever
 * server-worker claims it (`IChangeQueue.claimNext`).
 *
 * An attempt that breaks is tried again; after {@link ATTEMPTS} in a row the
 * entry stays `failed` and holds its place, so nothing later is committed
 * over a change that is missing. That is said in the log, for a person. The
 * slow look puts it back for another round each time, so a cause that
 * passes (a commit that was refused, a host that was away) does not stop
 * the workspace's git for good.
 */
export class ChangeRunner {
  // eslint-disable-next-line bevel/no-worker-local-state -- the drains this worker has running; another worker's are its own, and the queue's claim keeps them apart
  private readonly draining = new Map<string, Promise<void>>();
  // eslint-disable-next-line bevel/no-worker-local-state -- the drains of this worker that were asked for while running; the queue is the shared state
  private readonly again = new Set<string>();

  constructor(private readonly deps: ChangeRunnerDeps) {}

  /** A change was queued for this workspace: take it now. Never throws. */
  wake(workspaceId: string): void {
    void this.drain(workspaceId);
  }

  /** Apply the workspace's waiting entries, in order, until none is left or one fails for good. */
  drain(workspaceId: string): Promise<void> {
    if (this.deps.handles && !this.deps.handles(workspaceId)) return Promise.resolve();
    const running = this.draining.get(workspaceId);
    if (running) {
      // The running drain may already have found the queue empty: it looks once more before it ends.
      this.again.add(workspaceId);
      return running;
    }
    const run = (async () => {
      do {
        this.again.delete(workspaceId);
        await this.drainNow(workspaceId).catch((err: unknown) => log.error(`the queue of workspace=${workspaceId} could not be read:`, { err }));
      } while (this.again.has(workspaceId));
    })().finally(() => this.draining.delete(workspaceId));
    this.draining.set(workspaceId, run);
    return run;
  }

  private async drainNow(workspaceId: string): Promise<void> {
    for (;;) {
      const entry = await this.deps.queue.claimNext(workspaceId);
      if (!entry) return;
      try {
        const commit = await this.apply(entry);
        await this.deps.queue.markApplied(entry.id, { commitSha: commit });
        if (commit) await this.deps.committed?.(entry, commit);
      } catch (err) {
        if (err instanceof ClaimLost) {
          // Nothing is settled: the entry is another runner's now, and so is what follows it.
          log.warn(`change ${entry.id} of workspace=${workspaceId} was taken over by another runner; left to it.`);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await this.deps.queue.markFailed(entry.id, message);
        if (entry.attempts + 1 >= ATTEMPTS) {
          log.error(`change ${entry.id} of workspace=${workspaceId} could not be committed after ${ATTEMPTS} attempts; later changes wait behind it:`, { err });
          return;
        }
        log.warn(`change ${entry.id} of workspace=${workspaceId} could not be committed; trying again:`, { err });
        await this.deps.queue.requeue(entry.id);
      }
    }
  }

  /** Put the entry's files into the working tree and commit them. */
  private async apply(entry: ChangeQueueEntry): Promise<string | null> {
    const dir = await this.deps.checkoutDir(entry);
    const at = (repoPath: string): string => path.join(dir, ...repoPath.split('/'));
    const touched: string[] = [];
    for (const item of await this.deps.queue.itemsOf(entry.id)) {
      await this.put(entry, item, at);
      touched.push(item.path, ...(item.newPath ? [item.newPath] : []));
    }
    if (touched.length === 0) return null;
    // Still this runner's, asked just before the commit: an entry taken back
    // from a runner that was thought gone is the other runner's to commit.
    if (!(await this.deps.queue.holds(entry))) throw new ClaimLost();
    return this.deps.commit(entry, touched);
  }

  private async put(entry: ChangeQueueEntry, item: ChangeQueueItem, at: (repoPath: string) => string): Promise<void> {
    if (item.operation === 'write') {
      await fs.mkdir(path.dirname(at(item.path)), { recursive: true });
      // The text rides in the entry; a file that is not text is named by its blob.
      const bytes = item.content == null && item.blobId ? await this.deps.bytes(entry, item.blobId) : Buffer.from(item.content ?? '', 'utf-8');
      await fs.writeFile(at(item.path), bytes);
      return;
    }
    if (item.operation === 'delete') {
      await fs.rm(at(item.path), { recursive: true, force: true });
      return;
    }
    // A move. Already where it goes (an attempt that broke after this): nothing to do.
    const from = at(item.path);
    const to = at(item.newPath!);
    if (!(await fs.stat(from).then(() => true, () => false))) return;
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
  }

  /** Every workspace that has a change waiting. For the start, and the slow look. */
  async drainAll(signal?: AbortSignal): Promise<void> {
    // An entry a runner took long ago and never settled was left by a
    // process that is gone. A younger claim is a live runner's, on this
    // server-worker or another, and is left alone.
    const back = await this.deps.queue.reviveApplying(STALE_CLAIM_MS);
    if (back > 0) log.warn(`${back} change(s) were left half-taken by a process that stopped; they are taken again.`);
    // An entry that failed holds its place (C11), and with it every later
    // change of its workspace. So it is tried again at every look, for as
    // long as it takes: a commit that was refused, or a host that was away,
    // does not stop a workspace's git for good.
    const again = await this.deps.queue.requeueFailed();
    if (again > 0) log.warn(`${again} change(s) that could not be committed are tried again; the changes behind them wait.`);
    for (const workspaceId of await this.deps.queue.workspacesWithWaiting()) {
      if (signal?.aborted) return;
      await this.drain(workspaceId);
    }
  }

  /** The jobs this declares: the slow look, by one server-worker at a time. */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'change-queue-runner',
        runs: 'once',
        everyMs: CHANGE_RUNNER_EVERY_MS,
        firstAfterMs: 5_000,
        run: (signal) => this.drainAll(signal),
      },
    ];
  }
}
