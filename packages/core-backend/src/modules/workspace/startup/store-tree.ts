import path from 'node:path';
import {
  isSkippedEntry,
  type EntryStat,
  type IFsProbe,
  type ITreeWalker,
  type TreeWalkOptions,
  type WalkListener,
  type WalkResult,
  type WalkedEntry,
} from '../../../shared/fs.contract.js';
import { comparePathComponents } from '../../../shared/path-order.js';
import { catFileBatchBytes } from '../../../shared/cat-file-batch.js';
import type { IGitRunner } from '../../../shared/git.contract.js';
import { BevelIgnoreStack, readJsonObjectWith, walkFiles, walkTree } from '../../kb-fs/index.js';
import { git } from './kb-git.js';
import { containedOpPath } from './op-path.js';

/**
 * A branch read from the repository instead of a checkout: the startup phase
 * serves a draft that has no working copy this way, so a boot no longer makes
 * a folder of every file for every draft only to read a few of them.
 *
 * It answers the same questions the disk answers (`IFsProbe`, `ITreeWalker`),
 * for absolute paths under a root that names no folder on disk, as the disk
 * answers them for a checkout of the same commit: folders are listed in the
 * same order, a link is a link, a submodule is an empty folder, and an absent
 * path fails with `ENOENT`. The steps that read through it cannot tell the
 * difference, which is the point.
 *
 * The ops a step declares are applied to it in memory (`write`, `move`,
 * `remove`), with the write layer's containment rules, so the next step reads
 * the tree as it now stands; the runner builds one commit of them at the end
 * (`changes`). Until the first op, the tree is the commit's own and is read
 * from folders shared by every branch that holds them (a draft is mostly
 * `main`); the first op gives it a list of every file of its own.
 */

/** One entry of a folder, as git's tree holds it. */
export interface TreeEntry {
  /** `100644`, `100755`, `120000` (a link), `160000` (a submodule), `040000` (a folder). */
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  id: string;
}

/**
 * The repository's objects, as the trees of one phase read them: shared, so a
 * folder or a file that many drafts hold unchanged is read from git once.
 */
export interface StoreObjects {
  /** One folder, by its tree's object id: its entries by name. */
  tree(id: string): Promise<ReadonlyMap<string, TreeEntry>>;
  /**
   * Read and remember the folder `id` and every folder below it, together:
   * what a walk asks for before it lists them one by one. Optional: without
   * it each folder is read when it is listed.
   */
  readTreesBelow?(id: string): Promise<void>;
  /** Every file of a commit (blobs and submodules), by repo-relative path. */
  files(commit: string): Promise<Map<string, TreeEntry>>;
  /** A blob's bytes. */
  blob(id: string): Promise<Buffer>;
  /**
   * At most the first `n` bytes of a blob, never holding more of it.
   * Optional: without it the head is cut from the whole blob.
   */
  head?(id: string, n: number): Promise<Buffer>;
  /** Many blobs' bytes, in order, read together. Optional: without it each is read alone. */
  blobsMany?(ids: readonly string[]): Promise<Buffer[]>;
  /** The sizes of a folder's files, by name, by its tree's object id. Optional: without it a size is read as the file's bytes. */
  sizes?(id: string): Promise<ReadonlyMap<string, number>>;
}

/**
 * {@link StoreObjects} over the knowledge base's repository. Objects never
 * change, so each is read once and remembered; `limits` bound what is
 * remembered (the least recently read goes first), for a process that reads
 * for as long as it runs. A boot's phase keeps everything it reads.
 */
export class GitStoreObjects implements StoreObjects {
  // eslint-disable-next-line bevel/no-worker-local-state -- a cache of git objects by their id: an object never changes, so every worker reads the same bytes, and a miss asks git
  private readonly trees = new Map<string, Promise<ReadonlyMap<string, TreeEntry>>>();
  // eslint-disable-next-line bevel/no-worker-local-state -- a cache of git objects by their id, as `trees`
  private readonly blobs = new Map<string, Promise<Buffer>>();
  /** The bytes the remembered blobs hold, against `limits.blobBytes`. */
  private blobBytes = 0;
  // eslint-disable-next-line bevel/no-worker-local-state -- the sizes of the blobs this worker's cache holds
  private readonly blobSize = new Map<string, number>();

  constructor(
    private readonly runner: IGitRunner,
    private readonly repoDir: string,
    private readonly limits: { trees: number; blobBytes: number } = { trees: Infinity, blobBytes: Infinity },
  ) {}

  /** Read again: moved to the newest end, so the least recently read is the first to go. */
  private touch<T>(cache: Map<string, T>, id: string, value: T): void {
    cache.delete(id);
    cache.set(id, value);
  }

  tree(id: string): Promise<ReadonlyMap<string, TreeEntry>> {
    let found = this.trees.get(id);
    if (found) this.touch(this.trees, id, found);
    if (!found) {
      found = git(this.runner, this.repoDir, ['ls-tree', '-z', id]).then((out) => {
        const entries = new Map<string, TreeEntry>();
        for (const [name, entry] of parseLsTree(out)) entries.set(name, entry);
        return entries;
      });
      this.rememberTree(id, found);
    }
    return found;
  }

  private rememberTree(id: string, pending: Promise<ReadonlyMap<string, TreeEntry>>): void {
    // A read that failed is not remembered: the next asks git again.
    pending.catch(() => {
      if (this.trees.get(id) === pending) this.trees.delete(id);
    });
    this.trees.set(id, pending);
    while (this.trees.size > this.limits.trees) this.trees.delete(this.trees.keys().next().value!);
  }

