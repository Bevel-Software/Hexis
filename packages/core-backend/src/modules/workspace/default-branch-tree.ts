import fs from 'node:fs/promises';
import path from 'node:path';
import type { EntryStat, IFsProbe, ITreeWalker, IgnoreRules, TreeWalkOptions, WalkListener, WalkResult, WalkedEntry } from '../../shared/fs.contract.js';
import { IGNORE_FILENAME, isSkippedEntry } from '../../shared/fs.contract.js';
import { comparePathComponents } from '../../shared/path-order.js';
import { BevelIgnoreStack, readJsonObjectWith, walkFiles, walkTree } from '../kb-fs/index.js';

/** One space of the repository whose default branch is read: the folder it shows, and its nodes. */
export interface WalkedSpace {
  /** The folder of the repository the space shows; `''` for the whole repository. */
  readonly folder: string;
  /** What is at `inside` (`''`: the top of the space, a folder): a file, a folder, or nothing. */
  kind(inside: string): Promise<'file' | 'dir' | null>;
  /** What is directly in the folder at `inside`; null when no folder is there. */
  list(inside: string): Promise<Array<{ name: string; folder: boolean }> | null>;
  /** Everything below the folder at `inside`, at any depth, by its path in the space, in any order: what a walk reads, once. */
  below(inside: string): Promise<Array<{ path: string; folder: boolean }>>;
  /** The text of the file at `inside`; null when there is none, or its node keeps no text. */
  text(inside: string): Promise<string | null>;
  /**
   * The bytes of a file whose node keeps no text, from the repository's
   * objects; null when nothing names them, and the working copy is read.
   */
  bytes?(inside: string): Promise<Buffer | null>;
  /** The size in bytes of the file at `inside`, as its node keeps it; null when it keeps none. */
  size?(inside: string): Promise<number | null>;
  /** Whether the file at `inside` is one the file storage held and can no longer give, learned without reading it whole. */
  gone?(inside: string): Promise<boolean>;
}

