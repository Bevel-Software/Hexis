import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { JobDeclaration } from '../../contracts/state/index.js';
import { logger } from '../../shared/logging.js';
import { gitBlobIdOf } from '../../shared/git-blob-id.js';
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

/** The branch got another commit between the look at it and the writing: the look is taken again. */
class BranchMoved extends Error {}

/** An entry is tried this many times in a row before it is left `failed`, holding its place. */
const ATTEMPTS = 3;

export interface ChangeRunnerDeps {
  queue: IChangeQueue;
  /** The folder the branch of this workspace is checked out in, made when it is not there. */
  checkoutDir: (entry: ChangeQueueEntry) => Promise<string>;
  /**
   * Run `write`, which puts the entry's files into the working tree, then
   * commit the paths it changed, as its author, and push. Both under the
   * checkout's one lock, so no pull or merge lands between them. `write` is
   * given the branch's last commit. Answers the commit, or null when the
   * working tree held nothing new.
   */
  commit: (entry: ChangeQueueEntry, paths: string[], write: (head: string | null) => Promise<void>) => Promise<string | null>;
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
  /**
   * What lets a text be merged with a change that reached git while its
   * entry waited (a merge, a pull): see {@link ChangeRunner}. Absent: every
   * item is written as it is.
   */
  meeting?: {
    /** The branch's last commit; null when it has none. Read without the checkout's lock: `commit` hands `write` the one it holds, and the two are compared. */
    head: (entry: ChangeQueueEntry) => Promise<string | null>;
    /** The content id of the file at `repoPath` in the commit `head`; null when it holds none. */
    headBlob: (entry: ChangeQueueEntry, repoPath: string, head: string) => Promise<string | null>;
    /** The three-way merge of two texts over what both started from; null when they conflict. */
    merge: (base: string, ours: string, theirs: string) => Promise<string | null>;
    /**
     * The entry's text and git's cannot be merged. Git's stays on the branch;
     * the entry's text is the author's to bring in (D21: it becomes a draft
     * that carries the conflict). Must not throw for a cause that will not
     * pass: the entry is settled either way, and the queue goes on (C11).
     */
    conflict: (entry: ChangeQueueEntry, item: ChangeQueueItem & { content: string }, theirs: string) => Promise<void>;
    /**
     * Told, once an entry is settled with no commit of its own, when what the
     * branch holds is not what it said: the nodes read the branch again. With
     * a commit, `committed` is told, and that reads it.
     */
    differs: (entry: ChangeQueueEntry) => Promise<void>;
    /**
     * Keep a text in the repository's objects under its content id. A text
     * that was merged, or left out, is never committed as it was, and a
     * later save made over it names it as its base.
     */
    remember: (entry: ChangeQueueEntry, text: string) => Promise<void>;
  };
}

const isLink = async (at: string): Promise<boolean> => (await fs.lstat(at).catch(() => null))?.isSymbolicLink() ?? false;

/**
 * Where `repoPath` is in the working tree `dir`, never through a symbolic
 * link: a repository from a git host can hold one that leads out of it, onto
 * this server's own files. For a file that is to be put there (`make`), a
 * link in the place of one of its folders, or of the file itself, goes.
 * Otherwise null for a path behind a link: the repository holds no such file.
 */