  /**
   * Level by level: the folders of one depth that are not remembered are read
   * in ONE `cat-file --batch` per {@link BATCH_IDS}. So the first walk of a
   * draft costs about as many git processes as the tree is deep, not one per
   * folder, and a later draft only those for the folders it changed.
   */
  async readTreesBelow(id: string): Promise<void> {
    const seen = new Set([id]);
    for (let level = [id]; level.length > 0; ) {
      const missing = level.filter((tree) => !this.trees.has(tree));
      // Held here as well: what is remembered may be forgotten again before the level is read.
      const read = new Map(level.flatMap((tree) => (this.trees.has(tree) ? [[tree, this.trees.get(tree)!] as const] : [])));
      for (let start = 0; start < missing.length; start += BATCH_IDS) {
        const chunk = missing.slice(start, start + BATCH_IDS);
        const batch = catFileBatchBytes(this.runner, this.repoDir, chunk);
        chunk.forEach((tree, i) => {
          const pending = batch.then((objects) => {
            const object = objects[i];
            if (object?.kind !== 'non-blob' || object.type !== 'tree') throw new Error(`object ${tree} is not a folder in the repository`);
            return parseTreeObject(object.bytes, tree.length / 2);
          });
          this.rememberTree(tree, pending);
          read.set(tree, pending);
        });
      }
      const next: string[] = [];
      for (const entries of await Promise.all(read.values())) {
        for (const entry of entries.values()) {
          if (entry.type !== 'tree' || seen.has(entry.id)) continue;
          seen.add(entry.id);
          next.push(entry.id);
        }
      }
      level = next;
    }
  }

  // eslint-disable-next-line bevel/no-worker-local-state -- a cache of git objects by their id, as `trees`
  private readonly sizeLists = new Map<string, Promise<ReadonlyMap<string, number>>>();

  /** `ls-tree -l` of one folder: asked only by a reader that needs sizes, so a boot's reads never pay for them. */
  sizes(id: string): Promise<ReadonlyMap<string, number>> {
    let found = this.sizeLists.get(id);
    if (found) this.touch(this.sizeLists, id, found);
    if (!found) {
      found = git(this.runner, this.repoDir, ['ls-tree', '-z', '-l', id]).then((out) => {
        // As `parseLsTree`: a listing cut short, or a record that is not
        // `<mode> <type> <id> <size>\t<name>`, is refused, never read as sizes.
        if (out !== '' && !out.endsWith('\0')) throw new Error('git ls-tree -l output ended without its last NUL: the listing is incomplete');
        const sizes = new Map<string, number>();
        for (const record of out.split('\0')) {
          if (record === '') continue;
          const tab = record.indexOf('\t');
          const [mode, type, objectId, size] = tab < 0 ? [] : record.slice(0, tab).split(/ +/);
          if (!mode || !objectId || !size || (type !== 'blob' && type !== 'tree' && type !== 'commit')) {
            throw new Error(`unexpected git ls-tree -l output: ${record}`);
          }
          // A folder or a submodule has no size (`-`); a file's is a count of bytes.
          if (type === 'blob') {
            if (!/^\d+$/.test(size)) throw new Error(`unexpected git ls-tree -l output: ${record}`);
            sizes.set(record.slice(tab + 1), Number(size));
          }
        }
        return sizes;
      });
      found.catch(() => this.sizeLists.delete(id));
      this.sizeLists.set(id, found);
      while (this.sizeLists.size > this.limits.trees) this.sizeLists.delete(this.sizeLists.keys().next().value!);
    }
    return found;
  }

  async files(commit: string): Promise<Map<string, TreeEntry>> {
    const out = await git(this.runner, this.repoDir, ['ls-tree', '-r', '-z', '--full-tree', commit]);
    return new Map(parseLsTree(out));
  }

  blob(id: string): Promise<Buffer> {
    let found = this.blobs.get(id);
    if (found) this.touch(this.blobs, id, found);
    if (!found) {
      found = catFileBatchBytes(this.runner, this.repoDir, [id]).then(([read]) => {
        if (read?.kind !== 'blob') throw new Error(`object ${id} is not a file in the repository`);
        return read.bytes;
      });
      this.remember(id, found);
    }
    return found;
  }

  /**
   * Many blobs' bytes, in order: the remembered ones as they are, and every
   * other in ONE \`cat-file --batch\` per {@link BATCH_IDS}, each remembered
   * as \`blob\` remembers it. For a reader that reads a whole folder's files
   * (the knowledge graph), where one git process per file costs more than
   * the reading.
   */
  async blobsMany(ids: readonly string[]): Promise<Buffer[]> {
    const pendings = ids.map((id) => {
      const found = this.blobs.get(id);
      if (found) this.touch(this.blobs, id, found);
      return found;
    });
    const missing = [...new Set(ids.filter((_, i) => pendings[i] === undefined))];
    for (let start = 0; start < missing.length; start += BATCH_IDS) {
      const chunk = missing.slice(start, start + BATCH_IDS);
      const batch = catFileBatchBytes(this.runner, this.repoDir, chunk);
      chunk.forEach((id, i) => {
        // A copy: each blob is a view onto the one reply, which a remembered view would keep whole.
        const pending = batch.then((reads) => {
          const read = reads[i];
          if (read?.kind !== 'blob') throw new Error(`object ${id} is not a file in the repository`);
          return Buffer.from(read.bytes);
        });
        this.remember(id, pending);
      });
    }
    return Promise.all(ids.map((id, i) => pendings[i] ?? this.blobs.get(id)!));
  }

