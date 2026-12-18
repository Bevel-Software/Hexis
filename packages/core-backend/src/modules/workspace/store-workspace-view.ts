import path from 'node:path';
import type {
  EntryStat,
  IFsProbe,
  ITreeWalker,
  TreeWalkOptions,
  WalkListener,
  WalkResult,
  WalkedEntry,
} from '../../shared/fs.contract.js';
import { isSkippedEntry } from '../../shared/fs.contract.js';
import { comparePathComponents } from '../../shared/path-order.js';
import type { GitInternalsLinks } from '../../shared/git-internals.js';
import { BevelIgnoreStack, walkFiles, walkTree } from '../kb-fs/index.js';
import { STORED_FILE_ADDRESS_MAX_BYTES, STORED_FILE_ADDRESS_MIN_BYTES, StoredFileError, startsLikeStoredFile, storedFileOf } from '../file-storage/index.js';
import type { StoreTree } from './startup/store-tree.js';

/**
 * A workspace whose knowledge base has no checkout, as the workspace service
 * reads it: the repository folder (`<workspaceDir>/<kbDirName>`) answered
 * from the repository (`StoreTree`), and everything beside it (the staged
 * files under `tmp/`) from the disk, where it is. The workspace folder itself
 * lists both, as it would were the checkout there. Read only: a write makes
 * the checkout, and from then on the workspace is read from it.
 */
export class StoreWorkspaceView implements IFsProbe, ITreeWalker, GitInternalsLinks {
  private readonly workspaceDir: string;
  private readonly repoName: string;

  constructor(
    private readonly tree: StoreTree,
    private readonly disk: IFsProbe & ITreeWalker,
    /** Which saves the tree holds (their ids), '' for none: what a reader caching what it read keys it by, beside the commit. */
    readonly savesKey = '',
    /**
     * The branch's own commit, when the tree is read at another: a draft read
     * over the default branch as it stands now is read at a commit made for
     * reading (`FloatingReads`). Null when the tree's commit is the branch's.
     */
    readonly tip: string | null = null,
    /**
     * Where the repository's spaces are. Every file is in a space: what the
     * repository holds beside them is not listed, and ignore rules start at
     * a space's root (a `.bevelignore` in no space is not read). Absent:
     * every path is in a space.
     */
    private readonly spaces: {
      inSpace(repositoryPath: string): boolean;
      /** Whether a folder in no space has a space somewhere below it. */
      leadsToSpace(repositoryFolder: string): boolean;
    } | null = null,
    /**
     * What a file's bytes stand for, by its path from the repository's root:
     * a file kept in the file storage is its address in git, and a reader is
     * given the file (`StoredFileReads`). Absent: the bytes are what they are.
     */
    private readonly stored: ((repositoryPath: string, bytes: Buffer, first?: number) => Promise<Buffer>) | null = null,
  ) {
    this.workspaceDir = path.dirname(tree.root);
    this.repoName = path.basename(tree.root);
  }

  private isWorkspaceDir(p: string): boolean {
    return path.resolve(p) === path.resolve(this.workspaceDir);
  }

  private source(p: string): IFsProbe & ITreeWalker {
    return this.tree.holds(p) ? this.tree : this.disk;
  }

  /** The commit the repository folder is read at. */
  get commit(): string | null {
    return this.tree.commit;
  }

  /** The workspace folder: no folder may be there yet, and none is made. */
  get root(): string {
    return this.workspaceDir;
  }

  /** Whether `p` is the repository folder or below it: the paths the repository answers. */
  holds(p: string): boolean {
    return this.tree.holds(p);
  }

  /** The size of the file at `p` below the repository folder, following a link; null for a folder or nothing. */
  async sizeOf(p: string): Promise<number | null> {
    const size = await this.tree.sizeOf(p);
    // A stored file is as large as its address says. Only a file that may be an address is read to learn it.
    if (!this.stored || size === null || size < STORED_FILE_ADDRESS_MIN_BYTES || size > STORED_FILE_ADDRESS_MAX_BYTES) return size;
    return storedFileOf(await this.tree.readBytes(p))?.size ?? size;
  }

