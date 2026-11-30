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
import { accessSourceOf, hasAccessFrontmatterExtension, parseOwnAccessEntries } from '../access-model/index.js';
import { DestinationTakenError } from '../../shared/rename-no-replace.js';
import type { DraftStore } from './draft-store.js';
import type { StoreReadFiles } from './workspace.service.js';
import type { StoreReadFilesystem } from './store-read-filesystem.js';

/** One file's save of a draft not in a commit yet, as the store filesystem records and puts back. */
export interface DraftSaveRecord {
  readonly path: string;
  readonly blobId: string | null;
  readonly mode: '100644' | '100755' | '120000' | null;
  readonly authorEmail: string;
  readonly authorName: string;
  readonly touchesAccess: boolean;
}

/** Where a draft's saves are held until a bundle commits them (`DraftSavesService`). */
export interface DraftSaveSink {
  recordMany(inputs: ReadonlyArray<DraftSaveRecord & { workspaceId: string; branch: string }>): Promise<void>;
  saveAt(workspaceId: string, path: string): Promise<DraftSaveRecord | null>;
  forget(workspaceId: string, path: string): Promise<void>;
}

/** What the store filesystem reads a draft through, fresh for each operation (`WorkspaceService.readPlaceOf`). */
export interface DraftReadNow {
  /** The draft's files now: its commit with its saves. */
  files(): Promise<StoreReadFiles>;
  /** The read-only filesystem of the draft now, as the read tools have it. */
  reader(): Promise<StoreReadFilesystem>;
}

export interface StoreLockingOptions {
  /** The repository folder (`<workspace>/<kbDir>`), under which the draft's paths are named. */
  readonly repoDir: string;
  readonly store: DraftStore;
  readonly saves: DraftSaveSink;
  readonly read: DraftReadNow;
  /** The plugins root, for which files are an access source (`accessSourceOf`). */
  readonly pluginsDir: string;
}

const FILE_MODE = '100644';
const EXECUTABLE_MODE = '100755';

/**
 * The lock-aware filesystem of a draft with no checkout. Every lock, gate,
 * validator, creator grant and rollback is `LockingFilesystem`'s; only what it
 * acts through is different. A change puts its content in the store and
 * records the file's save in the database (`draft_saves`), as the person whose
 * lock it is; nothing is written to a disk and no folder is made. A read is of
 * the draft now: its commit with its saves. A release queues no commit: the
 * bundler commits the draft's saves. A failed change puts each file's earlier
 * save back, as a checkout's discard puts the file back.
 */
export class StoreLockingFilesystem extends LockingFilesystem {
  /**
   * Each file's save as it was before this filesystem first changed it under
   * the lock now held: what a discard puts back. Forgotten once the change
   * stands (a release with it, a batch's commit).
   */
  private readonly before = new Map<string, DraftSaveRecord | null>();

  constructor(
    workspaceDir: string,
    private readonly lock: LockingFilesystemContext,
    private readonly opts: StoreLockingOptions,
  ) {
    super({ basePath: workspaceDir, contained: true }, lock);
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
    const files = await this.opts.read.files();
    if (!(await files.lstatOrNull(abs))?.isDirectory()) return [inputPath];
    const out: string[] = [];
    const walk = async (dir: string, rel: string): Promise<void> => {
      for (const e of (await files.listDir(dir)) ?? []) {
        if (e.isDirectory()) await walk(path.join(dir, e.name), `${rel}/${e.name}`);
        else out.push(`${rel}/${e.name}`);
      }
    };
    await walk(abs, inputPath);
    return out;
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
    const at = await this.writable(inputPath);
    if (at.kind === 'dir') throw new IsDirectoryError(inputPath);
    if (at.kind === null) {
      if (options?.force) return;
      throw new FileNotFoundError(inputPath);
    }
    await this.record([{ inputPath, bytes: null, mode: null, before: at.bytes }]);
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
    const to = await this.writable(dest);
    if (to.kind !== null && options?.overwrite !== true) throw new DestinationTakenError(to.kind === 'dir' ? 'folder' : 'file', dest);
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
    for (const p of paths) this.before.delete(this.key(p));
    return null;
  }

  protected override async releaseSaved(inputPath: string): Promise<void> {
    this.before.delete(this.key(inputPath));
    await this.untouchedRelease(inputPath);
  }

  protected override async releaseUntouched(inputPath: string): Promise<void> {
    this.before.delete(this.key(inputPath));
    await this.untouchedRelease(inputPath);
  }