  /** Remember a blob read in flight, counted against the bound once it lands. */
  private remember(id: string, pending: Promise<Buffer>): void {
    // Each handler acts only while THIS read is the one remembered: one
    // evicted in flight and asked for again has a newer read in its place,
    // which an older read must neither count nor forget.
    pending.then(
      (bytes) => {
        if (this.blobs.get(id) !== pending) return;
        this.blobSize.set(id, bytes.length);
        this.blobBytes += bytes.length;
        // The oldest go until what is remembered fits; the one just read stays, however large.
        for (const old of this.blobs.keys()) {
          if (this.blobBytes <= this.limits.blobBytes) break;
          if (old !== id) this.forgetBlob(old);
        }
      },
      () => {
        if (this.blobs.get(id) === pending) this.forgetBlob(id);
      },
    );
    this.blobs.set(id, pending);
  }

  /**
   * At most the first `n` bytes of a blob: from the remembered bytes when
   * they are here, else from git, which is stopped once they are in
   * (`stdoutLimit`). Not remembered: a head is asked of files that may be
   * large, and only a whole blob is worth keeping.
   */
  async head(id: string, n: number): Promise<Buffer> {
    const found = this.blobs.get(id);
    if (found) return (await found).subarray(0, n);
    const { stdout } = await this.runner.run(this.repoDir, ['cat-file', 'blob', id], { encoding: 'buffer', stdoutLimit: n });
    return stdout.subarray(0, n);
  }

  private forgetBlob(id: string): void {
    this.blobs.delete(id);
    this.blobBytes -= this.blobSize.get(id) ?? 0;
    this.blobSize.delete(id);
  }
}

/**
 * A tree object as git stores it: for each entry `<mode> <name>`, a NUL and
 * the `idBytes` bytes of its object id. Answers what `ls-tree` answers for it.
 */
function parseTreeObject(bytes: Buffer, idBytes: number): Map<string, TreeEntry> {
  const entries = new Map<string, TreeEntry>();
  for (let at = 0; at < bytes.length; ) {
    const space = bytes.indexOf(0x20, at);
    const nul = space < 0 ? -1 : bytes.indexOf(0, space);
    const end = nul + 1 + idBytes;
    if (nul < 0 || end > bytes.length) throw new Error('unexpected git tree object: an entry is incomplete');
    // Git stores a folder's mode without its leading zero.
    const mode = bytes.toString('latin1', at, space).padStart(6, '0');
    entries.set(bytes.toString('utf-8', space + 1, nul), {
      mode,
      type: mode === FOLDER_MODE ? 'tree' : mode === SUBMODULE_MODE ? 'commit' : 'blob',
      id: bytes.toString('hex', nul + 1, end),
    });
    at = end;
  }
  return entries;
}

/** `ls-tree -z` output: `<mode> <type> <id>\t<path>`, each record ended by a NUL. */
function parseLsTree(out: string): Array<[string, TreeEntry]> {
  // Every record ends with a NUL: a listing that does not was cut short, and
  // is never read as the whole folder.
  if (out !== '' && !out.endsWith('\0')) throw new Error('git ls-tree output ended without its last NUL: the listing is incomplete');
  const entries: Array<[string, TreeEntry]> = [];
  for (const record of out.split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const [mode, type, id] = record.slice(0, tab).split(' ');
    if (tab < 0 || !mode || !id || (type !== 'blob' && type !== 'tree' && type !== 'commit')) {
      throw new Error(`unexpected git ls-tree output: ${record}`);
    }
    entries.push([record.slice(tab + 1), { mode, type, id }]);
  }
  return entries;
}

type Kind = 'file' | 'dir' | 'link';

/** A file of a tree an op has changed: the object it still is, or the bytes an op wrote. */
interface OwnFile {
  mode: string;
  id: string | null;
  content: Buffer | null;
}

/** A file an op left changed, against the commit the tree was read from. */
export type TreeChange =
  | { path: string; mode: string; id: string | null; content: Buffer | null; before: TreeEntry | null }
  | { path: string; deleted: true; before: TreeEntry | null };

const LINK_MODE = '120000';
const FOLDER_MODE = '040000';
const SUBMODULE_MODE = '160000';
const EXECUTABLE_MODE = '100755';
const FILE_MODE = '100644';
/**
 * How many links a read follows before it gives up with `ELOOP`: Linux's own
 * limit (`MAXSYMLINKS`), which the disk applies to any chain, a loop or not.
 * A chain the disk reads, this reads.
 */
const MAX_LINK_HOPS = 40;

/** Objects asked of one `cat-file --batch` (`GitStoreObjects.blobsMany`). */
const BATCH_IDS = 1000;

/**
 * A file this small is read whole, with others in one batch and remembered,
 * when only its head is asked (`StoreTree.readHeads`); a larger one has its
 * head alone read, and nothing more of it held.
 */
const WHOLE_HEAD_BYTES = 64 * 1024;

function kindOfMode(mode: string): Kind {
  if (mode === LINK_MODE) return 'link';
  return mode === SUBMODULE_MODE ? 'dir' : 'file';
}

