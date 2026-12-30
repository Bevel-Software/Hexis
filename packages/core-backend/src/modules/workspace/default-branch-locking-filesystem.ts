import path from 'node:path';
import {
  DirectoryNotFoundError,
  FileNotFoundError,
  IsDirectoryError,
  NotDirectoryError,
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
import { DestinationTakenError } from '../../shared/rename-no-replace.js';
import type { DefaultBranchTree } from './default-branch-tree.js';
import { draftAuthorOf, type DraftAuthor } from './draft-writer.js';

/**
 * A default branch's spaces, as something changes them: every change is one
 * change to the nodes, and git follows (`SpaceFiles`, build note 22). Paths
 * are workspace paths (`<kb folder>/…`).
 */
export interface DefaultBranchChanges {
  /** Whether the path is in a space of this default branch. A path in no space is the working copy's. */
  inSpace(wsPath: string): boolean;
  /** What is there: a file, a folder, or nothing. */
  kind(wsPath: string): Promise<'file' | 'dir' | null>;
  /** The file's bytes; null when no file is there. */
  bytes(wsPath: string): Promise<Buffer | null>;
  /** Make the file hold the bytes: text as text, anything else kept in git. */
  write(wsPath: string, bytes: Buffer, author: DraftAuthor): Promise<void>;
  /** Remove the file, or the folder with what is in it. */
  remove(wsPath: string, author: DraftAuthor): Promise<void>;
  makeFolder(wsPath: string, author: DraftAuthor): Promise<void>;
  /**
   * Move a file, or a folder with what is in it, as one change. False when
   * the two ends are not in one space: nothing was done, and the caller
   * moves it file by file.
   */
  move(fromWsPath: string, toWsPath: string, author: DraftAuthor): Promise<boolean>;
}

/**
 * The lock-aware filesystem of a default branch (plan D16, stage 3). Every
 * lock, gate, validator and creator grant is `LockingFilesystem`'s; only what
 * it acts through is different. Inside a space, a read is of the nodes (a
 * file written a moment ago is there before git has it) and a change is a
 * change to the nodes, which the queue's runner commits: nothing is written
 * into the working copy, and no commit is asked for here. A path in no space
 * is read from and written to the working copy, as before.
 */
export class DefaultBranchLockingFilesystem extends LockingFilesystem {
  constructor(
    workspaceDir: string,
    private readonly lock: LockingFilesystemContext,
    private readonly nodes: DefaultBranchChanges,
    private readonly tree: DefaultBranchTree,
  ) {
    super({ basePath: workspaceDir, contained: true }, lock);
  }

  /** The workspace path of `inputPath` when it is in a space, with where it is on disk; else null. */
  private inSpace(inputPath: string): { ws: string; abs: string } | null {
    const abs = this.resolveAbsolutePath(inputPath);
    if (abs === undefined) return null;
    const ws = path.relative(this.basePath, abs).split(path.sep).join('/');
    return this.nodes.inSpace(ws) ? { ws, abs } : null;
  }

  /** As `inSpace`, for what only looks: the top of a space too, which nobody writes to. */
  private shown(inputPath: string): { ws: string; abs: string; top: boolean } | null {
    const at = this.inSpace(inputPath);
    if (at !== null) return { ...at, top: false };
    const abs = this.resolveAbsolutePath(inputPath);
    return abs !== undefined && this.tree.isTopOfSpace(abs) ? { ws: path.relative(this.basePath, abs).split(path.sep).join('/'), abs, top: true } : null;
  }

  private get author(): DraftAuthor {
    return draftAuthorOf(this.lock.user);
  }

  // ── Reads: the nodes ───────────────────────────────────────────────────────

  override async readFile(inputPath: string, options?: ReadOptions): Promise<string | Buffer> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.readFile(inputPath, options);
    await this.assertNotGitInternals(inputPath);
    const bytes = await this.nodes.bytes(at.ws);
    if (bytes === null) {
      if ((await this.nodes.kind(at.ws)) === 'dir') throw new IsDirectoryError(inputPath);
      throw new FileNotFoundError(inputPath);
    }
    return options?.encoding ? bytes.toString(options.encoding) : bytes;
  }

  protected override async listFlat(inputPath: string, options?: ListOptions): Promise<FileEntry[]> {
    const at = this.shown(inputPath);
    if (at === null) return super.listFlat(inputPath, options);
    const kind = at.top ? 'dir' : await this.nodes.kind(at.ws);
    if (kind === null) throw new DirectoryNotFoundError(inputPath);
    if (kind !== 'dir') throw new NotDirectoryError(inputPath);
    const extensions = options?.extension === undefined ? null : [options.extension].flat();
    const out: FileEntry[] = [];
    for (const entry of (await this.tree.listDir(at.abs)) ?? []) {
      const type: FileEntry['type'] = entry.isDirectory() ? 'directory' : 'file';
      if (extensions && type === 'file') {
        const ext = path.extname(entry.name);
        if (!extensions.some((e) => e === ext || e === ext.slice(1))) continue;
      }
      const listed: FileEntry = { name: entry.name, type };
      if (type === 'file') {
        const size = await this.tree.sizeOf(path.join(at.abs, entry.name));
        if (size !== null) listed.size = size;
      }
      out.push(listed);
    }
    return out;
  }

  override async exists(inputPath: string): Promise<boolean> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.exists(inputPath);
    await this.assertNotGitInternals(inputPath);
    return (await this.nodes.kind(at.ws)) !== null;
  }

  override async stat(inputPath: string): Promise<FileStat> {
    const at = this.shown(inputPath);
    if (at === null) return super.stat(inputPath);
    await this.assertNotGitInternals(inputPath);
    const kind = at.top ? 'dir' : await this.nodes.kind(at.ws);
    if (kind === null) throw new FileNotFoundError(inputPath);
    // A node keeps no dates a file tool reports; now is when it was read.
    const now = new Date();
    return {
      name: path.basename(at.abs),
      path: at.ws,
      type: kind === 'dir' ? 'directory' : 'file',
      size: kind === 'dir' ? 0 : ((await this.tree.sizeOf(at.abs)) ?? 0),
      createdAt: now,
      modifiedAt: now,
    };
  }

  override async realpath(inputPath: string): Promise<string> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.realpath(inputPath);
    await this.assertNotGitInternals(inputPath);
    if ((await this.nodes.kind(at.ws)) === null) throw new FileNotFoundError(inputPath);
    return at.ws;
  }

  protected override async readIfExists(inputPath: string): Promise<Buffer | null> {
    const at = this.inSpace(inputPath);
    return at === null ? super.readIfExists(inputPath) : this.nodes.bytes(at.ws);
  }

  protected override async readTextIfReadable(inputPath: string): Promise<string | null> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.readTextIfReadable(inputPath);
    return (await this.nodes.bytes(at.ws).catch(() => null))?.toString('utf-8') ?? null;
  }

  protected override async entryAt(inputPath: string): Promise<boolean> {
    const at = this.inSpace(inputPath);
    return at === null ? super.entryAt(inputPath) : (await this.nodes.kind(at.ws)) !== null;
  }

  protected override async namesIn(inputPath: string): Promise<string[] | null> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.namesIn(inputPath);
    const kind = await this.nodes.kind(at.ws);
    // A folder no file is in yet is a folder a write would make: empty.
    if (kind === null) return [];
    if (kind !== 'dir') return null;
    return ((await this.tree.listDir(at.abs)) ?? []).map((entry) => entry.name);
  }

  protected override async filesBelow(inputPath: string): Promise<string[]> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.filesBelow(inputPath);
    if ((await this.nodes.kind(at.ws)) !== 'dir') return [inputPath];
    const out: string[] = [];
    const walk = async (abs: string, rel: string): Promise<void> => {
      for (const entry of (await this.tree.listDir(abs)) ?? []) {
        if (entry.isDirectory()) await walk(path.join(abs, entry.name), `${rel}/${entry.name}`);
        else out.push(`${rel}/${entry.name}`);
      }
    };
    await walk(at.abs, inputPath);
    return out;
  }

  /** A space's nodes hold no links: nothing to refuse. */
  protected override async assertNoLinkBelowBase(inputPath: string): Promise<void> {
    if (this.inSpace(inputPath) === null) await super.assertNoLinkBelowBase(inputPath);
  }

  // ── Changes: the nodes, and git follows ────────────────────────────────────

  protected override async rawWrite(inputPath: string, content: FileContent, options?: WriteOptions): Promise<void> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.rawWrite(inputPath, content, options);
    const kind = await this.nodes.kind(at.ws);
    if (kind === 'dir') throw new IsDirectoryError(inputPath);
    if (kind === 'file' && options?.overwrite === false) throw new DestinationTakenError('file', inputPath);
    await this.nodes.write(at.ws, toBuffer(content), this.author);
  }

  protected override async rawAppend(inputPath: string, content: FileContent): Promise<void> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.rawAppend(inputPath, content);
    const current = (await this.nodes.bytes(at.ws)) ?? Buffer.alloc(0);
    await this.nodes.write(at.ws, Buffer.concat([current, toBuffer(content)]), this.author);
  }

  protected override async rawDelete(inputPath: string, options?: RemoveOptions): Promise<void> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.rawDelete(inputPath, options);
    const kind = await this.nodes.kind(at.ws);
    if (kind === 'dir') throw new IsDirectoryError(inputPath);
    if (kind === null) {
      if (options?.force) return;
      throw new FileNotFoundError(inputPath);
    }
    await this.nodes.remove(at.ws, this.author);
  }

  protected override async rawRemoveIfPresent(inputPath: string): Promise<void> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.rawRemoveIfPresent(inputPath);
    if ((await this.nodes.kind(at.ws)) !== null) await this.nodes.remove(at.ws, this.author);
  }

  protected override async rawCopy(src: string, dest: string, options?: CopyOptions): Promise<void> {
    const to = this.inSpace(dest);
    if (to === null && this.inSpace(src) === null) return super.rawCopy(src, dest, options);
    const bytes = await this.readIfExists(src);
    if (bytes === null) throw new FileNotFoundError(src);
    // Into the working copy from a space: the bytes are written where the disk's copy would put them.
    if (to === null) return super.rawWrite(dest, bytes, { overwrite: options?.overwrite === true });
    const kind = await this.nodes.kind(to.ws);
    if (kind === 'dir') throw new DestinationTakenError('folder', dest);
    if (kind === 'file' && options?.overwrite !== true) throw new DestinationTakenError('file', dest);
    await this.nodes.write(to.ws, bytes, this.author);
  }

  protected override async rawMove(src: string, dest: string, options?: CopyOptions): Promise<void> {
    const from = this.inSpace(src);
    const to = this.inSpace(dest);
    if (from === null && to === null) return super.rawMove(src, dest, options);
    if (src === dest) return;
    const fromKind = from ? await this.nodes.kind(from.ws) : (await this.entryAt(src)) ? ((await super.stat(src)).type === 'directory' ? 'dir' : 'file') : null;
    if (fromKind === null) throw new FileNotFoundError(src);
    if (dest.startsWith(`${src}/`)) throw new Error(`"${src}" cannot be moved into itself ("${dest}").`);
    const toKind = to ? await this.nodes.kind(to.ws) : (await this.entryAt(dest)) ? ((await super.stat(dest)).type === 'directory' ? 'dir' : 'file') : null;
    // A folder already there is never replaced, nor a file by a folder: only a file may take a file's place, and only when asked.
    if (toKind === 'dir' || (toKind === 'file' && fromKind === 'dir')) throw new DestinationTakenError(toKind === 'dir' ? 'folder' : 'file', dest);
    if (toKind === 'file' && options?.overwrite !== true) throw new DestinationTakenError('file', dest);
    if (from && to) {
      // The file that is replaced goes first, in a change of its own.
      if (toKind === 'file') await this.nodes.remove(to.ws, this.author);
      if (await this.nodes.move(from.ws, to.ws, this.author)) return;
    }
    // Between two spaces, or a space and the working copy: each file is written where it goes, then removed where it was.
    const moved = fromKind === 'dir' ? await this.filesBelow(src) : [src];
    for (const file of moved) {
      const bytes = await this.readIfExists(file);
      if (bytes === null) continue;
      const target = dest + file.slice(src.length);
      if (to) await this.nodes.write(this.inSpace(target)!.ws, bytes, this.author);
      else await super.rawWrite(target, bytes);
    }
    if (from) await this.nodes.remove(from.ws, this.author);
    else for (const file of moved) await super.rawDelete(file, { force: true });
  }

  protected override async rawMkdir(inputPath: string, options?: { recursive?: boolean }): Promise<void> {
    const at = this.inSpace(inputPath);
    if (at === null) return super.rawMkdir(inputPath, options);
    if ((await this.nodes.kind(at.ws)) === 'file') throw new NotDirectoryError(inputPath);
    await this.nodes.makeFolder(at.ws, this.author);
  }

  // ── Commit: the queue's runner commits what is in a space ──────────────────

  /** A batch's files in a space are changed already, each queued for git; only what lies in no space is committed here. */
  protected override async commitBatch(summary: string, paths: string[]): Promise<Change | null> {
    const onDisk = paths.filter((p) => this.inSpace(p) === null);
    return onDisk.length === 0 ? null : super.commitBatch(summary, onDisk);
  }

  /** A batch's file in a space is a change that stands, released as one. */
  protected override releaseCommitted(inputPath: string): Promise<void> {
    return this.inSpace(inputPath) === null ? super.releaseCommitted(inputPath) : this.releaseSaved(inputPath);
  }

  /**
   * Nothing of a space's file is in the working copy to put back, and the
   * runner may be writing there for a change before this one: the lock is
   * let go and the working copy is left alone.
   */
  protected override releaseDiscarding(inputPath: string): Promise<void> {
    return this.inSpace(inputPath) === null ? super.releaseDiscarding(inputPath) : this.releaseUntouched(inputPath);
  }
}

/** The bytes of `content`. A Buffer is the one given, not a copy: it may carry a stored file it names (`namingContent`). */
function toBuffer(content: FileContent): Buffer {
  if (Buffer.isBuffer(content)) return content;
  return typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content as Uint8Array);
}