  /**
   * The room the file at `p` takes in a download: {@link sizeOf}, and nothing
   * for a stored file that can no longer be had, which a download leaves out.
   * One byte of a stored file is asked for to learn that.
   */
  async sizeInDownload(p: string): Promise<number | null> {
    const stored = this.stored;
    const size = await this.tree.sizeOf(p);
    // As in `sizeOf`: only a file that may be an address is read.
    if (!stored || size === null || size < STORED_FILE_ADDRESS_MIN_BYTES || size > STORED_FILE_ADDRESS_MAX_BYTES) return size;
    const kept = await this.tree.readBytes(p);
    const file = storedFileOf(kept);
    if (file === null) return size;
    return stored(this.fromRoot(p), kept, 1).then(
      () => file.size,
      (err: unknown) => {
        if (err instanceof StoredFileError) return 0;
        throw err;
      },
    );
  }

  /** The bytes of a file below the repository folder: the file itself, for one the file storage holds. */
  async readBytes(p: string): Promise<Buffer> {
    const kept = await this.tree.readBytes(p);
    return this.stored ? this.stored(this.fromRoot(p), kept) : kept;
  }

  /** The bytes of a file below the repository folder as the repository holds them: the address, for a file the file storage holds. */
  keptBytes(p: string): Promise<Buffer> {
    return this.tree.readBytes(p);
  }

  /** At most the first `n` of {@link keptBytes}. */
  keptHead(p: string, n: number): Promise<Buffer> {
    return this.tree.readHead(p, n);
  }

  /** `p` from the repository's root, `/`-separated. */
  private fromRoot(p: string): string {
    return path.relative(this.tree.root, p).split(path.sep).join('/');
  }

  /** The start of the file a head read from the repository stands for: of the stored file, when the head starts an address. */
  private async headOf(p: string, head: Buffer, n: number): Promise<Buffer> {
    if (!this.stored || !startsLikeStoredFile(head)) return head;
    // No address is longer than this, so a file that is none is never read whole to find that out.
    const kept = await this.tree.readHead(p, STORED_FILE_ADDRESS_MAX_BYTES + 1);
    if (storedFileOf(kept) === null) return head;
    // A head is a look at a file, asked of many at once for a listing. A stored file that
    // cannot be had (no object storage any more, or it is gone from it) shows what the
    // repository holds; the read of the file itself says what is missing.
    const file = await this.stored(this.fromRoot(p), kept, n).catch((err: unknown) => {
      if (err instanceof StoredFileError) return kept;
      throw err;
    });
    return file === kept ? head : file;
  }

  /** At most the first `n` bytes of a file below the repository folder, never holding more of it (`StoreTree.readHead`). */
  async readHead(p: string, n: number): Promise<Buffer> {
    return this.headOf(p, await this.tree.readHead(p, n), n);
  }

  /** {@link readHead} of many files below the repository folder, in order, read together (`StoreTree.readHeads`). */
  async readHeads(paths: readonly string[], n: number): Promise<Buffer[]> {
    const heads = await this.tree.readHeads(paths, n);
    return this.stored ? Promise.all(heads.map((head, i) => this.headOf(paths[i]!, head, n))) : heads;
  }

  /** Every regular file of the repository folder with its content id, by repo-relative path (`StoreTree.regularFiles`). */
  regularFiles(): Promise<Map<string, string>> {
    return this.tree.regularFiles();
  }

  /** The bytes of many objects of the repository, in order (`StoreTree.contentOfMany`). */
  contentOfMany(ids: readonly string[]): Promise<Buffer[]> {
    return this.tree.contentOfMany(ids);
  }

  /** What the link at `p` holds; null when `p` is no link (`StoreTree.linkTarget`). */
  linkTarget(p: string): Promise<string | null> {
    return this.tree.linkTarget(p);
  }

  /**
   * The git-folder rule's view of this workspace's links (`GitInternalsLinks`):
   * where `p` lands with every link the repository holds followed, inside the
   * repository folder or not (`StoreTree.landing`), null for a loop or past the hop limit, and
   * undefined beside the repository folder, where the disk answers.
   */
  realPath(p: string): Promise<string | null | undefined> {
    return this.tree.holds(p) ? this.tree.landing(p) : Promise.resolve(undefined);
  }

