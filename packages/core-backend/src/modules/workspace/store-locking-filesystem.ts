import path from 'node:path';
import {
  FileNotFoundError,
  IsDirectoryError,
  NotDirectoryError,
  PermissionError,
  type CopyOptions,
  type FileContent,
  type FileEntry,
  type FileStat,
  type ListOptions,
  type ReadOptions,
  type RemoveOptions,
  type WriteOptions,
} from '@mastra/core/workspace';
import type { Change } from '@bevel-software/platform-shared';
import { LockingFilesystem, type LockingFilesystemContext } from '../kb-fs/index.js';
import type { DraftWriterKind } from './draft-writer.js';
import { DestinationTakenError } from '../../shared/rename-no-replace.js';
import {
  DraftWriter,
  EXECUTABLE_MODE,
  FILE_MODE,
  type DraftChange,
  type DraftEntry,
  type DraftReadNow,
  type DraftSaveRecord,
  type DraftWriteDeps,
} from './draft-writer.js';

export type { DraftSaveRecord, DraftSaveSink, DraftReadNow } from './draft-writer.js';

export interface StoreLockingOptions extends DraftWriteDeps {
  /** The repository folder (`<workspace>/<kbDir>`), under which the draft's paths are named. */
  readonly repoDir: string;
  readonly read: DraftReadNow;
  /** Whose changes go through it, for the review ledger: an agent's unless said (`DraftWriterKind`). */
  readonly by?: DraftWriterKind;
}

/**
 * The lock-aware filesystem of a draft with no checkout. Every lock, gate,
 * validator, creator grant and rollback is `LockingFilesystem`'s; only what it
 * acts through is different. A change goes through `DraftWriter`: its content
 * into the store and the file's save into the database (`draft_saves`), as
 * the person whose lock it is; nothing is written to a disk and no folder is
 * made. A read is of the draft now: its commit with its saves. A change that
 * stands is released as a person's save to such a draft is
 * (`releaseLock`): it queues no commit, since the bundler commits the
 * draft's saves, and it announces the file to every open page. A failed change
 * puts each file's earlier save back, as a checkout's discard puts the file
 * back.
 */
export class StoreLockingFilesystem extends LockingFilesystem {
  /**
   * Each file's save as it was before this filesystem first changed it under
   * the lock now held: what a discard puts back. Forgotten once the change
   * stands (a release with it, a batch's commit).
   */
  // eslint-disable-next-line bevel/no-worker-local-state -- lives as long as this filesystem does, which is one tool call's: what its own discard puts back
  private readonly before = new Map<string, DraftSaveRecord | null>();
  /**
   * The files a batch's commit made its own (`commitBatch`): the batch then
   * lets them go with the release a checkout uses for a clean tree, and here
   * that release is the one a save's change gets, so the files are announced.
   */
  // eslint-disable-next-line bevel/no-worker-local-state -- lives as long as this filesystem does, which is one tool call's: the batch's own files until it releases them
  private readonly stood = new Set<string>();
  private readonly writer: DraftWriter;

  constructor(
    workspaceDir: string,
    private readonly lock: LockingFilesystemContext,
    private readonly opts: StoreLockingOptions,
  ) {
    super({ basePath: workspaceDir, contained: true }, lock);
    this.writer = new DraftWriter(
      { workspaceId: lock.workspaceId, branch: lock.branch, repoDir: opts.repoDir, read: opts.read },
      { store: opts.store, saves: opts.saves, pluginsDir: opts.pluginsDir, review: opts.review },
      // An agent's filesystem, unless its maker says a person writes through it (the app's archive landing).
      opts.by ?? 'agent',
    );
  }

  // ── Reads: the draft now ───────────────────────────────────────────────────

  override async readFile(inputPath: string, options?: ReadOptions): Promise<string | Buffer> {
    return (await this.opts.read.reader()).readFile(inputPath, options);
  }

  override async readdir(inputPath: string, options?: ListOptions): Promise<FileEntry[]> {
    return (await this.opts.read.reader()).readdir(inputPath, options);
  }

  override async exists(inputPath: string): Promise<boolean> {
    return (await this.opts.read.reader()).exists(inputPath);
  }

  override async stat(inputPath: string): Promise<FileStat> {
    return (await this.opts.read.reader()).stat(inputPath);
  }

  override async realpath(inputPath: string): Promise<string> {
    return (await this.opts.read.reader()).realpath(inputPath);
  }

  /** The git-folder rule over the repository's links, as the read tools have it. */
  override async assertNotGitInternals(inputPath: string): Promise<void> {
    await (await this.opts.read.reader()).assertNotGitInternals(inputPath);
  }

  protected override async readIfExists(inputPath: string): Promise<Buffer | null> {
    try {
      const bytes = await this.readFile(inputPath);
      return typeof bytes === 'string' ? Buffer.from(bytes, 'utf-8') : bytes;
    } catch (err) {
      if (err instanceof FileNotFoundError) return null;
      throw err;
    }
  }

  protected override async readTextIfReadable(inputPath: string): Promise<string | null> {
    try {
      return (await this.readIfExists(inputPath))?.toString('utf-8') ?? null;
    } catch {
      return null;
    }
  }

