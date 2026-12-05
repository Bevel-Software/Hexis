import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  compareSearchPaths,
  type FileMatches,
  type IPatternSearch,
  type TreeScope,
  type TreeSearchOptions,
} from './pattern-matcher.contract.js';
import type { StoreReadFiles } from './workspace.service.js';

/**
 * Where a draft with no checkout is SEARCHED (`WorkspaceService.searchPlaceOf`).
 *
 * The draft is read over the default branch as it stands now
 * (`FloatingReads`), so most of its files are the default branch's, and the
 * default branch keeps a folder: those are searched there. The files the
 * draft reads differently (its own changes, in a commit or saved since) are
 * kept in a small folder of their own (`DraftSearchFolders`) and searched
 * there. Which files the draft has at all is the repository's answer, not
 * either folder's.
 */
export interface DraftSearchPlace {
  /** The draft's workspace folder, by path only: where a search of it is asked. No folder is there. */
  readonly workspaceDir: string;
  /** The default branch's workspace folder, canonical. */
  readonly mainDir: string;
  /** The folder holding the files the draft reads differently, laid out as a workspace folder, canonical. */
  readonly ownDir: string;
  /** The repository folder's name inside a workspace folder. */
  readonly kbDirName: string;
  /** Every regular file the draft reads, repo-relative: no link, no submodule. */
  readonly files: readonly string[];
  /** Those of `files` that are in `ownDir`: every other is searched in `mainDir`. */
  readonly own: ReadonlySet<string>;
  /** The draft's files, read in place of the disk (absolute paths under `workspaceDir`). */
  readonly read: Pick<StoreReadFiles, 'lstatOrNull' | 'readBytes' | 'realPath'>;
}

/**
 * The folders that hold, for each draft searched, the files it reads
 * differently from the default branch: under `root`, one folder per draft,
 * laid out as a workspace folder (`<draft>/<kbDirName>/<path>`). Each is
 * brought to what the draft holds now before a search, a file at a time:
 * only what changed since the last search is written or removed.
 *
 * Nothing here is the truth of anything: it is rebuilt from the repository.
 * Each server-worker keeps its own folders (under `<root>/<its process
 * id>`): what a folder holds is remembered by the process that wrote it, so
 * two workers never share one. Before its first use a worker removes its own
 * from an earlier life, and those of processes that are no longer running.
 */
export class DraftSearchFolders {
  /** What each draft's folder holds: path to content id. */
  // eslint-disable-next-line bevel/no-worker-local-state -- what THIS worker's folders hold: each worker has its own folders (under its process id), written by it alone
  private readonly held = new Map<string, Map<string, string>>();
  /** One change to a draft's folder at a time. */
  // eslint-disable-next-line bevel/no-worker-local-state -- orders the changes to this worker's own folders, which no other worker writes
  private readonly turns = new Map<string, Promise<unknown>>();
  private cleared: Promise<void> | null = null;

  private readonly root: string;

  constructor(private readonly base: string) {
    this.root = path.join(base, String(process.pid));
  }

  /** Remove this process's folders from an earlier life (a process id is used again), and those of processes that are gone. */
  private async clearStale(): Promise<void> {
    const names = await fs.readdir(this.base).catch(() => [] as string[]);
    for (const name of names) {
      const pid = Number(name);
      if (pid !== process.pid && Number.isInteger(pid) && pid > 0 && isRunning(pid)) continue;
      await fs.rm(path.join(this.base, name), { recursive: true, force: true });
    }
  }

  private dirOf(workspaceId: string): string {
    // One folder for either spelling of a draft's id (`ann/draft`, `ann%2Fdraft`); an id that is no encoding is taken as written.
    let branch = workspaceId;
    try {
      branch = decodeURIComponent(workspaceId);
    } catch {
      // As written.
    }
    return path.join(this.root, encodeURIComponent(branch));
  }

  /**
   * Make the draft's folder hold exactly `files` (repo-relative path to
   * content id) under `kbDirName`, reading what is missing with `read`
   * (paths in, their bytes out, in order). Answers the folder, canonical.
   */
  sync(
    workspaceId: string,
    kbDirName: string,
    files: ReadonlyMap<string, string>,
    read: (paths: readonly string[]) => Promise<Buffer[]>,
  ): Promise<string> {
    const key = this.dirOf(workspaceId);
    const prior = this.turns.get(key) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(() => this.syncOnce(key, kbDirName, files, read));
    this.turns.set(key, next);
    void next
      .finally(() => {
        if (this.turns.get(key) === next) this.turns.delete(key);
      })
      .catch(() => undefined);
    return next;
  }