  /** The git mode of the file at `p` below the repository folder, links not followed; null when no file is there (`StoreTree.modeOf`). */
  modeOf(p: string): Promise<string | null> {
    return this.tree.modeOf(p);
  }

  /** Whether a link the repository holds lies along `p` (the path itself included). */
  linkAlong(p: string): Promise<boolean> {
    return this.tree.linkAlong(p);
  }

  async listDir(p: string): Promise<WalkedEntry[] | null> {
    if (!this.isWorkspaceDir(p)) {
      const listed = await this.source(p).listDir(p);
      const rel = this.inRepository(p);
      const spaces = this.spaces;
      if (!listed || !spaces || rel === null || (rel !== '' && spaces.inSpace(rel))) return listed;
      // Above the spaces: the spaces, the folders that lead to one, and nothing else.
      return listed.filter((entry) => {
        const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
        return spaces.inSpace(child) || (entry.isDirectory() && spaces.leadsToSpace(child));
      });
    }
    const beside = ((await this.disk.listDir(p)) ?? []).filter((e) => e.name !== this.repoName);
    const repo: WalkedEntry = { name: this.repoName, isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
    return [...beside, repo].sort((a, b) => comparePathComponents(a.name, b.name));
  }

  async lstatOrNull(p: string): Promise<EntryStat | null> {
    if (this.isWorkspaceDir(p)) return (await this.disk.lstatOrNull(p)) ?? { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
    return this.source(p).lstatOrNull(p);
  }

  async statOrNull(p: string): Promise<EntryStat | null> {
    if (this.isWorkspaceDir(p)) return (await this.disk.statOrNull(p)) ?? { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
    return this.source(p).statOrNull(p);
  }

  async exists(p: string): Promise<boolean> {
    return (await this.lstatOrNull(p)) !== null;
  }

  async isDirectory(p: string): Promise<boolean> {
    return (await this.lstatOrNull(p))?.isDirectory() ?? false;
  }

  async readTextFile(p: string): Promise<string> {
    if (this.stored && this.tree.holds(p)) return (await this.readBytes(p)).toString('utf-8');
    return this.source(p).readTextFile(p);
  }

  readJsonObject(p: string): Promise<Record<string, unknown> | null> {
    return this.source(p).readJsonObject(p);
  }

  freeBytes(p: string): Promise<number | null> {
    return this.disk.freeBytes(this.tree.holds(p) ? this.workspaceDir : p);
  }

  async walk(root: string, options: TreeWalkOptions, listeners: readonly WalkListener[]): Promise<WalkResult> {
    await this.tree.readAhead(this.isWorkspaceDir(root) ? this.tree.root : root, options);
    // Folder by folder through this view, so a walk from the workspace folder
    // goes down into the repository's folders and the disk's alike.
    const rules = BevelIgnoreStack.empty((file) => {
      const inRepo = this.inRepository(file);
      // An ignore file counts inside a space only: not at the repository's root, nor beside the repository.
      if (this.spaces && (inRepo === null || !this.spaces.inSpace(inRepo))) {
        return Promise.reject(Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' }));
      }
      return this.readTextFile(file);
    });
    return walkTree(this, rules, root, options, listeners);
  }

  /** `p` from the repository's root, `''` for the root itself; null for a path beside the repository. */
  private inRepository(p: string): string | null {
    const rel = path.relative(this.tree.root, p).split(path.sep).join('/');
    return rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) ? null : rel;
  }

  walkKb(root: string, listeners: readonly WalkListener[], options: Omit<TreeWalkOptions, 'skip'> = {}): Promise<WalkResult> {
    return this.walk(root, { ...options, skip: (e) => isSkippedEntry(e.name) }, listeners);
  }

  walkFiles(root: string, match: (basename: string) => boolean, opts: { strict?: boolean } = {}): Promise<string[]> {
    return walkFiles(this, root, match, opts);
  }
}
