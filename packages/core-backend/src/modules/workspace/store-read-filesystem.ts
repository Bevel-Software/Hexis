import path from 'node:path';
import {
  DirectoryNotFoundError,
  FileNotFoundError,
  IsDirectoryError,
  NotDirectoryError,
  PermissionError,
  type FileEntry,
  type FileStat,
  type ListOptions,
  type ReadOptions,
} from '@mastra/core/workspace';
import { GitInternalsError } from '../../shared/domain-errors.js';
import { assertNotGitInternals, hasGitInternalsSegment } from '../../shared/git-internals.js';
import { ReadOnlyFilesystem } from '../kb-fs/index.js';
import type { StoreWorkspaceView } from './store-workspace-view.js';

/**
 * The agent tools' read-only filesystem for a branch with no checkout: the
 * same answers `ReadOnlyFilesystem` gives over the branch's checkout, with the
 * repository folder read from the repository at the branch's commit
 * (`StoreWorkspaceView`) and what sits beside it (the staged files under
 * `tmp/`) from the disk. No folder is made for it, the workspace's own
 * included.
 *
 * Paths resolve, and are held inside the workspace, exactly as the base
 * class resolves them, and the git folder is refused the same way. Two
 * answers differ from a checkout's, both where a checkout's are the disk's
 * rather than the branch's:
 *
 * - a file's dates are the commit's (a checkout's are when it wrote the file);
 * - a path through a link the repository holds is refused (`PermissionError`),
 *   once the git-folder rule has judged where the link leads (as on disk):
 *   the tools never follow links, and a link is read from the repository only
 *   once the branch is checked out.
 */
export class StoreReadFilesystem extends ReadOnlyFilesystem {
  constructor(
    private readonly view: StoreWorkspaceView,
    /** When the branch's commit was made: the dates every repository entry reports. */
    private readonly committedAt: Date,
  ) {
    super({ basePath: view.root, contained: true });
  }

  /** `abs` relative to the workspace folder, as the base class reports a path. */
  private relativeOf(abs: string): string {
    return path.relative(this.basePath, abs).replace(/\\/g, '/');
  }

  /**
   * The git-folder rule of every agent filesystem (`GitGuardedFilesystem`),
   * with the links the repository holds followed where the base class follows
   * the disk's: a checkout of the same commit would have them on disk.
   */
  override async assertNotGitInternals(inputPath: string): Promise<void> {
    await assertNotGitInternals(this.basePath, inputPath, this.resolveAbsolutePath(inputPath), this.view);
  }

  /** The base class makes its folder on first use; this one has none to make, and makes none. */
  override async init(): Promise<void> {}

  /** Where `inputPath` lands, and whether the repository answers it (`'repo'`), the workspace folder itself (`'root'`), or the disk. */
  private async place(inputPath: string): Promise<{ abs: string; at: 'repo' | 'root' | 'disk' }> {
    await this.assertNotGitInternals(inputPath);
    const abs = this.resolveAbsolutePath(inputPath);
    if (abs === undefined) {
      // Outside the workspace: the base class's own refusal, word for word. It
      // refuses before it touches the disk.
      await super.exists(inputPath);
      throw new PermissionError(inputPath, 'access');
    }
    if (path.resolve(abs) === path.resolve(this.basePath)) return { abs, at: 'root' };
    if (!this.view.holds(abs)) return { abs, at: 'disk' };
    if (await this.view.linkAlong(abs)) throw new PermissionError(inputPath, 'access');
    return { abs, at: 'repo' };
  }

  override async readFile(inputPath: string, options?: ReadOptions): Promise<string | Buffer> {
    const { abs, at } = await this.place(inputPath);
    if (at === 'disk') return super.readFile(inputPath, options);
    const found = at === 'root' ? { isDirectory: () => true } : await this.view.statOrNull(abs);
    if (found === null) throw new FileNotFoundError(inputPath);
    if (found.isDirectory()) throw new IsDirectoryError(inputPath);
    const bytes = await this.view.readBytes(abs);
    return options?.encoding ? bytes.toString(options.encoding) : bytes;
  }