async function placeIn(dir: string, repoPath: string, make: boolean): Promise<string | null> {
  const parts = repoPath.split('/');
  for (let n = 1; n < parts.length; n += 1) {
    const folder = path.join(dir, ...parts.slice(0, n));
    if (!(await isLink(folder))) continue;
    if (!make) return null;
    await fs.rm(folder);
  }
  const at = path.join(dir, ...parts);
  if (make && (await isLink(at))) await fs.rm(at);
  return at;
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
 * MEETING A CHANGE THAT CAME FROM GIT (D21). A merge or a pull changes the
 * branch in git, and an entry that waited meanwhile was made over what the
 * file held before. So a text is not written blindly: what it replaced
 * (`baseBlobId`) is compared with what the branch's last commit holds. The
 * same: the text is written. Different: git moved underneath, and the two
 * are merged over the base, so both changes are kept. When they cannot be
 * merged, git's version stays and the entry's text goes to its author as a
 * draft; the entry is settled and the queue goes on (C11). Either way the
 * nodes read the branch again, since it no longer holds what the entry said.
 * An item with no base recorded, a file that is not text, a delete and a
 * move are applied as they are.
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
  /** The workspace whose queue the current chain of calls is draining; none outside a drain. */
  private readonly inside = new AsyncLocalStorage<string>();

  constructor(private readonly deps: ChangeRunnerDeps) {}

  /** A change was queued for this workspace: take it now. Never throws. */
  wake(workspaceId: string): void {
    void this.drain(workspaceId);
  }

  /** Apply the workspace's waiting entries, in order, until none is left or one fails for good. */
  drain(workspaceId: string): Promise<void> {
    if (this.deps.handles && !this.deps.handles(workspaceId)) return Promise.resolve();
    // Asked for from inside this queue's own drain (an entry that conflicts
    // makes a draft of the branch, and making a branch waits for the queue):
    // that drain is the caller, and waiting for it would never end. Work the
    // drain left behind, still running after it ended, asks like anyone else.
    const running = this.draining.get(workspaceId);
    if (running) {
      // The running drain may already have found the queue empty: it looks once more before it ends.
      this.again.add(workspaceId);
      return this.inside.getStore() === workspaceId ? Promise.resolve() : running;
    }
    const run = this.inside
      .run(workspaceId, async () => {
        do {
          this.again.delete(workspaceId);
          await this.drainNow(workspaceId).catch((err: unknown) => log.error(`the queue of workspace=${workspaceId} could not be read:`, { err }));
        } while (this.again.has(workspaceId));
      })
      .finally(() => this.draining.delete(workspaceId));
    this.draining.set(workspaceId, run);
    return run;
  }

  private async drainNow(workspaceId: string): Promise<void> {
    for (;;) {
      const entry = await this.deps.queue.claimNext(workspaceId);
      if (!entry) return;
      try {
        const { commit, differs } = await this.apply(entry);
        await this.deps.queue.markApplied(entry.id, { commitSha: commit });
        // Only now, either way: the nodes do not read the branch while an entry waits for it.
        if (commit) await this.deps.committed?.(entry, commit);
        else if (differs) await this.deps.meeting!.differs(entry);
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

  /** Put the entry's files into the working tree and commit them. `differs`: the branch does not hold what the entry said. */
  private async apply(entry: ChangeQueueEntry): Promise<{ commit: string | null; differs: boolean }> {
    const dir = await this.deps.checkoutDir(entry);
    const items = await this.deps.queue.itemsOf(entry.id);
    /** Left to their author as a draft: once, however often the branch is looked at. */
    const leftOut = new Set<number>();
    for (;;) {
      const head = (await this.deps.meeting?.head(entry)) ?? null;
      const puts: ChangeQueueItem[] = [];
      const touched: string[] = [];
      let differs = leftOut.size > 0;
      for (const [n, item] of items.entries()) {
        // Git's version stays: nothing of this item is written.
        if (leftOut.has(n)) continue;
        const met = await this.meet(entry, item, head);
        if (met !== 'as-it-is') differs = true;
        if (met === 'conflict') {
          leftOut.add(n);
          continue;
        }
        puts.push(met === 'as-it-is' ? item : { ...item, content: met.merged });
        touched.push(item.path, ...(item.newPath ? [item.newPath] : []));
      }
      if (touched.length === 0) return { commit: null, differs };
      // Still this runner's, asked just before the commit: an entry taken back
      // from a runner that was thought gone is the other runner's to commit.
      if (!(await this.deps.queue.holds(entry))) throw new ClaimLost();
      try {
        const commit = await this.deps.commit(entry, touched, async (now) => {
          if (this.deps.meeting && now !== head) throw new BranchMoved();
          for (const item of puts) await this.put(entry, item, dir);
        });
        return { commit, differs };
      } catch (err) {
        if (!(err instanceof BranchMoved)) throw err;
        log.info(`change ${entry.id}: the branch got another commit while the change was being prepared; it is looked at again.`);
      }
    }
  }

  /**
   * What to do with a text whose file changed in git while its entry
   * waited: write it as it is, write the two merged, or leave git's.
   */
  private async meet(entry: ChangeQueueEntry, item: ChangeQueueItem, at: string | null): Promise<'as-it-is' | 'conflict' | { merged: string }> {
    const meeting = this.deps.meeting;
    if (!meeting || at === null || item.operation !== 'write' || item.content == null || !item.baseBlobId) return 'as-it-is';
    const head = await meeting.headBlob(entry, item.path, at);
    // What it was made over is still there, the file is gone from git (the
    // save puts it back), or an earlier attempt already wrote this very text.
    if (head === null || head === item.baseBlobId || head === gitBlobIdOf(item.content)) return 'as-it-is';
    const theirs = await this.deps.bytes(entry, head);
    const base = await this.deps.bytes(entry, item.baseBlobId).catch((err: unknown) => {
      // Never a reason to hold the queue: without what it was made over, the save is written as it is.
      log.warn(`change ${entry.id}: what "${item.path}" held before the save could not be read; the save is written as it is:`, { err });
      return null;
    });
    // A file that is not text on either side is not merged: the save is written as it is.
    if (base === null || base.includes(0) || theirs.includes(0)) return 'as-it-is';
    // The node still holds the entry's text, and a later save names it as its base.
    await meeting.remember(entry, item.content);
    const merged = await meeting.merge(base.toString('utf-8'), item.content, theirs.toString('utf-8'));
    if (merged !== null) {
      log.info(`change ${entry.id}: "${item.path}" changed in git while it waited; the two were merged.`);
      return { merged };
    }
    log.warn(`change ${entry.id}: "${item.path}" changed in git while it waited, and the two cannot be merged; git's stays, and the save goes to its author as a draft.`);
    await meeting.conflict(entry, { ...item, content: item.content }, theirs.toString('utf-8'));
    return 'conflict';
  }

  private async put(entry: ChangeQueueEntry, item: ChangeQueueItem, dir: string): Promise<void> {
    if (item.operation === 'write') {
      // The text rides in the entry; a file that is not text is named by its blob.
      const bytes = item.content == null && item.blobId ? await this.deps.bytes(entry, item.blobId) : Buffer.from(item.content ?? '', 'utf-8');
      const at = (await placeIn(dir, item.path, true))!;
      await fs.mkdir(path.dirname(at), { recursive: true });
      await fs.writeFile(at, bytes);
      return;
    }
    const from = await placeIn(dir, item.path, false);
    if (from === null) return;
    if (item.operation === 'delete') {
      await fs.rm(from, { recursive: true, force: true });
      return;
    }
    // A move. Already where it goes (an attempt that broke after this): nothing to do.
    if (!(await fs.lstat(from).then(() => true, () => false))) return;
    const to = (await placeIn(dir, item.newPath!, true))!;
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