  private async syncOnce(
    dir: string,
    kbDirName: string,
    files: ReadonlyMap<string, string>,
    read: (paths: readonly string[]) => Promise<Buffer[]>,
  ): Promise<string> {
    this.cleared ??= this.clearStale();
    await this.cleared;
    let held = this.held.get(dir);
    if (!held) {
      await fs.rm(dir, { recursive: true, force: true });
      held = new Map();
      this.held.set(dir, held);
    }
    const base = path.join(dir, kbDirName);
    await fs.mkdir(base, { recursive: true });
    const at = (rel: string) => path.join(base, ...rel.split('/'));
    for (const rel of [...held.keys()]) {
      if (files.get(rel) === held.get(rel)) continue;
      // Forgotten first: a removal that fails leaves the file to be removed again, never trusted.
      held.delete(rel);
      await fs.rm(at(rel), { recursive: true, force: true });
    }
    const missing = [...files.keys()].filter((rel) => !held.has(rel));
    for (let from = 0; from < missing.length; from += 200) {
      const batch = missing.slice(from, from + 200);
      const bytes = await read(batch);
      for (let i = 0; i < batch.length; i++) {
        const target = at(batch[i]!);
        // A folder where a file of this name was, or a file where a folder was: what was there goes.
        await this.clearWay(base, target);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, bytes[i]!);
        held.set(batch[i]!, files.get(batch[i]!)!);
      }
    }
    return fs.realpath(dir);
  }

  /** Remove whatever stands where `target` or a folder above it must be: a file in a folder's place, a folder in the file's. */
  private async clearWay(base: string, target: string): Promise<void> {
    for (let dir = path.dirname(target); dir.length > base.length; dir = path.dirname(dir)) {
      const there = await fs.lstat(dir).catch(() => null);
      if (there !== null && !there.isDirectory()) await fs.rm(dir, { force: true });
    }
    const there = await fs.lstat(target).catch(() => null);
    if (there?.isDirectory()) await fs.rm(target, { recursive: true, force: true });
  }

  /** Forget the draft and remove its folder (the draft was deleted, or has a checkout now). */
  remove(workspaceId: string): Promise<void> {
    const dir = this.dirOf(workspaceId);
    // In the draft's own turn, like a change to its folder: a search that
    // asks while this waits comes after it, and finds nothing left to trust.
    const prior = this.turns.get(dir) ?? Promise.resolve();
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        this.held.delete(dir);
        await fs.rm(dir, { recursive: true, force: true });
      });
    this.turns.set(dir, next);
    void next
      .finally(() => {
        if (this.turns.get(dir) === next) this.turns.delete(dir);
      })
      .catch(() => undefined);
    return next;
  }
}

/** Whether a process of this id is running on this machine. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // No such process is the one answer that means gone; one we may not signal is running.
    return (err as { code?: unknown }).code !== 'ESRCH';
  }
}

/**
 * One search of a draft with no checkout: `inner` (ripgrep), run in the
 * default branch's folder for the files the draft reads as the default
 * branch has them, and in the draft's own folder for the rest, answered as
 * one search of the draft's workspace folder would answer.
 *
 * A scope names a folder under the draft's workspace folder (which is not on
 * disk); only the repository folder is searched.
 */
export class DraftSearch implements IPatternSearch {
  constructor(
    private readonly inner: IPatternSearch,
    private readonly place: DraftSearchPlace,
  ) {}

  /** The scope's root as a repo-relative folder (`''` for the repository folder), or null when it is not in the repository. */
  private repoFolder(scope: TreeScope): string | null {
    const kb = this.place.kbDirName;
    if (scope.root === kb) return '';
    return scope.root.startsWith(`${kb}/`) ? scope.root.slice(kb.length + 1) : null;
  }

  async list(scope: TreeScope): Promise<string[]> {
    const folder = this.repoFolder(scope);
    if (folder === null) return [];
    const under = folder === '' ? '' : `${folder}/`;
    return this.place.files
      .filter((p) => p.startsWith(under))
      .map((p) => p.slice(under.length))
      .sort(compareSearchPaths);
  }

  async *files(scope: TreeScope, opts: TreeSearchOptions): AsyncIterable<FileMatches> {
    const folder = this.repoFolder(scope);
    if (folder === null || opts.only.length === 0) return;
    const under = folder === '' ? '' : `${folder}/`;
    const own = opts.only.filter((p) => this.place.own.has(`${under}${p}`));
    const main = opts.only.filter((p) => !this.place.own.has(`${under}${p}`));
    const runs: AsyncIterator<FileMatches>[] = [];
    if (main.length > 0) runs.push(this.inner.files({ cwd: this.place.mainDir, root: scope.root }, { ...opts, only: main })[Symbol.asyncIterator]());
    if (own.length > 0) runs.push(this.inner.files({ cwd: this.place.ownDir, root: scope.root }, { ...opts, only: own })[Symbol.asyncIterator]());
    // Each run answers in path order: the two are answered as one, in that
    // order. Started one after the other (they spend one budget), and inside
    // the `try`, so a run that fails at its start still ends the other.
    const heads: IteratorResult<FileMatches>[] = [];
    try {
      for (const run of runs) heads.push(await run.next());
      for (;;) {
        let first = -1;
        for (let i = 0; i < heads.length; i++) {
          if (heads[i]!.done) continue;
          if (first < 0 || compareSearchPaths(heads[i]!.value.path, heads[first]!.value.path) < 0) first = i;
        }
        if (first < 0) return;
        const answer = heads[first]!.value as FileMatches;
        heads[first] = await runs[first]!.next();
        yield answer;
      }
    } finally {
      // The caller had enough, or a run failed: every run still going is ended (its ripgrep is killed).
      await Promise.all(runs.map((run) => run.return?.().catch(() => undefined)));
    }
  }

  matchingLines(texts: readonly string[]): Promise<number[][]> {
    return this.inner.matchingLines(texts);
  }

  charged<T>(work: () => Promise<T>): Promise<T> {
    return this.inner.charged(work);
  }
}