function stat(kind: Kind): EntryStat {
  return { isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link' };
}

function failure(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

export class StoreTree implements IFsProbe, ITreeWalker {
  /** Null while the tree is the commit's, untouched. Every file, once an op changed something. */
  private own: Map<string, OwnFile> | null = null;
  /** The folders of `own`: each folder's entries, by name. */
  // eslint-disable-next-line bevel/no-worker-local-state -- what one startup run changed in one branch before it commits: the run is this worker's, under the startup phase's lock
  private ownFolders = new Map<string, Map<string, Kind>>();
  /**
   * Folders an op emptied: a file removed or moved out of its folder leaves
   * the folder on disk, so the next step reads it there, empty. Git keeps no
   * empty folder, so none of these reaches the commit.
   */
  // eslint-disable-next-line bevel/no-worker-local-state -- one startup run's changes to one branch, as `ownFolders`
  private readonly emptiedFolders = new Set<string>();
  /** Every path an op touched, sources and targets: what the commit is built from. */
  // eslint-disable-next-line bevel/no-worker-local-state -- one startup run's changes to one branch, as `ownFolders`
  private readonly touched = new Set<string>();

  /**
   * @param root the absolute path the tree answers under; no folder is there
   * @param commit the commit read, or null for a branch that has none (it went from the remote)
   * @param rootTree that commit's tree
   */
  constructor(
    readonly root: string,
    readonly commit: string | null,
    private readonly rootTree: string | null,
    private readonly objects: StoreObjects,
  ) {}

  /**
   * A tree of the same commit with `saves` on it: each a file now holding
   * the object `blobId` with `mode`, or removed (`blobId` null). What a draft
   * with no checkout reads, its saves not in a commit yet over its commit.
   * This tree is left as it is (it is the commit's, and shared). A folder is
   * there while a file is in it, as in the commit the saves will make: a
   * folder whose files the saves removed is gone. (A folder a person did not
   * ask to remove is kept by its placeholder, saved with the removal:
   * `keepFolderOf`.)
   *
   * A save no tree can hold beside the rest (a file where a folder of files
   * is, or the other way round) is refused by throwing, unless `clashed` is
   * given: it is then told of that save, which is left out, and the tree is
   * the commit's with every other save. A save is checked for this when it
   * is made, so it clashes only once the draft's commit has changed under it
   * (a merge that turned a file into a folder); a read of the draft must not
   * fail for that.
   */
  async withSaves(
    saves: ReadonlyArray<{ path: string; blobId: string | null; mode: string | null }>,
    clashed?: (savePath: string, other: string) => void,
  ): Promise<StoreTree> {
    const tree = new StoreTree(this.root, this.commit, this.rootTree, this.objects);
    if (saves.length === 0) return tree;
    await tree.makeOwn();
    const own = tree.own!;
    // Every removal first: a file saved where a folder was (its files removed
    // by the same saves) must find the folder gone, whatever order the saves
    // are handed in. The check below is then of the saves' result.
    for (const save of saves) if (save.blobId === null || save.mode === null) own.delete(save.path);
    for (const save of saves) {
      if (save.blobId !== null && save.mode !== null) {
        // A file where a folder of the commit was, or a folder where a file was, is not a tree git can hold.
        let other: string | undefined;
        for (const held of own.keys()) {
          if (held.startsWith(`${save.path}/`) || save.path.startsWith(`${held}/`)) {
            other = held;
            break;
          }
        }
        if (other !== undefined) {
          if (!clashed) throw new Error(`a save of ${save.path} conflicts with ${other}: one is a file, the other a folder holding it`);
          clashed(save.path, other);
          continue;
        }
        own.set(save.path, { mode: save.mode, id: save.blobId, content: null });
      }
    }
    tree.indexFolders();
    return tree;
  }

  /**
   * Every regular file of the tree (no link, no submodule) with its content
   * id, by repo-relative path: one listing of the commit, with what the tree
   * holds over it. Not remembered: it names every file, and a caller that
   * needs it (a search) asks once.
   */
  async regularFiles(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const regular = (mode: string) => mode === FILE_MODE || mode === EXECUTABLE_MODE;
    if (this.own) {
      for (const [p, file] of this.own) if (regular(file.mode) && file.id !== null) out.set(p, file.id);
    } else if (this.commit !== null) {
      for (const [p, entry] of await this.objects.files(this.commit)) if (entry.type === 'blob' && regular(entry.mode)) out.set(p, entry.id);
    }
    return out;
  }

  /** The bytes of many objects, in order, read together where the objects can (`StoreObjects.blobsMany`). */
  contentOfMany(ids: readonly string[]): Promise<Buffer[]> {
    return this.objects.blobsMany ? this.objects.blobsMany(ids) : Promise.all(ids.map((id) => this.objects.blob(id)));
  }

  /** The git mode of the entry at `p` itself (`100644`, `100755`, `120000`), links not followed; null when no file is there. */
  async modeOf(p: string): Promise<string | null> {
    const rel = this.rel(p);
    if (rel === null || rel === '') return null;
    if (this.own) {
      // A file or a link: a submodule is a folder here, on a tree with saves as on one without.
      const mode = this.own.get(rel)?.mode ?? null;
      return mode === FILE_MODE || mode === EXECUTABLE_MODE || mode === LINK_MODE ? mode : null;
    }
    const entry = await this.baseEntry(rel);
    return entry !== null && entry !== 'root' && entry.type === 'blob' ? entry.mode : null;
  }

  /** Whether `abs` is the root or under it: the paths this tree answers. */
  holds(abs: string): boolean {
    return this.rel(abs) !== null;
  }

  /** The bytes of the file at `p`, following a link as a read on disk does. */
  readBytes(p: string): Promise<Buffer> {
    return this.readFile(p);
  }

  /**
   * At most the first `n` bytes of the file at `p`, following a link as a
   * read on disk does, and never holding more of it: what a reader that
   * decides from a file's start (is it a page or a transcript?) reads, as it
   * reads only the head of a file on disk.
   */
  async readHead(p: string, n: number): Promise<Buffer> {
    const target = await this.fileTarget(p);
    if (this.own) {
      const file = this.own.get(target)!;
      if (file.content) return file.content.subarray(0, n);
      return this.headOf(file.id!, n);
    }
    const entry = (await this.baseEntry(target)) as TreeEntry;
    return this.headOf(entry.id, n);
  }

  private async headOf(id: string, n: number): Promise<Buffer> {
    return this.objects.head ? this.objects.head(id, n) : (await this.objects.blob(id)).subarray(0, n);
  }

  /**
   * {@link readHead} of many files, in order, with as few git processes as
   * the files allow: every file up to {@link WHOLE_HEAD_BYTES} is read whole
   * in one batch (and remembered), a larger one by its head alone. Refused,
   * as {@link readHead} refuses one, when any path is not a file.
   */
  async readHeads(paths: readonly string[], n: number): Promise<Buffer[]> {
    const out: Array<Buffer | undefined> = new Array(paths.length);
    const small: Array<{ at: number; id: string }> = [];
    await Promise.all(
      paths.map(async (p, at) => {
        const target = await this.fileTarget(p);
        const own = this.own?.get(target);
        if (own?.content) {
          out[at] = own.content.subarray(0, n);
          return;
        }
        const id = own ? own.id! : ((await this.baseEntry(target)) as TreeEntry).id;
        const size = await this.listedSize(target);
        if (size !== null && size <= Math.max(n, WHOLE_HEAD_BYTES) && this.objects.blobsMany) small.push({ at, id });
        else out[at] = await this.headOf(id, n);
      }),
    );
    if (small.length > 0) {
      const bytes = await this.objects.blobsMany!(small.map((s) => s.id));
      small.forEach((s, i) => (out[s.at] = bytes[i]!.subarray(0, n)));
    }
    return out as Buffer[];
  }

  /**
   * The size of the file at `target`, from its folder's listing in the commit
   * (`StoreObjects.sizes`), when the file is still the commit's: null when it
   * is not, or the objects cannot list sizes. A tree with saves on it
   * (`withSaves`) still answers most of its files from the listings.
   */
  private async listedSize(target: string): Promise<number | null> {
    if (this.own) {
      const now = this.own.get(target);
      if (!now || now.content !== null) return null;
      const before = await this.baseEntry(target);
      if (before === null || before === 'root' || before.type !== 'blob' || before.id !== now.id) return null;
    }
    return this.baseSize(target);
  }

  /** The size of a file of the commit, from its folder's listing (`StoreObjects.sizes`); null when the objects cannot list sizes. */
  private async baseSize(target: string): Promise<number | null> {
    if (!this.objects.sizes) return null;
    const cut = target.lastIndexOf('/');
    const parent = cut < 0 ? 'root' : await this.baseEntry(target.slice(0, cut));
    const treeId = parent === 'root' ? this.rootTree : parent?.type === 'tree' ? parent.id : null;
    return treeId === null ? null : ((await this.objects.sizes(treeId)).get(target.slice(cut + 1)) ?? null);
  }

  /**
   * The size in bytes of the file at `p`, following a link as a stat on disk
   * does; null when nothing is there, or a folder is. Read from the folder's
   * listing where the objects can list sizes, else from the file's bytes.
   */
  async sizeOf(p: string): Promise<number | null> {
    const rel = this.rel(p);
    const target = rel === null ? null : await this.followLinks(rel);
    if (target === null || (await this.kind(target)) !== 'file') return null;
    const listed = await this.listedSize(target);
    if (listed !== null) return listed;
    return (await this.bytes(target)).length;
  }

  /**
   * Where `p` lands, as an absolute path, with every link along it followed
   * as the disk resolves a path through a checkout of the same commit (what
   * is past the last existing component is kept as written). A link may lead
   * out of the tree: it is followed to where it points, and on inside again
   * when it climbs back in (`alias -> ../<root>/.git` lands in the root's
   * `.git`, as on disk). Outside the tree nothing is read, so the rest of the
   * path is joined on as written. Null when the links go round in a loop, or
   * past the disk's own limit (`MAX_LINK_HOPS`).
   *
   * `p` itself is read LEXICALLY first: a `..` in it drops the component
   * before it, link or not (`link/../x` is `x`), where the disk would climb
   * from the link's target. That is how every caller reads a path before any
   * filesystem call (`path.resolve`, and the git-folder guard's
   * `candidateTargets`), so the two agree on the paths they are given. A
   * `..` inside a link's TARGET is taken where the link stands, as on disk.
   */
  async landing(p: string): Promise<string | null> {
    const rel = this.rel(p);
    if (rel === null) return path.resolve(p);
    const inTree = (r: string) => path.join(this.root, ...(r === '' ? [] : r.split('/')));
    const queue = rel === '' ? [] : rel.split('/');
    let at = '';
    let hops = 0;
    while (queue.length > 0) {
      const next = at ? `${at}/${queue.shift()!}` : queue.shift()!;
      if ((await this.kind(next)) !== 'link') {
        at = next;
        continue;
      }
      if (++hops > MAX_LINK_HOPS) return null;
      const target = (await this.bytes(next)).toString('utf-8');
      // Taken where the link stands, as the disk takes it: an absolute target as it is.
      const lands = path.resolve(inTree(at), target);
      const back = this.rel(lands);
      if (back === null) return path.join(lands, ...queue);
      // Inside the tree (again): the target's own components are resolved in turn, then what followed the link.
      queue.unshift(...(back === '' ? [] : back.split('/')));
      at = '';
    }
    return inTree(at);
  }

  /** What the link at `p` holds, as `readlink` answers it on disk; null when `p` is no link. */
  async linkTarget(p: string): Promise<string | null> {
    const rel = this.rel(p);
    if (rel === null || (await this.kind(rel)) !== 'link') return null;
    return (await this.bytes(rel)).toString('utf-8');
  }

  /** Whether any component of `p` below the root, `p` itself included, is a link. */
  async linkAlong(p: string): Promise<boolean> {
    const rel = this.rel(p);
    if (rel === null || rel === '') return false;
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const kind = await this.kind(parts.slice(0, i).join('/'));
      if (kind === 'link') return true;
      if (kind === null) return false;
    }
    return false;
  }

  // ── IFsProbe ──────────────────────────────────────────────────────────────

  async exists(p: string): Promise<boolean> {
    return (await this.lstatOrNull(p)) !== null;
  }

  async lstatOrNull(p: string): Promise<EntryStat | null> {
    const rel = this.rel(p);
    const kind = rel === null ? null : await this.kind(rel);
    return kind === null ? null : stat(kind);
  }

  async statOrNull(p: string): Promise<EntryStat | null> {
    const rel = this.rel(p);
    const target = rel === null ? null : await this.followLinks(rel);
    const kind = target === null ? null : await this.kind(target);
    return kind === null ? null : stat(kind);
  }

  async isDirectory(p: string): Promise<boolean> {
    return (await this.lstatOrNull(p))?.isDirectory() ?? false;
  }

  async listDir(p: string): Promise<WalkedEntry[] | null> {
    const rel = this.rel(p);
    if (rel === null || (await this.kind(rel)) !== 'dir') return null;
    return [...(await this.children(rel))]
      .sort(([a], [b]) => comparePathComponents(a, b))
      .map(([name, kind]) => ({ name, ...stat(kind) }));
  }

  async readTextFile(p: string): Promise<string> {
    return (await this.readFile(p)).toString('utf-8');
  }

  async readJsonObject(p: string): Promise<Record<string, unknown> | null> {
    return readJsonObjectWith((file) => this.readTextFile(file), p);
  }

  /** No disk holds this tree: the contract's "cannot say". */
  async freeBytes(): Promise<number | null> {
    return null;
  }

  // ── ITreeWalker ───────────────────────────────────────────────────────────

  /**
   * Have the folders a walk from `root` lists read together, when they are
   * still the commit's: every walk over this tree starts with it. A walk that
   * may stop early (`until`) reads each folder as it comes to it instead.
   * Only ahead of time: what cannot be read here is asked for again by the
   * walk, which says which folder it was.
   */
  async readAhead(root: string, options: Pick<TreeWalkOptions, 'until'>): Promise<void> {
    const rel = this.rel(root);
    if (options.until || rel === null || this.own || this.rootTree === null || !this.objects.readTreesBelow) return;
    try {
      const entry = await this.baseEntry(rel);
      const tree = entry === 'root' ? this.rootTree : entry?.type === 'tree' ? entry.id : null;
      if (tree !== null) await this.objects.readTreesBelow(tree);
    } catch {
      // The walk meets the same failure at the folder it belongs to.
    }
  }

  async walk(root: string, options: TreeWalkOptions, listeners: readonly WalkListener[]): Promise<WalkResult> {
    await this.readAhead(root, options);
    // A `.bevelignore` is read from this tree, as the disk's walk reads it from the checkout.
    return walkTree(this, BevelIgnoreStack.empty((file) => this.readTextFile(file)), root, options, listeners);
  }

  walkKb(root: string, listeners: readonly WalkListener[], options: Omit<TreeWalkOptions, 'skip'> = {}): Promise<WalkResult> {
    return this.walk(root, { ...options, skip: (e) => isSkippedEntry(e.name) }, listeners);
  }

  walkFiles(root: string, match: (basename: string) => boolean, opts: { strict?: boolean } = {}): Promise<string[]> {
    return walkFiles(this, root, match, opts);
  }

  // ── The ops a step declares, applied in memory ────────────────────────────

  /** A file's full content at a repo-relative path, as the runner writes one into a checkout. */
  async write(rel: string, content: string | Uint8Array): Promise<void> {
    const at = await this.contained(rel);
    await this.makeOwn();
    await this.refuseFileAbove(at, rel);
    if ((await this.kind(at)) === 'dir') throw failure('EISDIR', `op path "${rel}" is a folder`);
    // A file that was executable stays so, as a write over it on disk keeps its mode.
    const mode = this.own!.get(at)?.mode === EXECUTABLE_MODE ? EXECUTABLE_MODE : FILE_MODE;
    this.own!.set(at, { mode, id: null, content: typeof content === 'string' ? Buffer.from(content, 'utf-8') : Buffer.from(content) });
    this.touched.add(at);
    this.indexFolders();
  }

  /** A relocation, file or whole folder, as `rename` makes one in a checkout. */
  async move(fromRel: string, toRel: string): Promise<void> {
    const from = await this.contained(fromRel);
    const to = await this.contained(toRel);
    const fromKind = await this.kind(from);
    if (fromKind === null) throw failure('ENOENT', `cannot move "${fromRel}": nothing is there`);
    await this.makeOwn();
    const own = this.own!;
    const toKind = await this.kind(to);
    await this.refuseFileAbove(to, toRel);
    const entry = own.get(from);
    if (entry) {
      // A file, a link or a submodule: one entry.
      if (toKind === 'dir') throw failure('EISDIR', `cannot move "${fromRel}" onto the folder "${toRel}"`);
      own.delete(from);
      own.set(to, entry);
      this.touched.add(from).add(to);
      this.keepFoldersAbove(from);
    } else {
      if (to === from || to.startsWith(`${from}/`)) throw failure('EINVAL', `cannot move "${fromRel}" into itself`);
      if (toKind === 'file' || toKind === 'link') throw failure('ENOTDIR', `cannot move the folder "${fromRel}" onto the file "${toRel}"`);
      // A folder lands on an empty one as `rename` lands it, and is refused by one that holds something.
      if (toKind === 'dir' && (await this.children(to)).size > 0) {
        throw failure('ENOTEMPTY', `cannot move "${fromRel}" onto "${toRel}": it is not empty`);
      }
      // A submodule there is an empty folder on disk too: the folder lands in
      // its place and `git add` then stages files where the gitlink was, so
      // the gitlink goes, never left with files below it.
      if (own.get(to)?.mode === SUBMODULE_MODE) {
        own.delete(to);
        this.touched.add(to);
      }
      this.emptiedFolders.delete(to);
      for (const [p, file] of [...own]) {
        if (!p.startsWith(`${from}/`)) continue;
        const moved = to + p.slice(from.length);
        own.delete(p);
        own.set(moved, file);
        this.touched.add(p).add(moved);
      }
      // Empty folders inside move with it; the folder it left stays above.
      for (const kept of [...this.emptiedFolders]) {
        if (kept !== from && !kept.startsWith(`${from}/`)) continue;
        this.emptiedFolders.delete(kept);
        this.emptiedFolders.add(to + kept.slice(from.length));
      }
      this.keepFoldersAbove(from);
    }
    this.indexFolders();
  }

  /** A file's removal; nothing there is nothing to do, and a folder is refused, as `rm` without `recursive` refuses it. */
  async remove(rel: string): Promise<void> {
    const at = await this.contained(rel);
    const kind = await this.kind(at);
    if (kind === null) return;
    await this.makeOwn();
    if (!this.own!.has(at)) throw failure('EISDIR', `cannot remove "${rel}": it is a folder`);
    this.own!.delete(at);
    this.touched.add(at);
    this.keepFoldersAbove(at);
    this.indexFolders();
  }

  /**
   * Every file the ops left different from the commit: what the runner's one
   * commit is built from. A path touched and put back as it was, or removed
   * where nothing was, is no change. Written content is compared by the
   * runner, which hashes it: here it is a change unless it is the object
   * that was there.
   */
  async changes(): Promise<TreeChange[]> {
    const out: TreeChange[] = [];
    for (const p of [...this.touched].sort(comparePathComponents)) {
      const now = this.own?.get(p) ?? null;
      const found = await this.baseEntry(p);
      const before = found !== null && found !== 'root' && found.type !== 'tree' ? found : null;
      if (now === null) {
        if (before !== null) out.push({ path: p, deleted: true, before });
        continue;
      }
      if (before !== null && now.id !== null && now.id === before.id && now.mode === before.mode) continue;
      out.push({ path: p, mode: now.mode, id: now.id, content: now.content, before });
    }
    return out;
  }

  // ── Reading the tree ──────────────────────────────────────────────────────

  /** The repo-relative path of `abs` in `/` form, `''` for the root, or null when it is not under the root. */
  private rel(abs: string): string | null {
    const r = path.relative(this.root, abs);
    if (r === '') return '';
    if (r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)) return null;
    return r.split(path.sep).join('/');
  }

  /** The commit's entry at `rel`, `'root'` for the root, null when the commit has nothing there. */
  private async baseEntry(rel: string): Promise<TreeEntry | 'root' | null> {
    if (rel === '') return 'root';
    if (this.rootTree === null) return null;
    let folder = await this.objects.tree(this.rootTree);
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      const entry = folder.get(parts[i]!);
      if (!entry) return null;
      if (i === parts.length - 1) return entry;
      if (entry.type !== 'tree') return null;
      folder = await this.objects.tree(entry.id);
    }
    return null;
  }

  private async kind(rel: string): Promise<Kind | null> {
    if (rel === '') return 'dir';
    if (this.own) {
      const file = this.own.get(rel);
      if (file) return kindOfMode(file.mode);
      return this.ownFolders.has(rel) ? 'dir' : null;
    }
    const entry = await this.baseEntry(rel);
    if (entry === null || entry === 'root') return entry === 'root' ? 'dir' : null;
    return entry.type === 'blob' ? kindOfMode(entry.mode) : 'dir';
  }

  /** A folder's entries; only asked of a path `kind` called a folder. */
  private async children(rel: string): Promise<Map<string, Kind>> {
    if (this.own) return this.ownFolders.get(rel) ?? new Map();
    const entry = await this.baseEntry(rel);
    let folder: ReadonlyMap<string, TreeEntry>;
    if (entry === 'root') folder = this.rootTree === null ? new Map() : await this.objects.tree(this.rootTree);
    else if (entry?.type === 'tree') folder = await this.objects.tree(entry.id);
    else return new Map();
    const out = new Map<string, Kind>();
    for (const [name, e] of folder) out.set(name, e.type === 'blob' ? kindOfMode(e.mode) : 'dir');
    return out;
  }

  /** The bytes of the file at `p`, following links as a read on disk does. */
  private async readFile(p: string): Promise<Buffer> {
    return this.bytes(await this.fileTarget(p));
  }

  /** The file `p` names once its links are followed, refused as the disk refuses a read of anything else. */
  private async fileTarget(p: string): Promise<string> {
    const rel = this.rel(p);
    if (rel === null) throw failure('ENOENT', `${p} is not in this tree`);
    const target = await this.followLinks(rel);
    const kind = target === null ? null : await this.kind(target);
    if (target === null || kind === null) throw failure('ENOENT', `no such file: ${rel}`);
    if (kind === 'dir') throw failure('EISDIR', `${rel} is a folder`);
    return target;
  }

  /** The bytes a file or a link holds (a link holds its target). */
  private async bytes(rel: string): Promise<Buffer> {
    if (this.own) {
      const file = this.own.get(rel)!;
      return file.content ?? this.objects.blob(file.id!);
    }
    const entry = (await this.baseEntry(rel)) as TreeEntry;
    return this.objects.blob(entry.id);
  }

  /**
   * Where `rel` leads once its links are followed, or null when a link points
   * outside the tree (nothing here holds what it names). A loop fails with
   * `ELOOP`, as the disk fails one: it is a broken tree, not an absent file,
   * and a reader (a `.bevelignore` among them) must not take it for nothing.
   * Only the last component is followed: a link above a path is refused by
   * every writer, and the steps read below roots they checked.
   */
  private async followLinks(rel: string): Promise<string | null> {
    let at = rel;
    // `MAX_LINK_HOPS` links are followed, as the disk follows them, and what
    // the last one leads to is looked at: one link more is too many.
    for (let followed = 0; ; followed++) {
      if ((await this.kind(at)) !== 'link') return at;
      if (followed === MAX_LINK_HOPS) throw failure('ELOOP', `too many levels of symbolic links: ${rel}`);
      const target = (await this.bytes(at)).toString('utf-8');
      if (path.posix.isAbsolute(target)) return null;
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(at), target));
      if (next === '..' || next.startsWith('../')) return null;
      at = next === '.' ? '' : next;
    }
  }

  // ── Changing the tree ─────────────────────────────────────────────────────

  /**
   * The write layer's containment rules, as the runner applies them to a
   * checkout: a non-empty repo-relative path, no escape, nothing under
   * `.git`, and no link anywhere along it. Answers the path in its one form.
   */
  private async contained(rel: string): Promise<string> {
    // The one op-path rule (`containedOpPath`), probing this tree.
    return containedOpPath(rel, async (prefix) => {
      const kind = await this.kind(prefix);
      return kind === null ? null : kind === 'link' ? 'link' : 'other';
    });
  }

  /** A file where a folder above `at` would have to be: refused, as making that folder on disk is. */
  private async refuseFileAbove(at: string, rel: string): Promise<void> {
    const parts = at.split('/');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const kind = await this.kind(prefix);
      if (kind === 'file' || kind === 'link') throw failure('ENOTDIR', `op path "${rel}": "${prefix}" is a file`);
    }
  }

  /** The tree's first change: every file of the commit, its own from here on. */
  private async makeOwn(): Promise<void> {
    if (this.own) return;
    const own = new Map<string, OwnFile>();
    if (this.commit !== null) {
      for (const [p, e] of await this.objects.files(this.commit)) own.set(p, { mode: e.mode, id: e.id, content: null });
    }
    this.own = own;
    this.indexFolders();
  }

  /** The folders of `own`, each with its entries: what `kind` and `children` answer from once the tree is its own. */
  /** Every folder above `rel` stays, emptied or not, as on disk. */
  private keepFoldersAbove(rel: string): void {
    for (let dir = path.posix.dirname(rel); dir !== '.' && dir !== ''; dir = path.posix.dirname(dir)) this.emptiedFolders.add(dir);
  }

  private indexFolders(): void {
    const folders = new Map<string, Map<string, Kind>>([['', new Map()]]);
    // A folder an op emptied, and every folder above it.
    for (const kept of this.emptiedFolders) {
      const parts = kept.split('/');
      for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        let entries = folders.get(dir);
        if (!entries) folders.set(dir, (entries = new Map()));
        entries.set(parts[i]!, 'dir');
      }
      if (!folders.has(kept)) folders.set(kept, new Map());
    }
    for (const [p, file] of this.own ?? []) {
      const parts = p.split('/');
      for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        let entries = folders.get(dir);
        if (!entries) folders.set(dir, (entries = new Map()));
        entries.set(parts[i]!, i === parts.length - 1 ? kindOfMode(file.mode) : 'dir');
      }
    }
    this.ownFolders = folders;
  }
}