  protected override async entryAt(inputPath: string): Promise<boolean> {
    const abs = this.inRepo(inputPath);
    return abs !== null && (await (await this.opts.read.files()).lstatOrNull(abs)) !== null;
  }

  protected override async namesIn(inputPath: string): Promise<string[] | null> {
    const abs = this.inRepo(inputPath);
    if (abs === null) return null;
    const files = await this.opts.read.files();
    const at = await files.lstatOrNull(abs);
    // A folder no file is in yet is a folder a write would make: empty.
    if (at === null) return [];
    if (!at.isDirectory()) return null;
    return ((await files.listDir(abs)) ?? []).map((e) => e.name);
  }

  protected override async filesBelow(inputPath: string): Promise<string[]> {
    const abs = this.inRepo(inputPath);
    if (abs === null) return [inputPath];
    // Named as `inputPath` names the folder, as the disk's walk names them.
    return (await this.writer.filesBelow(abs)).map((file) =>
      file === abs ? inputPath : `${inputPath}/${path.relative(abs, file).split(path.sep).join('/')}`,
    );
  }

  protected override async assertNoLinkBelowBase(inputPath: string): Promise<void> {
    const abs = this.inRepo(inputPath);
    if (abs !== null && (await (await this.opts.read.files()).linkAlong(path.dirname(abs)))) {
      throw new Error(`"${inputPath}" is reached through a link, so nothing was moved.`);
    }
  }

  // ── Changes: content into the store, the save into the database ─────────────

  protected override async rawWrite(inputPath: string, content: FileContent, options?: WriteOptions): Promise<void> {
    const at = await this.writable(inputPath);
    if (at.kind === 'dir') throw new IsDirectoryError(inputPath);
    if (at.kind === 'file' && options?.overwrite === false) throw new DestinationTakenError('file', inputPath);
    const bytes = toBuffer(content);
    // A file that was executable stays so, as a write over it on disk keeps its mode.
    const mode = at.mode === EXECUTABLE_MODE ? EXECUTABLE_MODE : FILE_MODE;
    await this.record([{ inputPath, bytes, mode, before: at.bytes }]);
  }

  protected override async rawAppend(inputPath: string, content: FileContent): Promise<void> {
    const current = (await this.readIfExists(inputPath)) ?? Buffer.alloc(0);
    await this.rawWrite(inputPath, Buffer.concat([current, toBuffer(content)]));
  }

  protected override async rawDelete(inputPath: string, options?: RemoveOptions): Promise<void> {
    const abs = this.inRepo(inputPath);
    if (abs === null) throw new PermissionError(inputPath, 'write');
    // Looked at as the entry it is, a link included: the disk removes a link
    // itself and not what it points at, and refuses only a path THROUGH one
    // (`DraftWriter.removalOf`).
    if ((await (await this.opts.read.files()).lstatOrNull(abs))?.isDirectory()) throw new IsDirectoryError(inputPath);
    const removal = await this.writer.removalOf(abs, inputPath);
    if (removal.length === 0) {
      if (options?.force) return;
      throw new FileNotFoundError(inputPath);
    }
    await this.recordAt(removal);
  }

  protected override async rawRemoveIfPresent(inputPath: string): Promise<void> {
    await this.rawDelete(inputPath, { force: true });
  }

  protected override async rawCopy(src: string, dest: string, options?: CopyOptions): Promise<void> {
    const from = await this.writable(src);
    if (from.kind === null) throw new FileNotFoundError(src);
    if (from.kind === 'dir') throw new IsDirectoryError(src);
    const to = await this.writable(dest);
    if (to.kind === 'dir') throw new DestinationTakenError('folder', dest);
    if (to.kind === 'file' && options?.overwrite !== true) throw new DestinationTakenError('file', dest);
    await this.record([{ inputPath: dest, bytes: from.bytes!, mode: from.mode ?? FILE_MODE, before: to.bytes }]);
  }

  protected override async rawMove(src: string, dest: string, options?: CopyOptions): Promise<void> {
    if (src === dest) return;
    const from = await this.writable(src);
    if (from.kind === null) throw new FileNotFoundError(src);
    // A folder moved into itself would be both ends of every file at once.
    if (dest.startsWith(`${src}/`)) throw new Error(`"${src}" cannot be moved into itself ("${dest}").`);
    const to = await this.writable(dest);
    // A folder already there is never replaced, nor a file by a folder: only a file may take a file's place, and only when asked.
    if (to.kind === 'dir' || (to.kind === 'file' && from.kind === 'dir')) throw new DestinationTakenError(to.kind === 'dir' ? 'folder' : 'file', dest);
    if (to.kind === 'file' && options?.overwrite !== true) throw new DestinationTakenError('file', dest);
    const moved = from.kind === 'dir' ? await this.filesBelow(src) : [src];
    const changes: Array<{ inputPath: string; bytes: Buffer | null; mode: string | null; before: Buffer | null }> = [];
    for (const file of moved) {
      const at = await this.writable(file);
      if (at.kind !== 'file') continue;
      const target = dest + file.slice(src.length);
      const there = await this.writable(target);
      changes.push({ inputPath: target, bytes: at.bytes, mode: at.mode ?? FILE_MODE, before: there.bytes });
      changes.push({ inputPath: file, bytes: null, mode: null, before: at.bytes });
    }
    // Both ends of every file, together: a move never half-lands.
    await this.record(changes);
  }