const folderStat: EntryStat = { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
const fileStat: EntryStat = { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
const folderEntry = (name: string): WalkedEntry => ({ name, ...folderStat });
const fileEntry = (name: string): WalkedEntry => ({ name, ...fileStat });
const absent = (abs: string): Error => Object.assign(new Error(`ENOENT: no such file or directory, open '${abs}'`), { code: 'ENOENT' });

/** The folders `nodes` make, each with what is directly in it, in walk order. A folder with nothing in it is there, empty, as is the top of an empty space. */
function byFolder(nodes: ReadonlyArray<{ path: string; folder: boolean }>): Map<string, WalkedEntry[]> {
  const folders = new Map<string, WalkedEntry[]>([['', []]]);
  const inFolder = (folder: string): WalkedEntry[] => {
    let entries = folders.get(folder);
    if (!entries) folders.set(folder, (entries = []));
    return entries;
  };
  for (const node of nodes) {
    const cut = node.path.lastIndexOf('/');
    const name = node.path.slice(cut + 1);
    inFolder(cut < 0 ? '' : node.path.slice(0, cut)).push(node.folder ? folderEntry(name) : fileEntry(name));
    if (node.folder) inFolder(node.path);
  }
  for (const entries of folders.values()) entries.sort((a, b) => comparePathComponents(a.name, b.name));
  return folders;
}

/**
 * A default branch as it is read (plan stage 3: "reading, listing and the
 * tree come from nodes"; D73: the folder tree is read from each node's path).
 *
 * Inside the folder a space shows, what is there is what the space's nodes
 * say: a file written a moment ago is there before git has it, and one
 * removed is gone. A file whose node keeps no text (a document, an image, a
 * large text) has its bytes in git: they are read from the repository's
 * objects by the name the node keeps, or from the working copy when the
 * node names none.
 * A path of the repository in no space is not there: every file is in a
 * space. The folders that lead down to a space are there, whatever the
 * working copy holds, and the repository's own folder lists them. What lies
 * outside the repository (the workspace folder) is read from the disk.
 *
 * It answers what a branch's files answer to whoever lists or scans them
 * (the app's tree, the skill, tool and plugin catalogues), and is walked by
 * the one tree walk the working copy and the repository use (`walkTree`), so
 * the skip list, `.bevelignore` and the order are the same.
 */
export class DefaultBranchTree implements ITreeWalker, IFsProbe {
  constructor(
    private readonly disk: IFsProbe & ITreeWalker,
    /** The repository's folder in the workspace: `<workspace>/<kb folder>`. */
    private readonly repoRoot: string,
    private readonly spaces: readonly WalkedSpace[],
  ) {}

  /** The repository path of `abs`, or null when it is not the repository folder or below it. */
  private inRepository(abs: string): string | null {
    const rel = path.relative(this.repoRoot, abs).split(path.sep).join('/');
    return rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) ? null : rel;
  }

  /** The space that shows `abs`, the deepest when two do, and the path inside it; null for a path in no space. */
  private spaceAt(abs: string): { space: WalkedSpace; inside: string } | null {
    const repoPath = this.inRepository(abs);
    if (repoPath === null) return null;
    let best: WalkedSpace | null = null;
    for (const space of this.spaces) {
      const holds = space.folder === '' || repoPath === space.folder || repoPath.startsWith(`${space.folder}/`);
      if (holds && (best === null || space.folder.length > best.folder.length)) best = space;
    }
    if (best === null) return null;
    return { space: best, inside: best.folder === '' ? repoPath : repoPath === best.folder ? '' : repoPath.slice(best.folder.length + 1) };
  }

  /** Whether `abs` is the top of a space: the repository folder itself, for a space that is a whole repository or kept in the database. */
  isTopOfSpace(abs: string): boolean {
    return this.spaceAt(abs)?.inside === '';
  }

  /** Whether `abs` is a folder of the repository above a space: there, whatever the working copy holds. */
  private leadsToSpace(abs: string): boolean {
    const repoPath = this.inRepository(abs);
    if (repoPath === null) return false;
    const below = repoPath === '' ? '' : `${repoPath}/`;
    return this.spaces.some((space) => space.folder.startsWith(below) && space.folder !== repoPath);
  }

  async listDir(abs: string): Promise<WalkedEntry[] | null> {
    const at = this.spaceAt(abs);
    if (at) {
      const entries = await at.space.list(at.inside);
      if (entries === null) return null;
      return entries.map((entry) => (entry.folder ? folderEntry(entry.name) : fileEntry(entry.name))).sort((a, b) => comparePathComponents(a.name, b.name));
    }
    const repoPath = this.inRepository(abs);
    if (repoPath === null) return this.disk.listDir(abs);
    // Above the spaces: the folders that lead to a space, and nothing else.
    // Every file is in a space, so what the repository holds beside them is
    // not listed.
    if (repoPath !== '' && !this.leadsToSpace(abs)) return null;
    const listed: WalkedEntry[] = [];
    const names = new Set<string>();
    const below = repoPath === '' ? '' : `${repoPath}/`;
    for (const space of this.spaces) {
      if (!space.folder.startsWith(below) || space.folder === repoPath) continue;
      const next = space.folder.slice(below.length).split('/')[0]!;
      if (names.has(next)) continue;
      names.add(next);
      listed.push(folderEntry(next));
    }
    return listed.sort((a, b) => comparePathComponents(a.name, b.name));
  }

  async lstatOrNull(abs: string): Promise<EntryStat | null> {
    const at = this.spaceAt(abs);
    if (at) {
      const kind = await at.space.kind(at.inside);
      return kind === null ? null : kind === 'dir' ? folderStat : fileStat;
    }
    if (this.leadsToSpace(abs)) return folderStat;
    // In the repository and in no space: not there. Outside the repository: the workspace folder's own.
    return this.inRepository(abs) === null ? this.disk.lstatOrNull(abs) : null;
  }

  /** A space holds no links: what a path is, is what it is. */
  statOrNull(abs: string): Promise<EntryStat | null> {
    return this.inRepository(abs) === null ? this.disk.statOrNull(abs) : this.lstatOrNull(abs);
  }

  async exists(abs: string): Promise<boolean> {
    return (await this.lstatOrNull(abs)) !== null;
  }

  async isDirectory(abs: string): Promise<boolean> {
    return (await this.lstatOrNull(abs))?.isDirectory() ?? false;
  }

  /** A file's text: its node's, or the working copy's for a file whose node keeps none. */
  async readTextFile(abs: string): Promise<string> {
    const at = this.spaceAt(abs);
    if (!at) return this.disk.readTextFile(abs);
    const text = await at.space.text(at.inside);
    if (text !== null) return text;
    if ((await at.space.kind(at.inside)) !== 'file') throw absent(abs);
    // What the node names (git's objects, the file storage), before the working copy: it may not have the file yet.
    const named = await at.space.bytes?.(at.inside);
    return named ? named.toString('utf-8') : this.disk.readTextFile(abs);
  }

  /** A file's bytes: its node's text, or git's bytes from the working copy for a file whose node keeps none. */
  async readBytes(abs: string): Promise<Buffer> {
    const at = this.spaceAt(abs);
    if (!at) return fs.readFile(abs);
    const text = await at.space.text(at.inside);
    if (text !== null) return Buffer.from(text, 'utf-8');
    if ((await at.space.kind(at.inside)) !== 'file') throw absent(abs);
    // The node names the bytes: an upload made a moment ago is read before git's working copy has it.
    return (await at.space.bytes?.(at.inside)) ?? fs.readFile(abs);
  }

  /** The size in bytes of the file at `abs`; null for a folder or nothing. */
  async sizeOf(abs: string): Promise<number | null> {
    const at = this.spaceAt(abs);
    if (!at) return (await fs.stat(abs).catch(() => null))?.size ?? null;
    if ((await at.space.kind(at.inside)) !== 'file') return null;
    return (await at.space.size?.(at.inside)) ?? (await this.readBytes(abs)).byteLength;
  }

  /** The room the file at `abs` takes in a download: {@link sizeOf}, and nothing for a stored file that can no longer be had, which a download leaves out. */
  async sizeInDownload(abs: string): Promise<number | null> {
    const at = this.spaceAt(abs);
    if (at && (await at.space.gone?.(at.inside))) return 0;
    return this.sizeOf(abs);
  }

  readJsonObject(abs: string): Promise<Record<string, unknown> | null> {
    return readJsonObjectWith((file) => this.readTextFile(file), abs);
  }

  freeBytes(abs: string): Promise<number | null> {
    return this.disk.freeBytes(this.inRepository(abs) === null ? abs : path.dirname(this.repoRoot));
  }

  /** No link lies along a path inside a space. Elsewhere the working copy is not asked here: its own reads guard it. */
  async linkAlong(): Promise<boolean> {
    return false;
  }

  /**
   * A walk names what is in a space once, when it first enters it
   * (`WalkedSpace.below`), and lists every folder from that: it asks the
   * database once per space, not for each folder, and sees the space as it
   * stood at one moment.
   */
  walk(root: string, options: TreeWalkOptions, listeners: readonly WalkListener[]): Promise<WalkResult> {
    /** Each space entered: its folders below where the walk entered it, with what is directly in each. */
    const entered = new Map<WalkedSpace, Promise<Map<string, WalkedEntry[]>>>();
    const foldersOf = (space: WalkedSpace, inside: string): Promise<Map<string, WalkedEntry[]>> => {
      let folders = entered.get(space);
      // A walk only goes down, so the first folder it lists of a space holds every later one.
      if (!folders) entered.set(space, (folders = space.below(inside).then(byFolder)));
      return folders;
    };
    const listDir = async (abs: string): Promise<WalkedEntry[] | null> => {
      const at = this.spaceAt(abs);
      if (!at) return this.listDir(abs);
      // Nothing known of it: a folder with nothing in it, a file, or nothing at all.
      return (await foldersOf(at.space, at.inside)).get(at.inside) ?? this.listDir(abs);
    };
    /** `rules`, asked to read only the `.bevelignore` files that are there. Those above the spaces are in no space, and are not read. */
    const whereOneIs = (rules: IgnoreRules): IgnoreRules => {
      const held: IgnoreRules = {
        isIgnored: (abs, isDirectory) => rules.isIgnored(abs, isDirectory),
        extendedWith: async (dir) => {
          const there = this.spaceAt(dir) !== null && (await listDir(dir))?.some((entry) => entry.name === IGNORE_FILENAME && entry.isFile());
          return there ? whereOneIs(await rules.extendedWith(dir)) : held;
        },
      };
      return held;
    };
    const { ignore } = options;
    const given = typeof ignore === 'object' ? { ...options, ignore: whereOneIs(ignore) } : options;
    return walkTree({ listDir }, whereOneIs(BevelIgnoreStack.empty((file) => this.readTextFile(file))), root, given, listeners);
  }

  walkKb(root: string, listeners: readonly WalkListener[], options: Omit<TreeWalkOptions, 'skip'> = {}): Promise<WalkResult> {
    return this.walk(root, { ...options, skip: (entry) => isSkippedEntry(entry.name) }, listeners);
  }

  walkFiles(root: string, match: (basename: string) => boolean, opts: { strict?: boolean } = {}): Promise<string[]> {
    return walkFiles(this, root, match, opts);
  }
}