  override async readdir(inputPath: string, options?: ListOptions): Promise<FileEntry[]> {
    const { abs, at } = await this.place(inputPath);
    if (at === 'disk') return super.readdir(inputPath, options);
    const found = await this.view.statOrNull(abs);
    if (found === null) throw new DirectoryNotFoundError(inputPath);
    if (!found.isDirectory()) throw new NotDirectoryError(inputPath);
    const dir = inputPath.replace(/\\/g, '/');
    const extensions = options?.extension === undefined ? null : [options.extension].flat();
    const out: FileEntry[] = [];
    for (const entry of (await this.view.listDir(abs)) ?? []) {
      // The git folder and anything named after it are never listed (`GitGuardedFilesystem.readdir`).
      if (hasGitInternalsSegment(entry.name)) continue;
      const child = path.join(abs, entry.name);
      const isSymlink = entry.isSymbolicLink();
      // A link into the git folder is left out too, as on a checkout (`GitGuardedFilesystem.readdir`).
      if (isSymlink) {
        try {
          await this.assertNotGitInternals(path.posix.join(dir, entry.name));
        } catch (err) {
          if (err instanceof GitInternalsError) continue;
          throw err;
        }
      }
      const type: FileEntry['type'] = isSymlink
        ? (await this.view.statOrNull(child))?.isDirectory() ? 'directory' : 'file'
        : entry.isDirectory() ? 'directory' : 'file';
      if (extensions && type === 'file' && !isSymlink) {
        const ext = path.extname(entry.name);
        if (!extensions.some((e) => e === ext || e === ext.slice(1))) continue;
      }
      // A link is listed with its target, as the disk's listing reads it; reads through it are still refused (`place`).
      const symlinkTarget = isSymlink && this.view.holds(child) ? ((await this.view.linkTarget(child)) ?? undefined) : undefined;
      const listed: FileEntry = { name: entry.name, type, isSymlink: isSymlink || undefined, symlinkTarget };
      if (type === 'file' && !isSymlink) {
        // What sits beside the repository (in the workspace folder itself) is the disk's.
        const size = this.view.holds(child) ? await this.view.sizeOf(child) : (await super.stat(path.posix.join(dir, entry.name)).catch(() => null))?.size;
        if (size !== null && size !== undefined) listed.size = size;
      }
      out.push(listed);
      const depth = options?.maxDepth ?? 100;
      if (options?.recursive && type === 'directory' && !isSymlink && depth > 0) {
        const children = await this.readdir(path.posix.join(dir, entry.name), { ...options, maxDepth: depth - 1 });
        out.push(...children.map((c) => ({ ...c, name: `${entry.name}/${c.name}` })));
      }
    }
    return out;
  }

  override async exists(inputPath: string): Promise<boolean> {
    const { abs, at } = await this.place(inputPath);
    if (at === 'disk') return super.exists(inputPath);
    return at === 'root' || (await this.view.statOrNull(abs)) !== null;
  }

  override async stat(inputPath: string): Promise<FileStat> {
    const { abs, at } = await this.place(inputPath);
    if (at === 'disk') return super.stat(inputPath);
    const found = at === 'root' ? { isDirectory: () => true } : await this.view.statOrNull(abs);
    if (found === null) throw new FileNotFoundError(inputPath);
    const directory = found.isDirectory();
    return {
      name: path.basename(abs),
      path: this.relativeOf(abs),
      type: directory ? 'directory' : 'file',
      size: directory ? 0 : ((await this.view.sizeOf(abs)) ?? 0),
      createdAt: this.committedAt,
      modifiedAt: this.committedAt,
    };
  }

  override async realpath(inputPath: string): Promise<string> {
    const { abs, at } = await this.place(inputPath);
    if (at === 'disk') return super.realpath(inputPath);
    if (at === 'repo' && (await this.view.statOrNull(abs)) === null) throw new FileNotFoundError(inputPath);
    return this.relativeOf(abs);
  }
}