  /** Put the file's earlier save back (or none, for a file the commit holds as it was), then let the lock go. */
  protected override async releaseDiscarding(inputPath: string): Promise<void> {
    const key = this.key(inputPath);
    if (this.before.has(key)) {
      const prior = this.before.get(key)!;
      this.before.delete(key);
      const { workspaceId, branch } = this.lock;
      if (prior === null) await this.opts.saves.forget(workspaceId, key);
      else await this.opts.saves.recordMany([{ ...prior, workspaceId, branch }]);
    }
    await this.untouchedRelease(inputPath);
  }

  private untouchedRelease(inputPath: string): Promise<void> {
    const { versionControl, workspaceId, branch, user } = this.lock;
    return versionControl.releaseLockUntouched(workspaceId, branch, inputPath, user);
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /** The absolute path of `inputPath` in the repository folder, or null when it is not in it. */
  private inRepo(inputPath: string): string | null {
    const abs = this.resolveAbsolutePath(inputPath);
    if (abs === undefined) return null;
    const rel = path.relative(this.opts.repoDir, abs);
    return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? null : abs;
  }

  /** `inputPath` from the repository root, `/`-separated: the key of its save. */
  private key(inputPath: string): string {
    const abs = this.inRepo(inputPath);
    if (abs === null) throw new PermissionError(inputPath, 'write');
    return path.relative(this.opts.repoDir, abs).split(path.sep).join('/');
  }

  /**
   * What is at `inputPath` now, for a change to it: nothing, a folder, or a
   * file with its bytes and mode. Refused as the disk refuses a write there:
   * a path through a link the repository holds, or below a file.
   */
  private async writable(inputPath: string): Promise<{ kind: 'file' | 'dir' | null; bytes: Buffer | null; mode: string | null }> {
    const abs = this.inRepo(inputPath);
    if (abs === null) throw new PermissionError(inputPath, 'write');
    const files = await this.opts.read.files();
    if (await files.linkAlong(abs)) throw new PermissionError(inputPath, 'write');
    for (let dir = path.dirname(abs); dir !== this.opts.repoDir && dir.startsWith(this.opts.repoDir); dir = path.dirname(dir)) {
      if ((await files.lstatOrNull(dir))?.isFile()) throw new NotDirectoryError(inputPath);
    }
    const at = await files.lstatOrNull(abs);
    if (at === null) return { kind: null, bytes: null, mode: null };
    if (at.isDirectory()) return { kind: 'dir', bytes: null, mode: null };
    return { kind: 'file', bytes: await files.readBytes(abs), mode: await files.modeOf(abs) };
  }

  /** Put each change's content in the store and record every save together, noting what a discard puts back. */
  private async record(changes: ReadonlyArray<{ inputPath: string; bytes: Buffer | null; mode: string | null; before: Buffer | null }>): Promise<void> {
    const { workspaceId, branch, user } = this.lock;
    const rows: Array<DraftSaveRecord & { workspaceId: string; branch: string }> = [];
    for (const change of changes) {
      const key = this.key(change.inputPath);
      if (!this.before.has(key)) this.before.set(key, await this.opts.saves.saveAt(workspaceId, key));
      const blobId = change.bytes === null ? null : await this.opts.store.putContent(change.bytes);
      rows.push({
        workspaceId,
        branch,
        path: key,
        blobId,
        mode: blobId === null ? null : (change.mode as DraftSaveRecord['mode']),
        authorEmail: user.email,
        authorName: user.name,
        touchesAccess: this.touchesAccess(key, change.before, change.bytes),
      });
    }
    await this.opts.saves.recordMany(rows);
  }

  /**
   * Whether a save of `key` changed the access rules: a rules file, or a
   * file whose own frontmatter carries rules before or after the save (or
   * cannot be read for them, which is taken as yes).
   */
  private touchesAccess(key: string, before: Buffer | null, after: Buffer | null): boolean {
    if (accessSourceOf(key, this.opts.pluginsDir) !== null) return true;
    if (!hasAccessFrontmatterExtension(key)) return false;
    return [before, after].some((bytes) => bytes !== null && carriesRules(bytes.toString('utf-8')));
  }
}

function carriesRules(text: string): boolean {
  try {
    return parseOwnAccessEntries(text) !== null;
  } catch {
    return true;
  }
}

function toBuffer(content: FileContent): Buffer {
  return typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content as Uint8Array);
}