  /** A folder holds nothing of its own in git: it comes with its first file (the `.gitkeep` `mkdir` writes). */
  protected override async rawMkdir(inputPath: string): Promise<void> {
    const at = await this.writable(inputPath);
    if (at.kind === 'file') throw new NotDirectoryError(inputPath);
  }

  // ── Commit and release: the bundler commits ────────────────────────────────

  /** The batch's saves are recorded already; the bundler makes them a commit. */
  protected override async commitBatch(_summary: string, paths: string[]): Promise<Change | null> {
    for (const p of paths) {
      const key = this.key(p);
      this.before.delete(key);
      this.stood.add(key);
    }
    return null;
  }

  /**
   * The change stands: released as a person's save to this draft is, which
   * queues no commit here and tells every open page of the file — a delete
   * among them, so a page showing the file says it was deleted.
   */
  protected override async releaseSaved(inputPath: string): Promise<void> {
    for (const key of this.changedAt(inputPath)) this.before.delete(key);
    this.stood.delete(this.key(inputPath));
    await super.releaseSaved(inputPath);
  }

  /**
   * A path let go as untouched that this filesystem DID change under the
   * lock was put back by its caller (a move that failed and was undone, a
   * seed that failed and was removed): the caller put it back by writing,
   * which on a disk leaves the file as it was, and here would leave a save
   * of its own, by this person, in place of the save that was there (or of
   * none). So the save each file had before is put back, exactly.
   */
  protected override async releaseUntouched(inputPath: string): Promise<void> {
    await this.putBack(inputPath);
    await this.untouchedRelease(inputPath);
  }

  /**
   * Put the file's earlier save back (or none, for a file the commit holds as
   * it was), then let the lock go. A file a batch's commit made its own has
   * nothing to put back: its change stands, and it is released as one.
   */
  protected override async releaseDiscarding(inputPath: string): Promise<void> {
    const abs = this.inRepo(inputPath);
    if (abs !== null && this.stood.has(this.writer.keyOf(abs, inputPath))) return this.releaseSaved(inputPath);
    await this.putBack(inputPath);
    await this.untouchedRelease(inputPath);
  }

  /** The files this filesystem changed at `inputPath`: the file itself, and, for a folder, every file below it. */
  private changedAt(inputPath: string): string[] {
    const key = this.key(inputPath);
    return [...this.before.keys()].filter((changed) => changed === key || changed.startsWith(`${key}/`));
  }

  /** Put back the save each file changed at `inputPath` had before this filesystem changed it. */
  private async putBack(inputPath: string): Promise<void> {
    for (const key of this.changedAt(inputPath)) {
      const prior = this.before.get(key)!;
      this.before.delete(key);
      await this.writer.restore(key, prior);
    }
  }

  private untouchedRelease(inputPath: string): Promise<void> {
    const { versionControl, workspaceId, branch, user } = this.lock;
    return versionControl.releaseLockUntouched(workspaceId, branch, inputPath, user);
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /** The absolute path of `inputPath` in the repository folder, or null when it is not in it. */
  private inRepo(inputPath: string): string | null {
    const abs = this.resolveAbsolutePath(inputPath);
    return abs !== undefined && this.writer.holds(abs) ? abs : null;
  }

  /** `inputPath` from the repository root, `/`-separated: the key of its save. */
  private key(inputPath: string): string {
    const abs = this.inRepo(inputPath);
    if (abs === null) throw new PermissionError(inputPath, 'write');
    return this.writer.keyOf(abs, inputPath);
  }

  /** What is at `inputPath` now, refused as the disk refuses a write there (`DraftWriter.at`). */
  private async writable(inputPath: string): Promise<DraftEntry> {
    const abs = this.inRepo(inputPath);
    if (abs === null) throw new PermissionError(inputPath, 'write');
    return this.writer.at(abs, inputPath);
  }

  /** Record every change together, as the lock's holder, noting what a discard puts back. */
  private async record(changes: ReadonlyArray<{ inputPath: string; bytes: Buffer | null; mode: string | null; before: Buffer | null }>): Promise<void> {
    return this.recordAt(
      changes.map((c) => {
        const abs = this.inRepo(c.inputPath);
        if (abs === null) throw new PermissionError(c.inputPath, 'write');
        return { abs, bytes: c.bytes, mode: c.mode, before: c.before };
      }),
    );
  }

  /** {@link record}, for changes already named by their place in the repository folder. */
  private async recordAt(toWrite: readonly DraftChange[]): Promise<void> {
    const priors = await this.writer.record(toWrite, this.lock.user, (key) => !this.before.has(key));
    for (const [key, prior] of priors) this.before.set(key, prior);
  }
}

function toBuffer(content: FileContent): Buffer {
  return typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content as Uint8Array);
}
